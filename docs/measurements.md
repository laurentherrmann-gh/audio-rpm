# How it works and what was measured

Back to the [README](../README.md). Numbers here are re-measured when the detection changes
(`npm run bench`, `npm run eval-rpm`, `npm run eval-dr2`, `npm run eval-cars`).

## Lag: what was done and what it bought

`npm run bench` runs the detection pipeline (the same module the worker uses) on the simulated
shifting sweep, adding one optimization at a time. 4 cylinders, 900–7,500 rpm:

**pitch-detection (YIN)**

| | lag | error mean / p90 (rpm) | glitches | process time |
|---|---|---|---|---|
| POC 1 settings: 20 ms timer, reading stamped when computed | 56 ms | 179 / 256 | 3.7% | 0.34 ms |
| + run on every 5.3 ms audio chunk | 56 ms | 176 / 250 | 3.4% | 0.32 ms |
| + stamp at window centre, predict forward | 14 ms | 142 / 220 | 3.4% | 0.33 ms |
| + tracker τ 0.05 s | 14 ms | 127 / 130 | 3.4% | 0.35 ms |
| + adaptive pitch window (**default**) | −2 ms | **36 / 44** | **0.0%** | **0.27 ms** |

**gyroball (engine-tuned, FFT 8192)**

| | lag | error mean / p90 (rpm) | glitches | process time per chunk |
|---|---|---|---|---|
| POC 1 settings | 86 ms | 264 / 342 | 4.2% | 0.70 ms |
| all optimizations, analysed every 20 ms (**default**) | 0 ms | 191 / 316 | 4.2% | 0.17 ms |

