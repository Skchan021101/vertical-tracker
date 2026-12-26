// Takeoff and landing times by weighing every candidate time.
//
// Single frames of ankle tracking are noisy, so picking the best-looking
// corner in the ankle's path gives a wild answer now and then. Instead, each
// candidate time gets a probability, from how well "the foot left (or met)
// the ground at this time" explains the whole stretch of path around it.
// The answer is the probability-weighted mean, and the spread is an honest
// uncertainty that the result screen can show.
//
// Model of one foot's ankle height y near a contact change at tb, with
// u = time from tb, positive on the airborne side (s):
//   airborne side: y = p + va u - (g/2) u^2 + bend_a(|u|) + noise
//   ground side:   y = p + vg u              + bend_g(|u|) + noise
//   p   ankle height at tb
//   va  speed with which the ankle leaves (or meets) the ground: the body's,
//       which the hip's flight parabola gives: g |t_apex - tb|
//   vg  the same just inside the contact: the ankle rolling round the ball
//       of the foot, slower than the body
//   bend: any smooth departure (legs tucking, heel rolling), as a random
//       acceleration of strength Q: cov(s, l) = Q s^2 (3 l - s) / 6, s <= l
// Everything is Gaussian, so the probability of the points given tb has a
// closed form: log N(y; mean(tb), C(tb)), with C from the terms above.
// Units m and s throughout; landing is takeoff with time reversed.

import { isNum, fitParabola, median } from './signal.js';

const CONTACT_SCORE = 0.4;  // ankle score needed to count
// What a foot can do, wide on purpose [mean, sd]. p: the ankle is 0 to 14 cm
// above standing while the toes touch (0.078 of body height for a 178 cm
// athlete, from Winter's foot: sqrt(0.11^2 + 0.039^2) - 0.039).
const P_SHARE = [0.039, 0.022];   // p, as a share of body height
const VA_SD = 0.5;                // m/s, ankle against the body's speed
const VG = [1.0, 0.7];            // m/s
const Q = 30;                     // m^2/s^3: 1.7 m/s of speed change in 0.1 s
const FEET_SD = 0.015;            // s, one foot leaving or landing before the other
// Hip height at takeoff minus at landing: people land a little lower.
const DROP = [0.03, 0.05];        // m
const SEARCH = [-0.05, 0.10];     // s from the rough time, into the flight
const WINDOW = [-0.13, 0.15];     // s of path used, likewise
// What the model leaves out: a toe-off is not instant (the foot takes up to
// ~25 ms to reach the body's speed). Added to the spread of the flight time
// so that at least 95% of synthetic errors fall within 2 sd.
const MODEL_SD = 0.008;           // s
const OUTLIER = 0.10;             // m from the foot's median over +-20 ms: a wrong joint, dropped
const DRIFT_S = 0.02;             // s, how long a tracking drift lasts
// Noise levels to choose from (m): frame to frame, and drifting.
const NOISE_FRAME = [0.003, 0.006, 0.012, 0.024, 0.04], NOISE_DRIFT = [0.002, 0.006, 0.012, 0.024];

// log N(r; 0, C) without the constant; C is overwritten by its Cholesky factor.
function logGauss(C, r) {
  const n = r.length, z = new Float64Array(n);
  let out = 0;
  for (let i = 0; i < n; i++) {
    const Ci = C[i];
    for (let j = 0; j <= i; j++) {
      const Cj = C[j];
      let v = Ci[j];
      for (let k = 0; k < j; k++) v -= Ci[k] * Cj[k];
      if (i === j) { if (!(v > 0)) return -Infinity; Ci[i] = Math.sqrt(v); } else Ci[j] = v / Cj[j];
    }
    let v = r[i];
    for (let k = 0; k < i; k++) v -= Ci[k] * z[k];
    z[i] = v / Ci[i];
    out -= 0.5 * z[i] * z[i] + Math.log(Ci[i]);
  }
  return out;
}

// Log-probability of one foot's points for contact change at each time in
// tbs. pts: [[t, y]]; into: +1 if the flight is at later t (takeoff), -1 at
// earlier t (landing); body: { apex (s), g (m/s^2) } from the hip.
function footLogLik(pts, tbs, into, body, heightM, [sn, sd]) {
  const n = pts.length;
  const pm = P_SHARE[0] * heightM, pv = (P_SHARE[1] * heightM) ** 2;
  return tbs.map((tb) => {
    const u = pts.map(([t]) => into * (t - tb));
    const va = body.g * Math.abs(body.apex - tb);
    const r = pts.map(([, y], i) => y - pm - (u[i] > 0 ? va * u[i] - (body.g / 2) * u[i] * u[i] : VG[0] * u[i]));
    const C = [];
    for (let i = 0; i < n; i++) {
      const row = new Float64Array(n);
      for (let j = 0; j <= i; j++) {
        let c = pv + sd * sd * Math.exp(-Math.abs(pts[i][0] - pts[j][0]) / DRIFT_S);
        if ((u[i] > 0) === (u[j] > 0)) {
          const a = Math.abs(u[i]), b = Math.abs(u[j]), s = Math.min(a, b), l = Math.max(a, b);
          c += (u[i] > 0 ? VA_SD : VG[1]) ** 2 * a * b + (Q * s * s * (3 * l - s)) / 6;
        }
        row[j] = c;
      }
      row[i] += sn * sn;
      C.push(row);
    }
    return logGauss(C, r);
  });
}

