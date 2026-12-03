import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDr2Packet, parseDr2Packet, DR2_BYTES, GAME_RPM_DIVISOR } from '../src/dr2-packet.js';

test('packet is 264 bytes with the rpm in radians per second, as the game sends it, at the offsets DR2 decoders read', () => {
  const buf = buildDr2Packet({ time: 12.5, rpm: 6543, maxRpm: 7500, idleRpm: 900, gear: 3 });
  assert.equal(buf.length, DR2_BYTES);
  assert.equal(DR2_BYTES, 264);
  assert.ok(Math.abs(buf.readFloatLE(148) - 6543 * Math.PI / 30) < 1e-3, 'rpm at bytes 148..152');
  assert.equal(buf.readFloatLE(132), 3, 'gear at bytes 132..136');
  assert.equal(buf.readFloatLE(0), 12.5, 'time at bytes 0..4');
  assert.ok(Math.abs(buf.readFloatLE(252) - 7500 * Math.PI / 30) < 1e-3, 'max rpm at bytes 252..256');
  assert.ok(Math.abs(buf.readFloatLE(256) - 900 * Math.PI / 30) < 1e-3, 'idle rpm at bytes 256..260');
});

test('parse inverts build', () => {
  const p = parseDr2Packet(buildDr2Packet({ time: 1, rpm: 4321, maxRpm: 8000, idleRpm: 850 }));
  assert.ok(Math.abs(p.rpm - 4321) < 0.1);
  assert.ok(Math.abs(p.maxRpm - 8000) < 0.1);
  assert.ok(Math.abs(p.idleRpm - 850) < 0.1);
});

test('rpm divisor is configurable', () => {
  const buf = buildDr2Packet({ time: 0, rpm: 5000, maxRpm: 7000, idleRpm: 800 }, { rpmDivisor: 1 });
  assert.equal(buf.readFloatLE(148), 5000);
});

test('non-finite values are written as 0, never NaN', () => {
  const buf = buildDr2Packet({ time: NaN, rpm: Infinity, maxRpm: 7000, idleRpm: 800 });
  assert.equal(buf.readFloatLE(0), 0);
  assert.equal(buf.readFloatLE(148), 0);
});

test('the game\'s own values read as round rpm: 994.8377 is 9,500 rpm and 188.4956 is 1,800 (VW Polo S1600)', () => {
  const buf = Buffer.alloc(DR2_BYTES);
  buf.writeFloatLE(994.8377075195312, 252); buf.writeFloatLE(188.49555969238281, 256); buf.writeFloatLE(600, 148);
  const p = parseDr2Packet(buf);
  assert.equal(Math.round(p.maxRpm), 9500);
  assert.equal(Math.round(p.idleRpm), 1800);
  assert.equal(Math.round(p.rpm), 5730);
  assert.ok(Math.abs(GAME_RPM_DIVISOR - 9.5493) < 1e-4);
});

test('a known car\'s rev limits go out as the game sends them, bit for bit (SimHub may tell cars apart by them)', async () => {
  const { readFileSync } = await import('node:fs');
  const exact = JSON.parse(readFileSync(new URL('../src/dr2-game-values.json', import.meta.url), 'utf8')).cars;
  const e30 = exact.find(c => c.car === 'BMW E30 M3 Evo Rally');
  assert.deepEqual([e30.maxRpm, e30.idleRpm, e30.gears], [8900, 1100, 6]);
  const read = (buf, i) => buf.readFloatLE(i * 4);
  const pkt = buildDr2Packet({ time: 1, rpm: 3000, maxRpm: 8900, idleRpm: 1100, maxGears: 6 }, { exact });
  assert.equal(read(pkt, 63), e30.raw[0]);
  assert.equal(read(pkt, 64), e30.raw[1]);
  assert.equal(read(pkt, 65), 6);
  // every car: its own float32s, where rpm / (30/π) misses some by a bit
  let missed = 0;
  for (const c of exact) {
    const p = buildDr2Packet({ time: 1, rpm: 0, maxRpm: c.maxRpm, idleRpm: c.idleRpm, maxGears: c.gears }, { exact });
    assert.deepEqual([read(p, 63), read(p, 64)], c.raw, c.car);
    const plain = buildDr2Packet({ time: 1, rpm: 0, maxRpm: c.maxRpm, idleRpm: c.idleRpm, maxGears: c.gears });
    if (read(plain, 63) !== c.raw[0] || read(plain, 64) !== c.raw[1]) missed++;
  }
  assert.ok(missed > 0, 'the table is needed: without it some cars are a bit off');
  // not a known car's: as before
  const other = buildDr2Packet({ time: 1, rpm: 0, maxRpm: 8000, idleRpm: 950, maxGears: 6 }, { exact });
  assert.equal(read(other, 63), Math.fround(8000 / GAME_RPM_DIVISOR));
});
