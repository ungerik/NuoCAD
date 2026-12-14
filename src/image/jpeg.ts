// A baseline and progressive JPEG decoder in TypeScript (NuoCAD's own code), so tracing a canvas reads the same pixels in
// the browser's worker, in Node and in tests: browser JPEG decoders differ from each other, and a traced step must trace
// the same wherever it first lands (docs/plans/2026-12-13-plan-scans.md, P5).
//
// Upstream (solidcraft) decodes JPEG with the `image` crate 0.25 over zune-jpeg 0.5.15 (MIT OR Apache-2.0 OR Zlib). Its
// arithmetic is followed here so the pixels come out as upstream's do: the integer IDCT (stb_image's factorisation, with
// zune-jpeg's DC-only and 4×4 shortcuts), "fancy" upsampling of 2× subsampled chroma (each output sample 3/4 its own and
// 1/4 its neighbour, vertically then horizontally), BT.601 full-range YCbCr to RGB in 14-bit fixed point, and Adobe's
// CMYK and YCCK through the same rounded multiply. No EXIF orientation is applied (upstream's ImageReader::decode applies
// none). Like zune-jpeg in its default (non-strict) mode, damaged entropy-coded data is not an error: the bits past the
// end of the data or a marker read as zeros, and a code no table has stops the scan, the picture keeping what was
// decoded: in a baseline picture the rest of the row of MCUs keeps what the row before left in zune-jpeg's row buffer,
// and the rows after it are grey (128), from where zune-jpeg had written its pixels. A header that breaks the format, a
// table a scan needs and does not have, arithmetic coding, lossless or hierarchical frames, 12-bit samples, component
// counts other than 1, 3 and 4, and more than 100 scans (zune-jpeg's cap) are refused.
//
// One known difference: zune-jpeg pads the data's end with up to four zero bytes and then reads on with a counter that
// wraps, so the last block or two before a cut in a file that ends mid-scan can differ from upstream's (a progressive
// file cut short differs in a few hundred samples of 290 000; a baseline one matched in every case tried). Whole files,
// and damaged ones that still end with their markers, decode to upstream's pixels.

import { ImageDecodeError, type Rgba8 } from "./png.js";

const fail = (why: string): never => {
  throw new ImageDecodeError(why);
};

/** Natural (row-major) position of each zig-zag index. */
const UN_ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/** A Huffman table: for codes up to FAST_BITS long a direct lookup, else the canonical tables by length. */
interface Huffman {
  /** (length << 8) | symbol for the next FAST_BITS bits, 0 when the code is longer. */
  readonly fast: Uint16Array;
  readonly maxcode: Int32Array;
  readonly valptr: Int32Array;
  readonly mincode: Int32Array;
  readonly values: Uint8Array;
}

const FAST_BITS = 9;

/** The most scans a file may have: zune-jpeg's max_scans default, its cap against a file of many scans (every scan, even
 *  one with no data, decodes each block of its components, the bits past a marker read as zeros). Upstream applies it to
 *  progressive files; here it applies to every file, a baseline one needing no more than one scan per component. */
const MAX_SCANS = 100;

function buildHuffman(counts: Uint8Array, values: Uint8Array): Huffman {
  const fast = new Uint16Array(1 << FAST_BITS);
  const maxcode = new Int32Array(18).fill(-1);
  const valptr = new Int32Array(17);
  const mincode = new Int32Array(17);
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    const n = counts[len - 1]!;
    valptr[len] = k;
    mincode[len] = code;
    for (let i = 0; i < n; i++, k++, code++) {
      if (len <= FAST_BITS) {
        const shift = FAST_BITS - len;
        for (let j = 0; j < 1 << shift; j++) fast[(code << shift) | j] = (len << 8) | values[k]!;
      }
    }
    if (n) maxcode[len] = code - 1;
    // A code of this length past what `len` bits hold: the table is over-full.
    if (code > 1 << len) fail("a Huffman table has more codes than its lengths allow");
    code <<= 1;
  }
  maxcode[17] = 0x7fffffff;
  return { fast, maxcode, valptr, mincode, values };
}

interface Component {
  readonly id: number;
  readonly h: number;
  readonly v: number;
  readonly tq: number;
  /** Blocks per line and per column in the padded grid (whole MCUs). */
  blocksW: number;
  blocksH: number;
  /** Progressive: the coefficients of every block, natural order, not dequantized. */
  coeffs: Int16Array | null;
  /** The decoded samples, blocksW × 8 wide. */
  plane: Uint8Array;
  dcPred: number;
  dcTable: Huffman | null;
  acTable: Huffman | null;
}

interface Frame {
  readonly progressive: boolean;
  readonly width: number;
  readonly height: number;
  readonly components: Component[];
  readonly hmax: number;
  readonly vmax: number;
  readonly mcusX: number;
  readonly mcusY: number;
  /** The first row of pixels a baseline decode did not reach (the data ended, or a code no table has): from there the
   *  picture is grey (128), as zune-jpeg fills it. */
  greyFrom: number;
}