**combined** (both detectors, see [One RPM from two detectors](#one-rpm-from-two-detectors))

| | describes the moment | error mean / p90 (rpm) | glitches | process time per chunk |
|---|---|---|---|---|
| the path, read 30 ms back (**default**) | 30 ms ago | **14 / 25** | 0.0% | 0.55 ms |
| the path, read at now | 10 ms ago | 26 / 57 | 0.0% | 0.55 ms |
| the first way (rules, reading by reading) | 2 ms ahead | 32 / 44 | 0.0% | 0.46 ms |

The combined rpm is read a little back on purpose (see "The path" below): its error is measured
against the true rpm of the moment it describes, and the first column says how late that moment is.

That engine is cleaner than a real one: its cylinders sound alike. The benchmark also runs the same
drive with cylinders that don't (the tones of the engine cycle at 0.3, as on most real cars; see
"Is the rpm right?" for why it matters):

| | lag | error mean / p90 (rpm) | glitches |
|---|---|---|---|
| pitch-detection | −26 ms | 132 / 162 | 3.1% |
| gyroball | 0 ms | 174 / 330 | 3.1% |
| **combined** (the path, 28 ms back) | 28 ms | **25 / 56** | **0.0%** |
| combined, without the second try and the firing-tone check | 46 ms | 269 / 456 | 6.8% |

(With the first way of combining, the rules, the combined rows were 82 / 141 rpm with 1.1% glitches,
and 2,986 / 5,121 rpm with 70% glitches without the second try. The negative lag of
pitch-detection is its prediction running ahead on that engine.)

*lag* is measured, not computed: the delay that best aligns the output with the true RPM, using only
moments when the revs are ramping. *Error* is at the same instant, lag included, which is what the
tach and SimHub show. *Glitches* = share of time more than 1,500 rpm off. "POC 1 settings" already
include today's tracker fixes. The benchmark audio goes through the same low-pass and decimation as in
the page. In the browser the page adds ~3 ms chunk wait and a few ms transport,
measured live in the latency panel: about 10 ms end to end on the simulated engine.

What each step does:

- **Audio worklet + worker.** The worklet hands every 256 samples (5.3 ms) straight to a worker over
  a MessagePort. Before, the page polled every 20 ms on a timer that Chrome throttles in hidden
  tabs. If detection ever falls behind, older chunks are skipped rather than queued, so a slow
  moment can't turn into growing lag.
- **Window-centre timestamps + prediction.** A reading describes the middle of its window. The
  tracker is fed that time and extrapolates to the newest sample with its velocity estimate. This
  is the largest single gain.
- **Adaptive pitch window.** The window is about 2.5 periods of 60% of the current engine tone (so a
  gear-shift drop still fits): 85 ms at idle, about 17 ms near redline on a 4-cylinder. Shorter windows also mean
  less smearing across a shift, hence the drop in error and glitches. Windows of 25 ms or less read
  the full-rate audio instead of the 12 kHz copy: at 12 kHz a V8–V12's tone near redline spans too few
  samples and YIN slips an octave. HPS can't adapt (it needs power-of-two FFT sizes), so it stays on
  the fixed window.
- **Octave check in pitch-detection.** Engines have strong half-order tones, so the waveform can repeat
  only every two firings and a period detector then reads half the RPM. If the sound repeats almost
  as well at half the detected period, the firing tone is the octave above. Without it, a simulated
  V12 locked at half its RPM after gear shifts.
- **Tracker fixes for shifts.** While readings are rejected or missing, velocity bleeds off instead
  of extrapolating (POC 1 could overshoot past redline during a shift). A new level is accepted once
  it persists for 15 ms.
- **Gyroball every 20 ms, not every chunk.** Its window is 171 ms, so analysing it every 5.3 ms brought
  nothing: same lag, error within noise (181 → 191 rpm), a quarter of the work. Between analyses its
  value is carried forward by the tracker's rate of change.
- **Gyroball rejects smeared readings.** Its 170 ms window straddles each shift for about 100 ms; the
  smeared spectrum fit upper harmonics of a low frequency with no fundamental, which read as
  idle-like dips. The engine-tuned variant now requires the fundamental to be present. The window
  length itself remains gyroball's limit: it can't react faster than its window.

## Cylinders: auto-detection

The detected pitch alone can't give the RPM: a 4-cylinder at 6,000 rpm and a V8 at 3,000 rpm fire at
the same rate. For a DiRT Rally 2.0 car, pick it in the **car** list and the count is known. Otherwise
the cylinder selector in the top bar offers:

- **Auto · rally (4/5/6/8)**, the default. Every DiRT Rally 2.0 car has 4, 5, 6 or 8 cylinders:
  mostly 4; the Audi quattro S1 E2 5; the Metro 6R4, Stratos, Porsche 911s, BMW M1/M2 and Datsun 240Z 6;
  the Rally GT V8s (Aston Martin Vantage, Camaro, Mustang) 8.
- **Auto · any (4–12)**, for other engines, such as a V10 or V12.
- **4, 5, 6, 8, 10 or 12** by hand.

How auto works: no two cylinders fire exactly alike, so an engine's sound also repeats once per engine
cycle (two crank turns). That adds faint tones between the firing harmonics, spaced by firing ÷ N.
`public/detectors/cylinders.js` checks, for each candidate N, whether those tones stand out against the
spectrum halfway between them, and takes the largest N that fits (a V8's pattern contains a
4-cylinder's, never the reverse). Votes are counted every 0.1 s; a count locks once it holds a clear
majority, and the tach shows "auto…" until then.

**No idle needed: order tracking.** While the revs change, an ordinary spectrum smears those faint tones.
So the pipeline resamples the audio on the engine's own rhythm: the tracked firing tone gives the
engine's phase at every moment, and the sound is re-sampled 64 times per firing cycle over the last
64 cycles (at most 1.4 s). In that "order spectrum" the firing tone sits at order 1 and an N-cylinder's
cycle tones at k/N, whatever the revs did, so the count works during pulls just as at idle.

**RPM gating (0–10,500 rpm).** For a firing tone f, N cylinders means 120·f/N rpm. A count is ruled out
once the revs have stayed for half a second at a level it would turn into more than 10,500 rpm (or
idle below 400 rpm), and a locked count is dropped if that happens. Gating alone can't separate 4, 5
and 6 (their rpm differ by only 20–25%, less than the uncertainty on idle and redline: a 4-cylinder at
7,500 rpm rules nothing out), but it rules out gross errors at high revs: a V8 at 7,500 rpm can't be
a 4- or 5-cylinder, a V12 at 7,000 can't be a 4, 5 or 6. Before a lock, the count used is the
smallest one still possible.

`npm run bench -- --auto`, simulated engines (time to lock, share of time locked to a wrong count,
error of the combined rpm once locked, against the true rpm of the moment it describes, 30 ms back):

| engine | mode | idle, then four pulls | rally: never idle |
|---|---|---|---|
| 4 cylinders | rally | 4 after 1.7 s · 0% · 12 rpm | 4 after 0.8 s · 0% · 11 rpm |
| 5 cylinders | rally | 5 after 1.5 s · 0% · 10 rpm | 5 after 0.7 s · 0% · 10 rpm |
| 6 cylinders | rally | 6 after 1.3 s · 0% · 10 rpm | 6 after 0.7 s · 0% · 11 rpm |
| V8 | rally | 8 after 1.1 s · 0% · 10 rpm | 8 after 0.7 s · 0% · 12 rpm |
| V10 | any | 10 after 1.2 s · 0% · 10 rpm | 10 after 0.7 s · 0% · 12 rpm |
| V12 | any | 12 after 1.1 s · 0% · 8 rpm | 12 after 0.9 s · 0% · 11 rpm |
| **V12** | **rally** | **no count** · wrong 13% of the time | **no count** · wrong 20% of the time |

The last row is the price of the rally set: a V12 isn't in it, so its rpm can't come out right
(~2,000 rpm error). Gating keeps it from settling on a wrong count (before gating it stayed locked as a
4-cylinder, at 3× the real rpm, 97% of the time). Use **Auto · any** for anything that isn't a
DiRT Rally 2.0 car.

What this can't know: it relies on the faint per-cylinder tones. A perfectly regular engine (the
simulator with them switched off) is never given a count, rather than a wrong one. On the one clean
clip of real game audio so far (the DS 21, a 4-cylinder), it locked on 4 within the first second of
driving. On the recordings of all the game's cars (`npm run eval-dr2`): **72 of 80 right, none wrong,
8 undecided** (67 of the 68 fours and the five right; 4 of 8 sixes; none of the 3 V8s). It was 66 before
pitch-detection learned to read engines whose cylinders don't sound alike (see "Is the rpm right?"). A car whose loudest tone isn't the firing tone (some boxers and cross-plane V8s) may need
the count picked by hand or **Calibrate**.

## One RPM from two detectors

The first clean clip of real DiRT Rally 2.0 sound (24 s of the DS 21: idle, two revs to the limiter in
neutral, then driving through three shifts) showed how the detectors fail on game audio, which the
simulator had not: never at random, but by reading **a half or a quarter of the true revs**. On the
rev limiter and when revving in neutral, the engine's slower rhythms (the crank and cycle tones) get as
loud as the firing tone, and a period detector then finds the longer period. The slip is always
downward, and gyroball slips less often than pitch-detection.

`public/fusion.js` combines them into the **combined** rpm, the default for the tach, SimHub and
shift detection:

- when they agree, or disagree by anything but an octave: pitch-detection (the faster one; gyroball
  is still catching up at a gear shift);
- when a reading sits exactly an octave or two below where the revs just were, it is raised, for as
  long as gyroball still reads the higher octave, or else for up to 2.5 s while the corrected revs don't
  fall (a stay on the limiter). A real shift that halves the revs exactly would be shown 2.5 s late;
  gearboxes rarely have one;
- an octave relation must last 80 ms before it is acted on (falling revs cross "half of the other
  reading" for an instant; a slip stays there).

Share of the time each rpm is right (within 6%) on that clip, against a reference traced on its
spectrogram:

| | right | half | quarter | other / none |
|---|---|---|---|---|
| pitch-detection | 55% | 15% | 20% | 10% |
| gyroball | 70% | 19% | 1% | 11% |
| **combined** | **90%** | 4% | 0% | 7% |

(With the changes of the next section the detectors themselves read 85% and 78% right on this clip,
and the combined rpm 94%.)

With the combined rpm, the two clean upshifts in the clip are found (×0.72 and ×0.73), with no false
shift; with pitch-detection alone one was missed and two were misread. What is left wrong is mostly
revving in neutral on the limiter, where the readings also hop to three quarters of the revs, a ratio a
real shift can have. One car and 24 seconds: these rules will be re-measured on the full set.

### The input's volume

Nothing in the detectors may depend on how loud the sound arrives, and one thing did:
pitch-detection took a frame below −80 dBFS for silence, and car recognition one below −60. With the
sound at an ordinary level that is silence indeed. With BlackHole's own volume slider low (the
user's Mac: the page read the revs of a loud engine and warned that no sound was reaching it), the
idle fell under the line: no pitch readings there, and no gear. Silence is now judged against the
loudest chunk heard lately (60 dB below it for pitch-detection, 40 dB for car recognition; "lately"
fades by half in 20 s). The same clip, quieter:

| Ford Sierra Cosworth RS500, input lowered by | same combined rpm as at full volume | pitch readings | car recognised | car seen standing |
|---|---|---|---|---|
| 30 dB, before | 79% of the time | 5,664 | yes | after 0.9 s |
| 60 dB, before | 21% | 558 | no | after 26 s |
| 30 dB, now | 99.9% | 5,638 | yes | after 0.9 s |
| 60 dB, now | 99.9% | 5,638 | yes | after 0.9 s |
| 90 dB, now | 97% | 5,631 | yes | after 0.9 s |

At full volume it reads 5,638 pitch readings and sees the car standing after 0.9 s. The numbers of
the 80 clips do not move (rpm right 92%, car named 72 of 82, cylinder count 72 of 80); the shifts
move by three (309 of 363 found, was 306).

### The path: looking back a little

The rules decide reading by reading, and they put every reading at "now". Neither is right. A
reading describes the middle of its analysis window: pitch-detection's is 10 to 65 ms old when it
arrives, gyroball's 85 ms. And which reading to believe is easier to say with the readings around
it in view, which is what the offline reference does. `public/path.js` does both, live, and is now
what makes the combined rpm (`fusion.js` is kept: `combine: 'rules'` in the pipeline settings,
for comparison):

- every reading is filed under the moment it describes, so the two detectors' readings of the same
  moment meet, however late each arrives;
- on a grid of rpm values (48 per octave, one moment every 5 ms), a value costs nothing where a
  detector reads it, a little where it is twice, four times or half a reading (the detector has
  slipped to a neighbouring tone), and a fixed price where no reading is near. The two detectors'
  costs add up, gyroball's counting 0.8;
- from one moment to the next the rpm may move a little for little, or jump anywhere for a fixed
  price;
- the cheapest path through all of it is kept up to date (the Viterbi algorithm), and its last
  0.11 s is worked out again at every step, since readings of those moments are still arriving.

The combined rpm is that path, read **30 ms back** by default (the "Look-back" setting): by then
pitch-detection has spoken of the moment and gyroball is about to. Read at "now", the path's end is
carried on from the newest reading. The tach and SimHub show the value 30 ms later than they could;
it is right more often, most of all while the revs move:

| combined rpm, 80 real cars, tone maps on | right | while the revs are steady | while they move fast |
|---|---|---|---|
| the rules | 86% | 94% | 44% |
| the path, read at now | 89% | 95% | 60% |
| **the path, read 30 ms back (default)** | **92%** | **96%** | **72%** |

70 of the 78 scored cars gain 2 points or more over the rules, one loses 2 (Ford Sierra Cosworth
RS500, 85 → 83%, on 3 s of scored sound). It costs 0.09 ms per 5 ms chunk.

On the hand-traced DS 21 clip above, the path is right 94% of the time, as the rules that were
written from that clip. Getting there took two corrections that the 80 cars did not ask for but
that clip did: a reading also stands for four times its value (pitch-detection on a quarter of the
revs while gyroball reads them right, on the limiter), and a jump costs more than two moments of
one detector reading something else (the path used to follow every stray reading during a shift).

## Is the rpm right? Every real car against a reference

The recordings of the 82 cars have no rpm truth, so one is computed offline, from the sound alone and
without the cylinder count (`tools/lib/reference.js`):

1. Follow the car's loudest tone through the clip (a ridge in the spectrogram, found with a path
   search that allows fast shifts but no jumps to an unrelated tone).
2. Resample the sound along that tone, so that the tone stands still, and take the spectrum: every
   engine tone is a multiple of the **cycle frequency** (rpm / 120, one cycle = two turns of the
   crank), so the tones now sit at fractions k/j of the loudest one. The j that explains them says the
   loudest tone is the j-th multiple of the cycle.
3. rpm = 120 × tone / j.

On the DS 21 clip it agrees with the hand-traced reference on 96% of the moments where it is sure
(83% of the clip). It needs about a second of sound around each moment, so it is a measuring tool, not
a detector. It is not always right either: whine from a turbo or gearbox can make it read j = 10 or 12
on a four. So `npm run eval-rpm` only scores the moments where the reference is sure **and** j is the
car's cylinder count, half of it or twice it (from a few percent to 86% of a clip; two cars have no such moment).

**What it found.** With the cylinder count set by hand, the combined rpm was right 69% of the scored
time. The largest single fault: on many cars pitch-detection and gyroball lock onto the cycle or the
crank tone and read a quarter or a half of the revs, even while the firing tone is the loudest tone
in the spectrum (Ford Escort RS Cosworth, Subaru Legacy: a quarter of the revs for more than half of
the driving).

**The fix: the firing tone among the multiples of the pitch** (`firingTone` in `public/pipeline.js`).
With the cylinder count known, a pitch that is not the firing tone can only be the firing tone divided
by a divisor of the count. So the few candidates (pitch × 2 and × 4 on a four; × 2, × 3, × 6 on a six)
are looked up in the spectrum gyroball already has, and the loudest is taken if it:

- beats the pitch by 3 dB and stays within the rev range;
- beats the pitch's next multiples by 5 dB. Above a true firing tone those are weak in-between tones;
  above the second harmonic of a firing tone they are its third harmonic, nearly as loud. Without this
  test a strong second harmonic was read as twice the revs (Mitsubishi Lancer Evo VI, Opel Manta);
- has lasted 60 ms, or lands where the detector already was. A wrong correction of a few frames costs
  seconds otherwise: the combined rpm takes the true readings that follow for a slip to half.

**Three V6s that sound like two threes.** On the Lancia Stratos and both MG Metro 6R4s the loudest
tone is half the firing tone and the firing tone itself is weak, so both detectors read half the revs
throughout, and nothing in one spectrum tells that from a six at half the revs. The car list
(`samples/dr2-cars.json`) now gives these three `"scale": 2`, and the page starts their calibration
from it (picked or recognised; "Reset scales" goes back to it). Right on those cars: 0–8% → 64–78%.

**Pitch-detection was deaf on many cars.** With the revs steady it had a reading only 59% of the time
(4% on the Ford Escort RS Cosworth, the Subaru Legacy and the Audi quattro). Its window is a few firing
periods long, and on a real engine one firing period does not repeat the last one closely enough: the
cylinders don't sound alike. What repeats exactly is the whole engine cycle, two turns of the crank.
So when the short window finds nothing, a second try now uses a window that holds the cycle twice,
and accepts YIN's deepest dip when it is clear enough (the package gives up without a dip below its
threshold; the YIN paper doesn't). The cycle it finds becomes the firing tone through `firingTone`.
A second-try reading may only continue the detector's track (through a shift too), not start a new
level: in a shift the firing tone fades and the cycle alone would read a quarter of the revs. With the
revs steady, pitch-detection now has a reading 93% of the time, and it is right 86% of the time.

**A jump up an octave is not believed from pitch-detection alone** (`upHold` in `public/fusion.js`).
The first fusion rules assumed a detector only ever slips down. On real cars pitch-detection also
slips up, onto the second harmonic of the firing tone, for a tenth of a second (Peugeot 205 GTI); the
combined rpm then took the true readings that followed for a slip to half and showed twice the revs
for seconds. Revs cannot double between two readings, so the output now stays where it was heading
until gyroball reads the higher value too, or the jump has lasted 0.5 s. In `firingTone`, a multiple
that is twice one already accepted must beat it by 3 dB on fours and V8s (it could be its second
harmonic), and a correction away from a pitch that continues the detector's own track must last 0.5 s.

**The reference was wrong on three cars, and with it part of the above.** On the Subaru Impreza it
read ten seconds of a 160 Hz tone as the crank tone (9,600 rpm) between two stretches of the same
tone read as the firing tone (4,800 rpm); likewise on the Škoda Fabia 2005 and the Ford RS200. The
"half the revs a third of the time" these cars were charged with was the reference at twice the
revs. A tone that carries on from one stretch to the next is now the same order in both: where two
readings of it disagree, the cylinder count (when given) settles it for the firing tone, and
otherwise the larger order wins if the smaller divides it. Against the corrected reference the
Impreza is right 88% of the time instead of 51%, without any change to the detectors.

**Each car's tone map** (`public/detectors/tones.js`). The general rule above (the loudest
candidate is the firing tone) is wrong on exactly the cars that are hard: the Porsche 911 RGT, whose
half-firing tone is often the louder, the Subaru Impreza 1995, the Audi quattro. With the car known,
each rpm the pitch could stand for is tested instead against what this car sounds like at that rpm:
the levels of its first 16 engine orders, read from the spectrum at the places that rpm puts them,
compared with the levels learned for that rpm band (a likelihood: deviation in units of each
order's own spread, with a charge for a wide spread). The map overrules the general rule only when
another rpm fits the car clearly better, and where it backs the answer the waiting rules are skipped.
`npm run learn-cars` learns the maps from the clips (the reference gives the rpm) into
`car-profiles.json`; the page uses the map of the car that is picked or recognised. A car has one
map per recording it was learned from, and the one that fits the sound answers: the engine sounds
different from each camera, so record a car once per camera you use and learn each.

The fair test (`npm run eval-rpm -- --tones split`): each car's map learned from every other 4 s
of its clip, the detectors scored on the rest, without and with it:

| combined rpm right | all | 4-cyl (68) | 5-cyl (1) | 6-cyl (8) | 8-cyl (3) | on a wrong tone |
|---|---|---|---|---|---|---|
| without the tone maps | 91% | 92% | 67% | 85% | 79% | 2% |
| **with them** | **92%** | 93% | **76%** | **90%** | **86%** | **1%** |

(Scored on the reference corrected against the redline, below. The first measurement, on the
reference before: 91, 92, 67, 86, 78% without and 92, 93, 76, 90, 85% with.)

9 cars gain 2 points or more (Porsche 911 RGT 67 → 93%, Audi quattro 67 → 76%, Datsun 240Z
80 → 88%, Ford Mustang GT4 80 → 88%, Subaru Impreza 1995 85 → 92%), 2 lose 2 or 3. Most cars were
already right, so the average moves little; the weak ones move a lot. (Before the path, with the
rules, the same test read 84% and 85%, with 15 cars gaining: the path now gets by itself part of
what the maps corrected.) It is still one recording per car, learned and tested on two halves of
it: your own driving, and another camera, are the real test.

On the whole clips, with the maps learned from those same clips (flattering, but it is what the page
does with these recordings):

| | all | 4-cyl (68) | 5-cyl (1) | 6-cyl (8) | 8-cyl (3) |
|---|---|---|---|---|---|
| pitch-detection | 83% | 85% | 56% | 73% | 64% |
| gyroball | 75% | 75% | 64% | 73% | 68% |
| **combined** (the path, 30 ms back) | **92%** | 93% | 76% | 90% | 83% |
| combined, without the maps (`--tones off`) | 91% | 92% | 69% | 83% | 72% |
| combined the first way (the rules: `--cfg '{"combine":"rules"}'`) | 86% | 87% | 69% | 81% | 70% |

72 of the 78 scored cars are at 80% or more, 61 at 90% or more; the median car is at 93%. (The first
measurement of all, before any of this section and against the first version of the reference, was
69%.) With cylinder
auto-detection instead of the car's count (`npm run eval-rpm -- --cylinders auto`) the combined rpm
is right 79% of the time: until a count is locked the rpm is on the guess of four cylinders, and the
firing-tone check, the second try's long window and the tone map wait for a car or a count that is
certain (letting a locked count switch them on gained nothing and cost 6 right counts): pick the car,
or let it be recognised. The 8-cyl column is two cars (Ford Mustang GT4 and a few seconds of the
Aston Martin; the Camaro has no scored moment).

**What the remaining 8% is.** Each wrong moment is checked against the reference a little earlier
and later (`eval-rpm` reports it as "timing"):

| share of the scored time | the rules | the path |
|---|---|---|
| right | 86% | 92% |
| right, but late or early: the value matches the reference of up to 0.15 s before or after | 10% | 4% |
| on another tone of the engine (½, ¼, ×2…) | under 1% | 1% |
| wrong otherwise | 3% | 2% |

Lag was the larger half of what the rules left, and it is what the path took back. These clips are
showcases with much revving in neutral: the revs move faster than 75% per second during 16% of the
scored time. There the rules were right 44% of the time, the path is 72% (and 96% against 94% when
they are steady). The rules ran a median 60 ms behind the reference: each tracker smooths, predicts
through a steady slope but not through a blip or a shift, and gyroball's 170 ms window reads the
past. Three tracker changes were measured for it before the path. Two were not kept: a shorter time
constant (0.03 s: +1 point, but auto-detection loses 3 right counts) and carrying the rate of change
through a re-acquire (+1 point, but the rpm overshoots and shift detection loses 12 points). One
was: readings from the second try's long window are stamped earlier than those of the short window
before them, and the tracker used to drop them or predict from the wrong moment; it now weighs each
reading at its own time. The path goes further the same way: it takes the raw readings, each at its
own time, and does not smooth.

**Is it worth running both detectors?** Yes. Measured with the rules, on the same moments (before
the tone maps and the corrected reference, which lift every row by a few points):

| | right |
|---|---|
| pitch-detection alone | 79% |
| gyroball alone | 72% |
| plain average of the two | 74% |
| **combined** (the rules above) | **82%** |
| at least one of the two right: the most any choice between them could reach | 83% |

Both are right 68% of the time, only pitch-detection 11%, only gyroball 4%, neither 17%. The combined
rpm is right in 97.5% of the moments where at least one is, so choosing between them is nearly used
up; averaging is worse than pitch-detection alone, because when they disagree one of them is on a
wrong tone and the average is on none. Per car, the combined rpm beats the better detector by more
than a point on 32 of 77 cars and loses by more than a point on 4. When both are right, gyroball's
value is the less exact (median error 0.8% against 0.45%), so there is nothing to gain from mixing
values either. The conclusion drawn then was that what is left to win is in the 17% where neither
is right, and that it needs a detector that follows fast rev changes, not a better mix. That was half
right. Choosing between the two trackers' values of the same instant was used up; but each of those
values is late by a different time, and a reading that is "wrong" now was often right for the moment
it describes. The path, which puts each raw reading at its own moment and may take twice or four
times a reading, is right 92% of the time, above that ceiling (which stands at 87% today, with the
tone maps and the corrected reference, and the rules at 86%), and
it beats the better detector by more than a point on 72 of 78 cars.

What is still wrong:

- A car with a saved calibration keeps it: if you calibrated one of the three V6s before `"scale": 2`
  existed, press "Reset scales" on it once.
- Aston Martin V8 Vantage GT4 (54%, 2 s scored), Volkswagen Golf GTI 16v (71%), Lancia 037 (73%,
  on twice the revs 18% of the time), Audi quattro S1 E2 (76%), Subaru WRX STI RX (78%).
- Peugeot 206 Rally (39%, "twice the revs" half of the time): its loudest tone is the second
  harmonic of the firing tone, and the reference is sure of only 7 s of it, too little for a map that
  overrules the detectors.
- Fast rev changes, as above.

```sh
npm run eval-rpm
npm run eval-rpm -- --only 13,25
npm run eval-rpm -- --cylinders auto
npm run eval-rpm -- --tones split
npm run eval-rpm -- --tones off
npm run eval-rpm -- --cfg '{"look":0}'
npm run eval-rpm -- --cfg '{"combine":"rules"}'
```

It writes `samples/dr2/results-rpm.md` (per car: share of the clip scored, the loudest tone the
reference found, share right for each rpm, most common error).

## Gear shifts and gear

In gear, the revs follow the car's speed: over a third of a second they are a straight line (in log
rpm). A shift is a break between two such lines: the revs drop (upshift) or jump (downshift) by a
gearbox ratio. `public/detectors/shifts.js` fits a line to the combined rpm over 0.3 s before a gap
of 0.28 s and one over 0.2 s after it, finds where in the gap the revs step (the largest change
within 0.1 s, or a hole in the readings), carries both lines to that place, and reports a shift when
they differ by 11% to ×1.93. Both lines must fit (2.5% rms), neither may be steeper than 1.2 per
second (a rev blip is), the difference in their slopes may explain half the step at most (a lift
followed by throttle is a V, not a step), revs falling on both sides of a drop are a lift, and half
of the step must happen within that 0.1 s: a shift is quick, revs that swing slowly from one line to
the other are not one. A change of exactly ×2 or ÷2 is a detector slipping an octave, not a shift.
The detector reads the path 50 ms back (`shiftLook`), where it is surer than at the 30 ms of the tach.

