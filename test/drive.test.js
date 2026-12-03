import test from 'node:test';
import assert from 'node:assert/strict';
import { Telemetry, findBindings, holdRevs, tierA, toNeutral } from '../tools/lib/drive.js';

/**
 * A stand-in for the game: keys go in, packets come out 60 times a second. A keyboard throttle
 * ramps (as games do with keys), the revs follow it with some lag, the gearbox steps on taps.
 */
function fakeGame({ bind = { throttle: 'W', brake: 'S', left: 'A', right: 'D', up: 'E', down: 'Q' }, idle = 1100, max = 8900, automatic = false, keyLag = 0, fall = 3 } = {}) {
  const tele = new Telemetry(), held = new Set();
  const later = fn => (keyLag ? setTimeout(fn, keyLag) : fn());
  const s = { time: 0, rpm: idle, throttle: 0, brake: 0, steer: 0, gear: 1, maxGears: 6, idleRpm: idle, maxRpm: max, speed: 0 };
  const keys = {
    down: k => later(() => held.add(k)), up: k => later(() => held.delete(k)),
    tap: (k, ms = 80) => {
      if (k === bind.up) s.gear = Math.min(6, s.gear + 1);
      else if (k === bind.down) s.gear = Math.max(0, s.gear - 1);
      else { later(() => held.add(k)); setTimeout(() => later(() => held.delete(k)), ms); }
    },
  };
  const dt = 1 / 60, timer = setInterval(() => {
    s.time += dt;
    const ramp = (v, on) => Math.max(0, Math.min(1, v + (on ? 6 : -8) * dt));
    s.throttle = ramp(s.throttle, held.has(bind.throttle));
    s.brake = ramp(s.brake, held.has(bind.brake));
    if (automatic) {
      // the game's automatic gearbox: the brake key at a standstill reverses, and is then reported as throttle
      if (s.brake > 0.5 && s.gear === 1) s.gear = -1;
      if (!held.has(bind.brake) && s.gear === -1) s.gear = 1;
      if (s.gear === -1) { s.throttle = s.brake; s.brake = 0; }
    }
    s.steer = Math.max(-1, Math.min(1, s.steer + ((held.has(bind.right) ? 1 : 0) - (held.has(bind.left) ? 1 : 0)) * 4 * dt - s.steer * 2 * dt));
    // in neutral the engine spins up fast and falls back fast; in gear it does not move, standing
    const free = s.gear === 0 ? 1 : 0.05;
    s.rpm += dt * free * (s.throttle * 30000 - (s.rpm - idle) * fall);
    s.rpm = Math.max(idle, Math.min(max * 1.02, s.rpm));
    tele.push({ ...s });
  }, 1000 / 60);
  return { tele, keys, stop: () => clearInterval(timer) };
}

test('an automatic gearbox reversing on the brake key does not make it the throttle (AZERTY keys, as on the Mac it runs on)', async () => {
  const g = fakeGame({ bind: { throttle: 'Q', brake: 'W', left: 'Comma', right: 'M', up: null, down: null }, automatic: true });
  await new Promise(r => setTimeout(r, 1200));
  try {
    const found = await findBindings({ keys: g.keys, tele: g.tele });
    assert.equal(found.throttle?.key, 'Q');
    assert.equal(found.brake?.key, 'W');
    assert.equal(found.steerLeft?.key, 'Comma');
    assert.equal(found.steerRight?.key, 'M');
    assert.equal(found.gearUp, null);
  } finally { g.stop(); }
});

test('the keys the game answers to are found from the telemetry, whatever they are', async () => {
  const g = fakeGame({ bind: { throttle: 'W', brake: 'S', left: 'A', right: 'D', up: 'E', down: 'Q' } });
  await new Promise(r => setTimeout(r, 1200));
  try {
    const found = await findBindings({ keys: g.keys, tele: g.tele });
    assert.deepEqual(Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v?.key ?? null])),
      { throttle: 'W', brake: 'S', steerLeft: 'A', steerRight: 'D', gearUp: 'E', gearDown: 'Q' });
    assert.ok(found.steerLeft.sign === -found.steerRight.sign, 'and which way each steers');
  } finally { g.stop(); }
});

test('a pulsed on/off throttle holds the revs steady in neutral', async () => {
  const g = fakeGame();
  await new Promise(r => setTimeout(r, 1200));
  try {
    assert.ok(await toNeutral({ keys: g.keys, tele: g.tele, gearDown: 'Q' }));
    for (const target of [3000, 6000]) {
      const r = await holdRevs({ keys: g.keys, tele: g.tele, throttle: 'W', target, seconds: 2.5 });
      assert.ok(r.within3 >= 0.8, `${target}: within ±3% ${(100 * r.within3).toFixed(0)}% of the time, mean ${Math.round(r.mean)} ± ${Math.round(r.sd)}`);
    }
  } finally { g.stop(); }
});

