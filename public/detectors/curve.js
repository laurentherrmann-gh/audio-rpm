// A car's sound → rpm curve: the game's engine sound need not be at the game's rpm (the BMW E30's is
// 5% above it at idle and 11% below near the limiter, on every camera alike). Learned from recordings
// with the game's telemetry (tools/cars.js, from eval-recording's bands: the combined rpm ÷ the
// telemetry's, median where the revs hold steady), one curve per car whatever the camera
// (docs/automation.md, "Cameras"). The pipeline turns the combined rpm, which follows the sound, into
// the game's rpm with it.

/** Bands with fewer steady moments than this, all recordings together, are left out. */
export const CURVE_MIN_MOMENTS = 15;

/**
 * One curve from the bands of several recordings ({ lo, hi, n, ratio }: game rpm, moments, sound ÷
 * game): per band, the median of the recordings' ratios weighted by their moments. Returns points
 * [sound rpm, game ÷ sound] in order of sound rpm, or null when nothing is left.
 */
export function mergeCurves(parts) {
  const bands = new Map();
  for (const part of parts || []) for (const b of part || []) {
    if (!(b.ratio > 0 && b.n > 0)) continue;
    const k = `${b.lo}-${b.hi}`;
    if (!bands.has(k)) bands.set(k, { mid: (b.lo + b.hi) / 2, all: [] });
    bands.get(k).all.push(b);
  }
  const points = [];
  for (const { mid, all } of bands.values()) {
    const n = all.reduce((a, b) => a + b.n, 0);
    if (n < CURVE_MIN_MOMENTS) continue;
    all.sort((a, b) => a.ratio - b.ratio);
    let seen = 0, ratio = all[0].ratio;
    for (const b of all) { seen += b.n; if (seen >= n / 2) { ratio = b.ratio; break; } }
    points.push([mid * ratio, 1 / ratio]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return points.length ? points : null;
}

/**
 * The other way, from one recording's bands ({ lo, hi, ratio }: game rpm, sound ÷ game): the rpm the
 * sound is at for a game rpm, straight between the bands' middles, flat beyond. Tone maps are learned
 * at it (tools/cars.js): the pipeline looks them up at the sound's rpm, and a car whose sound is 30%
 * above its rpm (the Impreza 1995 at idle) has its firing tone at order 5.2 of the game's rpm, not 4.
 */
export function soundRpm(bands, game) {
  const b = (bands || []).filter(x => x.ratio > 0).map(x => [(x.lo + x.hi) / 2, x.ratio]).sort((p, q) => p[0] - q[0]);
  if (!b.length || !(game > 0)) return game;
  if (game <= b[0][0]) return game * b[0][1];
  if (game >= b.at(-1)[0]) return game * b.at(-1)[1];
  let i = 1;
  while (b[i][0] < game) i++;
  const [x0, r0] = b[i - 1], [x1, r1] = b[i];
  return game * (r0 + ((game - x0) / (x1 - x0)) * (r1 - r0));
}

/** The game's rpm for a sound rpm: the curve's factor, straight between its points, flat beyond its ends. */
export function gameRpm(points, rpm) {
  if (!points?.length || !(rpm > 0)) return rpm;
  if (rpm <= points[0][0]) return rpm * points[0][1];
  const last = points.at(-1);
  if (rpm >= last[0]) return rpm * last[1];
  let i = 1;
  while (points[i][0] < rpm) i++;
  const [x0, f0] = points[i - 1], [x1, f1] = points[i];
  return rpm * (f0 + ((rpm - x0) / (x1 - x0)) * (f1 - f0));
}
