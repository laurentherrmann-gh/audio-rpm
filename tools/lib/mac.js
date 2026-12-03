// The Mac side of driving the game: keys sent to the app in front, and the text on the screen.
// Two small Swift programs (tools/mac/*.swift), compiled here on first use into tools/mac/bin/.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEYCODES } from './drive.js';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../mac'), BIN = path.join(DIR, 'bin');

/** Compile a helper if it is missing or older than its source; returns its path. */
export function helper(name) {
  if (process.platform !== 'darwin') throw new Error('this runs on the Mac, where the game is');
  const src = path.join(DIR, `${name}.swift`), out = path.join(BIN, name);
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) return out;
  mkdirSync(BIN, { recursive: true });
  process.stdout.write(`Building ${name} (once)… `);
  const r = spawnSync('xcrun', ['swiftc', '-O', src, '-o', out], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not build ${name}: ${(r.stderr || r.error?.message || '').trim()}\nThe Swift compiler comes with Apple's command line tools: xcode-select --install`);
  console.log('done.');
  return out;
}

/** Keys pressed in the app in front. Every key still down is let go on close, and on Ctrl-C. */
export class Keys {
  static async open() {
    const k = new Keys(), proc = spawn(helper('keys'), [], { stdio: ['pipe', 'pipe', 'inherit'] });
    k.proc = proc;
    let buf = '';
    proc.stdout.on('data', d => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); k.waiting.shift()?.(l); }
    });
    k.trusted = await new Promise((res, rej) => { k.waiting.push(l => res(/trusted=1/.test(l))); proc.once('error', rej); });
    const release = () => { k.releaseAll(); };
    process.once('SIGINT', () => { release(); process.exit(130); });
    process.once('exit', release);
    return k;
  }

  constructor() { this.down_ = new Set(); this.waiting = []; }
  code(name) { const c = KEYCODES[name]; if (c === undefined) throw new Error(`unknown key ${name}`); return c; }
  send(line) { if (!this.proc.killed) this.proc.stdin.write(line + '\n'); }
  down(name) { this.down_.add(name); this.send(`d ${this.code(name)}`); }
  up(name) { this.down_.delete(name); this.send(`u ${this.code(name)}`); }
  tap(name, ms = 80) { this.send(`t ${this.code(name)} ${ms}`); }
  /** The app in front, which gets the keys: { pid, name }. */
  front() {
    return new Promise(res => { this.waiting.push(l => { const m = /^front (\d+) (.*)$/.exec(l); res({ pid: Number(m?.[1] ?? 0), name: m?.[2] ?? '?' }); }); this.send('f'); });
  }
  releaseAll() { for (const n of [...this.down_]) this.up(n); }
  close() { this.releaseAll(); this.send('q'); }
}

/**
 * The app in front must be the game, and stay so: keys go to whatever is in front. Returns a guard
 * that throws once another app (a terminal, a picker that opened) has taken the front.
 */
export async function gameInFront(keys) {
  const game = await keys.front();
  if (/terminal|iterm|warp|ghostty|code|claude|finder/i.test(game.name)) {
    console.error(`${game.name} is in front, not the game: no keys sent.`); keys.close(); process.exit(1);
  }
  console.log(`Sending keys to ${game.name} (pid ${game.pid}).`);
  return async () => {
    const now = await keys.front();
    if (now.pid !== game.pid) { keys.releaseAll(); throw new Error(`${now.name} came in front of ${game.name}: stopped, no more keys sent`); }
  };
}

/** The pid of the running app whose process name matches `re` (the game: /dirtrally2/i), or null. */
export function findApp(re) {
  const r = spawnSync('pgrep', ['-fl', '.'], { encoding: 'utf8' });
  const line = (r.stdout || '').split('\n').find(l => re.test(l));
  return line ? Number(line.split(' ')[0]) : null;
}

/** Bring the app with this pid to the front (the key helper, AppKit). Resolves true once `keys.front()` says it is there. */
export async function bringToFront(keys, pid, timeout = 5000) {
  keys.send(`a ${Number(pid)}`);
  for (const t0 = Date.now(); Date.now() - t0 < timeout;) {
    if ((await keys.front()).pid === Number(pid)) return true;
    await new Promise(res => setTimeout(res, 100));
  }
  return false;
}

/**
 * What the keys type on this Mac's keyboard layout. Keys are sent by position and named after a
 * QWERTY keyboard (KEYCODES); on AZERTY (French, Belgian) the key at QWERTY W types Z, and so on.
 */
export function keyLabel() {
  const r = spawnSync('defaults', ['read', 'com.apple.HIToolbox', 'AppleCurrentKeyboardLayoutInputSourceID'], { encoding: 'utf8' });
  if (!/French|Belgian/i.test(r.stdout ?? '')) return k => k;
  const azerty = { A: 'Q', Q: 'A', W: 'Z', Z: 'W', M: ',', Comma: ';', Period: ':', Slash: '!', Semicolon: 'M', Quote: 'ù', LeftBracket: '^', RightBracket: '$' };
  return k => (azerty[k] ? `${azerty[k]} (AZERTY; QWERTY ${k})` : k);
}

/**
 * The text on the screen now: [{ text, conf, x, y, w, h }] (box in 0..1, from the top left), sorted
 * top to bottom. Keeps the screenshot at `keep` if given.
 */
export function screenText(keep = null) {
  const file = keep ?? path.join(BIN, 'screen.png');
  mkdirSync(path.dirname(file), { recursive: true });
  const shot = spawnSync('screencapture', ['-x', '-t', 'png', file], { encoding: 'utf8' });
  if (shot.status !== 0) throw new Error(`screencapture: ${shot.stderr || shot.error?.message}`);
  const r = spawnSync(helper('ocr'), [file], { encoding: 'utf8' });
  if (!keep) try { unlinkSync(file); } catch { /* gone */ }
  if (r.status !== 0) throw new Error(`ocr: ${r.stderr}`);
  return r.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)).sort((a, b) => a.y - b.y || a.x - b.x);
}