The rpm doesn't say which gear, so the gear is **counted**: 1st whenever the car has been standing
(steady revs below 1.6 × the idle setting for a second), then +1 or −1 per shift, kept within 1 and
the **Gears** setting. Until the car has stood still once it shows `?`, and one missed or false shift
leaves it off by one until the next stop. The tach shows the gear and marks each shift with ▲ or ▼;
recordings get `gear`, `shift` and `shift_ratio` columns; `npm run analyze` lists the shifts; the
UDP packet carries the gear (0 while unknown).

**On the simulated stage** (`npm run bench -- --shifts`; 3 laps, shifts of 0.1 s up and 0.08 s down,
drops of ×0.69 to ×0.83):

| engine | shifts found | false | delay, median / max | ratio error (median) | gear right |
|---|---|---|---|---|---|
| 4 cyl | 36 of 36 | 0 | 311 / 320 ms | 3.0% | 100% |
| 5 cyl | 36 of 36 | 0 | 307 / 320 ms | 3.1% | 100% |
| 6 cyl | 36 of 36 | 0 | 311 / 320 ms | 2.8% | 100% |
| 8 cyl | 36 of 36 | 0 | 311 / 320 ms | 3.0% | 100% |

**On the 80 real cars** (`npm run eval-shifts`). The clips have no gear truth, so the shifts are
read from the offline reference rpm with the same idea, strictly: a break of 10% or more between two
lines that fit within 2%. On the simulator's own reference that lists its shifts and nothing else
(11 or 12 of 12). A live shift that matches none of those is checked against the reference at that
moment: real (the reference steps there too, just not cleanly enough to be listed), false (it does
not), or not judged (the reference is unsure there: idle, revving in neutral, the first second of a
launch).

