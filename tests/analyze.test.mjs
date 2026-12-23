// Phase 1 analysis on synthetic keypoint sequences with known answers
// (tests/helpers/synth.mjs): takeoff 0.900 s, landing 1.500 s, plant 0.720 s,
// penultimate 0.600 s, lowest hip 0.780 s, flight 0.600 s -> 44.1 cm.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthFrames } from './helpers/synth.mjs';
import { analyzeJump, phaseAt } from '../js/core/analyze.js';
import { heightFromFlight, gravityCheck } from '../js/core/metrics/height.js';
import { fitParabola } from '../js/core/signal.js';

const frameErr = (t, truth, fps) => Math.abs(t - truth) * fps;

test('flight-time height: a 0.6 s flight gives 44.1 cm', () => {
  assert.equal(Math.round(heightFromFlight(0.6) * 1000) / 10, 44.1);
});

test('gravity check spots a wrong slow-motion factor', () => {
  const g = 9.81, ts = [], ys = [];
  for (let i = 0; i <= 20; i++) { const t = i * 0.03; ts.push(t); ys.push(2.9 * t - (g / 2) * t * t); }
  assert.ok(gravityCheck(fitParabola(ts, ys), 1).ok);
  // Same arc read 8x too slow (clip slowed 8x, factor left at 1): g/64.
  const slow = fitParabola(ts.map((t) => t * 8), ys);
  const c = gravityCheck(slow, 1);
  assert.ok(!c.ok);
  assert.ok(Math.abs(c.gEst - g / 64) < 0.01);
  assert.ok(Math.abs(c.suggestedTimeScale - 8) < 0.01);
});

const CASES = [
  ['clean, 240 fps', {}],
  ['jitter 2 px, 240 fps', { noise: 2, seed: 3 }],
  ['left/right swaps', { noise: 1, swaps: [[150, 170], [300, 330], [400, 420]] }],
  ['dropped ankle and hip points', { noise: 1, dropouts: [[190, 196, [15, 16]], [300, 305, [11]], [355, 358, [15]]] }],
  ['jitter 2 px, 120 fps', { fps: 120, noise: 2, seed: 7 }],
  ['60 fps', { fps: 60, noise: 1 }],
  ['30 fps', { fps: 30, noise: 1 }],
];

for (const [name, opts] of CASES) {
  test(`events and heights: ${name}`, () => {
    const s = synthFrames(opts);
    const r = analyzeJump(s.frames, { fps: s.fps });
    assert.ok(r.ok, JSON.stringify(r.flags));
    const e = r.events, T = s.truth;
    assert.ok(frameErr(e.tTakeoff, T.takeoff, s.fps) <= 1, `takeoff ${e.tTakeoff}`);
    assert.ok(frameErr(e.tLanding, T.landing, s.fps) <= 1, `landing ${e.tLanding}`);
    // Within 1 cm, or half a frame of flight time at low fps:
    //   dh = g t dt / 4 for a timing error dt.
    const tolH = Math.max(0.01, (9.81 * 0.6 * (0.5 / s.fps)) / 4);
    assert.ok(Math.abs(r.height.flight - 0.441) < tolH, `flight height ${r.height.flight}`);
    // 30 fps leaves ~14 frames for the hip arc (and is flagged as rough).
    assert.ok(Math.abs(r.height.hipRise - T.hipRise) < (s.fps < 60 ? 0.03 : 0.02), `hip rise ${r.height.hipRise}`);
    assert.ok(Math.abs(r.height.gravity.gEst / 9.81 - 1) < 0.05, `g ${r.height.gravity.gEst}`);
    assert.ok(Math.abs(r.scale.pxPerM / 170 - 1) < 0.03, `scale ${r.scale.pxPerM}`);
    assert.ok(frameErr(e.tPlant, T.plant, s.fps) <= 3, `plant ${e.tPlant}`);
    assert.ok(Math.abs(e.tPenultimate - T.penultimate) <= 0.025, `penultimate ${e.tPenultimate}`);
    // The bottom of the plant is flat: its time is uncertain by ~10 ms.
    assert.ok(Math.abs(e.tLowest - T.lowest) < 0.02, `lowest ${e.tLowest}`);
    assert.ok(Math.abs(e.tPeak - (T.takeoff + T.flightTime / 2)) < 0.01, `peak ${e.tPeak}`);
    assert.ok(!r.flags.some((f) => f.id === 'disagree' || f.id === 'landing' || f.id === 'gravity'), JSON.stringify(r.flags));
  });
}

