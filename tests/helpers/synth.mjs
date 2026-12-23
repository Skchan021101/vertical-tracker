// Synthetic MoveNet-style keypoints for a side-view approach jump with known
// event times. Same kinematics as tools/synth_jump.py (which renders it as a
// video), so tests here and the rendered clip share one ground truth.
//
// Athlete faces right (+x), so the camera sees the left side: left = near.
// Coordinates are image pixels (y down), K px per cm, ground at y = GROUND.

const K = 1.7, GROUND = 500;
const G = 981; // cm/s^2
const H = 178; // cm
const THIGH = 0.245 * H, SHANK = 0.246 * H, ANKLE_H = 0.039 * H;
const TORSO = 0.288 * H, UPPER = 0.186 * H, FORE = 0.146 * H;
const STAND_HIP = THIGH + SHANK + ANKLE_H;
export const T_OFF = 0.9;
const T_LAND0 = 1.5;
const V0 = (G * (T_LAND0 - T_OFF)) / 2; // takeoff speed of the hip, cm/s

const lerp = (a, b, u) => a + (b - a) * u;
// Swing profile: starts at rest, still moving when the foot strikes (a real
// footfall stops abruptly), so each touchdown has an exact time.
const swing = (u) => 0.7 * u * u * (3 - 2 * u) + 0.3 * u;
const ease = (u) => { u = Math.max(0, Math.min(1, u)); return u * u * (3 - 2 * u); };
function keyed(t, keys) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let k = 1; k < keys.length; k++) {
    const [t0, v0] = keys[k - 1], [t1, v1] = keys[k];
    if (t <= t1) return lerp(v0, v1, ease((t - t0) / (t1 - t0)));
  }
  return keys[keys.length - 1][1];
}

// Foot paths: [t, x, lift]; each key ends a segment, lift = peak swing height.
const NEAR = [[0, 40, 0], [0.12, 40, 0], [0.35, 175, 18], [0.6, 175, 0], [0.72, 268, 12], [0.9, 268, 0]];
const FAR = [[0, 95, 0], [0.2, 95, 0], [0.6, 252, 22], [0.9, 252, 0]];

export function makeJump({ landDrop = 0 } = {}) {
  // landDrop (cm): hip lands this much lower than it took off (bent knees),
  // which lengthens the flight: the hip falls h + landDrop after the apex.
  const tUp = V0 / G;
  const rise = (V0 * V0) / (2 * G);
  const tDown = Math.sqrt((2 * (rise + landDrop)) / G);
  const tLand = T_OFF + tUp + tDown;
  const shift = tLand - T_LAND0; // later keys move by this much
  const after = (keys) => keys.map(([t, v]) => [t > T_LAND0 - 1e-9 ? t + shift : t, v]);

  const hipX = (t) => (t >= T_OFF && t <= tLand)
    ? 262 + ((t - T_OFF) / (tLand - T_OFF)) * 30
    : keyed(t, after([[0, 70], [0.6, 230], [0.78, 250], [0.9, 262], [1.5, 292], [1.8, 300], [2.2, 300]]));
  const hipY = (t) => {
    if (t >= T_OFF && t <= tLand) { const s = t - T_OFF; return STAND_HIP + 4 + V0 * s - (G * s * s) / 2; }
    return keyed(t, after([[0, STAND_HIP - 6], [0.2, STAND_HIP - 4], [0.4, STAND_HIP - 12], [0.6, STAND_HIP - 18],
      [0.78, STAND_HIP - 36], [0.9, STAND_HIP + 4], [1.5, STAND_HIP + 4 - landDrop], [1.65, STAND_HIP - 26 - landDrop],
      [2.0, STAND_HIP - 2], [2.2, STAND_HIP - 2]]));
  };
  const foot = (t, path, side) => {
    if (t > T_OFF && t < tLand) {
      const u = (t - T_OFF) / (tLand - T_OFF);
      // Feet hang 10 cm above their rest level at takeoff and touchdown (toes
      // last and first); with a deep landing the legs are bent, so the feet
      // rise relative to the hip by landDrop over the flight.
      return [hipX(t) + (side === 'near' ? 6 : -4) - 10 * Math.sin(Math.PI * u), hipY(t) - (THIGH + SHANK) + 6 + 6 * Math.sin(Math.PI * u) + landDrop * u];
    }
    if (t >= tLand) return [hipX(tLand) + (side === 'near' ? 8 : -6), ANKLE_H];
    if (t <= path[0][0]) return [path[0][1], ANKLE_H];
    for (let k = 1; k < path.length; k++) {
      const [t0, x0] = path[k - 1], [t1, x1, l1] = path[k];
      if (t <= t1) { const u = (t - t0) / (t1 - t0); return [lerp(x0, x1, swing(u)), ANKLE_H + Math.sin(Math.PI * u) * l1]; }
    }
    return [path[path.length - 1][1], ANKLE_H];
  };
  const armAngle = (t) => {
    const swing = 25 * Math.sin((2 * Math.PI * t) / 0.6);
    return t > 0.45 ? keyed(t, after([[0, swing], [0.45, 20], [0.62, -70], [0.75, -75], [0.9, 150], [1.2, 165], [1.5, 60], [1.8, 10], [2.2, 5]])) : swing;
  };
  const lean = (t) => keyed(t, after([[0, 12], [0.6, 18], [0.78, 32], [0.9, 8], [1.5, 5], [1.65, 22], [2.0, 8], [2.2, 6]]));

  // Up on the toes when the leg can't reach: the ankle rises toward the hip.
  const reach = (hip, ank) => {
    const L = THIGH + SHANK - 0.01;
    const dx = ank[0] - hip[0], dy = ank[1] - hip[1], d = Math.hypot(dx, dy);
    return d <= L ? ank : [hip[0] + (dx * L) / d, hip[1] + (dy * L) / d];
  };
  const knee = (hip, ank) => {
    const dx = ank[0] - hip[0], dy = ank[1] - hip[1];
    const d = Math.min(Math.hypot(dx, dy), THIGH + SHANK - 0.01);
    const a = Math.atan2(dy, dx);
    const off = Math.acos(Math.max(-1, Math.min(1, (THIGH * THIGH + d * d - SHANK * SHANK) / (2 * THIGH * d))));
    const c1 = [hip[0] + THIGH * Math.cos(a + off), hip[1] + THIGH * Math.sin(a + off)];
    const c2 = [hip[0] + THIGH * Math.cos(a - off), hip[1] + THIGH * Math.sin(a - off)];
    return c1[0] > c2[0] ? c1 : c2;
  };

  // Pose at time t, in cm (y up).
  function poseCm(t) {
    const hip = [hipX(t), hipY(t)];
    const ln = (lean(t) * Math.PI) / 180;
    const sho = [hip[0] + TORSO * Math.sin(ln), hip[1] + TORSO * Math.cos(ln)];
    const head = [sho[0] + 22 * Math.sin(ln * 0.6) + 4, sho[1] + 22 * Math.cos(ln * 0.6)];
    const legs = {};
    for (const side of ['near', 'far']) {
      const ank = reach(hip, foot(t, side === 'near' ? NEAR : FAR, side));
      legs[side] = { knee: knee(hip, ank), ank };
    }
    const a = (armAngle(t) * Math.PI) / 180;
    const elb = [sho[0] + UPPER * Math.sin(a), sho[1] - UPPER * Math.cos(a)];
    const a2 = a + (20 * Math.PI) / 180;
    const wri = [elb[0] + FORE * Math.sin(a2), elb[1] - FORE * Math.cos(a2)];
    return { hip, sho, head, legs, elb, wri };
  }

  return {
    tLand, poseCm,
    truth: {
      penultimate: 0.6, plant: 0.72, lowest: 0.78, takeoff: T_OFF, landing: tLand,
      flightTime: tLand - T_OFF,
      hipRise: rise / 100, // m
      standHip: STAND_HIP / 100,
      heightM: H / 100,
    },
  };
}

