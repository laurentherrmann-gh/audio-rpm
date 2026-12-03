// A recording's HUD frames (npm run record --frames): <base>.frames.bin, each frame
// [time in the sound, float64 LE][length, uint32 LE][JPEG]. Decoded with sips (macOS) to BMP, read
// here into { width, height, data: RGBA } as a canvas gives it.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** The frames: [{ t, jpeg }]. */
export function readFrames(bin) {
  const b = readFileSync(bin), out = [];
  for (let o = 0; o + 12 <= b.length;) {
    const t = b.readDoubleLE(o), n = b.readUInt32LE(o + 8);
    out.push({ t, jpeg: b.subarray(o + 12, o + 12 + n) });
    o += 12 + n;
  }
  return out;
}

/** A BMP file as { width, height, data: RGBA }. */
export function readBmp(file) {
  const b = readFileSync(file), off = b.readUInt32LE(10), w = b.readInt32LE(18), hr = b.readInt32LE(22), bpp = b.readUInt16LE(28) / 8, h = Math.abs(hr);
  const row = Math.ceil((w * bpp) / 4) * 4, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = hr > 0 ? h - 1 - y : y;
    for (let x = 0; x < w; x++) { const i = off + sy * row + x * bpp, o = (y * w + x) * 4; data[o] = b[i + 2]; data[o + 1] = b[i + 1]; data[o + 2] = b[i]; data[o + 3] = 255; }
  }
  return { width: w, height: h, data };
}

/**
 * Decode frames to pictures, all at once (one sips per 400), kept on disk: `picture(i)` reads one
 * (a pull's 450 frames would take 300 MB in memory). `close()` deletes them.
 */
export function openPictures(frames) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hud-'));
  const jpg = path.join(dir, 'jpg'), bmp = path.join(dir, 'bmp'), name = i => `${String(i).padStart(5, '0')}`;
  spawnSync('mkdir', ['-p', jpg, bmp]);
  frames.forEach((f, i) => writeFileSync(path.join(jpg, `${name(i)}.jpg`), f.jpeg));
  const files = readdirSync(jpg).sort().map(f => path.join(jpg, f));
  for (let i = 0; i < files.length; i += 400) {
    const r = spawnSync('sips', ['-s', 'format', 'bmp', ...files.slice(i, i + 400), '--out', bmp], { encoding: 'utf8' });
    if (r.status !== 0) { rmSync(dir, { recursive: true, force: true }); throw new Error(`sips: ${r.stderr}`); }
  }
  return {
    count: frames.length,
    picture: i => readBmp(path.join(bmp, `${name(i)}.bmp`)),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
