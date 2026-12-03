// Each car's exact rev limits as the game sends them (max rpm and idle in radians per second, as
// float32, and the gear count), read from the raw packets of the recordings with telemetry, into
// src/dr2-game-values.json. The server sends these exact values when the page's idle, redline and
// gear count are a known car's: SimHub may tell DR2 cars apart by them (it gets no name from the
// game), and float32(rpm / (30/π)) does not give the game's bits for every car.
//
//   npm run game-values
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_RPM_DIVISOR } from '../src/dr2-packet.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const OUT = path.join(ROOT, 'src/dr2-game-values.json');
const cars = new Map();
for (const f of readdirSync(REC).filter(f => f.endsWith('.telemetry.bin')).sort()) {
  const meta = path.join(REC, f.replace(/\.telemetry\.bin$/, '.json'));
  const car = existsSync(meta) ? JSON.parse(readFileSync(meta, 'utf8')).car : null;
  if (!car) continue;
  const b = readFileSync(path.join(REC, f));
  for (let o = 0; o + 10 <= b.length;) {
    const n = b.readUInt16LE(o + 8), p = b.subarray(o + 10, o + 10 + n);
    o += 10 + n;
    if (n < 264) continue;
    const max = p.readFloatLE(63 * 4), idle = p.readFloatLE(64 * 4), gears = p.readFloatLE(65 * 4);
    if (max > 0 && idle > 0 && gears > 0) { cars.set(car, { car, maxRpm: Math.round(max * GAME_RPM_DIVISOR), idleRpm: Math.round(idle * GAME_RPM_DIVISOR), gears, raw: [max, idle] }); break; }
  }
}
const list = [...cars.values()].sort((a, b) => a.car.localeCompare(b.car));
writeFileSync(OUT, JSON.stringify({ about: 'npm run game-values: each car\'s max rpm and idle as the game sends them (rad/s, float32), from the recordings', cars: list }, null, 1) + '\n');
const same = new Map();
for (const c of list) { const k = `${c.maxRpm}|${c.idleRpm}|${c.gears}`; same.set(k, [...(same.get(k) ?? []), c.car]); }
const shared = [...same.values()].filter(v => v.length > 1);
console.log(`${list.length} cars → ${path.relative(ROOT, OUT)}. ${shared.length} sets of cars send the same values (the game's packet cannot tell them apart):\n${shared.map(v => '  ' + v.join(' = ')).join('\n')}`);
