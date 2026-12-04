// Reading DiRT Rally 2.0's HUD: the instrument cluster in the lower right corner of the picture (the
// game's OSD Settings, Instrument Cluster). Works on a picture as the browser's canvas gives it
// ({ width, height, data: RGBA }), from a capture card or the game's window; tools/hud.js learns and
// measures it on recordings with the HUD's frames (npm run record --frames).
//
// The dial: a white arc fills a ring clockwise from 0 at 225° (lower left) to the dial's top value at
// −45° (lower right), 270° in all; the arc's end is the rpm. The game smooths it (a needle's inertia:
// a first-order lag of about 100 ms), which `Unsmooth` undoes. In the middle: the gear (one large
// digit) and the speed (three digits, leading zeros greyed). Everything is placed relative to the
// ring's centre and radius, found once (`findDial`), so the picture's size does not matter.

export const HUD = {
  sweep: 270, start: 225,          // the arc: degrees, 0° = right, counter-clockwise
  ring: [0.94, 1.065],             // the arc's band, × the ring's radius (its middle)
  white: 200, grey: 40,            // a white pixel: every channel above `white`, channels within `grey`
  step: 0.25,                      // degrees between looks along the ring
  startGap: 5,                     // degrees from 0 within which the arc may have a gap
  tau: 0.1,                        // the game's smoothing of the arc, s
  // boxes as [x0, y0, x1, y1] × the radius from the centre (y down)
  // (measured on the frames: at a radius of 117 px the speed's digits are 24 px wide, side by side)
  gear: [-0.42, -0.33, -0.07, 0.26],
  speed: [[0.05, -0.35, 0.275, 0.04], [0.255, -0.35, 0.48, 0.04], [0.46, -0.35, 0.685, 0.04]],
  grid: [10, 16],                  // a digit is compared as this many samples across and down
};

const isWhite = (d, o) => {
  const r = d[o], g = d[o + 1], b = d[o + 2];
  return r > HUD.white && g > HUD.white && b > HUD.white && Math.max(r, g, b) - Math.min(r, g, b) < HUD.grey;
};

/**
 * The dial's top value (rpm at the end of its 270°) for a car's redline: the next of 8,000, 10,000 and
 * 16,000 above it (all 52 cars: a redline under 8,000 has an 8,000 dial, 8,000 to 9,500 a 10,000 one,
 * the Speedcar's 15,265 a 16,000 one).
 */
export function dialTop(redline) {
  return [8000, 10000, 16000, 20000].find(top => top > redline) ?? 20000;
}

/** A circle through points: [cx, cy, r] (least squares on x² + y² = a·x + b·y + c). */
function circleThrough(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  for (const [x, y] of pts) { const z = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z; }
  const M = [[sxx, sxy, sx, sxz], [sxy, syy, sy, syz], [sx, sy, pts.length, sz]];
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const f = M[j][i] / M[i][i]; for (let k = i; k < 4; k++) M[j][k] -= f * M[i][k]; }
  const s = [0, 0, 0];
  for (let i = 2; i >= 0; i--) { let v = M[i][3]; for (let k = i + 1; k < 3; k++) v -= M[i][k] * s[k]; s[i] = v / M[i][i]; }
  const cx = s[0] / 2, cy = s[1] / 2;
  return [cx, cy, Math.sqrt(s[2] + cx * cx + cy * cy)];
}

/**
 * Where the dial is: { cx, cy, r } in the picture's pixels (r the middle of the arc's band), from
 * pictures where the arc is long (the revs up). `guess` is where to start ({ cx, cy, r }; by default
 * the cluster's place in the lower right corner as tools/mac/frames.swift crops the game's window).
 */
export function findDial(images, guess = null) {
  const pts = [];
  for (const img of images) {
    const { width: W, height: H, data } = img;
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (isWhite(data, (y * W + x) * 4)) pts.push([x, y]);
  }
  if (pts.length < 50) return null;
  const { width: W, height: H } = images[0];
  let { cx, cy, r } = guess ?? { cx: 0.57 * W, cy: 0.66 * H, r: 0.26 * H };
  for (let it = 0; it < 12; it++) {
    const near = pts.filter(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r) < 0.15 * r);
    if (near.length < 30) return null;
    [cx, cy, r] = circleThrough(near);
  }
  // the band's middle, from the white pixels' radii
  const rs = pts.map(([x, y]) => Math.hypot(x - cx, y - cy)).filter(d => Math.abs(d - r) < 0.15 * r).sort((a, b) => a - b);
  const r0 = rs[Math.floor(rs.length * 0.05)], r1 = rs[Math.floor(rs.length * 0.95)];
  return { cx, cy, r: (r0 + r1) / 2 };
}

/**
 * How far the arc goes, 0 (empty) to 1 (the dial's top value), or null when there is no arc to see
 * (no HUD, a menu). The arc is followed clockwise from 0 until it stops.
 */