/** Bits of entropy-coded data: a byte 0xFF followed by 0x00 is a data byte. A marker stops the reading, and the bits after
 *  it read as zeros; at the end of the data the bits still held are read (zeros after them), and a read once none is left
 *  ends the scan, as zune-jpeg's refill does. */
class Bits {
  buf = 0;
  count = 0;
  /** How many of the bits held came from the data (the rest are zeros put after a marker or the end). */
  real = 0;
  /** Set once a marker (its second byte) is reached. */
  marker = -1;
  /** Set once a read went past the end of the data. */
  overread = false;
  constructor(readonly b: Uint8Array, public pos: number) {}

  private fill(): void {
    if (this.marker < 0 && this.pos >= this.b.length) {
      this.overread = true;
      if (this.real <= 0) throw new ScanEnd();
    }
    while (this.count <= 24) {
      let byte = 0;
      if (this.marker < 0 && this.pos < this.b.length) {
        byte = this.b[this.pos]!;
        if (byte === 0xff) {
          const next = this.b[this.pos + 1];
          if (next === 0x00) this.pos += 2;
          else {
            // A marker (or 0xFF at the very end): stop here, leaving it to be read.
            this.marker = next ?? 0;
            byte = 0;
          }
        } else this.pos++;
        if (this.marker < 0) this.real = this.count + 8;
      }
      this.buf = (this.buf | (byte << (24 - this.count))) >>> 0;
      this.count += 8;
    }
  }

  bit(): number {
    if (this.count < 1) this.fill();
    const v = this.buf >>> 31;
    this.buf = (this.buf << 1) >>> 0;
    this.count--;
    this.real--;
    return v;
  }

  /** `n` bits (0 to 16) as an unsigned number. */
  bits(n: number): number {
    if (n === 0) return 0;
    if (this.count < n) this.fill();
    const v = this.buf >>> (32 - n);
    this.buf = (this.buf << n) >>> 0;
    this.count -= n;
    this.real -= n;
    return v;
  }

  /** `n` bits read as JPEG's signed magnitude (EXTEND). */
  receive(n: number): number {
    if (n === 0) return 0;
    const v = this.bits(n);
    return v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
  }

  /** The next Huffman symbol, or -1 when the bits are no code of the table. */
  decode(t: Huffman): number {
    if (this.count < 16) this.fill();
    const look = t.fast[this.buf >>> (32 - FAST_BITS)]!;
    if (look) {
      const len = look >> 8;
      this.buf = (this.buf << len) >>> 0;
      this.count -= len;
      this.real -= len;
      return look & 255;
    }
    let len = FAST_BITS + 1;
    let code = this.buf >>> (32 - len);
    while (len <= 16 && code > t.maxcode[len]!) {
      len++;
      code = this.buf >>> (32 - len);
    }
    if (len > 16) return -1;
    this.buf = (this.buf << len) >>> 0;
    this.count -= len;
    this.real -= len;
    const k = t.valptr[len]! + code - t.mincode[len]!;
    return k >= 0 && k < t.values.length ? t.values[k]! : -1;
  }

  /** Drops the bits held and moves past the next restart marker, if one is at or after the reading position. */
  restart(): void {
    this.buf = 0;
    this.count = 0;
    this.real = 0;
    let i = this.pos;
    // Find the next marker; take it when it is a restart marker.
    while (i + 1 < this.b.length && !(this.b[i] === 0xff && this.b[i + 1] !== 0x00 && this.b[i + 1] !== 0xff)) i++;
    if (i + 1 < this.b.length && this.b[i + 1]! >= 0xd0 && this.b[i + 1]! <= 0xd7) {
      this.pos = i + 2;
      this.marker = -1;
    } else {
      this.pos = i;
      this.marker = i + 1 < this.b.length ? this.b[i + 1]! : 0;
    }
  }
}

/** A corrupt code in a scan: stops it, keeping what it decoded (zune-jpeg's non-strict mode). */
class ScanEnd extends Error {}

/**
 * Decodes a baseline or progressive JPEG into 8-bit RGBA (opaque). `maxBytes` caps the decoded picture as upstream's
 * decoder limit does (width × height × the output's channels: 1 for grey, 3 otherwise). Throws ImageDecodeError for a file
 * it cannot read.
 */
