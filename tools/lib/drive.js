// Driving the game from its telemetry: the logic of the probes (npm run probe) and, later, of the
// automated recordings (docs/automation.md). Keys and telemetry are passed in, so that this runs
// against the real game on the Mac (tools/lib/mac.js) and against a simulated one in the tests.
import { createSocket } from 'node:dgram';
import { parseDr2Packet } from '../../src/dr2-packet.js';

/** macOS virtual key codes of the keys the game may be bound to. */
export const KEYCODES = {
  A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9, B: 11, Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17,
  O: 31, U: 32, I: 34, P: 35, L: 37, J: 38, K: 40, N: 45, M: 46,
  Return: 36, Tab: 48, Space: 49, Escape: 53, LeftShift: 56, LeftOption: 58, LeftControl: 59, RightShift: 60,
  Left: 123, Right: 124, Down: 125, Up: 126,
  Comma: 43, Period: 47, Slash: 44, Semicolon: 41, Quote: 39, LeftBracket: 33, RightBracket: 30,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
};

/**
 * Keys to try for each control, most likely first. The game's own keyboard defaults are not known
 * here: `findBindings` presses them one by one and keeps the one the telemetry answers to.
 */
export const CANDIDATES = {
  throttle: ['Up', 'W', 'Q'],
  brake: ['Down', 'S', 'W'],
  steerLeft: ['Left', 'A', 'Comma'],
  steerRight: ['Right', 'D', 'M'],
  gearUp: ['S', 'E', 'A', 'LeftShift'],
  gearDown: ['X', 'Q', 'Z', 'LeftControl'],
};

export const sleep = ms => new Promise(res => setTimeout(res, ms));

/** The game's packets: the newest, the last few seconds, and a callback on each. */
export class Telemetry {
  constructor({ keep = 4 } = {}) { this.keep = keep; this.history = []; this.listeners = new Set(); this.sock = null; }

  /** Listen on a UDP port (the game's: 20777). */
  listen(port = 20777) {
    return new Promise((res, rej) => {
      this.sock = createSocket('udp4');
      this.sock.on('message', msg => { try { this.push(parseDr2Packet(msg)); } catch { /* not a DR2 packet */ } });
      this.sock.on('error', rej);
      this.sock.bind(port, res);
    });
  }

  /** A packet has come (also how the tests feed it). */
  push(p) {
    const w = performance.now() / 1000;
    this.history.push({ w, p });
    while (this.history.length && w - this.history[0].w > this.keep) this.history.shift();
    for (const fn of this.listeners) fn(p, w);
  }

