// Drawing a pose over a frame. Left limbs orange, right limbs blue, so a
// left / right swap by the pose model shows straight away.

import { BONES } from './core/keypoints.js';

export const SKELETON_COLORS = { left: '#ff8a3d', right: '#36c5f0', centre: '#ffffff' };
const MIN_SCORE = 0.2;

// kps in source pixels; k: canvas pixels per source pixel; ox/oy: offset.
export function drawSkeleton(ctx, kps, { k = 1, ox = 0, oy = 0, lineWidth = 3, minScore = MIN_SCORE } = {}) {
  const P = (i) => [ox + kps[i][0] * k, oy + kps[i][1] * k];
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // A dark outline under each bone keeps it readable on bright backgrounds.
  for (const pass of ['outline', 'colour']) {
    for (const [side, bones] of Object.entries(BONES)) {
      ctx.strokeStyle = pass === 'outline' ? 'rgba(0,0,0,0.55)' : SKELETON_COLORS[side];
      ctx.lineWidth = pass === 'outline' ? lineWidth + 2.5 : lineWidth;
      for (const [a, b] of bones) {
        if (kps[a][2] < minScore || kps[b][2] < minScore) continue;
        const [x1, y1] = P(a), [x2, y2] = P(b);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
    }
  }
  for (let i = 0; i < kps.length; i++) {
    if (kps[i][2] < minScore) continue;
    const [x, y] = P(i);
    const side = i === 0 ? 'centre' : i % 2 ? 'left' : 'right';
    ctx.fillStyle = SKELETON_COLORS[side];
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, lineWidth * 0.9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}
