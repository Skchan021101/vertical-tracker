// Pipeline step 4: pixels per metre from the athlete's body height.
//
// The brief measures standing height in the first frames, but in an approach
// jump the athlete is already running there, and pose models have no heel or
// head-top point. Segment lengths don't depend on posture, so instead:
//
//   pxPerM = (thigh_px + shank_px + trunk_px) / ((0.245 + 0.246 + 0.288) * H)
//
// where the fractions are Winter's (2009) segment lengths as a share of body
// height H: thigh = hip to knee, shank = knee to ankle, trunk = hip to
// shoulder. In a side view a segment can only look shorter than it is (when
// it points toward the camera), so each length is taken as a high percentile
// over the clip rather than the median.

import { percentile, isNum, smoothSegments } from './signal.js';
import { LEG_CHAINS } from './clean.js';

export const WINTER = { thigh: 0.245, shank: 0.246, trunk: 0.288 };
export const WINTER_SUM = WINTER.thigh + WINTER.shank + WINTER.trunk; // 0.779
const PCT = 0.8;

const dist = (tr, a, b, i) => Math.hypot(tr.x[a][i] - tr.x[b][i], tr.y[a][i] - tr.y[b][i]);

// Tracks are lightly smoothed first (whole clip, 6 Hz): keypoint jitter
// otherwise inflates a high percentile of a length. Smoothing across takeoff
// is harmless here because only lengths are read, never timing.
export function segmentLengths(raw) {
  const tr = { n: raw.n, x: raw.x.map((a) => smoothSegments(a, raw.t, [], 6)), y: raw.y.map((a) => smoothSegments(a, raw.t, [], 6)) };
  const thigh = [], shank = [], trunk = [];
  for (let i = 0; i < tr.n; i++) {
    let th = NaN, sh = NaN;
    for (const [hip, knee, ank] of LEG_CHAINS) {
      const a = dist(tr, hip, knee, i), b = dist(tr, knee, ank, i);
      if (isNum(a)) th = isNum(th) ? Math.max(th, a) : a;
      if (isNum(b)) sh = isNum(sh) ? Math.max(sh, b) : b;
    }
    thigh.push(th); shank.push(sh);
    const hx = mid(tr.x[11][i], tr.x[12][i]), hy = mid(tr.y[11][i], tr.y[12][i]);
    const sx = mid(tr.x[5][i], tr.x[6][i]), sy = mid(tr.y[5][i], tr.y[6][i]);
    trunk.push(Math.hypot(hx - sx, hy - sy));
  }
  return { thigh: percentile(thigh, PCT), shank: percentile(shank, PCT), trunk: percentile(trunk, PCT) };
}

// heightM: body height in metres.
export function bodyScale(tr, heightM) {
  const seg = segmentLengths(tr);
  const sum = seg.thigh + seg.shank + seg.trunk;
  if (!(sum > 0) || !(heightM > 0)) return null;
  return { pxPerM: sum / (WINTER_SUM * heightM), method: 'body segments', segmentsPx: seg, heightM };
}

// Midpoint of two values, or the one that exists.
export function mid(a, b) {
  if (isNum(a) && isNum(b)) return (a + b) / 2;
  return isNum(a) ? a : b;
}