// Seeded normal noise (Box-Muller on a small LCG), so tests are repeatable.
function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

// MoveNet-format frames: [{ i, t, kps: 17 x [x, y, score] }] in pixels.
// noise: px standard deviation; swaps: [[from, to]] frame ranges where the
// model swaps left / right legs; dropouts: [[from, to, [kp...]]] frames where
// those keypoints get a low score and a wild position.
export function synthFrames({ fps = 240, duration = 2.2, noise = 0, seed = 1, swaps = [], dropouts = [], landDrop = 0, t0 = 0 } = {}) {
  const jump = makeJump({ landDrop });
  const n = Math.round(duration * fps);
  const rand = rng(seed);
  const P = ([x, y]) => [x * K, GROUND - y * K];
  const frames = [];
  for (let i = 0; i < n; i++) {
    const t = t0 + i / fps;
    const p = jump.poseCm(i / fps);
    const head = P(p.head), r = 11 * K;
    const kps = new Array(17);
    kps[0] = [head[0] + r, head[1] + 0.1 * r, 0.9];           // nose
    kps[1] = [head[0] + 0.55 * r, head[1] - 0.1 * r, 0.9];    // left eye (near)
    kps[2] = [head[0] + 0.5 * r, head[1] - 0.1 * r, 0.6];     // right eye (far)
    kps[3] = [head[0] - 0.2 * r, head[1], 0.85];               // left ear
    kps[4] = [head[0] - 0.2 * r, head[1], 0.4];                // right ear
    const sho = P(p.sho), elb = P(p.elb), wri = P(p.wri), hip = P(p.hip);
    kps[5] = [...sho, 0.9]; kps[6] = [sho[0] - 2, sho[1], 0.7];
    kps[7] = [...elb, 0.9]; kps[8] = [elb[0] - 2, elb[1], 0.6];
    kps[9] = [...wri, 0.85]; kps[10] = [wri[0] - 2, wri[1], 0.6];
    kps[11] = [...hip, 0.9]; kps[12] = [hip[0] - 2, hip[1], 0.7];
    kps[13] = [...P(p.legs.near.knee), 0.9]; kps[14] = [...P(p.legs.far.knee), 0.7];
    kps[15] = [...P(p.legs.near.ank), 0.9]; kps[16] = [...P(p.legs.far.ank), 0.7];
    if (noise) for (const k of kps) { k[0] += noise * rand(); k[1] += noise * rand(); }
    if (swaps.some(([a, b]) => i >= a && i <= b)) {
      for (const [l, rr] of [[11, 12], [13, 14], [15, 16]]) [kps[l], kps[rr]] = [kps[rr], kps[l]];
    }
    for (const [a, b, ids] of dropouts) {
      if (i >= a && i <= b) for (const k of ids) kps[k] = [kps[k][0] + 80, kps[k][1] - 60, 0.05];
    }
    frames.push({ i, t, kps });
  }
  return { frames, truth: jump.truth, fps, width: 960, height: 540 };
}
