// Adapted from solidcraft crates/image-orientation/src/lib.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), with the `image` crate 0.25.10's
// Orientation::from_exif_chunk and DynamicImage::apply_orientation (MIT OR Apache-2.0, taken under MIT) that it calls.
//
// What a PNG or JPEG file's header says (upstream #19106, #19112): its kind, its pixels as the file stores them, and the
// EXIF orientation every viewer turns them by, so a photo a phone stored on its side shows upright. No pixels are decoded.
// A JPEG's orientation is the last APP1 `Exif\0\0` block before its scan; a PNG's is its first `eXIf` chunk before its
// image data whose CRC holds (the png crate's read_info). None, a damaged one or a value outside 1 to 8 is 1: the picture
// shows as stored, as a browser shows it (CSS Images 3, `image-orientation: from-image`).
//
// Where NuoCAD differs: a PNG's chunks before its image data are walked here rather than by a decoder's read_info, so a
// file the png crate would refuse for some other reason (a malformed header chunk) can still give its eXIf's orientation;
// NuoCAD's decoder (png.ts) refuses such a file when it is traced, as upstream's does.

import type { Rgba8 } from "./png.js";

/** A PNG or JPEG file's header. */
export interface ImageHeader {
  readonly format: "png" | "jpeg";
  /** Its width and height in pixels as the file stores them. */
  readonly stored: readonly [number, number];
  /** Its EXIF orientation, 1 to 8. */
  readonly orientation: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Upstream `header`: the header of the PNG or JPEG file `b`; null for anything else or a picture with no pixels. */
export function imageHeader(b: Uint8Array): ImageHeader | null {
  if (b.length > 24 && PNG_SIGNATURE.every((x, i) => b[i] === x) && b[12] === 0x49 && b[13] === 0x48 && b[14] === 0x44 && b[15] === 0x52) {
    const w = u32be(b, 16), h = u32be(b, 20);
    return w > 0 && h > 0 ? { format: "png", stored: [w, h], orientation: pngOrientation(b) } : null;
  }
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) return jpegHeader(b);
  return null;
}

/** Upstream `shown`: `stored` as it shows after `orientation`; its sides swap for the quarter turns, 5 to 8. */
export function shownSize(stored: readonly [number, number], orientation: number | undefined): [number, number] {
  const [w, h] = stored;
  return orientation !== undefined && orientation >= 5 && orientation <= 8 ? [h, w] : [w, h];
}

/** Upstream `turn` (the image crate's apply_orientation): decoded pixels turned and mirrored as `orientation` says; a
 *  value outside 2 to 8 leaves them. Rotate90 is a quarter turn clockwise. */
export function turnUpright(img: Rgba8, orientation: number | undefined): Rgba8 {
  if (orientation === undefined || !Number.isInteger(orientation) || orientation < 2 || orientation > 8) return img;
  const { width: w, height: h, rgba } = img;
  const swap = orientation >= 5;
  const W = swap ? h : w, H = swap ? w : h;
  const out = new Uint8Array(W * H * 4);
  // Where source pixel (x, y) lands.
  const to = (x: number, y: number): [number, number] => {
    switch (orientation) {
      case 2: return [w - 1 - x, y]; // FlipHorizontal
      case 3: return [w - 1 - x, h - 1 - y]; // Rotate180
      case 4: return [x, h - 1 - y]; // FlipVertical
      case 5: return [y, x]; // Rotate90 then FlipH: (h-1-y, x) mirrored across the width h
      case 6: return [h - 1 - y, x]; // Rotate90
      case 7: return [h - 1 - y, w - 1 - x]; // Rotate270 then FlipH: (y, w-1-x) mirrored across the width h
      default: return [y, w - 1 - x]; // 8, Rotate270
    }
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [X, Y] = to(x, y);
      const s = (y * w + x) * 4, d = (Y * W + X) * 4;
      out[d] = rgba[s]!;
      out[d + 1] = rgba[s + 1]!;
      out[d + 2] = rgba[s + 2]!;
      out[d + 3] = rgba[s + 3]!;
    }
  }
  return { width: W, height: H, rgba: out };
}

/** The image crate's Orientation::from_exif_chunk: the orientation a TIFF block (an EXIF block after its `Exif\0\0`)
 *  gives in IFD0, 1 when it gives none, a damaged one or a value outside 1 to 8. The first Orientation entry of type
 *  SHORT and count 1 decides; another type or count is passed over. */
