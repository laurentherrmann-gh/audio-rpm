# audio-rpm: instructions for Claude

## Git workflow

- Commit and push every change **directly to `main`**. No feature branches, no pull requests.
- Run `npm test` before pushing; push only when it passes. After a change to the page (`public/`) or
  `server.js`, also run `npm run test:ui` (Playwright at deviceScaleFactor 2); GitHub Actions runs both.

## Project notes

- `README.md` is the short guide (start, use, results in one table, commands). Detail goes in `docs/`:
  setup.md, simhub.md, car-sounds.md, measurements.md (how it works, every measured table),
  development.md. Keep the README short; when a headline number changes, update its "How good is it"
  table too.
- `npm run init` (`tools/init.js`) gets a clone ready and must stay safe to re-run; it imports nothing
  from node_modules.
- Engine RPM is estimated from game audio in the browser (`public/`), and `server.js` serves the page
  and forwards RPM to SimHub over UDP (paused by default).
- Detection lives in `public/pipeline.js`, shared by the browser worker (`detect-worker.js`),
  `tools/bench.js` and the tests. Change detection logic there, not in the UI.
- `npm run bench` measures lag and error per optimization step; `npm run bench -- --auto` measures
  cylinder auto-detection. Re-run it after touching the
  pipeline, tracker or detectors, and update the tables in `docs/measurements.md` if the numbers change.
- Car recognition is `public/detectors/car-id.js` (thresholds in `CAR_ID`), learned and measured by
  `tools/cars.js` (`npm run learn-cars`, `npm run eval-cars`). Its thresholds were set on simulated
  cars and hold on the real clips (72 of 82 named, 1 wrong, cylinder count 80 of 80): the cars it
  cannot tell apart share one sound in the game, so there is nothing left to tune there. The open
  question is recordings of the user's own driving, which the clips (learned and tested on two parts
  of the same recording) do not answer.
- A car's tone map (`public/detectors/tones.js`, learned by `npm run learn-cars` into
  `car-profiles.json`, one map per recording so that each camera has its own) picks the firing tone
  when the car is picked or recognised. `npm run eval-rpm` uses the learned maps, which is flattering
  (same clips); `-- --tones split` is the fair test and `-- --tones off` the detectors alone. Judge a
  change to the tone rule by the split test.
- The reference (`tools/lib/reference.js`) has been wrong before (a tone read as two different orders
  in neighbouring stretches). When a car reads "half" or "double" for a whole stretch, check the
  reference's stretches for that car before blaming the detectors.
  It takes the car's redline (no stretch above 1.25 × it; without a redline it is as before). Judge a
  change to it with the detectors without tone maps against both versions (`eval-rpm -- --tones off`
  and `-- --tones off --ref no-redline`, or moment by moment where they disagree), then relearn the
  tone maps (`npm run learn-cars`), which are learned from it.
- `npm run eval-recordings` is the benchmark against the true rpm: the 104 drive-all recordings, each
  scored with the other camera's maps and curve (72%; `-- --pulls`: the pulls, under load, 69%). `npm run tune` runs grids of settings on them in
  parallel (relearning the maps per setting). Tools that score or learn recordings must read the car the
  page's way: the car list's `cylinders` (the sound's count) and `scale` (the Stratos and Metro 6R4s: ×2).
  Never add lag for accuracy (a later look-back reads better and is not wanted).
- `npm run eval-rpm` scores each rpm on the real clips (`samples/dr2/`, not in the repo) against an
  offline reference (`tools/lib/reference.js`). Re-run it after touching `firingTone`, the detectors
  or the fusion, and update the table in `docs/measurements.md` ("Is the rpm right?"). A change that helps one car
  can cost another: compare the per-car table in `samples/dr2/results-rpm.md` before and after.
- `public/path.js` makes the combined rpm (tach, SimHub and shift detection use it): the cheapest
  path through both detectors' raw readings, each filed under the moment it describes, read
  `look` (30 ms) back; shifts read it `shiftLook` (50 ms) back. `public/fusion.js` is the first way
  (rules), kept as `combine: 'rules'` for comparison. The path's costs (`PATH`) were set on all 80 cars
  (`npm run eval-rpm`, also `-- --cfg '{"look":0}'`) and on the hand-traced DS 21 clip, where the
  rules were written: most settings read the same on the 80 cars and differ on that clip (rev limiter),
  so check both. Re-measure on real clips before changing them, not on the simulator. The simulator's default engine is too clean to show what real
  cars do: `synthesize(..., { cycleLevel: 0.3 })` gives cylinders that don't sound alike.
- Shift and gear detection is `public/detectors/shifts.js` (thresholds in `SHIFT`), fed by
  the combined rpm in the pipeline. `npm run bench -- --shifts` measures it on the simulator,
  `npm run eval-shifts` on the real clips (shifts read from the reference rpm). Tune it on the real
  clips: the simulator's rpm is too smooth to show false shifts; but keep its tests, they caught a
  longer gap taking a lift for a shift. Anything that changes the combined rpm changes the shifts:
  re-run eval-shifts after touching the path, its look-backs or the detectors.
  The gear is counted from 1st from the start (the lowest gear it can be), and is `sure` once the car
  was seen standing; it must never go back to showing no gear at all.
  eval-shifts does not test the gear becoming known: the car stands for a second in only 3 of the 80
  clips (12 Sierra RS500, 55 Camaro, 56 Mustang GT4). That is tested in `test/shifts.test.js` (a real
  idle: stray readings, holes, readings 65 ms old); it broke once without any measured number moving.
- The clips are the engine alone. `--mix speech:-6,road:-10` (eval-rpm, eval-shifts; `tools/lib/mix.js`) adds
  a made-up co-driver's voice and road noise to what the detectors hear, the reference staying the
  clean clip's: use it to check that a change does not only work on clean sound (table in
  `docs/measurements.md`, "What a stage adds"). The real test is a recording with the game's
  telemetry: `npm run record` (PC version), scored by `npm run eval-recording`.