| | first detector (a fast, short change of the rpm) | break between two lines, on the rules' rpm | **now**: the same on the path, longer gap, quick step |
|---|---|---|---|
| clean shifts found | 243 of 313 (78%) | 300 of 363 (83%) | **309 of 363 (85%)**; on the corrected reference 361 of 423 (85%) |
| live shifts judged false | 214 of 644 (33%) | 46 of 445 (10%) | **31 of 433 (7%)** |
| live shifts not judged | 1,584 (20 per clip) | 527 (7 per clip) | 517 (6 per clip) |
| reported after the shift | 225 ms | 314 ms | 366 ms |
| ratio off by (median) | 6.4% | 5.0% | **3.3%** |

(The first column was measured before the reference was corrected and the tone maps added, which is
why it has fewer clean shifts to find.) The first detector was tuned on the simulator, where the rpm
is smooth; on real sound the rpm has glitches and holes that look just like its "fast, short
change". The line fit cost 0.09 s, and reading the path 50 ms back another 0.05 s: a shift is
reported 0.36 s after it (0.31 s on the simulator).

Moving to the path did not help the shifts by itself: with the detector as it was, 287 of 363 were
found (79%), fewer than on the rules' rpm. The readings around a real shift are a mess for longer
than the shift lasts, and the path follows them where the trackers smoothed over them. A longer gap
between the two lines (0.28 s instead of 0.18 s) leaves that mess out: 79% → 86% found. A shift is
reported as soon as both lines fit, so the longer gap does not delay it; but two lines 0.28 s apart
also fit around revs that only swing from one level to another (a lift from a steady pull, a wobble
on the throttle), which the simulator showed at once. Hence the quick-step rule, which costs 2
points of shifts found and removes a third of the false ones; placing the shift where the step is,
not in the middle of the gap, is what brought the ratio error from 5% to 3%.

**Counting from 1st.** The gear used to be unknown until the car had been seen standing. On the
user's own driving that did not come (why is not known: no recording of it yet), and the tach
showed no gear at all. The gear is now counted from 1st from the first moment,
with the highest gear it could be kept beside it. The count is the lowest gear the car can be in:
it is right from the start when the page was started before the car set off, and right after the
car's next pass through 1st otherwise (the count cannot go below 1, so it catches up there). It is
shown as sure once the car has been seen standing; until then the tach shows it dim, as "2?".
SimHub gets the count either way.

**Seeing the car stand.** The car is seen standing when, over
one second, the median of the readings is below 30% of the redline (or 1.6 × the idle setting, if
that is higher) and 80% of them are within 6% of it, with no hole longer than 0.25 s. The share of
the redline came second: with the idle setting alone, left at its 900 rpm, a car had to idle below
1,440 rpm to be seen standing, and the lowest steady second in the 80 clips is below that for 18
cars only (most idle at 1,300 to 2,000 rpm). The car was seen standing on 3 clips; it now is on 36,
on 34 of them within 3 s of the start. The other 44 do not idle for a second. When another car
is picked, or recognised after a first one, the count starts again from 1st, not sure.

The first build with the path lost the gear altogether on
real sound, for two reasons that the 80 clips could not show (they are showcases: the car stands
for a second in 3 of them). The shift detector read the path 50 ms back, and at low revs
pitch-detection's window is long: its reading is 65 ms old when it comes, so the detector was given
nothing most of the time. And standing was judged reading by reading (each within 6% of the first),
which the smoothed rpm of the rules passed and raw readings do not: one stray started the second
again. The detector now reads the path at the newest moment a reading speaks of (50 ms back or
more), and standing is judged on the second as a whole. On the three clips: Ford Sierra Cosworth
RS500 in 1st after 0.8 s (never, in that build), Chevrolet Camaro GT4.R after 6.1 s (24.8 s), Ford
Mustang GT4 after 6.5 s (6.7 s); the rules gave 1.3, 6.5 and 6.6 s. Shifts found and false shifts
are unchanged by it (306 of 363, 7%, at the time).

