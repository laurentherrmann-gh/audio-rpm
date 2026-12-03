# Recording every car without a person

Goal: a recording with the game's telemetry for every car (and camera), made by the Mac on its own,
to learn each car's sound → game rpm curve (the first recording showed the sound is not at the game's
rpm: 1.046× at idle, about 0.89× from 6,500 rpm to the limiter on the BMW E30, chase camera).

## The plan

1. **Probes** (now): can the Mac drive the game? `npm run probe -- keys | text | revs`.
2. **Tier A, standing**: in Free Roam at DirtFish (Freeplay → Free Roam, "Explore DirtFish"; no timer, no leaderboard), in neutral, no steering:
   idle, holds at every thousand rpm with a pulsed throttle key, slow sweeps, blips, the limiter.
   This alone gives the curve, the idle and the limiter for every car and camera.
3. **Tier B, moving**: following a route driven once by the user (positions from the telemetry),
   for gears and load. Later, if Tier A is not enough.
4. **The loop**: pick the car in the menus (screen text read by macOS Vision), check it from the
   telemetry (idle, max rpm, gears must match `samples/dr2-cars.json`), run Tier A per camera while
   `npm run record` records, next car. `caffeinate` keeps the Mac awake.

## How the Mac drives the game

- `tools/mac/keys.swift`: posts key presses (CGEvent). Reads `d <code>`, `u <code>`, `t <code> [ms]`,
  `q` on stdin. Needs **Accessibility** for the Terminal app.
  Keys are sent by position, named after QWERTY (`KEYCODES`); on AZERTY the probe prints what they
  type (QWERTY W is Z). Each event carries only the modifiers set by the helper: left to macOS, arrow
  keys carry Fn, which can open the emoji picker (Globe key), and the picker then takes every key.
  `f` prints the app in front: the probes stop as soon as it is no longer the game.
- `tools/mac/ocr.swift`: reads the text on a screenshot (Vision), JSON lines with positions (0..1).
  The screenshot needs **Screen & System Audio Recording** for the Terminal app.
- Both are compiled on first use into `tools/mac/bin/` (`xcrun swiftc`; `xcode-select --install` if
  missing). `tools/lib/mac.js` wraps them.
- `tools/lib/drive.js`: telemetry listener, finding which key does what by pressing candidates and
  watching throttle / brake / steer / gear in the telemetry, shifting to neutral, holding revs.
  Tested against a simulated game (`test/drive.test.js`).

## Running the probes

Game running, a car standing in Free Roam (DirtFish) (BMW E30), telemetry on (udp line in the game's
`hardware_settings_config.xml`, port 20777). In Terminal (not over SSH: the permissions are the
Terminal app's):

```
npm run probe -- keys
npm run probe -- text
npm run probe -- revs
```

Each gives 5 s to bring the game to the front (`--wait S`). The game pauses when it is not in front,
and keys go to whatever is in front, so leave it alone while a probe runs.

- `keys` saves the bindings it found to `recordings/keys.json` (revs needs them). The camera key is
  not in the telemetry, so the probe cannot find it: add it by hand (`"camera": { "key": "C" }`).
- `text`: show the main menu or the car list first; it prints what it read and keeps the screenshot
  (`recordings/probe-screen.png`).
- `revs` shifts to neutral and holds every thousand from 2,000 to 80% of max, 4 s each, and prints how
  steady each hold was. To record the curve at the same time:

```
npm run record -- --car "BMW E30" --camera chase --forward 127.0.0.1:20778
npm run probe -- revs --port 20778
```

## What to look at

- keys: a NONE means none of the candidate keys did it: read the game's keyboard bindings and add the
  key to `CANDIDATES` in `tools/lib/drive.js`.
- text: are the car names and menu items read correctly (CrossOver renders the game; Vision may misread
  its font)? If not, menus are driven blind by key sequences instead.
- revs: if holds are within ±3% at least 80% of the time, Tier A works as planned. If the revs swing,
  tune `holdRevs` (`band`, `lead`) on the real game, not the simulated one.

## Next

Tier A script (`tools/drive-car.js`), then the menu loop, then learning the curve per car from
recordings and using it in the page.
