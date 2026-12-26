// Choose a clip, read its true frame timing, track every frame (Phase 0),
// then find the events and measure the jump and the plant (Phase 1): replay
// with angles and phase labels, metrics card, key frames, event correction,
// saved keypoints and an overlay video.

import { readFileTiming, roundFps } from './core/mp4.js';
import { openVideo, seek, trackFrames, secondsLeft, fmtLeft } from './core/video.js';
import { createEstimator } from './core/pose.js';
import {
  framesInRange, captureFps, buildKeypointFile, parseKeypointFile, keypointFileName, trackingSummary, MIN_RELIABLE_FPS,
} from './core/keypoints.js';
import { ReplayPlayer } from './player.js';
import { analyzeJump } from './core/analyze.js';
import { makeOverlay } from './overlay.js';
import { EventTimeline } from './timeline.js';
import { drawSkeleton } from './skeleton.js';

const $ = (id) => document.getElementById(id);
const MODEL = 'movenet-thunder';
const LONG_TRACK_FRAMES = 2500; // warn before tracking more than this

const state = {
  file: null, timing: null, video: null, estimator: null,
  abort: null, exportAbort: null, player: null, result: null, analysis: null, timeline: null,
};
const HEIGHT_KEY = 'vt.heightCm';
const DEFAULT_HEIGHT_CM = 178;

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
  }, {
    onFrame: (i) => { state.timeline?.setFrame(i); updateFixCurrent(i); },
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
  if (sum.lowerBody < 0.9) warns.push('The legs were lost in more than 1 frame in 10. Check the replay: the athlete may leave the frame, or be too small or too dark.');
  if (kpFile.source.variableFrameRate) warns.push('This file has a variable frame rate. Real frame times are used, but check the replay looks smooth.');
  if (!images) warns.push('Skeleton only: open the video and track it again to see the frames.');
  $('result-warn').textContent = warns.join(' ');
  $('result-warn').hidden = !warns.length;
  $('export').disabled = false;
  $('height-cm').value = String(heightCm());
  showView('result');
  runAnalysis();
  // The replay canvas sizes itself once it's visible.
  requestAnimationFrame(() => state.player?.resize());
}

function heightCm() {
  const v = +localStorage.getItem(HEIGHT_KEY);
  return v >= 120 && v <= 230 ? v : DEFAULT_HEIGHT_CM;
}

$('height-cm').addEventListener('change', (e) => {
  const v = Math.round(+e.target.value);
  if (!(v >= 120 && v <= 230)) { e.target.value = String(heightCm()); return; }
  localStorage.setItem(HEIGHT_KEY, String(v));
  if (state.result) runAnalysis();
});

function runAnalysis() {
  const kp = state.result;
  const res = analyzeJump(kp.frames, {
    heightM: heightCm() / 100, fps: kp.fps, timeScale: kp.timeScale ?? 1, manual: validManual(kp.manual, kp.frames.length),
  });
  state.analysis = res;
  state.player.setOverlay(makeOverlay(res, kp.frames));
  renderBigNumber(res, kp);
  renderFlags(res, kp);
  renderMetrics(res);
  renderTimeline(res);
  renderKeyframes(res);
  renderFix(res);
}

function validManual(m, n) {
  if (!m) return null;
  const ok = (v) => Number.isInteger(v) && v >= 0 && v < n;
  const out = {};
  for (const k of ['plantFrame', 'takeoffFrame', 'landingFrame']) if (ok(m[k])) out[k] = m[k];
  return Object.keys(out).length ? out : null;
}

const cm = (m, d = 1) => (Number.isFinite(m) ? `${(m * 100).toFixed(d)} cm` : '–');
const ms = (s) => (Number.isFinite(s) ? `${Math.round(s * 1000)} ms` : '–');
const deg = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : '–');

