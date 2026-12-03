// The menu loop (docs/automation.md): for each car, from the main menu, the Mac picks it in Free
// Roam, checks it from the telemetry, runs Tier A on each camera asked while npm run record records,
// and quits back to the main menu. The game must be on its main menu (Freeplay tab), every car with
// the manual gearbox.
//
//   npm run drive-all -- --cars "Peugeot 205 GTI,Lancia Stratos"    those cars
//   npm run drive-all -- --all                                       every car in recordings/cars-in-game.json
//   npm run drive-all -- --all --from 12                             from the 12th in the game's list
//
//   --all skips the cars already recorded on every camera asked (a Tier A .drive.json without error);
//   --redo takes them again. --minutes N starts no car after N minutes (one car takes about 2).
//   --cameras LIST   cameras to record per car (chase-far,cockpit: one outside, one inside; the curve is
//                    the car's, the tone maps split outside/inside: docs/automation.md, "Cameras")
//   --port N         the game's telemetry port (20777); the recorder gets the packets on N+1
//   --lead S         how far ahead the rev holding reads the revs (0.06 s; more for an engine that
//                    revs fast, like the Speedcar Xtrem's)
//   --pulse MS       hold the revs with taps of MS, not by holding the key (an engine that revs fast)
//   --frames         also record the HUD's instrument cluster (npm run record --frames: .frames.bin)
//
// Needs recordings/keys.json (keys, cameras' order), recordings/cars-in-game.json (npm run probe --
// catalogue) and recordings/cameras/refs.json (npm run probe -- cameras). A car's camera pictures are
// kept as recordings/cameras/<car>.json the first time. Writes the recordings as drive-car does, and a
// log of the run in recordings/drive-all-<time>.json.
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, tierA, pull } from './lib/drive.js';
import { Menus, matchCar } from './lib/menus.js';
import { slug } from './lib/recording.js';
import { ROOT, CAMERA_DIR, cameraRefs, findCameraCycle, listenGame, saveCameraRefs, startRecorder } from './lib/rig.js';

const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const port = Number(opt('port', 20777)), cameras = opt('cameras', argv.includes('--pull') ? 'chase-far' : 'chase-far,cockpit').split(',').map(s => s.trim());
const need = f => { if (!existsSync(path.join(ROOT, f))) { console.error(`No ${f}: see the top of tools/drive-all.js.`); process.exit(1); } return JSON.parse(readFileSync(path.join(ROOT, f), 'utf8')); };
const bind = need('recordings/keys.json'), inGame = need('recordings/cars-in-game.json').cars, list = need('samples/dr2-cars.json').cars;
const names = list.map(c => c.car), cycle = bind.cameras ?? [];
if (!bind.camera || !cameras.every(c => cycle.includes(c))) { console.error(`Cameras must be among keys.json's (${cycle.join(', ')}), with the camera key.`); process.exit(1); }

let todo;
if (argv.includes('--all')) todo = inGame.filter(c => c.at >= Number(opt('from', 1)));
else if (opt('cars')) todo = opt('cars').split(',').map(s => { const m = matchCar(s.trim(), inGame.map(c => c.car)); return inGame.find(c => c.car === m.car); });
else { console.error('Which cars? --cars "Peugeot 205 GTI,Lancia Stratos" or --all'); process.exit(1); }
todo = todo.map(c => ({ ...c, spec: list.find(l => l.car === c.car), key: slug(c.car) }));
if (argv.includes('--all') && !argv.includes('--redo')) {
  // the cars whose every camera asked has a finished Tier A recording
  const recDir = path.join(ROOT, 'recordings'), have = new Set();
  for (const f of readdirSync(recDir).filter(f => f.endsWith('.drive.json'))) {
    try { const d = JSON.parse(readFileSync(path.join(recDir, f), 'utf8')); if (d.program === (argv.includes('--pull') ? 'pull' : 'tier-a') && !d.error && d.steps?.length && (!argv.includes('--frames') || existsSync(path.join(recDir, f.replace(/\.drive\.json$/, '.frames.bin'))))) have.add(`${d.car}|${d.camera}`); } catch { /* not one */ }
  }
  const skip = todo.filter(c => cameras.every(cam => have.has(`${c.car}|${cam}`)));
  if (skip.length) console.log(`Already recorded, skipped: ${skip.map(c => c.car).join(', ')}.`);
  todo = todo.filter(c => !skip.includes(c));
}
const budget = Number(opt('minutes', Infinity)) * 60000;
// --long: Tier B (holds every 250 rpm, 3 s, sweeps of 20 s; about 2 minutes a camera), recorded as
// program 'tier-b' beside the car's Tier A (which check-recordings, --all and eval-recordings use)
const long = argv.includes('--long');
// --pull: the pull through the gears (lib/drive.js pull: gear ratios, the sound under load), program
// 'pull', on the first camera only (the car ends some way off), instead of Tier A
const pulling = argv.includes('--pull');

