// Synthetic side-view approach jump with known event times, for tests.
// The single source of the synthetic kinematics: tools/synth-poses.mjs dumps
// these poses and tools/synth_jump.py only draws them, so the rendered clip
// and the tests share one ground truth.
//
// Athlete faces right (+x), so the camera sees the left side: left = near.
// poseCm works in cm with y up from the floor; synthFrames returns MoveNet-
// style keypoints in image pixels (y down), K px per cm, floor at y = GROUND.
//
// Feet are rigid: at push-off the foot rolls up onto the ball (the heel
// lifts and the ankle swings up on an arc around the ball) until the toes
// leave the ground at takeoff; at landing the toes touch first and the heel
// drops. How high the ankle is at toe-off depends on the foot (toeD, the
// ankle-to-ball distance) and the push-off angle (toeAngle).

const K = 1.7, GROUND = 500;
const G = 981; // cm/s^2
const H = 178; // cm
const THIGH = 0.245 * H, SHANK = 0.246 * H, ANKLE_H = 0.039 * H;
const TORSO = 0.288 * H, UPPER = 0.186 * H, FORE = 0.146 * H;
const LEG = THIGH + SHANK;
const STAND_HIP = LEG + ANKLE_H;
export const T_OFF = 0.9;
const T_LAND0 = 1.5;
const V0 = (G * (T_LAND0 - T_OFF)) / 2; // takeoff speed of the hip, cm/s
const BLEND = 0.1; // s for the legs to go from "with the body" to hanging

const lerp = (a, b, u) => a + (b - a) * u;
const clamp01 = (u) => Math.max(0, Math.min(1, u));
// Swing profile: starts at rest, still moving when the foot strikes (a real
// footfall stops abruptly), so each touchdown has an exact time.
const swing = (u) => 0.7 * u * u * (3 - 2 * u) + 0.3 * u;
const ease = (u) => { u = clamp01(u); return u * u * (3 - 2 * u); };
function keyed(t, keys) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let k = 1; k < keys.length; k++) {
    const [t0, v0] = keys[k - 1], [t1, v1] = keys[k];
    if (t <= t1) return lerp(v0, v1, ease((t - t0) / (t1 - t0)));
  }
  return keys[keys.length - 1][1];
}
// Cubic Hermite from (t0, p0, slope m0) to (t1, p1, slope m1).
function hermite(t, t0, p0, m0, t1, p1, m1) {
  const h = t1 - t0, u = (t - t0) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * h * m1;
}
// Rotate (x, y) clockwise by a (y up): what a foot does when the heel lifts.
const rotCW = ([x, y], a) => [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)];

// Foot paths before takeoff: [t, x, lift]; each key ends a segment, lift =
// peak swing height. x is the ankle's x with the foot flat.
const NEAR0 = [[0, 40, 0], [0.12, 40, 0], [0.35, 175, 18], [0.6, 175, 0], [0.72, 268, 12], [0.9, 268, 0]];
const FAR0 = [[0, 95, 0], [0.2, 95, 0], [0.6, 252, 22], [0.9, 252, 0]];
const LAND_X = { near: 8, far: -6 }; // landing ankle x relative to the hip

