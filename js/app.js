// Phase 0: choose a clip, read its true frame timing, track every frame,
// replay it with the skeleton, save the keypoints, export an overlay video.

import { readFileTiming, roundFps } from './core/mp4.js';
import { openVideo, seek, trackFrames, secondsLeft, fmtLeft } from './core/video.js';
import { createEstimator } from './core/pose.js';
import {
  framesInRange, captureFps, buildKeypointFile, parseKeypointFile, keypointFileName, trackingSummary, MIN_RELIABLE_FPS,
} from './core/keypoints.js';
import { ReplayPlayer } from './player.js';

const $ = (id) => document.getElementById(id);
const MODEL = 'movenet-thunder';
const LONG_TRACK_FRAMES = 2500; // warn before tracking more than this

const state = {
  file: null, timing: null, video: null, estimator: null,
  abort: null, exportAbort: null, player: null, result: null,
};

// ---------- views ----------

function showView(name) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  window.scrollTo(0, 0);
}

function showError(msg) {
  const el = $('upload-error');
  el.textContent = msg;
  el.hidden = !msg;
}

function fmtS(s, d = 2) { return `${s.toFixed(d)} s`; }

function facts(el, rows) {
  el.innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

// ---------- 1. choose a clip ----------

$('file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  showError('');
  try {
    await loadClip(file);
  } catch (err) {
    console.error(err);
    showView('upload');
    showError(err.message || String(err));
  }
});

async function loadClip(file) {
  releaseClip();
  let timing;
  try {
    timing = await readFileTiming(file);
  } catch (err) {
    throw new Error(`Couldn't read the frame timing of this file. ${err.message}`);
  }
  let video;
  try {
    video = await openVideo(file);
  } catch (err) {
    const hevc = /^(hvc1|hev1)$/.test(timing.codec || '');
    throw new Error(hevc
      ? 'This browser can\'t decode this HEVC clip. On iPhone set Settings › Camera › Formats to Most Compatible, or open the app in Safari.'
      : err.message);
  }
  if (!video.videoWidth) {
    throw new Error('This browser can open the file but not decode its picture. Try an MP4 (H.264) clip.');
  }
  Object.assign(state, { file, timing, video });
  setupClipView();
  showView('clip');
}

function releaseClip() {
  if (state.video) {
    URL.revokeObjectURL(state.video.src);
    state.video.removeAttribute('src');
    state.video.load();
  }
  state.video = null;
}

// ---------- 2. frame rate and trim ----------

function timeScale() {
  return +document.querySelector('input[name="ts"]:checked').value || 1;
}

function setupClipView() {
  const { timing, video, file } = state;
  const fps = roundFps(timing.fps);
  facts($('clip-facts'), [
    ['File', escapeHtml(file.name)],
    ['Size', `${video.videoWidth} × ${video.videoHeight}`],
    ['Frames in file', `${timing.frameTimes.length}`],
    ['File frame rate', `${fps} fps${timing.variable ? ' (variable)' : ''}`],
    ['Length', fmtS(timing.duration)],
    ['Codec', timing.codec || '?'],
  ]);
  // A file with a high frame rate is a slow-motion original that plays at real
  // speed; a low one might be a slowed export. Only the person filming knows.
  const high = fps >= 100;
  $('speed-hint').textContent = high
    ? `This file holds ${fps} frames per second, so it is most likely a slow-motion original that plays at real speed.`
    : `This file holds ${fps} frames per second. If it was filmed in slow motion and plays slowed down in a normal video player, pick how much slower.`;
  document.querySelector('input[name="ts"][value="1"]').checked = true;

  const slot = $('preview-slot');
  slot.replaceChildren(video);
  video.controls = true;
  video.className = 'preview-video';
  $('trim-start').value = '0.00';
  $('trim-end').value = timing.duration.toFixed(2);
  $('trim-start').max = $('trim-end').max = timing.duration.toFixed(2);
  updateClipSummary();
}

