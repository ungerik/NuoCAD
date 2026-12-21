// PNG files of RGBA pixels, written byte for byte the same for the same pixels (the demo gallery's pictures,
// src/runtime/thumbnail.ts), and read back when this module wrote them (the tests compare a picture with a fresh one).

import { unzlibSync, zlibSync } from "fflate";
import { decodePng, isPng, PNG_SIGNATURE } from "../image/png.js";
import { crc32 } from "../util/crc32.js";

/** `rgba` (width × height × 4 bytes, rows top to bottom, not premultiplied) as a PNG: 8-bit RGBA, no filter. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (rgba.length !== width * height * 4) throw new Error(`${rgba.length} bytes are not ${width} × ${height} RGBA pixels`);
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return wrapPng(width, height, 6, raw);
}

/** `rgba` encoded as a PNG with maximum compression: strips the alpha channel to 8-bit RGB when all pixels are opaque,
 *  chooses the best PNG scanline filter (None, Sub, Up, Average, Paeth) per row using the minimum sum of absolute
 *  residuals, and compresses IDAT with zlib level 9. Pixel-identical when decoded by any standard PNG decoder. */
export function encodeMaxPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (rgba.length !== width * height * 4) throw new Error(`${rgba.length} bytes are not ${width} × ${height} RGBA pixels`);
  if (width <= 0 || height <= 0) throw new Error(`invalid PNG dimensions ${width} × ${height}`);

  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) {
      opaque = false;
      break;
    }
  }

  const bpp = opaque ? 3 : 4;
  const colorType = opaque ? 2 : 6;
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const cur = new Uint8Array(stride);
  let prev = new Uint8Array(stride);
  const candidates = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];

  for (let y = 0; y < height; y++) {
    if (opaque) {
      const srcRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        cur[x * 3] = rgba[srcRow + x * 4]!;
        cur[x * 3 + 1] = rgba[srcRow + x * 4 + 1]!;
        cur[x * 3 + 2] = rgba[srcRow + x * 4 + 2]!;
      }
    } else {
      cur.set(rgba.subarray(y * stride, (y + 1) * stride));
    }

    let bestFilter = 0;
    let bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      const buf = candidates[f]!;
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const x = cur[i]!;
        const a = i >= bpp ? cur[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const v = (x - pred) & 255;
        buf[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
      }
    }

    const rowOffset = y * (stride + 1);
    raw[rowOffset] = bestFilter;
    raw.set(candidates[bestFilter]!, rowOffset + 1);
    prev.set(cur);
  }

  return wrapPng(width, height, colorType, raw);
}

/** Re-encodes any valid PNG with `encodeMaxPng` (max compression: optimal RGB/RGBA, adaptive row filtering, zlib level
 *  9), returning the smaller of the recompressed bytes or the original input. Leaves non-PNG or malformed bytes
 *  untouched so callers never fail or grow an already-optimal image. */
export function recompressPngMax(pngBytes: Uint8Array): Uint8Array {
  if (!isPng(pngBytes)) return pngBytes;
  try {
    const decoded = decodePng(pngBytes, 256 * 2 ** 20);
    const compressed = encodeMaxPng(decoded.rgba, decoded.width, decoded.height);
    return compressed.length < pngBytes.length ? compressed : pngBytes;
  } catch {
    return pngBytes;
  }
}

function wrapPng(width: number, height: number, colorType: 2 | 6, raw: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, colorType, 0, 0, 0], 8); // 8 bits, RGB or RGBA, deflate, adaptive filtering, no interlace
  const chunks = [chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw, { level: 9 })), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(8 + chunks.reduce((n, c) => n + c.length, 0));
  out.set(PNG_SIGNATURE);
  let at = 8;
  for (const c of chunks) out.set(c, (at += c.length) - c.length);
  return out;
}

/** The pixels of a PNG encodePng wrote (8-bit RGBA, unfiltered rows); throws on any other PNG. */
export function decodeOwnPng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  if (!PNG_SIGNATURE.every((b, i) => png[i] === b)) throw new Error("not a PNG");
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0, height = 0;
  const data: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const len = v.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = v.getUint32(at + 8);
      height = v.getUint32(at + 12);
      if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0) throw new Error("not an 8-bit RGBA PNG without interlace");
    } else if (type === "IDAT") data.push(body);
    at += 12 + len;
  }
  const raw = unzlibSync(concat(data));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    if (raw[row] !== 0) throw new Error(`row ${y} is filtered`);
    rgba.set(raw.subarray(row + 1, row + 1 + width * 4), y * width * 4);
  }
  return { width, height, rgba };
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
}
