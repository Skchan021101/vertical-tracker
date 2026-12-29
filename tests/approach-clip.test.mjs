// The synthetic run-up must do what its truth says, or the Phase 2
// acceptance tests (tests/acceptance/) would measure against a wrong answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeJump, SYNTH } from './helpers/synth.mjs';
import { APPROACHES } from './acceptance/approaches.mjs';

for (const [name, approach] of APPROACHES) {
  test(`run-up: feet and hips are where the truth says (${name})`, () => {
    const j = makeJump({ approach }), { contacts, speed, hipDrop } = j.truth.approach;
    contacts.forEach((c, k) => {
      const side = k === 1 ? 'far' : 'near';
      for (const dt of [0, 0.03, 0.06]) {
        const a = j.poseCm(c.t + dt).legs[side].ank;
        assert.ok(Math.abs(a[0] / 100 - c.x) < 0.005, `contact ${k} x at +${dt}: ${a[0]}`);
        assert.ok(Math.abs(a[1] - SYNTH.ANKLE_H) < 0.5, `contact ${k} height at +${dt}: ${a[1]}`);
      }
      const before = j.poseCm(c.t - 0.02).legs[side].ank;
      assert.ok(Math.hypot(before[0] / 100 - c.x, (before[1] - SYNTH.ANKLE_H) / 100) > 0.015, `contact ${k} not yet down 20 ms before`);
    });
    const h1 = j.poseCm(contacts[0].t).hip, h2 = j.poseCm(contacts[1].t).hip, h3 = j.poseCm(contacts[2].t).hip;
    assert.ok(Math.abs((h3[0] - h1[0]) / 100 / (contacts[2].t - contacts[0].t) - speed) < 1e-6);
    assert.ok(Math.abs((h1[1] - h2[1]) / 100 - hipDrop) < 1e-6);
  });
}