const shotFile = path.join(CAMERA_DIR, 'now.jpg'), t0 = Date.now(), stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const logFile = path.join(ROOT, 'recordings', `drive-all-${stamp}.json`), done = [];
const say = s => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(5)} s  ${s}`);
console.log(`${todo.length} car(s): ${todo.map(c => c.car).join(', ')}; cameras ${cameras.join(', ')}.`);

const { tele, close } = await listenGame(port);
const mac = await import('./lib/mac.js');
const keys = await mac.Keys.open();
if (!keys.trusted) { console.error('macOS does not let this Terminal send keys (Accessibility).'); close(); process.exit(1); }
const game = mac.findApp(/dirtrally2\.exe/i);
if (!game) { console.error('The game (dirtrally2.exe) is not running.'); keys.close(); close(); process.exit(1); }
const previous = await keys.front();
let fatal = null;

/** The camera on screen, by this car's pictures: refused when the match is not clear. */
function cameraNow(refs) {
  const r = mac.whichCamera(mac.screenshot(shotFile), refs);
  if (!(r.d < 0.015 && r.next > 2.5 * r.d)) throw new Error(`the screen does not look like one of the cameras (nearest ${r.name} at ${r.d.toFixed(4)}, next ${r.next.toFixed(4)})`);
  return r.name;
}

try {
  if (!(await mac.bringToFront(keys, game))) throw new Error('could not bring the game to the front');
  await sleep(1200);
  const guard = await mac.gameInFront(keys);
  const menuShot = path.join(ROOT, 'recordings', 'menus', 'now.png');
  // a waiting menu keeps a copy of what it saw (recordings/menus/wait-<seconds>.png)
  const menus = new Menus({ keys, guard, read: () => mac.screenText(menuShot), log: s => { say(s); if (/waiting/.test(s)) try { copyFileSync(menuShot, path.join(ROOT, 'recordings', 'menus', `wait-${Math.round((Date.now() - t0) / 1000)}.png`)); } catch { /* none yet */ } } });
  const pressCamera = async () => { await guard(); keys.tap(bind.camera.key, 90); };

  // back to the main menu from wherever the game is: driving (quit), the service area (Start, then
  // quit: it has no other way back), or a menu (Escape)
  const toMain = async () => {
    const { screen } = menus.now();
    if (screen === 'main') return;
    if (screen === 'service') { await menus.startFromService(() => tele.live(), 60); await sleep(500); return menus.quitToMain(); }
    if (screen === null && tele.live()) return menus.quitToMain();
    return menus.backToMain();
  };
  await toMain();

  for (const [i, car] of todo.entries()) {
    if (Date.now() - t0 > budget - 120000 && i) { console.log(`\n${opt('minutes')} minutes: no more cars (next: npm run drive-all -- --all).`); break; }
    const entry = { car: car.car, at: car.at, started: new Date().toISOString(), recordings: [], error: null };
    done.push(entry);
    console.log(`\n== ${car.car} (${i + 1} of ${todo.length}, place ${car.at} in the game's list)`);
    try {
      await menus.toVehicleSelect();
      await menus.pickCar(car.car, car.at, names);
      await menus.press('Return');
      await menus.startFromService(() => tele.live());
      await sleep(800);
      const p = tele.latest, off = (a, b) => b && Math.abs(a / b - 1) > 0.03;
      entry.game = { idle: Math.round(p.idleRpm), max: Math.round(p.maxRpm), gears: Math.round(p.maxGears) };
      say(`out: idle ${entry.game.idle}, max ${entry.game.max}, ${entry.game.gears} gears`);
      if (car.spec && (off(p.idleRpm, car.spec.idle) || off(p.maxRpm, car.spec.redline) || (car.spec.gears && Math.round(p.maxGears) !== car.spec.gears))) {
        throw new Error(`the game's car has idle ${entry.game.idle}, max ${entry.game.max}, ${entry.game.gears} gears; ${car.car} has ${car.spec.idle}, ${car.spec.redline}, ${car.spec.gears}: not this car`);
      }
      // the cameras: this car's pictures if seen before, else found from one turn of the cycle
      let refs = cameraRefs(car.key), now = null;
      // this car's pictures from an earlier run, if they still match clearly (the game's light changes)
      if (refs.file.endsWith(`${car.key}.json`)) { try { now = cameraNow(refs.refs); } catch (e) { say(`${e.message}: the turn of the cameras again`); refs = cameraRefs(null); } }
      if (!now) {
        const found = await findCameraCycle({ cycle, refs: refs.refs, shoot: () => mac.screenshot(shotFile), press: pressCamera, settle: 350, pictureDistance: (a, b) => mac.shapeDistance(a, b) });
        say(`camera now ${found.now}: by the references' order ${found.d.toFixed(3)} (next order ${found.second.toFixed(3)}), by the most alike pair ${found.byPair} (${found.pair.d.toFixed(3)}, next pair ${found.pair.next.toFixed(3)})`);
        // the turn's pictures, in the order taken, kept whatever comes of them (to study a failure without the game)
        writeFileSync(path.join(CAMERA_DIR, `${car.key}.cycle.json`), JSON.stringify({ car: car.car, taken: new Date().toISOString(), shots: found.shots }) + '\n');
        // both ways must agree (checked by eye on the first three cars: docs/automation.md)
        if (!found.agree || !(found.second > 1.05 * found.d)) throw new Error(`the cameras could not be told apart (by order ${found.now}, by pair ${found.byPair})`);
        saveCameraRefs(car.key, car.car, found.pictures);
        refs = cameraRefs(car.key); now = found.now;
      }
      for (const [j, camera] of cameras.entries()) {
        const presses = (cycle.indexOf(camera) - cycle.indexOf(now) + cycle.length) % cycle.length;
        for (let k = 0; k < presses; k++) { await pressCamera(); await sleep(150); }
        await sleep(400);
        now = cameraNow(refs.refs);
        if (now !== camera) throw new Error(`asked for camera ${camera}, the screen shows ${now}`);
        say(`${camera}: recording`);
        const rec = await startRecorder({ car: car.car, camera, port: port + 1, frames: argv.includes('--frames'), log: s => console.log(s) });
        let steps = [], stepError = null;
        try { steps = pulling ? await pull({ keys, tele, bind, redline: car.spec?.redline ?? tele.latest.maxRpm, gears: Math.round(tele.latest.maxGears), guard, log: s => console.log('        ' + s) }) : await tierA({ keys, tele, bind, redline: car.spec?.redline ?? tele.latest.maxRpm, guard, endSignal: false, lead: Number(opt('lead', 0.06)), pulse: Number(opt('pulse', 0)), long, log: s => console.log('        ' + s) }); } catch (e) { stepError = e.message; }
        keys.releaseAll();
        const base = await rec.stop();
        if (base) {
          writeFileSync(base + '.drive.json', JSON.stringify({ car: car.car, camera, program: pulling ? 'pull' : long ? 'tier-b' : 'tier-a', error: stepError, bindings: bind, steps }, null, 1) + '\n');
          copyFileSync(shotFile, base + '.camera.jpg');
          entry.recordings.push(path.relative(ROOT, base) + '.wav');
        }
        if (stepError) throw new Error(stepError);
        if (pulling) break; // the car is no longer where it started
      }
      await menus.quitToMain();
      say(`${car.car}: done`);
    } catch (e) {
      entry.error = e.message;
      say(`${car.car}: stopped: ${e.message}`);
      // back to the main menu for the next car, if the screen allows; else stop
      try { await toMain(); } catch (e2) { fatal = `could not get back to the main menu (${e2.message})`; break; }
    }
    entry.seconds = Math.round((Date.now() - Date.parse(entry.started)) / 1000);
    writeFileSync(logFile, JSON.stringify({ cameras, cars: done }, null, 1) + '\n');
  }
} catch (e) { fatal = e.message; }
finally {
  keys.releaseAll();
  await mac.bringToFront(keys, previous.pid).catch(() => {});
  keys.close(); close();
}
writeFileSync(logFile, JSON.stringify({ cameras, cars: done, fatal }, null, 1) + '\n');
console.log(`\n${done.filter(c => !c.error).length} of ${todo.length} cars done in ${Math.round((Date.now() - t0) / 60000)} min${fatal ? `; stopped: ${fatal}` : ''}. Log: ${path.relative(ROOT, logFile)}`);
for (const c of done) console.log(`  ${c.car}: ${c.error ? `NOT DONE (${c.error})` : `${c.recordings.length} recordings, ${c.seconds} s`}`);
console.log('Then: npm run learn-cars (the curves and tone maps), npm run eval-recording on the new recordings.');
process.exit(fatal ? 1 : 0);
