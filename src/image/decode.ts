// Adapted from the `image` crate 0.25.10 (MIT OR Apache-2.0, taken under MIT; see ATTRIBUTION.md): its Triangle resize
// (imageops/sample.rs `resize`, `vertical_sample`, `horizontal_sample`), which upstream solidcraft reduces a traced canvas
// with, in its f32 arithmetic.
//
// A canvas image decoded the same everywhere (png.ts, jpeg.ts; docs/plans/2026-12-13-plan-scans.md, P5) and reduced as
// upstream reduces it before tracing.

import { decodeJpeg } from "./jpeg.js";
import { imageHeader } from "./orientation.js";
import { decodePng, ImageDecodeError, isPng, type Rgba8 } from "./png.js";

export { ImageDecodeError, type Rgba8 };

/** A PNG or JPEG decoded to 8-bit RGBA, by its first bytes; `maxBytes` the decoder's allocation cap (png.ts, jpeg.ts). */
export function decodeImage(bytes: Uint8Array, maxBytes = Infinity): Rgba8 {
  if (isPng(bytes)) return decodePng(bytes, maxBytes);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return decodeJpeg(bytes, maxBytes);
  throw new ImageDecodeError("only PNG and JPEG images are read");
}

/** The most pixels an image of a model is decoded at: 8192 by 8192. */
const MODEL_PIXELS = 2 ** 26;

/** An image of a model decoded; a larger one is refused, as a small file can claim any size. */
export function decodeModelImage(bytes: Uint8Array): Rgba8 {
  const [width, height] = imageHeader(bytes)?.stored ?? [0, 0];
  if (width * height > MODEL_PIXELS) throw new ImageDecodeError(`the picture (${width} × ${height}) is larger than the decoder takes`);
  // The cap counts bytes, and a PNG may have two a sample (its header's depth).
  return decodeImage(bytes, MODEL_PIXELS * 4 * (isPng(bytes) && bytes[24] === 16 ? 2 : 1));
}

const f32 = Math.fround;

/** The taps of one output sample: the first input index and the normalised weights. */
function taps(inSize: number, outSize: number): { left: Int32Array; weights: Float32Array[] } {
  const ratio = f32(inSize / outSize);
  const sratio = ratio < 1 ? 1 : ratio;
  // Triangle's support is 1.
  const support = f32(1 * sratio);
  const left = new Int32Array(outSize);
  const weights: Float32Array[] = [];
  for (let o = 0; o < outSize; o++) {
    const input = f32(f32(o + 0.5) * ratio);
    const l = Math.min(Math.max(Math.floor(f32(input - support)), 0), inSize - 1);
    const r = Math.min(Math.max(Math.ceil(f32(input + support)), l + 1), inSize);
    const centre = f32(input - 0.5);
    const ws = new Float32Array(r - l);
    let sum = 0;
    for (let i = l; i < r; i++) {
      const x = Math.abs(f32(f32(i - centre) / sratio));
      const w = x < 1 ? f32(1 - x) : 0;
      ws[i - l] = w;
      sum = f32(sum + w);
    }
    for (let k = 0; k < ws.length; k++) ws[k] = f32(ws[k]! / sum);
    left[o] = l;
    weights.push(ws);
  }
  return { left, weights };
}

/** Upstream's `imageops::resize(…, FilterType::Triangle)` of an RGBA picture: vertically, then horizontally, in f32, each
 *  channel alone (alpha not premultiplied), rounded to the nearest at the end. */
export function resizeTriangle(img: Rgba8, width: number, height: number): Rgba8 {
  const { width: w, height: h, rgba } = img;
  if (w === width && h === height) return { width, height, rgba: rgba.slice() };
  const v = taps(h, height);
  const mid = new Float32Array(w * height * 4);
  for (let oy = 0; oy < height; oy++) {
    const l = v.left[oy]!, ws = v.weights[oy]!;
    for (let x = 0; x < w; x++) {
      let t0 = 0, t1 = 0, t2 = 0, t3 = 0;
      for (let k = 0; k < ws.length; k++) {
        const wk = ws[k]!;
        const i = ((l + k) * w + x) * 4;
        t0 = f32(t0 + f32(rgba[i]! * wk));
        t1 = f32(t1 + f32(rgba[i + 1]! * wk));
        t2 = f32(t2 + f32(rgba[i + 2]! * wk));
        t3 = f32(t3 + f32(rgba[i + 3]! * wk));
      }
      const o = (oy * w + x) * 4;
      mid[o] = t0;
      mid[o + 1] = t1;
      mid[o + 2] = t2;
      mid[o + 3] = t3;
    }
  }
  const hz = taps(w, width);
  const out = new Uint8Array(width * height * 4);
  // f32 round: half away from zero, and the sums are never negative.
  const near = (t: number) => (t <= 0 ? 0 : t >= 255 ? 255 : Math.floor(t + 0.5));
  for (let ox = 0; ox < width; ox++) {
    const l = hz.left[ox]!, ws = hz.weights[ox]!;
    for (let y = 0; y < height; y++) {
      let t0 = 0, t1 = 0, t2 = 0, t3 = 0;
      for (let k = 0; k < ws.length; k++) {
        const wk = ws[k]!;
        const i = (y * w + l + k) * 4;
        t0 = f32(t0 + f32(mid[i]! * wk));
        t1 = f32(t1 + f32(mid[i + 1]! * wk));
        t2 = f32(t2 + f32(mid[i + 2]! * wk));
        t3 = f32(t3 + f32(mid[i + 3]! * wk));
      }
      const o = (y * width + ox) * 4;
      out[o] = near(t0);
      out[o + 1] = near(t1);
      out[o + 2] = near(t2);
      out[o + 3] = near(t3);
    }
  }
  return { width, height, rgba: out };
}
