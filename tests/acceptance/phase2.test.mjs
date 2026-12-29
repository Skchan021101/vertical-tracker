// Acceptance tests for Phase 2 (approach), agreed before the code exists.
// They say what "done" means; don't change them to make them pass.
// scripts/check.sh enforces them once js/core/metrics/approach.js exists.
//
// analyzeJump(...).approach, SI units, null for anything it can't measure:
//   contacts             [{ t, x }] third-last, penultimate, plant (s, m)
//   penultimateStep      x_penultimate - x_third-last                  (m)
//   finalStep            x_plant - x_penultimate                       (m)
//   penultimateInterval  t_penultimate - t_third-last                  (s)
//   finalInterval        t_plant - t_penultimate                       (s)
//   speed                hip travel / time, third-last contact to plant (m/s)
//   hipDrop              hip height at the third-last contact minus at the
//                        penultimate contact                           (m)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthFrames } from '../helpers/synth.mjs';
import { analyzeJump } from '../../js/core/analyze.js';
import { APPROACHES } from './approaches.mjs';

const TYPICAL = APPROACHES[0][1];

function truthOf(s) {
  const { contacts: [a, b, c], speed, hipDrop } = s.truth.approach;
  return {
    penultimateStep: b.x - a.x, finalStep: c.x - b.x,
    penultimateInterval: b.t - a.t, finalInterval: c.t - b.t, speed, hipDrop,
  };
}
// Allowed errors. The spec's target on real clips is 10 cm for step length.
const CLEAN = { penultimateStep: 0.03, finalStep: 0.03, penultimateInterval: 0.02, finalInterval: 0.02, speed: 0.1, hipDrop: 0.02 };
const NOISY = { penultimateStep: 0.08, finalStep: 0.08, penultimateInterval: 0.035, finalInterval: 0.035, speed: 0.25, hipDrop: 0.035 };

function close(got, truth, tol) {
  for (const k of Object.keys(tol)) {
    assert.ok(Number.isFinite(got?.[k]), `${k} is ${got?.[k]}`);
    assert.ok(Math.abs(got[k] - truth[k]) <= tol[k], `${k}: ${got[k].toFixed(3)}, should be ${truth[k].toFixed(3)} +- ${tol[k]}`);
  }
}

for (const [name, approach] of APPROACHES) {
  for (const fps of [240, 120]) {
    test(`steps, rhythm, speed and hip drop: ${name}, ${fps} fps`, () => {
      const s = synthFrames({ approach, fps });
      const r = analyzeJump(s.frames, { fps });
      assert.ok(r.ok);
      close(r.approach, truthOf(s), CLEAN);
      assert.equal(r.approach.contacts.length, 3);
      assert.ok(Math.abs(r.approach.contacts[2].t - r.events.tPlant) < 1e-9, 'the last contact is the plant');
      assert.ok(!r.flags.some((f) => f.id === 'approach'), 'no approach warning on a clean clip');
    });
  }
  test(`with 1 cm of tracking noise: ${name}, 10 seeds`, () => {
    for (let seed = 1; seed <= 10; seed++) {
      const s = synthFrames({ approach, noise: 1.7, seed });
      close(analyzeJump(s.frames, { fps: 240 }).approach, truthOf(s), NOISY);
    }
  });
}

test('left and right legs swapped by the model during the run-up', () => {
  const s = synthFrames({ approach: TYPICAL, noise: 1, seed: 4, swaps: [[70, 90], [130, 140]] });
  close(analyzeJump(s.frames, { fps: 240 }).approach, truthOf(s), NOISY);
});

test('running right to left gives the same numbers, all positive', () => {
  const s = synthFrames({ approach: TYPICAL });
  const frames = s.frames.map((f) => ({ ...f, kps: f.kps.map(([x, y, c]) => [960 - x, y, c]) }));
  close(analyzeJump(frames, { fps: 240 }).approach, truthOf(s), CLEAN);
});

test('a slow-motion clip with real times gives real speed', () => {
  // Frame times are already real seconds; a start other than 0 must not matter.
  const s = synthFrames({ approach: TYPICAL, t0: 7.5 });
  close(analyzeJump(s.frames, { fps: 240, timeScale: 8 }).approach, truthOf(s), CLEAN);
});

test('a plant corrected by hand is used for the final step', () => {
  const s = synthFrames({ approach: TYPICAL });
  const at = (t) => s.frames.findIndex((f) => f.t >= t - 1e-9);
  const manual = { takeoffFrame: at(0.9), landingFrame: at(1.5), plantFrame: at(0.72) };
  const right = analyzeJump(s.frames, { fps: 240, manual }).approach;
  close(right, truthOf(s), CLEAN);
  const later = analyzeJump(s.frames, { fps: 240, manual: { ...manual, plantFrame: at(0.75) } }).approach;
  assert.ok(Math.abs(later.finalInterval - right.finalInterval - 0.03) < 0.005, 'the final interval follows the corrected frame');
});

// Clips often start late. A missing number is fine, a wrong one is not.
for (const [name, start] of [['while the third-last foot is already down', 0.31], ['after the third-last contact', 0.45]]) {
  test(`clip starting ${name}: right or missing, never wrong, and a warning`, () => {
    const s = synthFrames({ approach: TYPICAL });
    const r = analyzeJump(s.frames.filter((f) => f.t >= start), { fps: 240 }), truth = truthOf(s);
    assert.ok(r.ok && r.approach);
    for (const k of Object.keys(CLEAN)) {
      const v = r.approach[k];
      assert.ok(v === null || Math.abs(v - truth[k]) <= CLEAN[k], `${k}: ${v}, should be null or ${truth[k]}`);
    }
    assert.equal(r.approach.penultimateInterval, null, 'its start was not filmed');
    close(r.approach, truth, { finalStep: 0.03, finalInterval: 0.02 });
    assert.ok(r.flags.some((f) => f.id === 'approach'), JSON.stringify(r.flags));
  });
}
