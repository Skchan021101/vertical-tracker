// Plant metrics: from plant contact (the last foot down) to takeoff.
// Inputs are world coordinates (metres, Y up, X in the direction of travel)
// already smoothed within the contact segment, plus the event times.

import { angleAt, interpAt, isNum } from '../signal.js';
import { mid } from '../scale.js';

const DEG = 180 / Math.PI;

// Joint-angle series for one side. side = [shoulder, hip, knee, ankle] ids.
//   knee angle = angle at the knee between knee->hip and knee->ankle
//   hip angle  = angle at the hip between hip->shoulder and hip->knee
// 180 deg = straight.
export function jointAngles(w, [sh, hip, knee, ank]) {
  const kneeA = new Float64Array(w.n), hipA = new Float64Array(w.n);
  for (let i = 0; i < w.n; i++) {
    kneeA[i] = angleAt(w.X[hip][i], w.Y[hip][i], w.X[knee][i], w.Y[knee][i], w.X[ank][i], w.Y[ank][i]);
    hipA[i] = angleAt(w.X[sh][i], w.Y[sh][i], w.X[hip][i], w.Y[hip][i], w.X[knee][i], w.Y[knee][i]);
  }
  return { knee: kneeA, hip: hipA };
}

// Trunk lean from vertical: angle of the hip->shoulder line, positive when
// the shoulders are ahead of the hips (leaning into the jump):
//   lean = atan2(X_shoulder - X_hip, Y_shoulder - Y_hip)
export function trunkLean(w, i) {
  const hx = mid(w.X[11][i], w.X[12][i]), hy = mid(w.Y[11][i], w.Y[12][i]);
  const sx = mid(w.X[5][i], w.X[6][i]), sy = mid(w.Y[5][i], w.Y[6][i]);
  return Math.atan2(sx - hx, sy - hy) * DEG;
}

function minIn(arr, a, b) {
  let best = NaN, at = -1;
  for (let i = a; i <= b; i++) if (isNum(arr[i]) && !(arr[i] >= best)) { best = arr[i]; at = i; }
  return { value: best, frame: at };
}

// Lowest point: frame of minimum mid-hip height between plant contact and
// takeoff, refined to sub-frame by a parabola through it and its neighbours.
export function lowestPoint(t, hipY, a, b) {
  const m = minIn(hipY, a, b);
  if (m.frame < 0) return null;
  let tLow = t[m.frame], yLow = m.value;
  const i = m.frame;
  if (i > a && i < b && isNum(hipY[i - 1]) && isNum(hipY[i + 1])) {
    const y0 = hipY[i - 1], y1 = hipY[i], y2 = hipY[i + 1];
    const den = y0 - 2 * y1 + y2;
    if (den > 0) {
      const u = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
      tLow = t[i] + u * (u > 0 ? t[i + 1] - t[i] : t[i] - t[i - 1]);
      yLow = y1 - 0.25 * (y0 - y2) * u;
    }
  }
  return { frame: i, t: tLow, y: yLow };
}

// All plant metrics. ev: { plantFrame, tPlant, takeoffFrame, tTakeoff },
// sides: { near: [sh, hip, knee, ank], far: [...] }.
export function plantMetrics(w, hipY, ev, sides) {
  const a = ev.plantFrame, b = ev.takeoffFrame;
  const low = lowestPoint(w.t, hipY, a, b);
  if (!low) return null;
  // Plant depth: mid-hip drop from plant contact to the lowest point.
  //   depth = y_hip(t_plant) - y_hip(t_lowest)
  const depth = interpAt(w.t, hipY, ev.tPlant) - low.y;
  const near = jointAngles(w, sides.near), far = jointAngles(w, sides.far);
  // Min knee angle (each leg) and min hip angle (near side) during the plant:
  //   min over plant..takeoff of the angles defined in jointAngles.
  const kneeNear = minIn(near.knee, a, b), kneeFar = minIn(far.knee, a, b), hipNear = minIn(near.hip, a, b);
  return {
    lowest: low,
    depth,
    minKneeNear: kneeNear.value, minKneeNearFrame: kneeNear.frame,
    minKneeFar: kneeFar.value,
    minHipNear: hipNear.value, minHipNearFrame: hipNear.frame,
    trunkLeanAtLowest: trunkLean(w, low.frame),
    // Ground contact time = t_takeoff - t_plant
    contactTime: ev.tTakeoff - ev.tPlant,
    // Eccentric time = t_lowest - t_plant
    eccentricTime: low.t - ev.tPlant,
    // Concentric time = t_takeoff - t_lowest
    concentricTime: ev.tTakeoff - low.t,
    series: { near, far },
  };
}