export function decodeJpeg(b: Uint8Array, maxBytes = Infinity): Rgba8 {
  if (!(b.length >= 4 && b[0] === 0xff && b[1] === 0xd8)) fail("not a JPEG file");
  const qt: (Int32Array | null)[] = [null, null, null, null];
  const dcTables: (Huffman | null)[] = [null, null, null, null];
  const acTables: (Huffman | null)[] = [null, null, null, null];
  let frame: Frame | null = null;
  let restartInterval = 0;
  let adobe: number | null = null;
  let scans = 0;
  let pos = 2;
  const u16 = (i: number) => {
    if (i + 1 >= b.length) fail("the file ends inside a header");
    return (b[i]! << 8) | b[i + 1]!;
  };
  for (;;) {
    // The next marker: 0xFF bytes may pad before it; other bytes between segments are skipped, as decoders do.
    while (pos < b.length && b[pos] !== 0xff) pos++;
    while (pos < b.length && b[pos] === 0xff) pos++;
    if (pos >= b.length) break;
    const m = b[pos]!;
    pos++;
    if (m === 0xd9) break;
    if (m === 0x00 || m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    const len = u16(pos);
    if (len < 2) fail("a segment has a length under 2");
    const start = pos + 2, end = pos + len;
    if (end > b.length) fail("the file ends inside a header");
    const seg = b.subarray(start, end);
    pos = end;
    switch (m) {
      case 0xdb: {
        // DQT: tables of 8- or 16-bit values, zig-zag order.
        let i = 0;
        while (i < seg.length) {
          const pq = seg[i]! >> 4, tq = seg[i]! & 15;
          i++;
          if (pq > 1 || tq > 3) fail("a quantisation table has a precision or id JPEG does not have");
          const n = pq ? 128 : 64;
          if (i + n > seg.length) fail("a quantisation table is cut short");
          const t = new Int32Array(64);
          for (let k = 0; k < 64; k++) t[UN_ZIGZAG[k]!] = pq ? (seg[i + 2 * k]! << 8) | seg[i + 2 * k + 1]! : seg[i + k]!;
          qt[tq] = t;
          i += n;
        }
        break;
      }
      case 0xc4: {
        let i = 0;
        while (i < seg.length) {
          if (i + 17 > seg.length) fail("a Huffman table is cut short");
          const tc = seg[i]! >> 4, th = seg[i]! & 15;
          if (tc > 1 || th > 3) fail("a Huffman table has a class or id JPEG does not have");
          const counts = seg.subarray(i + 1, i + 17);
          let total = 0;
          for (const c of counts) total += c;
          if (total > 256) fail("a Huffman table has more than 256 codes");
          if (i + 17 + total > seg.length) fail("a Huffman table is cut short");
          const t = buildHuffman(counts, seg.slice(i + 17, i + 17 + total));
          (tc ? acTables : dcTables)[th] = t;
          i += 17 + total;
        }
        break;
      }
      case 0xdd:
        if (seg.length < 2) fail("a restart interval segment is cut short");
        restartInterval = (seg[0]! << 8) | seg[1]!;
        break;
      case 0xee:
        // Adobe APP14: its colour transform (0 none: RGB or CMYK; 1 YCbCr; 2 YCCK).
        if (seg.length >= 12 && String.fromCharCode(...seg.subarray(0, 5)) === "Adobe") {
          adobe = seg[11]!;
          if (adobe > 2) fail(`the Adobe segment names colour transform ${adobe}, which it does not have`);
        }
        break;
      case 0xc0:
      case 0xc1:
      case 0xc2: {
        if (frame) fail("the file has two frames");
        if (seg.length < 6) fail("the frame header is cut short");
        if (seg[0] !== 8) fail(`its samples have ${seg[0]} bits; only 8-bit JPEG is read`);
        const height = (seg[1]! << 8) | seg[2]!, width = (seg[3]! << 8) | seg[4]!, n = seg[5]!;
        if (width === 0 || height === 0) fail("the frame declares no size");
        if (n !== 1 && n !== 3 && n !== 4) fail(`it has ${n} colour components; only 1, 3 and 4 are read`);
        if (seg.length !== 6 + 3 * n) fail("the frame header's length does not match its components");
        const comps: Component[] = [];
        for (let k = 0; k < n; k++) {
          const id = seg[6 + 3 * k]!, hv = seg[7 + 3 * k]!, tq = seg[8 + 3 * k]!;
          const h = hv >> 4, v = hv & 15;
          if (h < 1 || h > 4 || v < 1 || v > 4 || tq > 3) fail("a component has sampling factors or a table JPEG does not have");
          comps.push({ id, h, v, tq, blocksW: 0, blocksH: 0, coeffs: null, plane: new Uint8Array(0), dcPred: 0, dcTable: null, acTable: null });
        }
        const out = n === 1 ? 1 : 3;
        if (width * height * out > maxBytes) fail(`the picture (${width} × ${height}) is larger than the decoder takes`);
        const hmax = Math.max(...comps.map((c) => c.h)), vmax = Math.max(...comps.map((c) => c.v));
        const mcusX = Math.ceil(width / (8 * hmax)), mcusY = Math.ceil(height / (8 * vmax));
        for (const c of comps) {
          c.blocksW = mcusX * c.h;
          c.blocksH = mcusY * c.v;
          c.plane = new Uint8Array(c.blocksW * c.blocksH * 64);
          if (m === 0xc2) c.coeffs = new Int16Array(c.blocksW * c.blocksH * 64);
        }
        frame = { progressive: m === 0xc2, width, height, components: comps, hmax, vmax, mcusX, mcusY, greyFrom: Infinity };
        break;
      }
      case 0xc3:
      case 0xc5:
      case 0xc6:
      case 0xc7:
        fail("it is a lossless or hierarchical JPEG, which is not read");
        break;
      case 0xc9:
      case 0xca:
      case 0xcb:
      case 0xcd:
      case 0xce:
      case 0xcf:
        fail("it uses arithmetic coding, which is not read");
        break;
      case 0xda: {
        if (!frame) fail("a scan comes before the frame header");
        const f = frame!;
        const ns = seg[0] ?? 0;
        if (ns < 1 || ns > 4 || seg.length < 1 + 2 * ns + 3) fail("a scan header is cut short");
        const scomps: Component[] = [];
        for (let k = 0; k < ns; k++) {
          const id = seg[1 + 2 * k]!, t = seg[2 + 2 * k]!;
          const c = f.components.find((x) => x.id === id);
          if (!c) fail(`a scan names component ${id}, which the frame does not have`);
          if (qt[c!.tq] === null) fail("a component's quantisation table is missing");
          c!.dcTable = dcTables[t >> 4] ?? null;
          c!.acTable = acTables[t & 15] ?? null;
          scomps.push(c!);
        }
        const ss = seg[1 + 2 * ns]!, se = seg[2 + 2 * ns]!, ah = seg[3 + 2 * ns]! >> 4, al = seg[3 + 2 * ns]! & 15;
        if (f.progressive) {
          if (ss > se || se > 63 || (ss === 0 && se !== 0) || (ss > 0 && ns !== 1) || al > 13 || ah > 13) fail("a progressive scan has a spectral range or bit positions JPEG does not allow");
        } else if (ss !== 0 || se !== 63 || ah !== 0 || al !== 0) fail("a baseline scan has a spectral range JPEG does not allow");
        for (const c of scomps) {
          if (ss === 0 && ah === 0 && !c.dcTable) fail("a scan needs a DC Huffman table the file does not have");
          if ((ss > 0 || !f.progressive) && !c.acTable) fail("a scan needs an AC Huffman table the file does not have");
        }
        if (scans === MAX_SCANS) fail(`it has more than ${MAX_SCANS} scans`);
        const bits = new Bits(b, pos);
        decodeScan(f, scomps, bits, qt, restartInterval, ss, se, ah, al);
        pos = bits.pos;
        scans++;
        break;
      }
      default:
        // APPn, COM, DNL and the rest: skipped.
        break;
    }
  }
  if (!frame) fail("it has no frame header");
  if (!scans) fail("it has no image data");
  const f = frame!;
  if (f.progressive) {
    for (const c of f.components) {
      const q = qt[c.tq];
      if (!q) fail("a component's quantisation table is missing");
      const tmp = new Int32Array(64);
      for (let by = 0; by < c.blocksH; by++) {
        for (let bx = 0; bx < c.blocksW; bx++) {
          const o = (by * c.blocksW + bx) * 64;
          for (let k = 0; k < 64; k++) tmp[k] = c.coeffs![o + k]! * q![k]!;
          idct(tmp, c.plane, (by * 8) * c.blocksW * 8 + bx * 8, c.blocksW * 8, 64);
        }
      }
      c.coeffs = null;
    }
  }
  return toRgba(f, adobe);
}

/** One scan: its MCUs (interleaved when it has several components, else the component's blocks in order). */
function decodeScan(f: Frame, comps: Component[], bits: Bits, qt: readonly (Int32Array | null)[], restartInterval: number, ss: number, se: number, ah: number, al: number): void {
  for (const c of comps) c.dcPred = 0;
  let eobrun = 0;
  const tmp = new Int32Array(64);
  /** One block of component `c` at block position (bx, by). */
  const block = (c: Component, bx: number, by: number) => {
    if (!f.progressive) {
      tmp.fill(0);
      const q = qt[c.tq]!;
      const t = bits.decode(c.dcTable!);
      if (t < 0 || t > 16) throw new ScanEnd();
      c.dcPred += bits.receive(t);
      tmp[0] = c.dcPred * q[0]!;
      let k = 1;
      while (k < 64) {
        const rs = bits.decode(c.acTable!);
        if (rs < 0) throw new ScanEnd();
        const r = rs >> 4, s = rs & 15;
        if (s === 0) {
          if (r !== 15) break;
          k += 16;
          continue;
        }
        k += r;
        // A run past the block's end writes its last coefficient and ends the block, as zune-jpeg does.
        const z = UN_ZIGZAG[Math.min(k, 63)]!;
        tmp[z] = bits.receive(s) * q[z]!;
        k++;
      }
      // zune-jpeg's choice: the last zig-zag position written picks a DC-only, a 4×4 or the full IDCT.
      idct(tmp, c.plane, by * 8 * c.blocksW * 8 + bx * 8, c.blocksW * 8, k);
      return;
    }
    const co = c.coeffs!;
    const o = (by * c.blocksW + bx) * 64;
    if (ss === 0) {
      if (ah === 0) {
        const t = bits.decode(c.dcTable!);
        if (t < 0 || t > 16) throw new ScanEnd();
        c.dcPred += bits.receive(t);
        co[o] = c.dcPred * (1 << al);
      } else if (bits.bit()) co[o] = co[o]! | (1 << al);
      return;
    }
    if (ah === 0) {
      if (eobrun > 0) {
        eobrun--;
        return;
      }
      let k = ss;
      while (k <= se) {
        const rs = bits.decode(c.acTable!);
        if (rs < 0) throw new ScanEnd();
        const r = rs >> 4, s = rs & 15;
        if (s === 0) {
          if (r < 15) {
            eobrun = (1 << r) - 1;
            if (r) eobrun += bits.bits(r);
            break;
          }
          k += 16;
          continue;
        }
        k += r;
        if (k > 63) throw new ScanEnd();
        co[o + UN_ZIGZAG[k]!] = bits.receive(s) * (1 << al);
        k++;
      }
      return;
    }
    // AC refinement.
    const p1 = 1 << al, m1 = -1 << al;
    let k = ss;
    const refine = (z: number) => {
      const v = co[o + z]!;
      if (v !== 0 && bits.bit() && (v & p1) === 0) co[o + z] = v >= 0 ? v + p1 : v + m1;
    };
    if (eobrun <= 0) {
      for (; k <= se; ) {
        const rs = bits.decode(c.acTable!);
        if (rs < 0) throw new ScanEnd();
        let r = rs >> 4;
        const s = rs & 15;
        let value = 0;
        if (s === 0) {
          if (r < 15) {
            eobrun = 1 << r;
            if (r) eobrun += bits.bits(r);
            break;
          }
        } else {
          if (s !== 1) throw new ScanEnd();
          value = bits.bit() ? p1 : m1;
        }
        while (k <= se) {
          const z = UN_ZIGZAG[k]!;
          if (co[o + z] !== 0) refine(z);
          else {
            if (r === 0) {
              if (value) co[o + z] = value;
              k++;
              break;
            }
            r--;
          }
          k++;
        }
      }
    }
    if (eobrun > 0) {
      for (; k <= se; k++) {
        const z = UN_ZIGZAG[k]!;
        if (co[o + z] !== 0) refine(z);
      }
      eobrun--;
    }
  };
  /** The first pixel row of the block or MCU row being decoded. */
  let rowStart = 0;
  // zune-jpeg writes an MCU row's pixels as it goes, but for its last vmax rows when a component is upsampled vertically
  // (2:1): those wait for the next row's samples, so a scan that stops early leaves them grey too.
  const lag = comps.length > 1 && f.components.some((c) => f.vmax / c.v === 2) ? f.vmax : 0;
  /** Blocks begun in the row being decoded (the one that stopped the scan among them). */
  let done = 0;
  /** zune-jpeg decodes a row of MCUs into one buffer per component that it reuses: the blocks of the row the scan stopped
   *  in from the `kept`-th on (in decoding order) keep what the row before left there (zeros in the first row). */
  const staleFrom = (kept: number) => {
    let i = 0;
    const stale = (c: Component, bx: number, by: number, up: number) => {
      if (i++ < kept) return;
      const stride = c.blocksW * 8;
      for (let r = 0; r < 8; r++) {
        const to = (by * 8 + r) * stride + bx * 8;
        if (by - up < 0) c.plane.fill(0, to, to + 8);
        else c.plane.copyWithin(to, to - up * 8 * stride, to - up * 8 * stride + 8);
      }
    };
    if (comps.length === 1) {
      const c = comps[0]!, by = rowStart / 8;
      const w = Math.ceil(Math.ceil((f.width * c.h) / f.hmax) / 8);
      for (let bx = 0; bx < w; bx++) stale(c, bx, by, 1);
      return;
    }
    const my = rowStart / (8 * f.vmax);
    for (let mx = 0; mx < f.mcusX; mx++) for (const c of comps) for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) stale(c, mx * c.h + h, my * c.v + v, c.v);
  };
  try {
    if (comps.length === 1) {
      // A single component: its own blocks, as many as cover its part of the picture.
      const c = comps[0]!;
      const w = Math.ceil(Math.ceil((f.width * c.h) / f.hmax) / 8), h = Math.ceil(Math.ceil((f.height * c.v) / f.vmax) / 8);
      let n = 0;
      // A baseline picture of this one component stops at the block row where its data ran out (zune-jpeg).
      const rows = !f.progressive && f.components.length === 1;
      for (let by = 0; by < h; by++) {
        if (rows && bits.overread) {
          f.greyFrom = Math.min(f.greyFrom, by * 8);
          break;
        }
        rowStart = by * 8;
        done = 0;
        for (let bx = 0; bx < w; bx++) {
          if (restartInterval && n > 0 && n % restartInterval === 0) {
            bits.restart();
            c.dcPred = 0;
            eobrun = 0;
          }
          done++;
          block(c, bx, by);
          n++;
        }
      }
    } else {
      let n = 0;
      // A baseline scan of every component stops at the MCU row where its data ran out (zune-jpeg).
      const rows = !f.progressive && comps.length === f.components.length;
      for (let my = 0; my < f.mcusY; my++) {
        if (rows && bits.overread) {
          f.greyFrom = Math.min(f.greyFrom, Math.max(0, my * 8 * f.vmax - lag));
          break;
        }
        rowStart = my * 8 * f.vmax;
        done = 0;
        for (let mx = 0; mx < f.mcusX; mx++) {
          if (restartInterval && n > 0 && n % restartInterval === 0) {
            bits.restart();
            for (const c of comps) c.dcPred = 0;
            eobrun = 0;
          }
          for (const c of comps) {
            for (let v = 0; v < c.v; v++) {
              for (let h = 0; h < c.h; h++) {
                done++;
                block(c, mx * c.h + h, my * c.v + v);
              }
            }
          }
          n++;
        }
      }
    }
  } catch (e) {
    if (!(e instanceof ScanEnd)) throw e;
    // The row being decoded is kept (but for the rows its upsampling waits on, when it is not the last); the rest is grey.
    if (!f.progressive && (comps.length === f.components.length || f.components.length === 1)) {
      staleFrom(done - 1);
      const end = rowStart + (comps.length === 1 ? 8 : 8 * f.vmax);
      f.greyFrom = Math.min(f.greyFrom, comps.length > 1 && end < f.mcusY * 8 * f.vmax ? end - lag : end);
    }
  }
  // Past the scan's data: on to the next marker (a restart marker left over is skipped with the data).
  let p = bits.pos;
  while (p + 1 < bits.b.length && !(bits.b[p] === 0xff && bits.b[p + 1] !== 0x00 && !(bits.b[p + 1]! >= 0xd0 && bits.b[p + 1]! <= 0xd7) && bits.b[p + 1] !== 0xff)) p++;
  bits.pos = p;
}

