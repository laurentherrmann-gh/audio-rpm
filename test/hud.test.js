import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUD, findDial, readArc, digitCells, matchDigit, readHud, Unsmooth } from '../public/detectors/hud.js';

// A drawn cluster: a dark disc, the white arc from 0 (225°) clockwise to `fill` (0..1), and blocks
// standing in for digits.
function picture({ W = 400, H = 400, cx = 230, cy = 270, r = 110, fill = 0.5, blocks = [] } = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4, d = Math.hypot(x - cx, y - cy);
    let v = d < 1.2 * r ? 40 : 110; // the disc on a background
    const a = ((Math.atan2(cy - y, x - cx) * 180) / Math.PI + 360) % 360;
    const along = (HUD.start - (a > HUD.start + 45 ? a - 360 : a)) / HUD.sweep; // 0 at the start, clockwise
    if (d > 0.94 * r && d < 1.065 * r && along >= 0 && along <= fill) v = 245;
    for (const [x0, y0, x1, y1] of blocks) if (x >= x0 && x < x1 && y >= y0 && y < y1) v = 240;
    data[o] = data[o + 1] = data[o + 2] = v; data[o + 3] = 255;
  }
  return { width: W, height: H, data };
}

test('hud: the dial is found from its arc, and the arc read to within a fraction of a degree', () => {
  const dial = findDial([picture({ fill: 0.8 })]);
  assert.ok(Math.abs(dial.cx - 230) < 2 && Math.abs(dial.cy - 270) < 2 && Math.abs(dial.r - 110) < 3, JSON.stringify(dial));
  for (const fill of [0.05, 0.3, 0.5, 0.77, 0.95]) {
    const v = readArc(picture({ fill }), dial);
    assert.ok(Math.abs(v - fill) < 0.004, `${fill} read ${v}`);
  }
  // no dial: nothing white where the arc starts
  assert.equal(readArc(picture({ fill: 0 }), dial), null);
});

test('hud: digits are told apart by their shape, whatever their brightness', () => {
  const dial = { cx: 230, cy: 270, r: 110 };
  const [x0, y0, x1, y1] = HUD.gear.map((v, i) => (i % 2 ? 270 : 230) + v * 110);
  const w = x1 - x0, h = y1 - y0;
  // "1": a bar in the middle; "7": a bar on top and one down the right
  const one = [[x0 + 0.4 * w, y0 + 0.1 * h, x0 + 0.6 * w, y0 + 0.9 * h]];
  const seven = [[x0 + 0.1 * w, y0 + 0.1 * h, x0 + 0.9 * w, y0 + 0.25 * h], [x0 + 0.7 * w, y0 + 0.1 * h, x0 + 0.9 * w, y0 + 0.9 * h]];
  const tpl = { gear: { 1: digitCells(picture({ blocks: one }), dial, HUD.gear), 7: digitCells(picture({ blocks: seven }), dial, HUD.gear) } };
  assert.equal(matchDigit(digitCells(picture({ blocks: seven, fill: 0.6 }), dial, HUD.gear), tpl.gear).label, '7');
  assert.equal(readHud(picture({ blocks: one, fill: 0.2 }), dial, tpl).gear, '1');
});

test('hud: the game\'s smoothing of the arc is undone from the frames so far', () => {
  // the true value steps from 0.2 to 0.6; the game shows it through a 100 ms lag
  const tau = 0.1, dt = 1 / 30, u = new Unsmooth(tau);
  let shown = 0.2, out = null;
  for (let i = 0; i < 30; i++) {
    const truth = i < 10 ? 0.2 : 0.6;
    shown += (truth - shown) * (1 - Math.exp(-dt / tau));
    out = u.push(i * dt, shown);
    if (i === 13) assert.ok(Math.abs(out - 0.6) < 0.06, `3 frames after the step: ${out} (shown ${shown.toFixed(3)})`);
  }
  assert.ok(Math.abs(out - 0.6) < 0.01);
  assert.equal(u.push(2, null), null);
});
