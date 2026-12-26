#!/usr/bin/env node
// Dumps the synthetic jump's poses (tests/helpers/synth.mjs, the one source
// of its kinematics) as JSON for tools/synth_jump.py to draw.
// Usage: node tools/synth-poses.mjs [fps] [duration] > poses.json
import { makeJump } from '../tests/helpers/synth.mjs';

const fps = Number(process.argv[2] || 240), duration = Number(process.argv[3] || 2.2);
const jump = makeJump();
const frames = [];
for (let i = 0; i < Math.round(duration * fps); i++) frames.push(jump.poseCm(i / fps));
process.stdout.write(JSON.stringify({ fps, truth: jump.truth, frames }));
