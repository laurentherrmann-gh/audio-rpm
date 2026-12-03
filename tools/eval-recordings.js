// The detectors against the game's own rpm on every recording drive-all made (docs/automation.md):
// the benchmark for a change to the detectors, the tone maps or the fusion, beside eval-rpm (the clips).
//
//   npm run eval-recordings                        every car, chase-far and cockpit
//   npm run eval-recordings -- --cfg '{"look":0}'   with pipeline settings to try
//   npm run eval-recordings -- --cars "Lancia Stratos,Ford Mustang GT4"
//   npm run eval-recordings -- --no-tones          without tone maps (the detectors and the curve)
//   npm run eval-recordings -- --no-curve          without the sound → rpm curves
//   npm run eval-recordings -- --save              also write recordings/results-recordings.md
//   npm run eval-recordings -- --pulls          the pulls instead (drive-all --pull: under load, through
//                                                  the gears), with the maps and curves of the rev holds
//   npm run eval-recordings -- --json FILE         the results per recording, to compare two runs (--vs FILE)
//
// Fair: each recording is scored with the tone maps and curve learned from the car's OTHER camera,
// never from itself (learn-cars learns from both). Moments where the revs hold steady, within 6% of
// the game's rpm, as eval-recording; below and above 4000 rpm apart (low revs are the hard part).
// The recordings are scored in parallel (one worker per core).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), REC = path.join(ROOT, 'recordings');
const TOL = 0.06, LOW = 4000;