function renderBigNumber(res, kp) {
  const el = $('bignum');
  if (!res.ok) {
    el.className = 'bignum fail';
    el.innerHTML = `<span class="label">Jump height</span><span class="num">No jump found</span>
      <span class="sub">Use <b>Correct the events</b> below to mark takeoff and landing by hand.</span>`;
    return;
  }
  const h = res.height;
  el.className = 'bignum';
  el.innerHTML = `<span class="label">Jump height</span>
    <span><span class="num">${(h.flight * 100).toFixed(1)}</span><span class="unit">cm</span></span>
    <span class="sub">${Number.isFinite(h.flightPm) ? `<b>±${Math.max(1, Math.round(h.flightPm * 100))} cm</b> · ` : ''}flight <b>${ms(h.flightTime)}</b> · <b>${roundFps(kp.fps)} fps</b>${Number.isFinite(h.hipRise) ? ` · hip rise <b>${cm(h.hipRise)}</b>` : ''}</span>`;
}

function renderFlags(res, kp) {
  const list = [...res.flags];
  if (kp.lowFrameRate && !list.some((f) => f.id === 'fps')) list.unshift({ level: 'warn', text: `Frame rate under ${MIN_RELIABLE_FPS} fps: results are low confidence.` });
  $('flags').innerHTML = list.map((f) => `<li class="${f.level}">${escapeHtml(f.text)}</li>`).join('');
}

