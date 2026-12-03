// Each car's gear ratios, from its pulls (npm run drive-all -- --pull): per gear, the engine's rpm per
// km/h of the driven wheels (the packet's wheel speeds, fields 25-28: rear left, rear right, front
// left, front right), where the clutch is in and the gear held. rpm ÷ that ratio is the driven wheels'
// speed: the car's own, but for the wheels' slip (on gravel at full throttle 10-25% above it).
// Also how much the driven wheels slipped on that pull, for the record.
//
//   npm run gear-ratios                       → samples/dr2-gearing.json
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_RPM_DIVISOR } from '../src/dr2-packet.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const OUT = path.join(ROOT, 'samples/dr2-gearing.json');
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

/** A pull's packets: { t, gear, rpm, speed (m/s), wheels [rl, rr, fl, fr] (m/s), clutch, throttle }. */
export function readPackets(bin) {
  const b = readFileSync(bin), out = [];
  for (let o = 0; o + 10 <= b.length;) {
    const t = b.readDoubleLE(o), n = b.readUInt16LE(o + 8), p = b.subarray(o + 10, o + 10 + n);
    o += 10 + n;
    if (n < 264) continue;
    const g = i => p.readFloatLE(i * 4);
    out.push({ t, gear: Math.round(g(33)), rpm: g(37) * GAME_RPM_DIVISOR, speed: g(7), wheels: [g(25), g(26), g(27), g(28)], clutch: g(32), throttle: g(29), idle: g(64) * GAME_RPM_DIVISOR });
  }
  return out;
}

/** The ratios of one pull: { driven, ratios: rpm per km/h by gear (index 0 = 1st), slip }. */
export function ratiosOf(packets) {
  const firm = packets.filter((p, i) => p.gear >= 1 && p.clutch < 0.05 && p.rpm > 1.2 * p.idle
    && packets[Math.max(0, i - 6)].gear === p.gear && packets[Math.min(packets.length - 1, i + 6)].gear === p.gear);
  if (!firm.length) return null;
  // the driven wheels: those that turn faster than the others on the throttle (both pairs alike: all four)
  const pushing = firm.filter(p => p.throttle > 0.9 && p.speed > 2);
  const rear = median(pushing.map(p => (p.wheels[0] + p.wheels[1]) / 2 / p.speed)), front = median(pushing.map(p => (p.wheels[2] + p.wheels[3]) / 2 / p.speed));
  const driven = rear == null ? 'all' : Math.abs(rear / front - 1) < 0.03 ? 'all' : rear > front ? 'rear' : 'front';
  const wheel = p => driven === 'rear' ? (p.wheels[0] + p.wheels[1]) / 2 : driven === 'front' ? (p.wheels[2] + p.wheels[3]) / 2 : p.wheels.reduce((a, b) => a + b, 0) / 4;
  const gears = Math.max(...firm.map(p => p.gear)), ratios = [];
  for (let g = 1; g <= gears; g++) {
    const r = firm.filter(p => p.gear === g && wheel(p) > 1).map(p => p.rpm / (3.6 * wheel(p)));
    ratios.push(r.length >= 5 ? Number(median(r).toFixed(3)) : null);
  }
  return { driven, ratios, slip: Number((median(pushing.map(p => wheel(p) / p.speed)) - 1).toFixed(3)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { cars: {} };
  for (const f of readdirSync(REC).filter(f => f.endsWith('.drive.json')).sort()) {
    const d = JSON.parse(readFileSync(path.join(REC, f), 'utf8'));
    if (d.program !== 'pull' || d.error) continue;
    const r = ratiosOf(readPackets(path.join(REC, f.replace(/\.drive\.json$/, '.telemetry.bin'))));
    if (!r) continue;
    out.cars[d.car] = { ...r, source: f.replace(/\.drive\.json$/, '.wav') };
    console.log(`${d.car.padEnd(34)} ${r.driven.padEnd(5)} rpm per km/h: ${r.ratios.map(x => x?.toFixed(1) ?? '?').join(' · ')}  (wheels ${Math.round(100 * r.slip)}% faster than the car, full throttle)`);
  }
  out.about = 'npm run gear-ratios: per car, the engine rpm per km/h of the driven wheels in each gear (from its pull)';
  writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  console.log(`${Object.keys(out.cars).length} cars → ${path.relative(ROOT, OUT)}`);
}
