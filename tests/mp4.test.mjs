// Frame timing read from the container must match ffprobe's frame list
// exactly (to the microsecond ffprobe prints). Fixtures: tools/make-fixtures.sh
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { readVideoTiming, roundFps } from '../js/core/mp4.js';

const DIR = new URL('./fixtures/', import.meta.url);

async function timing(name) {
  const bytes = new Uint8Array(await readFile(new URL(name, DIR)));
  const readRange = async (s, e) => bytes.subarray(s, e);
  return readVideoTiming(readRange, bytes.length);
}

const files = (await readdir(DIR)).filter((f) => /\.(mp4|mov)$/.test(f));

for (const f of files) {
  test(`frame times match ffprobe: ${f}`, async () => {
    const expected = JSON.parse(await readFile(new URL(`${f}.times.json`, DIR), 'utf8'));
    const t = await timing(f);
    assert.equal(t.frameTimes.length, expected.length, 'frame count');
    for (let i = 0; i < expected.length; i++) {
      assert.ok(Math.abs(t.frameTimes[i] - expected[i]) < 2e-6, `frame ${i}: ${t.frameTimes[i]} vs ${expected[i]}`);
    }
  });
}

test('240 fps slow-motion original reads as 240 fps, not 30', async () => {
  for (const f of ['h264-240fps-bframes.mp4', 'h264-240fps.mov', 'vp9-240fps.mp4']) {
    const t = await timing(f);
    assert.equal(roundFps(t.fps), 240, f);
    assert.equal(roundFps(t.nominalFps), 240, f);
    assert.equal(t.variable, false, f);
  }
});

test('codec and size come from the sample description', async () => {
  const t = await timing('h264-240fps.mov');
  assert.equal(t.codec, 'avc1');
  assert.equal(t.width, 64);
  assert.equal(t.height, 48);
  assert.equal((await timing('vp9-240fps.mp4')).codec, 'vp09');
});

test('29.97 fps is reported as such and rounds to 30', async () => {
  const t = await timing('h264-2997fps.mp4');
  assert.ok(Math.abs(t.fps - 30000 / 1001) < 0.01);
  assert.equal(roundFps(t.fps), 30);
});

test('variable frame rate is flagged and keeps the real gaps', async () => {
  const t = await timing('h264-vfr.mp4');
  assert.equal(t.variable, true);
  assert.equal(roundFps(t.nominalFps), 120);
  const late = t.frameTimes.filter((x) => x > 0.5);
  assert.ok(Math.abs(late[1] - late[0] - 4 / 120) < 1e-6);
});

test('an empty edit at the start delays every frame', async () => {
  const t = await timing('h264-60fps-offset.mp4');
  assert.ok(Math.abs(t.frameTimes[0] - 0.25) < 1e-6);
  assert.equal(roundFps(t.fps), 60);
});

test('moov after the media data is still found', async () => {
  // Move moov to the end: rebuild the file as ftyp + mdat + moov is what
  // phones write; the fixtures have moov first, so check the walk by
  // prepending a large free box instead.
  const bytes = new Uint8Array(await readFile(new URL('h264-30fps.mp4', DIR)));
  const pad = new Uint8Array(100000);
  new DataView(pad.buffer).setUint32(0, pad.length);
  pad.set([0x66, 0x72, 0x65, 0x65], 4); // 'free'
  const all = new Uint8Array(pad.length + bytes.length);
  all.set(pad); all.set(bytes, pad.length);
  const reads = [];
  const readRange = async (s, e) => { reads.push(e - s); return all.subarray(s, e); };
  const t = await readVideoTiming(readRange, all.length);
  assert.equal(t.frameTimes.length, 30);
  assert.ok(Math.max(...reads) < 20000, 'never reads the padding');
});

test('a file that is not a movie gives a clear error', async () => {
  const junk = new TextEncoder().encode('not a video at all, just some text');
  await assert.rejects(readVideoTiming(async (s, e) => junk.subarray(s, e), junk.length), /MP4 or MOV/);
});

test('roundFps', () => {
  assert.equal(roundFps(239.76), 240);
  assert.equal(roundFps(119.88), 120);
  assert.equal(roundFps(59.94), 60);
  assert.equal(roundFps(0), 0);
  assert.equal(roundFps(37.3), 37.3);
});