What this means for the gear on the tach: on a real stage it is right after a standstill and for the
next few shifts, then drifts: one shift in six is missed, one reported shift in fourteen is false,
and revving in neutral still gives a few. All clean shifts are found on 36 of the 74 cars that have
any; the worst are the Audi quattro S1 E2 (3 of 6), the Ford Mustang GT4 and the Fiesta Rallycross
Mk7 (4 of 7). A count cannot correct itself.

### Can the ratio of a shift say which gears it was between? No.

The idea was that each pair of gears has its own ratio (×0.69 for 1→2 and ×0.83 for 4→5 in the
simulation), so that a shift's ratio would name the pair and correct the count. It was looked at on
the real cars before building it, and their gearboxes do not allow it. The 281 clean upshifts of
the 80 clips:

| upshift ratio | 10% below | 25% below | median | 75% below | 90% below |
|---|---|---|---|---|---|
| | ×0.69 | ×0.72 | ×0.76 | ×0.79 | ×0.85 |

Half of all upshifts are between ×0.72 and ×0.79, and within one car the pairs are closer still.
Runs up the box, as the reference reads them: Citroën C4 Rally ×0.73, 0.73, 0.75, 0.79; Audi S1 EKS
RX ×0.75, 0.76, 0.76; Opel Corsa S1600 ×0.77, 0.76, 0.78; BMW M2 ×0.73, 0.79, 0.80, 0.83. Rally
gearboxes are stepped evenly, on purpose. Neighbouring pairs differ by 1 to 4%, and a live shift's
ratio is off by 3.3% (median): one shift says nothing, and the some twenty shifts of the same pair
it would take to tell them apart never come without a missed or false shift in between. Not built.

A second cue was looked at in the same clips: how fast the revs rise in each gear. In 1st they
rise several times faster than in 4th (Citroën C4 Rally: 0.55, 0.43, 0.28, 0.19, 0.09 per second,
in log rpm, through one run up the box). Over 207 pairs of consecutive gears the rise falls to
×0.69 from one gear to the next (median), but it is between ×0.45 and ×1.04 for the middle half and
does not fall at all in a third of the pairs: throttle, grip and slope are in it too. It could
tell 1st from the higher gears; whether it can do more needs the true gear beside the sound, which
the clips do not have and a recording with telemetry does (`npm run record`). Not built either,
until there is one.

## The first recording with telemetry: BMW E30, chase camera

The game run on the Mac (CrossOver), `npm run record`, 99 s. Two things came out of it before any
score could be trusted:

- **The recorder lost a tenth of the sound.** While the game ran, sound arrived at 0.90 × real time
  (at 1.00 × while it was paused): ffmpeg's input queue overflowed under the load and dropped sound
  without a word. The sound's timeline was then shorter than the packets'. The queue is larger now,
  sound still missing is filled with silence where it went missing (so the timeline stays the
  clock's), the status line and the `.json` say how much, and `eval-recording` leaves it out.
- **The game's sound is not at the game's rpm.** Where the revs hold steady, the combined rpm ÷ the
  telemetry's is 1.05 at idle (1,150 against 1,100) and 0.89–0.90 from 6,500 rpm to the limiter, each
  within about ±1%. Not a constant factor, so not a sample-rate fault: the game's engine sound covers
  a narrower range of pitch than the rpm it reports. Every score so far is against the sound itself
  (the reference is made from it), so nothing could show this. For the tach and SimHub, which should
  show the game's rpm, each car will need its curve from sound to game rpm, learned from recordings;
  this recording has no steady revs between 1,300 and 6,500 to draw it with. `eval-recording` now
  prints the curve, and finds the sound's delay from the shape of the two rpm curves (the 6% agreement
  it used before fails when the sound is 11% off).

(Later the loss turned out to be ffmpeg's macOS input itself, 0.90 × with nothing else running and on
the built-in microphone too: the recorder now reads the device with a Core Audio helper, 1.00 ×. See
docs/automation.md.)

## The sound → rpm curve: the tach at the game's rpm

Recorded by the Mac on its own (docs/automation.md, Tier A: standing, in neutral, holds every
thousand, sweeps, blips, the limiter), the BMW E30 on all 7 cameras. The curve is the car's, not the
camera's (all 7 within 0.02), so `npm run learn-cars` stores each recording's bands (sound ÷ game rpm,
median where the revs hold steady, by 500 rpm of game rpm) and `loadProfiles` merges them into one
curve per car (`public/detectors/curve.js`: per band the median of the recordings' ratios weighted by
their moments). The pipeline turns the combined rpm into the game's with it, last: shift detection,
the cylinder count and the tone maps still work on the sound (`fused.sound` keeps it). The E30's:
× 0.955 at 1,300 rpm of sound, 1.09 around 3,000-4,500, 1.12-1.14 from 5,500 to the limiter.

Scored with `npm run eval-recording` against the game's own rpm, each camera with the curve learned from
the car's *other* recordings (8 of them; a recording is never scored on what it taught). Right =
within 6% of the game's rpm, revs steady:

| camera | no curve | with the curve |
|---|---|---|
| chase-far | 32% | 92% |
| chase-near | 36% | 92% |
| bumper | 28% | 84% |
| bonnet | 20% | 77% |
| dash | 29% | 71% |
| cockpit | 33% | 75% |
| helmet | 27% | 66% |

All moments (revs moving too), by camera in the same order: 85, 87, 80, 74, 67, 70, 64% (13-33% without). Without the
curve only idle was right (the sound 5% above, within 6%); everything above 2,500 rpm was 8-12% low.
What is left is mostly the inside cameras' scatter (their double readings, and the holds' looser revs
there). `eval-rpm` and `eval-shifts` do not use the curve (their reference is read from the sound, and
they give the tone maps to the pipeline directly, not through `setCars`): the E30 clip reads the same,
combined 96%.

### All 52 cars of the game (`npm run eval-recordings`)

The game's 52 cars recorded by drive-all (docs/automation.md), chase-far and cockpit each, 104
recordings; each scored with the tone maps and curve learned from the car's *other* camera, revs
steady, within 6% (23 s on 14 cores). This is the benchmark for the detectors against the true rpm,
beside eval-rpm (the clips, against a reference read from the sound). `--save` writes the table per
car to `recordings/results-recordings.md`; `--json`/`--vs` compare two runs recording by recording.

| | right | chase-far | cockpit | below 4,000 rpm | above |
|---|---|---|---|---|---|
| **as it stands** | **72%** | 75% | 69% | 64% | 83% |
| without the idle hold | 70% | 73% | 67% | 60% | 83% |
| tone maps learned at the game's rpm (before) | 67% | 70% | 63% | 56% | 81% |
| no tone maps | 64% | 67% | 60% | 52% | 79% |
| no curves | 45% | 47% | 43% | 35% | 59% |
| curve from all the car's recordings (flattering) | 70% | 73% | 67% | 60% | 83% |

From 66% when the curve was learned only where the game's rpm held within 3% for 0.3 s: the keyboard
throttle's holds wobble more at low revs (±150 rpm is 7% at 2,000), and most curves had no point
between idle and 5,500 rpm, the line from an idle point (often misread on one camera) standing in.
Now a moment counts when the revs move less than 50% a second (the delay is measured to ~10 ms).
The curve is then nearly all it can be (68% with the car's own recordings in it). Best: Fiesta R2
96/93% (chase-far/cockpit), Evo VI, Delta S4, OMSE Lite, WRX STI RX and NR4 around 90; worst: Impreza
1995 17/20, Camaro GT4.R 33/13, Stratos 27/42, Polo GTI R5 47/24, Mustang GT4 56/35.

What the worst cars do wrong (each steady moment's reading ÷ the game's rpm): rarely ½ or ×2, mostly a
neighbouring order of the engine cycle (×7/8, ×9/8, ×3/4 on the V8s; ×1.5 at the Camaro's idle, where
both detectors agree), and mostly below 4,000 rpm, where the tones are a few Hz apart. Tried and left
(measured here, no change kept):

- The tone map offered the neighbouring orders (the pitch as order N ± 1, 2 or 4 of the cycle): 63-66%
  against 66% (25 recordings down 5 points or more, 4 up), also when taken only where the map is
  sure of them (65-67%). The car's levels shifted by one order fit about as well: the maps (8 rpm
  bands, 16 orders) referee a few candidates, they do not tell neighbours apart.
- The tone map as a detector (the rpm on a 1% grid whose levels fit the car best): worse on every car
  tried but the Camaro (38% against 18%): E30 40% against 89%.
