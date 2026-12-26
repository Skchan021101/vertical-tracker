# Vertical Tracker

Film a volleyball approach jump on a phone and see what's behind the height: approach, plant, arm swing and takeoff.
A personal training tool, built in phases (see [SPEC.md](SPEC.md)).

Everything runs on the device. The video is never uploaded: the pose model (MoveNet Thunder) runs in the browser with
TensorFlow.js.

## What it does now (Phases 0 and 1)

- **Choose a clip** (MP4 or MOV straight from the phone camera). The filming protocol is shown on the same screen.
- **True frame timing.** The app reads every frame's timestamp from the file itself, so a 240 fps slow-motion clip is
  tracked as 240 fps, never assumed to be 30. If the file is a slowed-down export, say how much slower (2×, 4×, 8×) and
  the times are corrected.
- **Trim** to the jump so fewer frames need tracking.
- **Track every frame** (no skipping) and keep each frame's 17 keypoints with their confidence scores.
- **Jump height** from flight time (h = g·t²/8), with hip rise as a cross-check, shown as a big number with flight time
  and frame rate.
- **Plant metrics:** plant depth, smallest knee and hip angles, trunk lean at the lowest point, ground contact,
  eccentric and concentric times.
- **Confidence flags** when something is off: low frame rate, the two heights disagreeing, a bent-knee landing, a flight
  arc that doesn't fit gravity (wrong slow-motion setting), a doubtful plant, hidden legs.
- **Replay** with the skeleton over the video, the phase in the corner, live knee and hip angles, the hip trail and a
  jump-height bar. Play at ⅛, ¼, ½ or full real speed, step with the big −1 / +1 buttons or drag the fine-scrub strip.
  The event timeline under it marks plant, lowest point, takeoff, peak and landing: tap one to jump there.
- **Key frames:** penultimate step, plant, lowest point, takeoff and peak.
- **Correct the events** by hand when detection is off; the analysis reruns and the picks are saved with the keypoints.
- **Save keypoints** as JSON, so the analysis can be rerun without tracking the video again. Saved files can be opened
  again from the first screen.
- **Export overlay video** (MP4 where the browser can record it, otherwise WebM) at the chosen replay speed, with the
  angles, phase label and height bar drawn in.

Approach, arm swing and takeoff metrics come in Phases 2 and 3.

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
end-to-end checks when no real clip is at hand. `tools/track-clip.cjs` tracks a clip in the app in headless Chromium
and saves its keypoints. `node tools/compare-events.mjs *_keypoints.json` scores the automatic takeoff, landing and
plant against the frames you picked by hand in "Correct the events".

## Credits

Pose, video and offline code started as a copy of [tennis-analyzer](https://github.com/Skchan021101/tennis-analyzer).
Third-party components: see [NOTICE.md](NOTICE.md).
