// Many settings tried at once on the drive-all recordings, against the game's own rpm: the tone maps'
// (relearned for each setting) and the detectors' (with the learned maps). Like eval-recordings, fair:
// each recording is scored with the tone map learned from the car's other camera, and its curve.
//
//   npm run tune -- --grid tones          tone map settings: bands, orders, tolerance, floor
//   npm run tune -- --grid rule           the tone rule (margin, sure, fits) and firingMargin/firingClear
//   npm run tune -- --grid path           the path's costs and look-backs
//   npm run tune -- --grid FILE.json      [{ "name", "tones": {TONES changes}, "cfg": {pipeline settings} }, …]
//   --cars "Stratos,Camaro"               only those cars
//
// One job per setting and car (its two recordings), all of them on a pool of workers (one per core
// but one): a setting that changes TONES relearns the car's two maps (~30 s a setting on 14 cores),
// one that does not uses the learned ones (samples/dr2/car-profiles.json; ~20 s). The first setting is
// always "as it stands". The sound's delay behind each recording's telemetry is measured once
// (recordings/.delays.json). Change TONES or the defaults only after a setting wins here AND does
// not cost the clips (npm run eval-rpm, -- --tones split).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const DELAYS = path.join(REC, '.delays.json'), TOL = 0.06, LOW = 4000;

const range = (a, b, s) => { const r = []; for (let x = a; x <= b; x += s) r.push(x); return r; };
const GRIDS = {
  tones: () => {
    const edges = { wide: [1500, 2500, 3500, 4500, 5500, 6500, 7500, 8500], '1000': range(1500, 9500, 1000).concat([]), '750': range(1250, 9500, 750), '500': range(1000, 9500, 500) };
    edges['1000'] = range(1000, 10000, 1000);
    const out = [];
    for (const [e, list] of Object.entries(edges)) for (const orders of [12, 16, 24]) out.push({ name: `bands ${e}, orders ${orders}`, tones: { edges: list, orders } });
    for (const tol of [0.02, 0.045]) out.push({ name: `tol ${tol}`, tones: { tol } });
    for (const floorDb of [25, 55]) out.push({ name: `floor ${floorDb} dB`, tones: { floorDb } });
    for (const sdFloor of [2, 4.5]) out.push({ name: `sdFloor ${sdFloor}`, tones: { sdFloor } });
    for (const minFrames of [20, 80]) out.push({ name: `minFrames ${minFrames}`, tones: { minFrames } });
    return out;
  },
  rule: () => {
    const out = [];
    for (const margin of [0.6, 1.2, 2]) for (const sure of [1.5, 2, 3]) for (const fits of [2.5, 3.5, 5]) {
      if (margin === 1.2 && sure === 2 && fits === 3.5) continue;
      out.push({ name: `margin ${margin}, sure ${sure}, fits ${fits}`, cfg: { toneRule: { margin, sure, fits } } });
    }
    for (const firingMargin of [2, 4, 6]) out.push({ name: `firingMargin ${firingMargin}`, cfg: { firingMargin } });
    for (const firingClear of [3, 7]) out.push({ name: `firingClear ${firingClear}`, cfg: { firingClear } });
    for (const firingNear of [0.15, 0.35]) out.push({ name: `firingNear ${firingNear}`, cfg: { firingNear } });
    for (const firingSwitch of [0.25, 1]) out.push({ name: `firingSwitch ${firingSwitch}`, cfg: { firingSwitch } });
    return out;
  },
  path: () => {
    const out = [];
    for (const look of [0, 0.015, 0.05, 0.08]) out.push({ name: `look ${look}`, cfg: { look } });
    for (const [k, vs] of Object.entries({ twice: [0.05, 0.2], quarter: [0.1, 0.4], half: [0.15, 0.6], jump: [6, 15], cap: [3, 8], ease: [1.5, 3], reach: [5, 12] }))
      for (const v of vs) out.push({ name: `path ${k} ${v}`, cfg: { pathRule: { [k]: v } } });
    return out;
  },
};

