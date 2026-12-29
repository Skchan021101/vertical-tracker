# Vertical Tracker

Volleyball approach-jump analyzer: a browser app (no build step) that tracks a phone video with MoveNet and
measures the jump. **`SPEC.md` is the source of truth**: goal, metrics, filming protocol, phases, decisions.

## Rules

- Start each session by reading `SPEC.md` and saying which phase is in progress (see its Status table).
- Work one phase at a time; ask before starting the next. Stop after each phase for the user to test on real clips.
- Write each metric's formula as a comment above the code that computes it.
- Test metrics with synthetic keypoint sequences where the right answer is known (a 0.6 s flight gives 44.1 cm).
- Ask before adding a large dependency or changing the pose model.
- Never assume fps (use `js/core/mp4.js` frame times); never smooth across takeoff or landing.
- Keep all physics in SI units internally; convert only for display.
- Keep video and personal data out of git (`samples/` and `data/` are ignored).
- Record decisions that change the brief in SPEC.md's Decisions list; don't rewrite the brief itself.

## Working on the code

- `npm test` runs the Node unit tests (pure modules in `js/core/`, fixtures in `tests/fixtures/`).
- `npm start` serves the app at http://localhost:8080.
- `tools/make-synth-clip.sh out.mp4 240` renders a synthetic jump with known takeoff (0.900 s) and landing (1.500 s);
  its poses come from `tests/helpers/synth.mjs`. `tools/track-clip.cjs` runs MoveNet on a clip headless.
- `node tools/compare-events.mjs FILE...` scores automatic events against the hand picks in saved keypoint files.
- Bump `CACHE` in `sw.js` and list new files in its `SHELL` when adding or renaming app files.