- Making recordings automatically (the Mac drives the game) is in `docs/automation.md`: probes
  (`npm run probe -- keys|text|revs`, `tools/lib/drive.js`, `tools/lib/mac.js`, Swift helpers in
  `tools/mac/`), then standing runs per car and camera. The probes run only on the Mac, in Terminal
  with Accessibility and Screen Recording allowed; `test/drive.test.js` tests them on a simulated game.
- A car's sound → rpm curve (`public/detectors/curve.js`): the game's sound is not at its rpm (BMW E30:
  ×1.05 at idle, ×0.89 near the limiter, the same on every camera). Learned by `npm run learn-cars`
  from recordings with telemetry (each part's `curve`, merged into one per car by `loadProfiles`), and
  applied by the pipeline to the combined rpm last (`fused.sound` keeps the heard value; shifts,
  cylinders and tone maps stay on the sound). A recording's tone map is learned at the sound's rpm (the game's
  through the curve measured with a first map, each moment fitted to its firing tones), as the
  pipeline looks maps up: learned at the game's rpm they missed the tones on cars whose sound is not
  at their rpm (67% → 70%). Only through `setCars`: `eval-rpm` and `eval-shifts`,
  whose reference is read from the sound, must not apply it. `eval-recording` scores a recording with
  the curve from the car's other recordings (`--no-curve` without).
- `samples/dr2-cars.json` has each car's `idle`, `redline` and `gears`: the game's own values (telemetry,
  from dr2_logger's table). The game's rpm fields are radians per second (`GAME_RPM_DIVISOR` = 30/π in
  `src/dr2-packet.js`), not rpm/10. The page sets them when a car is picked; they are display settings:
  the detectors' search range never gets narrower than `search` (560–10,350 rpm, `public/pipeline.js`),
  because narrowing it to them costs cars that rev past their redline or idle high. `--revs game`
  (eval-rpm, eval-shifts) runs each car with them, as the page does.
- The user runs this on a Retina Mac (devicePixelRatio 2). Test UI changes at deviceScaleFactor 2.
  Canvas CSS height comes from `data-h`; never read it back from the canvas element.
- The HUD reader (`public/detectors/hud.js`, the page's `public/hud-worker.js`) reads the game's
  instrument cluster from a picture: the arc's rpm (unsmoothed: the game smooths it ~100 ms), the gear
  and speed digits (templates and each car's dial scale in `samples/dr2-hud.json`). `npm run hud`
  learns and measures it on the pulls with HUD frames (`drive-all -- --pull --frames`), each car with
  the other cars' templates; `-- --sound` compares it with the sound at each moment. Keep one dial
  for all cars (the median): a fit on one car or one frame lands a few pixels off and the digits
  fail. The HUD's speed is the driven wheels' (`samples/dr2-gearing.json` says which), smoothed like
  the arc. While the page reads the HUD, the server sends its rpm, gear and speed (`hud` messages).
- At idle the pipeline reports the car's idle (`atIdle`, `cfg.idleHold`: a car known, 80% of the last
  0.6 s within 0.6–1.25 × its idle; the first reading above ends it). It comes after the curve and
  after shifts are fed: shifts and standing still read the sound.

