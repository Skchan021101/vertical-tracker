import test from 'node:test';
import assert from 'node:assert/strict';
import {
  framesInRange, seekTime, captureFps, buildKeypointFile, parseKeypointFile, keypointFileName,
  trackingSummary, KEYPOINT_NAMES, KP, MIN_RELIABLE_FPS,
} from '../js/core/keypoints.js';

const times240 = Array.from({ length: 240 }, (_, i) => i / 240);
const pose = (score = 0.9) => KEYPOINT_NAMES.map((_, i) => [100 + i * 1.234567, 200 + i, score]);

test('framesInRange keeps frames inside the trim, ends included', () => {
  const idx = framesInRange(times240, 0.5, 0.75);
  assert.equal(idx[0], 120);
  assert.equal(idx[idx.length - 1], 180);
  assert.equal(idx.length, 61);
  assert.equal(framesInRange(times240).length, 240);
});

test('seekTime lands halfway between a frame and the next', () => {
  assert.ok(Math.abs(seekTime(times240, 10) - 10.5 / 240) < 1e-12);
  // Last frame: half a typical gap past it, but never past the end.
  assert.ok(Math.abs(seekTime(times240, 239, 10) - 239.5 / 240) < 1e-12);
  assert.ok(seekTime(times240, 239, 239.2 / 240) < 239.2 / 240);
});

test('captureFps takes slow motion out', () => {
  assert.equal(captureFps(30, 8), 240);
  assert.equal(captureFps(240, 1), 240);
  assert.equal(captureFps(30), 30);
});

function sample({ timeScale = 1, fps = 240 } = {}) {
  const timing = { frameTimes: times240, fps, variable: false, duration: 1, codec: 'avc1' };
  const frames = [3, 4, 5].map((i) => ({ i, vt: times240[i], kps: pose() }));
  return buildKeypointFile({
    source: { name: 'jump 1.MOV', size: 123, lastModified: 5, width: 1920, height: 1080 },
    timing, timeScale, model: 'movenet-thunder', frames, trim: { start: 0, end: 1 }, createdAt: '2026-12-19T10:00:00.000Z',
  });
}

test('buildKeypointFile: real time, rounding, flags', () => {
  const f = sample();
  assert.equal(f.format, 'vertical-tracker/keypoints');
  assert.equal(f.fps, 240);
  assert.equal(f.lowFrameRate, false);
  assert.equal(f.frames.length, 3);
  assert.equal(f.frames[0].i, 3);
  assert.equal(f.frames[0].t, 0.0125);
  assert.deepEqual(f.frames[0].kps[1], [101.2, 201, 0.9]);
  assert.deepEqual(f.keypointNames, KEYPOINT_NAMES);
  // A 30 fps file slowed 4x was filmed at 120 fps; times shrink by 4.
  const slow = sample({ timeScale: 4, fps: 30 });
  assert.equal(slow.fps, 120);
  assert.equal(slow.frames[1].t, Math.round((4 / 240 / 4) * 1e6) / 1e6);
  assert.equal(sample({ fps: 30 }).lowFrameRate, true);
  assert.equal(MIN_RELIABLE_FPS, 60);
});

test('parseKeypointFile round-trips and rejects bad files', () => {
  const f = sample();
  assert.deepEqual(parseKeypointFile(JSON.stringify(f)), f);
  assert.throws(() => parseKeypointFile({ format: 'other' }), /not a keypoint file/);
  assert.throws(() => parseKeypointFile({ ...f, version: 99 }), /newer version/);
  assert.throws(() => parseKeypointFile({ ...f, frames: [] }), /no frames/);
  const broken = structuredClone(f); broken.frames[1].kps.pop();
  assert.throws(() => parseKeypointFile(broken), /damaged/);
  const unordered = structuredClone(f); unordered.frames[2].t = 0;
  assert.throws(() => parseKeypointFile(unordered), /out of order/);
});

test('keypointFileName is safe and dated', () => {
  assert.equal(keypointFileName('IMG 0042.MOV', '2026-12-19T10:00:00Z'), 'IMG_0042_2026-12-19_keypoints.json');
});

test('trackingSummary counts frames with the lower body visible', () => {
  const good = { kps: pose(0.8) };
  const lost = { kps: pose(0.8).map((p, i) => (i === KP.leftAnkle || i === KP.rightAnkle ? [p[0], p[1], 0.1] : p)) };
  const oneSide = { kps: pose(0.8).map((p, i) => (i === KP.leftKnee ? [p[0], p[1], 0.05] : p)) };
  const s = trackingSummary([good, good, lost, oneSide]);
  assert.equal(s.lowerBody, 0.75); // one hidden far-side knee is fine
  assert.ok(s.meanLegScore > 0.6 && s.meanLegScore < 0.8);
});
