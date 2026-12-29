# Vertical Tracker

Volleyball approach-jump analyzer: a browser app that tracks a phone video with MoveNet and measures the jump.
`SPEC.md` is the source of truth for the goal, metrics, filming protocol, phases and decisions.

## Before you call something done

- `bash scripts/check.sh` must pass (`npm test` is the fast part of it). CI runs the same script.
- Don't edit the checks, the acceptance tests or the synthetic jump to make them pass: they are how the user knows a
  change works. If one looks wrong, say so.

## Rules, and why

- Read `SPEC.md` first and say which phase is in progress, because later decisions there override the brief.
- Work on one phase and stop after it: the user tests each on real clips, and later phases build on what they find.
- Ask before adding a dependency or changing the pose model. The app has no build step and must load at a track with
  a weak signal, and a new model would make old and new jumps hard to compare.
- Take times from the video itself (`js/core/mp4.js`), never from an assumed frame rate: slow-motion clips lie about
  theirs, and one wrong frame at 30 fps moves the height by about 5 cm.
- Don't smooth across takeoff or landing. The motion changes abruptly there, and blurring it shifts the very moments
  that give the height.
- Compute in SI units and convert only for display, so a cm never gets into a formula that expects metres.
- Write each metric's formula as a comment above its code, so the user can check it against `SPEC.md`.
- Test every metric on synthetic keypoints with a known answer (a 0.6 s flight gives 44.1 cm): real clips don't come
  with the truth.
- Record a decision that changes the brief in SPEC.md's Decisions list and leave the brief as it is, so it stays
  clear what was asked and what changed.
- Keep videos and real keypoint files out of git. The repo is public and its history can't be taken back.

## Not obvious from the code

- Adding or renaming an app file: list it in `SHELL` in `sw.js` and bump `CACHE`, or phones keep an old mix of files.
- Merging to `main` publishes the site.
- `tools/make-synth-clip.sh out.mp4 240` renders the synthetic jump (takeoff 0.900 s, landing 1.500 s), and
  `tools/track-clip.cjs` runs MoveNet on a clip without a phone (5 to 10 minutes).
- `node tools/compare-events.mjs FILE...` scores automatic events against the user's hand picks in saved keypoint files.
