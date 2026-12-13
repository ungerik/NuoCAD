// A PNG decoder in TypeScript (NuoCAD's own code; inflate is fflate's), so tracing a canvas reads the same pixels in the
// browser's worker, in Node and in tests: browser decoders are not bit-exact across browsers, and a traced step must
// trace the same wherever it first lands (docs/plans/2026-12-13-plan-scans.md, P5).
//
// What it reads and refuses follows what upstream's decoder does (solidcraft decodes with the `image` crate 0.25 over the
// `png` crate 0.18, with `Transformations::EXPAND`, then converts to 8-bit RGBA): every colour type and bit depth, a
// palette and tRNS expanded to an alpha channel, Adam7 interlacing, 16-bit samples brought to 8 bits as the `image` crate
// rounds them, ((v + 128) / 257). A critical chunk with a bad CRC, an unknown critical chunk, a header that breaks the
// rules, missing or short image data are refused; an ancillary chunk's CRC and the zlib checksum are not checked, as the
// `png` crate's defaults skip them. Gamma, colour profiles and animation are ignored, as upstream ignores them.

import { Inflate } from "fflate";

/** A decoded picture: `rgba` holds width × height pixels, 4 bytes each, row by row from the top. */
export interface Rgba8 {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** Why an image cannot be read. */
export class ImageDecodeError extends Error {}

const fail = (why: string): never => {
  throw new ImageDecodeError(why);
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** The CRC-32 a PNG chunk carries (of its type and data). */
export function crc32(b: Uint8Array, start = 0, end = b.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ b[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The channels each colour type has, and the bit depths it allows. */
const COLOUR: Readonly<Record<number, { channels: number; depths: readonly number[] }>> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};

/** Adam7's seven passes: start column, start row, column step, row step. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

export function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && SIGNATURE.every((x, i) => b[i] === x);
}

/**
 * Decodes a PNG into 8-bit RGBA. `maxBytes` caps the decoded picture as upstream's decoder limit does (`max_alloc`): the
 * picture in its own sample format (after the palette and tRNS are expanded) may take at most that many bytes. Throws
 * ImageDecodeError for anything it cannot read.
 */
export function decodePng(b: Uint8Array, maxBytes = Infinity): Rgba8 {
  if (!isPng(b)) fail("not a PNG file");
  const u32 = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
  let pos = 8;
  let header: { width: number; height: number; depth: number; colour: number; interlace: number } | null = null;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let idatDone = false;
  let ended = false;
  while (!ended) {
    if (pos + 12 > b.length) fail("the file ends inside a chunk");
    const length = u32(pos);
    if (length > 0x7fffffff) fail("a chunk declares more than 2^31 bytes");
    const type = String.fromCharCode(b[pos + 4]!, b[pos + 5]!, b[pos + 6]!, b[pos + 7]!);
    if (!/^[A-Za-z]{4}$/.test(type)) fail("a chunk has no valid type");
    const start = pos + 8, end = start + length;
    if (end + 4 > b.length) fail(`the file ends inside its ${type} chunk`);
    // Bit 5 of the first letter: lower case is ancillary.
    const critical = (b[pos + 4]! & 0x20) === 0;
    if (critical && crc32(b, pos + 4, end) !== u32(end)) fail(`its ${type} chunk is damaged (CRC mismatch)`);
    const data = b.subarray(start, end);
    pos = end + 4;
    if (!header && type !== "IHDR") fail(`a ${type} chunk comes before the header`);
    if (type !== "IDAT" && idat.length) idatDone = true;
    switch (type) {
      case "IHDR": {
        if (header) fail("the header comes twice");
        if (length !== 13) fail("the header is not 13 bytes");
        const width = u32(start), height = u32(start + 4);
        const [depth, colour, compression, filter, interlace] = [data[8]!, data[9]!, data[10]!, data[11]!, data[12]!];
        if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) fail("the header declares no valid size");
        const c = COLOUR[colour];
        if (!c || !c.depths.includes(depth)) fail(`the header names colour type ${colour} at ${depth} bits, which PNG does not have`);
        if (compression !== 0 || filter !== 0 || interlace > 1) fail("the header names a compression, filter or interlace method PNG does not have");
        header = { width, height, depth, colour, interlace };
        break;
      }
      case "PLTE":
        if (length % 3 !== 0 || length === 0 || length > 768) fail("its palette has a length PNG does not allow");
        palette = data;
        break;
      case "tRNS":
        trns = data;
        break;
      case "IDAT":
        if (idatDone) fail("its image data is split by other chunks");
        idat.push(data);
        break;
      case "IEND":
        ended = true;
        break;
      default:
        if (critical) fail(`it has a critical chunk ${type} this decoder does not know`);
    }
  }
  if (!header) fail("it has no header");
  const h = header!;
  if (h.colour === 3 && !palette) fail("a palette image has no palette");
  if (!idat.length) fail("it has no image data");
  const channels = COLOUR[h.colour]!.channels;
  const bitsPerPixel = channels * h.depth;
  // What upstream's decoder allocates: the picture expanded (a palette to RGB or RGBA, tRNS to an alpha channel, low bit
  // depths to 8 bits), 1 or 2 bytes a sample.
  const expandedChannels = h.colour === 3 ? (trns ? 4 : 3) : trns && (h.colour === 0 || h.colour === 2) ? channels + 1 : channels;
  if (h.width * h.height * expandedChannels * (h.depth === 16 ? 2 : 1) > maxBytes) fail(`the picture (${h.width} × ${h.height}) is larger than the decoder takes`);
  const passes = h.interlace ? ADAM7.map(([x0, y0, dx, dy]) => ({ x0, y0, dx, dy, w: Math.ceil(Math.max(0, h.width - x0) / dx), h: Math.ceil(Math.max(0, h.height - y0) / dy) })) : [{ x0: 0, y0: 0, dx: 1, dy: 1, w: h.width, h: h.height }];
  const rowBytes = (w: number) => Math.ceil((w * bitsPerPixel) / 8);
  let expected = 0;
  for (const p of passes) if (p.w && p.h) expected += (rowBytes(p.w) + 1) * p.h;
  const raw = inflateExactly(idat, expected);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  // Samples of the whole picture, before expansion: one value (0 to 2^depth - 1) per channel.
  const samples = h.depth === 16 ? new Uint16Array(h.width * h.height * channels) : new Uint8Array(h.width * h.height * channels);
  let at = 0;
  for (const p of passes) {
    if (!p.w || !p.h) continue;
    const rb = rowBytes(p.w);
    let prev = new Uint8Array(rb);
    let cur = new Uint8Array(rb);
    for (let y = 0; y < p.h; y++) {
      const filter = raw[at]!;
      const line = raw.subarray(at + 1, at + 1 + rb);
      at += rb + 1;
      unfilter(filter, line, prev, cur, bpp);
      const row = p.y0 + y * p.dy;
      for (let x = 0; x < p.w; x++) {
        const col = p.x0 + x * p.dx;
        const o = (row * h.width + col) * channels;
        for (let c = 0; c < channels; c++) samples[o + c] = sampleAt(cur, x * channels + c, h.depth);
      }
      [prev, cur] = [cur, prev];
    }
  }
  return toRgba8(h, samples, palette, trns);
}

/** The IDAT stream inflated to exactly `expected` bytes; refused when it holds fewer. Inflating stops once it has them,
 *  so a stream that would inflate far past the picture's size costs no more than the picture. */
function inflateExactly(chunks: readonly Uint8Array[], expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let have = 0;
  let ended = false;
  const inf = new Inflate((data, final) => {
    const n = Math.min(data.length, expected - have);
    out.set(data.subarray(0, n), have);
    have += n;
    if (final) ended = true;
  });
  // The zlib header: deflate, and no preset dictionary (PNG allows none).
  const all = chunks.length === 1 ? chunks[0]! : concat(chunks);
  if (all.length < 2 || (all[0]! & 0x0f) !== 8 || ((all[0]! << 8) | all[1]!) % 31 !== 0 || all[1]! & 0x20) fail("its image data is not a zlib stream");
  const body = all.subarray(2);
  const STEP = 1 << 16;
  try {
    for (let i = 0; i < body.length && have < expected && !ended; i += STEP) {
      const end = Math.min(body.length, i + STEP);
      inf.push(body.subarray(i, end), end === body.length);
    }
  } catch (e) {
    if (have < expected) fail(`its image data cannot be inflated (${e instanceof Error ? e.message : String(e)})`);
  }
  if (have < expected) fail("its image data is shorter than the picture");
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Undoes a row's filter into `cur`, `prev` the row above (zeros for the first). */
function unfilter(filter: number, line: Uint8Array, prev: Uint8Array, cur: Uint8Array, bpp: number): void {
  const n = line.length;
  switch (filter) {
    case 0:
      cur.set(line);
      return;
    case 1:
      for (let i = 0; i < n; i++) cur[i] = (line[i]! + (i >= bpp ? cur[i - bpp]! : 0)) & 255;
      return;
    case 2:
      for (let i = 0; i < n; i++) cur[i] = (line[i]! + prev[i]!) & 255;
      return;
    case 3:
      for (let i = 0; i < n; i++) cur[i] = (line[i]! + (((i >= bpp ? cur[i - bpp]! : 0) + prev[i]!) >> 1)) & 255;
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? cur[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        cur[i] = (line[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      return;
    default:
      fail(`a row has filter type ${filter}, which PNG does not have`);
  }
}

/** Sample `k` of an unfiltered row at `depth` bits. */
function sampleAt(row: Uint8Array, k: number, depth: number): number {
  switch (depth) {
    case 8:
      return row[k]!;
    case 16:
      return (row[2 * k]! << 8) | row[2 * k + 1]!;
    default: {
      const bit = k * depth;
      return (row[bit >> 3]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    }
  }
}

/** The samples as 8-bit RGBA, as upstream's EXPAND and to_rgba8 make them. */
function toRgba8(h: { width: number; height: number; depth: number; colour: number }, s: Uint8Array | Uint16Array, palette: Uint8Array | null, trns: Uint8Array | null): Rgba8 {
  const n = h.width * h.height;
  const out = h.colour === 6 && h.depth === 8 ? new Uint8Array(0) : new Uint8Array(n * 4);
  const max = (1 << h.depth) - 1;
  // A sample at its depth to 8 bits: low depths scaled up (1 bit to 0 or 255, 2 bits times 85, 4 bits times 17), 16 bits
  // rounded down as the `image` crate does.
  const to8 = h.depth === 16 ? (v: number) => ((v + 128) / 257) | 0 : h.depth === 8 ? (v: number) => v : (v: number) => ((v * 255) / max) | 0;
  switch (h.colour) {
    case 3: {
      // A 256-entry table, unknown indices opaque black; a tRNS longer than the palette is ignored (png crate).
      const table = new Uint8Array(256 * 4);
      for (let i = 0; i < 256; i++) table[i * 4 + 3] = 255;
      const entries = palette!.length / 3;
      for (let i = 0; i < entries; i++) table.set(palette!.subarray(i * 3, i * 3 + 3), i * 4);
      if (trns && trns.length <= entries) for (let i = 0; i < trns.length; i++) table[i * 4 + 3] = trns[i]!;
      for (let i = 0; i < n; i++) out.set(table.subarray(s[i]! * 4, s[i]! * 4 + 4), i * 4);
      break;
    }
    case 0: {
      const key = trns && trns.length >= 2 ? ((trns[0]! << 8) | trns[1]!) : -1;
      for (let i = 0; i < n; i++) {
        const v = to8(s[i]!);
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
        out[i * 4 + 3] = s[i] === key ? 0 : 255;
      }
      break;
    }
    case 2: {
      const key = trns && trns.length >= 6 ? [(trns[0]! << 8) | trns[1]!, (trns[2]! << 8) | trns[3]!, (trns[4]! << 8) | trns[5]!] : null;
      for (let i = 0; i < n; i++) {
        const r = s[i * 3]!, g = s[i * 3 + 1]!, b = s[i * 3 + 2]!;
        out[i * 4] = to8(r);
        out[i * 4 + 1] = to8(g);
        out[i * 4 + 2] = to8(b);
        out[i * 4 + 3] = key && r === key[0] && g === key[1] && b === key[2] ? 0 : 255;
      }
      break;
    }
    case 4:
      for (let i = 0; i < n; i++) {
        const v = to8(s[i * 2]!);
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
        out[i * 4 + 3] = to8(s[i * 2 + 1]!);
      }
      break;
    default:
      // RGBA at 8 bits is the picture as it is.
      if (h.depth === 8) return { width: h.width, height: h.height, rgba: s as Uint8Array };
      for (let i = 0; i < n * 4; i++) out[i] = to8(s[i]!);
  }
  return { width: h.width, height: h.height, rgba: out };
}
