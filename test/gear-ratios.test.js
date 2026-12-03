import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ratiosOf } from '../tools/gear-ratios.js';

test('gear ratios: rpm per km/h of the driven wheels in each gear, whatever they slip', () => {
  // a rear-wheel-drive car: 150 rpm per km/h in 1st, 100 in 2nd; the rear wheels 20% faster than the car
  const packets = [];
  let t = 0;
  for (const [gear, ratio] of [[1, 150], [2, 100]]) {
    for (let i = 0; i < 60; i++, t += 1 / 60) {
      const speed = 3 + i * 0.1 + gear * 5, rear = speed * 1.2;
      packets.push({ t, gear, rpm: ratio * rear * 3.6, speed, wheels: [rear, rear, speed, speed], clutch: 0, throttle: 1, idle: 1000 });
    }
  }
  const r = ratiosOf(packets);
  assert.equal(r.driven, 'rear');
  assert.deepEqual(r.ratios, [150, 100]);
  assert.ok(Math.abs(r.slip - 0.2) < 1e-6);
});
