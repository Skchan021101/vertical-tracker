# Jump analyzer: build brief

Source: the build brief written on 2026-12-19. The brief is kept below as written.
Where a later decision changes it, the decision is recorded in **Decisions** and the brief is left untouched.

## Status

| Phase | State |
|---|---|
| 0. Foundation | Built; the real-clip test is still outstanding |
| 1. Jump height and plant | Built, waiting for the user to test on 5 real clips (started 2026-12-23 at the user's request, before the Phase 0 real-clip test) |
| 2. Approach | Not started |
| 3. Arm swing and takeoff | Not started |
| 4. History and comparison | Not started |

## Decisions

1. **Source repo** (2026-12-19). The stroke analyzer is
   [`Skchan021101/tennis-analyzer`](https://github.com/Skchan021101/tennis-analyzer), copied from commit `eba572b`.
   The answers that settled the brief's open question are recorded here.
2. **Stack: browser app, MoveNet** (2026-12-19, chosen by the user). The stroke analyzer is not Python. It is a
   browser app (plain ES modules, no build step) running TensorFlow.js 4.22 and MoveNet Thunder on the device.
   Per the brief ("use the same stack and pose model as the stroke analyzer"), this app does the same:
   - Analysis runs in the phone's browser; video never leaves the device. Hosted on GitHub Pages and works offline
     (service worker), so it can be used at the track with a weak signal.
   - Jump history (Phase 4) goes in IndexedDB in the browser instead of SQLite.
   - Tests run in Node (`npm test`) on pure modules, as in the stroke analyzer.
3. **No heel or toe points.** MoveNet has 17 keypoints (COCO): ankles but no heel or toe. Foot contacts (Phase 1)
   are found from the ankle points instead of heel and toe. If ankle-based contact detection misses the Phase 1
   target (takeoff and landing within 1 frame of the user's pick), propose a pose model change, and ask
   before making it (see the working rules).
4. **Frame timing from the container.** The app never assumes fps: `js/core/mp4.js` reads every frame's presentation
   time from the MP4/MOV sample tables (stts, ctts, edit list), and tracking visits every frame at those times.
   Whether a file is a real-speed slow-motion original (e.g. 240 fps) or a slowed export (e.g. 30 fps playing 8×
   slower) cannot be read from the file reliably, so the user confirms it on the clip screen. The app suggests
   real speed when the file holds 100 fps or more. Idea for Phase 1: check the choice against gravity, since the
   hip's flight path must fit g = 9.81 m/s² once the pixel scale is known.
5. **Repo name and layout.** The repo is `vertical-tracker` (not `jump-analyzer`). The layout follows the brief's
   suggested structure, adapted to JavaScript:

   ```
   vertical-tracker/
     SPEC.md              this brief
     CLAUDE.md            short rules + link to SPEC.md
     index.html, css/, icons/, manifest.webmanifest, sw.js   the web app shell
     js/
       app.js             page logic (upload, clip check, tracking, result)
       player.js          annotated replay + overlay video export
       skeleton.js        skeleton drawing
       overlay.js         (Phase 1) angle arcs, hip trail, height bar, phase label
       timeline.js        (Phase 1) event timeline under the replay
       core/              pure modules, no DOM, tested in Node, except pose.js and video.js
         pose.js          copied unchanged from the stroke analyzer
         video.js         open, seek, per-frame tracking (helpers copied from the stroke analyzer)
         mp4.js           true frame timing from the MP4/MOV container
         keypoints.js     keypoint file format, trim, frame-rate helpers
         signal.js        (Phase 1) filters, gap fill, parabola fit
         clean.js         (Phase 1) confidence gating, left/right repair, outliers, gaps
         scale.js         (Phase 1) pixels per metre from body segments
         phases.js        (Phase 1) ground line, contacts, flight, plant
         analyze.js       (Phase 1) the pipeline: events, metrics, confidence flags
         metrics/         (Phases 1-3) approach.js, plant.js, arms.js, takeoff.js, height.js
     models/, vendor/     MoveNet Thunder weights and TensorFlow.js (from the stroke analyzer)
     samples/             test clips (gitignored, listed in samples/README.md)
     tests/               node:test unit tests + tiny fixture clips
     tools/               fixture and synthetic-clip generators
   ```
6. **Result screen additions** (2026-12-19, from the research below, approved by the user). The reels the user had
   seen are recorded clips annotated afterwards, not live tracking. Live phone pose runs at about 30 fps, too coarse for
   contact or flight timing, so the app stays upload-and-analyze. These go into the phases as follows:

   | Addition | Phase |
   |---|---|
   | Event timeline under the video: ticks for plant, lowest point, takeoff, peak, landing (penultimate step from Phase 2); tap a tick to jump there; contact and flight shaded as bands | 1 |
   | Knee and hip angle arcs drawn at the joint, degree label on a solid dark chip (readable in sunlight) | 1 |
   | Jump height as a big number at the top of the result screen, flight time and frame rate under it | 1 |
   | Hip trail through the flight and a jump-height bar beside the athlete (standing hip height to peak) | 1 |
   | Large ±1 frame buttons and a fine-scrub strip (dragging the slider at 240 fps skips frames) | 1 |
   | Synced graph under the video with a playhead: knee angle, hip height, wrist height over time, same event ticks | 3 |
   | "Reel" export: the overlay video with angles, phase label and the stats panel burned in | 4 |
   | Trend vs the last 5 jumps next to the big number | 4 |
   | Compare: the two clips stacked on a phone (side by side on a wide screen), synced at takeoff, plus a ghost overlay at 50% | 4 |

   Portrait-phone layout, top to bottom: big number strip → video (stays in view) with skeleton, angle arcs, phase label
   top-left, speed badge top-right → event timeline → frame controls → synced graph (Phase 3) → key-frame strip →
   metrics card grouped by phase → Compare and Export buttons. A landscape side-on clip only fills about a third of the
   screen height, so stats go below the video rather than over the athlete. On a wide screen: video about 65% on the
   left, big number, metrics card and key frames in a column on the right, timeline and graph full width below.
7. **Phase 1 techniques** (2026-12-19, from the research below). Starting points, to be checked against the user's
   manual takeoff and landing picks:
   - **Contacts from ankles only:** fit a ground line (not a constant, to allow camera tilt) to the lowest ankle
     positions in the approach. Contact = ankle within a tolerance of the line and ankle speed under a threshold for at
     least N frames. Use separate tolerances for plant contact (heel first) and takeoff (toe last), since the ankle sits
     above both. Interpolate the threshold crossing for sub-frame timing.
   - **Hip parabola:** fit hip height to a parabola over the inner flight frames (drop about 15–20 ms at each end).
     Use it to refine takeoff and landing (where the measured hip leaves the fit), and as the hip-rise height cross-check.
   - **Gravity check of the time scale:** with the body-height pixel scale, the fitted curvature gives an estimate of g.
     Warn when it is far from 9.81 m/s²: an 8× slowed export reads about 64× too low, and some iPhone "240 fps" clips are
     reported to be 162–208 fps in practice. Warn, don't correct silently.
   - **Leg identity:** don't trust MoveNet's left/right labels in side view. Re-pair the two hip-knee-ankle chains each
     frame by smallest movement from the previous frame, then name the legs by contact order and position.
   - **Cleaning:** remove outliers (Hampel or median-3) and gate on confidence before event detection. Smooth for angles
     and speeds only within segments (approach, plant, flight), never across takeoff or landing. Start with a zero-phase
     Butterworth around 6–10 Hz (Sports2D's default is 6 Hz, divided by the slow-motion factor).
   - **Landing posture flag:** flag the jump when hip height at landing is more than 3–5 cm below hip height at takeoff,
     since a bent-knee or flexed-ankle landing lengthens flight time and inflates height.
   - **Tests:** synthetic keypoint sequences with injected left/right swaps, dropped frames, ±2 px jitter and a deep
     landing; takeoff and landing within 1 frame, estimated g within 5%.

8. **Phase 1 as built** (2026-12-23). Where it differs from Decision 7 or the brief, and why:
   - **Contacts as footprints.** On a rendered mannequin, MoveNet's ankles flickered between the two overlapping
     feet during the plant, so left/right labels can't be trusted there. A contact is a spot on the ground where
     either ankle point rests: confident points only (score at least 0.4), a ±12 ms rolling median, below 4 cm and
     staying on one spot (within 10 cm) for 20 ms. Touchdown time is where the ankle's descent line meets its rest
     level (heel first). The plant is the last touchdown in the 0.6 s before takeoff; the one before is the
     penultimate step. On the mannequin clip MoveNet still put the plant about 3 frames late, because the two feet
     stand close together; the plant can be corrected by hand, and a plant with almost no hip drop after it is flagged.
   - **Takeoff and landing** are when both ankles are more than 6 cm above their rest level, interpolated between
     frames (toe last, toe first). Risk: on a real jump the ankle may already be higher than 6 cm while the toes are
     still down, which makes takeoff early, landing late and flight long, so the height reads high. On a synthetic
     jump whose ankles rise 10 cm at toe-off, takeoff came 5 frames early, landing 6 frames late and the height
     51 cm for 44 at 240 fps, with no flag: hip rise inflates too, because it is measured from the same takeoff
     time. Tune this line from the user's manual picks on the 5 test clips. *Replaced by Decision 9.*
   - **Hip parabola:** used for the peak, the hip-rise height (arc vertex minus arc at takeoff), the gravity check
     and the landing-posture flag. It does not refine takeoff and landing: near toe-off the hip leaves the arc too
     gradually to time it.
   - **Scale from body segments,** not standing height: an approach clip has no standing frames, and the model has
     no head-top point. pixels per metre = (thigh + shank + trunk in pixels) / (0.779 × body height), using Winter's
     segment fractions, with each length taken as the 80th percentile over the clip. The gravity check doubles as
     a scale check. On the mannequin clip MoveNet's segments read 10% long (ankles on the shoe soles), which made hip
     rise 4.5 cm low and g 9.0; check this on real clips.
   - **Smoothing:** zero-phase Butterworth at 12 Hz, split at takeoff and landing only. It is not split at the plant:
     the hips move smoothly through it, and an edge there leaves the plant-time hip height unfiltered. Contacts are
     found on the unsmoothed tracks. Below 12 Hz the filter shifts the lowest point of the plant early.
   - **Lowest point:** the bottom of the hip curve is flat, so its time is uncertain by about 10 ms, and so is the split
     between eccentric and concentric time. Depth is not affected.
   - **Leg naming:** the near leg is the one the model is more confident about, not by contact order.
   - **Manual correction:** the user can set plant, takeoff and landing on any frame; the picks are saved in the
     keypoint file as `manual`, and the screen shows detected against chosen frames, for the Phase 1 acceptance check.
   - **Confidence flags:** frame rate under 60, heights differing by more than 5 cm, hips more than 4 cm lower at
     landing (3 cm fired on the mannequin's symmetric landing), g outside 0.8–1.25 of 9.81 (with the slow-motion factor that would fit), no plant found or an
     implausible plant, far leg hidden, legs poorly tracked at takeoff or landing, left/right swaps fixed, events set
     by hand.
9. **Takeoff and landing from the kink in the ankle's path** (2026-12-23, after the user asked for the Decision 8
   risk to be fixed). *The method is replaced by Decision 10; the test feet and the reasoning stand.* The 6 cm line is now only a first guess; each moment is then the corner in the lower ankle's
   height where it stops rolling round the ball of the foot and starts moving with the body (takeoff), or the
   reverse (landing). Every point on the foot changes motion at that instant, so the timing does not depend on
   where on the foot the model puts its ankle point; a height line does.
   - **Method:** at each candidate time, a least-squares fit over the nearby frames: a curve on the airborne side
     (the legs tuck and reach in the air), plus a jump in slope at the candidate. Takeoff fits 60 ms either side,
     with a curve on the ground side too (the heel rises smoothly); landing fits only 25 ms after touchdown, because
     the heel can slam down within 40 ms of the toes. The kink is the first candidate, working outward from the
     flight, whose slope jump is at least 0.5 m/s, 3 standard errors, and half the biggest one nearby, refined
     between frames.
   - **Physical limits:** a kink only counts where the fitted ankle is between its standing level and 0.078 × body
     height above it (14 cm for 178 cm: up on the tip of the toes, from Winter's foot proportions). Higher is the
     legs moving in the air; lower is the tracker.
   - **Test feet are now real feet.** The synthetic foot used to keep the ankle below 6 cm, so the tests never
     exercised the risk. It now rolls up onto the ball before takeoff and lands toes first, with the foot size and
     angles varied (ankle 3–14 cm up at toe-off). The mannequin clip is rendered from the same poses.
   - **Results on synthetic keypoints**, on 24 random feet not seen while building it (old line in brackets), at
     120–240 fps: the average height error is 0 to +2 cm (old +1.5 to +5 cm, reading high); the median error is
     1 cm without jitter (old 3.4–3.9 cm) and 2–3.5 cm with 1–2 cm of jitter (old 3–4 cm). The bias is gone, but
     the worst 10% are no better under jitter: 8–10 cm off (old 8–11 cm), from a takeoff or landing 5–10 frames
     out. Without jitter, 90% of takeoffs are within 1 frame; landings on feet whose heel slams down fast can be
     up to 8–11 frames late. At 60 and 30 fps one frame is 17–33 ms, so heights scatter by 2–4 cm, more with jitter.
   - **Results on MoveNet output** (two rendered mannequins): the old line did better. Flat-foot mannequin: height
     +0.7 cm (old −0.3). Rolling-foot mannequin: takeoff right for both, but landing 8 frames early and height
     −4.5 cm (old −1.6): about 50 ms before touchdown MoveNet's ankle point slides 5 cm down the drawn shoe, which
     bends its path like a touchdown. A real ankle may track better than a cartoon one, but this is unproven.
   - **So both timings are kept** (`auto.threshold` in the result), and when they give heights 2 cm or more apart
     the result says so and shows both. The same warning appears when no clear kink is found and the line was used.
     `tools/compare-events.mjs` scores both against the hand picks in saved keypoint files: the user's 5 test clips
     decide which one stays the default.
   - **Known limits:** a heel that slams down within about 40 ms of the toes can merge the two corners and put the
     landing at the heel (up to 7 frames late); a toe-off at the very top of the 14 cm range can be missed. Hip rise
     moves with takeoff timing at the hip's takeoff speed (about 1.2 cm per frame at 240 fps).
   - **Also seen:** on the rolling-foot mannequin MoveNet puts the plant 14 frames late (the plant check flags it).

10. **Takeoff and landing by weighing every candidate time** (2026-12-26, after the user asked for better noise
   handling). Decision 9 picked one corner or fell back to the 6 cm line, so jitter sometimes sent it 5–10 frames off.
   Now every moment around the rough time gets a probability from how well it explains each foot's whole path, and
   the answer is the weighted mean (`js/core/events.js`, formulas there).
   - **What it uses that the corner did not:** both feet separately (not whichever is lower, which jitter biases);
     the body's own speed at takeoff and landing, from the hip's flight arc; the hip being about 3 ± 5 cm lower at
     landing than at takeoff; the clip's own noise level. Ankle points 10 cm or more off their neighbours are dropped.
   - **The height now has a ±** (2 sd, with 8 ms added for what the model leaves out). On synthetic jumps the true
     height was inside it 96–99% of the time. It replaces the "two timings disagree" warning, which fired on
     60–97% of clips: the app now warns when the ± shows as 4 cm or more
     (about 1 clean jump in 40, and about half of the noisy ones).
   - **Harder test jumps:** noise that drifts for a few frames, ankle points thrown 5–20 cm off, a foot that takes up
     to 25 ms to reach the body's speed, feet leaving and landing at different times.
   - **Results on synthetic keypoints**, 30 random feet not used while building it, ten noise and frame-rate
     conditions (60–240 fps): median height error 0.5–1.7 cm (Decision 9: 0.8–3.7; 6 cm line: 2.5–5.2). Worst 10%:
     0.6–3.6 cm (Decision 9: 1.2–12; line: 7–12). Single worst jump: 8.6 cm.
   - **Results on MoveNet output** (two rendered mannequins, true height 44.1 cm; these were looked at while
     building): rolling-foot 42.7 cm (Decision 9: 39.6; line: 42.6). Flat-foot 48.8 cm, worse than before
     (Decision 9: 44.8; line: 43.8): its feet leave the floor without rolling onto the toes, which a person's
     don't, and the model expects them to. It is inside the ± and carries the warning.
   - **Still open:** takeoff reads 5–7 ms late when the foot takes time to speed up; with noise, 1 event in 10 is still
     1.5–4 frames off at 240 fps, so the 1-frame target is not met on noisy synthetic data. The line's times stay in
     `auto.threshold`, and `tools/compare-events.mjs` scores both on the user's 5 clips before Phase 1 is accepted.

## Research notes (2026-12-19)

How others measure jumps from video, gathered to plan the result screen and Phase 1. Many sources could only be read
as search-result summaries (several sites were blocked), so treat details as leads to verify, not facts.

- **Frame rate.** My Jump research: flight-time error 3.4 ms at 120 fps, 1.8 ms at 240 fps (0.7% of jump height),
  1.2 ms at 480 fps; 240 fps is the recommended rate.
  https://www.termedia.pl/doi/10.5114/biolsport.2023.118023
- **Automatic event detection has bias.** My Jump's AI mode agreed with a force plate (R² 0.94) but overestimated
  height by about 2.8 cm, so manual correction of takeoff and landing stays (as in the reliability rules).
  https://www.scienceforsport.com/ai-lower-body-power/
- **Markerless accuracy.** MMPose vs force plate: r 0.992, but centre-of-mass rise overestimated height by about 6.8 cm.
  https://www.mdpi.com/2075-1729/14/12/1641 · Single-phone OpenPose: good for jump height, poor to moderate for flight
  and contact time. https://github.com/mlgig/mvespa · Knee angles from 2D video: roughly 1–10° error, best with the
  camera perpendicular to the movement. https://github.com/davidpagnon/Sports2D
- **Landing posture.** Landing with flexed ankle or knee lengthens flight time and inflates flight-time height.
  https://peerj.com/articles/17704/
- **Gravity-calibrated parabola.** Fitting the free-fall parabola of a tracked point in slow-motion phone video to
  calibrate scale. https://d-nb.info/1284020185/34
- **Open-source references.** `sideout`, a side-view volleyball approach analyzer on MediaPipe (ankle departure from a
  baseline plus hip velocity for takeoff). https://github.com/ohmppatel920/sideout · `kinemotion`, MediaPipe jump
  analysis with velocity-threshold contacts and sub-frame interpolation (not validated against force plates).
  https://github.com/feniix/kinemotion · Sports2D, skeleton and angle overlays with Butterworth filtering.
  https://github.com/davidpagnon/Sports2D
- **Left/right swaps.** Pose models swap legs in about 3.5–5% of side-view frames.
  https://journals.plos.org/ploscompbiol/article?id=10.1371%2Fjournal.pcbi.1009989
- **Products.** My Jump (height, manual or AI frame picks), Kinovea (free; angles, trails, synced comparison, angle
  graphs), Dartfish (blend overlay, SimulCam, StroMotion), OnForm and CoachNow (skeleton, tap a joint for its angle,
  side-by-side), VueMotion (sprint contact and flight time from phone video), Uplift (jump height, two iPhones), Vert
  (hip wearable, about 5.5 cm off in volleyball). No product found combines 240 fps approach-jump analysis with
  approach, plant and arm-swing metrics for volleyball.
- **Phone layout patterns.** Kinovea colour-coded timeline markers and key images; Hudl Technique ½ / ¼ / ⅛ playback;
  jog-wheel fine scrubbing (Final Cut Pro for iPad); outdoor contrast at least 4.5:1 for text, solid label backgrounds.
  https://kinovea.readthedocs.io/en/latest/comparison/synchronization.html ·
  https://support.google.com/accessibility/android/answer/7158390

---

## Goal and context

Build a personal web app that takes a phone video of a volleyball approach jump and reports every measurable factor
behind the jump: height, approach, plant, arm swing and takeoff. It is for one user (Soon Keat, 178 cm) to track
progress over time. It is not a commercial product.

- **Who films:** the athlete himself, phone on a tripod, at a track and field stadium (no sand, hard surface).
- **What he wants out of it:** one number for the result (jump height), plus the technique numbers that explain it,
  so he can see which part to fix.
- **Known weakness to watch:** he already suspects he does not use enough arm swing. The arm-swing metrics should
  make this visible.
- **Reuse:** he already has a tennis stroke analyzer in another GitHub repo with pose detection, keypoint extraction
  and video handling. Copy that code into this repo as the starting point rather than rewriting it. Do not create a
  shared library yet.

Open question: name of the stroke analyzer repo (ask the user before copying). *Answered: see Decisions 1.*

## Metrics to measure

The app measures five phases of the jump. Jump height is the result; the other four explain it. Every metric is
computed per jump and stored with the date so trends can be charted.

### Jump height (the result)

Primary method: flight time, from the takeoff frame (last frame either foot touches the ground) to the landing frame
(first frame a foot touches again).

```
h = g · t_flight² / 8,   g = 9.81 m/s²
```

Cross-check method: peak rise of the mid-hip point above its height at takeoff, converted to cm using the body-height
scale (see Filming protocol). Report both. Flag the jump if they differ by more than 5 cm, since landing with bent
knees inflates flight time.

Optional: if the user enters standing reach, also report spike reach = standing reach + jump height.

### Full metric list

| Metric | Phase | How to compute | Unit | Better is |
|---|---|---|---|---|
| Jump height (flight time) | Result | Formula above | cm | Higher |
| Jump height (hip rise) | Result | Peak mid-hip height minus takeoff mid-hip height | cm | Higher |
| Flight time | Result | Landing time minus takeoff time | ms | Higher |
| Approach speed, last 2 steps | Approach | Mean horizontal mid-hip velocity over the last two steps before plant | m/s | Higher, if still controlled |
| Penultimate step length | Approach | Distance between foot contacts of the second-last and last step | m | Longer |
| Final step length | Approach | Distance from penultimate contact to plant contact | m | Shorter than penultimate |
| Penultimate hip drop | Approach | Drop in mid-hip height during the penultimate step | cm | Lower (more drop) |
| Step rhythm | Approach | Time between the last three foot contacts | ms | Accelerating (last interval shortest) |
| Plant depth | Plant | Mid-hip drop from plant contact to lowest point | cm | Moderate; track trend vs height |
| Min knee angle | Plant | Smallest hip-knee-ankle angle during plant, each leg | deg | Track vs jump height |
| Min hip angle | Plant | Smallest shoulder-hip-knee angle during plant | deg | Track vs jump height |
| Trunk lean at lowest point | Plant | Shoulder-to-hip line angle from vertical | deg | Track vs jump height |
| Ground contact time | Plant | Plant contact to takeoff | ms | Shorter |
| Eccentric time | Plant | Plant contact to lowest mid-hip point | ms | Shorter |
| Concentric time | Plant | Lowest point to takeoff | ms | Shorter |
| Arm backswing range | Arm swing | Max shoulder extension behind the trunk (hip-shoulder-wrist angle) | deg | Larger |
| Arm swing timing | Arm swing | Time from arms' furthest-back point to takeoff, and whether wrists pass the hip during the eccentric phase | ms | Arms driving up as legs extend |
| Peak wrist speed | Arm swing | Max wrist speed during the forward swing | m/s | Higher |
| Arm height at takeoff | Arm swing | Wrist height relative to shoulder at takeoff frame | cm | Arms high at takeoff |
| Takeoff angle | Takeoff | atan(vertical / horizontal mid-hip velocity) over the 2 frames after takeoff | deg | Steeper (more vertical) |
| Horizontal drift | Takeoff | Horizontal distance between takeoff and landing points | m | Smaller |
| Speed retained | Takeoff | Horizontal velocity at takeoff divided by approach speed | % | Low (speed converted to height) |

For knee and hip angles, use the leg nearer the camera as the main value and flag when the far leg is hidden.

## Filming protocol

Accuracy depends more on how the clip is filmed than on the code. Show this protocol in the app's upload screen.

1. **Side view.** Camera at right angles to the approach path, so the last three steps, plant, flight and landing all
   stay in frame.
2. **Distance and height.** About 5 to 8 m from the jump line, lens at hip height, phone on a tripod. The camera must
   not move or zoom.
3. **Frame rate.** 120 or 240 fps slow motion. At 30 fps one frame of error is about 33 ms of flight time, which is
   several cm of height. At 240 fps it is under 1 cm.
4. **Clothing and light.** Fitted clothing, daylight or stadium lights, plain background if possible.
5. **Landing.** Land on both feet with legs nearly straight, so flight time is not inflated.
6. **Optional front view.** A second clip from in front shows sideways drift and knee collapse. Support it later, not
   in the first version.

### Calibration

- **Body height:** the user enters height once (default 178 cm). Convert pixels to cm from his standing height in the
  first frames (heel to top of head, adjusted for the nose-to-crown gap since pose models have no head-top point).
- **Ground marker (optional, more accurate):** a 1 m tape or known line on the track in the plane of the jump. If
  marked in the UI, use it instead of body height.
- **Frame rate:** read the true frame rate and timestamps from the video file. Phone slow-motion files often report
  30 fps in some players; never assume.

## Technical approach

Use the same stack and pose model as the stroke analyzer, so the copied code works unchanged. Check that repo first.
If there is no strong reason otherwise, the default is: Python analysis core with MediaPipe Pose Landmarker (full or
heavy model) and OpenCV, a simple web UI usable from a phone (Streamlit is fine for v1), and SQLite for jump history.
*The stroke analyzer turned out to be a browser app on MoveNet: see Decisions 2 and 3.*

### Pipeline

1. **Ingest:** load video, read true fps and per-frame timestamps, optional trim to the jump.
2. **Pose:** run pose estimation on every frame (no frame skipping). Save raw keypoints with visibility scores to JSON
   so analysis can be rerun without re-processing video.
3. **Clean:** drop low-visibility points, fill short gaps by interpolation, smooth with a Savitzky-Golay or One Euro
   filter. Do not smooth across takeoff and landing, or contact timing gets blurred.
4. **Scale:** compute pixels-per-cm from calibration.
5. **Phase detection:** find foot contacts from heel and toe points (near the ground line and near-zero vertical
   speed). From those, label the last three steps, plant contact, lowest point, takeoff, peak and landing.
   *Ankle points with MoveNet: see Decisions 3.*
6. **Metrics:** compute every metric in the table above from the labelled frames.
7. **Output:** annotated video, key-frame snapshots, metrics card, saved record.

### What the user sees

- **Annotated replay:** skeleton overlay, phase label in the corner, live knee and hip angles, slowed playback.
- **Key frames:** five stills side by side: penultimate step, plant contact, lowest point, takeoff, peak.
- **Metrics card:** jump height large at the top, then each phase's numbers, each with its trend vs the user's last
  5 jumps.
- **Compare:** pick any two jumps and play them side by side, synced at takeoff (same idea as the stroke analyzer's
  pro comparison).
- **History:** jump height over time, plus any chosen metric, to see what moved when height improved.

### Reliability rules

- Every metric carries a confidence flag (low visibility, hidden far leg, camera moved, frame rate under 60).
- If phase detection fails, show the frames it found and let the user correct takeoff and landing by hand, then
  recompute.
- Keep all physics in SI units internally; convert only for display.

## Build phases and acceptance criteria

Build in five phases. Finish and verify each before starting the next, and stop after each phase for the user to test
on real clips.

### Phase 0: foundation

- [x] New repo with the pose and video code copied from the stroke analyzer
- [x] Upload a clip, read true fps, extract keypoints to JSON, render a skeleton overlay video

Done when: a 240 fps phone clip processes end to end and the overlay tracks the body through the whole jump.
*Checked on a synthetic 240 fps clip; waiting for the user's real phone clip.*

### Phase 1: jump height and plant

- [x] Foot-contact and phase detection (plant contact, lowest point, takeoff, landing)
- [x] Jump height by flight time and by hip rise, with the 5 cm disagreement flag
- [x] All plant metrics: depth, knee and hip angles, trunk lean, contact, eccentric and concentric times
- [x] Metrics card and annotated replay

Done when: on 5 test clips, takeoff and landing frames are within 1 frame of the user's manual pick, and flight-time
height is within 2 cm of a hand-counted frame calculation.
*Also: the Phase 1 result-screen additions in Decisions 6 and the techniques in Decisions 7; as built: Decisions 8.*
*Checked on synthetic keypoints with feet that roll onto the toes (Decision 10: median height error under 2 cm in all
ten conditions; 1 noisy event in 10 is still 1.5–4 frames off, so not yet the 1-frame target) and on MoveNet output
from two rendered mannequins (heights 1.4 cm low and 4.7 cm high, both warned; plant 14 and 3 frames late).
Waiting for the user's 5 real clips with manual picks; `tools/compare-events.mjs` scores them.*

### Phase 2: approach

- [ ] Detect the last three foot contacts
- [ ] Approach speed, step lengths, penultimate hip drop, step rhythm

Done when: step lengths are within 10 cm of a tape-measured check on at least 3 clips.
*Also: the penultimate-step tick on the event timeline (Decisions 6).*

### Phase 3: arm swing and takeoff

- [ ] Backswing range, swing timing, peak wrist speed, arm height at takeoff
- [ ] Takeoff angle, horizontal drift, speed retained

Done when: a deliberate no-arm jump and a full-arm jump show clearly different arm metrics and timing.
*Also: the synced graph with a playhead (Decisions 6).*

### Phase 4: history and comparison

- [ ] Save every jump with date and notes
- [ ] History charts and side-by-side compare synced at takeoff
- [ ] Plain-language notes on the weakest phase (for example: arms reached their furthest-back point 180 ms before
  takeoff, which is late)

Done when: the user can open the app on his phone at the track, film, upload, and see results for a jump in under
2 minutes.
*Also: reel export, trend vs the last 5 jumps, stacked compare with ghost overlay (Decisions 6).*

## Repo setup and working rules

Create a new GitHub repo (suggested name `jump-analyzer`) and save this brief in its root as `SPEC.md`, with a short
`CLAUDE.md` pointing to it. *The repo is `vertical-tracker`: see Decisions 5 for the layout actually used.*

### Rules for Claude Code

- Start each session by reading `SPEC.md` and saying which phase is in progress.
- Work one phase at a time; ask before starting the next.
- Write each metric's formula as a comment above the code that computes it.
- Test metrics with synthetic keypoint sequences where the right answer is known (for example, a fake 0.6 s flight
  should give 44.1 cm).
- Ask before adding a large dependency or changing the pose model.
- Never assume fps; never smooth across takeoff or landing.
- Keep video and personal data out of git.
