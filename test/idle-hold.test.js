import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pipeline } from '../public/pipeline.js';

// the idle hold alone: readings in, rpm out
const holder = (carKey = 'alpine-renault-a110-1600-s') => {
  const p = { cfg: { idleHold: { win: 0.6, lo: 0.6, hi: 1.25, share: 0.8 }, idle: 1600 }, carKeyNow: () => carKey };
  return (t, rpm) => Pipeline.prototype.atIdle.call(p, { rpm }, t).rpm;
};

test('idle hold: an uneven idle reads as the car\'s idle, once it has lasted', () => {
  const at = holder();
  const noisy = t => 1600 * (0.82 + 0.18 * Math.abs(Math.sin(37 * t))); // 0.82 to 1.0 × the idle, as the A110's
  assert.notEqual(at(0, noisy(0)), 1600); // not before it has lasted the window
  let out;
  for (let t = 0.02; t < 1; t += 0.02) out = at(t, noisy(t));
  assert.equal(out, 1600);
});

test('idle hold: the first reading above the band ends it, with no delay', () => {
  const at = holder();
  for (let t = 0; t < 1; t += 0.02) at(t, 1500);
  assert.equal(at(1, 1500), 1600);
  assert.equal(at(1.02, 2400), 2400); // revs up: read as they are at once
});

test('idle hold: not without a car (its idle is not known) nor on revs that keep leaving the band', () => {
  const none = holder(null);
  for (let t = 0; t < 1; t += 0.02) assert.equal(none(t, 1500), 1500);
  const at = holder();
  for (let t = 0; t < 1; t += 0.02) at(t, Math.round(t / 0.02) % 3 ? 1500 : 2600); // a third of the readings far above
  assert.notEqual(at(1, 1500), 1600);
});