// Run-up for the Phase 2 tests. Contacts alternate near, far, near:
//   third-last (x1, t1) -> penultimate (x2, t2) -> plant (x3, t3)
// Options: penStep = x2 - x1, finalStep = x3 - x2 (cm); tPen = t2 - t1,
// tFinal = t3 - t2 (s); speed: hip speed from t1 to t3 (cm/s, constant);
// hipDrop: hip height at t1 minus at t2 (cm, falling steadily). The plant is
// where and when it is in the default jump, so everything after it matches.
function runUp({ penStep = 140, finalStep = 50, tPen = 0.3, tFinal = 0.16, speed = 350, hipDrop = 12 }) {
  const x3 = 268, t3 = 0.72, x2 = x3 - finalStep, t2 = t3 - tFinal, x1 = x2 - penStep, t1 = t2 - tPen;
  const x0 = x1 - 110, up = 0.15; // the step before, and how long a running contact lasts
  return {
    near: [[t1 - 0.3, x1 - 220, 0], [t1, x1, 15], [t1 + up, x1, 0], [t3, x3, 14], [0.9, x3, 0]],
    far: [[t1 - 0.12, x0, 0], [t2, x2, 16], [0.9, x2, 0]],
    contacts: [[t1, x1], [t2, x2], [t3, x3]].map(([t, x]) => ({ t, x: x / 100 })),
    t1, t2, t3, speed, hipDrop, hipAtPlant: x3 - 35,
  };
}

