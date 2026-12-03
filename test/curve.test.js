import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCurves, gameRpm, CURVE_MIN_MOMENTS } from '../public/detectors/curve.js';
import { loadProfiles } from '../public/detectors/car-id.js';
import { Pipeline } from '../public/pipeline.js';

// The BMW E30's, as learned from its recordings: the sound 5% above the game's rpm at idle, 11% below near the limiter
const e30 = [{ lo: 1000, hi: 1500, n: 1300, ratio: 1.047 }, { lo: 4500, hi: 5000, n: 50, ratio: 0.916 }, { lo: 8500, hi: 9000, n: 200, ratio: 0.886 }];

test('a curve from several recordings: per band, the median of their ratios weighted by their moments', () => {
  const points = mergeCurves([e30, [{ lo: 4500, hi: 5000, n: 10, ratio: 0.95 }, { lo: 8500, hi: 9000, n: 300, ratio: 0.876 }], [{ lo: 6000, hi: 6500, n: CURVE_MIN_MOMENTS - 1, ratio: 0.9 }]]);
  assert.equal(points.length, 3, 'a band with too few moments in all is left out');
  const [idle, mid, top] = points;
  assert.ok(Math.abs(idle[0] - 1250 * 1.047) < 1e-6 && Math.abs(idle[1] - 1 / 1.047) < 1e-9, 'at the sound rpm of the band, the factor back to the game');
  assert.ok(Math.abs(mid[1] - 1 / 0.916) < 1e-9, 'the recording with more moments carries the band');
  assert.ok(Math.abs(top[1] - 1 / 0.876) < 1e-9);
  assert.equal(mergeCurves([]), null);
});

test('the game rpm from the sound: the factor straight between the points, flat beyond the ends', () => {
  const points = mergeCurves([e30]);
  assert.ok(Math.abs(gameRpm(points, 1250 * 1.047) - 1250) < 1e-6, 'idle as the game has it');
  assert.ok(Math.abs(gameRpm(points, 8750 * 0.886) - 8750) < 1e-6, 'the limiter as the game has it');
  assert.ok(Math.abs(gameRpm(points, 500) - 500 / 1.047) < 1e-6, 'below: the lowest point\'s factor');
  assert.ok(Math.abs(gameRpm(points, 9500) - 9500 / 0.886) < 1e-6, 'above: the highest point\'s factor');
  const between = gameRpm(points, 3000) / 3000;
  assert.ok(between > 1 / 1.047 && between < 1 / 0.916, `in between, between the factors (${between.toFixed(3)})`);
  assert.equal(gameRpm(null, 4000), 4000, 'no curve: as heard');
  assert.equal(gameRpm(points, 0), 0);
});

test('the pipeline gives the picked car\'s combined rpm as the game\'s, keeping the sound\'s; other cars and curve: false as heard', () => {
  const profiles = loadProfiles({ cars: {
    e30: { car: 'BMW E30', n: 1, cylinders: 4, parts: [{ centroids: [[0, 0]], spread: 1, curve: e30 }] },
    other: { car: 'Other', n: 2, cylinders: 4, parts: [{ centroids: [[1, 1]], spread: 1 }] },
  } });
  assert.ok(profiles.cars.e30.curve && !profiles.cars.other.curve);
  const pipe = new Pipeline(48000, 4, { car: 'pick', carKey: 'e30' });
  pipe.setCars(profiles);
  const heard = { rpm: 8750 * 0.886, source: 'pitch', coast: false };
  const g = pipe.toGame(heard);
  assert.ok(Math.abs(g.rpm - 8750) < 1e-6, `the game's rpm (${g.rpm})`);
  assert.equal(g.sound, heard.rpm, 'and the sound\'s, kept');
  pipe.configure({ carKey: 'other' });
  assert.equal(pipe.toGame(heard).rpm, heard.rpm, 'a car without a curve: as heard');
  pipe.configure({ carKey: 'e30', curve: false });
  assert.equal(pipe.toGame(heard).rpm, heard.rpm, 'curve off: as heard');
  assert.equal(pipe.toGame({ rpm: null, source: '' }).rpm, null, 'no reading stays none');
});
