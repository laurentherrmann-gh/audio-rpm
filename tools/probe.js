// Probes for driving the game automatically (docs/automation.md). Run on the Mac, with the game running.
//
//   npm run probe -- keys    which keys the game answers to (throttle, brake, steering, gears), found
//                            by pressing candidates and watching the telemetry; saved for the others
//   npm run probe -- text    the text macOS reads on the screen (to find our way through the menus)
//   npm run probe -- revs    hold the revs at 2,000, 3,000… with a pulsed throttle key, standing in
//                            neutral: how steady can a keyboard hold them?
//
//   --port N        the game's telemetry port (20777). To record at the same time, run
//                   npm run record -- … --forward 127.0.0.1:20778 and give the probe --port 20778
//   --wait S        seconds to switch to the game before it starts (5)
//   --targets LIST  rpm for `revs` (default: every thousand from 2,000 to 80% of the car's max)
//
// Needs, once: Terminal allowed in System Settings → Privacy & Security → Accessibility (keys) and
// Screen & System Audio Recording (text). The game must be in front while a probe runs: the game
// pauses when it is not, and the keys go to whatever is in front.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Telemetry, findBindings, holdRevs, sleep, toNeutral } from './lib/drive.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), what = argv.find(a => !a.startsWith('--') && !(argv[argv.indexOf(a) - 1] || '').startsWith('--'));
const opt = (name, d) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : d; };
const BINDINGS = path.join(ROOT, 'recordings', 'keys.json');

async function countdown() {
  const s = Number(opt('wait', 5));
  process.stdout.write(`Switch to the game now: `);
  for (let i = s; i > 0; i--) { process.stdout.write(`${i} `); await sleep(1000); }
  console.log('');
}

async function telemetry() {
  const tele = new Telemetry(), port = Number(opt('port', 20777));
  try { await tele.listen(port); } catch (e) {
    console.error(`UDP port ${port}: ${e.message}${e.code === 'EADDRINUSE' ? ' (npm run listen or npm run record holds it: stop it, or record with --forward 127.0.0.1:20778 and give this --port 20778)' : ''}`);
    process.exit(1);
  }
  return tele;
}

async function openKeys() {
  const { Keys } = await import('./lib/mac.js');
  const keys = await Keys.open();
  if (!keys.trusted) {
    console.error('macOS does not let this Terminal send keys. System Settings → Privacy & Security → Accessibility: switch Terminal on (add it with + if it is not listed), then quit and reopen Terminal.');
    keys.close();
    process.exit(1);
  }
  return keys;
}


