// The Mac side of driving the game: keys sent to the app in front, and the text on the screen.
// Two small Swift programs (tools/mac/*.swift), compiled here on first use into tools/mac/bin/.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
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
 * Bring the game (dirtrally2.exe) to the front and get it running: it comes back paused, and Enter
 * (Resume) is pressed while its clock stays stopped, twice at most. Returns the app that was in front
 * before (to put back with bringToFront), or null when the game is not running.
 */
export async function focusGame(keys, tele, log = () => {}) {
  const game = findApp(/dirtrally2\.exe/i);
  if (!game) return null;
  const previous = await keys.front();
  if (!(await bringToFront(keys, game))) throw new Error('could not bring the game to the front');
  for (let tries = 0; tries < 3 && !tele.live(); tries++) {
    for (let i = 0; i < 15 && !tele.live(); i++) await new Promise(res => setTimeout(res, 100));
    if (tele.live() || tries === 2) break;
    log('The game is paused: Enter to resume.');
    keys.tap('Return', 100);
    await new Promise(res => setTimeout(res, 1000));
  }
  return previous;
}

/** A screenshot of the main display, kept as `file` (PNG); returns its small grey copy (smallGrey). */
export function screenshot(file, w = 64, h = 36) {
  mkdirSync(path.dirname(file), { recursive: true });
  const shot = spawnSync('screencapture', ['-x', '-t', /\.png$/i.test(file) ? 'png' : 'jpg', file], { encoding: 'utf8' });
  if (shot.status !== 0) throw new Error(`screencapture: ${shot.stderr || shot.error?.message}`);
  return smallGrey(file, w, h);
}

/** A small grey copy of a picture (`w` × `h`, values 0..1) to compare pictures with (sips makes it a BMP, read here). */
export function smallGrey(file, w = 64, h = 36) {
  const small = path.join(BIN, `small-${process.pid}.bmp`);
  mkdirSync(BIN, { recursive: true });
  const r = spawnSync('sips', ['-s', 'format', 'bmp', '-z', String(h), String(w), file, '--out', small], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`sips: ${r.stderr}`);
  const b = readFileSync(small);
  unlinkSync(small);
  const off = b.readUInt32LE(10), bw = b.readInt32LE(18), bhRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28) / 8;
  const bh = Math.abs(bhRaw), row = Math.ceil((bw * bpp) / 4) * 4, grey = new Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const o = off + (bhRaw > 0 ? bh - 1 - y : y) * row + x * bpp;
    grey[y * bw + x] = Number(((0.114 * b[o] + 0.587 * b[o + 1] + 0.299 * b[o + 2]) / 255).toFixed(4));
  }
  return grey;
}

/**
 * Which camera a picture shows: the nearest of `refs` ({ name: smallGrey }), with its distance and the
 * second nearest's (a match is clear when the nearest is much nearer).
 */
export function whichCamera(grey, refs) {
  const d = Object.entries(refs).map(([name, ref]) => ({ name, d: pictureDistance(grey, ref) })).sort((a, b) => a.d - b.d);
  return { name: d[0]?.name ?? null, d: d[0]?.d ?? Infinity, next: d[1]?.d ?? Infinity };
}

/**
 * How unlike two small screenshots are in their shapes, whatever the light: the game's part of the
 * screen only (below the menu bar and the window's title, above the Dock: rows 7-86%), each picture
 * brought to the same mean and contrast, 1 - their correlation (0 the same .. 2). For pictures of
 * another car or another time of day, where pictureDistance only sees the light.
 */
export function shapeDistance(a, b, w = 64, h = 36) {
  const y0 = Math.round(0.07 * h), y1 = Math.round(0.86 * h), pick = p => p.slice(y0 * w, y1 * w);
  const A = pick(a), B = pick(b), n = A.length;
  const mean = v => v.reduce((s, x) => s + x, 0) / n, ma = mean(A), mb = mean(B);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const x = A[i] - ma, y = B[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa && bb ? 1 - ab / Math.sqrt(aa * bb) : 1;
}

/** How different two small screenshots are: mean absolute difference, 0 (same) .. 1. */
export function pictureDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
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
  // PNG: JPEG takes half the time (0.09 s against 0.2) but smears the menus' small red titles
  const shot = spawnSync('screencapture', ['-x', '-t', /\.png$/i.test(file) ? 'png' : 'jpg', file], { encoding: 'utf8' });
  if (shot.status !== 0) throw new Error(`screencapture: ${shot.stderr || shot.error?.message}`);
  const r = spawnSync(helper('ocr'), [file], { encoding: 'utf8' });
  if (!keep) try { unlinkSync(file); } catch { /* gone */ }
  if (r.status !== 0) throw new Error(`ocr: ${r.stderr}`);
  return r.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)).sort((a, b) => a.y - b.y || a.x - b.x);
}
