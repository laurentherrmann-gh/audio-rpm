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
  `f` prints the app in front (after running the run loop: without it, macOS's answer never changed
  after the first), `a <pid>` brings an app to the front: the probes stop as soon as the game is no
  longer in front.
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
- revs: holds within ±150 rpm at least 70% of the time are enough: the recording pairs the sound with
  the game's rpm at each moment, not with the target. If the revs swing, tune `holdRevs` (`band`,
  `lead`) on the real game, not the simulated one.

What the probes found on the real game (BMW E30, French AZERTY keyboard, 3 December 2026):

- The keyboard throttle is on or off, and the revs rise fast and fall slowly: every hold settled
  400-470 rpm above its target, ±120-160. `holdRevs` now learns that offset (`trim`) and aims below
  by it, passing it from hold to hold: the holds then sat within 10 rpm of the target, ±115-160.
- With an automatic gearbox the brake key reverses at a standstill and the telemetry reports it as
  throttle; there is no neutral either. Tier A needs the **manual** gearbox.
- The game stalls for a moment now and then (clock stopped): the probes wait up to 3 s for it.
- ffmpeg's avfoundation input lost about a tenth of the sound (0.90 s per second, in holes of 0.1 s,
  the built-in microphone too), which the recorder filled with silence: the first recordings (00:21
  and 10:40 on 3 December) have it. `npm run record` now reads the device with
  `tools/mac/capture.swift` (Core Audio), which gets all of it (1.00×); `--ffmpeg` goes back.
- The first Tier A recording with all its sound (BMW E30, chase, `…--20261203-105353`, 121.5 s, none
  lost) confirms the curve was not the lost sound: sound ÷ game rpm 1.047 at idle, 0.92 around
  3,000-5,000, 0.89 from 6,000 to the limiter (`npm run eval-recording`).

## Tier A: one car, one camera

Car standing in Free Roam (DirtFish), manual gearbox, the camera chosen; nothing else holding port
20777. In Terminal:

```
npm run drive-car -- --car "BMW E30" --camera chase
```

