// Pipeline step 3, light part: turn the raw keypoint frames into clean tracks
// for event detection. Order matters: drop low-confidence points, put each
// leg and arm back on one consistent side (pose models swap left and right
// in side views), remove outliers, then fill short gaps. No low-pass
// smoothing here: that happens per segment once the events are known, so it
// never crosses takeoff or landing (see analyze.js).

import { hampel, fillGaps, isNum } from './signal.js';

export const MIN_SCORE = 0.2;
export const MAX_GAP_S = 0.05; // fill gaps up to 50 ms

// Chains that can be swapped as a whole: [left indices, right indices].
// The hips go with the legs, the shoulders with the arms.
export const LEG_CHAINS = [[11, 13, 15], [12, 14, 16]];
export const ARM_CHAINS = [[5, 7, 9], [6, 8, 10]];

// frames: [{ t, kps: 17 x [x, y, score] }] -> { t, x, y, s } with x[k][i].
export function toTracks(frames) {
  const n = frames.length;
  const t = Float64Array.from(frames, (f) => f.t);
  const x = [], y = [], s = [];
  for (let k = 0; k < 17; k++) {
    x.push(Float64Array.from(frames, (f) => f.kps[k][0]));
    y.push(Float64Array.from(frames, (f) => f.kps[k][1]));
    s.push(Float64Array.from(frames, (f) => f.kps[k][2]));
  }
  return { n, t, x, y, s };
}

export function gate(tr, minScore = MIN_SCORE) {
  for (let k = 0; k < 17; k++) {
    for (let i = 0; i < tr.n; i++) if (!(tr.s[k][i] >= minScore)) { tr.x[k][i] = NaN; tr.y[k][i] = NaN; }
  }
  return tr;
}

function swapChain(tr, [A, B], i) {
  for (let j = 0; j < A.length; j++) {
    for (const arr of [tr.x, tr.y, tr.s]) { const v = arr[A[j]][i]; arr[A[j]][i] = arr[B[j]][i]; arr[B[j]][i] = v; }
  }
}

// Keep each chain on one side: at every frame compare keeping the labels
// with swapping them, against where each chain was predicted to be (last
// position plus last movement), using the distal joints (knee + ankle,
// elbow + wrist). Swap when that is clearly closer. Returns frames swapped.
export function repairSides(tr, chains) {
  const [A, B] = chains;
  const joints = [1, 2]; // positions in the chain: knee/elbow, ankle/wrist
  const swapped = [];
  const pt = (k, i) => [tr.x[k][i], tr.y[k][i]];
  const pred = (k, i) => {
    const p1 = pt(k, i - 1);
    if (i < 2) return p1;
    const p2 = pt(k, i - 2);
    if (!isNum(p2[0]) || !isNum(p1[0])) return p1;
    return [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
  };
  const d = (p, q) => (isNum(p[0]) && isNum(q[0]) ? Math.hypot(p[0] - q[0], p[1] - q[1]) : NaN);
  for (let i = 1; i < tr.n; i++) {
    let keep = 0, swap = 0, used = 0;
    for (const j of joints) {
      const pa = pred(A[j], i), pb = pred(B[j], i), ca = pt(A[j], i), cb = pt(B[j], i);
      const k1 = d(ca, pa) + d(cb, pb), s1 = d(ca, pb) + d(cb, pa);
      if (isNum(k1) && isNum(s1)) { keep += k1; swap += s1; used++; }
    }
    if (used && swap < 0.7 * keep) { swapChain(tr, chains, i); swapped.push(i); }
  }
  return swapped;
}

// The whole light clean. Returns new tracks plus what was changed.
export function cleanTracks(frames, { minScore = MIN_SCORE, maxGap = MAX_GAP_S } = {}) {
  const tr = gate(toTracks(frames), minScore);
  const legSwaps = repairSides(tr, LEG_CHAINS);
  const armSwaps = repairSides(tr, ARM_CHAINS);
  for (let k = 0; k < 17; k++) {
    tr.x[k] = fillGaps(hampel(tr.x[k], 3, 3), tr.t, maxGap);
    tr.y[k] = fillGaps(hampel(tr.y[k], 3, 3), tr.t, maxGap);
  }
  return { ...tr, legSwaps, armSwaps };
}

// Which chain (0 = labelled left, 1 = right) is nearer the camera over
// frames [a, b]: the one the model is more confident about.
export function nearChain(tr, chains, a = 0, b = tr.n - 1) {
  const score = (chain) => {
    let sum = 0, cnt = 0;
    for (const k of chain) for (let i = a; i <= b; i++) { sum += tr.s[k][i]; cnt++; }
    return cnt ? sum / cnt : 0;
  };
  const s0 = score(chains[0]), s1 = score(chains[1]);
  return { near: s0 >= s1 ? 0 : 1, scores: [s0, s1] };
}
