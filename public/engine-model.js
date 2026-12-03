// Shared engine-sound model: used by the in-browser simulator (engine-sim.js)
// and by the test WAV generator (tools/make-test-wav.js). Pure functions, no DOM.

// Supported cylinder counts (4-stroke engines).
export const CYLINDERS = [4, 5, 6, 8, 10, 12];
// Every car in DiRT Rally 2.0 has one of these: mostly 4, the Audi quattro S1 E2 5, the Metro 6R4,
// Stratos, 911s, M1/M2 and 240Z 6, the Rally GT V8s (Vantage, Camaro, Mustang) 8.
export const RALLY_CYLINDERS = [4, 5, 6, 8];
// A car's count in the car list is its sound's: these, and 3 (the Ford Fiesta R2, a four whose sound
// fires as a three). Auto-detection does not try 3 (it would be told from a 6 only by a hair).
export const CAR_CYLINDERS = [3, ...CYLINDERS];

// Strong tones: the firing frequency and its harmonics, as [multiple of the firing frequency, amplitude].
const FIRING = [[1, 1], [2, 0.6], [3, 0.4], [4, 0.25], [5, 0.15], [6, 0.08]];

/**
 * Partials of an N-cylinder engine as [multiple of the firing frequency, amplitude].
 *
 * A real engine repeats exactly once per engine cycle (two crank turns), not once per firing:
 * every cylinder fires a little differently. So besides the firing harmonics there are faint
 * "cycle orders" at every multiple of the cycle frequency (rpm / 120), i.e. at k/N of the firing
 * frequency. Their spacing is what reveals the cylinder count. `cycleLevel` sets their strength
 * (0.06 ≈ −24 dB below the firing tone; 0 = a perfectly regular engine).
 * Even-cylinder engines also get a stronger half order (k = N/2, 3N/2), which is what makes
 * octave errors show up in testing.
 */