- Longer windows: the gyroball's FFT at 16,384 (341 ms) 56%; the pitch detector's longest windows ×1.5
  65%. (The tone maps were learned on 8,192: the first is not quite fair to it, but it fell below
  4,000 rpm too.)
- Bands where the car's recordings disagree by more than 5-12% left out of its curve: no change.

**The idle hold: 70% → 72%** (14 recordings up 5 points or more, none down). An idle's sound is
uneven: the readings of the Alpine A110's scatter from 0.8 to 1.0 × its 1,600 rpm (neither detector
right a sixth of the time there), so the tach wandered and the car was never seen standing. The idle
itself is known: the game's, set with the car. When a car is picked or recognised and 80% of the
readings of the last 0.6 s lie within 0.6 to 1.25 × its idle, the rpm is the idle
(`pipeline.atIdle`, `cfg.idleHold`); the first reading above the band ends it, so the revs going up
are read as before, at once. Windows of 0.6 to 1 s, shares of 0.6 to 0.8 and bands up to 0.5–1.35 ×
all score within a point; 1.5 s a point less. The clips are unchanged (92%: their reference is read
from the sound, and they rarely idle). On the pulls (below): 64% → 69%, 17 up, none down.

**Under load: the pulls.** The 52 pulls (drive-all `--pull`: from standing through every gear on
full throttle) scored the same way with the maps and curves of the car's rev holds
(`eval-recordings -- --pulls`): right **69%** of the steady moments (64% without the idle hold;
below 4,000 rpm 67%, above 78%), against 75% for the same camera's rev holds. The rev holds are in
neutral, with no load: the sound under load is close to theirs, and what the pulls add most is idle
(half their steady moments) and the low revs after the start. Worst: Impreza 1995 (7%), Alpine A110,
Fiesta RX Mk8, Metro 6R4. Learning the maps and curves with the pulls as well gains nothing
on the rev holds (72%, cockpit 69% → 68%); the pulls then read 73%, but flattered (each car has two or
three pulls, scored with another's maps): `learn-cars` leaves the pulls out. It measures the curves
with the idle hold off: with it on, the curves said the sound was at the rpm at idle (the hold puts
the idle there), and a relearn fell to 69% on the rev holds and 64% on the pulls.

**Tone maps at the sound's rpm: 67% → 70%.** The maps learned from recordings were learned at the
game's rpm, but the pipeline looks them up at the sound's (the combined rpm, before the curve). A car
whose sound is 30% above its rpm (the Impreza 1995 at idle; the Stratos 20% around 2,500) has its
firing tone at order 5.2 of the game's rpm, not 4, and a map's tone may sit only 3% from its place:
those maps learned the levels between the tones. Even the E30 (sound 0.88 × rpm near the limiter) had
its firing tone at order 3.5. Now learn-cars learns each recording's map at the game's rpm, measures
the curve with it, learns the map again at the sound's rpm through that curve, each moment fitted
to its firing tones within ±6% (`fitTones`: the curve is not right to 3% everywhere), and measures the
curve with the new map. 25 recordings up 5 points or more, 4 down (Fiesta R5 MKII chase-far 53 →
29%, Speedcar Xtrem chase-far 62 → 48%); 205 T16 Evo 2 85/69 → 99/98%, Polo GTI R5 45/28 → 61/59%,
205 GTI chase-far 72 → 94%, Space Star R5 cockpit 45 → 64%. The clips read the same (eval-rpm 92%,
split 91%). How it is
anchored matters: on the curve measured without a map (it carries the detectors' slips: the Fiesta
R5's cockpit 1.14 at 2,000 rpm, 0.92 at 4,500, where the sound is at its rpm), the Fiesta R5 fell to
18% (from 69%); on the fresh curve it reads 75/65%. Keeping the first map where the curve moved more
than 5% scored 69%. Single recordings move 20-30 points between such variants, both ways: on some
cars the maps are fragile.

**The car list's `scale`.** The page doubles the Stratos's and both Metro 6R4s' readings (`"scale": 2`:
their loudest tone is half the firing tone), but eval-recording(s), tune and learn-cars did not: the
Stratos's curves were learned from half readings, and it was scored as the page never reads it. Now
they take it from the list, as the page: Stratos 24/43 → 56/47% (then 57/46 with the maps above),
Metro 6R4 63/64 → 59/58% (its scale was set on the clips, before tone maps; left).

**The worst three, one by one.** Counted otherwise (the curves relearned for each count): the Impreza
reads best as the four it is (as a two 20/8%); the Camaro as a twelve 32/19% against 20/15% as an
eight, the same as reading it at ⅔ (24/19%), and still 12% above 4,000 rpm: left an eight. Longer
recordings of the three (`drive-all --long`, Tier B: a hold every 250 rpm for 3 s, sweeps of 20 s,
2 minutes a camera) change nothing with today's maps, nor with finer ones learned from them (500 and
250 rpm bands: level or worse, Stratos cockpit 46 → 24%), nor the map alone as a detector (Camaro 29-34%,
Impreza 2-8%). The Impreza's loudest tones, hold by hold: at orders 4.9-5.4 of the cycle at the game's
rpm up to 3,250 rpm, 4.4-4.6 around 5,000, and their halves and doubles, the loudest jumping between
them from one hold to the next: a sound 1.1-1.3 × its rpm (its curve) whose firing tone is often not
the loudest.

### Many settings at once (`npm run tune`)