if (what === 'keys') {
  const tele = await telemetry(), keys = await openKeys();
  console.log('Put a car on a stage or in Free Roam (DirtFish), standing still. The probe presses keys and watches the telemetry; the car will rev, steer and change gear.');
  await countdown();
  await sleep(500);
  if (!tele.live()) { console.error('No running game on the telemetry: is the game in front, out of the pause menu, with the udp line set?'); keys.close(); tele.close(); process.exit(1); }
  const { gameInFront, keyLabel } = await import('./lib/mac.js');
  const guard = await gameInFront(keys), label = keyLabel();
  let found;
  try { found = await findBindings({ keys, tele, log: s => console.log(s), label, guard }); } catch (e) {
    console.error(`\n${e.message}. Nothing saved.`); keys.close(); tele.close(); process.exit(1);
  }
  keys.close(); tele.close();
  mkdirSync(path.dirname(BINDINGS), { recursive: true });
  writeFileSync(BINDINGS, JSON.stringify(found, null, 1) + '\n');
  console.log('\nFound:');
  for (const [k, v] of Object.entries(found)) console.log(`  ${k.padEnd(10)} ${v ? label(v.key) : 'NONE of the keys tried: say which key the game uses (Options → Controls → keyboard)'}`);
  if (!found.gearUp || !found.gearDown) console.log('No gear key answered: if the gearbox is automatic (gears change on their own), set it to manual in the game; revs needs neutral.');
  console.log(`Saved to ${path.relative(ROOT, BINDINGS)}.`);
} else if (what === 'text') {
  const { screenText } = await import('./lib/mac.js');
  console.log('Show the menu to read (the main menu, or the car list).');
  await countdown();
  const shot = path.join(ROOT, 'recordings', 'probe-screen.png'), lines = screenText(shot);
  if (!lines.length) console.log('No text read. If the screenshot is your desktop without the game, or black: System Settings → Privacy & Security → Screen & System Audio Recording, switch Terminal on, then reopen it.');
  for (const l of lines) console.log(`${(l.y * 100).toFixed(0).padStart(3)}% down ${(l.x * 100).toFixed(0).padStart(3)}% across  ${l.text}  (${(l.conf * 100).toFixed(0)}%)`);
  console.log(`\n${lines.length} pieces of text. Screenshot kept as ${path.relative(ROOT, shot)}.`);
} else if (what === 'revs') {
  if (!existsSync(BINDINGS)) { console.error('Run npm run probe -- keys first: this needs the throttle and gear keys.'); process.exit(1); }
  const b = JSON.parse(readFileSync(BINDINGS, 'utf8'));
  if (!b.throttle || !b.gearDown) { console.error('The throttle or gear-down key was not found by the keys probe.'); process.exit(1); }
  const tele = await telemetry(), keys = await openKeys();
  console.log('Put the car in Free Roam (DirtFish) (or at a stage start), standing still. It will shift to neutral and rev.');
  await countdown();
  await sleep(500);
  if (!tele.live()) { console.error('No running game on the telemetry.'); keys.close(); tele.close(); process.exit(1); }
  const guard = await (await import('./lib/mac.js')).gameInFront(keys);
  if (!(await toNeutral({ keys, tele, gearDown: b.gearDown.key }))) console.log(`Could not reach neutral (gear ${tele.latest.gear}): revving anyway.`);
  const max = tele.latest.maxRpm, targets = opt('targets') ? opt('targets').split(',').map(Number) : [];
  if (!targets.length) for (let r = 2000; r <= 0.8 * max; r += 1000) targets.push(r);
  console.log(`Car: idle ${Math.round(tele.latest.idleRpm)}, max ${Math.round(max)} rpm. Holding ${targets.join(', ')} rpm, 4 s each.\n`);
  const rows = [];
  let trim = 0;
  for (const target of targets) {
    await guard();
    const r = await holdRevs({ keys, tele, throttle: b.throttle.key, target, trim });
    rows.push(r); trim = r.trim;
    console.log(`${String(target).padStart(5)} rpm: held at ${Math.round(r.mean)} ± ${Math.round(r.sd)} · within ±150 rpm ${(100 * r.within150).toFixed(0)}% of the time · aimed ${Math.round(r.trim)} below`);
    await sleep(1500);
  }
  keys.close(); tele.close();
  const good = rows.filter(r => r.within150 >= 0.7).length;
  console.log(`\n${good} of ${rows.length} holds within ±150 rpm at least 70% of the time${good === rows.length ? ': steady enough to map the sound curve (the recording pairs the sound with the game\'s rpm at each moment, not with the target).' : '. Send this to Claude.'}`);
} else if (what === 'cameras') {
  // Which cameras the camera key goes through: the game brought to the front, a screenshot per press
  // (recordings/cameras/), until the picture is the first one again. The telemetry does not say.
  const b = existsSync(BINDINGS) ? JSON.parse(readFileSync(BINDINGS, 'utf8')) : {};
  const camKey = b.camera?.key ?? 'C', presses = Number(opt('presses', 12)), settle = Number(opt('settle', 1200));
  const tele = await telemetry(), keys = await openKeys();
  const { focusGame, bringToFront, gameInFront, screenshot, pictureDistance } = await import('./lib/mac.js');
  const dir = path.join(ROOT, 'recordings', 'cameras');
  let previous = null;
  try {
    previous = await focusGame(keys, tele, s => console.log(s));
    if (!previous) throw new Error('the game (dirtrally2.exe) is not running');
    if (!tele.live()) throw new Error('the game does not run (still paused?)');
    const guard = await gameInFront(keys);
    await sleep(800);
    const shots = [screenshot(path.join(dir, 'cam-00.png'))];
    await sleep(settle);
    const still = pictureDistance(shots[0], screenshot(path.join(dir, 'cam-00-again.png')));
    for (let i = 1; i <= presses; i++) {
      await guard();
      keys.tap(camKey, 90);
      await sleep(settle);
      shots.push(screenshot(path.join(dir, `cam-${String(i).padStart(2, '0')}.png`)));
    }
    const d0 = shots.map(s => pictureDistance(s, shots[0])), same = Math.max(0.01, 2.5 * still);
    const n = d0.findIndex((d, i) => i > 0 && d <= same);
    // back to the camera it started on
    const back = n > 0 ? (n - (presses % n)) % n : 0;
    for (let i = 0; i < back; i++) { keys.tap(camKey, 90); await sleep(400); }
    console.log(`\nThe same camera, a moment apart: ${still.toFixed(4)} (pictures closer than ${same.toFixed(4)} are taken as the same camera).`);
    for (let i = 0; i < shots.length; i++) {
      const near = shots.map((s, j) => [j, pictureDistance(shots[i], s)]).filter(([j, d]) => j < i && d <= same).map(([j]) => j);
      console.log(`  cam-${String(i).padStart(2, '0')}.png  ${i ? `${i} press${i > 1 ? 'es' : ''}` : 'start    '}  from the first ${d0[i].toFixed(4)}${near.length ? `  = cam-${String(near[0]).padStart(2, '0')}` : ''}`);
    }
    console.log(n > 0 ? `\n${n} cameras: the picture is the first one again after ${n} presses (pressed ${back} more to come back to it).` : `\nNo picture matched the first in ${presses} presses: more cameras, or pictures that move (see ${path.relative(ROOT, dir)}).`);
    console.log(`Screenshots in ${path.relative(ROOT, dir)}/.`);
  } catch (e) { console.error(`Stopped: ${e.message}`); }
  finally {
    keys.releaseAll();
    if (previous) await bringToFront(keys, previous.pid).catch(() => {});
    keys.close(); tele.close();
  }
} else if (what === 'catalogue') {
  // The cars this game offers, in the order of vehicle select: from the main menu (Freeplay tab) into
  // FREE ROAM's vehicle select, Right through every car reading its name (OCR), matched to
  // samples/dr2-cars.json; back to the main menu. Nothing is driven. Writes recordings/cars-in-game.json.
  const { Keys, findApp, bringToFront, gameInFront, screenText } = await import('./lib/mac.js');
  const { Menus, matchCar } = await import('./lib/menus.js');
  const names = JSON.parse(readFileSync(path.join(ROOT, 'samples/dr2-cars.json'), 'utf8')).cars.map(c => c.car);
  const keys = await openKeys(), game = findApp(/dirtrally2\.exe/i);
  if (!game) { console.error('The game (dirtrally2.exe) is not running.'); keys.close(); process.exit(1); }
  const previous = await keys.front(), shot = path.join(ROOT, 'recordings', 'menus', 'now.png');
  const out = [];
  try {
    // only to the front: no Enter to resume (in the menus it would pick a tile)
    if (!(await bringToFront(keys, game))) throw new Error('could not bring the game to the front');
    await sleep(1200);
    const guard = await gameInFront(keys);
    const menus = new Menus({ keys, guard, read: () => screenText(shot), log: s => console.log(s) });
    await menus.toVehicleSelect();
    let v = await menus.vehicle();
    if (!v.of) throw new Error(`vehicle select, but no "NN / NN" read (read: ${v.name})`);
    console.log(`vehicle select: ${v.of} cars, starting at ${v.at}\n`);
    const seen = new Set();
    while (!seen.has(v.at)) {
      seen.add(v.at);
      const m = matchCar(v.name, names);
      out.push({ at: v.at, read: v.name, car: m.car, score: Number(m.score.toFixed(2)), runnerUp: m.runnerUp, next: Number(m.next.toFixed(2)) });
      console.log(`${String(v.at).padStart(3)} / ${v.of}  ${v.name.padEnd(34)} → ${m.car} (${m.score.toFixed(2)}${m.next > m.score - 0.1 ? `, ${m.runnerUp} ${m.next.toFixed(2)}` : ''})`);
      const was = v.at;
      await menus.press('Right');
      v = await menus.vehicle();
      for (let i = 0; i < 3 && (v.at === was || !v.at); i++) { await sleep(500); v = await menus.vehicle(); }
      if (!v.at) throw new Error('lost the place in the list');
    }
    await menus.backToMain();
    console.log('\nback on the main menu');
  } catch (e) { console.error(`Stopped: ${e.message}`); }
  finally {
    keys.releaseAll();
    await bringToFront(keys, previous.pid).catch(() => {});
    keys.close();
  }
  if (out.length) {
    out.sort((a, b) => a.at - b.at);
    const file = path.join(ROOT, 'recordings', 'cars-in-game.json');
    writeFileSync(file, JSON.stringify({ made: new Date().toISOString(), cars: out }, null, 1) + '\n');
    const unsure = out.filter(c => c.score < 0.45 || c.next > c.score - 0.1), twice = out.filter((c, i) => out.findIndex(d => d.car === c.car) !== i);
    console.log(`${out.length} cars in ${path.relative(ROOT, file)}. Unsure: ${unsure.length ? unsure.map(c => `${c.at} (${c.read})`).join(', ') : 'none'}. Matched twice: ${twice.length ? twice.map(c => c.car).join(', ') : 'none'}.`);
  }
} else {
  console.log('npm run probe -- keys | text | revs | cameras | catalogue   (see the top of tools/probe.js)');
}
process.exit(0);