test('a game that takes the key late and whose revs fall slowly (the real one held 400-470 rpm high) is held around the target all the same', async () => {
  const g = fakeGame({ keyLag: 50, fall: 1 });
  await new Promise(r => setTimeout(r, 1200));
  try {
    assert.ok(await toNeutral({ keys: g.keys, tele: g.tele, gearDown: 'Q' }));
    const plain = await holdRevs({ keys: g.keys, tele: g.tele, throttle: 'W', target: 4000, seconds: 3, learn: 0 });
    assert.ok(plain.mean > 4000 * 1.03, `without learning it settles high (${Math.round(plain.mean)}), else this test shows nothing`);
    let trim = 0;
    for (const target of [3000, 5000, 7000]) {
      const r = await holdRevs({ keys: g.keys, tele: g.tele, throttle: 'W', target, seconds: 4, trim });
      trim = r.trim;
      assert.ok(Math.abs(r.mean / target - 1) < 0.015, `${target}: held at ${Math.round(r.mean)} ± ${Math.round(r.sd)} (without learning: ${Math.round(plain.mean)} at 4000)`);
    }
  } finally { g.stop(); }
});

test('Tier A runs the whole program standing in neutral, each step stamped with the game clock', async () => {
  const g = fakeGame({ keyLag: 50, fall: 1 });
  await new Promise(r => setTimeout(r, 1200));
  try {
    const steps = await tierA({ keys: g.keys, tele: g.tele, bind: { throttle: { key: 'W' }, brake: { key: 'S' }, gearDown: { key: 'Q' } }, redline: 8900, scale: 0.1 });
    assert.equal(g.tele.latest.gear, 0, 'in neutral');
    assert.deepEqual(steps.map(s => s.step), ['idle', 'warm-up', ...[2, 3, 4, 5, 6, 7, 8].map(k => `hold ${k}000`), 'sweep down', 'sweep up',
      ...[100, 200, 400].map(ms => `blip ${ms} ms`), 'limiter', 'idle', 'end signal']);
    for (let i = 0; i < steps.length; i++) {
      assert.ok(steps[i].to > steps[i].from, `${steps[i].step} takes game time`);
      if (i) assert.ok(steps[i].from >= steps[i - 1].to, 'in order');
    }
    assert.ok(Math.abs(steps[0].mean - 1100) < 50, `idle ${steps[0].mean}`);
    assert.ok(steps.find(s => s.step === 'limiter').peak > 8500, 'the limiter is reached');
    const blips = steps.filter(s => s.step.startsWith('blip')).map(s => s.peak);
    // at least as high: on a busy machine (CI) the timers stretch and the blips can reach the limiter,
    // the two longer ones or all three
    const limiter = steps.find(s => s.step === 'limiter').peak;
    assert.ok(blips[0] <= blips[1] && blips[1] <= blips[2] && (blips[0] < blips[2] || blips[0] >= limiter - 50), `longer blips rev higher: ${blips.map(Math.round)}`);
  } finally { g.stop(); }
});

test('a game that is not running (no packets, or its clock stopped) is said so, not driven blind', async () => {
  const tele = new Telemetry();
  await assert.rejects(findBindings({ keys: { down() {}, up() {}, tap() {} }, tele }), /not sending, or is paused/);
});

test('the camera on screen is found from one turn of the cycle, by the order of the pictures', async () => {
  const { findCameraCycle } = await import('../tools/lib/rig.js');
  const cycle = ['chase-far', 'bumper', 'bonnet', 'dash', 'cockpit', 'helmet', 'chase-near'];
  // references: a picture per camera; this car's pictures are the same give or take (another car), and the cycle starts at "dash"
  const pic = (k, noise) => Array.from({ length: 64 }, (_, i) => Math.sin(i * (k + 1) * 0.37) * 0.5 + 0.5 + noise * Math.sin(i * 7.1 + k));
  const refs = Object.fromEntries(cycle.map((c, k) => [c, pic(k, 0)]));
  let at = cycle.indexOf('dash'), presses = 0;
  const dist = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
  const found = await findCameraCycle({ cycle, refs, settle: 0, pictureDistance: dist, shoot: () => pic(at, 0.15), press: async () => { at = (at + 1) % cycle.length; presses++; } });
  assert.equal(found.now, 'dash');
  assert.equal(presses, cycle.length, 'a whole turn: back on the camera it started on');
  assert.equal(at, cycle.indexOf('dash'));
  assert.ok(found.second > 1.5 * found.d, 'the other orders are clearly worse');
  assert.match(found.byPair, /dash/, 'the most alike neighbours say the same');
  assert.ok(found.agree);
  assert.ok(dist(found.pictures.cockpit, refs.cockpit) < dist(found.pictures.cockpit, refs.dash), 'each picture filed under its camera');
});
