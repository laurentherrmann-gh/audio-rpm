// Tier A for one car and its cameras (docs/automation.md): the Mac drives the game standing, in
// neutral, through the whole rev range, while npm run record records the sound and the telemetry,
// one recording per camera.
//
//   npm run drive-car -- --car "BMW E30" --camera all
//   npm run drive-car -- --car "BMW E30" --camera bonnet,helmet
//
// The car must be standing in Free Roam (DirtFish), manual gearbox. The script brings the game to the
// front itself (and resumes it), and puts back the app that was there (the terminal) when done; if it
// cannot find the game, it gives --wait seconds to bring it to the front by hand.
// Keys and the cameras' order from recordings/keys.json (npm run probe -- keys, -- cameras). The
// camera on screen is told from a screenshot (recordings/cameras/refs.json, made by the cameras probe);
// the camera key is pressed until it is the one wanted, and checked again.
// Writes, per camera, the recording (recordings/<car>--<camera>--<time>.wav, .telemetry.csv, …) and
// next to it <…>.drive.json (each step with the game's clock at its start and end, game_time_s in the
// telemetry, and what it reached) and <…>.camera.png (the screenshot the camera was told from).
//
//   --car NAME       the car, as in samples/dr2-cars.json (checked against the game's idle and max rpm)
//   --camera LIST    all, or camera names (keys.json's cameras), comma-separated; one name not in the
//                    list names the recording as it is, without screenshots or the camera key
//   --wait S         seconds to bring the game to the front by hand, when it is not found (10)
//   --port N         the game's telemetry port (20777); the script listens there and passes the
//                    packets on to N+1, where the recorder listens
//   --no-record      drive only
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDr2Packet } from '../src/dr2-packet.js';
import { Telemetry, sleep, tierA } from './lib/drive.js';
import { slug } from './lib/recording.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : d; };
const BINDINGS = path.join(ROOT, 'recordings', 'keys.json'), REFS = path.join(ROOT, 'recordings', 'cameras', 'refs.json');
const SHOT = path.join(ROOT, 'recordings', 'cameras', 'now.png');
const carName = opt('car'), cameraArg = opt('camera'), record = !argv.includes('--no-record');
const port = Number(opt('port', 20777)), wait = Number(opt('wait', 10));

if (!carName || !cameraArg) { console.error('npm run drive-car -- --car "BMW E30" --camera all'); process.exit(1); }
if (!existsSync(BINDINGS)) { console.error('No recordings/keys.json: run npm run probe -- keys first.'); process.exit(1); }
const bind = JSON.parse(readFileSync(BINDINGS, 'utf8'));
for (const k of ['throttle', 'gearDown']) if (!bind[k]) { console.error(`recordings/keys.json has no ${k} key.`); process.exit(1); }

const cars = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars, key = slug(carName);
const car = cars.find(c => slug(c.car) === key) ?? cars.filter(c => slug(c.car).includes(key)).sort((a, b) => a.car.length - b.car.length)[0];
if (!car?.redline) { console.error(`"${carName}" is not in samples/dr2-cars.json with a redline.`); process.exit(1); }

// Which cameras, and can they be told from the screen
const cycle = bind.cameras ?? [];
const wanted = cameraArg === 'all' ? cycle : cameraArg.split(',').map(s => s.trim()).filter(Boolean);
const switching = wanted.every(c => cycle.includes(c)) && existsSync(REFS) && !!bind.camera;
if (!wanted.length) { console.error('No cameras: recordings/keys.json has no "cameras" (npm run probe -- cameras).'); process.exit(1); }
if (!switching && wanted.length > 1) { console.error(`To record several cameras, each must be one of keys.json's cameras (${cycle.join(', ') || 'none'}), with recordings/cameras/refs.json and the camera key.`); process.exit(1); }
const refs = switching ? JSON.parse(readFileSync(REFS, 'utf8')).refs : null;

// The game's telemetry comes here, and is passed on to the recorder of the moment
const tele = new Telemetry(), sock = createSocket('udp4'), fwd = createSocket('udp4');
sock.on('message', msg => {
  if (record) fwd.send(msg, port + 1, '127.0.0.1');
  try { tele.push(parseDr2Packet(msg)); } catch { /* not a DR2 packet */ }
});
try { await new Promise((res, rej) => { sock.once('error', rej); sock.bind(port, res); }); } catch (e) {
  console.error(`UDP port ${port}: ${e.message}${e.code === 'EADDRINUSE' ? ' (npm run record or SimHub holds it: stop it, this script runs the recorder itself)' : ''}`);
  process.exit(1);
}
const closeAll = () => { try { sock.close(); fwd.close(); } catch { /* closed */ } tele.close(); };

/**
 * Start the recorder for one camera, and wait until its sound comes (its status line says "sound"
 * and not "no sound yet"); once more if it does not. stop() ends it and returns the recording's path
 * without extension, or null.
 */