const clamp8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
/** zune-jpeg's level shift and rounding of the second pass, (128 << 17) + 65536 + 512. */
const SCALE_BITS = 512 + 65536 + (128 << 17);
/** f2f(1.175875602): (x * 4096 + 0.5) truncated. */
const F_1_175 = 4816;

/**
 * The inverse DCT of a dequantized block (natural order, changed in place) into `out` at `at`, `stride` apart, as zune-jpeg
 * computes it: stb_image's integer factorisation, the DC alone when nothing else is set (or `last` ≤ 1), the upper-left
 * 4×4 alone when `last` (the zig-zag position past the last coefficient written) is at most 10. Integer arithmetic wraps
 * at 32 bits as zune-jpeg's does: every value stays exact below 2^53 here, and `>>` brings it to 32 bits.
 */
function idct(v: Int32Array, out: Uint8Array, at: number, stride: number, last: number): void {
  let dcOnly = last <= 1;
  if (!dcOnly && last > 10) {
    dcOnly = true;
    for (let k = 1; k < 64; k++) if (v[k] !== 0) { dcOnly = false; break; }
  }
  if (dcOnly) {
    const c = clamp8((v[0]! + 4 + 1024) >> 3);
    for (let y = 0; y < 8; y++) out.fill(c, at + y * stride, at + y * stride + 8);
    return;
  }
  if (last <= 10) {
    idct4x4(v, out, at, stride);
    return;
  }
  for (let p = 0; p < 8; p++) {
    let p2 = v[p + 16]!, p3 = v[p + 48]!;
    let p1 = (p2 + p3) * 2217;
    let t2 = p1 + p3 * -7567, t3 = p1 + p2 * 3135;
    p2 = v[p]!;
    p3 = v[32 + p]!;
    let t0 = (p2 + p3) << 12, t1 = (p2 - p3) << 12;
    const x0 = t0 + t3 + 512, x3 = t0 - t3 + 512, x1 = t1 + t2 + 512, x2 = t1 - t2 + 512;
    t0 = v[p + 56]!;
    t1 = v[p + 40]!;
    t2 = v[p + 24]!;
    t3 = v[p + 8]!;
    p3 = t0 + t2;
    let p4 = t1 + t3;
    p1 = t0 + t3;
    p2 = t1 + t2;
    const p5 = (p3 + p4) * 4816;
    t0 *= 1223;
    t1 *= 8410;
    t2 *= 12586;
    t3 *= 6149;
    p1 = p5 + p1 * -3685;
    p2 = p5 + p2 * -10497;
    p3 *= -8034;
    p4 *= -1597;
    t3 += p1 + p4;
    t2 += p2 + p3;
    t1 += p2 + p4;
    t0 += p1 + p3;
    v[p] = (x0 + t3) >> 10;
    v[p + 8] = (x1 + t2) >> 10;
    v[p + 16] = (x2 + t1) >> 10;
    v[p + 24] = (x3 + t0) >> 10;
    v[p + 32] = (x3 - t0) >> 10;
    v[p + 40] = (x2 - t1) >> 10;
    v[p + 48] = (x1 - t2) >> 10;
    v[p + 56] = (x0 - t3) >> 10;
  }
  for (let i = 0, row = at; i < 64; i += 8, row += stride) {
    let p2 = v[i + 2]!, p3 = v[i + 6]!;
    let p1 = (p2 + p3) * 2217;
    let t2 = p1 + p3 * -7567, t3 = p1 + p2 * 3135;
    p2 = v[i]!;
    p3 = v[i + 4]!;
    let t0 = (p2 + p3) << 12, t1 = (p2 - p3) << 12;
    const x0 = t0 + t3 + SCALE_BITS, x3 = t0 - t3 + SCALE_BITS, x1 = t1 + t2 + SCALE_BITS, x2 = t1 - t2 + SCALE_BITS;
    t0 = v[i + 7]!;
    t1 = v[i + 5]!;
    t2 = v[i + 3]!;
    t3 = v[i + 1]!;
    p3 = t0 + t2;
    let p4 = t1 + t3;
    p1 = t0 + t3;
    p2 = t1 + t2;
    const p5 = (p3 + p4) * F_1_175;
    t0 *= 1223;
    t1 *= 8410;
    t2 *= 12586;
    t3 *= 6149;
    p1 = p5 + p1 * -3685;
    p2 = p5 + p2 * -10497;
    p3 *= -8034;
    p4 *= -1597;
    t3 += p1 + p4;
    t2 += p2 + p3;
    t1 += p2 + p4;
    t0 += p1 + p3;
    out[row] = clamp8((x0 + t3) >> 17);
    out[row + 1] = clamp8((x1 + t2) >> 17);
    out[row + 2] = clamp8((x2 + t1) >> 17);
    out[row + 3] = clamp8((x3 + t0) >> 17);
    out[row + 4] = clamp8((x3 - t0) >> 17);
    out[row + 5] = clamp8((x2 - t1) >> 17);
    out[row + 6] = clamp8((x1 - t2) >> 17);
    out[row + 7] = clamp8((x0 - t3) >> 17);
  }
}

