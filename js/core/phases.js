// Pipeline steps 4-5: world coordinates and phase detection.
//
// MoveNet has ankle points but no heel or toe (SPEC Decision 3), so foot
// contact is read from the ankle: a foot is on the ground when its ankle is
// close to the ankle's own ground level and barely moving. Thresholds are in
// metres and seconds, so they hold for any camera distance and frame rate.

import { windowDiff, isNum, crossing, mean, median, rollingMedian, fillGaps } from './signal.js';
import { mid } from './scale.js';

// Ankle above its ground level by more than this = that foot is off the
// ground for takeoff and landing. Above 4 cm alone isn't enough: the ankle
// rises while the toes push off (heel lift), so takeoff uses a higher line
// than ordinary step contacts.
export const H_AIR = 0.06;      // m, takeoff / landing line
export const H_CONTACT = 0.04;  // m, step contact
export const V_CONTACT = 1.0;   // m/s, a planted ankle moves slower than this
// Flight longer than about 1.2 s is impossible for a person, but a clip
// analysed with the wrong slow-motion factor stretches it: allow it and
// let the gravity check say what's wrong.
export const FLIGHT_MIN = 0.15, FLIGHT_MAX = 10; // s
export const MIN_HIP_RISE = 0.05; // m, a flight must lift the hip at least this much
export const SPEED_WINDOW = 0.02; // s either side, for ankle speed
export const CONTACT_SCORE = 0.4;  // ankle score needed to count for contacts
export const MEDIAN_HALF = 0.012;  // s, rolling median for contact detection
export const MIN_STEP = 0.1;       // s, a footprint ends after this long without a point
export const FOOTPRINT = 0.10;     // m, points this close in X are one footprint
export const SETTLED = 0.04;       // m, a foot within this of its spot has landed

// ---------- ground line and world coordinates ----------

// Fits the line the ankles rest on (it can tilt if the camera does), from
// slow-moving ankle points, trimming points that sit clearly above it.
export function groundLine(tr, pxPerM, { vMax = V_CONTACT } = {}) {
  const fs = 1 / ((tr.t[tr.n - 1] - tr.t[0]) / Math.max(1, tr.n - 1));
  const k = Math.max(1, Math.round(SPEED_WINDOW * fs));
  let pts = [];
  for (const a of [15, 16]) {
    const vx = windowDiff(tr.x[a], tr.t, k), vy = windowDiff(tr.y[a], tr.t, k);
    for (let i = 0; i < tr.n; i++) {
      if (isNum(tr.x[a][i]) && Math.hypot(vx[i], vy[i]) < vMax * pxPerM) pts.push([tr.x[a][i], tr.y[a][i]]);
    }
  }
  if (pts.length < 3) return null;
  const tol = 0.04 * pxPerM;
  let line = null;
  for (let it = 0; it < 5; it++) {
    line = fitLine(pts);
    // Image y grows downward: a point above the line has y < line.
    const kept = pts.filter(([x, y]) => y - (line.a + line.b * x) > -tol);
    if (kept.length === pts.length || kept.length < 3) break;
    pts = kept;
  }
  const xs = pts.map((p) => p[0]);
  // Too short a stretch of ground to judge tilt, or an implausible tilt: level.
  if (Math.max(...xs) - Math.min(...xs) < 0.3 * pxPerM || Math.abs(line.b) > 0.1) {
    line = { a: mean(pts.map((p) => p[1])), b: 0 };
  }
  return { ...line, points: pts.length };
}

function fitLine(pts) {
  const n = pts.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const d = n * sxx - sx * sx;
  const b = d ? (n * sxy - sx * sy) / d : 0;
  return { a: (sy - b * sx) / n, b };
}

