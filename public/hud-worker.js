// HUD worker: reads DiRT Rally 2.0's instrument cluster from a video track (a capture card, or the
// game's window shared with the page), frame by frame, and sends the rpm, gear and speed it shows to
// the server (which sends them to SimHub in place of the sound's while they are fresh) and to the page.
// The frames come as a stream of VideoFrames (MediaStreamTrackProcessor's, handed over by the page),
// so that reading goes on while the tab is hidden.
import { HUD, dialTop, findDial, readArc, readHud, Unsmooth } from './detectors/hud.js';

// the part of the picture the cluster is in (as tools/mac/frames.swift records it), and the height it
// is brought to: the size the templates and dials of hud.json were learned at
const PART = { x: 0.72, y: 0.5, w: 0.28, h: 0.5 }, HEIGHT = 430;
let hud = { cars: {} }, car = null, redline = null, ws = null, dial = null, canvas = null, ctx = null;
let unsmooth = new Unsmooth(), lost = 0, frames = 0, read = 0, lastPost = 0

function connect(url) {
  ws = new WebSocket(url);
  ws.onclose = () => setTimeout(() => connect(url), 1000);
  ws.onerror = () => { /* onclose follows */ };
}

/** The dial to start from: this car's, else the one most cars have (all scaled to the picture's part). */
function knownDial(width, height) {
  const cars = Object.values(hud.cars ?? {}), own = car && hud.cars?.[car];
  const pick = own ?? cars.sort((a, b) => a.dial.r - b.dial.r)[cars.length >> 1];
  if (!pick) return null;
  const k = height / pick.size[1];
  return { cx: pick.dial.cx * k, cy: pick.dial.cy * k, r: pick.dial.r * k };
}
/** rpm from the arc: this car's scale as measured, else the one its redline gives (dialTop). */
function scale() {
  const own = car && hud.cars?.[car];
  return own ?? { top: dialTop(redline ?? 7500), off: 0 };
}

async function readFrames(readable) {
  const reader = readable.getReader();
  for (;;) {
    const { value: frame, done } = await reader.read();
    if (done) break;
    try { onFrame(frame); } finally { frame.close(); }
  }
  self.postMessage({ type: 'hud-ended' });
}

function onFrame(frame) {
  frames++;
  const W = frame.displayWidth, H = frame.displayHeight;
  const sx = Math.round(PART.x * W), sy = Math.round(PART.y * H), sw = Math.round(PART.w * W), sh = Math.round(PART.h * H);
  const h = HEIGHT, w = Math.round((sw / sh) * h);
  if (!canvas || canvas.width !== w) { canvas = new OffscreenCanvas(w, h); ctx = canvas.getContext('2d', { willReadFrequently: true }); dial = null; }
  ctx.drawImage(frame, sx, sy, sw, sh, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  dial ??= knownDial(w, h);
  let r = dial ? readHud(img, dial, hud.templates) : { arc: null, gear: null, speed: null };
  if (r.arc === null) {
    // not where it was: look for it again now and then (a camera without the cluster, a menu, another size)
    if (++lost % 30 === 0) { const d = findDial([img]); if (d && d.r > 0.15 * h && d.r < 0.4 * h && readArc(img, d) !== null) { dial = d; r = readHud(img, dial, hud.templates); } }
  } else lost = 0;
  // (not refitted on the picture: a fit on one frame lands a few pixels off, which the rpm survives
  // but not the digits; the dial of hud.json is the median of 52 cars' fits)
  const t = frame.timestamp / 1e6, { top, off } = scale();
  const u = unsmooth.push(t, r.arc);
  const rpm = u === null ? null : Math.max(0, u * top + off);
  const gear = r.gear === null ? null : r.gear === 'N' ? 0 : r.gear === 'R' ? -1 : Number(r.gear);
  if (rpm !== null) read++;
  if (ws?.readyState === 1 && (rpm !== null || gear !== null || r.speed !== null)) ws.send(JSON.stringify({ type: 'hud', rpm, gear, speed: r.speed }));
  const now = performance.now();
  if (now - lastPost > 50) { lastPost = now; self.postMessage({ type: 'hud', rpm, gear: r.gear, speed: r.speed, arc: r.arc, frames, read, size: [W, H], dial: Boolean(dial) }); }
}

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') {
    hud = m.hud ?? hud; car = m.car ?? null; redline = m.redline ?? null;
    if (m.ws) connect(m.ws);
    readFrames(m.readable);
  } else if (m.type === 'car') {
    redline = m.redline ?? redline;
    if ((m.car || null) !== car) { car = m.car || null; unsmooth = new Unsmooth(HUD.tau); dial = null; }
  }
};