/** zune-jpeg's IDCT of a block whose coefficients lie in its upper-left 4×4. */
function idct4x4(v: Int32Array, out: Uint8Array, at: number, stride: number): void {
  for (let p = 0; p < 4; p++) {
    const i0 = (v[p]! << 12) + 512, i2 = v[p + 16]!;
    let p1 = i2 * 2217, p3 = i2 * 5352;
    const x0 = i0 + p3, x1 = i0 + p1, x2 = i0 - p1, x3 = i0 - p3;
    const i4 = v[p + 24]!, i3 = v[p + 8]!;
    const p5 = (i4 + i3) * 4816;
    p1 = p5 + i3 * -3685;
    const p2 = p5 + i4 * -10497;
    const t3 = p5 + i3 * 867, t2 = p5 + i4 * -5945;
    const t1 = p2 + i3 * -1597, t0 = p1 + i4 * -8034;
    v[p] = (x0 + t3) >> 10;
    v[p + 8] = (x1 + t2) >> 10;
    v[p + 16] = (x2 + t1) >> 10;
    v[p + 24] = (x3 + t0) >> 10;
    v[p + 32] = (x3 - t0) >> 10;
    v[p + 40] = (x2 - t1) >> 10;
    v[p + 48] = (x1 - t2) >> 10;
    v[p + 56] = (x0 - t3) >> 10;
  }
  for (let i = 0, row = at; i < 64; i += 8, row += stride) {
    const i2 = v[i + 2]!, i0 = v[i]!;
    const t0 = (i0 << 12) + SCALE_BITS, t2 = i2 * 2217, t3 = i2 * 5352;
    const x0 = t0 + t3, x3 = t0 - t3, x1 = t0 + t2, x2 = t0 - t2;
    const i3 = v[i + 3]!, i1 = v[i + 1]!;
    const p5 = (i3 + i1) * F_1_175;
    const p1 = p5 + i1 * -3685, p2 = p5 + i3 * -10497;
    const u3 = p5 + i1 * 867, u2 = p5 + i3 * -5945;
    const u1 = p2 + i1 * -1597, u0 = p1 + i3 * -8034;
    out[row] = clamp8((x0 + u3) >> 17);
    out[row + 1] = clamp8((x1 + u2) >> 17);
    out[row + 2] = clamp8((x2 + u1) >> 17);
    out[row + 3] = clamp8((x3 + u0) >> 17);
    out[row + 4] = clamp8((x3 - u0) >> 17);
    out[row + 5] = clamp8((x2 - u1) >> 17);
    out[row + 6] = clamp8((x1 - u2) >> 17);
    out[row + 7] = clamp8((x0 - u3) >> 17);
  }
}