// World coordinates in metres: X along the run-up (positive = direction of
// travel), Y up from the ankle's ground level.
export function toWorld(tr, pxPerM, ground) {
  const th = Math.atan(ground.b), c = Math.cos(th), s = Math.sin(th);
  const gr = ground.a * c;
  const X = [], Y = [];
  const hipX = Array.from(tr.x[11], (v, i) => mid(v, tr.x[12][i]));
  const valid = hipX.map((v, i) => [i, v]).filter(([, v]) => isNum(v));
  const dir = valid.length > 1 && valid[Math.floor(valid.length * 0.6)][1] < valid[0][1] ? -1 : 1;
  for (let k = 0; k < 17; k++) {
    const xk = new Float64Array(tr.n), yk = new Float64Array(tr.n);
    for (let i = 0; i < tr.n; i++) {
      const xr = tr.x[k][i] * c + tr.y[k][i] * s;
      const yr = -tr.x[k][i] * s + tr.y[k][i] * c;
      xk[i] = (dir * xr) / pxPerM;
      yk[i] = (gr - yr) / pxPerM;
    }
    X.push(xk); Y.push(yk);
  }
  return { t: tr.t, n: tr.n, X, Y, s: tr.s, dir, ground, tf: { c, s, gr, pxPerM, dir } };
}

// Back from world metres to image pixels (inverse of toWorld).
export function fromWorld(tf, X, Y) {
  const xr = tf.dir * X * tf.pxPerM, yr = tf.gr - Y * tf.pxPerM;
  return [xr * tf.c - yr * tf.s, xr * tf.s + yr * tf.c];
}

// ---------- contacts and events ----------

function runs(mask) {
  const out = [];
  let i = 0;
  while (i < mask.length) {
    if (!mask[i]) { i++; continue; }
    let j = i;
    while (j + 1 < mask.length && mask[j + 1]) j++;
    out.push([i, j]);
    i = j + 1;
  }
  return out;
}

// Step contacts as footprints: [{ foot, start, end, tStart, tEnd, x, rest }].
// In a side view the model often can't tell which foot is which, least of
// all in a two-foot plant, so contacts don't rely on the left/right labels.
// A footprint is a spot on the ground where an ankle point (either label)
// rests: confident, below H_CONTACT, and the spot holds points for at least
// 20 ms. A swinging foot passes low only briefly and at a moving spot.
// start/end are the first and last frames with a point there; tStart and
// tEnd come from where that ankle's descent and ascent meet the rest level.
// The ankles for event timing: confident points only (flickers come with
// low scores), short gaps filled, then a rolling median over about +-12 ms,
// which removes spikes but keeps corners. { 15: { x, y }, 16: { x, y } }.
export function cleanAnkles(w) {
  const fs = 1 / ((w.t[w.n - 1] - w.t[0]) / Math.max(1, w.n - 1));
  const half = Math.round(MEDIAN_HALF * fs);
  const track = {};
  for (const a of [15, 16]) {
    const sure = (arr) => fillGaps(Array.from(arr, (v, i) => (w.s[a][i] >= CONTACT_SCORE ? v : NaN)), w.t, 0.05);
    track[a] = { x: rollingMedian(sure(w.X[a]), half), y: rollingMedian(sure(w.Y[a]), half) };
  }
  return track;
}