if (isMainThread) {
  const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
  const pulls = argv.includes('--pulls'), cfg = opt('cfg') ? JSON.parse(opt('cfg')) : {}, cams = opt('cameras', pulls ? 'chase-far' : 'chase-far,cockpit').split(',');
  const only = opt('cars') ? opt('cars').split(',').map(s => s.trim().toLowerCase()) : null;
  // the latest Tier A recording of each car and camera
  const latest = new Map();
  for (const f of readdirSync(REC).filter(f => f.endsWith('.drive.json')).sort()) {
    let d; try { d = JSON.parse(readFileSync(path.join(REC, f), 'utf8')); } catch { continue; }
    if (d.program !== (pulls ? 'pull' : 'tier-a') || d.error || !cams.includes(d.camera)) continue;
    if (only && !only.some(o => d.car.toLowerCase().includes(o))) continue;
    const wav = path.join(REC, f.replace(/\.drive\.json$/, '.wav'));
    if (existsSync(wav)) latest.set(`${d.car}|${d.camera}`, { car: d.car, camera: d.camera, wav });
  }
  const jobs = [...latest.values()].sort((a, b) => a.car.localeCompare(b.car) || a.camera.localeCompare(b.camera));
  if (!jobs.length) { console.error('No drive-all recordings (npm run drive-all).'); process.exit(1); }
  // --curve-from all: the curve of all the car's recordings, this one included (flattering: to compare
  // ways of merging curves, not to score)
  const flags = { tones: !argv.includes('--no-tones'), curve: !argv.includes('--no-curve'), cams, curveAll: opt('curve-from') === 'all', pulls };
  const t0 = Date.now(), results = [];
  let next = 0;
  await new Promise(done => {
    const n = Math.min(jobs.length, Math.max(1, cpus().length - 1));
    let running = n;
    for (let w = 0; w < n; w++) {
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { cfg, flags } });
      const feed = () => { if (next < jobs.length) worker.postMessage(jobs[next++]); else { worker.terminate(); if (--running === 0) done(); } };
      worker.on('message', r => { results.push(r); process.stderr.write(`\r  ${results.length} of ${jobs.length}…`); feed(); });
      worker.on('error', e => { console.error(`\n${e.stack}`); process.exit(1); });
      feed();
    }
  });
  process.stderr.write('\r' + ' '.repeat(30) + '\r');
  const pct = x => (x == null ? '–' : `${Math.round(100 * x)}%`), mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const byCar = new Map();
  for (const r of results) { if (!byCar.has(r.car)) byCar.set(r.car, {}); byCar.get(r.car)[r.camera] = r; }
  // --vs FILE: the recordings that moved most against an earlier run's --json
  if (opt('vs')) {
    const before = new Map(JSON.parse(readFileSync(opt('vs'), 'utf8')).map(r => [`${r.car}|${r.camera}`, r]));
    const moved = results.map(r => ({ r, d: r.right - (before.get(`${r.car}|${r.camera}`)?.right ?? r.right) })).filter(x => Math.abs(x.d) >= 0.05).sort((a, b) => a.d - b.d);
    console.log(`Against ${opt('vs')}: ${moved.filter(x => x.d > 0).length} recordings up 5 points or more, ${moved.filter(x => x.d < 0).length} down.`);
    for (const { r, d } of moved) console.log(`  ${(d > 0 ? '+' : '') + Math.round(100 * d)}  ${r.car}, ${r.camera}: ${Math.round(100 * (r.right - d))}% → ${Math.round(100 * r.right)}%`);
    console.log('');
  }
  const lines = [`| car | ${cams.join(' | ')} | below ${LOW} rpm | above |`, `|---|${cams.map(() => '---|').join('')}---|---|`];
  const order = [...byCar].sort((a, b) => mean(cams.map(c => a[1][c]?.right ?? 0)) - mean(cams.map(c => b[1][c]?.right ?? 0)));
  for (const [car, r] of order) {
    const rs = cams.map(c => r[c]).filter(Boolean);
    lines.push(`| ${car} | ${cams.map(c => pct(r[c]?.right)).join(' | ')} | ${pct(mean(rs.map(x => x.low).filter(x => x != null)))} | ${pct(mean(rs.map(x => x.high).filter(x => x != null)))} |`);
  }
  const all = results.map(r => r.right), lows = results.map(r => r.low).filter(x => x != null), highs = results.map(r => r.high).filter(x => x != null);
  const byCam = cams.map(c => `${c} ${pct(mean(results.filter(r => r.camera === c).map(r => r.right)))}`).join(', ');
  const summary = `${results.length} recordings of ${byCar.size} cars: right ${pct(mean(all))} of the steady moments (mean of the recordings; ${byCam}); below ${LOW} rpm ${pct(mean(lows))}, above ${pct(mean(highs))}. Under 50%: ${results.filter(r => r.right < 0.5).length} recordings.`;
  console.log(lines.join('\n') + '\n\n' + summary + `\n(${Math.round((Date.now() - t0) / 1000)} s${Object.keys(cfg).length ? `, cfg ${JSON.stringify(cfg)}` : ''}${flags.tones ? '' : ', no tone maps'}${flags.curve ? '' : ', no curves'})`);
  if (opt('json')) writeFileSync(opt('json'), JSON.stringify(results.sort((a, b) => a.car.localeCompare(b.car) || a.camera.localeCompare(b.camera))) + '\n');
  if (argv.includes('--save')) {
    writeFileSync(path.join(REC, 'results-recordings.md'), `# The detectors against the game's rpm (npm run eval-recordings, ${new Date().toISOString().slice(0, 10)})\n\n${lines.join('\n')}\n\n${summary}\n`);
    console.log('Wrote recordings/results-recordings.md');
  }
} else {
  const { scoreRecording } = await import('./eval-recording.js');
  const { readWav } = await import('./lib/audio.js');
  const { readTelemetry } = await import('./lib/recording.js');
  const { mergeCurves } = await import('../public/detectors/curve.js');
  const { cfg, flags } = workerData;
  const profiles = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2/car-profiles.json'), 'utf8')).cars;
  const list = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars;
  parentPort.on('message', job => {
    const base = job.wav.replace(/\.wav$/, ''), { fs, samples } = readWav(job.wav), { meta, rows } = readTelemetry(base);
    const listed = list.find(c => c.car === meta.car);
    meta.cylinders = listed?.cylinders ?? meta.cylinders; meta.scale = listed?.scale ?? null; // as the page: the car list's count and scale
    // the other camera's recordings (never this one, nor this camera)
    // (a pull: all the car's learned recordings but itself, rev holds of both cameras)
    const parts = (profiles[meta.carKey]?.parts ?? []).filter(p => flags.pulls ? p.camera && p.source !== path.basename(job.wav) : p.camera && p.camera !== job.camera && flags.cams.includes(p.camera));
    const curveParts = flags.curveAll ? (profiles[meta.carKey]?.parts ?? []).filter(p => p.camera && flags.cams.includes(p.camera)) : parts;
    const maps = flags.tones ? parts.map(p => p.tones).filter(Boolean) : [], curve = flags.curve ? mergeCurves(curveParts.map(p => p.curve).filter(Boolean)) : null;
    const s = scoreRecording({ fs, samples, rows, meta, cfg, prepare: pipe => {
      if (maps.length) pipe.tones = { [meta.carKey]: maps };
      if (curve) pipe.curves = { [meta.carKey]: curve };
    } });
    const ok = r => r.f > 0 && Math.abs(r.f / r.tr - 1) <= TOL, share = a => (a.length ? a.filter(ok).length / a.length : null);
    const lo = s.ratios.filter(r => r.tr < LOW), hi = s.ratios.filter(r => r.tr >= LOW);
    parentPort.postMessage({ car: job.car, camera: job.camera, right: share(s.ratios) ?? 0, low: share(lo), high: share(hi), n: s.ratios.length });
  });
}
