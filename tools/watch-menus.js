// Records someone going through the game's menus: every key pressed (tools/mac/keywatch.swift, listen
// only) and the screen, 0.6 s after each key press and every 3 s otherwise, to learn how to reach a car
// from the menus (docs/automation.md, the menu loop).
//
//   npm run watch-menus [-- --seconds 600 --out recordings/menus]
//
// Writes <out>/<time>/keys.jsonl (one line per key: t, kind, code, name), shots/NNN.png (1280 px wide)
// and shots.jsonl (t, file, the key that led to it). Stops after --seconds, on Ctrl-C, or when the file
// <out>/<time>/STOP appears.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEYCODES } from './lib/drive.js';
import { helper, keyLabel } from './lib/mac.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const seconds = Number(opt('seconds', 600));
const p2 = n => String(n).padStart(2, '0'), d = new Date();
const dir = path.resolve(ROOT, opt('out', 'recordings/menus'), `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`);
mkdirSync(path.join(dir, 'shots'), { recursive: true });
const names = Object.fromEntries(Object.entries(KEYCODES).map(([k, c]) => [c, k])), label = keyLabel();
const nameOf = code => (names[code] ? label(names[code]) : `code ${code}`);

const t0 = performance.now(), now = () => (performance.now() - t0) / 1000;
let n = 0, lastShot = -Infinity, pending = null, busy = false;
function shot(why) {
  if (busy) return;
  busy = true;
  const file = path.join('shots', `${String(n++).padStart(3, '0')}.png`), full = path.join(dir, file), t = now();
  spawnSync('screencapture', ['-x', '-t', 'png', full]);
  spawnSync('sips', ['-Z', '1280', full], { stdio: 'ignore' });
  appendFileSync(path.join(dir, 'shots.jsonl'), JSON.stringify({ t: Number(t.toFixed(3)), file, why }) + '\n');
  lastShot = now(); busy = false;
}

const watch = spawn(helper('keywatch'), [String(seconds)], { stdio: ['ignore', 'pipe', 'inherit'] });
let buf = '';
watch.stdout.on('data', chunk => {
  buf += chunk;
  for (let i; (i = buf.indexOf('\n')) >= 0;) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.ready) { console.log(`Recording keys and screen into ${path.relative(ROOT, dir)} for up to ${seconds} s (touch ${path.relative(ROOT, path.join(dir, 'STOP'))} or Ctrl-C to stop).`); shot('start'); continue; }
    const t = now(), rec = { t: Number(t.toFixed(3)), kind: e.kind, code: e.code, name: nameOf(e.code) };
    appendFileSync(path.join(dir, 'keys.jsonl'), JSON.stringify(rec) + '\n');
    if (e.kind === 'down') { console.log(`${t.toFixed(1).padStart(6)} s  ${rec.name}`); clearTimeout(pending); pending = setTimeout(() => shot(`after ${rec.name}`), 600); }
  }
});
const tick = setInterval(() => {
  if (existsSync(path.join(dir, 'STOP'))) stop();
  else if (now() - lastShot >= 3) shot('every 3 s');
}, 500);
function stop() { clearInterval(tick); clearTimeout(pending); watch.kill('SIGINT'); }
watch.on('exit', () => { clearInterval(tick); console.log(`${n} screenshots. Done: ${path.relative(ROOT, dir)}`); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