// log of the probability that the last foot leaves (first foot lands) at
// each tbs. Each foot has its own time, close to the other's.
function edgeLogProb(w, rough, into, body, half, heightM, step) {
  const tbs = [];
  for (let s = SEARCH[0]; s <= Math.min(SEARCH[1], half); s += step) tbs.push(rough + into * s);
  const feet = [15, 16].map((a) => {
    const pts = [];
    for (let i = 0; i < w.n; i++) {
      const s = into * (w.t[i] - rough);
      if (s >= WINDOW[0] && s <= Math.min(WINDOW[1], half) && isNum(w.Y[a][i]) && w.s[a][i] >= CONTACT_SCORE) pts.push([w.t[i], w.Y[a][i]]);
    }
    // Thin very high frame rates: 70 points say enough.
    const good = dropOutliers(pts), k = Math.ceil(good.length / 70);
    return good.filter((_, i) => i % k === 0);
  }).filter((p) => p.length >= 5);
  if (!feet.length) return null;
  const coarse = tbs.filter((_, i) => i % Math.max(1, Math.round(0.012 / step)) === 0);
  // Likeliest noise level: climb the grid from its middle to a neighbour
  // that explains the feet better, until none does.
  const seen = new Map();
  const at = (i, j) => {
    if (i < 0 || j < 0 || i >= NOISE_FRAME.length || j >= NOISE_DRIFT.length) return -Infinity;
    const key = i * 10 + j;
    if (!seen.has(key)) seen.set(key, feet.reduce((L, f) => L + logSum(footLogLik(f, coarse, into, body, heightM, [NOISE_FRAME[i], NOISE_DRIFT[j]])), 0));
    return seen.get(key);
  };
  let ni = 2, nj = 1;
  for (;;) {
    let best = [ni, nj];
    for (const [i, j] of [[ni - 1, nj], [ni + 1, nj], [ni, nj - 1], [ni, nj + 1]]) if (at(i, j) > at(...best)) best = [i, j];
    if (best[0] === ni && best[1] === nj) break;
    [ni, nj] = best;
  }
  const noise = [NOISE_FRAME[ni], NOISE_DRIFT[nj]];
  const ll = feet.map((f) => footLogLik(f, tbs, into, body, heightM, noise));
  if (ll.length === 1) return { tbs, lp: ll[0] };
  // tbs run into the flight, so the later index is the foot that leaves
  // last (or lands first): the one that times the flight.
  const m = tbs.length, lp = new Array(m).fill(-Infinity);
  for (let i = 0; i < m; i++) {
    const terms = [];
    for (let j = 0; j <= i; j++) {
      const d = ((i - j) * step) / FEET_SD, pr = -0.5 * d * d;
      terms.push(ll[0][i] + ll[1][j] + pr);
      if (j < i) terms.push(ll[0][j] + ll[1][i] + pr);
    }
    lp[i] = logSum(terms);
  }
  return { tbs, lp };
}

function dropOutliers(pts) {
  return pts.filter(([t, y]) => Math.abs(y - median(pts.filter((q) => Math.abs(q[0] - t) <= 0.02).map((q) => q[1]))) <= OUTLIER);
}

function logSum(a) {
  let m = -Infinity;
  for (const v of a) if (v > m) m = v;
  if (m === -Infinity) return m;
  let s = 0;
  for (const v of a) s += Math.exp(v - m);
  return m + Math.log(s);
}

// Takeoff and landing together. w: world tracks; rough: { tTakeoff,
// tLanding } to search around. The two are tied by the hip: with the hip on
// its parabola, landing (tl) later after the apex than takeoff (to) was
// before it means the hip landed lower, by
//   drop = (g/2) ((tl - apex)^2 - (apex - to)^2)
// Returns { tTakeoff, tLanding, sdTakeoff, sdLanding, sdFlight } (s) or null.
export function weighEvents(w, rough, heightM = 1.78) {
  const T = rough.tLanding - rough.tTakeoff;
  const ts = [], ys = [];
  for (let i = 0; i < w.n; i++) {
    const s = (w.t[i] - rough.tTakeoff) / T, h = (w.Y[11][i] + w.Y[12][i]) / 2;
    if (s > 0.2 && s < 0.8 && isNum(h)) { ts.push(w.t[i]); ys.push(h); }
  }
  const par = ts.length >= 4 ? fitParabola(ts, ys) : null;
  if (!par || !(par.a < 0)) return null;
  const body = { apex: par.vertex, g: -2 * par.a };
  if (!(body.apex > rough.tTakeoff && body.apex < rough.tLanding)) return null;
  const dt = (w.t[w.n - 1] - w.t[0]) / (w.n - 1);
  const step = Math.min(0.004, Math.max(0.002, dt / 2));
  const A = edgeLogProb(w, rough.tTakeoff, 1, body, 0.45 * T, heightM, step);
  const B = edgeLogProb(w, rough.tLanding, -1, body, 0.45 * T, heightM, step);
  if (!A || !B) return null;
  const mA = Math.max(...A.lp), mB = Math.max(...B.lp);
  let W = 0, a1 = 0, a2 = 0, b1 = 0, b2 = 0, f2 = 0;
  A.tbs.forEach((to, i) => B.tbs.forEach((tl, j) => {
    const drop = (body.g / 2) * ((tl - body.apex) ** 2 - (body.apex - to) ** 2);
    const p = Math.exp(A.lp[i] - mA + B.lp[j] - mB - 0.5 * ((drop - DROP[0]) / DROP[1]) ** 2);
    W += p; a1 += p * to; b1 += p * tl; a2 += p * to * to; b2 += p * tl * tl; f2 += p * (tl - to) ** 2;
  }));
  if (!(W > 0)) return null;
  const to = a1 / W, tl = b1 / W, sd = (m2, m) => Math.sqrt(Math.max(0, m2 / W - m * m));
  return { tTakeoff: to, tLanding: tl, sdTakeoff: sd(a2, to), sdLanding: sd(b2, tl), sdFlight: Math.hypot(sd(f2, tl - to), MODEL_SD) };
}