function trimRange() {
  const d = state.timing.duration;
  let a = parseFloat($('trim-start').value), b = parseFloat($('trim-end').value);
  if (!Number.isFinite(a)) a = 0;
  if (!Number.isFinite(b)) b = d;
  a = Math.max(0, Math.min(d, a)); b = Math.max(0, Math.min(d, b));
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

function updateClipSummary() {
  if (!state.timing) return;
  const ts = timeScale();
  const real = captureFps(state.timing.fps, ts);
  $('capture-fps').innerHTML = `Frame rate of the movement: <b>${roundFps(real)} fps</b> · one frame = ${(1000 / real).toFixed(1)} ms of real time`;
  const warn = $('fps-warn');
  warn.hidden = real >= MIN_RELIABLE_FPS;
  if (!warn.hidden) {
    warn.textContent = `Under ${MIN_RELIABLE_FPS} fps every result will be flagged as low confidence: one frame of error is ${(1000 / real).toFixed(0)} ms of flight time, several cm of jump height. Film at 120 or 240 fps.`;
  }
  const { start, end } = trimRange();
  const n = framesInRange(state.timing.frameTimes, start, end).length;
  $('trim-summary').textContent = `${n} frames to track · ${fmtS((end - start) / ts)} of real time${n > LONG_TRACK_FRAMES ? ' · long: trim to the jump to save time' : ''}`;
  $('track').disabled = n < 2;
}

$('timescale').addEventListener('change', updateClipSummary);
$('trim-start').addEventListener('input', updateClipSummary);
$('trim-end').addEventListener('input', updateClipSummary);
$('set-start').addEventListener('click', () => { $('trim-start').value = state.video.currentTime.toFixed(2); updateClipSummary(); });
$('set-end').addEventListener('click', () => { $('trim-end').value = state.video.currentTime.toFixed(2); updateClipSummary(); });
$('clip-back').addEventListener('click', () => { releaseClip(); showView('upload'); });

// ---------- 3. track ----------

$('track').addEventListener('click', () => runTracking().catch((err) => {
  console.error(err);
  showView('clip');
  alert(err.message || String(err));
}));

async function runTracking() {
  const { video, timing, file } = state;
  const ts = timeScale();
  const trim = trimRange();
  const indices = framesInRange(timing.frameTimes, trim.start, trim.end);
  video.pause();
  video.controls = false;
  showView('processing');
  $('progress').removeAttribute('value');
  $('progress-text').textContent = 'Loading the pose model…';
  const wake = await requestWakeLock();
  state.abort = new AbortController();
  try {
    if (!state.estimator) state.estimator = await createEstimator('thunder');
    const t0 = performance.now();
    let partial = false;
    let out;
    try {
      out = await trackFrames(video, state.estimator, timing.frameTimes, indices, {
        signal: state.abort.signal,
        onProgress: (done, total) => {
          $('progress').max = total;
          $('progress').value = done;
          const left = secondsLeft((performance.now() - t0) / 1000, done, total);
          $('progress-text').textContent = `Frame ${done} of ${total} · ${fmtLeft(left)}`;
        },
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
      if (!err.partial || err.partial.frames.length < 2) { showView('clip'); video.controls = true; return; }
      out = err.partial;
      partial = true;
    }
    const kpFile = buildKeypointFile({
      source: { name: file.name, size: file.size, lastModified: file.lastModified, width: video.videoWidth, height: video.videoHeight },
      timing, timeScale: ts, model: MODEL, frames: out.frames, trim,
    });
    kpFile.processingSeconds = Math.round((performance.now() - t0) / 100) / 10;
    showResult(kpFile, out.images, { partial });
  } finally {
    wake?.release?.().catch(() => {});
    state.abort = null;
  }
}

$('cancel').addEventListener('click', () => state.abort?.abort());

async function requestWakeLock() {
  try { return await navigator.wakeLock?.request('screen'); } catch { return null; }
}

// ---------- 4. result ----------

function showResult(kpFile, images, { partial = false } = {}) {
  state.result = kpFile;
  state.player?.destroy();
  const frames = kpFile.frames;
  state.player = new ReplayPlayer($('player'), {
    frames, images, width: kpFile.source.width, height: kpFile.source.height, fps: kpFile.fps, name: kpFile.source.name,
  });
  const sum = trackingSummary(frames);
  const span = frames[frames.length - 1].t - frames[0].t;
  facts($('result-facts'), [
    ['Frames tracked', `${frames.length}${partial ? ' (stopped early)' : ''}`],
    ['Real time covered', fmtS(span, 3)],
    ['Frame rate of the movement', `${roundFps(kpFile.fps)} fps`],
    ['Legs visible', `${Math.round(sum.lowerBody * 100)}% of frames`],
    ['Mean leg confidence', sum.meanLegScore.toFixed(2)],
    ...(kpFile.processingSeconds ? [['Tracking took', fmtS(kpFile.processingSeconds, 0)]] : []),
  ]);
  const warns = [];
  if (kpFile.lowFrameRate) warns.push(`Frame rate under ${MIN_RELIABLE_FPS} fps: results from this clip will be low confidence.`);
  if (sum.lowerBody < 0.9) warns.push('The legs were lost in more than 1 frame in 10. Check the replay: the athlete may leave the frame, or be too small or too dark.');
  if (kpFile.source.variableFrameRate) warns.push('This file has a variable frame rate. Real frame times are used, but check the replay looks smooth.');
  if (!images) warns.push('Skeleton only: open the video and track it again to see the frames.');
  $('result-warn').textContent = warns.join(' ');
  $('result-warn').hidden = !warns.length;
  $('export').disabled = false;
  showView('result');
  // The replay canvas sizes itself once it's visible.
  requestAnimationFrame(() => state.player?.resize());
}

$('save-kp').addEventListener('click', () => {
  if (!state.result) return;
  const blob = new Blob([JSON.stringify(state.result)], { type: 'application/json' });
  download(blob, keypointFileName(state.result.source.name, state.result.createdAt));
});

$('export').addEventListener('click', async () => {
  if (!state.player) return;
  const status = $('export-status');
  status.hidden = false;
  $('export').disabled = true;
  state.exportAbort = new AbortController();
  const speed = state.player.speed;
  $('export-text').textContent = `Recording at ${speedLabel(speed)} real speed. Keep this page open.`;
  try {
    const blob = await state.player.exportVideo({
      speed,
      signal: state.exportAbort.signal,
      onProgress: (done, total) => { $('export-progress').max = total; $('export-progress').value = done; },
    });
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const base = keypointFileName(state.result.source.name, state.result.createdAt).replace(/_keypoints\.json$/, '');
    download(blob, `${base}_overlay.${ext}`);
    $('export-text').textContent = `Saved (${(blob.size / 1e6).toFixed(1)} MB, ${ext.toUpperCase()}).`;
  } catch (err) {
    $('export-text').textContent = err.name === 'AbortError' ? 'Export stopped.' : `Export failed: ${err.message}`;
  } finally {
    $('export').disabled = false;
    state.exportAbort = null;
  }
});
$('export-cancel').addEventListener('click', () => state.exportAbort?.abort());

$('new-clip').addEventListener('click', () => {
  state.player?.destroy();
  state.player = null;
  state.result = null;
  $('export-status').hidden = true;
  releaseClip();
  showView('upload');
});

function speedLabel(s) {
  return { 0.125: '⅛', 0.25: '¼', 0.5: '½', 1: 'full' }[s] || `${s}×`;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- open a saved keypoint file ----------

$('kpfile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  showError('');
  try {
    const kp = parseKeypointFile(await f.text());
    showResult(kp, null);
  } catch (err) {
    showError(err instanceof SyntaxError ? 'This file is not valid JSON.' : err.message);
  }
});

// ---------- offline ----------

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// For tests and debugging in the console.
window.__vt = { state, seek };