async function startRecorder(camera, tries = 2) {
  let out = '';
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools/record.js'), '--car', car.car, '--camera', camera, '--port', String(port + 1)], { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', d => { out += d; });
  proc.stderr.on('data', d => { out += d; });
  const done = new Promise(res => proc.once('exit', res));
  const flowing = () => /\d+ s · sound(?!.*STOPPED)/.test(out.split('\n').filter(l => / s · /.test(l)).at(-1) ?? '');
  for (let i = 0; i < 40 && proc.exitCode === null && !flowing(); i++) await sleep(100);
  if (proc.exitCode !== null || !flowing()) {
    if (proc.exitCode === null) { proc.kill('SIGINT'); await done; }
    console.log(`  The recorder got no sound:\n    ${out.trim().split('\n').join('\n    ')}`);
    if (tries > 1) { console.log('  Once more.'); return startRecorder(camera, tries - 1); }
    throw new Error('the recorder got no sound');
  }
  return {
    async stop() {
      if (proc.exitCode === null) proc.kill('SIGINT');
      await done;
      const empty = /\b0 s of sound/.test(out);
      const lines = empty ? out.trim().split('\n') : out.split('\n').filter(l => /s of sound|lost|No telemetry/.test(l));
      if (lines.length) console.log('  ' + lines.join('\n  '));
      const wrote = /Wrote (.+)\.wav/.exec(out)?.[1];
      return wrote ? path.join(ROOT, wrote) : null;
    },
  };
}

const mac = await import('./lib/mac.js');
const keys = await mac.Keys.open();
if (!keys.trusted) { console.error('macOS does not let this Terminal send keys (Accessibility).'); closeAll(); process.exit(1); }

/** The camera on screen: { name, d, next } (whichCamera); refused when the match is not clear. */
function cameraNow() {
  const r = mac.whichCamera(mac.screenshot(SHOT), refs);
  if (!(r.d < 0.01 && r.next > 3 * r.d)) throw new Error(`the screen does not look like one of the cameras (nearest ${r.name} at ${r.d.toFixed(4)}, next ${r.next.toFixed(4)}): see ${path.relative(ROOT, SHOT)}`);
  return r;
}
/** Press the camera key until `name` is on screen (the order is keys.json's), and check it. */
async function toCamera(name, guard) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = cameraNow().name;
    if (now === name) return;
    const presses = (cycle.indexOf(name) - cycle.indexOf(now) + cycle.length) % cycle.length;
    for (let i = 0; i < presses; i++) { await guard(); keys.tap(bind.camera.key, 90); await sleep(400); }
    await sleep(800);
  }
  const now = cameraNow().name;
  if (now !== name) throw new Error(`asked for camera ${name}, the screen shows ${now}`);
}

let error = null, previous = null;
const done = [];
try {
  console.log(`${car.car}: ${wanted.join(', ')}${record ? ', recording each' : ''}. Standing, manual gearbox.`);
  previous = await mac.focusGame(keys, tele, s => console.log(s));
  if (previous) console.log('The game is in front: leave the Mac alone until it comes back here.');
  else {
    process.stdout.write('The game was not found running (dirtrally2.exe): switch to it now: ');
    for (let i = wait; i > 0; i--) { process.stdout.write(`${i} `); await sleep(1000); }
    console.log('');
    await sleep(500);
  }
  if (!tele.live()) throw new Error('no running game on the telemetry (in front, out of the pause menu?)');
  const guard = await mac.gameInFront(keys);
  const p = tele.latest, off = (a, b) => Math.abs(a / b - 1) > 0.03;
  if (off(p.idleRpm, car.idle) || off(p.maxRpm, car.redline)) throw new Error(`the game's car has idle ${Math.round(p.idleRpm)} and max ${Math.round(p.maxRpm)} rpm, ${car.car} has ${car.idle} and ${car.redline}: another car is in the game`);

  for (const [i, camera] of wanted.entries()) {
    console.log(`\n${camera} (${i + 1} of ${wanted.length})`);
    if (switching) await toCamera(camera, guard);
    const rec = record ? await startRecorder(camera) : null;
    let steps = [], stepError = null;
    try {
      steps = await tierA({ keys, tele, bind, redline: car.redline, guard, endSignal: i === wanted.length - 1, log: s => console.log('  ' + s) });
    } catch (e) { stepError = e.message; }
    keys.releaseAll();
    const base = rec ? await rec.stop() : null;
    if (base) {
      writeFileSync(base + '.drive.json', JSON.stringify({ car: car.car, camera, program: 'tier-a', error: stepError, bindings: bind, steps }, null, 1) + '\n');
      if (switching) copyFileSync(SHOT, base + '.camera.png');
      console.log(`  ${path.relative(ROOT, base)}.wav (+ .drive.json${switching ? ', .camera.png' : ''})`);
      done.push(path.relative(ROOT, base));
    } else if (rec) console.error('  The recorder wrote nothing.');
    if (stepError) throw new Error(stepError);
  }
  console.log('\nDone (the brake presses in the game).');
} catch (e) {
  error = e.message;
  console.error(`\nStopped: ${error}`);
} finally {
  keys.releaseAll();
  if (previous) await mac.bringToFront(keys, previous.pid).catch(() => {});
  keys.close(); closeAll();
}
if (done.length) console.log(`${done.length} recording${done.length > 1 ? 's' : ''}:\n  ${done.join('.wav\n  ')}.wav`);
process.exit(error ? 1 : 0);