It starts `npm run record` (which takes the game's port and forwards to 20778, where the script
listens), brings the game to the front itself (Accessibility: the key helper's `a <pid>`; macOS
refuses AppKit's activate and Launch Services to a background program, and System Events' `set
frontmost` did nothing for CrossOver's window) and puts the terminal back when done. The game comes back paused:
while its clock is stopped the script presses Enter (Resume), twice at most. (Without the game
found, `--wait` s to bring it by hand.) It checks that the game's idle and max rpm
are the car's (`samples/dr2-cars.json`, within 3%: else another car is in the game), and then, in
neutral (`tierA` in `tools/lib/drive.js`, about 45 s; durations from the first run, where a new
hold settled within 0.3-1 s and the revs were back at idle 1 s after a blip, 1.6 s after the
limiter): idle 3 s, a warm-up hold at 3,000 (learns the offset), a hold every thousand from 2,000 to
90% of the redline one straight after the other (2 s each), a sweep down and up over 6 s each, blips of
100, 200, 400 ms, the limiter for 2 s, idle, and 5 brake presses to show in the game that it is over
(brake lights; the revs do not move in neutral). It stops at once if the
game leaves the front. Besides the recording it writes `<recording>.drive.json`: each step with the
game's clock at its start and end (`game_time_s` in the telemetry CSV) and what it reached.
`--no-record` drives without recording.

## Cameras

The game's camera key (C) goes through 7 cameras, always in this order: chase-far, bumper, bonnet,
dash, cockpit, helmet, chase-near (`npm run probe -- cameras`: a screenshot per press until the
picture is the first again; names checked by eye). The telemetry does not say which is on: drive-car
tells it from a screenshot against `recordings/cameras/refs.json` (small grey pictures of each, made
with the BMW E30 at DirtFish: the same camera a moment apart differs by 0.0004-0.0015, two cameras by
0.017 or more), presses C to the one wanted and checks. Another car's chase views may not match those
pictures: the script then stops rather than guess (make refs for it with the cameras probe).
`npm run drive-car -- --car "BMW E30" --camera all` records the 7 in about 6 minutes.

Do the cameras need a curve each? On the BMW E30 (all 7, 3 December 2026), no:

| game rpm | chase-far | chase-near | bumper | bonnet | dash | cockpit | helmet |
|---|---|---|---|---|---|---|---|
| idle | 1.046 | 1.047 | 1.048 | 1.048 | – | 1.043 | 1.048 |
| 5,500-6,000 | 0.904 | 0.901 | 0.904 | 0.896 | 0.907 | 0.901 | – |
| 7,000-7,500 | 0.887 | 0.886 | 0.884 | 0.885 | 0.902 | 0.899 | 0.896 |
| 8,500-9,000 | 0.886 | 0.887 | 0.887 | – | 0.884 | 0.883 | 0.884 |

(sound ÷ game rpm, median where the revs hold steady; the middle half of each spans about ±0.01.)
The curve is the car's, not the camera's: within 0.02 everywhere, the inside cameras at most 0.015
higher around 6,500-7,500. What differs is which tone the detectors follow: with the revs steady they
read double 1-4% of the time on chase-far, chase-near and bumper, 14% on bonnet, 21-24% on dash,
cockpit and helmet. So two groups for the tone map: **outside** (chase-far, chase-near, bumper) and
**inside** (bonnet, dash, cockpit, helmet), and one curve per car. Per car, one camera of each group
(chase-far and cockpit) should be enough: about 1.5 minutes instead of 6. One car so far: check on
another before relying on it.

The holds are looser on the inside cameras (±160-260 rpm against ±115-140): the game sends fewer
packets there (about 59 a second against 76: it draws more), so the throttle is corrected less often.

## Menus: from the main menu to a car in Free Roam

Watched once (`npm run watch-menus`: every key, listen only, and a screenshot 0.6 s after each and every
3 s; `recordings/menus/<time>/`, read with the OCR helper), the user taking the Peugeot 205 GTI into
Free Roam and back, 3 December 2026:

1. **Main menu**, Freeplay tab: 6 tiles, 3 × 2 (HISTORIC, CUSTOM, TIME TRIAL / FIA WORLD RALLYCROSS,
   FREE ROAM, RACENET CLUBS). The highlighted tile has a white frame and a red subtitle: FREE ROAM's,
   "EXPLORE DIRTFISH", is what OCR reads to know it is there. Escape here asks to exit the game
   (answer NO).
2. **Conditions select**: Free Roam, Washington, Mixed Dry (DirtFish). Down to CONFIRM (a white
   button), Return.
3. **Vehicle select**: the maker large (PEUGEOT), the model under it in red (205 GTI), "05 / 52": Right
   and Left go through all 52 cars of this game, across the class tabs (H1, H2, H3 … at the top
   follow the car). Return takes it.
4. Loading (DirtFish, start time, weather), then the **service area**: Start is highlighted, Return.
5. Driving. Back: Escape (pause menu), Up (wraps to Quit to Main Menu), Return, Up (YES), Return.

The car is told from the screen by matching OCR's maker and model to `samples/dr2-cars.json`
(bigrams): the 5 cars passed were all right despite OCR's slips ("0S 21", "EULVIA HF", "205 GT/");
Mini Cooper S against Cooper SX1 is the closest call (0.61 against 0.57), which the telemetry
(idle, max rpm, gears) settles once the car is out.

**The catalogue** (`npm run probe -- catalogue`, `tools/lib/menus.js`): from the main menu into Free
Roam's vehicle select and through all its cars, reading each, then back; nothing driven, about 1.5
minutes. Where it is comes from the screen only: the screen by its title (MAIN MENU, CONDITIONS
SELECT, VEHICLE SELECT, …; the pause menu before the service area, which it names), the lit tile by
its subtitle, then one key at a time to FREE ROAM, checked after each. Loading screens take more than
10 s (30 allowed). It only brings the game to the front: the drive's "Enter to resume" would pick a
tile here. On "Exit game?" it presses Escape, never Return. First run (3 December 2026): 52 cars
(`recordings/cars-in-game.json`, in their order), all matched to `samples/dr2-cars.json`, 44 by their
exact letters (accents folded) and 8 by a clear margin. The 30 others of the list are not offered in
this game's Free Roam (DLC: the 2019 rallycross cars, Imprezas and Focuses of the 2000s, …). Renault
Megane RS RX against its 2019 version is the one to check from the telemetry.

## The loop: every car on its own (`npm run drive-all`)

`npm run drive-all -- --cars "Peugeot 205 GTI,Lancia Stratos"` or `-- --all [--from N]`, the game on
its main menu (Freeplay tab), every car with the manual gearbox. Per car, about 2 minutes:

1. Main menu → FREE ROAM → conditions (CONFIRM) → vehicle select. Key sequences are sent without
   looking, 130 ms apart, the screen read only where it decides something: Up, Left, Left, Down,
   Right reaches FREE ROAM from any tile (then checked); Return again every 2.5 s while the menu
   stays ("Communicating with server…" just after a quit: it takes no keys then).
2. The car at its place in the list (`cars-in-game.json`): all the presses at once, then one look.
   Right goes round from 52 to 1, Left stops at 1. The name comes in letter by letter: read until two
   readings agree, and matched to the car asked for.
3. Through loading (Return every 2.5 s skips a video), Start in the service area; out when the
   telemetry runs. Its idle, max rpm and gears must be the car's (`samples/dr2-cars.json`, ±3%).
4. The camera: the game keeps it from one car to the next, but one picture cannot tell it for another
   car (cockpit against the E30's reads dash or helmet). One turn of the 7 cameras (4 s), two ways
   that must agree: the order nearest the E30's pictures (by shape, light aside: `shapeDistance`),
   and the cameras that look most alike, chase-near → chase-far, among the turn's two most alike
   neighbours (the Mini's bumper and bonnet look as alike). The turn is kept
   (`recordings/cameras/<car>.json`, and `.cycle.json` in the order taken).
5. Tier A (35 s) on chase-far, then on cockpit, each recorded. Then quit (Escape, Up, Return, Up,
   Return, without looking; finished by looking if a key was lost).

`--long` records Tier B instead (program `tier-b`, beside the car's Tier A, which check-recordings,
`--all` and eval-recordings use): a hold every 250 rpm from just above idle, 3 s each, and sweeps of
20 s, about 2 minutes a camera; done for the Impreza 1995, Camaro GT4.R and Stratos (it did not help
them: docs/measurements.md). `--pull` drives instead (program `pull`, one camera, chase-far): from standing, full throttle straight
ahead across DirtFish's open ground, a shift up at 60% of the redline or after 1.2 s, through every
gear, then a coast, the brake to a stop and neutral; it stops at once if the speed falls suddenly
(something in the way). About a minute a car. `npm run gear-ratios` reads each pull's raw packets into
`samples/dr2-gearing.json`: per gear, the rpm per km/h of the driven wheels (the packet's wheel
speeds, fields 25-28: rear left, rear right, front left, front right), the driven wheels being those
that turn faster on the throttle. BMW E30 (rear): 153, 111, 84, 65.5, 53, 44.7 rpm per km/h (6th: 199
km/h at the limiter); its rear wheels turned 19% faster than the car at full throttle on the gravel,
so rpm ÷ ratio, the wheels' speed, reads above the car's while it pulls. On that pull the rpm was
right 79% of the steady moments, but shift detection found 4 of its 10 gear changes and the gear was
right 3% of the time (a shift every second is not how anyone drives; speed from the sound needs the
gear, so it must be measured on real driving).

All 52 cars pulled (3 December 2026, 43 minutes; none hit anything). The game's automatic clutch slips
while the car is slow for the gear (the DS 21 went through every gear with the clutch never in): the
pull shifts once the clutch has been fully in for 0.3 s. With the clutch in, rpm ÷ the driven wheels'
speed is constant to the third decimal (the M2: 38.9 in 5th, 32.2 in 6th, on and off the throttle);
four cars share the same 6th (32.219: Aston Martin GT4, M2, Evo VI, Escort RS Cosworth's 7th). On full
throttle on the gravel the driven wheels turn 7-28% faster than the car (median 16%), the M2 105%,
the Camaro 43%, the Mustang 34%: speed from the sound is the car's when it cruises or coasts, and reads
high while a powerful car pulls.

`--frames` (with any program; `npm run record -- --frames` alone) also records the game window's lower
right corner, where the HUD's instrument cluster is (the game's OSD Settings: Instrument Cluster
On (All Cameras), so that every camera shows it): `tools/mac/frames.swift` (ScreenCaptureKit, the
window only, 30 frames a second, at half the Retina scale, JPEG), each frame stamped with its capture
time on the recording's clock, as the packets are: `.frames.bin`, [time in the sound, float64][length,
uint32][JPEG]. Needs Screen Recording for Terminal. First look, the E30's pull (451 frames): the white
arc of the dial runs from 0 at 225° to 10,000 rpm at −45°, 27° per 1,000 rpm (within 1%); read along
the ring it follows the telemetry's rpm **smoothed by about 100 ms** (a needle's inertia, the game's)
and is then 10 ms behind it (median error 33 rpm). Reading it as it is, it is 105 ms behind; undoing
the smoothing (the arc plus 100 ms × its slope from the frame before) leaves it 25 ms behind with a
median error of 47 rpm (p90 254). The sound, for comparison: 110 ms behind on this Mac. Next: each
car's dial (`drive-all -- --all --pull --frames`), and the gear and speed digits.

`--lead S` and `--pulse MS` change how the revs are held (tried on the
Speedcar Xtrem, both worse).

Screen readings: 0.5 s (screenshot 0.2 as PNG, OCR 0.3). JPEG is quicker but the OCR misses the menus'
small red titles in it; Vision's fast OCR reads nothing there. A waiting menu keeps what it saw
(`recordings/menus/wait-<s>.png`).

First runs (3 December 2026): 7 cars, 2 recordings each, 103-119 s a car (Peugeot 205 GTI, Lancia
Stratos, Subaru Impreza 1995, Mini Cooper S, Ford Escort Mk II, Ford Fiesta Rallycross (Mk7), Lancia
Delta S4): all 52 would take about 1h45.

Batches: `-- --all --minutes 30` skips the cars already recorded and starts none after the time. The
first (3 December 2026) did 13 more cars in 3 runs; what stopped the first two: the menus' red titles
misread ("MAIN ME U", the service area's), and the service area's "Quit to Main Menu" read as the main
menu. Screens are now told by their other words too (the main menu by its tiles), and a run starts or
goes on from the service area (Start, then quit). 20 of the 52 cars are recorded.

The curve, chase-far against cockpit (each recording scored with the other's curve, revs steady):
Delta S4 91/87%, 205 GTI 70/67, Mini 69/59, Fiesta RX Mk7 65/55, Escort Mk II 57/54, Impreza 1995
22/20, Stratos 3/27. A camera's curve holds on the other; where a car is poor it is poor on both, so
the detectors are what fails there (the Stratos's V6, the Impreza's flat four), and at idle (the Mini
and the Escort read their idle on another tone on one camera).

With the 13 cars of the batch (learn-cars, 3 December 2026: 20 cars with a curve), right with the
other camera's curve, chase-far/cockpit: Fiat 131 91/78%, Sierra RS500 88/77, 205 T16 84/88, Quattro
S1 E2 86/52, R5 Turbo 77/73, Kadett 67/71, A110 58/61, Fulvia 58/47, Golf GTI 16v 53/55, Ascona
53/54, DS 21 53/43, 240Z 41/62. The two cameras' curves agree within 1-3% at both ends for most;
where they part it is at idle (Fulvia, Golf, 240Z, as the Mini and the Escort).

After the second batch (30 cars, 3 December 2026), two cars learned badly, for two reasons:

- **The Ford Fiesta R2** had no cylinder count in the list ("3 or 4"), and learn-cars measures a
  curve only with one. Its sound, read as a four, is a steady 0.73 of the game's rpm at every rpm: the
  real car is a 1.6 four, but the game's sound fires as a three. `cylinders: 3` (the count the
  detectors need is the sound's); right 96/93% (eval-recording now takes the count from the car
  list, as the page does, not from the recording's file).
- **The MG Metro 6R4** (V6): the curve was measured with the detectors alone, 2 bands. learn-cars now
  measures it again with the recording's own tone map (learned from its telemetry), as the page reads
  a picked or recognised car: 16 bands. The other cars hardly move (E30 15 bands, the same values).

Right with the other camera's curve, chase-far/cockpit, after that: Fiesta R2 96/93, WRX STI NR4
95/75, E30 93/75, Delta S4 90/87, Fiat 131 90/78, Sierra RS500 89/77, 208 R2 87/78, Adam R2 86/82,
Lancer Evo VI 83/92, 205 T16 83/88, Quattro S1 E2 82/51, Lancer Evo X 81/60, RS200 80/80, R5 Turbo
75/73, Mini 72/65, 205 GTI 70/67, Delta Integrale 69/53, Kadett 66/71, Metro 6R4 64/64, Fiesta RX Mk7
63/56, A110 58/43, Fulvia 58/49, 240Z 57/63, DS 21 56/44, Golf GTI 16v 54/55, Ascona 52/55, Escort
RS Cosworth 52/45, Escort Mk II 43/54, Stratos 29/45, Impreza 1995 17/20. Against the curves measured
without the tone map (the 20 cars of both): Stratos +26/+18, 240Z +16, Mini +3/+6; A110 cockpit -18,
Escort Mk II chase-far -14; the rest within a few points.

All 52 cars recorded (3 December 2026), all 104 recordings clean by `npm run check-recordings`. The
Speedcar Xtrem (revs to 15,265) wanders ±250-400 rpm in the holds (a light engine on an on-off
throttle): reading 0.15 s ahead (`--lead`) held it 500-1,000 rpm high, taps of 40 ms (`--pulse`)
±600-800; the key held as for every car is the best there is. Held within ±3% (the check's test for
it: ±150 rpm is 1% of its revs) 45-70% of the time from 6,000 rpm, and its curve has 19 bands (1.00 ±
0.06: the sound is at its rpm). Its count, like the Fiesta
R2's, is the sound's, measured: a four (1.00 of the game's rpm at idle and at 9,500; 1.33 as a three or
a six). The Megane RS RX is the 2018 one (idle 1650, max 7800; the 2019's 1700, 8000).

### Telling the cameras apart: needed?

Not live: the page never needs to know the camera. Measured on the 52 cars:

- **The curve is the car's.** A car's chase-far and cockpit curves differ by 0.9% at the median above
  idle (under 2.1% for 90% of the cars). At idle 8 cars differ by more than 5%: one camera misread its
  idle (Space Star R5 37%, A110 29%, Escort RS Cosworth 22%, Escort Mk II 20%). One curve per car.
- **A tone map works across cameras**, though best within its group. Scored with the other camera's
  map against none: chase-far 70% against 65%, cockpit 62% against 58% (30 recordings up 5 points or
  more, 14 down). On the E30 (all 7 cameras): its chase-far reads 91% with the outside cameras' maps
  and 91% with the inside ones'; its cockpit 78% with the inside maps, 66% with the outside ones. The
  page keeps one map per recording and takes whichever fits best, so it needs no camera.
- **Chase-far reads better than the cockpit**: 70% against 62% (each with the other's maps and curve).
  Standing in neutral: on a stage the outside cameras hear more gravel and tyres, to be measured.

So: record a car on one outside and one inside camera (as drive-all does), and nothing more. The
other five cameras add nothing to the curve, and the page does not ask which one is on.

## Next

All 52 cars are recorded, clean and learned: right 70% of the steady moments against the game's rpm
(`npm run eval-recordings`, docs/measurements.md). These are standing runs in neutral: what is left
is a drive on a stage with telemetry (`npm run record`), to see how much of it holds under load.
