// Learn a car's tone map (public/detectors/tones.js) from a recording: the offline reference gives
// the rpm, the pipeline's own spectrum gives the levels of the engine's orders at that rpm.
import { ToneLearner, orderLevels } from '../../public/detectors/tones.js';
import { replay } from './audio.js';
import { referenceRpm, REF } from './reference.js';

const HALF_WINDOW = 0.085; // s: the spectrum the pipeline has at t describes the sound around t − this

/** Where the reference of a car with that many cylinders can be trusted: sure, and on a tone such an engine has. */
export function trustedFrames(ref, cylinders) {
  const trusted = new Array(ref.rpm.length).fill(false);
  for (const s of ref.stretches) {
    if (!s.sure || (cylinders && ![cylinders, cylinders / 2, 2 * cylinders].includes(s.j))) continue;
    for (let i = Math.round((s.from - ref.t[0]) / REF.hop); i <= Math.round((s.to - ref.t[0]) / REF.hop); i++) trusted[i] = true;
  }
  return trusted;
}

/**
 * @param {Float32Array} samples  @param {number} fs  @param {number} cylinders
 * @param {{ ref?: object, keep?: (t:number) => boolean, rpmAt?: (t:number) => number|null }} [opts]
 *   keep: which moments to learn from (default all). redline: the car's (the reference's check). rpmAt: the true rpm at a moment of the sound, when
 *   it is known (a recording with the game's telemetry): the reference is then not needed.
 * @returns {{ map: object, frames: number }} frames = spectra learned from
 */
export function learnTones(samples, fs, cylinders, { rpmAt = null, redline = null, ref = rpmAt ? null : referenceRpm(samples, fs, { cylinders, redline }), keep = () => true, edges = undefined, fit = 0 } = {}) {
  const trusted = ref ? trustedFrames(ref, cylinders) : null, learner = new ToneLearner(edges);
  let frames = 0;
  replay(samples, fs, { cylinders, idle: 800, redline: 9000, gyro: { every: 0.05 } }, (t, r, pipe) => {
    const spec = pipe.gyroSpec;
    if (!spec || spec.t !== t || !keep(t)) return; // a new spectrum this step
    let rpm;
    if (rpmAt) rpm = rpmAt(t - HALF_WINDOW);
    else { const i = Math.round((t - HALF_WINDOW - ref.t[0]) / REF.hop); rpm = i >= 0 && trusted[i] ? ref.rpm[i] : null; }
    if (!(rpm > 0)) return;
    // fit: the rpm within ±fit whose firing tones (orders of the cycle a multiple of N/2, or N for an
    // odd count) stand out most: a curve is not right to the 3% a map's tones may sit from their place
    if (fit) rpm = fitTones(spec, rpm, cylinders, fit);
    const levels = orderLevels(spec.db, spec.binHz, rpm / 120);
    if (levels) { learner.add(rpm, levels); frames++; }
  });
  return { map: learner.map(), frames };
}

/** The rpm near `rpm` (within ±fit, 0.25% steps) where the engine's firing tones and their multiples are loudest. */
export function fitTones({ db, binHz }, rpm, cylinders, fit) {
  const step = cylinders % 2 ? cylinders : cylinders / 2;
  let best = rpm, top = -Infinity;
  for (let r = rpm * (1 - fit); r <= rpm * (1 + fit); r *= 1.0025) {
    const fc = r / 120;
    let sum = 0, n = 0;
    for (let k = step; k <= 16; k += step) {
      const i = Math.round((k * fc) / binHz);
      if (i < 1 || i >= db.length - 1) break;
      sum += Math.max(db[i - 1], db[i], db[i + 1]); n++;
    }
    if (n && sum / n > top) { top = sum / n; best = r; }
  }
  return best;
}