export function footContacts(w, track = cleanAnkles(w)) {
  const fs = 1 / ((w.t[w.n - 1] - w.t[0]) / Math.max(1, w.n - 1));
  const prints = [];
  for (let i = 0; i < w.n; i++) {
    for (const a of [15, 16]) {
      const { x, y } = track[a];
      if (!(y[i] < H_CONTACT) || !isNum(x[i])) continue;
      let fp = null;
      for (const p of prints) {
        if (w.t[i] - w.t[p.e] < MIN_STEP && Math.abs(x[i] - p.cx) < FOOTPRINT) { fp = p; break; }
      }
      if (!fp) { fp = { s: i, e: i, pts: [], xs: [], ys: [], cx: x[i], labels: { 15: 0, 16: 0 } }; prints.push(fp); }
      fp.e = i; fp.labels[a]++;
      fp.pts.push([i, a, x[i], y[i]]);
      fp.xs.push(x[i]); fp.ys.push(y[i]);
      fp.cx = median(fp.xs);
    }
  }
  const out = [];
  for (const p of prints) {
    if (w.t[p.e] - w.t[p.s] < 0.02 - 1e-9 && p.xs.length < 2) continue;
    if (w.t[p.e] - w.t[p.s] < 0.02 - 1e-9 && fs > 50) continue;
    const rest = median(p.ys);
    // Edges: the first and last points that are both at rest height and on
    // the footprint's spot (a foot coming in is low but still moving). The
    // tolerances widen with the tracking jitter seen in the footprint.
    const noise = 1.4826 * median(p.ys.map((v) => Math.abs(v - rest)));
    const tolY = Math.max(0.01, 2.5 * noise), tolX = Math.max(SETTLED, 2.5 * noise);
    const settled = p.pts.filter(([, , x, y]) => y - rest <= tolY && Math.abs(x - p.cx) < tolX);
    if (!settled.length) continue;
    const [s0, a0] = settled[0], [e0, a1] = settled[settled.length - 1];
    const tStart = edgeTime(w.t, track[a0].y, s0, -1, rest);
    const tEnd = edgeTime(w.t, track[a1].y, e0, +1, rest);
    p.s = s0; p.e = e0;
    const foot = p.labels[15] >= p.labels[16] ? 0 : 1;
    out.push({ foot, start: p.s, end: p.e, tStart, tEnd, x: p.cx, rest });
  }
  return out.sort((p, q) => p.tStart - q.tStart);
}

// Time the ankle meets its rest level at a contact edge. dir = -1 looks back
// from the first contact frame at the descent; +1 looks ahead from the last
// at the ascent. A line through up to 5 frames between 1 and 12 cm above the
// rest level is extended to it; with too few frames (low fps), interpolate
// the H_CONTACT crossing instead.
function edgeTime(t, y, i, dir, rest) {
  const pts = [];
  for (let j = i + dir; j >= 0 && j < t.length && pts.length < 5 && Math.abs(t[j] - t[i]) < 0.06; j += dir) {
    if (!isNum(y[j])) break;
    const h = y[j] - rest;
    if (h > 0.12) break;
    if (h > 0.01) pts.push([t[j], y[j]]);
  }
  const lim = dir < 0 ? [pts.length ? pts[0][0] : t[i], t[i]] : [t[i], pts.length ? pts[0][0] : t[i]];
  if (pts.length >= 2) {
    const n = pts.length;
    let st = 0, sy = 0, stt = 0, sty = 0;
    for (const [tt, yy] of pts) { st += tt; sy += yy; stt += tt * tt; sty += tt * yy; }
    const d = n * stt - st * st;
    const b = d ? (n * sty - st * sy) / d : 0;
    if (b * dir > 0) { // descending before touchdown, rising after lift-off
      const a0 = (sy - b * st) / n;
      const tc = (rest - a0) / b;
      return Math.max(Math.min(lim[0], lim[1]) - 1e-9, Math.min(Math.max(lim[0], lim[1]), tc));
    }
  }
  const j = i + dir;
  if (j >= 0 && j < t.length && isNum(y[j])) return crossing(t[j], y[j], t[i], y[i], rest + H_CONTACT);
  return t[i];
}