function renderMetrics(res) {
  const el = $('metrics');
  el.className = 'metrics';
  if (!res.ok) { el.innerHTML = '<p class="hint">No metrics without takeoff and landing.</p>'; $('scale-note').textContent = ''; return; }
  const h = res.height, p = res.plant;
  const g = h.gravity;
  const rows = (pairs) => `<dl>${pairs.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  el.innerHTML = `
    <h3>Result</h3>
    ${rows([
      ['Jump height (flight time)', cm(h.flight)],
      ['Jump height (hip rise)', cm(h.hipRise)],
      ['Flight time', ms(h.flightTime)],
      ['Hips at landing vs takeoff', Number.isFinite(h.landingDrop) ? `${h.landingDrop >= 0 ? '−' : '+'}${cm(Math.abs(h.landingDrop))}` : '–'],
    ])}
    <h3>Plant</h3>
    ${p ? rows([
      ['Plant depth (hip drop)', cm(p.depth)],
      [`Min knee angle <small>(${res.nearLeg} / other)</small>`, `${deg(p.minKneeNear)} <small>/ ${deg(p.minKneeFar)}</small>`],
      ['Min hip angle', deg(p.minHipNear)],
      ['Trunk lean at lowest point', deg(p.trunkLeanAtLowest)],
      ['Ground contact', ms(p.contactTime)],
      ['Eccentric (to lowest point)', ms(p.eccentricTime)],
      ['Concentric (to takeoff)', ms(p.concentricTime)],
    ]) : '<p class="hint">No plant contact found. Mark it in <b>Correct the events</b>.</p>'}`;
  $('scale-note').textContent = `${Math.round(res.scale.pxPerM)} px per m${g ? ` · flight arc fits g = ${g.gEst.toFixed(2)} m/s²` : ''}`;
}

function renderTimeline(res) {
  let el = $('timeline');
  if (!el) { el = document.createElement('div'); el.id = 'timeline'; }
  state.player.root.querySelector('.stage').after(el);
  state.timeline?.destroy();
  state.timeline = new EventTimeline(el, state.result.frames, res.ok ? res.events : {}, (i) => { state.player.pause(); state.player.show(i); });
  state.timeline.setFrame(state.player.idx);
}

const KEYFRAMES = [
  ['penultimateFrame', 'Penultimate'], ['plantFrame', 'Plant'], ['lowestFrame', 'Lowest'], ['takeoffFrame', 'Takeoff'], ['peakFrame', 'Peak'],
];

function renderKeyframes(res) {
  const box = $('keyframes');
  box.innerHTML = KEYFRAMES.map(([k, name]) => {
    const f = res.ok ? res.events[k] : null;
    return f == null
      ? `<button type="button" class="missing" disabled><canvas width="120" height="160"></canvas><span>${name}: –</span></button>`
      : `<button type="button" data-frame="${f}" aria-label="${name}, frame ${f + 1}"><canvas width="120" height="160"></canvas><span>${name}</span></button>`;
  }).join('');
  box.querySelectorAll('button[data-frame]').forEach((b) => {
    const f = +b.dataset.frame;
    b.addEventListener('click', () => { state.player.pause(); state.player.show(f); });
    drawKeyframe(b.querySelector('canvas'), f);
  });
}

// A 3:4 crop around the athlete: the frame image if there is one, and the skeleton.
async function drawKeyframe(canvas, idx) {
  const kp = state.result;
  const frame = kp.frames[idx];
  const pts = frame.kps.filter((p) => p[2] >= 0.2);
  if (!pts.length) return;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  let sh = (Math.max(...ys) - Math.min(...ys)) * 1.35, sw = sh * 0.75;
  sw = Math.max(sw, (Math.max(...xs) - Math.min(...xs)) * 1.2); sh = sw / 0.75;
  const sx = cx - sw / 2, sy = cy - sh / 2;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = 120 * dpr; canvas.height = 160 * dpr;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0d1418';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const k = canvas.width / sw;
  const bmp = await state.player.bitmap(idx);
  if (!canvas.isConnected) return;
  if (bmp) {
    const r = bmp.width / kp.source.width;
    ctx.drawImage(bmp, sx * r, sy * r, sw * r, sh * r, 0, 0, canvas.width, canvas.height);
  }
  drawSkeleton(ctx, frame.kps, { k, ox: -sx * k, oy: -sy * k, lineWidth: 2 * dpr });
}

// ---------- event correction ----------

const FIX_ROWS = [['plantFrame', 'Plant contact'], ['takeoffFrame', 'Takeoff'], ['landingFrame', 'Landing']];

function renderFix(res) {
  const kp = state.result;
  const auto = res.auto || {};
  const man = validManual(kp.manual, kp.frames.length) || {};
  const label = (f) => (f == null ? '–' : `${f + 1} <small>(#${kp.frames[f].i})</small>`);
  $('fix-table').innerHTML = `<tr><th></th><th>Detected</th><th>Yours</th><th>Difference</th></tr>${FIX_ROWS.map(([k, name]) => {
    const a = auto[k], m = man[k];
    const d = a != null && m != null ? `${m - a > 0 ? '+' : ''}${m - a} frame${Math.abs(m - a) === 1 ? '' : 's'}` : '';
    return `<tr><td>${name}</td><td>${label(a)}</td><td>${m != null ? label(m) : '–'}</td><td>${d}</td></tr>`;
  }).join('')}<tr><td colspan="4" class="hint" id="fix-current"></td></tr>`;
  updateFixCurrent(state.player.idx);
}

function updateFixCurrent(i) {
  const el = $('fix-current');
  if (el && state.result) el.textContent = `Showing frame ${i + 1} (video frame #${state.result.frames[i].i}).`;
}

document.querySelectorAll('#fix [data-set]').forEach((b) => b.addEventListener('click', () => {
  const kp = state.result, res = state.analysis;
  if (!kp) return;
  const key = b.dataset.set;
  const m = { ...(validManual(kp.manual, kp.frames.length) || {}) };
  m[key] = state.player.idx;
  // Takeoff and landing are used as a pair: fill the other from what's shown.
  if (key !== 'plantFrame') {
    const other = key === 'takeoffFrame' ? 'landingFrame' : 'takeoffFrame';
    if (m[other] == null && res?.ok) m[other] = res.events[other];
    if (m.takeoffFrame != null && m.landingFrame != null && m.landingFrame <= m.takeoffFrame) {
      alert('Landing has to come after takeoff.');
      return;
    }
  }
  kp.manual = m;
  runAnalysis();
}));

$('fix-reset').addEventListener('click', () => {
  if (!state.result) return;
  delete state.result.manual;
  runAnalysis();
});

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
  state.analysis = null;
  state.timeline?.destroy();
  state.timeline = null;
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
window.__vt = { state, seek, runAnalysis };
