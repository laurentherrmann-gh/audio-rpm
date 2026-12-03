// What the scripts that drive the game and record it share (drive-car.js, drive-all.js): the game's
// telemetry taken in and passed on to the recorder of the moment, a recorder per camera, and the
// camera on screen told from screenshots (docs/automation.md).
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDr2Packet } from '../../src/dr2-packet.js';
import { Telemetry, sleep } from './drive.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const CAMERA_DIR = path.join(ROOT, 'recordings', 'cameras');

/**
 * Take the game's telemetry on `port` and pass every packet on to port + 1 (where a recorder
 * listens). Returns { tele, close }.
 */
export async function listenGame(port = 20777, forward = true) {
  const tele = new Telemetry(), sock = createSocket('udp4'), fwd = createSocket('udp4');
  sock.on('message', msg => {
    if (forward) fwd.send(msg, port + 1, '127.0.0.1');
    try { tele.push(parseDr2Packet(msg)); } catch { /* not a DR2 packet */ }
  });
  await new Promise((res, rej) => { sock.once('error', e => rej(new Error(`UDP port ${port}: ${e.message}${e.code === 'EADDRINUSE' ? ' (npm run record or SimHub holds it: stop it, the script runs the recorder itself)' : ''}`))); sock.bind(port, res); });
  return { tele, close: () => { try { sock.close(); fwd.close(); } catch { /* closed */ } tele.close(); } };
}

/**
 * Start npm run record for one car and camera on `port`, and wait until its sound comes (its status
 * line says "sound", not "no sound yet"); once more if it does not. stop() ends it and returns the
 * recording's path without extension, or null.
 */
export async function startRecorder({ car, camera, port, frames = false, log = console.log, tries = 2 }) {
  let out = '';
  const proc = spawn(process.execPath, [path.join(ROOT, 'tools/record.js'), '--car', car, '--camera', camera, '--port', String(port), ...(frames ? ['--frames'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', d => { out += d; });
  proc.stderr.on('data', d => { out += d; });
  const done = new Promise(res => proc.once('exit', res));
  const flowing = () => /\d+ s · sound(?!.*STOPPED)/.test(out.split('\n').filter(l => / s · /.test(l)).at(-1) ?? '');
  for (let i = 0; i < 40 && proc.exitCode === null && !flowing(); i++) await sleep(100);
  if (proc.exitCode !== null || !flowing()) {
    if (proc.exitCode === null) { proc.kill('SIGINT'); await done; }
    log(`  The recorder got no sound:\n    ${out.trim().split('\n').join('\n    ')}`);
    // what it wrote is empty: away with it, so that learn-cars does not meet it
    const wrote = /Wrote (.+)\.wav/.exec(out)?.[1];
    if (wrote) for (const ext of ['.wav', '.json', '.telemetry.bin', '.telemetry.csv', '.frames.bin']) try { unlinkSync(path.join(ROOT, wrote + ext)); } catch { /* not there */ }
    if (tries > 1) { log('  Once more.'); return startRecorder({ car, camera, port, frames, log, tries: tries - 1 }); }
    throw new Error('the recorder got no sound');
  }
  return {
    async stop() {
      if (proc.exitCode === null) proc.kill('SIGINT');
      await done;
      const empty = /\b0 s of sound/.test(out);
      const lines = empty ? out.trim().split('\n') : out.split('\n').filter(l => /s of sound|lost|No telemetry|frames of the HUD/.test(l));
      if (lines.length) log('  ' + lines.join('\n  '));
      const wrote = /Wrote (.+)\.wav/.exec(out)?.[1];
      return wrote ? path.join(ROOT, wrote) : null;
    },
  };
}

/** The camera references: the car's own if it was seen before (recordings/cameras/<carKey>.json), else the first ones (refs.json, the BMW E30). */
export function cameraRefs(carKey = null) {
  const own = carKey && path.join(CAMERA_DIR, `${carKey}.json`);
  const file = own && existsSync(own) ? own : path.join(CAMERA_DIR, 'refs.json');
  return existsSync(file) ? { ...JSON.parse(readFileSync(file, 'utf8')), file } : null;
}

/**
 * Where the camera cycle stands, for a car whose pictures are not known yet: one screenshot per
 * camera (the camera key pressed between them: `cycle.length` presses come back to the start), then
 * the one start whose pictures, in the cycle's order, are nearest the references'. Returns the camera
 * on screen and the pictures by camera name (to keep as this car's references).
 * `shoot()` → small grey picture of the screen now (mac.js screenshot), `press()` → the camera key.
 */
export async function findCameraCycle({ cycle, refs, shoot, press, settle = 900, pictureDistance }) {
  const shots = [];
  for (let i = 0; i < cycle.length; i++) {
    if (i) { await press(); await sleep(settle); }
    shots.push(shoot());
  }
  await press(); await sleep(settle); // back where it started
  let best = null;
  for (let k = 0; k < cycle.length; k++) {
    let d = 0;
    for (let i = 0; i < cycle.length; i++) d += pictureDistance(shots[i], refs[cycle[(i + k) % cycle.length]]);
    if (!best || d < best.d) best = { k, d };
  }
  const n = cycle.length;
  const second = Math.min(...cycle.map((_, k) => k).filter(k => k !== best.k).map(k => cycle.reduce((a, _, i) => a + pictureDistance(shots[i], refs[cycle[(i + k) % n]]), 0)));
  // A second way, not by the references' pictures (another car looks unlike them): the two cameras next
  // to each other in the cycle that look most alike in the references (chase-near → chase-far) are one
  // of the two most alike pairs in this turn too (not always the first: the Mini's bumper and bonnet
  // cameras look as alike).
  const pairs = pics => pics.map((p, i) => ({ i, d: pictureDistance(p, pics[(i + 1) % n]) })).sort((a, b) => a.d - b.d);
  const inRefs = pairs(cycle.map(c => refs[c]))[0], inTurn = pairs(shots).slice(0, 2);
  const byPair = inTurn.map(p => (inRefs.i - p.i + n) % n);
  const pictures = Object.fromEntries(cycle.map((name, i) => [cycle[(i + best.k) % n], shots[i]]));
  return { now: cycle[best.k], d: best.d / n, second: second / n, byPair: byPair.map(k => cycle[k]).join(' or '), pair: { d: inTurn[0].d, next: inTurn[1].d }, agree: byPair.includes(best.k), pictures, shots };
}

/** Keep a car's camera pictures as its references (recordings/cameras/<carKey>.json). */
export function saveCameraRefs(carKey, car, pictures) {
  mkdirSync(CAMERA_DIR, { recursive: true });
  writeFileSync(path.join(CAMERA_DIR, `${carKey}.json`), JSON.stringify({ made: `${car}, Free Roam (DirtFish), ${new Date().toISOString().slice(0, 10)}`, size: [64, 36], refs: pictures }) + '\n');
}
