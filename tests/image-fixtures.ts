// Pictures for the tracer's and the decoders' tests (canvas-trace.test.ts, image-decode.test.ts): a minimal PNG encoder
// (fflate's zlib, no filters) and the two pictures upstream's canvas_sketch.rs tests draw at
// 54dafd856a4ca349dfce7ece7446447405a3a761, pixel for pixel.

import { zlibSync } from "fflate";
import { crc32 } from "../src/util/crc32.js";

/** A PNG of `rgba` (w × h, 4 bytes a pixel) as 8-bit RGBA, or `colour` 0 (grey), 2 (RGB) or 4 (grey + alpha) with the
 *  channels taken from `rgba` (grey from red). Filter 0 on every row. */
export function encodePng(w: number, h: number, rgba: Uint8Array, colour: 0 | 2 | 4 | 6 = 6): Uint8Array {
  const n = colour === 0 ? 1 : colour === 2 ? 3 : colour === 4 ? 2 : 4;
  const raw = new Uint8Array(h * (1 + w * n));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = y * (1 + w * n) + 1 + x * n;
      if (colour === 0) raw[d] = rgba[s]!;
      else if (colour === 4) (raw[d] = rgba[s]!), (raw[d + 1] = rgba[s + 3]!);
      else for (let k = 0; k < n; k++) raw[d + k] = rgba[s + k]!;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w), dv.setUint32(4, h);
  ihdr.set([8, colour, 0, 0, 0], 8);
  return pngOf([["IHDR", ihdr], ["IDAT", zlibSync(raw)], ["IEND", new Uint8Array()]]);
}

/** A PNG file of the chunks given, each with its length and CRC. */
export function pngOf(chunks: readonly (readonly [string, Uint8Array])[]): Uint8Array {
  const out = new Uint8Array(8 + chunks.reduce((n, [, d]) => n + 12 + d.length, 0));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dv = new DataView(out.buffer);
  let at = 8;
  for (const [type, data] of chunks) {
    dv.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    dv.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

/** A w × h picture painted by `paint(x, y)` (RGBA). */
export function paint(w: number, h: number, paint: (x: number, y: number) => readonly [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(paint(x, y), (y * w + x) * 4);
  return out;
}

/** Upstream picture(): a white 200 × 100 PNG with a black ring (outer r 40, inner r 15) and a black square. */
export function picture(): Uint8Array {
  return encodePng(200, 100, paint(200, 100, (x, y) => {
    const d = Math.hypot(x - 50, y - 50);
    return (d >= 15 && d < 40) || (x >= 120 && x < 180 && y >= 20 && y < 80) ? [0, 0, 0, 255] : [255, 255, 255, 255];
  }));
}

/** Upstream shapes(): a white 200 × 100 PNG with a red disc (centre 50, 50; radius 30) holding a darker red disc (radius
 *  12), and a blue square (x 120 to 180, y 20 to 80). */
export function shapes(): Uint8Array {
  return encodePng(200, 100, paint(200, 100, (x, y) => {
    const d = Math.hypot(x - 50, y - 50);
    if (d < 12) return [200, 0, 0, 255];
    if (d < 30) return [255, 0, 0, 255];
    if (x >= 120 && x < 180 && y >= 20 && y < 80) return [0, 0, 255, 255];
    return [255, 255, 255, 255];
  }));
}
