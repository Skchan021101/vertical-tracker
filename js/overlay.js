// Phase 1 drawing on top of the replay: knee and hip angle arcs with their
// values on dark chips, the hip trail through the flight, a jump-height bar
// beside the athlete, the phase label top-left and the speed badge top-right.
// Pure canvas drawing from the analysis result; positions come from the
// cleaned tracks (left/right repaired), so the arcs don't jump when the pose
// model swaps the legs.

import { phaseAt } from './core/analyze.js';

const ARC = '#ffd34d';
const TRAIL = '#ff5a7a';
const BAR = '#7cf29a';
const isNum = Number.isFinite;

// Returns draw(ctx, idx, geom, { playing, speedLabel }) for ReplayPlayer.
export function makeOverlay(res, frames) {
  if (!res?.ok) return null;
  const { px, events: ev } = res;
  const [sh, hip, knee, ank] = res.nearSide;
  const P = (k, i) => [px.x[k][i], px.y[k][i]];
  const midHip = (i) => {
    const a = P(11, i), b = P(12, i);
    if (isNum(a[0]) && isNum(b[0])) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return isNum(a[0]) ? a : b;
  };

  return function draw(ctx, idx, g, opts = {}) {
    const S = (p) => [g.ox + p[0] * g.k, g.oy + p[1] * g.k];
    const unit = Math.min(g.w, g.h);
    const font = (px, weight = 650) => `${weight} ${Math.round(px)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const t = frames[idx].t;

    // ----- hip trail and height bar (from takeoff on) -----
    if (ev.takeoffFrame != null && idx > ev.takeoffFrame) {
      const end = Math.min(idx, ev.landingFrame ?? idx);
      ctx.save();
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const [style, width] of [['rgba(0,0,0,0.55)', unit / 95], [TRAIL, unit / 170]]) {
        ctx.strokeStyle = style; ctx.lineWidth = width;
        ctx.beginPath();
        let started = false;
        for (let i = ev.takeoffFrame; i <= end; i++) {
          const m = midHip(i);
          if (!isNum(m[0])) continue;
          const [x, y] = S(m);
          if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
        }
        ctx.stroke();
      }
      ctx.restore();
      drawHeightBar(ctx, res, idx, S, unit, font);
    }

    // ----- angle arcs at the near knee and hip -----
    const ok = (k) => frames[idx].kps[k][2] >= 0.3 && isNum(px.x[k][idx]);
    const kneeVal = res.series.kneeNear?.[idx], hipVal = res.series.hipNear?.[idx];
    if (ok(hip) && ok(knee) && ok(ank)) drawAngle(ctx, S(P(knee, idx)), S(P(hip, idx)), S(P(ank, idx)), kneeVal, unit, font);
    if (ok(sh) && ok(hip) && ok(knee)) drawAngle(ctx, S(P(hip, idx)), S(P(sh, idx)), S(P(knee, idx)), hipVal, unit, font);

    // ----- phase label (top-left) and speed badge (top-right) -----
    const pad = unit / 40;
    const fs = Math.max(13, unit / 20);
    const phase = phaseAt(ev, t);
    const rel = (t - ev.tTakeoff) * 1000;
    const sub = `${rel >= 0 ? '+' : '−'}${Math.abs(rel).toFixed(0)} ms ${rel >= 0 ? 'after' : 'to'} takeoff`;
    chip(ctx, phase, pad, pad, fs, font(fs, 700), '#fff', 'rgba(0,0,0,0.72)', sub, font(Math.max(11, fs * 0.62), 500));
    if (opts.speedLabel) {
      ctx.font = font(fs * 0.85, 700);
      const w = ctx.measureText(opts.speedLabel).width;
      chip(ctx, opts.speedLabel, g.w - pad - w - fs * 0.9, pad, fs * 0.85, font(fs * 0.85, 700), '#16232b', '#ffd34d');
    }
  };
}

// Arc at joint b between the bones to a and c, with the angle on a chip.
function drawAngle(ctx, b, a, c, value, unit, font) {
  const a1 = Math.atan2(a[1] - b[1], a[0] - b[0]);
  const a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
  let d = a2 - a1;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const r = unit / 16;
  ctx.save();
  ctx.lineCap = 'round';
  for (const [style, width] of [['rgba(0,0,0,0.55)', unit / 110], [ARC, unit / 220]]) {
    ctx.strokeStyle = style; ctx.lineWidth = width;
    ctx.beginPath(); ctx.arc(b[0], b[1], r, a1, a1 + d, d < 0); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255, 211, 77, 0.18)';
  ctx.beginPath(); ctx.moveTo(b[0], b[1]); ctx.arc(b[0], b[1], r, a1, a1 + d, d < 0); ctx.closePath(); ctx.fill();
  ctx.restore();
  const v = isNum(value) ? value : Math.abs(d) * 180 / Math.PI;
  // The chip sits on the open side of the angle, away from both bones.
  const mid = a1 + d / 2 + Math.PI;
  const fs = Math.max(12, unit / 26);
  const text = `${Math.round(v)}°`;
  ctx.font = font(fs, 700);
  const tw = ctx.measureText(text).width;
  const cx = b[0] + Math.cos(mid) * (r + fs * 1.1) - tw / 2 - fs * 0.35;
  const cy = b[1] + Math.sin(mid) * (r + fs * 0.9) - fs * 0.65;
  chip(ctx, text, cx, cy, fs, font(fs, 700), '#ffd34d', 'rgba(10,14,18,0.86)');
}

// Bar beside the athlete from standing hip height up to the hips' height now
// (full height and the jump height label once past the peak).
function drawHeightBar(ctx, res, idx, S, unit, font) {
  const ev = res.events;
  if (!isNum(res.peakHipY) || !isNum(res.standingHipY)) return;
  const hx = res.series.hipX;
  const peakI = ev.peakFrame ?? idx;
  const Xbar = (isNum(hx[peakI]) ? hx[peakI] : hx[ev.takeoffFrame]) + 0.45;
  const cur = Math.min(res.peakHipY, Math.max(res.standingHipY, res.series.hipY[Math.min(idx, ev.landingFrame)]));
  const top = idx >= peakI ? res.peakHipY : cur;
  const b0 = S(res.toPx(Xbar, res.standingHipY)), b1 = S(res.toPx(Xbar, top)), bp = S(res.toPx(Xbar, res.peakHipY));
  const w = unit / 55;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(b0[0] - w / 2 - 2, bp[1] - 2, w + 4, b0[1] - bp[1] + 4);
  ctx.fillStyle = BAR;
  ctx.fillRect(b0[0] - w / 2, b1[1], w, b0[1] - b1[1]);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
  for (const y of [b0[1], bp[1]]) { ctx.beginPath(); ctx.moveTo(b0[0] - w, y); ctx.lineTo(b0[0] + w, y); ctx.stroke(); }
  ctx.restore();
  if (idx >= peakI) {
    const fs = Math.max(14, unit / 16);
    chip(ctx, `${Math.round(res.height.flight * 100)} cm`, b0[0] + w * 1.2, bp[1] - fs * 0.2, fs, font(fs, 800), '#0d1418', BAR);
  }
}

// Text on a solid rounded chip; optional second line underneath.
function chip(ctx, text, x, y, fs, f, fg, bg, sub, subFont) {
  ctx.save();
  ctx.font = f;
  let w = ctx.measureText(text).width;
  let h = fs * 1.35;
  if (sub) { ctx.font = subFont; w = Math.max(w, ctx.measureText(sub).width); h += Math.max(fs * 0.75, parseFloat(subFont.split(' ')[1]) * 1.15); }
  const pad = fs * 0.4;
  ctx.fillStyle = bg;
  roundRect(ctx, x, y, w + pad * 2, h, fs * 0.3);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textBaseline = 'top';
  ctx.font = f;
  ctx.fillText(text, x + pad, y + fs * 0.18);
  if (sub) { ctx.font = subFont; ctx.globalAlpha = 0.85; ctx.fillText(sub, x + pad, y + fs * 1.3); }
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
