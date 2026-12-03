// Tier A for one car and camera (docs/automation.md): the Mac drives the game standing, in neutral,
// through the whole rev range, while npm run record records the sound and the telemetry.
//
//   npm run drive-car -- --car "BMW E30" --camera chase
//
// The car must be standing in Free Roam (DirtFish), manual gearbox, with the camera already chosen.
// The script brings the game to the front itself and puts back the app that was there (the terminal)
// when done; if it cannot find the game, it gives --wait seconds to bring it to the front by hand. Keys from recordings/keys.json (npm run probe -- keys).
// Writes the recording (recordings/<car>--<camera>--<time>.wav, .telemetry.csv, …) and, next to it,
// <…>.drive.json: each step of the program with the game's clock at its start and end
// (game_time_s in the telemetry) and what it reached.
//
//   --car NAME       the car, as in samples/dr2-cars.json (checked against the game's idle and max rpm)
//   --camera NAME    names the recording
//   --wait S         seconds to bring the game to the front by hand, when it is not found (10)
//   --port N         the game's telemetry port (20777); the recorder listens there and forwards to N+1
//   --no-record      drive only
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Telemetry, sleep, tierA } from './lib/drive.js';
import { slug } from './lib/recording.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : d; };
const BINDINGS = path.join(ROOT, 'recordings', 'keys.json');
const carName = opt('car'), camera = opt('camera'), record = !argv.includes('--no-record');
const port = Number(opt('port', 20777)), wait = Number(opt('wait', 10));

if (!carName || !camera) { console.error('npm run drive-car -- --car "BMW E30" --camera chase'); process.exit(1); }
if (!existsSync(BINDINGS)) { console.error('No recordings/keys.json: run npm run probe -- keys first.'); process.exit(1); }
const bind = JSON.parse(readFileSync(BINDINGS, 'utf8'));
for (const k of ['throttle', 'gearDown']) if (!bind[k]) { console.error(`recordings/keys.json has no ${k} key.`); process.exit(1); }

const cars = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars, key = slug(carName);
const car = cars.find(c => slug(c.car) === key) ?? cars.filter(c => slug(c.car).includes(key)).sort((a, b) => a.car.length - b.car.length)[0];
if (!car?.redline) { console.error(`"${carName}" is not in samples/dr2-cars.json with a redline.`); process.exit(1); }

// The recorder takes the game's port and passes every packet on to ours.
let recorder = null, recOut = '';
const listenPort = record ? port + 1 : port;
if (record) {
  recorder = spawn(process.execPath, [path.join(ROOT, 'tools/record.js'), '--car', car.car, '--camera', camera, '--port', String(port), '--forward', `127.0.0.1:${listenPort}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  recorder.stdout.on('data', d => { recOut += d; });
  recorder.stderr.on('data', d => { recOut += d; });
}
const recorderDone = recorder ? new Promise(res => recorder.once('exit', code => res(code))) : null;
async function stopRecorder() {
  if (!recorder || recorder.exitCode !== null) return recorder ? recorderDone : null;
  recorder.kill('SIGINT');
  return recorderDone;
}

const tele = new Telemetry();
try { await tele.listen(listenPort); } catch (e) { console.error(`UDP port ${listenPort}: ${e.message}`); await stopRecorder(); process.exit(1); }
const { Keys, gameInFront, findApp, bringToFront } = await import('./lib/mac.js');
const keys = await Keys.open();
if (!keys.trusted) { console.error('macOS does not let this Terminal send keys (Accessibility).'); await stopRecorder(); process.exit(1); }

let steps = [], error = null, previous = null;
try {
  await sleep(1500);
  if (recorder && recorder.exitCode !== null) throw new Error(`the recorder stopped:\n${recOut.trim()}`);
  console.log(`${car.car}, camera "${camera}"${record ? ', recording' : ''}. Standing, manual gearbox, camera chosen.`);
  const game = findApp(/dirtrally2\.exe/i);
  if (game) {
    // bring the game to the front ourselves, and put back what was there once done
    previous = await keys.front();
    if (!(await bringToFront(keys, game))) throw new Error('could not bring the game to the front');
    console.log('The game is in front: leave the Mac alone until it comes back here.');
    // the game comes back paused: Enter resumes it (pressed only while its clock is stopped)
    for (let tries = 0; tries < 3 && !tele.live(); tries++) {
      for (let i = 0; i < 15 && !tele.live(); i++) await sleep(100);
      if (tele.live() || tries === 2) break;
      console.log('The game is paused: Enter to resume.');
      keys.tap('Return', 100);
      await sleep(1000);
    }
  } else {
    process.stdout.write('The game was not found running (dirtrally2.exe): switch to it now: ');
    for (let i = wait; i > 0; i--) { process.stdout.write(`${i} `); await sleep(1000); }
    console.log('');
    await sleep(500);
  }
  if (!tele.live()) throw new Error('no running game on the telemetry (in front, out of the pause menu?)');
  const guard = await gameInFront(keys);
  const p = tele.latest, off = (a, b) => Math.abs(a / b - 1) > 0.03;
  if (off(p.idleRpm, car.idle) || off(p.maxRpm, car.redline)) throw new Error(`the game's car has idle ${Math.round(p.idleRpm)} and max ${Math.round(p.maxRpm)} rpm, ${car.car} has ${car.idle} and ${car.redline}: another car is in the game`);
  steps = await tierA({ keys, tele, bind, redline: car.redline, guard, log: s => console.log('  ' + s) });
  console.log('Done (the brake presses in the game).');
} catch (e) {
  error = e.message;
  console.error(`\nStopped: ${error}`);
} finally {
  keys.releaseAll();
  if (previous) await bringToFront(keys, previous.pid).catch(() => {});
  keys.close(); tele.close();
}

const code = await stopRecorder();
const wrote = /Wrote (.+)\.wav/.exec(recOut)?.[1];
if (record) console.log(recOut.split('\n').filter(l => /s of sound|lost|Wrote|No telemetry/.test(l)).join('\n'));
if (wrote) {
  const file = path.join(ROOT, wrote + '.drive.json');
  writeFileSync(file, JSON.stringify({ car: car.car, camera, program: 'tier-a', error, bindings: bind, steps }, null, 1) + '\n');
  console.log(`Steps in ${path.relative(ROOT, file)}.`);
} else if (record) console.error(`The recorder wrote nothing (exit ${code}).`);
process.exit(error ? 1 : 0);
