// Small numerical tools for keypoint tracks. Pure functions, NaN-aware:
// a missing sample is NaN and is skipped or filled, never treated as 0.

export const isNum = Number.isFinite;

export function median(arr) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// p in [0, 1], linear between order statistics.
export function percentile(arr, p) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const k = (a.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k);
  return a[lo] + (a[hi] - a[lo]) * (k - lo);
}

export function mean(arr) {
  let s = 0, n = 0;
  for (const v of arr) if (isNum(v)) { s += v; n++; }
  return n ? s / n : NaN;
}

// Hampel filter: a sample more than nsig robust standard deviations
// (1.4826 x median absolute deviation) from the median of its window is an
// outlier and is replaced by that median.
// A point is only judged with at least two valid neighbours on each side: a
// one-sided window next to a gap would flag ordinary fast motion.
export function hampel(y, half = 3, nsig = 3) {
  const out = Float64Array.from(y);
  for (let i = 0; i < y.length; i++) {
    if (!isNum(y[i])) continue;
    const w = [y[i]];
    let left = 0, right = 0;
    for (let k = Math.max(0, i - half); k < i; k++) if (isNum(y[k])) { w.push(y[k]); left++; }
    for (let k = i + 1; k <= Math.min(y.length - 1, i + half); k++) if (isNum(y[k])) { w.push(y[k]); right++; }
    if (left < 2 || right < 2) continue;
    const m = median(w);
    const mad = 1.4826 * median(w.map((v) => Math.abs(v - m)));
    if (Math.abs(y[i] - m) > nsig * Math.max(mad, 1e-9)) out[i] = m;
  }
  return out;
}

// Rolling median over +-half samples (NaN skipped). Kills runs of jitter
// that a Hampel filter misses, at the cost of rounding sharp corners.
export function rollingMedian(y, half) {
  if (half < 1) return Float64Array.from(y);
  const out = new Float64Array(y.length);
  for (let i = 0; i < y.length; i++) {
    const w = [];
    for (let k = Math.max(0, i - half); k <= Math.min(y.length - 1, i + half); k++) w.push(y[k]);
    out[i] = isNum(y[i]) ? median(w) : NaN;
  }
  return out;
}

// Linear interpolation over runs of NaN no longer than maxGap seconds that
// have a valid sample on both sides. Longer gaps stay NaN.
export function fillGaps(y, t, maxGap = 0.05) {
  const out = Float64Array.from(y);
  let i = 0;
  while (i < y.length) {
    if (isNum(out[i])) { i++; continue; }
    let j = i;
    while (j < y.length && !isNum(out[j])) j++;
    const a = i - 1, b = j; // valid neighbours
    if (a >= 0 && b < y.length && t[b] - t[a] <= maxGap + 1e-9) {
      for (let k = i; k < j; k++) out[k] = out[a] + ((out[b] - out[a]) * (t[k] - t[a])) / (t[b] - t[a]);
    }
    i = j;
  }
  return out;
}

// Second-order Butterworth low-pass (bilinear transform with pre-warping).
// Run forward and backward (filtfilt) it is a zero-phase 4th-order response.
export function butterLowpass(fc, fs) {
  const K = Math.tan((Math.PI * Math.min(fc, fs * 0.45)) / fs);
  const norm = 1 / (1 + Math.SQRT2 * K + K * K);
  const b0 = K * K * norm;
  return { b0, b1: 2 * b0, b2: b0, a1: 2 * (K * K - 1) * norm, a2: (1 - Math.SQRT2 * K + K * K) * norm };
}

function biquad(x, c) {
  const y = new Float64Array(x.length);
  let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0]; // start at rest on the first value
  for (let n = 0; n < x.length; n++) {
    const v = c.b0 * x[n] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[n]; y2 = y1; y1 = v; y[n] = v;
  }
  return y;
}

// Zero-phase filtering with odd-reflection padding at both ends, so a
// segment's ends are not pulled toward zero. A segment shorter than the
// padding is reflected as far as it goes, then continued in a straight line,
// so the filter's start-up transient dies out before the data. y must have
// no NaN.
export function filtfilt(y, c, padlen) {
  const n = y.length;
  if (n < 4) return Float64Array.from(y);
  const p = Math.max(1, padlen);
  const r = Math.min(n - 1, p); // reflected part of the padding
  const ext = new Float64Array(n + 2 * p);
  for (let k = 0; k < r; k++) ext[p - 1 - k] = 2 * y[0] - y[k + 1];
  for (let k = r; k < p; k++) ext[p - 1 - k] = 2 * ext[p - k] - ext[p - k + 1];
  ext.set(y, p);
  for (let k = 0; k < r; k++) ext[p + n + k] = 2 * y[n - 1] - y[n - 2 - k];
  for (let k = r; k < p; k++) ext[p + n + k] = 2 * ext[p + n + k - 1] - ext[p + n + k - 2];
  const fwd = biquad(ext, c);
  fwd.reverse();
  const back = biquad(fwd, c);
  back.reverse();
  return back.subarray(p, p + n);
}

