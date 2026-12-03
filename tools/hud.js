// The HUD reader (public/detectors/hud.js), learned and measured on the recordings with HUD frames
// (npm run drive-all -- --pull --frames): per car, where the dial is and its scale (the arc against
// the telemetry's rpm); the digits' templates from the moments the gear and the speed are steady;
// then each car read with the templates of the other cars: the gear and the speed right, the rpm's
// error and its lag against the telemetry.
//
//   npm run hud                  learn and measure → samples/dr2-hud.json, recordings/hud-results.md
//   npm run hud -- FILE.wav…     only these recordings (no file written)
//   npm run hud -- --sound       also the sound against the dial at each moment (slower: replays the sound)
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUD, findDial, readArc, digitCells, matchDigit, speedTemplates, Unsmooth } from '../public/detectors/hud.js';
import { readFrames, openPictures } from './lib/frames.js';
import { readPackets } from './gear-ratios.js';
import { scoreFile } from './eval-recording.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const OUT = path.join(ROOT, 'samples/dr2-hud.json'), MD = path.join(REC, 'hud-results.md');
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');

/** The telemetry at time T: rpm (linear between packets), gear, speed (km/h). */
function telemetryAt(ps, speedOf = p => 3.6 * p.speed) {
  return T => {
    let lo = 0, hi = ps.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ps[m].t <= T) lo = m; else hi = m; }
    const a = ps[lo], b = ps[hi], f = b.t > a.t ? Math.min(1, Math.max(0, (T - a.t) / (b.t - a.t))) : 0;
    return { rpm: a.rpm + (b.rpm - a.rpm) * f, gear: a.gear, kmh: speedOf(a) + (speedOf(b) - speedOf(a)) * f };
  };
}
/** The telemetry's rpm through the game's smoothing (a first-order lag of tau). */
function smoothed(ps, tau) {
  const out = []; let v = ps[0]?.rpm ?? 0;
  for (let i = 0; i < ps.length; i++) { const dt = i ? ps[i].t - ps[i - 1].t : 0; v += (ps[i].rpm - v) * (1 - Math.exp(-dt / tau)); out.push({ ...ps[i], rpm: v }); }
  return out;
}
// The speed the HUD shows: the driven wheels' (a gearbox speedometer, as in a real car; the E30's rear
// wheels, not the car), as samples/dr2-gearing.json says which they are. SPEED_LAG: how late it shows it.
const GEARING = (() => { try { return JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-gearing.json'), 'utf8')).cars; } catch { return {}; } })();
const SPEED_LAG = Number(process.env.SPEED_LAG ?? 0.03), SPEED_ROUND = process.env.SPEED_ROUND ?? 'floor';
const shownSpeed = car => {
  const d = GEARING[car]?.driven ?? 'all';
  return p => 3.6 * (d === 'rear' ? (p.wheels[0] + p.wheels[1]) / 2 : d === 'front' ? (p.wheels[2] + p.wheels[3]) / 2 : p.wheels.reduce((a, b) => a + b, 0) / 4);
};
const SPEED_TAU = Number(process.env.SPEED_TAU ?? 0.1);
/** The packets with `shownKmh`: the driven wheels' speed, through the HUD's smoothing (SPEED_TAU, s). */
function withShown(ps, car) {
  const of = shownSpeed(car); let v = null;
  return ps.map((p, i) => { const x = of(p), dt = i ? p.t - ps[i - 1].t : 0; v = v === null || !SPEED_TAU ? x : v + (x - v) * (1 - Math.exp(-dt / SPEED_TAU)); return { ...p, shownKmh: v }; });
}
const shown = v => (SPEED_ROUND === 'round' ? Math.round(v) : Math.floor(v));
const gearLabel = g => (g === 0 ? 'N' : g < 0 || g === 10 ? 'R' : String(g));

/** One recording's frames read: { car, frames: [{ t, arc, gear: cells, speed: [cells×3] }], dial, size }. */
function readRecording(wav, common = null) {
  const base = wav.replace(/\.wav$/, ''), meta = JSON.parse(readFileSync(base + '.json', 'utf8'));
  const ps = readPackets(base + '.telemetry.bin'), at = telemetryAt(ps);
  const frames = readFrames(base + '.frames.bin'), pics = openPictures(frames);
  try {
    // the dial, on the frames where the revs were highest
    const high = frames.map((f, i) => ({ i, rpm: at(f.t - 0.15).rpm })).sort((a, b) => b.rpm - a.rpm).slice(0, 8);
    const own = findDial(high.map(h => pics.picture(h.i)));
    if (!own) return { car: meta.car, error: 'no dial found' };
    // pass 1 finds each car's dial; pass 2 reads every car with the same one (the HUD is the same for
    // all: the differences between the cars' fits are the fit's, a few pixels, enough to shift the digits)
    if (!common) return { car: meta.car, wav, dial: own };
    const dial = common;
    const out = [];
    let size = null;
    for (let i = 0; i < frames.length; i++) {
      const img = pics.picture(i); size ??= [img.width, img.height];
      out.push({ t: frames[i].t, arc: readArc(img, dial), gear: digitCells(img, dial, HUD.gear), speed: HUD.speed.map(b => digitCells(img, dial, b)) });
    }
    return { car: meta.car, wav, ps, dial, size, frames: out };
  } finally { pics.close(); }
}

/** The dial's scale: rpm = top × arc + off, fitted to the smoothed telemetry `lag` s earlier. */
function fitScale(r) {
  const sm = telemetryAt(smoothed(r.ps, HUD.tau)), ok = r.frames.filter(f => f.arc !== null && f.t > r.ps[0].t + 0.3 && f.t < r.ps.at(-1).t - 0.3);
  let best = null;
  for (let lag = -0.05; lag <= 0.1001; lag += 0.005) {
    const xs = ok.map(f => f.arc), ys = ok.map(f => sm(f.t - lag).rpm), n = xs.length;
    if (n < 20) return null;
    const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
    const top = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0), off = my - top * mx;
    const err = median(xs.map((x, i) => Math.abs(top * x + off - ys[i])));
    if (!best || err < best.err) best = { lag, top, off, err };
  }
  return best;
}

/** Labelled digits of a recording: [{ kind: 'gear'|'speed', label, cells }] where the truth is steady. */
function labelled(r, lag = 0.02) {
  const at = telemetryAt(r.ps), sp = telemetryAt(withShown(r.ps, r.car), p => p.shownKmh), out = [];
  for (const f of r.frames) {
    const T = f.t - lag;
    if (T < r.ps[0].t + 0.5 || T > r.ps.at(-1).t - 0.2) continue;
    const now = at(T), before = at(T - 0.4), after = at(T + 0.1);
    if (f.gear && now.gear === before.gear && now.gear === after.gear) out.push({ kind: 'gear', label: gearLabel(now.gear), cells: f.gear });
    // the number shown, where it is the same whether the HUD shows the speed 20 or 120 ms late (the
    // speed changes all the time in a pull: "steady" would leave only the car standing, all zeros)
    const vs = [SPEED_LAG - 0.05, SPEED_LAG, SPEED_LAG + 0.05].map(L => shown(Math.max(0, sp(f.t - L).kmh)));
    if (vs[0] === vs[1] && vs[1] === vs[2] && vs[0] < 1000) {
      const digits = String(vs[0]).padStart(3, '0');
      f.speed.forEach((c, k) => { if (c) { out.push({ kind: 'speed', label: digits[k], cells: c }); out.push({ kind: `speed${k}`, label: digits[k], cells: c }); } });
    }
  }
  return out;
}

/** Templates: the mean of each label's cells (renormalised). */
function templatesOf(samples) {
  const sums = { gear: {}, speed: {}, speed0: {}, speed1: {}, speed2: {} };
  for (const s of samples) {
    const m = ((sums[s.kind] ??= {})[s.label] ??= new Float32Array(s.cells.length));
    for (let k = 0; k < s.cells.length; k++) m[k] += s.cells[k];
  }
  for (const kind of Object.keys(sums)) for (const [l, m] of Object.entries(sums[kind])) {
    let q = 0; for (const v of m) q += v * v; q = Math.sqrt(q) || 1;
    sums[kind][l] = Array.from(m, v => Number((v / q).toFixed(4)));
  }
  return sums;
}

/** One recording read with templates: gear and speed right, rpm error and lag (arc, and the arc unsmoothed). */
function measure(r, scale, templates) {
  const at = telemetryAt(r.ps), sp = telemetryAt(withShown(r.ps, r.car), p => p.shownKmh), lag = 0.02;
  let gN = 0, gOk = 0, gNone = 0, sN = 0, sOk = 0, sNone = 0, sNear = 0;
  for (const f of r.frames) {
    const T = f.t - lag;
    if (T < r.ps[0].t + 0.5 || T > r.ps.at(-1).t - 0.2) continue;
    const now = at(T), before = at(T - 0.4);
    if (now.gear === before.gear && now.gear === at(T + 0.1).gear) {
      gN++; const m = matchDigit(f.gear, templates.gear);
      if (!m || m.score < 0.7) gNone++; else if (m.label === gearLabel(now.gear)) gOk++;
    }
    const v = Math.max(0, sp(f.t - SPEED_LAG).kmh);
    if (T > r.ps[0].t + 0.5) {
      sN++; const ds = f.speed.map((c, k) => matchDigit(c, speedTemplates(templates, k)));
      if (ds.some(d => !d || d.score < 0.5)) sNone++;
      else { const x = Number(ds.map(d => d.label).join('')); if (x === shown(v)) sOk++; if (Math.abs(x - v) <= 1.5) sNear++; }
    }
  }
  // the rpm: arc × top + off; as it is, and with the smoothing undone; lag that fits best, error then
  const rpmOf = (fr, un) => { const u = new Unsmooth(); return fr.map(f => ({ t: f.t, v: f.arc === null ? null : (un ? u.push(f.t, f.arc) : f.arc) * scale.top + scale.off })).filter(x => x.v !== null && x.t > r.ps[0].t + 0.3 && x.t < r.ps.at(-1).t - 0.3); };
  const errAt = (xs, lg) => xs.map(x => Math.abs(x.v - at(x.t - lg).rpm));
  const best = xs => { let b = null; for (let lg = -0.05; lg <= 0.2001; lg += 0.005) { const e = errAt(xs, lg), m = e.reduce((p, q) => p + q, 0) / e.length; if (!b || m < b.mean) b = { lag: lg, mean: m, med: median(e), p90: [...e].sort((p, q) => p - q)[Math.floor(e.length * 0.9)] }; } return b; };
  return { gear: { n: gN, ok: gOk, none: gNone }, speed: { n: sN, ok: sOk, none: sNone, near: sNear }, arc: best(rpmOf(r.frames, false)), unsmoothed: best(rpmOf(r.frames, true)) };
}

/**
 * What each source says at each frame's moment, against the telemetry's rpm at that same moment (lags
 * included: what SimHub would show): the sound (the pipeline's combined rpm, its latest reading), the
 * dial (unsmoothed), and both (the dial when it is read, else the sound). Right = within 6%.
 */
function compare(r, scale) {
  const { s } = scoreFile(r.wav.replace(/\.wav$/, ''));
  if (!s) return null;
  const at = telemetryAt(r.ps), steps = s.steps, u = new Unsmooth();
  let k = 0; const n = { all: 0, sound: 0, dial: 0, both: 0, read: 0 }, err = { sound: [], dial: [], both: [] };
  for (const f of r.frames) {
    const v = f.arc === null ? u.push(f.t, null) : u.push(f.t, f.arc) * scale.top + scale.off;
    while (k + 1 < steps.length && steps[k + 1].t <= f.t) k++;
    const snd = steps[k] && steps[k].t <= f.t && steps[k].f > 0 ? steps[k].f : null, tr = at(f.t).rpm;
    if (f.t < r.ps[0].t + 0.5 || f.t > r.ps.at(-1).t - 0.2 || !(tr > 0)) continue;
    n.all++;
    const both = v ?? snd;
    const ok = x => x != null && Math.abs(x / tr - 1) <= 0.06;
    if (v != null) n.read++;
    if (ok(snd)) n.sound++; if (ok(v)) n.dial++; if (ok(both)) n.both++;
    if (snd != null) err.sound.push(Math.abs(snd - tr)); if (v != null) err.dial.push(Math.abs(v - tr)); if (both != null) err.both.push(Math.abs(both - tr));
  }
  return { n, err: Object.fromEntries(Object.entries(err).map(([k2, e]) => [k2, median(e)])) };
}

// —— run ——
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const wavs = args.length ? args.map(a => path.resolve(a)) : readdirSync(REC).filter(f => f.endsWith('.frames.bin')).sort().map(f => path.join(REC, f.replace(/\.frames\.bin$/, '.wav')));
// learned and measured on one chase-far recording per car (the latest); the other cameras' recordings
// are read afterwards with what the chase-far ones taught (another car's templates, the car's scale)
const byCar = new Map(), otherCams = [];
for (const w of wavs) {
  if (!existsSync(w.replace(/\.wav$/, '.telemetry.bin'))) continue;
  const meta = JSON.parse(readFileSync(w.replace(/\.wav$/, '.json'), 'utf8'));
  if (meta.camera === 'chase-far' || args.length) byCar.set(meta.car, w); else otherCams.push({ car: meta.car, camera: meta.camera, wav: w });
}
const found = [];
for (const [car, w] of byCar) { const d = readRecording(w); if (d.error) console.log(`${car.padEnd(32)} ${d.error}`); else found.push(d.dial); }
const common = { cx: median(found.map(d => d.cx)), cy: median(found.map(d => d.cy)), r: median(found.map(d => d.r)) };
console.log(`The dial (median of ${found.length} cars): ${common.cx.toFixed(1)}, ${common.cy.toFixed(1)} r ${common.r.toFixed(1)}; the cars' fits within ${Math.max(...found.map(d => Math.hypot(d.cx - common.cx, d.cy - common.cy))).toFixed(1)} px of it, radii ${Math.min(...found.map(d => d.r)).toFixed(1)}–${Math.max(...found.map(d => d.r)).toFixed(1)}`);
const recs = [];
for (const [car, w] of byCar) {
  const t0 = Date.now(), r = readRecording(w, common);
  if (r.error) { console.log(`${car.padEnd(32)} ${r.error}`); continue; }
  r.scale = fitScale(r);
  r.samples = labelled(r);
  recs.push(r);
  console.log(`${car.padEnd(32)} ${r.frames.length} frames, dial at ${r.dial.cx.toFixed(1)}, ${r.dial.cy.toFixed(1)} r ${r.dial.r.toFixed(1)}; scale ${r.scale ? `${Math.round(r.scale.top)} rpm full, ${Math.round(r.scale.off)} off, ${Math.round(r.scale.lag * 1000)} ms, median ${Math.round(r.scale.err)} rpm` : '?'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
if (!recs.length) { console.log('No recording with HUD frames.'); process.exit(0); }

const rows = [], totals = { gN: 0, gOk: 0, gNone: 0, sN: 0, sOk: 0, sNone: 0, sNear: 0 };
for (const r of recs) {
  const others = recs.length > 1 ? recs.filter(x => x !== r) : recs;
  const tpl = templatesOf(others.flatMap(x => x.samples));
  const m = measure(r, r.scale, tpl);
  Object.assign(totals, { gN: totals.gN + m.gear.n, gOk: totals.gOk + m.gear.ok, gNone: totals.gNone + m.gear.none, sN: totals.sN + m.speed.n, sOk: totals.sOk + m.speed.ok, sNone: totals.sNone + m.speed.none, sNear: totals.sNear + m.speed.near });
  r.m = m;
  if (process.argv.includes('--sound')) { r.c = compare(r, r.scale); if (r.c) { const { n, err } = r.c; console.log(`${r.car.padEnd(32)} right at each moment: sound ${pct(n.sound, n.all)} (median error ${Math.round(err.sound)} rpm), dial ${pct(n.dial, n.all)} (${Math.round(err.dial)}; read ${pct(n.read, n.all)}), both ${pct(n.both, n.all)} (${Math.round(err.both)})`); } }
  rows.push(`| ${r.car} | ${Math.round(r.scale.top)} | ${pct(m.gear.ok, m.gear.n)} | ${pct(m.speed.ok, m.speed.n)} | ${Math.round(m.arc.lag * 1000)} ms, ${Math.round(m.arc.med)} / ${Math.round(m.arc.p90)} | ${Math.round(m.unsmoothed.lag * 1000)} ms, ${Math.round(m.unsmoothed.med)} / ${Math.round(m.unsmoothed.p90)} |`);
}
// the other cameras: inside the car the cluster is drawn over the car's own dashboard
const camRows = [];
for (const o of otherCams) {
  const own = recs.find(x => x.car === o.car), r = readRecording(o.wav, common);
  if (r.error || !own) { console.log(`${o.car}, ${o.camera}: ${r.error ?? 'no chase-far recording of this car'}`); continue; }
  const m = measure(r, own.scale, templatesOf(recs.filter(x => x.car !== o.car).flatMap(x => x.samples)));
  const c = process.argv.includes('--sound') ? compare(r, own.scale) : null;
  camRows.push({ camera: o.camera, m, row: `| ${o.car} | ${o.camera} | ${pct(m.gear.ok, m.gear.n)} | ${pct(m.speed.near, m.speed.n)} | ${Math.round(m.unsmoothed.lag * 1000)} ms, ${Math.round(m.unsmoothed.med)} / ${Math.round(m.unsmoothed.p90)} |${c ? ` ${pct(c.n.dial, c.n.all)} (read ${pct(c.n.read, c.n.all)}) |` : ''}` });
  console.log(camRows.at(-1).row);
}
const lagMed = median(recs.map(r => r.m.unsmoothed.lag)), arcLag = median(recs.map(r => r.m.arc.lag));
const summary = `${recs.length} cars. Gear right ${pct(totals.gOk, totals.gN)} of the steady moments (${pct(totals.gNone, totals.gN)} not read); speed right ${pct(totals.sOk, totals.sN)} (within 1.5 km/h ${pct(totals.sNear, totals.sN)}; ${pct(totals.sNone, totals.sN)} not read). The arc ${Math.round(arcLag * 1000)} ms behind the telemetry (median of the cars), median error ${Math.round(median(recs.map(r => r.m.arc.med)))} rpm; unsmoothed ${Math.round(lagMed * 1000)} ms behind, ${Math.round(median(recs.map(r => r.m.unsmoothed.med)))} rpm.`;
const camTable = camRows.length ? `\n## Other cameras\n\nRead with the chase-far recordings' templates (other cars) and the car's scale.\n\n| car | camera | gear right | speed within 1.5 km/h | rpm unsmoothed |${process.argv.includes('--sound') ? ' rpm right at each moment |' : ''}\n|---|---|---|---|---|${process.argv.includes('--sound') ? '---|' : ''}\n${camRows.map(x => x.row).join('\n')}\n` : '';
const md = `# The HUD read (npm run hud)\n\nEach car read with the digits learned on the other cars; its own dial scale. rpm: lag, then error median / p90.\n\n| car | dial top (rpm) | gear right | speed right | arc | arc unsmoothed |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n\n${summary}\n${camTable}`;
console.log('\n' + md);
if (!args.length) {
  writeFileSync(MD, md);
  const all = templatesOf(recs.flatMap(r => r.samples));
  writeFileSync(OUT, JSON.stringify({
    about: 'npm run hud: the HUD reader\'s templates (public/detectors/hud.js; digit cells, HUD.grid) and each car\'s dial: where it was in the frames (tools/mac/frames.swift\'s crop, size), rpm = top × arc + off',
    templates: all,
    cars: Object.fromEntries(recs.map(r => [r.car, { size: r.size, dial: { cx: +r.dial.cx.toFixed(2), cy: +r.dial.cy.toFixed(2), r: +r.dial.r.toFixed(2) }, top: Math.round(r.scale.top), off: Math.round(r.scale.off) }])),
  }) + '\n');
  console.log(`→ ${path.relative(ROOT, OUT)}, ${path.relative(ROOT, MD)}`);
}