  get latest() { return this.history.at(-1)?.p ?? null; }
  /** Packets of the last `s` seconds. */
  since(s) { const w = performance.now() / 1000 - s; return this.history.filter(h => h.w >= w).map(h => h.p); }
  onPacket(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  close() { this.sock?.close(); this.listeners.clear(); }

  /** Is the game sending, and running (its clock moving)? */
  live() {
    const last = this.since(1);
    return last.length >= 20 && last.at(-1).time > last[0].time;
  }
}

/**
 * Which key does the game answer to, for one control? Presses each candidate in turn and watches the
 * telemetry. `kind`: 'throttle', 'brake' (the pedal's value rises), 'steer' (the wheel turns either
 * way), 'gearUp', 'gearDown' (the gear changes that way after a tap).
 * @returns {Promise<{ key:string, sign?:number } | null>}
 */
export async function findBinding({ keys, tele, kind, candidates, hold = 700, settle = 700, log = () => {}, label = k => k, guard = async () => {} }) {
  for (const key of candidates) {
    await guard();
    for (let i = 0; i < 30 && !tele.live(); i++) await sleep(100); // the game stalls now and then
    if (!tele.live()) throw new Error('the game is not sending, or is paused: it must be in front, on a stage or in Free Roam (DirtFish)');
    if (kind === 'gearUp' || kind === 'gearDown') {
      const before = tele.latest.gear;
      keys.tap(key, 90);
      await sleep(settle);
      const after = tele.latest.gear;
      const moved = kind === 'gearUp' ? after > before : after < before;
      log(`  ${label(key)}: gear ${before} → ${after}${moved ? '  ✓' : ''}`);
      if (moved) return { key };
      continue;
    }
    const field = kind === 'steer' ? 'steer' : kind;
    keys.down(key);
    await sleep(hold);
    const held = tele.since(hold / 2000);
    keys.up(key);
    await sleep(settle);
    // An automatic gearbox reverses on the brake key at a standstill, and the game then reports that
    // key as throttle: a pedal read in reverse says nothing (the key is the brake).
    const reversed = kind !== 'steer' && held.some(p => p.gear < 0);
    if (reversed) {
      log(`  ${label(key)}: the car reversed (automatic gearbox): this is the brake key${kind === 'brake' ? '  ✓' : ''}`);
      if (kind === 'brake') return { key };
      continue;
    }
    const during = held.map(p => p[field]);
    const peak = during.reduce((a, v) => (Math.abs(v) > Math.abs(a) ? v : a), 0);
    const ok = kind === 'steer' ? Math.abs(peak) >= 0.3 : peak >= 0.5;
    log(`  ${label(key)}: ${field} reached ${peak.toFixed(2)}${ok ? '  ✓' : ''}`);
    if (ok) return kind === 'steer' ? { key, sign: Math.sign(peak) } : { key };
  }
  return null;
}

/**
 * Find every control's key. Returns { throttle, brake, steerLeft, steerRight, gearUp, gearDown } (null where none answered).
 * `guard` runs before each key and throws to stop (the game no longer in front); `label` names a key for the log.
 */
export async function findBindings({ keys, tele, candidates = CANDIDATES, log = () => {}, label, guard }) {
  const found = {};
  const taken = () => Object.values(found).filter(Boolean).map(b => b.key);
  for (const [name, kind] of [['throttle', 'throttle'], ['brake', 'brake'], ['steerLeft', 'steer'], ['steerRight', 'steer'], ['gearUp', 'gearUp'], ['gearDown', 'gearDown']]) {
    log(`${name}:`);
    found[name] = await findBinding({ keys, tele, kind, candidates: candidates[name].filter(k => !taken().includes(k)), log, label, guard });
  }
  return found;
}

/** Shift down to neutral (gear 0), standing still. */
export async function toNeutral({ keys, tele, gearDown, tries = 8 }) {
  for (let i = 0; i < tries && tele.latest.gear > 0; i++) { keys.tap(gearDown, 90); await sleep(350); }
  return tele.latest.gear === 0;
}

/**
 * Hold the revs at `target` with an on/off key (a keyboard throttle): press when the revs, carried on
 * by their rate of change for `lead` s, fall below the band, let go when they rise above it.
 * `target` is an rpm, or a function of the seconds since the start (a sweep).
 * `trim`: how far above the target the revs settle (the game's lag on the key, and revs that rise fast
 * and fall slowly: 400-470 rpm on the BMW E30); aimed below by that much, learned on the way (`learn`
 * per second, once the target is first reached) and passed on to the next hold.
 * @returns {Promise<{ target:number|string, mean:number, within3:number, within150:number, sd:number, n:number, trim:number }>}
 *   over the last `judge` share of the hold: mean rpm, share of packets within ±3% and within ±150 rpm
 *   of the target, spread (around the target for a sweep)
 */
// pulse (ms): instead of holding the key down until the revs pass the target, taps of that length,
// one at a time while below it (an engine that revs fast, like the Speedcar Xtrem's, overshoots the
// whole width of a held key)
export async function holdRevs({ keys, tele, throttle, target, seconds = 4, band = 0.01, lead = 0.06, judge = 0.6, trim = 0, learn = 2, pulse = 0 }) {
  const at = typeof target === 'function' ? target : () => target;
  let pressed = false, prev = null, reached = false, lastTap = -Infinity;
  const seen = [], t0 = performance.now() / 1000;
  const stop = tele.onPacket((p, w) => {
    const dt = prev && w > prev.w ? w - prev.w : 0;
    const slope = dt ? (p.rpm - prev.rpm) / dt : 0;
    prev = { w, rpm: p.rpm };
    const T = at(w - t0);
    if (p.rpm >= T) reached = true;
    if (reached) trim = Math.max(-0.2 * T, Math.min(0.2 * T, trim + learn * dt * (p.rpm - T)));
    const aim = T - trim, ahead = p.rpm + slope * lead;
    if (pulse) {
      if (ahead < aim * (1 - band) && w - lastTap > (2 * pulse) / 1000) { keys.tap(throttle, pulse); lastTap = w; }
    } else if (!pressed && ahead < aim * (1 - band)) { keys.down(throttle); pressed = true; }
    else if (pressed && ahead > aim * (1 + band)) { keys.up(throttle); pressed = false; }
    seen.push({ t: w - t0, rpm: p.rpm, T });
  });
  await sleep(seconds * 1000);
  stop();
  if (pressed) keys.up(throttle);
  const late = seen.filter(s => s.t >= seconds * (1 - judge)), n = Math.max(1, late.length);
  const mean = late.reduce((a, s) => a + s.rpm, 0) / n;
  const fixed = typeof target !== 'function';
  const sd = Math.sqrt(late.reduce((a, s) => a + (s.rpm - (fixed ? mean : s.T)) ** 2, 0) / n);
  return {
    target: fixed ? target : 'sweep', mean, sd, n: late.length, trim,
    within3: late.filter(s => Math.abs(s.rpm / s.T - 1) <= 0.03).length / n,
    within150: late.filter(s => Math.abs(s.rpm - s.T) <= 150).length / n,
  };
}

/** A throttle tap of `ms`, then `rest` s off: the highest rpm it reached. */
export async function blip({ keys, tele, throttle, ms, rest = 2.5 }) {
  keys.tap(throttle, ms);
  await sleep(rest * 1000);
  return { ms, peak: Math.max(...tele.since(rest).map(p => p.rpm)) };
}

/** Throttle held `seconds` (into the limiter, in neutral), then `rest` s off. */
export async function limiter({ keys, tele, throttle, seconds = 3, rest = 4 }) {
  keys.down(throttle);
  await sleep(seconds * 1000);
  const held = tele.since(seconds / 2).map(p => p.rpm);
  keys.up(throttle);
  await sleep(rest * 1000);
  return { peak: Math.max(...held), mean: held.reduce((a, b) => a + b, 0) / Math.max(1, held.length) };
}

/**
 * Tier A (docs/automation.md): standing, in neutral, the whole rev range for the sound → rpm curve,
 * in about 35 s: idle, a warm-up hold (learns the trim), a hold every thousand from 2,000 to 90% of the
 * redline one after the other, a sweep down and up, blips, the limiter, idle, then 5 brake presses to
 * show it is over.
 * `scale` shortens every duration (the tests). `long` (Tier B: about 2 minutes): a hold every 250 rpm
 * from just above idle, 3 s each, and sweeps of 20 s, for a finer tone map of a car that needs one.
 * Each step is returned with the game's clock at its start and end (`game_time_s` in the recording's
 * telemetry), and what it reached.
 * @returns {Promise<Array<{ step:string, from:number, to:number }>>}
 */
export async function tierA({ keys, tele, bind, redline, log = () => {}, guard = async () => {}, scale = 1, endSignal = true, lead = 0.06, pulse = 0, long = false }) {
  const throttle = bind.throttle.key, steps = [], S = s => s * scale;
  const run = async (step, fn) => {
    await guard();
    if (!tele.live()) throw new Error('the game is not sending, or is paused');
    const from = tele.latest.time, r = (await fn()) ?? {};
    steps.push({ step, from, to: tele.latest.time, ...r });
    return r;
  };
  if (!(await toNeutral({ keys, tele, gearDown: bind.gearDown.key }))) throw new Error(`could not reach neutral (gear ${tele.latest.gear}): Tier A revs standing, in neutral`);
  // Durations from the first real runs (BMW E30): a new hold settles within 0.3-1 s (steps of a
  // thousand: under 0.5 s), the revs are back at idle 1 s after a 400 ms blip, 1.6 s after the limiter.
  const top = 0.9 * redline, fmt = r => `${Math.round(r.mean)} ± ${Math.round(r.sd)}, within ±150 rpm ${(100 * r.within150).toFixed(0)}%`;
  await run('idle', async () => { await sleep(S(2000)); const r = tele.since(S(1.5)).map(p => p.rpm); return { mean: r.reduce((a, b) => a + b, 0) / Math.max(1, r.length) }; });
  log(`idle ${Math.round(steps.at(-1).mean)} rpm`);
  let trim = 0;
  const hold = async (step, target, seconds, rest = 0) => {
    const r = await run(step, () => holdRevs({ keys, tele, throttle, target, seconds: S(seconds), trim, lead, pulse }));
    trim = r.trim;
    if (rest) await sleep(S(rest * 1000));
    return r;
  };
  await hold('warm-up', 3000, 1.2);
  // one hold straight after the other: each step up is only a thousand
  const every = long ? 250 : 1000, first = long ? Math.max(1500, Math.ceil((steps[0].mean + 300) / every) * every) : 2000, holdS = long ? 3 : 1.5;
  for (let t = first; t <= top; t += every) log(`hold ${t}: ${fmt(await hold(`hold ${t}`, t, holdS))}`);
  const lo = 1500, sweepS = long ? 20 : 5, sweep = S(sweepS);
  log(`sweep down: ${fmt(await hold('sweep down', s => top - (top - lo) * Math.min(1, s / sweep), sweepS))}`);
  log(`sweep up: ${fmt(await hold('sweep up', s => lo + (top - lo) * Math.min(1, s / sweep), sweepS, 1.2))}`);
  for (const ms of [100, 200, 400]) {
    const r = await run(`blip ${ms} ms`, () => blip({ keys, tele, throttle, ms, rest: Math.max(S(1.3), ms / 1000 + 0.5) }));
    log(`blip ${ms} ms: up to ${Math.round(r.peak)} rpm`);
  }
  const lim = await run('limiter', () => limiter({ keys, tele, throttle, seconds: Math.max(1, S(1.5)), rest: S(1.8) }));
  log(`limiter: ${Math.round(lim.mean)} rpm (peak ${Math.round(lim.peak)})`);
  await run('idle', () => sleep(S(1500)));
  // the end, to see in the game: 5 brake presses (the brake lights; the revs do not move in neutral)
  if (endSignal && bind.brake) await run('end signal', async () => { for (let i = 0; i < 5; i++) { keys.tap(bind.brake.key, 300); await sleep(S(600)); } });
  return steps;
}

/**
 * Pull (docs/automation.md): from standing, through every gear on full throttle, straight ahead, for
 * the gear ratios (rpm ÷ the driven wheels' speed, read afterwards from the recording's raw packets) and
 * the sound of the engine under load. Short shifts (at `upAt` × the redline, or after `inGear` s in a
 * gear, once the clutch has been fully in for 0.3 s, at most 5 s: the top gear comes at a modest speed,
 * within DirtFish's open ground), then a coast and the brake
 * to a stop, and neutral. Stops at once (brake, neutral) if the speed falls suddenly: the car hit
 * something.
 * @returns {Promise<Array<{ step:string, from:number, to:number }>>}
 */
export async function pull({ keys, tele, bind, redline, gears, log = () => {}, guard = async () => {}, upAt = 0.6, inGear = 1.2, scale = 1 }) {
  const throttle = bind.throttle.key, steps = [], S = s => s * scale;
  const run = async (step, fn) => {
    await guard();
    if (!tele.live()) throw new Error('the game is not sending, or is paused');
    const from = tele.latest.time, r = (await fn()) ?? {};
    steps.push({ step, from, to: tele.latest.time, ...r });
    return r;
  };
  const stop = async () => {
    keys.up(throttle);
    keys.down(bind.brake.key);
    for (let t = 0; t < S(10000) && tele.latest.speed > 0.5; t += 50) await sleep(50);
    keys.up(bind.brake.key);
    await toNeutral({ keys, tele, gearDown: bind.gearDown.key, tries: gears + 2 });
  };
  if (!(await toNeutral({ keys, tele, gearDown: bind.gearDown.key }))) throw new Error(`could not reach neutral (gear ${tele.latest.gear})`);
  await run('idle', () => sleep(S(1000)));
  for (let i = 0; i < 3 && tele.latest.gear !== 1; i++) { keys.tap(bind.gearUp.key, 90); await sleep(400); }
  if (tele.latest.gear !== 1) throw new Error(`could not select 1st (gear ${tele.latest.gear})`);
  keys.down(throttle);
  let top = 0, hit = null;
  try {
    for (let g = 1; g <= gears && !hit; g++) {
      const r = await run(`gear ${g}`, async () => {
        const t0 = performance.now(), peak = [];
        let engaged = null; // since when the clutch is fully in (the game's automatic clutch slips while the car is slow for the gear)
        for (;;) {
          await sleep(25);
          const p = tele.latest, s = (performance.now() - t0) / 1000;
          top = Math.max(top, p.speed);
          peak.push([s, p.speed]);
          while (peak.length && s - peak[0][0] > 0.5) peak.shift();
          // a sudden fall in speed on full throttle: something is in the way
          if (p.speed > 3 && p.speed < 0.7 * Math.max(...peak.map(x => x[1]))) { hit = `the speed fell from ${Math.max(...peak.map(x => x[1])).toFixed(1)} to ${p.speed.toFixed(1)} m/s in gear ${g}`; break; }
          engaged = p.clutch < 0.05 ? engaged ?? s : null;
          const firm = engaged !== null && s - engaged >= S(0.3);
          if ((firm && ((p.rpm >= upAt * redline && s >= S(0.4)) || s >= S(g === 1 ? 2 * inGear : inGear))) || s >= S(5)) break;
        }
        return { speed: tele.latest.speed, rpm: tele.latest.rpm };
      });
      log(`gear ${g}: ${Math.round(r.rpm)} rpm, ${(3.6 * r.speed).toFixed(0)} km/h`);
      if (g < gears && !hit) {
        keys.tap(bind.gearUp.key, 90);
        for (let t = 0; t < 600 && tele.latest.gear !== g + 1; t += 25) await sleep(25);
      }
    }
    if (!hit) {
      // off the throttle in top gear: the engine braking, then the brake
      keys.up(throttle);
      await run('coast', () => sleep(S(1500)));
    }
  } finally {
    await run('stop', stop);
  }
  await run('idle', () => sleep(S(1000)));
  if (hit) throw new Error(hit);
  log(`top ${(3.6 * top).toFixed(0)} km/h`);
  return steps;
}