// Low-pass each segment on its own: bounds are the first index of each
// segment after the first (e.g. the plant, takeoff and landing frames), so
// nothing is smoothed across them. NaN inside a segment is interpolated for
// the filter and put back afterwards.
export function smoothSegments(y, t, bounds, fc) {
  const out = Float64Array.from(y);
  const fs = 1 / median(Array.from({ length: t.length - 1 }, (_, i) => t[i + 1] - t[i]));
  if (!(fs > 0) || !(fc > 0)) return out;
  const c = butterLowpass(fc, fs);
  const pad = Math.ceil((3 * fs) / fc);
  const cuts = [0, ...bounds.filter((b) => b > 0 && b < y.length).sort((a, b) => a - b), y.length];
  for (let s = 0; s + 1 < cuts.length; s++) {
    const a = cuts[s], b = cuts[s + 1];
    if (b - a < 1) continue;
    const seg = Array.from(y.slice(a, b));
    const ts = Array.from(t.slice(a, b));
    if (!seg.some(isNum)) continue;
    // Extend the ends flat, then interpolate interior gaps of any length.
    const first = seg.findIndex(isNum), last = seg.length - 1 - [...seg].reverse().findIndex(isNum);
    for (let k = 0; k < first; k++) seg[k] = seg[first];
    for (let k = last + 1; k < seg.length; k++) seg[k] = seg[last];
    const filled = fillGaps(seg, ts, Infinity);
    const sm = filtfilt(filled, c, pad);
    for (let k = 0; k < seg.length; k++) out[a + k] = isNum(y[a + k]) ? sm[k] : NaN;
  }
  return out;
}

// Velocity by a centred difference over +-k samples, using real times.
export function windowDiff(y, t, k = 1) {
  const n = y.length, out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - k), b = Math.min(n - 1, i + k);
    if (b > a && isNum(y[a]) && isNum(y[b])) out[i] = (y[b] - y[a]) / (t[b] - t[a]);
  }
  return out;
}

// Least-squares parabola y = a t^2 + b t + c (t shifted by t0 for stability).
export function fitParabola(ts, ys) {
  const pts = [];
  for (let i = 0; i < ts.length; i++) if (isNum(ts[i]) && isNum(ys[i])) pts.push([ts[i], ys[i]]);
  if (pts.length < 5) return null;
  const t0 = pts[0][0];
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, r0 = 0, r1 = 0, r2 = 0;
  for (const [tt, y] of pts) {
    const x = tt - t0, x2 = x * x;
    s0++; s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2; r0 += y; r1 += x * y; r2 += x2 * y;
  }
  // Solve [s4 s3 s2; s3 s2 s1; s2 s1 s0] [A B C] = [r2 r1 r0] (Cramer).
  const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const M = [[s4, s3, s2], [s3, s2, s1], [s2, s1, s0]];
  const D = det3(M);
  if (!D) return null;
  const col = (j, v) => M.map((row, r) => row.map((x, c) => (c === j ? v[r] : x)));
  const R = [r2, r1, r0];
  const A = det3(col(0, R)) / D, B = det3(col(1, R)) / D, C = det3(col(2, R)) / D;
  // Back to absolute t: a t^2 + b t + c.
  const a = A, b = B - 2 * A * t0, c = A * t0 * t0 - B * t0 + C;
  let ss = 0;
  for (const [tt, y] of pts) ss += (y - (a * tt * tt + b * tt + c)) ** 2;
  return { a, b, c, rms: Math.sqrt(ss / pts.length), n: pts.length, at: (tt) => a * tt * tt + b * tt + c, vertex: -b / (2 * a) };
}

// Time where a linear segment from (t0, y0) to (t1, y1) crosses level.
export function crossing(t0, y0, t1, y1, level) {
  if (y1 === y0) return (t0 + t1) / 2;
  const u = Math.max(0, Math.min(1, (level - y0) / (y1 - y0)));
  return t0 + u * (t1 - t0);
}

// Linear interpolation of y(t) at time tq (t ascending).
export function interpAt(t, y, tq) {
  if (!t.length) return NaN;
  if (tq <= t[0]) return y[0];
  if (tq >= t[t.length - 1]) return y[t.length - 1];
  let lo = 0, hi = t.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] <= tq) lo = m; else hi = m; }
  return y[lo] + ((y[hi] - y[lo]) * (tq - t[lo])) / (t[hi] - t[lo]);
}

// Angle at b between b->a and b->c, degrees. NaN if a point is missing.
export function angleAt(ax, ay, bx, by, cx, cy) {
  const v1x = ax - bx, v1y = ay - by, v2x = cx - bx, v2y = cy - by;
  const n = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (!(n > 0)) return NaN;
  return (Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / n))) * 180) / Math.PI;
}
