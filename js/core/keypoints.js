// The raw keypoint file: every tracked frame's pose, saved so the analysis can
// be rerun without processing the video again (SPEC.md, pipeline step 2).
// Pure functions only (no DOM): runs in the browser and in Node tests.

export const FORMAT = 'vertical-tracker/keypoints';
export const VERSION = 1;

// MoveNet keypoint order (the athlete's anatomical left / right).
export const KEYPOINT_NAMES = [
  'nose', 'leftEye', 'rightEye', 'leftEar', 'rightEar',
  'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist',
  'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle',
];
export const KP = Object.fromEntries(KEYPOINT_NAMES.map((n, i) => [n, i]));

// Bones to draw, split by side so left / right swaps are easy to spot.
export const BONES = {
  left: [[5, 7], [7, 9], [5, 11], [11, 13], [13, 15]],
  right: [[6, 8], [8, 10], [6, 12], [12, 14], [14, 16]],
  centre: [[5, 6], [11, 12]],
};

// Below this frame rate (real time, slow motion taken out) every metric is
// flagged as low confidence (SPEC.md, reliability rules).
export const MIN_RELIABLE_FPS = 60;

// Frame indices whose presentation time lies in [start, end] (video seconds).
export function framesInRange(frameTimes, start = 0, end = Infinity) {
  const out = [];
  for (let i = 0; i < frameTimes.length; i++) {
    if (frameTimes[i] >= start - 1e-6 && frameTimes[i] <= end + 1e-6) out.push(i);
  }
  return out;
}

// Where to seek so the video shows frame i: halfway to the next frame, which
// lands inside frame i whatever rounding the browser does.
export function seekTime(frameTimes, i, duration = Infinity) {
  const t = frameTimes[i];
  const next = i + 1 < frameTimes.length ? frameTimes[i + 1] : Math.min(duration, t + (i > 0 ? t - frameTimes[i - 1] : 1 / 30));
  return Math.min(t + (next - t) / 2, duration - 1e-4);
}

// Frame rate of the movement itself: a clip slowed down 8x at 30 fps was
// filmed at 240 fps. timeScale: how many times slower than real life the file
// plays (1 = real speed).
export function captureFps(containerFps, timeScale = 1) {
  return containerFps * (timeScale || 1);
}

// Builds the saved file.
// source: { name, size, lastModified, width, height }
// timing: what readVideoTiming returned
// frames: [{ i, vt, kps: [[x, y, score] x 17] }] in frame order
export function buildKeypointFile({ source, timing, timeScale = 1, model, frames, trim = null, createdAt = new Date().toISOString() }) {
  const fps = captureFps(timing.fps, timeScale);
  return {
    format: FORMAT,
    version: VERSION,
    createdAt,
    source: {
      name: source.name,
      size: source.size,
      lastModified: source.lastModified ?? null,
      width: source.width,
      height: source.height,
      codec: timing.codec ?? null,
      containerFps: round(timing.fps, 3),
      variableFrameRate: !!timing.variable,
      frameCount: timing.frameTimes.length,
      duration: round(timing.duration, 4),
    },
    timeScale,
    fps: round(fps, 3),
    lowFrameRate: fps < MIN_RELIABLE_FPS,
    trim: trim ? { start: round(trim.start, 4), end: round(trim.end, 4) } : null,
    model,
    keypointNames: KEYPOINT_NAMES,
    // t: real seconds since the start of the video (slow motion taken out).
    frames: frames.map((f) => ({
      i: f.i,
      vt: round(f.vt, 6),
      t: round(f.vt / timeScale, 6),
      kps: f.kps.map(([x, y, s]) => [round(x, 1), round(y, 1), round(s, 3)]),
    })),
  };
}

// Checks a loaded file and returns it, or throws with a reason a person can act on.
export function parseKeypointFile(data) {
  const obj = typeof data === 'string' ? JSON.parse(data) : data;
  if (!obj || obj.format !== FORMAT) throw new Error('This is not a keypoint file saved by this app.');
  if (obj.version > VERSION) throw new Error('This keypoint file was saved by a newer version of the app.');
  if (!Array.isArray(obj.frames) || !obj.frames.length) throw new Error('This keypoint file has no frames.');
  for (const f of obj.frames) {
    if (!Array.isArray(f.kps) || f.kps.length !== KEYPOINT_NAMES.length || !Number.isFinite(f.t)) {
      throw new Error(`Frame ${f.i ?? '?'} in this keypoint file is damaged.`);
    }
  }
  for (let k = 1; k < obj.frames.length; k++) {
    if (!(obj.frames[k].t > obj.frames[k - 1].t)) throw new Error('Frame times in this keypoint file are out of order.');
  }
  return obj;
}

// Share of frames where the pose model sees the whole lower body: the
// overlay "tracks the body through the whole jump" check of Phase 0.
export function trackingSummary(frames, minScore = 0.3) {
  const legs = [KP.leftHip, KP.rightHip, KP.leftKnee, KP.rightKnee, KP.leftAnkle, KP.rightAnkle];
  let full = 0, sum = 0, n = 0;
  for (const f of frames) {
    const near = (a, b) => Math.max(f.kps[a][2], f.kps[b][2]) >= minScore;
    if (near(KP.leftHip, KP.rightHip) && near(KP.leftKnee, KP.rightKnee) && near(KP.leftAnkle, KP.rightAnkle)) full++;
    for (const i of legs) { sum += f.kps[i][2]; n++; }
  }
  return { lowerBody: frames.length ? full / frames.length : 0, meanLegScore: n ? sum / n : 0 };
}

export function keypointFileName(sourceName, createdAt = new Date().toISOString()) {
  const base = String(sourceName || 'clip').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60);
  return `${base}_${createdAt.slice(0, 10)}_keypoints.json`;
}

function round(v, d) {
  if (!Number.isFinite(v)) return v;
  const k = 10 ** d;
  return Math.round(v * k) / k;
}
