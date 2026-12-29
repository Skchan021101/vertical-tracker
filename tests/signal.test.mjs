import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hampel, fillGaps, smoothSegments, fitParabola, rollingMedian, angleAt, butterLowpass, filtfilt } from '../js/core/signal.js';
import { cleanTracks } from '../js/core/clean.js';
import { synthFrames } from './helpers/synth.mjs';

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test('hampel replaces a spike, keeps a step', () => {
  const y = range(20, (i) => (i < 10 ? 0 : 1));
  y[5] = 9;
  const out = hampel(y);
  assert.equal(out[5], 0);
  assert.equal(out[9], 0);
  assert.equal(out[10], 1);
});

test('fillGaps fills short gaps only', () => {
  const t = range(10, (i) => i * 0.01);
  const y = [0, 1, NaN, 3, NaN, NaN, NaN, NaN, NaN, 9];
  const out = fillGaps(y, t, 0.03);
  assert.ok(Math.abs(out[2] - 2) < 1e-12);
  assert.ok(Number.isNaN(out[5]));
});

test('filtfilt passes a straight line unchanged, even when short', () => {
  for (const n of [8, 20, 50]) {
    const y = range(n, (i) => 3 + 0.2 * i);
    const out = filtfilt(Float64Array.from(y), butterLowpass(8, 240), 90);
    for (let i = 0; i < n; i++) assert.ok(Math.abs(out[i] - y[i]) < 1e-5, `n=${n} i=${i}`);
  }
});

test('smoothSegments never smooths across a boundary', () => {
  // A jump in value at frame 30 (like takeoff): with the boundary, the
  // frames either side keep their own level exactly.
  const t = range(60, (i) => i / 240);
  const y = range(60, (i) => (i < 30 ? 0 : 1));
  const cut = smoothSegments(y, t, [30], 8);
  assert.ok(Math.abs(cut[29]) < 1e-9 && Math.abs(cut[30] - 1) < 1e-9);
  const blur = smoothSegments(y, t, [], 8);
  assert.ok(blur[29] > 0.05 && blur[30] < 0.95);
});

test('fitParabola recovers coefficients', () => {
  const t = range(20, (i) => 1 + i * 0.02);
  const p = fitParabola(t, t.map((x) => -4.905 * x * x + 12 * x + 1));
  assert.ok(Math.abs(p.a + 4.905) < 1e-8 && Math.abs(p.b - 12) < 1e-6 && Math.abs(p.c - 1) < 1e-6);
  assert.ok(Math.abs(p.vertex - 12 / 9.81) < 1e-8);
});

test('rollingMedian removes alternating flicker', () => {
  const y = range(20, (i) => (i % 3 === 1 ? 20 : 0));
  assert.ok(rollingMedian(y, 2).slice(2, 18).every((v) => v === 0));
});

test('angleAt', () => {
  assert.ok(Math.abs(angleAt(0, 1, 0, 0, 1, 0) - 90) < 1e-9);
  assert.ok(Math.abs(angleAt(-1, 0, 0, 0, 1, 0) - 180) < 1e-9);
});

test('cleanTracks undoes left/right swaps', () => {
  const swaps = [[100, 120], [250, 251]];
  const a = synthFrames({ noise: 1, swaps });
  const b = synthFrames({ noise: 1 });
  const tr = cleanTracks(a.frames);
  for (const i of [100, 110, 120, 250, 251]) {
    assert.ok(Math.abs(tr.x[15][i] - b.frames[i].kps[15][0]) < 6, `frame ${i}`);
  }
  assert.ok(tr.legSwaps.includes(100));
});