export function exifOrientation(exif: Uint8Array | null | undefined): number {
  if (!exif || exif.length < 8) return 1;
  const little = exif[0] === 0x49 && exif[1] === 0x49 && exif[2] === 42 && exif[3] === 0;
  const big = exif[0] === 0x4d && exif[1] === 0x4d && exif[2] === 0 && exif[3] === 42;
  if (!little && !big) return 1;
  const u16 = (i: number) => (i + 2 > exif.length ? null : little ? exif[i]! | (exif[i + 1]! << 8) : (exif[i]! << 8) | exif[i + 1]!);
  const u32 = (i: number) => (i + 4 > exif.length ? null : little ? (exif[i]! | (exif[i + 1]! << 8) | (exif[i + 2]! << 16)) + exif[i + 3]! * 2 ** 24 : exif[i]! * 2 ** 24 + ((exif[i + 1]! << 16) | (exif[i + 2]! << 8) | exif[i + 3]!));
  const ifd = u32(4);
  if (ifd === null) return 1;
  const entries = u16(ifd);
  if (entries === null) return 1;
  let at = ifd + 2;
  for (let k = 0; k < entries; k++, at += 12) {
    const tag = u16(at), format = u16(at + 2), count = u32(at + 4), value = u16(at + 8), padding = u16(at + 10);
    if (tag === null || format === null || count === null || value === null || padding === null) return 1;
    if (tag === 0x0112 && format === 3 && count === 1) return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

const u32be = (b: Uint8Array, i: number) => b[i]! * 2 ** 24 + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);

/** CRC-32 (PNG's) of b[start, end). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc(b: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ b[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Upstream png_orientation: the orientation of a PNG's first `eXIf` chunk before its image data whose CRC holds (one
 *  with a bad CRC is skipped, as the png crate skips an ancillary chunk's); 1 when there is none, or when a critical
 *  chunk's CRC fails or the chunks run past the file before the image data (the decoder's read_info refuses it). */
function pngOrientation(b: Uint8Array): number {
  let pos = 8;
  while (pos + 12 <= b.length) {
    const length = u32be(b, pos);
    if (length > 0x7fffffff) return 1;
    const type = String.fromCharCode(b[pos + 4]!, b[pos + 5]!, b[pos + 6]!, b[pos + 7]!);
    const end = pos + 8 + length;
    if (end + 4 > b.length) return 1;
    if (type === "IDAT" || type === "IEND") return 1;
    const ok = crc(b, pos + 4, end) === u32be(b, end);
    const critical = (b[pos + 4]! & 0x20) === 0;
    if (!ok && critical) return 1;
    if (ok && type === "eXIf") return exifOrientation(b.subarray(pos + 8, end));
    pos = end + 4;
  }
  return 1;
}

/** Upstream `jpeg`: a JPEG's header, the size of its first frame and the last EXIF block before its scan. */
function jpegHeader(b: Uint8Array): ImageHeader | null {
  let stored: [number, number] | null = null;
  let exif: Uint8Array | null = null;
  let scanned = false;
  let i = 2;
  // `i + 9 < length`: every byte read below is there.
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const m = b[i + 1]!;
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) {
      i += m === 0xff ? 1 : 2;
      continue;
    }
    const len = (b[i + 2]! << 8) + b[i + 3]!;
    if (!stored && ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf))) {
      const h = (b[i + 5]! << 8) + b[i + 6]!;
      const w = (b[i + 7]! << 8) + b[i + 8]!;
      if (w === 0 || h === 0) return null;
      stored = [w, h];
    } else if (m === 0xe1 && !scanned) {
      // Of two, the last counts, as the decoder keeps it; another APP1 (XMP) is no EXIF block. A segment that runs past
      // the file holds none (upstream's `b.get(i + 4..i + 2 + len)`).
      const start = i + 4, end = i + 2 + len;
      if (end <= b.length && start <= end && end - start >= 6 && b[start] === 0x45 && b[start + 1] === 0x78 && b[start + 2] === 0x69 && b[start + 3] === 0x66 && b[start + 4] === 0 && b[start + 5] === 0) {
        exif = b.subarray(start + 6, end);
      }
    }
    if (m === 0xda || m === 0xd9) {
      // Whatever follows the scan is no header.
      scanned = true;
      if (stored) break;
    }
    i += 2 + len;
  }
  return stored ? { format: "jpeg", stored, orientation: exifOrientation(exif) } : null;
}