test('plant metrics on the clean jump', () => {
  const s = synthFrames({});
  const p = analyzeJump(s.frames, { fps: s.fps }).plant;
  // Synthetic hip: 31.3 cm below standing at plant (0.72 s), 36 cm at 0.78 s.
  assert.ok(Math.abs(p.depth - 0.047) < 0.01, `depth ${p.depth}`);
  assert.ok(Math.abs(p.contactTime - 0.18) < 0.01);
  assert.ok(Math.abs(p.eccentricTime - 0.06) < 0.02);
  assert.ok(Math.abs(p.concentricTime - 0.12) < 0.02);
  assert.ok(p.minKneeNear > 60 && p.minKneeNear < 100, `knee ${p.minKneeNear}`);
  // Lean keyed at 32 deg at the lowest point (0.78 s).
  assert.ok(Math.abs(p.trunkLeanAtLowest - 32) < 2, `lean ${p.trunkLeanAtLowest}`);
});

test('deep landing: flight-time height inflated and flagged', () => {
  const s = synthFrames({ landDrop: 0.06 * 100 });
  const r = analyzeJump(s.frames, { fps: s.fps });
  assert.ok(frameErr(r.events.tLanding, s.truth.landing, s.fps) <= 1);
  assert.ok(r.height.flight > 0.46);
  assert.ok(Math.abs(r.height.hipRise - s.truth.hipRise) < 0.01);
  assert.ok(Math.abs(r.height.landingDrop - 0.06) < 0.01, `drop ${r.height.landingDrop}`);
  assert.ok(r.flags.some((f) => f.id === 'landing'));
});

test('wrong slow-motion factor is flagged with the right suggestion', () => {
  const s = synthFrames({ fps: 240 });
  // A 4x slow-motion clip analysed as real time: every t is 4x too long.
  const frames = s.frames.map((f) => ({ ...f, t: f.t * 4 }));
  const r = analyzeJump(frames, { fps: 60, timeScale: 1 });
  const f = r.flags.find((x) => x.id === 'gravity');
  assert.ok(f, JSON.stringify(r.flags));
  assert.match(f.text, /4× would fit/);
});

test('manual takeoff, landing and plant override detection', () => {
  const s = synthFrames({});
  const r = analyzeJump(s.frames, { fps: 240, manual: { takeoffFrame: 215, landingFrame: 361, plantFrame: 173 } });
  assert.equal(r.events.takeoffFrame, 215);
  assert.equal(r.events.landingFrame, 361);
  assert.equal(r.events.plantFrame, 173);
  // Midpoints: (215.5 .. 360.5) / 240 = 0.6042 s.
  assert.ok(Math.abs(r.height.flightTime - 145 / 240) < 1e-9);
  assert.ok(r.flags.some((f) => f.id === 'manual'));
  assert.equal(r.auto.takeoffFrame, 216);
});

test('phase labels follow the events', () => {
  const ev = { tPlant: 0.72, tLowest: 0.78, tTakeoff: 0.9, tLanding: 1.5 };
  assert.deepEqual([0.5, 0.75, 0.85, 1.2, 1.6].map((t) => phaseAt(ev, t)), ['Approach', 'Plant · brake', 'Plant · drive', 'Flight', 'Landing']);
});

test('no jump: reports failure instead of inventing one', () => {
  const s = synthFrames({ duration: 0.7 }); // ends before takeoff
  const r = analyzeJump(s.frames, { fps: 240 });
  assert.equal(r.ok, false);
  assert.ok(r.flags.some((f) => f.id === 'flight'));
});

// Real MoveNet Thunder output: tools/make-synth-clip.sh rendered at 240 fps,
// tracked in the app (headless Chromium). Truth from tools/synth_jump.py.
test('MoveNet keypoints of the rendered synthetic clip', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parseKeypointFile } = await import('../js/core/keypoints.js');
  const kp = parseKeypointFile(await readFile(new URL('./fixtures/synth-240-movenet.json', import.meta.url), 'utf8'));
  const r = analyzeJump(kp.frames, { fps: kp.fps, timeScale: kp.timeScale });
  assert.ok(r.ok);
  assert.ok(frameErr(r.events.tTakeoff, 0.9, 240) <= 1, `takeoff ${r.events.tTakeoff}`);
  assert.ok(frameErr(r.events.tLanding, 1.5, 240) <= 1, `landing ${r.events.tLanding}`);
  assert.ok(Math.abs(r.height.flight - 0.441) < 0.01, `flight height ${r.height.flight}`);
  // Known weak spots on this mannequin (SPEC Decision 8): MoveNet can't keep
  // the overlapping feet apart in the plant (found ~3 frames late), and its
  // segments read ~10% long, so the scale and hip rise are off.
  assert.ok(frameErr(r.events.tPlant, 0.72, 240) <= 5, `plant ${r.events.tPlant}`);
  assert.ok(Math.abs(r.scale.pxPerM / 170 - 1) < 0.15);
});
