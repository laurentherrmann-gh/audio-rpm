// Are the drive-all recordings clean, car by car and camera by camera? (docs/automation.md)
//
//   npm run check-recordings                     the game's cars (recordings/cars-in-game.json), chase-far and cockpit
//   npm run check-recordings -- --cameras chase-far,cockpit,bonnet
//
// For each car and camera, the latest Tier A recording (a .drive.json beside it) is clean when:
//   the drive went through (no error, every step from idle to the last idle);
//   the sound is there: 28 s or more, none lost on the way in (0.2 s at most), not silent;
//   the telemetry is there (1500 packets or more) and is the car's (idle and max rpm within 3% of
//   samples/dr2-cars.json);
//   the revs held (the holds' median share within ±150 rpm or ±3% of the target: 40% or more);
//   learn-cars got a curve from it (6 bands or more in samples/dr2/car-profiles.json; run learn-cars first).
// Exits 1 when a car is missing or not clean.
import { existsSync, readFileSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const cameras = opt('cameras', 'chase-far,cockpit').split(',');
const inGame = JSON.parse(readFileSync(path.join(REC, 'cars-in-game.json'), 'utf8')).cars;
const spec = new Map(JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars.map(c => [c.car, c]));
const profFile = path.join(ROOT, 'samples/dr2/car-profiles.json');
const profiles = existsSync(profFile) ? JSON.parse(readFileSync(profFile, 'utf8')) : null;
const profCars = profiles ? (Array.isArray(profiles.cars ?? profiles) ? (profiles.cars ?? profiles) : Object.values(profiles.cars ?? profiles)) : [];
const STEPS_FIRST = 'idle', STEPS_LAST = 'idle';

/** Loudness of a WAV (RMS over the whole file, dBFS), read in parts: 16-bit PCM or 32-bit float. */
function loudness(file) {
  const fd = openSync(file, 'r'), head = Buffer.alloc(4096);
  readSync(fd, head, 0, 4096, 0);
  let off = 12, fmt = null, data = null;
  while (off < head.length - 8) {
    const id = head.toString('ascii', off, off + 4), size = head.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { tag: head.readUInt16LE(off + 8), bits: head.readUInt16LE(off + 22) };
    if (id === 'data') { data = { at: off + 8, size }; break; }
    off += 8 + size + (size & 1);
  }
  if (!fmt || !data) { closeSync(fd); return -Infinity; }
  const bytes = fmt.bits / 8, chunk = Buffer.alloc(1 << 20);
  let sum = 0, n = 0;
  for (let pos = data.at; pos < data.at + data.size;) {
    const got = readSync(fd, chunk, 0, Math.min(chunk.length, data.at + data.size - pos), pos);
    if (!got) break;
    for (let i = 0; i + bytes <= got; i += bytes) { const v = fmt.tag === 3 ? chunk.readFloatLE(i) : chunk.readInt16LE(i) / 32768; sum += v * v; n++; }
    pos += got;
  }
  closeSync(fd);
  return n ? 10 * Math.log10(sum / n || 1e-12) : -Infinity;
}

const files = readdirSync(REC).filter(f => f.endsWith('.drive.json'));
const rows = [];
let bad = 0;
for (const c of inGame) {
  for (const camera of cameras) {
    const mine = files.map(f => { try { return { f, d: JSON.parse(readFileSync(path.join(REC, f), 'utf8')) }; } catch { return null; } })
      .filter(x => x && x.d.car === c.car && x.d.camera === camera && x.d.program === 'tier-a').sort((a, b) => a.f.localeCompare(b.f));
    const last = mine.at(-1), problems = [];
    if (!last) { rows.push({ at: c.at, car: c.car, camera, ok: false, why: 'not recorded' }); bad++; continue; }
    const base = path.join(REC, last.f.replace(/\.drive\.json$/, '')), d = last.d;
    if (d.error) problems.push(`drive: ${d.error}`);
    const steps = (d.steps ?? []).map(s => s.step);
    if (steps[0] !== STEPS_FIRST || !steps.includes('limiter') || steps.filter(s => s === STEPS_LAST).length < 2) problems.push(`drive stopped after ${steps.at(-1) ?? 'nothing'}`);
    const meta = existsSync(base + '.json') ? JSON.parse(readFileSync(base + '.json', 'utf8')) : null;
    if (!meta || !existsSync(base + '.wav')) problems.push('no sound file');
    else {
      if (!(meta.seconds >= 28)) problems.push(`${meta.seconds} s of sound`);
      if (meta.lostSeconds > 0.2) problems.push(`${meta.lostSeconds} s of sound lost`);
      if (!(meta.packets >= 1500)) problems.push(`${meta.packets} telemetry packets`);
      const s = spec.get(c.car), off = (a, b) => b && Math.abs(a / b - 1) > 0.03;
      if (s && (off(meta.idleRpm, s.idle) || off(meta.maxRpm, s.redline))) problems.push(`the game's car: idle ${meta.idleRpm}, max ${meta.maxRpm} (${c.car}: ${s.idle}, ${s.redline})`);
      const db = loudness(base + '.wav');
      if (!(db > -45)) problems.push(`silent (${db.toFixed(0)} dBFS)`);
    }
    // held: within ±150 rpm, or ±3% (a car that revs to 15,000, like the Speedcar Xtrem, wobbles more in rpm)
    const holds = (d.steps ?? []).filter(s => /^hold \d/.test(s.step) && s.within150 != null).map(s => Math.max(s.within150, s.within3 ?? 0)).sort((a, b) => a - b);
    const held = holds.length ? holds[Math.floor(holds.length / 2)] : 0;
    if (held < 0.4) problems.push(`the revs did not hold (median ${(100 * held).toFixed(0)}% within ±150 rpm or ±3%)`);
    const part = profCars.find(p => p.car === c.car)?.parts?.find(p => p.camera === camera && path.basename(base) === path.basename(p.source ?? '', '.wav'));
    const bands = part?.curve?.length ?? 0;
    if (profiles && bands < 6) problems.push(part ? `curve from ${bands} bands` : 'not learned (npm run learn-cars)');
    if (problems.length) bad++;
    rows.push({ at: c.at, car: c.car, camera, ok: !problems.length, why: problems.join('; '), held, bands, file: path.basename(base) });
  }
}
const cars = new Set(rows.filter(r => r.ok).map(r => r.car)), clean = inGame.filter(c => cameras.every(cam => rows.find(r => r.car === c.car && r.camera === cam)?.ok));
for (const r of rows) if (!r.ok) console.log(`${String(r.at).padStart(3)}  ${r.car.padEnd(30)} ${r.camera.padEnd(10)} ${r.why}`);
console.log(`\n${clean.length} of ${inGame.length} cars clean on ${cameras.join(' and ')}; ${rows.filter(r => r.ok).length} of ${rows.length} recordings clean, ${cars.size} cars with at least one.`);
process.exit(bad ? 1 : 0);
