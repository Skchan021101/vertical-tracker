#!/usr/bin/env node
// Scores automatic takeoff, landing and plant against hand picks, for each
// saved keypoint file that has them (set in the app's "Correct the events"
// panel, then "Save keypoints"). Shows both automatic timings: weighed
// over the ankles' paths (used) and from ankle height alone (the old
// H_AIR line), so real clips can say which to trust.
// Usage: node tools/compare-events.mjs clip1_keypoints.json [more.json ...] [--height 178]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseKeypointFile } from '../js/core/keypoints.js';
import { analyzeJump } from '../js/core/analyze.js';
import { heightFromFlight } from '../js/core/metrics/height.js';

const args = process.argv.slice(2);
const hi = args.indexOf('--height');
const heightM = hi >= 0 ? Number(args.splice(hi, 2)[1]) / 100 : 1.78;
if (!args.length) { console.error('Usage: node tools/compare-events.mjs FILE.json [...] [--height CM]'); process.exit(1); }

const ms = (s) => `${s >= 0 ? '+' : ''}${Math.round(s * 1000)} ms`;
const cm = (m) => `${(m * 100).toFixed(1)} cm`;
const sums = { path: [], height: [] };
for (const file of args) {
  const kp = parseKeypointFile(readFileSync(file, 'utf8'));
  const m = kp.manual || {};
  if (m.takeoffFrame == null || m.landingFrame == null) { console.log(`${basename(file)}: no hand-picked takeoff and landing, skipped`); continue; }
  const r = analyzeJump(kp.frames, { heightM, fps: kp.fps, timeScale: kp.timeScale ?? 1 });
  if (!r.ok || !r.auto) { console.log(`${basename(file)}: no automatic flight (${r.flags.map((f) => f.id).join(', ')})`); continue; }
  // A hand pick is a frame; the moment is between it and its neighbour
  // (the same midpoints analyzeJump uses for manual picks). Saved frame
  // times are already real time (slow motion taken out).
  const t = (i) => kp.frames[Math.max(0, Math.min(kp.frames.length - 1, i))].t;
  const handTo = (t(m.takeoffFrame) + t(m.takeoffFrame + 1)) / 2;
  const handLd = (t(m.landingFrame - 1) + t(m.landingFrame)) / 2;
  const hHand = heightFromFlight(handLd - handTo);
  const a = r.auto;
  const rows = [
    ['path (used)', a.tTakeoff, a.tLanding],
    ['height only', a.threshold.tTakeoff, a.threshold.tLanding],
  ];
  console.log(`\n${basename(file)}: by hand ${cm(hHand)} (flight ${Math.round((handLd - handTo) * 1000)} ms)`);
  for (const [name, to, ld] of rows) {
    const h = heightFromFlight(ld - to);
    console.log(`  ${name.padEnd(12)} takeoff ${ms(to - handTo).padStart(8)}  landing ${ms(ld - handLd).padStart(8)}  height ${cm(h)} (${h - hHand >= 0 ? '+' : ''}${cm(h - hHand)})${name.startsWith('path') && Number.isFinite(r.height.flightPm) ? `, app says ±${cm(r.height.flightPm)}` : ''}`);
  }
  if (m.plantFrame != null && r.events.tPlant != null) console.log(`  plant        ${ms(r.events.tPlant - (t(m.plantFrame - 1) + t(m.plantFrame)) / 2)}`);
  sums.path.push(heightFromFlight(a.tLanding - a.tTakeoff) - hHand);
  sums.height.push(heightFromFlight(a.threshold.tLanding - a.threshold.tTakeoff) - hHand);
}
if (sums.path.length > 1) {
  const avg = (v) => v.reduce((x, y) => x + y, 0) / v.length;
  const rms = (v) => Math.sqrt(avg(v.map((x) => x * x)));
  console.log(`\n${sums.path.length} clips. Height error vs hand picks, mean / rms:`);
  console.log(`  path (used)  ${cm(avg(sums.path))} / ${cm(rms(sums.path))}`);
  console.log(`  height only  ${cm(avg(sums.height))} / ${cm(rms(sums.height))}`);
}