/** A component's samples brought to the frame's full sampling (padded to whole MCUs): zune-jpeg's fancy upsampling for
 *  2× in one or both directions (vertically first), the nearest sample for any other ratio. */
function upsample(f: Frame, c: Component): { data: Uint8Array; stride: number } {
  const w = c.blocksW * 8, h = c.blocksH * 8;
  const fx = f.hmax / c.h, fy = f.vmax / c.v;
  if (fx === 1 && fy === 1) return { data: c.plane, stride: w };
  const W = f.mcusX * f.hmax * 8, H = f.mcusY * f.vmax * 8;
  const src = c.plane;
  if (Number.isInteger(fx) && Number.isInteger(fy) && fx <= 2 && fy <= 2) {
    // Vertical: each row twice, the first leaning on the row above, the second on the row below.
    let rows = src, rw = w;
    if (fy === 2) {
      rows = new Uint8Array(w * h * 2);
      for (let y = 0; y < h; y++) {
        const up = Math.max(0, y - 1) * w, here = y * w, down = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) {
          const s = 3 * src[here + x]! + 2;
          rows[2 * y * w + x] = (s + src[up + x]!) >> 2;
          rows[(2 * y + 1) * w + x] = (s + src[down + x]!) >> 2;
        }
      }
    }
    const rh = fy === 2 ? h * 2 : h;
    if (fx === 1) return { data: rows, stride: rw };
    const out = new Uint8Array(w * 2 * rh);
    for (let y = 0; y < rh; y++) {
      const i = y * rw, o = y * w * 2;
      out[o] = rows[i]!;
      out[o + 1] = (rows[i]! * 3 + rows[i + 1]! + 2) >> 2;
      for (let x = 1; x < rw - 1; x++) {
        const s = 3 * rows[i + x]! + 2;
        out[o + 2 * x] = (s + rows[i + x - 1]!) >> 2;
        out[o + 2 * x + 1] = (s + rows[i + x + 1]!) >> 2;
      }
      out[o + 2 * rw - 2] = (3 * rows[i + rw - 1]! + rows[i + rw - 2]! + 2) >> 2;
      out[o + 2 * rw - 1] = rows[i + rw - 1]!;
    }
    rw *= 2;
    return { data: out, stride: rw };
  }
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.floor((y * c.v) / f.vmax));
    for (let x = 0; x < W; x++) out[y * W + x] = src[sy * w + Math.min(w - 1, Math.floor((x * c.h) / f.hmax))]!;
  }
  return { data: out, stride: W };
}