export function readArc(img, dial) {
  const { width: W, height: H, data } = img, { cx, cy, r } = dial;
  const r0 = HUD.ring[0] * r, r1 = HUD.ring[1] * r, dr = Math.max(1, (r1 - r0) / 6);
  let last = null, gap = 0;
  const gapMax = Math.ceil(1.5 / HUD.step);
  for (let a = HUD.start; a >= HUD.start - HUD.sweep; a -= HUD.step) {
    const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180);
    let w = 0, n = 0;
    for (let rr = r0; rr <= r1; rr += dr) {
      const x = Math.round(cx + rr * c), y = Math.round(cy - rr * s);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      w += isWhite(data, (y * W + x) * 4); n++;
    }
    // (a gap is allowed in the first degrees: on the bonnet camera the white bonnet touches the ring
    // just before 0 and the arc's own edge leaves 2° unlit after it, which read as an empty dial)
    if (n && w / n > 0.5) { last = a; gap = 0; } else if (last !== null && ++gap > gapMax && HUD.start - a > HUD.startGap) break;
    else if (last === null && HUD.start - a > 12) return null; // nothing white at 0: no dial
  }
  return last === null ? null : (HUD.start - last) / HUD.sweep;
}

/** A digit's box sampled on HUD.grid, brightness 0..1, made zero-mean and unit-norm (so a greyed zero matches a white one). */
export function digitCells(img, dial, box) {
  const { width: W, height: H, data } = img, { cx, cy, r } = dial, [gw, gh] = HUD.grid;
  const out = new Float32Array(gw * gh);
  const x0 = cx + box[0] * r, y0 = cy + box[1] * r, bw = (box[2] - box[0]) * r, bh = (box[3] - box[1]) * r;
  // each cell: the mean over the pixels it covers
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    let s = 0, n = 0;
    const xa = Math.floor(x0 + i * bw / gw), xb = Math.max(xa + 1, Math.floor(x0 + (i + 1) * bw / gw));
    const ya = Math.floor(y0 + j * bh / gh), yb = Math.max(ya + 1, Math.floor(y0 + (j + 1) * bh / gh));
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const o = (y * W + x) * 4; s += (data[o] + data[o + 1] + data[o + 2]) / 765; n++;
    }
    out[j * gw + i] = n ? s / n : 0;
  }
  let m = 0; for (const v of out) m += v; m /= out.length;
  let q = 0; for (let k = 0; k < out.length; k++) { out[k] -= m; q += out[k] * out[k]; }
  const norm = Math.sqrt(q);
  if (norm < 1e-3) return null; // a flat box: nothing written there
  for (let k = 0; k < out.length; k++) out[k] /= norm;
  return out;
}

/** The template most like the cells: { label, score (correlation, −1..1), next (the runner-up's) }. */
export function matchDigit(cells, templates) {
  if (!cells) return null;
  let best = null, next = -1;
  for (const [label, t] of Object.entries(templates)) {
    let s = 0; for (let k = 0; k < cells.length; k++) s += cells[k] * t[k];
    if (!best || s > best.score) { if (best) next = Math.max(next, best.score); best = { label, score: s }; }
    else next = Math.max(next, s);
  }
  return best && { ...best, next };
}

/**
 * The speed's templates for one position (0: hundreds): that position's own (the hundreds' zero is
 * greyed, and a bright zero in the units looked more like the eights than like it), and for a digit
 * the position never showed, the ones of all positions.
 */
export function speedTemplates(templates, k) {
  return { ...(templates?.speed ?? {}), ...(templates?.[`speed${k}`] ?? {}) };
}

/**
 * Everything the cluster shows: { arc (0..1 | null), gear ('N', 'R', '1'…| null), speed (km/h | null) }.
 * `templates`: { gear: { label: cells }, speed: { digit: cells } }, learned by tools/hud.js; a digit
 * scoring below `min` is not trusted.
 */
export function readHud(img, dial, templates, min = 0.7) {
  const arc = readArc(img, dial);
  const g = templates?.gear ? matchDigit(digitCells(img, dial, HUD.gear), templates.gear) : null;
  let speed = null;
  if (templates?.speed) {
    const ds = HUD.speed.map((b, k) => matchDigit(digitCells(img, dial, b), speedTemplates(templates, k)));
    if (ds.every(d => d && d.score >= min)) speed = Number(ds.map(d => d.label).join(''));
  }
  return { arc, gear: g && g.score >= min ? g.label : null, speed };
}

/**
 * The arc as the game had it before its smoothing: value + tau × its slope since the frame before
 * (nothing from later frames: no lag added). Frames more than `gap` s apart start over.
 */
export class Unsmooth {
  constructor(tau = HUD.tau, gap = 0.1) { this.tau = tau; this.gap = gap; this.prev = null; }
  push(t, v) {
    if (v === null || v === undefined) { this.prev = null; return null; }
    const p = this.prev;
    this.prev = { t, v };
    if (!p || t - p.t > this.gap || t <= p.t) return v;
    return v + this.tau * (v - p.v) / (t - p.t);
  }
}