// The flight. First roughly: the stretch where both ankles are more than
// H_AIR above their rest level, with the biggest hip rise. That line alone
// times takeoff and landing badly, because how high the ankle sits when the
// toes leave or touch the ground depends on the foot and the push-off: from
// about 4 cm to 14 cm. So each moment is then found from the kink in the
// lower ankle's height (refineKink): before toe-off the ankle swings slowly
// up around the ball of the foot, after it the ankle moves with the body at
// takeoff speed (about 3 m/s); landing is the mirror image.
// Returns { takeoffFrame (last frame on the ground), landingFrame (first
// frame back on it), tTakeoff, tLanding, rough: the H_AIR times,
// kink: { takeoff, landing } } or null. heightM: the athlete's height.
export function findFlight(w, heightM = 1.78) {
  const low = Array.from({ length: w.n }, (_, i) => {
    const a = w.Y[15][i], b = w.Y[16][i];
    return isNum(a) && isNum(b) ? Math.min(a, b) : isNum(a) ? a : b;
  });
  const hip = Array.from({ length: w.n }, (_, i) => mid(w.Y[11][i], w.Y[12][i]));
  // A frame with no ankle at all keeps the state of the frame before.
  const air = [];
  for (let i = 0; i < w.n; i++) air.push(isNum(low[i]) ? low[i] > H_AIR : i > 0 ? air[i - 1] : false);
  let best = null;
  for (const [a, b] of runs(air)) {
    if (a === 0 || b === w.n - 1) continue; // must start and end on the ground
    const dur = w.t[b + 1] - w.t[a - 1];
    if (dur < FLIGHT_MIN || dur > FLIGHT_MAX) continue;
    let peak = -Infinity;
    for (let i = a; i <= b; i++) if (isNum(hip[i])) peak = Math.max(peak, hip[i]);
    const rise = peak - hip[a - 1];
    if (!(rise >= MIN_HIP_RISE)) continue;
    if (!best || rise > best.rise) best = { a, b, rise };
  }
  if (!best) return null;
  const { a, b } = best;
  const roughTo = crossing(w.t[a - 1], low[a - 1], w.t[a], low[a], H_AIR);
  const roughLd = crossing(w.t[b], low[b], w.t[b + 1], low[b + 1], H_AIR);
  // The kink can't be past the middle of the flight.
  const half = (roughLd - roughTo) / 2;
  const yMax = TOE_MAX * heightM;
  // The kink search reads confident ankle points only (a flicker to the
  // other foot or the knee comes with a low score). No smoothing: a rolling
  // median rounds the corner off and costs more than it saves.
  const sure = (a) => Array.from(w.Y[a], (v, i) => (w.s[a][i] >= CONTACT_SCORE ? v : NaN));
  const s15 = sure(15), s16 = sure(16);
  const lowC = Array.from({ length: w.n }, (_, i) => {
    const a = s15[i], b = s16[i];
    return isNum(a) && isNum(b) ? Math.min(a, b) : isNum(a) ? a : b;
  });
  const kTo = refineKink(w.t, lowC, roughTo + KINK_SEARCH.takeoff[0], Math.min(roughTo + KINK_SEARCH.takeoff[1], roughTo + half), -1, yMax);
  const kLd = refineKink(w.t, lowC, Math.max(roughLd + KINK_SEARCH.landing[0], roughLd - half), roughLd + KINK_SEARCH.landing[1], 1, yMax);
  const tTakeoff = kTo ? kTo.t : roughTo;
  const tLanding = kLd ? kLd.t : roughLd;
  return {
    takeoffFrame: lastAtOrBefore(w.t, tTakeoff),
    landingFrame: Math.min(w.n - 1, lastAtOrBefore(w.t, tLanding - 1e-9) + 1),
    tTakeoff, tLanding,
    rough: { tTakeoff: roughTo, tLanding: roughLd },
    kink: { takeoff: kTo, landing: kLd },
    lowAnkle: low,
  };
}

// Where to look for the kink, relative to the rough (H_AIR) time, in s. A
// toe-off with the ankle high crosses H_AIR early, so the real takeoff is
// later, and the real landing earlier; a low one crosses it a little late.
export const KINK_SEARCH = { takeoff: [-0.03, 0.09], landing: [-0.09, 0.03] };
// While the toes touch the ground the ankle can be at most this far (as a
// share of body height H) above its standing level. Winter's foot: length
// 0.152 H, the ankle about 0.04 H in front of the heel, so 0.11 H behind
// the toe tip, and 0.039 H above the floor. Up on the tip of the toes the
// ankle is at most sqrt(0.11^2 + 0.039^2) H = 0.117 H off the floor, 0.078 H
// above standing (14 cm for 178 cm). A kink higher than that is the legs
// moving in the air. And the ankle is never below its standing level with
// the toes down: a kink down there is the tracker (MoveNet reads the ankle
// low as the heel lifts), so the fitted height must be at least 0.
export const TOE_MAX = 0.08;

