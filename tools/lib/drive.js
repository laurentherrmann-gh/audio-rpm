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
 * @returns {Promise<{ target:number, mean:number, within3:number, sd:number, n:number, trim:number }>} over the last
 *   `judge` share of the hold: mean rpm, share of packets within ±3% of the target, spread
 */
export async function holdRevs({ keys, tele, throttle, target, seconds = 4, band = 0.01, lead = 0.06, judge = 0.6, trim = 0, learn = 2 }) {
  let pressed = false, prev = null, reached = false;
  const seen = [], t0 = performance.now() / 1000;
  // `trim`: how far above the target the revs settle (the game's lag on the key); aimed below by that
  // much, learned on the way (`learn` per second, once the target is first reached) and passed on.
  const stop = tele.onPacket((p, w) => {
    const dt = prev && w > prev.w ? w - prev.w : 0;
    const slope = dt ? (p.rpm - prev.rpm) / dt : 0;
    prev = { w, rpm: p.rpm };
    if (p.rpm >= target) reached = true;
    if (reached) trim = Math.max(-0.2 * target, Math.min(0.2 * target, trim + learn * dt * (p.rpm - target)));
    const aim = target - trim, ahead = p.rpm + slope * lead;
    if (!pressed && ahead < aim * (1 - band)) { keys.down(throttle); pressed = true; }
    else if (pressed && ahead > aim * (1 + band)) { keys.up(throttle); pressed = false; }
    seen.push({ t: w - t0, rpm: p.rpm });
  });
  await sleep(seconds * 1000);
  stop();
  if (pressed) keys.up(throttle);
  const late = seen.filter(s => s.t >= seconds * (1 - judge)).map(s => s.rpm), n = late.length;
  const mean = late.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const sd = Math.sqrt(late.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n));
  return { target, mean, within3: late.filter(r => Math.abs(r / target - 1) <= 0.03).length / Math.max(1, n), sd, n, trim };
}