`tools/tune.js` runs a grid of settings in parallel (one job per setting and car, on every core but
one), scored as eval-recordings. A setting that changes the tone maps' `TONES` relearns the car's two
maps for it (the same as learn-cars: today's settings relearned score exactly as the stored maps).
`--grid tones|rule|path`, or a JSON file of settings; results in `recordings/tune-<grid>.json`. 35
settings × 52 cars take 14 minutes.

- **Tone maps** (21 settings): finer is worse. 1,000 rpm bands 65-67%, 750 rpm 65-66%, 500 rpm
  63-64%, 24 orders 65-66%, against 67%: a 35-second recording has too few spectra per band for
  them. Tolerance 4.5% 67% (8 up, 4 down), the floors and `minFrames` level or worse.
- **The tone rule** (`margin`, `sure`, `fits`: 27 combinations): none better; `fits` 5 64-65%.
- **`firingMargin`** (a multiple of the pitch taken for the firing tone if this many dB louder): 6 →
  68% (4 up, none down), 10 → 68% (8 up, none down), off 68% (11 up, 4 down). On the clips 10 costs a
  point (91% against 92%, split 90% against 91%; the steady revs the same, the moving ones 1 point
  lower): left at 3.
- **The path** (19 settings): its costs level or worse. Read 80 ms back (`look`) instead of 30:
  70% (8 up, none down; below 4,000 rpm 59%, above 83%; under 50%: 14 recordings, not 17), 50 ms 68%,
  0 ms 64%: the gyroball's readings are 85 ms old when they arrive, and the later the path is read,
  the more of them it has. The benchmark measures each recording's delay and scores the steady revs,
  so it does not see the 50 ms more lag that costs the tach. Left at 30 ms: no lag is added for
  accuracy.

The Impreza 1995 (flat four) is its own case: the pitch detector finds nothing most of the time, the
gyroball reads ×1.6-1.9 at idle and scatters above. What would help these cars is a finer model of
each car's sound than the tone map (narrower rpm bands, more orders), learned from these recordings.

## The game's own limits

The game sends each car's idle rpm, max rpm and number of gears in its telemetry. Two community
projects that log that telemetry keep a table of them for every car: dr2_logger (Philipp Erler, MIT
licence) and dirt-rally-time-recorder. They agree on every car both list, and all 82 cars of the
clips are in the first. They are now in `samples/dr2-cars.json` (`idle`, `redline`, `gears`), with
the source.

**The unit.** The tables hold the raw values, and they are radians per second, not rpm / 10 as is
often said (and as this project assumed): 994.84 is exactly 9,500 rpm, 188.50 exactly 1,800, and
almost every car comes out at a round number that way. The clips agree: on 15 cars the highest
revs the reference hears are within 1.5% of the max rpm read as radians per second (Peugeot 205
GTI 1.01, Porsche 911 SC RS 1.01, Peugeot 208 R2 1.01, BMW M2 1.04, Škoda Fabia Rally 1.00…); read
as rpm / 10 they would all sit at 0.955. The packet code, the recorder (`npm run record`), `npm run
listen` and the packets to SimHub now use radians per second: a recording's truth would otherwise
have been 4.7% high, close to the 6% that counts as right, and its tone maps learned at the wrong
tones.

**The redline is not always the limiter.** On most cars the clips top out at or below the game's
max rpm, but some rev past it: the hand-traced DS 21 holds its limiter at 7,100 rpm against a max of
6,000, the Lancia Fulvia HF reaches 1.17 × its max, the SEAT Ibiza RX 1.13, the MG Metro 6R4 RX
1.10. The max rpm is where the game's tach turns red and its shift lights end, so that is what it is
used for here. Two cars read far above it, the Ford Sierra Cosworth RS500 (1.34) and the Subaru WRX
STI RX (1.65): too far for a limiter. They were the reference's fault, and the next section says how
it was found and corrected.

### The reference checked against the redline

On both cars the reference reads some stretches at order 2 (once per turn of the crank) where the
stretches around them read order 4 (the firing tone of a four): the same tone read at half its
order, so twice the revs, up to 12,400 rpm. The reference now takes the car's redline and refuses
an order that would put a stretch's upper revs (its 90th percentile) above 1.25 × it; such a stretch
takes a multiple of its order instead, the firing order first. 1.25 leaves room for the cars that do
rev past their redline (1.19 × at most: the DS 21, whose hand-traced reference does not change).
Without a redline the reference is exactly as before, on all 80 clips.

A change to the reference changes the truth everything is scored against, so it was judged by the
detectors with no tone maps (those are learned from the reference): on every moment where the two
references disagree, which one do they side with?

| | moments | the detectors side with the old reference | with the new one |
|---|---|---|---|
| scored by both, and they disagree (Sierra RS500, Subaru WRX STI RX) | 4 s | 0 | 600 |
| scored only by the new one: stretches the old one gave up on | 101 s | | agree with 86% of it (about their usual 90%) |

The first version took a multiple even where only the general ceiling (10,500 rpm) ruled an order
out, and tried the multiples of the order read before the cylinder count's own orders. The same
test caught both: the MG Metro 6R4 RX, which does rev past 10,500, was halved (the detectors agreed
with 2% of it), and the Aston Martin's V8 took order 4 instead of 8 (0%). What is left below the
usual agreement: Citroën C4 Rally (59%, the detectors late in a fast sweep), SEAT Ibiza RX (64%, the
detectors on half the revs at its limiter, as on the DS 21), Porsche 911 SC RS (68%, 2 s).

Scored on the corrected reference (the detectors themselves unchanged, the tone maps relearned):
Ford Sierra Cosworth RS500 83% → 98%, Peugeot 206 Rally 39% → 79%, Subaru WRX STI RX 78% → 86%, and
the 80 cars 92% with the tone maps (96% steady, 73% moving), 91% without, on 101 s more of the
clips. Shifts: 361 of 423 clean shifts found (85%; the corrected reference finds 60 more), 8% of the
reported ones false (was 7%), ratio off by 3.2%. Cylinder count unchanged (72 of 80).
Still open: the 206's and the 037's stretches at order 8 (1,500 to 3,300 rpm), where the detectors
read twice the revs 12–13% of the time. Both readings are plausible against the redline and the
idle, so nothing says which is right; a recording with telemetry will.

**For the page: yes.** Picking a car (or having it recognised) now sets the game's idle, redline and
gear count, unless you set your own: the tach's red zone and dial, the shift lights and SimHub's
max rpm match the game; the gear count stops at the car's top gear (the Ford Escort RS Cosworth has
7); and the standstill that makes the gear sure is judged against the car's real idle (on the 80
clips that changes nothing: the car is seen standing on the same 34).

**For detection: no, and it showed a fault.** Two uses were measured on the 80 cars:

- *Refusing rpm above the limit.* Wrong readings above 1.25 × the max rpm are 357 moments in
  260,578 (0.14% of the time, 1.9% of the wrong ones); lower, the cars that rev past their max are
  read right there. Not built.
- *Searching only the car's range* (0.7 × idle to 1.15 × redline, as the page did with whatever was
  set). On average nothing changes (92% either way), and some cars lose a lot: the DS 21's limiter
  falls outside it (93% → 87% on its clip, 94% → 71% on the hand-traced one), and a high idle cuts
  off the low tones of the Ford Mustang GT4 (86% → 73%: pitch-detection 69% → 2%) and the Subaru
  Legacy RS (84% → 80%).

The second showed what the page had been doing all along. The evaluations ran every car with a
redline of 9,000, but the page's default is 7,500, so in the page the search stopped at 8,625 rpm:

| page's default idle and redline (900, 7,500) | rpm right, evaluation's 800 and 9,000 | in the page |
|---|---|---|
| Ford Escort Mk II | 91% | 59% |
| Renault Clio R.S. S1600 | 98% | 86% |
| Opel Corsa Super 1600 | 95% | 86% |
| Peugeot 306 Maxi | 95% | 86% |
| SEAT Ibiza Kitcar | 96% | 89% |
| Volkswagen Golf Kitcar | 87% | 82% |
| all 80 cars | 92% | 91% |

The detectors now search at least 560 to 10,350 rpm (the evaluations' range), widened when a car's
settings go beyond it, whatever idle and redline are set to. `npm run eval-rpm -- --revs game` and
`npm run eval-shifts -- --revs game` run each car with the game's values, as the page sets them:

| each car with the game's idle, redline and gears | rpm right | steady | moving | clean shifts found | false | car seen standing |
|---|---|---|---|---|---|---|
| before (800 and 9,000 for all) | 92% | 96% | 72% | 309 of 363 | 7% | 34 clips |
| now | 92% | 96% | 72% | 309 of 363 | 7% | 34 clips |

No car moves by 2 points or more, the cylinder count is unchanged (72 of 80) and so is the
simulator. What changed is the page, where the settings are rarely left at 9,000: the cars of the
table above are now read as in the evaluations.

## What a stage adds: a voice and the road

Everything above is measured on the engine alone. On a stage a co-driver calls the notes over it
and the road hisses under it, and there is no recording of that with a truth to score against. So
both are made (`tools/lib/mix.js`: a voice at 95 to 180 Hz with harmonics and formants, speaking 42%
of the time; noise that is strongest below 2 kHz, with gravel hits) and mixed into the 80 clean
clips, whose reference stays the truth:

```sh
npm run eval-rpm -- --mix speech:-6,road:-10
npm run eval-shifts -- --mix speech:-6,road:-10
```

Levels are against the engine: the clip's loudness as a whole for the voice (a co-driver does not
speak softer when the engine idles), the engine's loudness of the moment for the road (a standing
car makes no road noise).

| mixed into the 80 clips | combined rpm right | steady | moving | pitch-detection | gyroball | clean shifts found | reported shifts false | car seen standing |
|---|---|---|---|---|---|---|---|---|
| nothing | 92% | 96% | 72% | 84% | 75% | 309 of 363 (85%) | 7% | 34 clips |
| road, 10 dB under the engine | 90% | 95% | 66% | 79% | 76% | 299 (82%) | 8% | 38 |
| voice, 10 dB under | 90% | 94% | 68% | 81% | 75% | 288 (79%) | 9% | 30 |
| voice 6 dB under and road 10 dB under | 86% | 91% | 59% | 75% | 75% | 259 (71%) | 13% | 29 |
| voice as loud as the engine | 81% | 86% | 59% | 73% | 70% | 221 (61%) | 21% | 24 |
| road as loud as the engine | 76% | 84% | 35% | 19% | 71% | not run | | |

What it says:

- **Up to 10 dB under the engine, either sound costs 2 points of rpm** and a few shifts. The
  detectors are not fragile.
- **The voice is what hurts the gear.** A voice's pitch sits where a four-cylinder's firing tone is
  between 2,900 and 5,400 rpm, and it is as periodic as an engine: for the length of a syllable the
  rpm follows it. With the voice as loud as the engine a quarter of the shifts are lost and one
  reported shift in five is false, three times as many as without. If the gear matters more than
  hearing the notes at full volume, the game's speech volume is the setting to lower.
- **Noise takes pitch-detection, not gyroball.** With the road as loud as the engine,
  pitch-detection is right 19% of the time and gyroball 71%, almost what it is on the clean clips:
  a comb over a 170 ms spectrum does not mind broadband noise, a period search over a few cycles
  does. The combined rpm keeps 76%, more than either. This is the best argument so far for running
  both.
- **Giving gyroball more say against the voice was tried** (its weight on the path from 0.8 to 0.9
  and 1): nothing moved, on 18 cars. During a syllable gyroball is on the voice too. Telling a
  voice from an engine needs more than the path; it is not built.

These are stand-ins. The numbers say how the detectors degrade and what to protect them from, not
what a real stage scores: that takes a recording with the game's telemetry (`npm run record`).

One fault was found on the way and removed. For a short while the gear counted as sure once the
count had reached the top gear, without the car having been seen standing. With the voice as loud
as the engine, false shifts took the count there on 41 of the 80 clips. Sure now means seen
standing, nothing else.

