// Going through DiRT Rally 2.0's menus by key, knowing where we are from the screen (OCR, tools/mac/
// ocr.swift through screenText). The route was learned by watching the user (docs/automation.md,
// "Menus"): main menu (Freeplay tab) → FREE ROAM → conditions → vehicle select → service area.
import { sleep } from './drive.js';

/** Letters and digits only, upper case, accents folded (Š → S): what OCR's slips are compared on. */
export const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const bigrams = s => { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a; };
/** How alike two names are (Dice on letter pairs, 0..1): OCR's "205 GT/" is still near "205 GTI". */
export function similarity(a, b) {
  const A = bigrams(norm(a)), pool = bigrams(norm(b)), total = A.length + pool.length;
  let n = 0;
  for (const x of A) { const i = pool.indexOf(x); if (i >= 0) { n++; pool.splice(i, 1); } }
  return total ? (2 * n) / total : 0;
}

/**
 * The car list's name nearest what was read: { car, score, next } (next: the runner-up's score).
 * The same letters and digits is a sure match (1); else the nearest by letter pairs.
 */
export function matchCar(read, names) {
  const s = names.map(car => ({ car, score: norm(read) === norm(car) ? 1 : similarity(read, car) })).sort((a, b) => b.score - a.score);
  return { car: s[0]?.car ?? null, score: s[0]?.score ?? 0, next: s[1]?.score ?? 0, runnerUp: s[1]?.car ?? null };
}

/** Which screen the text is: 'main', 'conditions', 'vehicle', 'service', 'pause', 'quit', 'exit' or null. */
export function screenOf(lines) {
  const all = lines.map(l => l.text).join(' · ').toUpperCase();
  if (/EXIT GAME/.test(all)) return 'exit';
  if (/ARE YOU SURE YOU WANT TO QUIT/.test(all)) return 'quit';
  if (/VEHICLE SELECT/.test(all)) return 'vehicle';
  if (/ONDI?T[I1]?ONS SELECT|STAGE CONDITIONS/.test(all)) return 'conditions'; // the title's red letters are often misread ("AEONDITONS")
  if (/PAUSE MENU|RECOVER VEHICLE/.test(all)) return 'pause'; // before the service area: it offers "Return to Service Area"
  if (/SERVICE AREA|TUNE VEHICLE/.test(all)) return 'service'; // its red title is not always read
  if (/(?<!TO )MAIN MENU/.test(all)) return 'main'; // not the service area's "Quit to Main Menu"
  if (/FREE ROAM/.test(all) && /RACENET CLUBS|TIME TRIAL/.test(all)) return 'main'; // by its tiles: the red title is read "MAIN ME U"
  return null;
}

/**
 * What vehicle select shows: the maker and model (the text at the top left, under the screen's title)
 * and the place in the list ("05 / 52").
 */
export function vehicleOf(lines) {
  // below the Mac's menu bar and the window's title (y > 0.05), above the cars' pictures
  const name = lines.filter(l => l.y > 0.05 && l.y < 0.27 && l.x < 0.4 && !/VEHICLE SELECT/i.test(l.text) && norm(l.text).length >= 2).sort((a, b) => a.y - b.y).map(l => l.text);
  const pos = lines.map(l => /(\d{1,3})\s*\/\s*(\d{1,3})/.exec(l.text)).find(Boolean);
  return { name: name.join(' '), at: pos ? Number(pos[1]) : null, of: pos ? Number(pos[2]) : null };
}

/** The main menu's Freeplay tiles, [row, column]. */
export const TILES = { HISTORIC: [0, 0], CUSTOM: [0, 1], 'TIME TRIAL': [0, 2], 'FIA WORLD RALLYCROSS': [1, 0], 'FREE ROAM': [1, 1], 'RACENET CLUBS': [1, 2] };
/**
 * The highlighted tile on the main menu: the one with a subtitle (red, just under its name; the
 * others have none). Returns its name, or null.
 */
export function litTile(lines) {
  const labels = [];
  for (const l of lines) for (const name of Object.keys(TILES)) if (norm(l.text).startsWith(norm(name))) labels.push({ name, ...l });
  for (const lab of labels) {
    const sub = lines.find(l => l !== lab && l.y > lab.y + 0.005 && l.y < lab.y + 0.06 && Math.abs(l.x - lab.x) < 0.06 && !labels.some(o => o.text === l.text) && norm(l.text).length >= 6);
    if (sub) return lab.name;
  }
  return null;
}
export const freeRoamLit = lines => litTile(lines) === 'FREE ROAM';

