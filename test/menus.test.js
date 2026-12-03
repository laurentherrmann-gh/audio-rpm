import test from 'node:test';
import assert from 'node:assert/strict';
import { matchCar, screenOf, vehicleOf, litTile, norm } from '../tools/lib/menus.js';

const at = (text, x, y) => ({ text, x, y });
const names = ['Mini Cooper S', 'Mini Cooper SX1', 'Ford RS200', 'Ford Focus RS Rally 2001', 'Škoda Fabia R5', 'Škoda Fabia Rally 2005', 'Ford Escort Mk II', 'Ford Escort RS Cosworth', 'Peugeot 205 GTI', 'Peugeot 208 R2'];

test('a car read from vehicle select is matched to the car list, OCR slips and accents and all', () => {
  assert.equal(norm('ŠKODA Fabia R5'), 'SKODAFABIAR5');
  assert.deepEqual([matchCar('MINI COOPER S', names).car, matchCar('MINI COOPER S', names).score], ['Mini Cooper S', 1], 'the same letters: sure');
  assert.equal(matchCar('FORD RS200', names).car, 'Ford RS200');
  assert.equal(matchCar('ŠKODA FABIA R5', names).car, 'Škoda Fabia R5');
  const mk2 = matchCar('FORD ESCORT MK ||', names);
  assert.equal(mk2.car, 'Ford Escort Mk II');
  assert.ok(mk2.score - mk2.next > 0.2, 'by a clear margin');
  assert.equal(matchCar('PEUGEOT 205 GT/', names).car, 'Peugeot 205 GTI');
});

test('the screen is told from its text, and vehicle select read without the Mac\'s menu bar', () => {
  assert.equal(screenOf([at('/ MAIN MENU', 0.1, 0.1), at('FREE ROAM', 0.4, 0.6)]), 'main');
  assert.equal(screenOf([at('Continue', 0.1, 0.2), at('Recover Vehicle', 0.1, 0.3), at('Return to Service Area', 0.1, 0.35)]), 'pause', 'not the service area');
  assert.equal(screenOf([at('AEONDITONS SELECT', 0.08, 0.12), at('FREE ROAM', 0.08, 0.2), at('Stage Conditions', 0.08, 0.3)]), 'conditions', 'its title misread');
  assert.equal(screenOf([at('/ SFRVICE ARFA', 0.08, 0.12), at('Start', 0.08, 0.2), at('Tune Vehicle', 0.08, 0.3), at('Quit to Main Menu', 0.08, 0.4)]), 'service', 'its title misread; not the main menu');
  assert.equal(screenOf([at('MAIN ME U', 0.08, 0.12), at('HISTORIC', 0.1, 0.45), at('TIME TRIAL', 0.66, 0.45), at('FREE ROAM', 0.38, 0.66), at('RACENET CLUBS', 0.66, 0.66)]), 'main', 'by its tiles');
  assert.equal(screenOf([at('EXIT GAME', 0.4, 0.4), at('Are you sure you want to exit the game?', 0.4, 0.45)]), 'exit');
  const v = vehicleOf([at('Window', 0.15, 0.01), at('dirtrally2.exe', 0.05, 0.01), at('/ VEHICLE SELECT', 0.08, 0.13), at('PEUGEOT', 0.08, 0.2), at('205 GTI', 0.08, 0.24), at('05 / 52', 0.9, 0.55)]);
  assert.deepEqual(v, { name: 'PEUGEOT 205 GTI', at: 5, of: 52 });
});

test('the main menu\'s lit tile is the one with a subtitle under its name', () => {
  const tiles = [at('HISTORIC', 0.1, 0.45), at('CUSTOM', 0.38, 0.45), at('TIME TRIAL', 0.66, 0.45), at('FIA WORLD RALLYCROSS CHAMPIONSHIP', 0.1, 0.66), at('FREE ROAM', 0.38, 0.66), at('RACENET CLUBS', 0.66, 0.66)];
  assert.equal(litTile(tiles), null);
  assert.equal(litTile([...tiles, at('EXPLORE DIRTFISH', 0.38, 0.69)]), 'FREE ROAM');
  assert.equal(litTile([...tiles, at('CREATE A SOLO OR ONLINE CHAMPIONSHIP', 0.38, 0.48)]), 'CUSTOM');
});