/** zune-jpeg's rounded 8-bit multiply (from stb_image). */
const blinn = (a: number, k: number) => {
  const t = a * k + 128;
  return (t + (t >> 8)) >> 8;
};

/** The frame as RGBA: grey, YCbCr, RGB (Adobe transform 0), CMYK and YCCK as zune-jpeg converts them for the `image`
 *  crate (which asks for RGB, or grey for a one-component file). */
function toRgba(f: Frame, adobe: number | null): Rgba8 {
  const { width, height } = f;
  const rgba = new Uint8Array(width * height * 4);
  const planes = f.components.map((c) => upsample(f, c));
  const n = planes.length;
  const ycc = (y: number, cb: number, cr: number, o: number) => {
    cb -= 128;
    cr -= 128;
    const y0 = y * 16384 + 8191;
    rgba[o] = clamp8((y0 + cr * 22970) >> 14);
    rgba[o + 1] = clamp8((y0 + cr * -11700 + cb * -5638) >> 14);
    rgba[o + 2] = clamp8((y0 + cb * 29032) >> 14);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = (k: number) => planes[k]!.data[y * planes[k]!.stride + x]!;
      rgba[o + 3] = 255;
      if (y >= f.greyFrom) {
        rgba[o] = rgba[o + 1] = rgba[o + 2] = 128;
      } else if (n === 1) {
        rgba[o] = rgba[o + 1] = rgba[o + 2] = s(0);
      } else if (n === 3) {
        if (adobe === 0) {
          rgba[o] = s(0);
          rgba[o + 1] = s(1);
          rgba[o + 2] = s(2);
        } else ycc(s(0), s(1), s(2), o);
      } else if (adobe === 2) {
        ycc(s(0), s(1), s(2), o);
        const k = s(3);
        rgba[o] = blinn(255 - rgba[o]!, k);
        rgba[o + 1] = blinn(255 - rgba[o + 1]!, k);
        rgba[o + 2] = blinn(255 - rgba[o + 2]!, k);
      } else {
        const k = s(3);
        rgba[o] = blinn(s(0), k);
        rgba[o + 1] = blinn(s(1), k);
        rgba[o + 2] = blinn(s(2), k);
      }
    }
  }
  return { width, height, rgba };
}