export function enginePartials(cylinders = 4, { cycleLevel = 0.06 } = {}) {
  const N = cylinders;
  const out = FIRING.map(([m, a]) => [m, a]);
  if (cycleLevel > 0) {
    for (let k = 1; k < 6 * N; k++) {
      if (k % N === 0) continue;
      // deterministic per-order amplitude in [0.4, 1] × level, slowly decaying with order
      const h = Math.sin(k * 12.9898 + N * 78.233) * 43758.5453;
      const w = 0.4 + 0.6 * (h - Math.floor(h));
      out.push([k / N, cycleLevel * w * Math.exp(-k / (8 * N))]);
    }
  }
  if (N % 2 === 0) {
    for (const [m, a] of [[0.5, 0.25], [1.5, 0.12]]) {
      const p = out.find(x => Math.abs(x[0] - m) < 1e-9);
      if (p) p[1] = Math.max(p[1], a); else out.push([m, a]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Firing frequency of a 4-stroke engine: each cylinder fires once every 2 crank turns. */
export function firingHz(rpm, cylinders) {
  return (rpm / 60) * (cylinders / 2);
}

/** Inverse: detected firing frequency → rpm. */
export function rpmFromFiringHz(hz, cylinders) {
  return (hz * 60 * 2) / cylinders;
}

/**
 * Piecewise-linear rpm schedule (loops): idle, four pulls to redline with gear-shift drops,
 * lift off, back to idle. Returns [[seconds, rpm], ...].
 */
export function makeSchedule({ idleRpm = 900, redline = 7500 } = {}) {
  const top = redline * 0.97;
  const afterShift = redline * 0.62;
  const pts = [[0, idleRpm], [2, idleRpm], [2.3, redline * 0.4]];
  let t = 2.3;
  for (let gear = 0; gear < 4; gear++) {
    t += 1.6 + gear * 0.7;
    pts.push([t, top]);
    if (gear < 3) {
      t += 0.15;
      pts.push([t, afterShift]);
    }
  }
  t += 0.5; pts.push([t, redline * 0.5]);
  t += 1.5; pts.push([t, idleRpm]);
  t += 1.5; pts.push([t, idleRpm]);
  return pts;
}

/** Rally-like schedule with no steady moment at all: pulls, shifts and lifts, never idle. */
export function makeNoIdleSchedule({ redline = 7500 } = {}) {
  const top = redline * 0.97, shift = redline * 0.62;
  return [[0, 2500], [1.6, top], [1.75, shift], [3.6, top], [3.75, shift], [6, top], [6.15, shift],
    [8.4, redline * 0.9], [9, redline * 0.45], [9.6, redline * 0.55], [10.6, 2500]];
}

// Gearbox of the simulated stage drive: engine revs per unit of road speed, gears 1–5.
// An upshift from gear g multiplies the revs by STAGE_RATIOS[g] / STAGE_RATIOS[g − 1] (0.69 … 0.83).
export const STAGE_RATIOS = [3.2, 2.2, 1.65, 1.3, 1.08];

/**
 * A stage with a gearbox, for testing shift and gear detection: standing start, up through the
 * gears to 5th, braking with downshifts to 2nd, up to 4th, down to 1st, stop. Points are
 * [seconds, rpm, gear]; shifts take 0.1 s (up) and 0.08 s (down).
 */
export function makeStageSchedule({ idleRpm = 900, redline = 7500 } = {}) {
  const top = redline * 0.96, pts = [[0, idleRpm, 1]];
  let t = 0, rpm = idleRpm, gear = 1;
  const add = (dt, r, g = gear) => { t += dt; rpm = r; gear = g; pts.push([t, rpm, gear]); };
  const pull = (to = top) => add(0.9 + 0.5 * gear, to);
  const up = () => add(0.1, (rpm * STAGE_RATIOS[gear]) / STAGE_RATIOS[gear - 1], gear + 1);
  const brake = () => add(0.6, redline * 0.6);
  const down = () => add(0.08, (rpm * STAGE_RATIOS[gear - 2]) / STAGE_RATIOS[gear - 1], gear - 1);
  add(1.5, idleRpm);         // on the start line
  add(0.3, redline * 0.5);   // launch
  pull(); up(); pull(); up(); pull(); up(); pull(); up(); pull(redline * 0.85); // 1st → 5th
  brake(); down(); brake(); down(); brake(); down(); brake();                   // → 2nd
  pull(); up(); pull(); up(); pull(redline * 0.9);                              // → 4th
  brake(); down(); brake(); down(); brake(); down();                            // → 1st
  add(1.2, idleRpm);         // stop
  add(1.0, idleRpm);
  return pts;
}

/** Gear at time t of a schedule with gears (looping); null for schedules without. */
export function gearAt(schedule, t) {
  const T = scheduleDuration(schedule), u = ((t % T) + T) % T;
  for (const p of schedule) if (u <= p[0]) return p[2] ?? null;
  return schedule[schedule.length - 1][2] ?? null;
}

/** The shifts of one loop of a schedule with gears: [{ t, tEnd, from, to, ratio }]. */
export function shiftsIn(schedule) {
  const out = [];
  for (let i = 1; i < schedule.length; i++) {
    const a = schedule[i - 1], b = schedule[i];
    if (a[2] != null && b[2] !== a[2]) out.push({ t: a[0], tEnd: b[0], from: a[2], to: b[2], ratio: b[1] / a[1] });
  }
  return out;
}

/** Constant rpm schedule, for deterministic tests. */
export function constantSchedule(rpm, seconds = 10) {
  return [[0, rpm], [seconds, rpm]];
}

export function scheduleDuration(schedule) {
  return schedule[schedule.length - 1][0];
}

/**
 * A simulated car's own tone, for testing car recognition: the same engine model, coloured by
 * harmonic strengths, a few resonances (exhaust, intake, body) and its own roughness and noise.
 * Deterministic per seed, so "car 20" always sounds the same.
 */
export function carVoice(seed) {
  let a = (seed * 2654435761) >>> 0;
  const rand = () => { // mulberry32
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo, hi) => lo + (hi - lo) * rand();
  return {
    seed,
    harmonics: FIRING.map(() => 10 ** (between(-8, 8) / 20)),            // per firing harmonic, ±8 dB
    resonances: [0, 1, 2].map(() => ({ f: 150 * 20 ** rand(), q: between(2, 5), db: between(-12, 14) })), // 150 Hz – 3 kHz
    cycleLevel: between(0.03, 0.12),
    noise: between(0.015, 0.05),
  };
}

/** Gain (linear) of a voice's resonances at frequency f. */
export function voiceGain(voice, f) {
  let db = 0;
  for (const r of voice.resonances) { const x = (f - r.f) / (r.f / (2 * r.q)); db += r.db / (1 + x * x); }
  return 10 ** (db / 20);
}

/**
 * Render the engine sound for a schedule (mono Float32Array). Deterministic noise (`seed`).
 * Used by the WAV generator and the offline benchmark. `voice` (carVoice) gives the engine a
 * car's own tone.
 */
export function synthesize(schedule, { fs = 48000, seconds, cylinders = 4, gain = 0.15, noise, cycleLevel, voice = null, seed = 1 } = {}) {
  noise ??= voice ? voice.noise : 0.03;
  cycleLevel ??= voice ? voice.cycleLevel : 0.06;
  const n = Math.floor(seconds * fs);
  const out = new Float32Array(n);
  const PARTIALS = enginePartials(cylinders, { cycleLevel });
  if (voice) for (const p of PARTIALS) { const h = FIRING.findIndex(([m]) => m === p[0]); if (h >= 0) p[1] *= voice.harmonics[h]; }
  const phases = new Float64Array(PARTIALS.length);
  const amps = Float64Array.from(PARTIALS, p => p[1]);
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const f = firingHz(rpmAt(schedule, i / fs), cylinders);
    if (voice && i % 32 === 0) for (let k = 0; k < PARTIALS.length; k++) amps[k] = PARTIALS[k][1] * voiceGain(voice, PARTIALS[k][0] * f);
    let s = 0;
    for (let k = 0; k < PARTIALS.length; k++) {
      const fk = PARTIALS[k][0] * f;
      phases[k] += (2 * Math.PI * fk) / fs;
      if (fk < fs * 0.45) s += amps[k] * Math.sin(phases[k]);
    }
    out[i] = s * gain + rand() * noise;
  }
  return out;
}

/** rpm at time t (seconds), looping over the schedule. */
export function rpmAt(schedule, t) {
  const T = scheduleDuration(schedule);
  const u = ((t % T) + T) % T;
  for (let i = 1; i < schedule.length; i++) {
    const [t1, r1] = schedule[i];
    if (u <= t1) {
      const [t0, r0] = schedule[i - 1];
      return t1 === t0 ? r1 : r0 + ((r1 - r0) * (u - t0)) / (t1 - t0);
    }
  }
  return schedule[schedule.length - 1][1];
}
