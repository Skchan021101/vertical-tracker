// Getting poses out of a video file, one container frame at a time.
//
// openVideo, waitFor, seek and withVideo are copied from the stroke analyzer
// (tennis-analyzer js/capture.js at eba572b). The frame loop is new: it visits
// every frame the file holds, at the file's own timestamps, instead of
// sampling at an assumed frame rate.

import { seekTime } from './keypoints.js';

// Processing and frame extraction share one <video>; run their seeks one at a time.
const locks = new WeakMap();
export function withVideo(video, fn) {
  const prev = locks.get(video) || Promise.resolve();
  const run = prev.then(fn, fn);
  locks.set(video, run.catch(() => {}));
  return run;
}

function waitFor(el, event, ms = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for ${event}`)); }, ms);
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(new Error('This video could not be read. Try an MP4 (H.264) or MOV file.')); };
    const cleanup = () => { clearTimeout(t); el.removeEventListener(event, ok); el.removeEventListener('error', bad); };
    el.addEventListener(event, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}

export async function openVideo(file) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = URL.createObjectURL(file);
  await waitFor(video, 'loadedmetadata', 15000);
  if (video.readyState < 2) await waitFor(video, 'loadeddata', 15000).catch(() => {});
  // iOS Safari only decodes frames after a play() call.
  try { await video.play(); video.pause(); } catch { /* autoplay refused; seeking still works elsewhere */ }
  return video;
}

export async function seek(video, t) {
  if (Math.abs(video.currentTime - t) < 1e-4 && video.readyState >= 2) return;
  const p = waitFor(video, 'seeked', 5000);
  video.currentTime = t;
  await p;
}

// Run pose estimation on every listed frame (no skipping).
// frameTimes: presentation times from the container (mp4.js).
// indices: which frames to track, in order.
// keepImages: also keep a small JPEG of each frame for the replay.
// Returns { frames: [{ i, vt, kps }], images: [Blob] }.
export async function trackFrames(video, estimator, frameTimes, indices, { signal, onProgress, keepImages = true, imageMaxDim = 540 } = {}) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('This video has no picture the browser can decode.');
  const k = Math.min(1, imageMaxDim / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  estimator.reset();
  const frames = [], images = [];
  for (let n = 0; n < indices.length; n++) {
    if (signal?.aborted) {
      const err = new DOMException('Cancelled', 'AbortError');
      err.partial = { frames, images };
      throw err;
    }
    const i = indices[n];
    const kps = await withVideo(video, async () => {
      await seek(video, seekTime(frameTimes, i, video.duration));
      const out = await estimator.estimate(video, w, h);
      if (keepImages) ctx.drawImage(video, 0, 0, c.width, c.height);
      return out;
    });
    frames.push({ i, vt: frameTimes[i], kps });
    if (keepImages) images.push(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.75)));
    onProgress?.(n + 1, indices.length);
  }
  return { frames, images, imageWidth: c.width, imageHeight: c.height, scale: k };
}

// Seconds left, from how long the work so far took. null until there's
// enough to go on. Copied from tennis-analyzer js/longclip.js.
export function secondsLeft(elapsed, done, total) {
  if (!(total > 0) || done <= 0 || elapsed < 2 || done / total < 0.03) return null;
  return Math.max(0, (elapsed / done) * (total - done));
}

export function fmtLeft(s) {
  if (s == null) return 'working out the time left…';
  if (s < 45) return 'less than a minute left';
  const m = Math.round(s / 60);
  return m <= 1 ? 'about a minute left' : `about ${m} min left`;
}