/**
 * Menus driven by keys, read from the screen. `keys` (tools/lib/mac.js Keys), `read()` → OCR lines of
 * the screen now, `guard()` throws when the game is no longer in front.
 */
export class Menus {
  /**
   * `gap`: between keys of a sequence sent without looking (the game takes them at that pace);
   * `settle`: after the last, before the screen is read.
   */
  constructor({ keys, read, guard = async () => {}, log = () => {}, settle = 350, gap = 130 }) { Object.assign(this, { keys, read, guard, log, settle, gap }); }

  /** Keys one after the other without looking ('Right' or ['Up', 'Left', 'Left']), `times` over; then settle. */
  async press(keys, times = 1) {
    const seq = [].concat(keys);
    for (let i = 0; i < times; i++) for (const key of seq) { await this.guard(); this.keys.tap(key, 50); await sleep(this.gap); }
    await sleep(this.settle);
  }

  /** The screen now: { screen, lines }. */
  now() { const lines = this.read(); return { screen: screenOf(lines), lines }; }

  /** Wait for one of `screens` (up to `seconds`): the screen and its lines, or throws. */
  async waitFor(screens, seconds = 10) {
    const want = [].concat(screens), t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < seconds * 1000) {
      last = this.now();
      if (want.includes(last.screen)) return last;
      await sleep(100); // a reading takes 0.4 s itself
    }
    throw new Error(`waited ${seconds} s for ${want.join(' or ')}, the screen is ${last?.screen ?? 'not one known'}`);
  }

  /** From the main menu (Freeplay tab) to vehicle select, through FREE ROAM and its conditions. */
  async toVehicleSelect() {
    let { screen, lines } = this.now();
    if (screen === 'vehicle') return;
    if (screen === null) ({ screen, lines } = await this.waitFor(['main', 'conditions', 'vehicle', 'exit'], 30)); // loading
    if (screen === 'vehicle') return;
    if (screen === 'conditions') return this.confirmConditions();
    if (screen === 'exit') { await this.press('Escape'); ({ screen, lines } = this.now()); } // "exit the game?": Back (never Return: YES would quit)
    if (screen !== 'main') throw new Error(`not on the main menu (the screen is ${screen ?? 'not one known'})`);
    if (!lines.some(l => /FREE ROAM/i.test(l.text))) throw new Error('the main menu is not on its Freeplay tab (no FREE ROAM tile)');
    // FREE ROAM is the middle tile of the lower row: from any tile, Up, Left, Left, Down, Right; checked,
    // and else from the lit tile one key at a time
    if (!freeRoamLit(lines)) { await this.press(['Up', 'Left', 'Left', 'Down', 'Right']); lines = this.read(); }
    const [tr, tc] = TILES['FREE ROAM'];
    for (let step = 0; step < 8 && !freeRoamLit(lines); step++) {
      const lit = litTile(lines);
      if (!lit) throw new Error('no tile highlighted on the main menu');
      const [r, c] = TILES[lit];
      const key = r !== tr ? (r < tr ? 'Down' : 'Up') : c < tc ? 'Right' : 'Left';
      this.log(`main menu: ${lit} lit, ${key}`);
      await this.press(key);
      lines = this.read();
    }
    if (!freeRoamLit(lines)) throw new Error(`could not reach the FREE ROAM tile (lit: ${litTile(lines) ?? 'none'})`);
    this.log('main menu: FREE ROAM');
    // Return, again while the main menu stays: just after quitting a drive it is "Communicating with
    // server..." a while and takes no keys
    const t0 = Date.now();
    let pressed = 0;
    while (Date.now() - t0 < 40000) {
      const busy = lines.some(l => /COMMUNICATING/i.test(l.text)), screen = screenOf(lines);
      if (screen === 'conditions') return this.confirmConditions();
      if ((screen === 'main' || screen === null) && freeRoamLit(lines) && !busy && Date.now() - pressed > 2500) {
        if (pressed) this.log('main menu: Return once more');
        await this.press('Return'); pressed = Date.now();
      }
      if (Date.now() - (this.told ?? 0) > 5000) { this.told = Date.now(); this.log(`  waiting: screen ${screen ?? 'unknown'}, lit ${litTile(lines) ?? 'none'}${busy ? ', communicating with the server' : ''}`); }
      await sleep(100);
      lines = this.read();
    }
    throw new Error('FREE ROAM did not open');
  }

  /** Conditions select: Down to CONFIRM, Return, and wait for vehicle select. */
  async confirmConditions() {
    this.log('conditions: confirm');
    await this.press(['Down', 'Return']);
    await this.waitFor('vehicle', 30);
  }

  /** On vehicle select: the car shown now ({ name, at, of }), read until two readings agree (the name comes in letter by letter). */
  async vehicle() {
    let v = vehicleOf(this.read());
    for (let i = 0; i < 6; i++) {
      await sleep(100);
      const w = vehicleOf(this.read());
      if (w.at === v.at && w.name === v.name && w.at) return w;
      v = w;
    }
    return v;
  }

  /**
   * On vehicle select, go to `target` (a car list name) at place `at` in the game's list: the shorter
   * way round, then checked by the name on screen.
   */
  async pickCar(target, at, names) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const v = await this.vehicle();
      if (!v.at || !v.of) throw new Error(`vehicle select, but no place read (read: ${v.name})`);
      if (v.at === at) {
        let m = matchCar(v.name, names);
        // the name comes in letter by letter: "BMW" alone matched the M1 Procar, not the E30 (read again)
        for (let k = 0; k < 4 && m.car !== target; k++) { await sleep(400); const again = await this.vehicle(); if (again.at === at) { v.name = again.name; m = matchCar(v.name, names); } }
        if (m.car !== target) throw new Error(`at ${at} the screen shows ${v.name} (${m.car}), not ${target}: the game's list changed? (npm run probe -- catalogue)`);
        this.log(`vehicle select: ${v.name} (${at} / ${v.of})`);
        return;
      }
      // the cars are always in the same order: all the presses at once, then one look
      // Right goes round from the last car to the first; Left stops at the first
      const right = (at - v.at + v.of) % v.of, left = at < v.at ? v.at - at : Infinity;
      if (attempt) this.log(`vehicle select: at ${v.at}, not ${at} (keys lost): once more`);
      await this.press(left < right ? 'Left' : 'Right', Math.min(left, right));
    }
    throw new Error(`could not reach place ${at} in vehicle select`);
  }

  /**
   * After a car is taken: through loading screens and videos (Return skips them) to the service area,
   * then Start. `live()` says when the car is out (the telemetry runs).
   */
  async startFromService(live, seconds = 120) {
    const t0 = Date.now();
    let pressed = Date.now(), started = false, liveSince = null;
    while (Date.now() - t0 < seconds * 1000) {
      const { screen } = this.now();
      // out: Start pressed and the telemetry running, or the telemetry running 2 s with no menu on screen
      // (the service area itself may send it)
      liveSince = live() ? liveSince ?? Date.now() : null;
      if (liveSince && (started || (screen === null && Date.now() - liveSince > 2000))) return;
      if (screen === 'service' && !started) { this.log('service area: Start'); await this.press('Return'); started = true; pressed = Date.now(); continue; }
      if (screen === 'exit' || screen === 'main' || screen === 'vehicle') throw new Error(`expected the service area, the screen is ${screen}`);
      if (screen === null && Date.now() - pressed > 2500) { await this.press('Return'); pressed = Date.now(); } // a video or "press to continue"
      await sleep(100);
    }
    throw new Error(`the car was not out after ${seconds} s`);
  }

  /**
   * While driving: pause menu → Quit to Main Menu (Up wraps to it) → YES, without looking; then the
   * main menu after loading. A key lost on the way leaves the pause menu or the question up: finished
   * by looking.
   */
  async quitToMain() {
    await this.press('Escape'); await sleep(250);
    await this.press(['Up', 'Return']); await sleep(250);
    await this.press(['Up', 'Return']);
    for (let i = 0; i < 4; i++) {
      const { screen } = await this.waitFor(['main', 'exit', 'pause', 'quit'], 60);
      if (screen === 'main' || screen === 'exit') return;
      this.log(`quitting: still on ${screen}, by looking`);
      if (screen === 'pause') { await this.press(['Up', 'Return']); await this.waitFor('quit', 5); }
      await this.press(['Up', 'Return']);
    }
    throw new Error('could not quit to the main menu');
  }

  /** From vehicle select back to the main menu (Escape twice, checked). */
  async backToMain() {
    for (let i = 0; i < 3; i++) {
      const { screen } = this.now();
      if (screen === 'main') return;
      if (screen === 'exit') { await this.press('Escape'); continue; } // "exit the game?": Back
      await this.press('Escape');
      await sleep(500);
    }
    await this.waitFor('main', 5);
  }
}
