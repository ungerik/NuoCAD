// The headers of OpenEXR, TIFF and TGA images, checked before three.js reads the files. Its readers believe a header: they
// make room for any size and follow any list, however long or endless, so a file of a few bytes could stop NuoCAD.

/** The most pixels an image is decoded at (8192 × 8192, as decodeModelImage has it). */
const MAX_PIXELS = 2 ** 26;
/** The most bytes the samples of a TIFF may take: twice the largest picture with four of 16 bits a pixel. */
const MAX_BYTES = 2 ** 30;

/** The attributes of an OpenEXR header whose reader takes a fixed length, whatever the file says. */
const EXR_LENGTHS: Readonly<Record<string, number>> = { box2i: 16, chromaticities: 32, compression: 1, envmap: 1, float: 4, int: 4, lineOrder: 1, rational: 8, tiledesc: 9, timecode: 8, v2f: 8, v3f: 12 };

/** The bytes of a value of a TIFF's types 1 to 13. */
const TIFF_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
/** What a TIFF's picture needs of its directory: size, samples, colours, compression, strips and tiles. */
const TIFF_TAGS = new Set([256, 257, 258, 259, 262, 266, 273, 277, 278, 279, 284, 292, 293, 317, 320, 322, 323, 324, 325, 338, 339, 347, 512, 513, 514, 515, 519, 520, 521, 529, 530, 532]);
/** Those that are whole numbers above 0. */
const TIFF_NUMBERS = [256, 257, 258, 259, 277, 278, 322, 323];
/** How the parts may be packed: not at all, as a fax, by LZW, JPEG, Zip or PackBits. */
const TIFF_PACKINGS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 32773, 32946]);
/** Each byte with its bits the other way round. */
const REVERSED = Uint8Array.from({ length: 256 }, (_, x) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((n, k) => n | (((x >> k) & 1) << (7 - k)), 0));
/** A camera's raw samples. */
const RAW = 32803;

const damaged = (): never => {
  throw new RangeError("damaged");
};

/** A copy of the file for its reader; throws, in words, at a header that is out of order or claims too much. */
export async function checked(kind: "exr" | "tiff" | "tga", bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(bytes), v = new DataView(out.buffer);
  try {
    const [width, height] = kind === "tga" ? [v.getUint16(12, true), v.getUint16(14, true)] : kind === "exr" ? exrSize(out, v) : tiffSize(out, v);
    if (!(width > 0 && height > 0)) damaged();
    if (width * height > MAX_PIXELS) throw new Error("it has more than 67 million pixels");
    return kind === "tiff" ? await tiffParts(out, v) : out;
  } catch (e) {
    // Reading past the end is a RangeError too.
    throw e instanceof RangeError ? new Error("its header is damaged") : e;
  }
}

/** The largest picture of the file. */
function exrSize(b: Uint8Array, v: DataView): [number, number] {
  let width = 0, height = 0;
  // A list of attributes: a name, a type, a length and the value; an empty name ends it. A file of several parts has such a
  // list for each, and an empty one after the last.
  let at = 8, more = true;
  const text = () => {
    const from = at;
    while (v.getUint8(at)) at++;
    return String.fromCharCode(...b.subarray(from, Math.min(at++, from + 256)));
  };
  while (more) {
    more = false;
    for (let name = text(); name; name = text()) {
      more = (b[5]! & 16) !== 0;
      const type = text(), size = v.getUint32(at, true), end = (at += 4) + size;
      if (size !== (EXR_LENGTHS[type] ?? size)) damaged();
      if (type === "chlist") {
        // Channels: a name and 16 bytes each, and an empty name.
        while (text()) at += 16;
        if (at !== end) damaged();
      }
      if (type === "box2i" && name === "dataWindow") {
        const [w, h] = [0, 4].map((k) => v.getInt32(at + 8 + k, true) - v.getInt32(at + k, true) + 1) as [number, number];
        if (!(w > 0 && h > 0)) damaged();
        if (w * h > width * height) [width, height] = [w, h];
      }
      at = end;
    }
  }
  return [width, height];
}

/** The first directory of a TIFF: where each entry stands, and its values. */
function directoryOf(b: Uint8Array, v: DataView) {
  const little = b[0] === 0x49, start = v.getUint32(4, little), entries = v.getUint16(start, little);
  const at = (k: number) => start + 2 + 12 * k, places = new Map<number, number>();
  for (let k = 0; k < entries; k++) places.set(v.getUint16(at(k), little), at(k));
  const values = (tag: number): number[] => {
    const place = places.get(tag);
    if (place === undefined) return [];
    const type = v.getUint16(place + 2, little), count = v.getUint32(place + 4, little), length = (TIFF_BYTES[type] ?? 0) * count;
    const from = length <= 4 ? place + 8 : v.getUint32(place + 8, little);
    if (!length || from + length > b.length) damaged();
    // Numbers of another type than these two are none that count here.
    return Array.from({ length: type === 3 || type === 4 ? count : 1 }, (_, i) => (type === 3 ? v.getUint16(from + 2 * i, little) : type === 4 ? v.getUint32(from + 4 * i, little) : 0));
  };
  return { little, places, values, at, entries, one: (tag: number, otherwise: number) => values(tag)[0] ?? otherwise };
}

/** The first picture's size. Every entry it does not need is emptied, as further directories and a camera's notes are
 *  read too, and no other directory follows. */
