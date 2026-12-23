// Phase 1 analysis: keypoint frames in, events and metrics out.
//
//   clean (gate, re-pair sides, outliers, short gaps)
//   -> scale (body segments) -> ground line -> world coordinates (m)
//   -> foot contacts -> flight (takeoff, landing) -> plant contact
//   -> smooth each segment on its own (never across takeoff or landing)
//   -> hip parabola in flight (peak, hip-rise height, gravity check)
//   -> metrics and confidence flags
//
// Everything internal is SI (m, s, m/s^2). Angles are degrees.

import { cleanTracks, nearChain, LEG_CHAINS } from './clean.js';
import { bodyScale, mid } from './scale.js';
import { groundLine, toWorld, footContacts, findFlight, findPlant, fromWorld } from './phases.js';
import { smoothSegments, fitParabola, isNum, mean } from './signal.js';
import { heightFromFlight, heightFromHipRise, gravityCheck } from './metrics/height.js';
import { plantMetrics } from './metrics/plant.js';
import { MIN_RELIABLE_FPS } from './keypoints.js';

export const EVENTS_DISAGREE_M = 0.02; // warn when path and height timings give heights this far apart
export const SMOOTH_HZ = 12;          // low-pass cut-off within each segment
export const DISAGREE_M = 0.05;      // flag when the two heights differ by more
export const LANDING_DROP_M = 0.04;  // hip this much lower at landing = bent-knee landing (Decision 7: 3-5 cm;
                                     // the mannequin's symmetric landing read up to 3 cm through MoveNet)
const SIDES = [[5, 11, 13, 15], [6, 12, 14, 16]]; // shoulder, hip, knee, ankle