export function makeJump({
  landDrop = 0,      // cm: hips land this much lower than at takeoff (bent knees)
  toeD = 13,         // cm: ankle to ball of the foot, horizontally, foot flat
  toeAngle = 55,     // deg: foot angle when the toes leave the ground
  heelRise = 0.12,   // s: heel lift before takeoff
  landAngle = null,  // deg: foot angle at touchdown (default 0.8 x toeAngle)
  heelDrop = 0.08,   // s: heel lowering after touchdown
  softOff = 0,       // s: time the foot takes to reach the body's speed after toe-off
  offStagger = 0,    // s: the far foot leaves this much before the near one
  landStagger = 0,   // s: the far foot lands this much after the near one
  approach = null,   // a realistic run-up with known steps, see runUp()
} = {}) {
  const run = approach && runUp(approach);
  const NEAR = run ? run.near : NEAR0, FAR = run ? run.far : FAR0;
  const R = Math.hypot(toeD, ANKLE_H), phi0 = Math.atan2(ANKLE_H, toeD);
  const thTo = (toeAngle * Math.PI) / 180;
  const thLand = ((landAngle ?? 0.8 * toeAngle) * Math.PI) / 180;
  // Ankle (cm, y up) for a foot pivoting on the ball at P, foot angle th.
  const onBall = (P, th) => [P[0] - R * Math.cos(phi0 + th), R * Math.sin(phi0 + th)];
  const pathX = (path) => path[path.length - 1][1];
  const ballTo = { near: [pathX(NEAR) + toeD, 0], far: [pathX(FAR) + toeD, 0] };
  const ankTo = { near: onBall(ballTo.near, thTo), far: onBall(ballTo.far, thTo) };

  // Hip at takeoff: legs straight (0.3 cm short of full length) to the
  // farther-reaching ankle.
  const HIPX_TO = 262;
  // Upward speed of the ankle as the toes leave, from the foot's rotation.
  // With softOff the ankle goes from it to the body's speed over softOff, so
  // it falls behind the hip by lag(s); the leg has that much left to extend.
  const vPre = R * Math.cos(phi0 + thTo) * (2 * thTo / heelRise);
  const lag = (s) => (softOff <= 0 ? 0 : (V0 - vPre) * (s < softOff ? s - (s * s) / (2 * softOff) : softOff / 2));
  const reachY = (ank, hx) => ank[1] + Math.sqrt((LEG - 0.3 - lag(softOff)) ** 2 - (ank[0] - hx) ** 2);
  const hipTo = Math.min(reachY(ankTo.near, HIPX_TO), reachY(ankTo.far, HIPX_TO));
  // Flight: hip parabola from hipTo at V0. Landing when the hips are
  // landDrop below takeoff height.
  const tDown = (V0 + Math.sqrt(V0 * V0 + 2 * G * landDrop)) / G;
  const tLand = T_OFF + tDown;
  const hipLand = hipTo - landDrop;
  const vLand = V0 - G * tDown; // negative
  const shift = tLand - T_LAND0; // later keys move by this much
  const after = (keys) => keys.map(([t, v]) => [t > T_LAND0 - 1e-9 ? t + shift : t, v]);

  const hipX = (t) => (run && t < T_OFF)
    ? (t <= run.t3 ? run.hipAtPlant - run.speed * (run.t3 - t) : hermite(t, run.t3, run.hipAtPlant, run.speed, T_OFF, HIPX_TO, 50))
    : (t >= T_OFF && t <= tLand)
    ? HIPX_TO + ((t - T_OFF) / (tLand - T_OFF)) * 30
    : keyed(t, after([[0, 70], [0.6, 230], [0.78, 250], [0.9, HIPX_TO], [1.5, 292], [1.8, 300], [2.2, 300]]));
  const LOW_T = 0.78, LOW = STAND_HIP - 36;
  const hipY = (t) => {
    if (t >= T_OFF && t <= tLand) { const s = t - T_OFF; return hipTo + V0 * s - (G * s * s) / 2; }
    // Hip speed is continuous through takeoff and landing.
    if (t > LOW_T && t < T_OFF) return hermite(t, LOW_T, LOW, 0, T_OFF, hipTo, V0);
    if (t > tLand && t < tLand + 0.15) return hermite(t, tLand, hipLand, vLand, tLand + 0.15, STAND_HIP - 26 - landDrop, 0);
    if (run && t <= LOW_T) return keyed(t, [[run.t1, STAND_HIP - 6], [run.t2, STAND_HIP - 6 - run.hipDrop], [LOW_T, LOW]]);
    return keyed(t, after([[0, STAND_HIP - 6], [0.2, STAND_HIP - 4], [0.4, STAND_HIP - 12], [0.6, STAND_HIP - 18],
      [LOW_T, LOW], [0.9, hipTo], [1.5, hipLand], [1.65, STAND_HIP - 26 - landDrop], [2.0, STAND_HIP - 2], [2.2, STAND_HIP - 2]]));
  };

  // Landing: toes touch first with the foot at thLand on a ball ahead of
  // where the ankle comes to rest.
  const ballLand = { near: [hipX(tLand) + LAND_X.near + toeD, 0], far: [hipX(tLand) + LAND_X.far + toeD, 0] };
  const ankLand = { near: onBall(ballLand.near, thLand), far: onBall(ballLand.far, thLand) };

  // Legs hanging under the hip in mid-flight (u = 0..1 through the flight).
  const hanging = (t, side) => {
    const u = (t - T_OFF) / (tLand - T_OFF);
    return [hipX(t) + (side === 'near' ? 6 : -4) - 10 * Math.sin(Math.PI * u),
      hipY(t) - LEG + 8 + 6 * Math.sin(Math.PI * u) + landDrop * u];
  };

  // Ankle position and foot angle (rad) for one side at time t.
  const foot = (t, side) => {
    const path = side === 'near' ? NEAR : FAR;
    const tOff = side === 'near' ? T_OFF : T_OFF - offStagger;
    const tOn = side === 'near' ? tLand : tLand + landStagger;
    if (t >= tOn) { // toes down, heel dropping, then flat
      const u = clamp01((t - tOn) / heelDrop);
      const th = thLand * (1 - u) ** 2;
      return { ank: onBall(ballLand[side], th), th, ground: true };
    }
    if (t > tOff) { // airborne: leave with the body, hang, meet the ground with the body
      const rigidOff = [ankTo[side][0] + hipX(t) - hipX(tOff), ankTo[side][1] + hipY(t) - hipY(tOff) - lag(t - tOff)];
      const rigidOn = [ankLand[side][0] + hipX(t) - hipX(tOn), ankLand[side][1] + hipY(t) - hipY(tOn)];
      const hang = hanging(t, side);
      const wOff = ease((t - tOff) / BLEND), wOn = ease((tOn - t) / BLEND);
      const a = [lerp(rigidOff[0], hang[0], wOff), lerp(rigidOff[1], hang[1], wOff)];
      const ank = [lerp(rigidOn[0], a[0], wOn), lerp(rigidOn[1], a[1], wOn)];
      return { ank, th: lerp(thLand, thTo, wOn), ground: false };
    }
    if (t > tOff - heelRise) { // heel rising, pivoting on the ball
      const u = (t - (tOff - heelRise)) / heelRise;
      const th = thTo * u * u;
      return { ank: onBall(ballTo[side], th), th, ground: true };
    }
    if (t <= path[0][0]) return { ank: [path[0][1], ANKLE_H], th: 0, ground: true };
    for (let k = 1; k < path.length; k++) {
      const [t0, x0] = path[k - 1], [t1, x1, l1] = path[k];
      if (t <= t1) {
        const u = (t - t0) / (t1 - t0);
        return { ank: [lerp(x0, x1, swing(u)), ANKLE_H + Math.sin(Math.PI * u) * l1], th: 0, ground: l1 === 0 };
      }
    }
    return { ank: [pathX(path), ANKLE_H], th: 0, ground: true };
  };

  const armAngle = (t) => {
    const sw = 25 * Math.sin((2 * Math.PI * t) / 0.6);
    return t > 0.45 ? keyed(t, after([[0, sw], [0.45, 20], [0.62, -70], [0.75, -75], [0.9, 150], [1.2, 165], [1.5, 60], [1.8, 10], [2.2, 5]])) : sw;
  };
  const lean = (t) => keyed(t, after([[0, 12], [0.6, 18], [0.78, 32], [0.9, 8], [1.5, 5], [1.65, 22], [2.0, 8], [2.2, 6]]));

  // In the run-up a trailing leg can't reach its foot: the heel lifts and
  // the ankle comes up toward the hip (a running step's toe-off).
  const reach = (hip, ank) => {
    const L = LEG - 0.01, dx = ank[0] - hip[0], dy = ank[1] - hip[1], d = Math.hypot(dx, dy);
    return d <= L ? ank : [hip[0] + (dx * L) / d, hip[1] + (dy * L) / d];
  };
  // From heel rise to the heel back down, the feet follow the foot model
  // exactly; maxReach records how far a leg would have to over-stretch there.
  let maxReach = 0;
  const knee = (hip, ank, t) => {
    const dx = ank[0] - hip[0], dy = ank[1] - hip[1];
    const raw = Math.hypot(dx, dy);
    if (t >= T_OFF - heelRise && t <= tLand + heelDrop) maxReach = Math.max(maxReach, raw - LEG);
    const d = Math.min(raw, LEG - 0.01);
    const a = Math.atan2(dy, dx);
    const off = Math.acos(Math.max(-1, Math.min(1, (THIGH * THIGH + d * d - SHANK * SHANK) / (2 * THIGH * d))));
    const c1 = [hip[0] + THIGH * Math.cos(a + off), hip[1] + THIGH * Math.sin(a + off)];
    const c2 = [hip[0] + THIGH * Math.cos(a - off), hip[1] + THIGH * Math.sin(a - off)];
    return c1[0] > c2[0] ? c1 : c2;
  };

  // Pose at time t, in cm (y up from the floor). Feet: heel, ball and toe
  // tip, for drawing; on the ground the toes stay flat on the floor.
  function poseCm(t) {
    const hip = [hipX(t), hipY(t)];
    const ln = (lean(t) * Math.PI) / 180;
    const sho = [hip[0] + TORSO * Math.sin(ln), hip[1] + TORSO * Math.cos(ln)];
    const head = [sho[0] + 22 * Math.sin(ln * 0.6) + 4, sho[1] + 22 * Math.cos(ln * 0.6)];
    const legs = {};
    for (const side of ['near', 'far']) {
      const f = foot(t, side);
      if (t < T_OFF - offStagger - heelRise) f.ank = reach(hip, f.ank);
      const add = (o) => { const r = rotCW(o, f.th); return [f.ank[0] + r[0], f.ank[1] + r[1]]; };
      const heel = add([-5, -ANKLE_H + 1.5]);
      const ball = add([toeD, -ANKLE_H]);
      const toe = f.ground && f.th > 0 ? [ball[0] + 6, ball[1] + 0.5] : add([toeD + 6, -ANKLE_H + 0.5]);
      legs[side] = { knee: knee(hip, f.ank, t), ank: f.ank, heel, ball, toe };
    }
    const a = (armAngle(t) * Math.PI) / 180;
    const elb = [sho[0] + UPPER * Math.sin(a), sho[1] - UPPER * Math.cos(a)];
    const a2 = a + (20 * Math.PI) / 180;
    const wri = [elb[0] + FORE * Math.sin(a2), elb[1] - FORE * Math.cos(a2)];
    return { hip, sho, head, legs, elb, wri };
  }

  return {
    tLand, poseCm,
    reachCheck: () => maxReach,
    truth: {
      penultimate: 0.6, plant: 0.72, lowest: LOW_T, takeoff: T_OFF, landing: tLand,
      flightTime: tLand - T_OFF,
      hipRise: (V0 * V0) / (2 * G) / 100, // m
      toeOffRise: (ankTo.near[1] - ANKLE_H) / 100, // m, ankle above its rest level at toe-off
      heightM: H / 100,
      ...(run && {
        penultimate: run.t2,
        approach: { contacts: run.contacts, speed: run.speed / 100, hipDrop: run.hipDrop / 100 },
      }),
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
// noise: px standard deviation; noiseRho: correlation of the noise from one
// frame to the next at 240 fps (0 = independent; pose models drift for a few
// frames at a time); outliers: share of ankle points thrown 5-20 cm off with
// a normal score; swaps: [[from, to]] frame ranges where the
// model swaps left / right legs; dropouts: [[from, to, [kp...]]] frames where
// those keypoints get a low score and a wild position. Other options go to
// makeJump (landDrop, toeD, toeAngle, ...).
export function synthFrames({ fps = 240, duration = 2.2, noise = 0, noiseRho = 0, outliers = 0, seed = 1, swaps = [], dropouts = [], t0 = 0, ...jumpOpts } = {}) {
  const jump = makeJump(jumpOpts);
  const n = Math.round(duration * fps);
  const rand = rng(seed);
  const P = ([x, y]) => [x * K, GROUND - y * K];
  // Drifting noise keeps its size (AR(1)); rho is per 1/240 s.
  const rho = noiseRho ? noiseRho ** (240 / fps) : 0, fresh = Math.sqrt(1 - rho * rho);
  const drift = Array.from({ length: 17 }, () => (rho ? [rand(), rand()] : [0, 0])); // no draws when unused: old seeds keep their noise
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
    if (noise) kps.forEach((k, j) => {
      for (const c of [0, 1]) { drift[j][c] = rho * drift[j][c] + fresh * rand(); k[c] += noise * drift[j][c]; }
    });
    if (outliers) for (const j of [15, 16]) {
      if (Math.abs(rand()) < outliers * 1.2533) kps[j][1] += (rand() > 0 ? 1 : -1) * (5 + 15 * Math.min(1, Math.abs(rand()))) * K;
    }
    if (swaps.some(([a, b]) => i >= a && i <= b)) {
      for (const [l, rr] of [[11, 12], [13, 14], [15, 16]]) [kps[l], kps[rr]] = [kps[rr], kps[l]];
    }
    for (const [a, b, ids] of dropouts) {
      if (i >= a && i <= b) for (const k of ids) kps[k] = [kps[k][0] + 80, kps[k][1] - 60, 0.05];
    }
    frames.push({ i, t, kps });
  }
  return { frames, truth: jump.truth, fps, width: 960, height: 540, reach: jump.reachCheck() };
}

export const SYNTH = { K, GROUND, H, ANKLE_H };
