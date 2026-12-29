---
name: verify
description: Run Vertical Tracker for real and look at it. Use after changing the page, the overlays, tracking or video export, before saying the change works.
---

`bash scripts/check.sh` opens the page and loads a saved jump, but it never tracks a video or looks at the screen.
Those are the parts that break without a failing test.

1. Run `bash scripts/check.sh` first; fix what it reports.
2. Look at the page. Start `npm start` in the background, then with Playwright (installed in cloud sessions) open
   http://localhost:8080 at 390 x 844 and at 1366 px wide, load `tests/fixtures/synth-240-movenet.json` through
   `#kpfile`, and take a full-page screenshot of each. Read the screenshots: no cut-off text, labels not on top of
   each other, new numbers present and sensible. Phone size matters most: that is where the app is used.
3. If you changed tracking, video reading or export, also track a clip:
   `tools/make-synth-clip.sh /tmp/synth.mp4 240`, then
   `node tools/track-clip.cjs http://localhost:8080/ /tmp/synth.mp4 /tmp/synth.json`.
   This takes 5 to 10 minutes without a GPU, so run it in the background. Then compare the result with the clip's
   true takeoff (0.900 s) and landing (1.500 s).
4. Stop the server you started, by process id. Stopping `npm start` can leave its `python3 -m http.server 8080` running.
5. Report what you looked at and what you did not. A synthetic clip is not a real jump: say so, and leave the
   real-clip checks in SPEC.md to the user.