function lastAtOrBefore(t, tq) {
  let lo = 0, hi = t.length - 1;
  if (tq < t[0]) return 0;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= tq) lo = m; else hi = m - 1; }
  return lo;
}

// The kink nearest the flight: the first place, scanning outward from the
// flight (dir +1: forward in time, for landing; dir -1: backward, for
// takeoff), where the ankle's path breaks from its airborne motion.
// Work in u = dir (t - tb), so the airborne side is always u < 0. At each
// candidate time tb, fit by least squares, over u in [-W_AIR, W_GROUND]:
//   y = p + q u + r u^2 + c max(0, u)
// The airborne side gets a curve (the legs tuck after takeoff and reach for
// the floor before landing, so the ankle accelerates hard in the air); c is
// the jump in slope (dy/du) at tb beyond that curve. A toe-off (slow rise,
// then fast rise with the body) and a touchdown (fast fall, then slower)
// both give c > 0. The kink is the first peak of c among candidates whose
// c is KINK_MIN or more, at least KINK_Z standard errors (from the fit's
// own residuals, so jitter doesn't count) and at least KINK_SHARE of the
// biggest such c in the range (so leg motion in the air, which bends the
// path more than a curve can follow, doesn't count either). First, not
// biggest: after a touchdown on the toes the heel slams down a few tens of
// ms later, often a bigger kink, though rarely twice as big. Candidates
// step a quarter frame; the peak is refined with a parabola through its
// three samples. Candidates where the fitted ankle height is outside
// [0, yMax] (m) can't be a contact and are skipped.
// Returns { t, jump, z, y } or null.
export const KINK_MIN = 0.5;     // m/s
export const KINK_Z = 3;
export const KINK_SHARE = 0.5;
export const W_AIR = 0.06;       // s, at least 5 frames
// Ground side: before toe-off the heel rises smoothly for 0.1 s or more, so
// takeoff gets a long window with its own curve (+ d max(0, u)^2 in the
// fit); after a touchdown the heel can slam down within 0.04 s, so landing
// gets a short straight one.
export const W_GROUND = { takeoff: 0.06, landing: 0.025 }; // s, at least 3 frames
export function refineKink(t, y, lo, hi, dir, yMax = Infinity) {
  const n = t.length;
  if (n < 10 || !(hi > lo)) return null;
  const dt = (t[n - 1] - t[0]) / (n - 1);
  const curve = dir < 0;
  const wa = Math.max(W_AIR, 5 * dt), wg = Math.max(curve ? W_GROUND.takeoff : W_GROUND.landing, (curve ? 5 : 3) * dt);
  const step = dt / 4;
  const m = Math.floor((hi - lo) / step) + 1;
  const tc = [], fit = [];
  for (let j = 0; j < m; j++) {
    const tb = dir > 0 ? lo + j * step : hi - j * step;
    const f = hingeFit(t, y, tb, dir, wa, wg, curve);
    tc.push(tb); fit.push(f && f.y <= yMax && f.y >= 0 ? f : null);
  }
  let cMax = 0;
  for (const f of fit) if (f && f.c >= KINK_Z * f.se) cMax = Math.max(cMax, f.c);
  const ok = (f) => f && f.c >= Math.max(KINK_MIN, KINK_SHARE * cMax) && f.c >= KINK_Z * f.se;
  const first = fit.findIndex(ok);
  if (first < 0) return null;
  // Climb to the peak of c from the first significant candidate; it is
  // within W_GROUND (c ramps up as the hinge nears the kink).
  let j = first;
  const last = Math.min(m - 1, first + Math.ceil(wg / step));
  for (let k = first + 1; k <= last; k++) {
    if (!fit[k]) break;
    if (fit[k].c > fit[j].c) j = k;
    else if (fit[k].c < fit[j].c - 2 * fit[j].se) break; // past the peak
  }
  let tk = tc[j];
  if (j > 0 && j < m - 1 && fit[j - 1] && fit[j + 1]) {
    const c0 = fit[j - 1].c, c1 = fit[j].c, c2 = fit[j + 1].c, den = c0 - 2 * c1 + c2;
    if (den < 0) tk += Math.max(-1, Math.min(1, (0.5 * (c0 - c2)) / den)) * (tc[j + 1] - tc[j]);
  }
  return { t: tk, jump: fit[j].c, z: fit[j].c / fit[j].se, y: fit[j].y };
}

