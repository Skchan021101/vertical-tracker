// Annotated replay: the tracked frames with the skeleton on top, played in
// slow motion at real-time-correct speed, stepped frame by frame, or exported
// as a video file.

import { drawSkeleton } from './skeleton.js';

const SPEEDS = [
  { v: 0.125, label: '⅛×' }, { v: 0.25, label: '¼×' }, { v: 0.5, label: '½×' }, { v: 1, label: '1×' },
];
const CACHE_SIZE = 60;
const PREFETCH = 16;

// Index of the last frame at or before time t (frames sorted by t).
export function frameAt(frames, t) {
  let lo = 0, hi = frames.length - 1;
  if (t <= frames[0].t) return 0;
  if (t >= frames[hi].t) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export class ReplayPlayer {
  // data: { frames: [{ i, t, kps }], width, height, images?: Blob[], fps, name }
  // opts: { overlay(ctx, idx, geom, { speedLabel }), onFrame(idx) }
  constructor(root, data, { overlay = null, onFrame = null } = {}) {
    this.overlay = overlay;
    this.onFrame = onFrame;
    this.root = root;
    this.data = data;
    this.frames = data.frames;
    this.images = data.images?.length === data.frames.length ? data.images : null;
    this.idx = 0;
    this.speed = 0.25;
    this.playing = false;
    this.showSkeleton = true;
    this.cache = new Map();
    this.pending = new Map();
    this.lastBitmap = null;
    root.classList.add('player');
    root.innerHTML = `
      <div class="stage"><canvas aria-label="Replay of the jump with the tracked skeleton"></canvas></div>
      <div class="controls">
        <button type="button" class="btn icon" data-act="prev" aria-label="Previous frame">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></button>
        <button type="button" class="btn icon primary" data-act="play" aria-label="Play">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></button>
        <button type="button" class="btn icon" data-act="next" aria-label="Next frame">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5l11 7-11 7z"/></svg></button>
        <input type="range" min="0" max="${this.frames.length - 1}" step="1" value="0" aria-label="Frame" data-act="scrub">
        <select data-act="speed" aria-label="Playback speed (of real time)">
          ${SPEEDS.map((s) => `<option value="${s.v}"${s.v === this.speed ? ' selected' : ''}>${s.label}</option>`).join('')}
        </select>
        <label class="toggle"><input type="checkbox" data-act="skeleton" checked> Skeleton</label>
      </div>
      <div class="stepper">
        <button type="button" class="btn step" data-act="back1" aria-label="Back one frame">−1</button>
        <div class="finescrub" role="slider" tabindex="0" aria-label="Fine scrub: drag to step frame by frame"
          aria-valuemin="1" aria-valuemax="${this.frames.length}" aria-valuenow="1"><span>drag to step frames</span></div>
        <button type="button" class="btn step" data-act="fwd1" aria-label="Forward one frame">+1</button>
      </div>
      <p class="readout" aria-live="off"></p>`;
    this.canvas = root.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.scrub = root.querySelector('[data-act="scrub"]');
    this.playBtn = root.querySelector('[data-act="play"]');
    this.readout = root.querySelector('.readout');
    root.querySelector('[data-act="prev"]').addEventListener('click', () => { this.pause(); this.show(this.idx - 1); });
    root.querySelector('[data-act="next"]').addEventListener('click', () => { this.pause(); this.show(this.idx + 1); });
    this.playBtn.addEventListener('click', () => (this.playing ? this.pause() : this.play()));
    this.scrub.addEventListener('input', () => { this.pause(); this.show(+this.scrub.value); });
    root.querySelector('[data-act="speed"]').addEventListener('change', (e) => { this.speed = +e.target.value; if (this.playing) this.play(); });
    root.querySelector('[data-act="skeleton"]').addEventListener('change', (e) => { this.showSkeleton = e.target.checked; this.render(); });
    root.querySelector('[data-act="back1"]').addEventListener('click', () => { this.pause(); this.show(this.idx - 1); });
    root.querySelector('[data-act="fwd1"]').addEventListener('click', () => { this.pause(); this.show(this.idx + 1); });
    // Fine scrub: one frame per 8 px of drag, however long the clip (the
    // range slider skips frames at 240 fps).
    this.fine = root.querySelector('.finescrub');
    const PX_PER_FRAME = 8;
    let drag = null;
    this.fine.addEventListener('pointerdown', (e) => {
      this.pause();
      this.fine.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, idx: this.idx };
    });
    this.fine.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      this.fine.style.backgroundPositionX = `${dx}px`;
      const n = drag.idx + Math.round(dx / PX_PER_FRAME);
      if (n !== this.idx) this.show(n);
    });
    const end = () => { drag = null; };
    this.fine.addEventListener('pointerup', end);
    this.fine.addEventListener('pointercancel', end);
    this.fine.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.stopPropagation(); e.preventDefault(); this.pause(); this.show(this.idx + (e.key === 'ArrowLeft' ? -1 : 1)); }
    });
    this.onKey = (e) => {
      if (!root.isConnected || e.target.closest?.('input[type=text],input[type=number],select,textarea')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.pause(); this.show(this.idx - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.pause(); this.show(this.idx + 1); }
      else if (e.key === ' ' && e.target === document.body) { e.preventDefault(); this.playing ? this.pause() : this.play(); }
    };
    document.addEventListener('keydown', this.onKey);
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(root.querySelector('.stage'));
    this.show(0);
  }

  destroy() {
    this.pause();
    this.ro.disconnect();
    document.removeEventListener('keydown', this.onKey);
    for (const b of this.cache.values()) b.close?.();
    this.cache.clear();
  }

  resize() {
    const stage = this.root.querySelector('.stage');
    const cssW = stage.clientWidth || 640;
    const aspect = this.data.height / this.data.width;
    const cssH = Math.min(cssW * aspect, window.innerHeight * 0.7);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.style.width = `${cssH / aspect}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round((cssH / aspect) * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.render();
  }

  // ---------- frame images ----------

  bitmap(n) {
    if (!this.images) return Promise.resolve(null);
    if (this.cache.has(n)) {
      const b = this.cache.get(n);
      this.cache.delete(n); this.cache.set(n, b); // most recently used last
      return Promise.resolve(b);
    }
    if (!this.pending.has(n)) {
      this.pending.set(n, createImageBitmap(this.images[n]).then((b) => {
        this.pending.delete(n);
        this.cache.set(n, b);
        while (this.cache.size > CACHE_SIZE) {
          const [old, ob] = this.cache.entries().next().value;
          if (Math.abs(old - this.idx) < PREFETCH) break; // keep what's about to be shown
          this.cache.delete(old); ob.close?.();
        }
        return b;
      }));
    }
    return this.pending.get(n);
  }

  prefetch(from) {
    for (let n = from; n < Math.min(this.frames.length, from + PREFETCH); n++) this.bitmap(n);
  }

  // ---------- drawing ----------

  show(n) {
    this.idx = Math.max(0, Math.min(this.frames.length - 1, n));
    this.scrub.value = String(this.idx);
    this.fine.setAttribute('aria-valuenow', String(this.idx + 1));
    this.onFrame?.(this.idx);
    const want = this.idx;
    this.render();
    if (this.images && !this.cache.has(want)) this.bitmap(want).then(() => { if (this.idx === want) this.render(); });
    this.prefetch(this.idx + 1);
  }

  render() {
    const bmp = this.images ? this.cache.get(this.idx) || this.lastBitmap : null;
    if (bmp) this.lastBitmap = bmp;
    drawFrame(this.ctx, this.canvas.width, this.canvas.height, this.data, this.frames[this.idx], bmp, {
      skeleton: this.showSkeleton || !this.images,
      label: this.overlay ? '' : this.label(this.idx),
      overlay: this.overlay && ((ctx, g) => this.overlay(ctx, this.idx, g, { speedLabel: this.playing ? speedText(this.speed) : '' })),
    });
    const f = this.frames[this.idx];
    this.readout.textContent = `Frame ${this.idx + 1} of ${this.frames.length} · ${(f.t - this.frames[0].t).toFixed(3)} s · video frame #${f.i}`;
  }

  setOverlay(fn) {
    this.overlay = fn;
    this.render();
  }

  label(n) {
    const f = this.frames[n];
    return `${((f.t - this.frames[0].t) * 1000).toFixed(0)} ms`;
  }

  // ---------- playback (real-time-correct) ----------

  play() {
    this.pause();
    if (this.idx >= this.frames.length - 1) this.show(0);
    this.playing = true;
    this.render();
    this.playBtn.setAttribute('aria-label', 'Pause');
    this.playBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
    const startWall = performance.now();
    const startT = this.frames[this.idx].t;
    const tick = () => {
      if (!this.playing) return;
      const t = startT + ((performance.now() - startWall) / 1000) * this.speed;
      const n = frameAt(this.frames, t);
      if (n !== this.idx) this.show(n);
      if (n >= this.frames.length - 1) { this.pause(); return; }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  pause() {
    const was = this.playing;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    if (was) this.render();
    this.playBtn.setAttribute('aria-label', 'Play');
    this.playBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
  }

  // ---------- export ----------

  // Records the replay at `speed` of real time into a video file.
  async exportVideo({ speed = this.speed, fps = 30, maxDim = 720, onProgress, signal } = {}) {
    if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video.');
    const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
      .find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) throw new Error('This browser cannot record video.');
    const k = Math.min(1, maxDim / Math.max(this.data.width, this.data.height));
    const c = document.createElement('canvas');
    c.width = Math.round(this.data.width * k / 2) * 2;
    c.height = Math.round(this.data.height * k / 2) * 2;
    const ctx = c.getContext('2d');
    const stream = c.captureStream(fps);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6e6 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });

    const t0 = this.frames[0].t;
    const span = this.frames[this.frames.length - 1].t - t0;
    const total = Math.max(1, Math.ceil((span / speed) * fps) + 1);
    // Draw the first frame before recording starts so the file doesn't open black.
    const first = await this.bitmap(0);
    const opts = (idx) => ({
      skeleton: true,
      label: this.overlay ? '' : this.label(idx),
      overlay: this.overlay && ((cx, g) => this.overlay(cx, idx, g, { speedLabel: speedText(speed) })),
    });
    drawFrame(ctx, c.width, c.height, this.data, this.frames[0], first, opts(0));
    rec.start(1000);
    const startWall = performance.now();
    for (let n = 0; n < total; n++) {
      if (signal?.aborted) { rec.stop(); await stopped; stream.getTracks().forEach((t) => t.stop()); throw new DOMException('Cancelled', 'AbortError'); }
      const idx = frameAt(this.frames, t0 + (n / fps) * speed);
      const bmp = await this.bitmap(idx);
      this.prefetch(idx + 1);
      drawFrame(ctx, c.width, c.height, this.data, this.frames[idx], bmp, opts(idx));
      onProgress?.(n + 1, total);
      const wait = startWall + ((n + 1) * 1000) / fps - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    return new Blob(chunks, { type: mime.split(';')[0] });
  }
}

function speedText(s) {
  return SPEEDS.find((x) => x.v === s)?.label ?? `${s}×`;
}

// Draws one frame (image if any, skeleton, overlay, time label) to fill w x h.
export function drawFrame(ctx, w, h, data, frame, bitmap, { skeleton = true, label = '', overlay = null } = {}) {
  ctx.fillStyle = '#0d1418';
  ctx.fillRect(0, 0, w, h);
  const k = Math.min(w / data.width, h / data.height);
  const ox = (w - data.width * k) / 2, oy = (h - data.height * k) / 2;
  if (bitmap) ctx.drawImage(bitmap, ox, oy, data.width * k, data.height * k);
  if (skeleton && frame) {
    const lw = Math.max(2, Math.min(w, h) / 160);
    drawSkeleton(ctx, frame.kps, { k, ox, oy, lineWidth: lw });
  }
  if (overlay) overlay(ctx, { k, ox, oy, w, h });
  if (label) {
    const fs = Math.max(12, Math.round(Math.min(w, h) / 22));
    ctx.font = `600 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const pad = fs * 0.45;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(pad, pad, tw + pad * 2, fs + pad * 1.2);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'top';
    ctx.fillText(label, pad * 2, pad * 1.6);
  }
}