## Car recognition

With **car → Auto · recognise**, the page names the car from its sound and uses that car's cylinder
count, idle and redline. It needs each car's sound learned first:

```sh
npm run fetch-dr2 -- --source dr2.wav --offset auto   # the 82 clips (see above)
npm run learn-cars                                     # → samples/dr2/car-profiles.json; then reload the page
npm run eval-cars                                      # how well it tells the clips apart → samples/dr2/results-cars.md
npm run learn-cars -- --file ~/Downloads/audio-rpm-car20-….wav   # add a recording of your own driving of car 20
npm run eval-cars -- --file some-recording.wav         # what is recognised in a recording, second by second
```

**On the drive-all recordings** (the 52 cars of the game, chase-far and cockpit), each recognised with
its car's parts from that camera left out (so from the clip and the other camera; every other car
from all of its recordings): car right 79 of 104, wrong 14, not named 11; cylinder count right 101,
wrong 2; named after 5.2 s (median). The wrong ones are mostly pairs that share a sound: Fiesta
Rallycross Mk7 → Mk8 (both cameras), WRX STI NR4 ↔ RX (all four), Adam R2 ↔ 208 R2, Corsa S1600 ↔
Polo S1600. A camera the car was not learned on is the harder case, as in the page when only one
recording of a car exists.

**How.** Shazam-style fingerprints match one exact recording, and a car in a game never plays the same
sound twice. What a car keeps is its tone at each engine speed and load. A profile is up to 32 typical
"snapshots" of the car's sound per recording: the level of 20 third-octave bands from 80 Hz to 8 kHz,
whatever the volume (`public/detectors/car-id.js`). Ten times a second the live sound's snapshot is
compared with every car's; the evidence adds up over about 6 seconds, against an "unknown sound"
option that wins when the sound is far from every car. Nothing in it uses the rpm or the cylinder
detection, so it can give them the cylinder count.

**What it does with the answer.** Cars that sound alike split the evidence, so no car is named, but if
they share a cylinder count (they usually do) the count is still used. In Auto cylinder mode a
recognised count replaces the one counted from the engine-cycle tones; a count you pick by hand is
never overridden. A named car stays until another car is named: silence or other sounds don't erase it.

**How good.** Measured on simulated cars only: 82 engines with the real cars' cylinder counts, each
given its own tone, two pairs made to sound identical, learned from a 40 s drive (idle, then pulls to
the redline) and recognised on 12 s of rally-style driving it was not learned from.

| simulated cars | result |
|---|---|
| car named, right | 78 of 82 |
| car named, wrong | 0 |
| not named (the two identical-sounding pairs) | 4, cylinder count still right |
| cylinder count | 80 of 80 right, known 2.8 s after the sound starts |
| a sound unlike every car (V12 with another tone) | left unrecognised |

Real game audio has not been measured: `npm run eval-cars` does it on your clips. Two things to expect.
The clips come from one video with its own camera and mix, so profiles learned from it may be far from
your in-game sound: add recordings of your own driving with `learn-cars -- --file`. And a sound that
resembles a learned car can be taken for it (`unknown: 6` in `CAR_ID` sets how far is too far; 8 of 30
simulated engines with no profile but a tone of the same kind were matched to some car), so use
Auto · recognise for DiRT Rally 2.0 only.

## Reading the HUD

The game draws an instrument cluster in the lower right corner (OSD Settings → Instrument Cluster):
a white arc filling a ring clockwise from 0 at the lower left (225°) to the dial's top at the lower
right (−45°), the gear as one large digit, the speed as three digits (leading zeros greyed).
`public/detectors/hud.js` reads it from a picture; `public/hud-worker.js` from the page's video;
`npm run hud` learns and measures it on recordings with the HUD's frames (`drive-all -- --pull
--frames`: the game's window recorded at 30 frames a second with the sound and the telemetry,
`tools/mac/frames.swift`; docs/automation.md).

**The dial.** Its place is found once from the white pixels near a ring (a circle fitted to them, a
few times over). Every car has the same cluster: fitted car by car, the centres fall within 6 px of
their median and the radii between 112 and 119 px; the reader uses the median for all (one car's own
fit, a few pixels off, was enough to put the speed's digits half out of their boxes: speed right 4%
with each car's own fit). The arc is followed along the ring from 0, a quarter of a degree at a time
(about 9 rpm), until it stops. Its top is 8,000, 10,000 or 16,000 rpm, the next above the car's
redline, on all 52 cars (a redline under 8,000: 8,000; 8,000 to 9,500: 10,000; the Speedcar's 15,265:
16,000). **The game smooths it:** the arc is the rpm through a first-order lag of about 100 ms (a
needle's inertia), so as shown it is 100 ms behind the game; the reader undoes it (the arc plus 100 ms
× its slope since the frame before, nothing from later frames) and is then 35 ms behind.

**The digits.** Each digit's box (placed relative to the dial's centre and radius) is sampled on a 10 ×
16 grid, made zero-mean and unit-norm (a greyed zero matches a white one), and matched to templates by
correlation. The templates are the mean of the moments whose digit is known from the telemetry: the
gear where it is the same 0.4 s before and 0.1 s after; the speed where the number shown is the same
whichever its delay. The speed has templates per position (the hundreds' zero is greyed, and a bright
zero in the units, learned together with it, looked more like an eight). **The speed is the driven
wheels'**, not the car's: a gearbox speedometer (the E30 at full throttle on gravel: 103 on the HUD,
104 at the rear wheels, 84 for the car), as the HUD shows it smoothed like the arc (100 ms, then 30 ms
late), and cut, not rounded.

**Measured** on the 52 cars' pulls (from standing through every gear on full throttle, DirtFish), each
car's digits read with the templates of the 51 others (`npm run hud`, `recordings/hud-results.md`):

| | |
|---|---|
| rpm as the arc shows it | 100 ms behind the game, median error 5 rpm |
| rpm unsmoothed | 35 ms behind, median error 7 rpm (12 rpm at each moment, the delay included) |
| rpm right within 6% at each moment, delay included (`npm run hud -- --sound`) | **89%** (the sound on the same pulls: 49%; the dial where it is read, the sound where not: 90%) |
| gear | right 99% of the moments it is steady |
| speed | the number shown 78%, within 1.5 km/h 95% |

The sound's 49% is low because a pull's revs move all the time and the sound reaches the page 110 ms
after the game (CrossOver and BlackHole on this Mac); the HUD is 75 ms ahead of it. Where both are
there, the HUD's rpm, gear and speed go to SimHub (server.js, while a reading is under 250 ms old) and
the sound's otherwise.

**Inside the car** the cluster is drawn over the car's own dashboard or bonnet. Six cars (E30, Fiesta
R5, Mini Cooper S, Stratos, Camaro GT4.R, Speedcar) pulled on the cockpit, helmet, dash and bonnet
cameras, read with the chase-far pulls' templates (the other cars') and the car's scale: the same as
outside. Gear right 100% on all 24; speed within 1.5 km/h 88–99% (the Camaro lowest); rpm unsmoothed
25–40 ms behind, median error 3–31 rpm; right at each moment 82–92% (the Speedcar, 16,000 rpm dial,
lowest), read on 99–100% of the frames. The bonnet camera needed one change: on the white E30 and
Fiesta the bonnet touches the ring just before 0, and the arc's edge leaves 2° unlit after it, which
the reader took for the arc's end (the rpm read 0 on 79% of the E30's frames): a gap is now allowed in
the arc's first 5° (`HUD.startGap`).

Not measured yet: real driving (stages: scenery and light behind the cluster), and a capture card's picture (a 16:9 frame without a window's title
bar: the dial at the same place relative to the picture's corner and height, to be checked; the
reader looks for it again when it loses it).

## What the detector comparison found

- **Original gyroball fails on engines.** Engines produce half-order tones, so the candidate at half
  the firing frequency explains almost the same peaks and often wins (73% octave-low readings on a
  V8). The **engine-tuned** variant adds an octave check, analyses enough spectrum for 8 harmonics at
  redline, and rejects readings without a fundamental.
- **Gyroball needs long windows at idle.** With 8192 samples (5.9 Hz bins), a 4-cylinder idling at
  30 Hz reads about 25% low; 16384 fixes idle but smears fast revs.
- **pitch-detection is better here:** accurate from idle to redline on 4, 6 and 8 cylinders, at a
  fraction of the lag. YIN is the default. McLeod needed its peak-picking constant lowered from 0.9
  to 0.8 (within the range its paper allows) to stop octave errors on 6 and 8 cylinders. HPS is
  weak at idle.

The simulated engine is a simple harmonic model. Real game audio (exhaust, turbo, gravel,
co-driver) will be harder, so treat these numbers as a ranking, not a promise.