// The fit in refineKink at one tb: { c, se, y (fitted height at tb) } or
// null with too few points: fewer than 5 on the airborne side or 3 on the
// ground side (5 with curve, the ground-side curvature term).
function hingeFit(t, y, tb, dir, wa, wg, curve) {
  const lo = dir > 0 ? tb - wa : tb - wg, hi = dir > 0 ? tb + wg : tb + wa;
  const P = curve ? 5 : 4;
  const A = Array.from({ length: P }, () => new Array(P).fill(0)), r = new Array(P).fill(0);
  const pts = [];
  let nAir = 0, nGround = 0;
  for (let i = lastAtOrBefore(t, lo); i < t.length && t[i] <= hi + 1e-12; i++) {
    if (t[i] < lo - 1e-12 || !isNum(y[i])) continue;
    const u = dir * (t[i] - tb);
    const up = u > 0 ? u : 0;
    const x = curve ? [1, u, u * u, up, up * up] : [1, u, u * u, up];
    if (u > 0) nGround++; else nAir++;
    for (let a = 0; a < P; a++) { r[a] += x[a] * y[i]; for (let b = 0; b < P; b++) A[a][b] += x[a] * x[b]; }
    pts.push([x, y[i]]);
  }
  if (nAir < 5 || nGround < (curve ? 5 : 3)) return null;
  const inv = invert(A);
  if (!inv) return null;
  const beta = inv.map((row) => row.reduce((acc, v, b) => acc + v * r[b], 0));
  let sse = 0;
  for (const [x, v] of pts) { const e = v - x.reduce((acc, xv, a) => acc + xv * beta[a], 0); sse += e * e; }
  const dof = pts.length - P;
  const s2 = dof > 0 ? sse / dof : NaN;
  return { c: beta[3], se: Math.sqrt(Math.max(s2 * inv[3][3], 1e-12)), y: beta[0] };
}

// Inverse of a small square matrix (Gauss-Jordan, partial pivoting), or null.
function invert(M) {
  const n = M.length;
  const a = M.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(a[i][c]) > Math.abs(a[p][c])) p = i;
    if (!(Math.abs(a[p][c]) > 1e-15)) return null;
    [a[c], a[p]] = [a[p], a[c]];
    const d = a[c][c];
    for (let j = 0; j < 2 * n; j++) a[c][j] /= d;
    for (let i = 0; i < n; i++) {
      if (i === c) continue;
      const f = a[i][c];
      if (f) for (let j = 0; j < 2 * n; j++) a[i][j] -= f * a[c][j];
    }
  }
  return a.map((row) => row.slice(n));
}

// The plant contact: the last foot to touch down in the 0.6 s before
// takeoff. Its foot may drop out of tracking before takeoff (feet overlap
// in a side view), so it need not last until takeoff. The contact before it
// is the penultimate step (Phase 2).
export function findPlant(contacts, w, takeoffFrame) {
  const tTo = w.t[takeoffFrame];
  const cands = contacts.filter((c) => c.tStart < tTo - 0.04 && c.tStart > tTo - 0.6);
  if (!cands.length) return { plant: null, penultimate: null };
  const plant = cands.reduce((p, c) => (c.tStart > p.tStart ? c : p));
  const before = contacts.filter((c) => c !== plant && c.tStart < plant.tStart - 0.04);
  const penultimate = before.length ? before.reduce((p, c) => (c.tStart > p.tStart ? c : p)) : null;
  return { plant, penultimate };
}