// frames: [{ i, t, kps }] (t in real seconds). opts: { heightM, fps,
// timeScale, manual: { takeoffFrame, landingFrame, plantFrame } } where frame
// numbers are indices into frames (takeoff = last frame on the ground,
// landing and plant = first frame on it). Any manual frame overrides the
// detected one; takeoff and landing go together.
export function analyzeJump(frames, { heightM = 1.78, fps = NaN, timeScale = 1, manual = null } = {}) {
  const flags = [];
  const flag = (id, level, text) => flags.push({ id, level, text });
  const out = { ok: false, flags, n: frames.length };
  if (frames.length < 10) { flag('short', 'error', 'Too few frames to analyse.'); return out; }

  const tr = cleanTracks(frames);
  out.legSwapsFixed = tr.legSwaps.length;
  const scale = bodyScale(tr, heightM);
  if (!scale) { flag('scale', 'error', 'Could not measure the body to set the scale (hips, knees or ankles not found).'); return out; }
  out.scale = scale;
  const ground = groundLine(tr, scale.pxPerM);
  if (!ground) { flag('ground', 'error', 'Could not find the ground line (ankles never at rest).'); return out; }
  out.ground = ground;
  const w = toWorld(tr, scale.pxPerM, ground);
  out.direction = w.dir;

  // ----- events -----
  const contacts = footContacts(w);
  out.contacts = contacts;
  let flight = findFlight(w, heightM);
  // auto keeps what detection found, also when the user overrides it:
  // the times from the kink in the ankle's path (used) and from the ankle's
  // height alone (the H_AIR line, kept to compare; see findFlight).
  out.auto = flight ? {
    takeoffFrame: flight.takeoffFrame, landingFrame: flight.landingFrame,
    tTakeoff: flight.tTakeoff, tLanding: flight.tLanding,
    kink: { takeoff: !!flight.kink.takeoff, landing: !!flight.kink.landing },
    threshold: { tTakeoff: flight.rough.tTakeoff, tLanding: flight.rough.tLanding },
  } : null;
  if (manual && isNum(manual.takeoffFrame) && isNum(manual.landingFrame) && manual.takeoffFrame >= 0
    && manual.landingFrame > manual.takeoffFrame && manual.landingFrame < w.n) {
    const k = manual.takeoffFrame, l = manual.landingFrame;
    // A hand pick says only which frames: the moment itself is somewhere
    // between the last ground frame and the next, so take the midpoint.
    flight = {
      takeoffFrame: k, landingFrame: l,
      tTakeoff: (w.t[k] + w.t[Math.min(k + 1, w.n - 1)]) / 2,
      tLanding: (w.t[Math.max(l - 1, 0)] + w.t[l]) / 2,
      manual: true,
    };
  }
  if (!flight) { flag('flight', 'error', 'No flight found: both ankles never clearly left the ground. Mark takeoff and landing by hand.'); return out; }
  const { takeoffFrame, landingFrame, tTakeoff, tLanding } = flight;
  let { plant, penultimate } = findPlant(contacts, w, takeoffFrame);
  if (out.auto) out.auto.plantFrame = plant ? plant.start : null;
  if (manual && isNum(manual.plantFrame) && manual.plantFrame > 0 && manual.plantFrame < takeoffFrame) {
    const p = manual.plantFrame;
    plant = { start: p, tStart: (w.t[Math.max(p - 1, 0)] + w.t[p]) / 2, manual: true };
  }
  const plantFrame = plant ? plant.start : null;
  const tPlant = plant ? plant.tStart : null;

  // ----- smooth each segment on its own -----
  // Split at takeoff and landing only: those are where the motion changes
  // abruptly (contact forces start or stop). The body moves smoothly through
  // the plant contact, and splitting there would leave the plant-time hip
  // height at a segment edge, where a zero-phase filter keeps the raw noise.
  // Contacts are found on the unsmoothed tracks, so the ankles' own timing
  // is never blurred.
  const bounds = [takeoffFrame + 1, landingFrame];
  const S = { t: w.t, n: w.n, X: [], Y: [], s: w.s, dir: w.dir };
  for (let k = 0; k < 17; k++) {
    S.X.push(smoothSegments(w.X[k], w.t, bounds, SMOOTH_HZ));
    S.Y.push(smoothSegments(w.Y[k], w.t, bounds, SMOOTH_HZ));
  }
  const hipY = Float64Array.from({ length: w.n }, (_, i) => mid(S.Y[11][i], S.Y[12][i]));
  const hipYRaw = Float64Array.from({ length: w.n }, (_, i) => mid(w.Y[11][i], w.Y[12][i]));

  // ----- flight: hip parabola, both heights, gravity check -----
  const tFlight = tLanding - tTakeoff;
  const hFlight = heightFromFlight(tFlight);
  // Fit on the inner 80 % of the flight, away from the contact frames.
  const lo = tTakeoff + 0.1 * tFlight, hi = tLanding - 0.1 * tFlight;
  const ts = [], ys = [];
  for (let i = takeoffFrame + 1; i < landingFrame; i++) if (w.t[i] >= lo && w.t[i] <= hi) { ts.push(w.t[i]); ys.push(hipYRaw[i]); }
  const par = fitParabola(ts, ys);
  let hHip = NaN, grav = null, tPeak = NaN, landingDrop = NaN;
  if (par && par.a < 0) {
    hHip = heightFromHipRise(par, tTakeoff);
    tPeak = par.vertex;
    grav = gravityCheck(par, timeScale);
    // Landing posture: mid-hip at landing vs at takeoff (both on the parabola).
    //   drop = y(t_takeoff) - y(t_landing)
    landingDrop = par.at(tTakeoff) - par.at(tLanding);
  }
  const peakFrame = isNum(tPeak) ? nearestFrame(w.t, tPeak) : null;

  // ----- plant metrics on the near leg -----
  const legSide = nearChain(tr, LEG_CHAINS, Math.max(0, (plantFrame ?? takeoffFrame) - 5), Math.min(w.n - 1, landingFrame + 5));
  const sides = { near: SIDES[legSide.near], far: SIDES[1 - legSide.near] };
  const plantM = plant ? plantMetrics(S, hipY, { plantFrame, tPlant, takeoffFrame, tTakeoff }, sides) : null;

  // ----- confidence flags -----
  // Takeoff and landing from the ankle's path vs from its height alone: on
  // a real foot the path is right in principle (see findFlight), but where
  // the tracker's ankle point wanders over the foot near the ground it can
  // corner in the wrong place. Until real clips with hand-picked frames say
  // which to trust, a gap of EVENTS_DISAGREE_M or more in height is shown.
  if (!flight.manual && out.auto) {
    const a = out.auto, hTh = heightFromFlight(a.threshold.tLanding - a.threshold.tTakeoff);
    const say = [];
    if (!a.kink.takeoff && !a.kink.landing) say.push("No clear toe-off or touchdown in the ankle's path, so both were timed from ankle height alone (early at takeoff and late at landing when the heels are high).");
    else if (!a.kink.takeoff) say.push("No clear toe-off in the ankle's path, so takeoff was timed from ankle height alone (early when the heels are high).");
    else if (!a.kink.landing) say.push("No clear touchdown in the ankle's path, so landing was timed from ankle height alone (late when the heels are high).");
    if (Math.abs(hFlight - hTh) >= EVENTS_DISAGREE_M) say.push(`As detected the jump is ${cm(hFlight)}; timed from ankle height alone it would be ${cm(hTh)}.`);
    if (say.length) flag('events', 'warn', `Takeoff and landing are uncertain. ${say.join(' ')} Step through both to check.`);
  }
  if (isNum(fps) && fps < MIN_RELIABLE_FPS) flag('fps', 'warn', `Filmed at ${Math.round(fps)} fps: one frame is ${Math.round(1000 / fps)} ms, so timings and flight-time height are rough. Use 120 or 240 fps.`);
  if (isNum(hHip) && Math.abs(hFlight - hHip) > DISAGREE_M) {
    flag('disagree', 'warn', `The two heights differ by ${Math.round(Math.abs(hFlight - hHip) * 100)} cm (flight time ${cm(hFlight)}, hip rise ${cm(hHip)}).`);
  }
  if (isNum(landingDrop) && landingDrop > LANDING_DROP_M) {
    flag('landing', 'warn', `Landed with the hips ${Math.round(landingDrop * 100)} cm lower than at takeoff (bent knees), which stretches flight time: flight-time height reads high.`);
  }
  if (grav && !grav.ok) {
    const f = nearestOf(grav.suggestedTimeScale, [1, 2, 4, 8]);
    flag('gravity', 'warn', `The flight arc fits gravity of ${grav.gEst.toFixed(1)} m/s² instead of 9.8. Check the slow-motion setting${f !== timeScale ? ` (${f}× would fit)` : ''}.`);
  }
  if (!par) flag('parabola', 'warn', 'Too few flight frames for the hip arc: no hip-rise height or gravity check.');
  if (!plant) flag('plant', 'warn', 'No plant contact found before takeoff: plant metrics are missing.');
  else if (tTakeoff - tPlant < 0.08 || tTakeoff - tPlant > 0.5) flag('plantcheck', 'warn', `Ground contact of ${Math.round((tTakeoff - tPlant) * 1000)} ms is unusual: check the plant frame.`);
  else if (plantM && (plantM.eccentricTime < 0.02 || plantM.depth < 0.005)) flag('plantcheck', 'warn', 'The hips barely drop after the plant contact found: it is probably late. Check the plant frame.');
  if (legSide.scores[1 - legSide.near] < 0.3) flag('farleg', 'info', 'Far leg mostly hidden: angles use the near leg only.');
  const legScore = mean([takeoffFrame, landingFrame].flatMap((i) => [13, 14, 15, 16].map((k) => w.s[k][i])));
  if (legScore < 0.3) flag('visibility', 'warn', 'Legs poorly tracked at takeoff or landing: check those frames.');
  if (tr.legSwaps.length) flag('swaps', 'info', `Fixed ${tr.legSwaps.length} frame${tr.legSwaps.length > 1 ? 's' : ''} where the model swapped left and right legs.`);
  if (flight.manual || plant?.manual) flag('manual', 'info', `Set by hand: ${[flight.manual && 'takeoff and landing', plant?.manual && 'plant'].filter(Boolean).join(', ')}.`);

  Object.assign(out, {
    ok: true,
    events: {
      penultimateFrame: penultimate ? penultimate.start : null,
      tPenultimate: penultimate ? penultimate.tStart : null,
      plantFrame, tPlant, plantManual: !!plant?.manual,
      lowestFrame: plantM ? plantM.lowest.frame : null, tLowest: plantM ? plantM.lowest.t : null,
      takeoffFrame, tTakeoff,
      peakFrame, tPeak,
      landingFrame, tLanding,
      manual: !!flight.manual,
    },
    height: { flight: hFlight, hipRise: hHip, flightTime: tFlight, landingDrop, gravity: grav, parabola: par && { a: par.a, b: par.b, c: par.c, rms: par.rms, n: par.n } },
    plant: plantM && {
      depth: plantM.depth,
      minKneeNear: plantM.minKneeNear, minKneeFar: plantM.minKneeFar, minHipNear: plantM.minHipNear,
      trunkLeanAtLowest: plantM.trunkLeanAtLowest,
      contactTime: plantM.contactTime, eccentricTime: plantM.eccentricTime, concentricTime: plantM.concentricTime,
      minKneeNearFrame: plantM.minKneeNearFrame, minHipNearFrame: plantM.minHipNearFrame,
    },
    nearLeg: legSide.near === 0 ? 'left' : 'right',
    nearSide: sides.near, // [shoulder, hip, knee, ankle] keypoint ids
    // Standing mid-hip height above the ankles' rest level: thigh + shank.
    standingHipY: (scale.segmentsPx.thigh + scale.segmentsPx.shank) / scale.pxPerM,
    peakHipY: par && par.a < 0 ? par.at(par.vertex) : NaN,
    toPx: (X, Y) => fromWorld(w.tf, X, Y),
    // Cleaned pixel tracks (sides repaired, outliers out, short gaps filled).
    px: { x: tr.x, y: tr.y },
    series: {
      t: w.t,
      hipY,
      hipX: Float64Array.from({ length: w.n }, (_, i) => mid(S.X[11][i], S.X[12][i])),
      kneeNear: plantM ? plantM.series.near.knee : null,
      hipNear: plantM ? plantM.series.near.hip : null,
    },
  });
  return out;
}

// Phase name at time t (real seconds) for the replay label.
export function phaseAt(ev, t) {
  if (!ev) return '';
  if (ev.tLanding != null && t >= ev.tLanding) return 'Landing';
  if (t >= ev.tTakeoff) return 'Flight';
  if (ev.tLowest != null && t >= ev.tLowest) return 'Plant · drive';
  if (ev.tPlant != null && t >= ev.tPlant) return 'Plant · brake';
  return 'Approach';
}

function nearestFrame(t, tq) {
  let best = 0;
  for (let i = 1; i < t.length; i++) if (Math.abs(t[i] - tq) < Math.abs(t[best] - tq)) best = i;
  return best;
}

function nearestOf(v, opts) {
  return opts.reduce((p, c) => (Math.abs(Math.log(c / v)) < Math.abs(Math.log(p / v)) ? c : p));
}

const cm = (m) => `${Math.round(m * 100)} cm`;

