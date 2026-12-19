# Vertical Tracker

Film a volleyball approach jump on a phone and see what's behind the height: approach, plant, arm swing and takeoff.
A personal training tool, built in phases (see [SPEC.md](SPEC.md)).

Everything runs on the device. The video is never uploaded: the pose model (MoveNet Thunder) runs in the browser with
TensorFlow.js.

## What it does now (Phase 0)

- **Choose a clip** (MP4 or MOV straight from the phone camera). The filming protocol is shown on the same screen.
- **True frame timing.** The app reads every frame's timestamp from the file itself, so a 240 fps slow-motion clip is
  tracked as 240 fps, never assumed to be 30. If the file is a slowed-down export, say how much slower (2×, 4×, 8×) and
  the times are corrected.
- **Trim** to the jump so fewer frames need tracking.
- **Track every frame** (no skipping) and keep each frame's 17 keypoints with their confidence scores.
- **Replay** with the skeleton over the video: play at ⅛, ¼, ½ or full real speed, or step frame by frame (arrow keys
  work too). Left limbs are orange and right limbs blue, so a left/right mix-up by the pose model is easy to spot.
- **Save keypoints** as JSON, so the analysis in later phases can be rerun without tracking the video again. Saved files
  can be opened again from the first screen.
- **Export overlay video** (MP4 where the browser can record it, otherwise WebM) at the chosen replay speed.

Jump height and the technique metrics come in Phases 1–3.

## Run it

```bash
npm start
```

Then open http://localhost:8080. Pushes to `main` deploy to GitHub Pages (`.github/workflows/pages.yml`).

## Test

```bash
npm test
```

`tools/make-fixtures.sh` rebuilds the tiny test clips in `tests/fixtures/` (needs ffmpeg).
`tools/make-synth-clip.sh out.mp4 240` renders a synthetic 240 fps jump with known takeoff and landing times, for
end-to-end checks when no real clip is at hand.

## Credits

Pose, video and offline code started as a copy of [tennis-analyzer](https://github.com/Skchan021101/tennis-analyzer).
Third-party components: see [NOTICE.md](NOTICE.md).