function tiffSize(b: Uint8Array, v: DataView): [number, number] {
  const { little, places, values, at, entries, one } = directoryOf(b, v);
  for (let k = 0; k < entries; k++) {
    if (TIFF_TAGS.has(v.getUint16(at(k), little))) continue;
    v.setUint16(at(k), 0, little);
    v.setUint16(at(k) + 2, 1, little);
    v.setUint32(at(k) + 4, 0, little);
  }
  if (at(entries) + 4 <= b.length) v.setUint32(at(entries), 0, little);
  for (const tag of places.keys()) if (TIFF_TAGS.has(tag)) values(tag);
  if (TIFF_NUMBERS.some((tag) => one(tag, 1) === 0)) damaged();
  return [one(256, 0), one(257, 0)];
}

/** The file with the lengths of its strips or tiles checked, which its reader goes through byte by byte, and unpacked where
 *  they are Zip- or LZW-compressed: that reader loses most of a Zip part that packs well, such as a plain colour, and
 *  damaged LZW codes send it in a circle. */
async function tiffParts(b: Uint8Array<ArrayBuffer>, v: DataView): Promise<Uint8Array<ArrayBuffer>> {
  const { little, places, values, one } = directoryOf(b, v);
  const width = one(256, 0), height = one(257, 0), packing = one(259, 1), tiled = places.has(322);
  const across = one(322, width), down = tiled ? one(323, height) : Math.min(one(278, height), height);
  const offsetTag = tiled ? 324 : 273, lengthTag = tiled ? 325 : 279, offsets = values(offsetTag), lengths = values(lengthTag);
  const parts = tiled ? Math.ceil(width / across) * Math.ceil(height / down) : offsets.length;
  const each = Math.ceil((across * one(258, 1) * one(277, 1)) / 8) * down;
  if (parts * across * down > 4 * MAX_PIXELS || Math.ceil((width * one(258, 1) * one(277, 1)) / 8) * height > MAX_BYTES || each > MAX_BYTES) damaged();
  // The length of a single strip that is not packed is worked out from the picture's size instead.
  if (packing === 1 && !tiled && offsets.length === 1 && one(262, 0) !== RAW) return b;
  if (lengths.some((n) => n > b.length) || lengths.reduce((sum, n) => sum + n, 0) > MAX_BYTES) damaged();
  if (!TIFF_PACKINGS.has(packing)) throw new Error("it is packed in a way NuoCAD does not read: save it as PNG");
  if (packing !== 5 && packing !== 8 && packing !== 32946) return b;
  if (offsets.length !== lengths.length || offsets.length * each > MAX_BYTES) damaged();
  const { unzlibSync } = await import("fflate");
  const lists = b.length + (b.length & 1), start = lists + 8 * offsets.length;
  const out = new Uint8Array(start + offsets.length * each), w = new DataView(out.buffer);
  out.set(b);
  offsets.forEach((from, i) => {
    const packed = b.slice(from, from + lengths[i]!), to = out.subarray(start + i * each, start + (i + 1) * each);
    // Fill order 2: the bits of each byte are stored the other way round.
    if (one(266, 1) === 2) packed.forEach((x, k) => (packed[k] = REVERSED[x]!));
    try {
      if (packing === 5) unpackLzw(packed, to);
      else unzlibSync(packed, { out: to });
    } catch {
      throw new Error("a part of it cannot be unpacked");
    }
    w.setUint32(lists + 4 * i, start + i * each, little);
    w.setUint32(lists + 4 * (offsets.length + i), each, little);
  });
  // The lists of 32-bit numbers behind the file; a list of one stands in the entry itself.
  for (const [tag, list] of [[offsetTag, lists], [lengthTag, lists + 4 * offsets.length]] as const) {
    const place = places.get(tag)!;
    w.setUint16(place + 2, 4, little);
    w.setUint32(place + 4, offsets.length, little);
    w.setUint32(place + 8, offsets.length === 1 ? w.getUint32(list, little) : list, little);
  }
  w.setUint16(places.get(259)! + 2, 3, little);
  w.setUint16(places.get(259)! + 8, 1, little);
  return out;
}

/** TIFF's LZW: codes of 9 to 12 bits, highest first, each a run of bytes seen before and one more; 256 starts anew, 257
 *  ends. Stops where `out` is full. */
function unpackLzw(packed: Uint8Array, out: Uint8Array): void {
  // A run is the run `before` it and its `last` byte.
  const before = new Uint16Array(4096), last = Uint8Array.from({ length: 4096 }, (_, k) => k), long = new Uint16Array(4096).fill(1);
  let bits = 9, next = 258, old = -1, to = 0;
  for (let at = 0; at + bits <= 8 * packed.length && to < out.length; ) {
    const i = at >> 3, code = ((((packed[i]! << 16) | ((packed[i + 1] ?? 0) << 8) | (packed[i + 2] ?? 0)) >> (24 - (at & 7) - bits)) & ((1 << bits) - 1));
    at += bits;
    if (code === 257) return;
    if (code === 256) {
      [bits, next, old] = [9, 258, -1];
      continue;
    }
    if (code > (old < 0 ? 255 : next)) throw new Error("damaged");
    // The code about to be made is the old run and its own first byte again.
    const run = code === next ? old : code, end = to + long[run]!;
    let c = run;
    for (let k = end - 1; k > to; k--, c = before[c]!) out[k] = last[c]!;
    const first = last[c]!;
    out[to] = first;
    to = end;
    if (code === next) out[to++] = first;
    if (old >= 0 && next < 4096) {
      [before[next], last[next], long[next]] = [old, first, long[old]! + 1];
      if (++next + 1 >= 1 << bits && bits < 12) bits++;
    }
    old = code;
  }
}