if (isMainThread) {
  const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
  const g = opt('grid', 'rule');
  const grid = [{ name: 'as it stands' }, ...(GRIDS[g] ? GRIDS[g]() : JSON.parse(readFileSync(g, 'utf8')))];
  const only = opt('cars') ? opt('cars').split(',').map(s => s.trim().toLowerCase()) : null;
  // each car's latest chase-far and cockpit recordings
  const latest = new Map();
  for (const f of readdirSync(REC).filter(f => f.endsWith('.drive.json')).sort()) {
    let d; try { d = JSON.parse(readFileSync(path.join(REC, f), 'utf8')); } catch { continue; }
    if (d.program !== 'tier-a' || d.error || !['chase-far', 'cockpit'].includes(d.camera)) continue;
    if (only && !only.some(o => d.car.toLowerCase().includes(o))) continue;
    if (!latest.has(d.car)) latest.set(d.car, {});
    latest.get(d.car)[d.camera] = path.join(REC, f.replace(/\.drive\.json$/, '.wav'));
  }
  const cars = [...latest].filter(([, r]) => r['chase-far'] && r.cockpit).map(([car, r]) => ({ car, wavs: [r['chase-far'], r.cockpit] }));
  const delays = existsSync(DELAYS) ? JSON.parse(readFileSync(DELAYS, 'utf8')) : {};
  const pool = async (jobs, label) => {
    const out = [];
    let next = 0;
    const t0 = Date.now();
    await new Promise(done => {
      const n = Math.min(jobs.length, Math.max(1, cpus().length - 1));
      let running = n;
      for (let w = 0; w < n; w++) {
        const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { delays } });
        const feed = () => { if (next < jobs.length) worker.postMessage(jobs[next++]); else { worker.terminate(); if (--running === 0) done(); } };
        worker.on('message', r => { out.push(r); process.stderr.write(`\r  ${label}: ${out.length} of ${jobs.length} (${Math.round((Date.now() - t0) / 1000)} s)…`); feed(); });
        worker.on('error', e => { console.error(`\n${e.stack}`); process.exit(1); });
        feed();
      }
    });
    process.stderr.write('\n');
    return out;
  };
  // 1. the delays not measured yet
  const missing = cars.flatMap(c => c.wavs).filter(w => delays[path.basename(w)] == null);
  if (missing.length) {
    for (const r of await pool(missing.map(wav => ({ kind: 'delay', wav })), 'delays')) delays[r.wav] = r.delay;
    writeFileSync(DELAYS, JSON.stringify(delays) + '\n');
  }
  // 2. every setting × car; car first, so that the workers read each car's sound at about the same time
  const jobs = [];
  for (const c of cars) grid.forEach((s, i) => jobs.push({ kind: 'score', i, setting: s, car: c.car, wavs: c.wavs }));
  const results = await pool(jobs, `${grid.length} settings × ${cars.length} cars`);
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0), pct = x => `${Math.round(100 * x)}%`;
  const byRec = i => results.filter(r => r.i === i).flatMap(r => r.recs);
  const base = new Map(byRec(0).map(r => [r.wav, r.right]));
  const rows = grid.map((s, i) => {
    const recs = byRec(i);
    return { name: s.name, right: mean(recs.map(r => r.right)), low: mean(recs.map(r => r.low).filter(x => x != null)), high: mean(recs.map(r => r.high).filter(x => x != null)),
      under: recs.filter(r => r.right < 0.5).length, up: recs.filter(r => r.right - base.get(r.wav) >= 0.05).length, down: recs.filter(r => base.get(r.wav) - r.right >= 0.05).length, s };
  }).sort((a, b) => b.right - a.right);
  console.log(`| setting | right | below ${LOW} | above | under 50% | up 5+ / down 5+ |\n|---|---|---|---|---|---|`);
  for (const r of rows) console.log(`| ${r.name === 'as it stands' ? '**as it stands**' : r.name} | ${pct(r.right)} | ${pct(r.low)} | ${pct(r.high)} | ${r.under} | ${r.up} / ${r.down} |`);
  const file = path.join(REC, `tune-${g.replace(/\W+/g, '_')}.json`);
  writeFileSync(file, JSON.stringify(rows.map(({ s, ...r }) => ({ ...r, setting: s })), null, 1) + '\n');
  console.log(`\n${results.length} jobs, ${cars.length} cars. Written: ${path.relative(ROOT, file)}`);
} else {
  const { scoreRecording } = await import('./eval-recording.js');
  const { readWav } = await import('./lib/audio.js');
  const { readTelemetry } = await import('./lib/recording.js');
  const { learnTones } = await import('./lib/tone-learn.js');
  const { mergeCurves, soundRpm } = await import('../public/detectors/curve.js');
  const { TONES, setTones } = await import('../public/detectors/tones.js');
  const DEFAULT_TONES = structuredClone(TONES);
  const profiles = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2/car-profiles.json'), 'utf8')).cars;
  const list = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars;
  const { delays } = workerData;
  const load = wav => {
    const base = wav.replace(/\.wav$/, ''), { fs, samples } = readWav(wav), { meta, rows } = readTelemetry(base);
    const listed = list.find(c => c.car === meta.car);
    meta.cylinders = listed?.cylinders ?? meta.cylinders; meta.scale = listed?.scale ?? null; // as the page
    return { fs, samples, meta, rows, part: profiles[meta.carKey]?.parts?.find(p => p.source === path.basename(wav)) };
  };
  // the telemetry's rpm at a moment of the sound, where the revs do not move too fast (as tools/cars.js)
  const rpmAtOf = (rows, delay, curve) => t => {
    const u = t - delay;
    let lo = 0, hi = rows.length - 1;
    if (u < rows[0].t || u > rows[hi].t) return null;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m].t <= u) lo = m; else hi = m - 1; }
    const a = rows[lo], b = rows[Math.min(rows.length - 1, lo + 1)];
    if (!(a.rpm > 0) || b.t - a.t > 0.15) return null;
    const w = b.t > a.t ? (u - a.t) / (b.t - a.t) : 0, rpm = a.rpm + w * (b.rpm - a.rpm), far = rows[Math.min(rows.length - 1, lo + 6)];
    return far.t > a.t && Math.abs(Math.log(far.rpm / a.rpm)) / (far.t - a.t) > 1.5 ? null : soundRpm(curve, rpm); // at the sound's rpm, as learn-cars
  };
  const share = (rs, f) => { const a = rs.filter(f); return a.length ? a.filter(r => r.f > 0 && Math.abs(r.f / r.tr - 1) <= TOL).length / a.length : null; };
  parentPort.on('message', job => {
    if (job.kind === 'delay') {
      const { fs, samples, meta, rows } = load(job.wav);
      parentPort.postMessage({ wav: path.basename(job.wav), delay: scoreRecording({ fs, samples, rows, meta }).delay });
      return;
    }
    const { setting } = job;
    setTones({ ...structuredClone(DEFAULT_TONES), ...(setting.tones ?? {}) });
    const recs = job.wavs.map(load);
    // each recording's tone map: learned again under this setting's TONES, else the learned one
    const maps = recs.map((r, k) => {
      if (!setting.tones) return r.part?.tones ?? null;
      const { map, frames } = learnTones(r.samples, r.fs, r.meta.cylinders, { rpmAt: rpmAtOf(r.rows, delays[path.basename(job.wavs[k])] ?? 0.1, r.part?.curve) });
      return frames >= TONES.minFrames ? map : null;
    });
    const out = recs.map((r, k) => {
      const o = 1 - k, map = maps[o], curve = mergeCurves([recs[o].part?.curve].filter(Boolean));
      const s = scoreRecording({ fs: r.fs, samples: r.samples, rows: r.rows, meta: r.meta, cfg: setting.cfg ?? {}, prepare: pipe => {
        if (map) pipe.tones = { [r.meta.carKey]: [map] };
        if (curve) pipe.curves = { [r.meta.carKey]: curve };
      } });
      return { wav: path.basename(job.wavs[k]), right: share(s.ratios, () => true) ?? 0, low: share(s.ratios, x => x.tr < LOW), high: share(s.ratios, x => x.tr >= LOW) };
    });
    parentPort.postMessage({ i: job.i, car: job.car, recs: out });
  });
}
