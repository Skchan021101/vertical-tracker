// Run-ups with known steps (cm, s, cm/s), from a slow warm-up to a fast,
// long one. Used by phase2.test.mjs and checked by ../approach-clip.test.mjs.
export const APPROACHES = [
  ['typical', { penStep: 140, finalStep: 50, tPen: 0.30, tFinal: 0.16, speed: 350, hipDrop: 12 }],
  ['fast and long', { penStep: 175, finalStep: 65, tPen: 0.32, tFinal: 0.15, speed: 440, hipDrop: 16 }],
  ['slow and short', { penStep: 95, finalStep: 40, tPen: 0.34, tFinal: 0.22, speed: 230, hipDrop: 10 }],
];
