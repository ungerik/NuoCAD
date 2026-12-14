// The tracer's image decoders (src/image/: png.ts, jpeg.ts, decode.ts), plan scans P5. Upstream decodes with the `image`
// crate 0.25.10 (png 0.18.1, zune-jpeg 0.5.15); the hashes below are of the RGBA pixels upstream's decode gives for the
// same files (an oracle built from upstream's code at 54dafd856a4ca349dfce7ece7446447405a3a761 with those crates), so a
// pass means the same pixels, byte for byte.
//
// The fixtures in tests/fixtures/images/ are 37 × 23 pictures made with ImageMagick 7 from one source (a red-to-blue
// gradient, a black disc and a green square: `magick -size 37x23 gradient:'#ff4000-#2040ff' -fill black -draw "circle
// 18,11 18,4" -fill '#30c060' -draw "rectangle 2,2 9,9"`), written as JPEG at quality 85 (baseline 4:2:0, 4:2:2 and
// 4:4:4, progressive, grey, restart interval 1, CMYK and progressive CMYK) and as PNG (palette, palette with tRNS, RGB 16-bit
// plain and Adam7, RGBA Adam7, grey at 1 and 2 bits, grey + alpha 16-bit). The hostile inputs are made from them here.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeImage, resizeTriangle } from "../src/image/decode.js";
import { decodeJpeg } from "../src/image/jpeg.js";
import { decodePng, ImageDecodeError } from "../src/image/png.js";
import { loadTraceImage, MAX_TRACE_PIXELS } from "../src/ops/canvasTrace.js";
import { encodePng, paint, pngOf } from "./image-fixtures.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/images/${name}`, import.meta.url)));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Upstream's decode of each fixture: the SHA-256 of its RGBA pixels. */
const UPSTREAM: Readonly<Record<string, string>> = {
  "baseline-420.jpg": "c7e850db5ab98e6453b5b300504f22edd1ffaeae117daf863d7f7f8573096f42",
  "baseline-422.jpg": "4b39e9fd643ec7a4f4a41820a45f0a3bd78a46476029828ef337124453475296",
  "baseline-444.jpg": "16455f20a9a852da804d5801c7a1247f73870bbdca81f82eb298fdd330341060",
  "progressive-420.jpg": "c7e850db5ab98e6453b5b300504f22edd1ffaeae117daf863d7f7f8573096f42",
  "restart.jpg": "c7e850db5ab98e6453b5b300504f22edd1ffaeae117daf863d7f7f8573096f42",
  "grey.jpg": "944d540c9c84ff084ed29e15c01007e0de7893d4a634747455ee549a217d7028",
  "cmyk.jpg": "04d42a5ed884916cb201821ea35627fe9517d51e08a49bd0903feec6e976efd5",
  "cmyk-progressive.jpg": "04d42a5ed884916cb201821ea35627fe9517d51e08a49bd0903feec6e976efd5",
  "palette.png": "d67bc66e758b132090c6d2078f7ae037b27797cfe031dc989294d9888220e62c",
  "palette-trns.png": "567a7fa6a07927823777e41bcc7fef1f086616d08464def7960cffdb112734bb",
  "rgb16.png": "e02cc799587e545255577619498ddd200f69e9db99807e6c5f8d8a4c3c9cd164",
  "rgb16-interlaced.png": "e02cc799587e545255577619498ddd200f69e9db99807e6c5f8d8a4c3c9cd164",
  "rgba-interlaced.png": "d2e2a15f8543d9f17c15f1bf52f40b4861dc8e4b3296e2d74e449448d46dd55f",
  "grey1.png": "0111596efbe4d79b5f596d8f339e85fb4552bae49b7bc0eaef77711b44a13b40",
  "grey2.png": "de38ee8584d8175e5f695cce2ab97528d8dfd9fc88f9a8c7988c7e4d78dabba3",
  "grey-alpha16.png": "e680e200ccc9f3924bdd4e7efdc39ae8e1c4947273f151a840cbbd39e89953a4",
};

/** Every eighth byte of a JPEG's entropy-coded data (after its last SOS header) flipped (XOR 0x5a), the end left. */
function corruptScan(b: Uint8Array): Uint8Array {
  const out = b.slice();
  let sos = 0;
  for (let i = 0; i + 1 < out.length; i++) if (out[i] === 0xff && out[i + 1] === 0xda) sos = i;
  const start = sos + 2 + ((out[sos + 2]! << 8) | out[sos + 3]!);
  for (let i = start + 5; i < out.length - 2; i += 9) out[i]! ^= 0x5a;
  return out;
}

/** The offset of a JPEG marker's first byte (0xFF), or -1. */
const markerAt = (b: Uint8Array, m: number) => b.findIndex((x, i) => x === 0xff && b[i + 1] === m);

describe("decoding as upstream does (the image crate 0.25.10)", () => {
  // Value: protects=the pixels the tracer reads are upstream's, so a picture traces to the same sketch; fails_when=an
  // IDCT, upsampling, colour conversion, Adam7, filter or depth expansion differs by one; why_new=the decoders are
  // NuoCAD's own code; seam=src/image/; no_claim=pictures over 37 × 23 (the oracle compared 1500 × 900 ones too).
  for (const [name, want] of Object.entries(UPSTREAM)) {
    it(`decodes ${name} to upstream's pixels`, () => {
      const img = decodeImage(fixture(name));
      expect([img.width, img.height]).toEqual([37, 23]);
      expect(sha(img.rgba)).toBe(want);
    });
  }

  it("decodes damaged scans as upstream does: lenient, the rest of a cut-off picture grey", () => {
    // Bytes flipped inside the scan: no refusal, the same pixels as upstream's (zune-jpeg's non-strict mode).
    expect(sha(decodeImage(corruptScan(fixture("baseline-420.jpg"))).rgba)).toBe("bea948a8a8d3870a1440edaef04365d347e0cb559fe0714517d8c44f0902b6c5");
    expect(sha(decodeImage(corruptScan(fixture("progressive-420.jpg"))).rgba)).toBe("fa522fef2847d13ea05882b29fb3bb7ce15ccb6a441a8c49f0905a54e40a90a7");
    expect(sha(decodeImage(corruptScan(fixture("restart.jpg"))).rgba)).toBe("c33c1a2c6e72c86668e6e8d2e9345063fcf25c44f477ed29277cf1c7587e98fc");
    // Cut at 60 %: the rows the data reached, then grey (128), as upstream.
    const cut = (b: Uint8Array) => b.slice(0, Math.floor(b.length * 0.6));
    expect(sha(decodeImage(cut(fixture("baseline-420.jpg"))).rgba)).toBe("95c91f2d409ca771bcce178dbaa4d9030902f7b42bafde4682bd3e225ce40dc7");
    expect(sha(decodeImage(cut(fixture("restart.jpg"))).rgba)).toBe("680076a41a5c672bd4b3267dfc10dc897cee40fbc7f8cf0b265cc78808cbd576");
    // A progressive picture cut short still decodes (upstream's differs in the last bits read before the cut: see
    // jpeg.ts), to the full size.
    const prog = decodeImage(cut(fixture("progressive-420.jpg")));
    expect([prog.width, prog.height]).toEqual([37, 23]);
  });

  it("reduces a large picture to the tracer's working size as upstream does (Triangle filter, composited on white)", () => {
    // Pixels in every channel and alpha below 255, so the resize and the white paper both show; hashes of the ink and
    // colour planes upstream's `load` gives for the same pixels.
    const want: Record<string, string> = {
      "1301x847": "f29bfb0d22194a848455183bf1b864f57b853ecc307dacac6984764c867f46b9",
      "300x777": "ef0574bf2951136baeef83a8e0513450c817666c106a26dee2e29edacd5cc43b",
    };
    for (const [w, h, size] of [[1301, 847, [512, 333]], [300, 777, [198, 512]]] as const) {
      const png = encodePng(w, h, paint(w, h, (x, y) => [(x * 7 + y * 3) & 255, ((x * y) >> 4) & 255, (x ^ y) & 255, 128 + ((x + y) & 127)]));
      const m = loadTraceImage(png)!;
      expect([m.w, m.h]).toEqual(size);
      const bytes = new Uint8Array(m.ink.byteLength + m.rgb.byteLength);
      bytes.set(new Uint8Array(m.ink.buffer), 0);
      bytes.set(new Uint8Array(m.rgb.buffer), m.ink.byteLength);
      expect(sha(bytes), `${w}x${h}`).toBe(want[`${w}x${h}`]);
    }
    // A picture no larger than the working size is not resampled.
    const small = decodeImage(fixture("palette.png"));
    expect(resizeTriangle(small, 37, 23).rgba).toEqual(small.rgba);
  });
});

describe("hostile images", () => {
  // Value: protects=a hostile file costs a refusal, never a hang, a crash or a huge allocation; fails_when=a declared size
  // is trusted, a table is not checked, or a cut file loops; why_new=a decoder in the app reads untrusted files;
  // seam=src/image/; no_claim=decompression bombs past the zlib stream (fflate's own bounds).
  const refusesWith = (f: () => unknown, what: string | RegExp) => {
    expect(f).toThrow(ImageDecodeError);
    expect(f).toThrow(what);
  };

  it("refuses PNGs that are cut short, damaged, sizeless or huge", () => {
    const png = fixture("rgb16.png");
    for (const n of [8, 20, 33, Math.floor(png.length * 0.6), png.length - 13]) expect(() => decodePng(png.slice(0, n)), `cut at ${n}`).toThrow(ImageDecodeError);
    // A flipped byte in the image data: its CRC no longer matches (png checks a critical chunk's CRC).
    const damaged = png.slice();
    damaged[60]! ^= 1;
    refusesWith(() => decodePng(damaged), "CRC");
    const header = (w: number, h: number, depth = 8, colour = 6) => {
      const d = new Uint8Array(13);
      new DataView(d.buffer).setUint32(0, w), new DataView(d.buffer).setUint32(4, h);
      d.set([depth, colour, 0, 0, 0], 8);
      return d;
    };
    const idat = encodePng(1, 1, new Uint8Array([0, 0, 0, 255])).slice(33, -12);
    refusesWith(() => decodePng(pngOf([["IHDR", header(0, 10)], ["IDAT", idat.slice(8, -4)], ["IEND", new Uint8Array()]])), "no valid size");
    refusesWith(() => decodePng(pngOf([["IHDR", header(10, 10, 3, 6)], ["IDAT", idat.slice(8, -4)], ["IEND", new Uint8Array()]])), "colour type 6 at 3 bits");
    // 100 000 × 100 000 declared: refused from the header against the cap, before anything is inflated or allocated. Its
    // image data is no zlib stream and its picture more bytes than an array holds, so a decoder that read the data first
    // would refuse with "not a zlib stream", and one that allocated first would throw a RangeError.
    refusesWith(() => decodeImage(pngOf([["IHDR", header(100_000, 100_000)], ["IDAT", new Uint8Array([0, 0])], ["IEND", new Uint8Array()]]), MAX_TRACE_PIXELS * 4), "larger than the decoder takes");
    // A palette picture with no palette, and an unknown critical chunk.
    refusesWith(() => decodePng(pngOf([["IHDR", header(1, 1, 8, 3)], ["IEND", new Uint8Array()]])), "palette");
    refusesWith(() => decodePng(pngOf([["IHDR", header(1, 1)], ["ABCD", new Uint8Array(1)], ["IEND", new Uint8Array()]])), "critical chunk ABCD");
  });

  it("refuses JPEGs with corrupt Huffman tables, no size, a huge size, or no data; a cut header is refused", () => {
    const jpg = fixture("baseline-420.jpg");
    const dht = markerAt(jpg, 0xc4);
    // Lengths that promise more codes than 16 bits hold: the over-full table is refused (as upstream refuses it).
    const overfull = jpg.slice();
    overfull.fill(0xff, dht + 5, dht + 5 + 16);
    expect(() => decodeJpeg(overfull)).toThrow(ImageDecodeError);
    // Lengths that promise more values than the segment carries.
    const short = jpg.slice();
    short[dht + 5 + 15] = 200;
    refusesWith(() => decodeJpeg(short), "Huffman table");
    // A table class or id JPEG does not have.
    const id = jpg.slice();
    id[dht + 4] = 0x27;
    refusesWith(() => decodeJpeg(id), "class or id");
    // Zero height, and 65 535 × 65 535 against the cap: refused from the frame header.
    const sof = markerAt(jpg, 0xc0);
    const zero = jpg.slice();
    zero[sof + 5] = 0, (zero[sof + 6] = 0);
    refusesWith(() => decodeJpeg(zero), "no size");
    const huge = jpg.slice();
    huge.fill(0xff, sof + 5, sof + 9);
    refusesWith(() => decodeImage(huge, MAX_TRACE_PIXELS * 4), "larger than the decoder takes");
    // Cut inside the headers, or before any scan: refused.
    for (const n of [3, 30, sof + 4, markerAt(jpg, 0xda)]) expect(() => decodeJpeg(jpg.slice(0, n)), `cut at ${n}`).toThrow(ImageDecodeError);
    // Arithmetic coding and 12-bit samples are not read (nor by upstream).
    const arith = jpg.slice();
    arith[sof + 1] = 0xc9;
    refusesWith(() => decodeJpeg(arith), "arithmetic");
    const twelve = jpg.slice();
    twelve[sof + 4] = 12;
    refusesWith(() => decodeJpeg(twelve), "8-bit");
  });

  it("refuses a JPEG of more than 100 scans (zune-jpeg's cap), so empty scans cannot multiply the work", () => {
    // A scan with no data still decodes every block of its components (the bits past its marker read as zeros): a small
    // file declaring a large picture and repeating one empty scan cost scans × blocks before the cap.
    const jpg = fixture("progressive-420.jpg");
    const sos = markerAt(jpg, 0xda);
    const scan = jpg.slice(sos, sos + 2 + ((jpg[sos + 2]! << 8) | jpg[sos + 3]!));
    /** The headers before the first scan, the frame declaring `side` × `side`, then that scan's header `n` times with no
     *  data, then EOI. */
    const emptyScans = (n: number, side: number) => {
      const out = new Uint8Array(sos + n * scan.length + 2);
      out.set(jpg.subarray(0, sos));
      const sof = markerAt(out, 0xc2);
      out.set([side >> 8, side & 255, side >> 8, side & 255], sof + 5);
      for (let k = 0; k < n; k++) out.set(scan, sos + k * scan.length);
      out.set([0xff, 0xd9], out.length - 2);
      return out;
    };
    expect(decodeJpeg(emptyScans(100, 37)).width).toBe(37);
    refusesWith(() => decodeJpeg(emptyScans(101, 37)), "more than 100 scans");
    refusesWith(() => decodeImage(emptyScans(5000, 2000), MAX_TRACE_PIXELS * 4), "more than 100 scans");
  });

  it("never throws anything but a refusal on mutated files", () => {
    // Deterministic mutations of every fixture: a byte set, a run zeroed, a cut. Each either decodes or is refused.
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) >>> 0) % n);
    for (const name of Object.keys(UPSTREAM)) {
      const base = fixture(name);
      for (let k = 0; k < 40; k++) {
        const b = base.slice(0, k % 5 === 0 ? 1 + rnd(base.length) : base.length);
        for (let j = 0; j < 1 + rnd(4); j++) b[rnd(b.length)] = rnd(256);
        try {
          const img = decodeImage(b, MAX_TRACE_PIXELS * 4);
          expect(img.rgba.length).toBe(img.width * img.height * 4);
        } catch (e) {
          expect(e, `${name} #${k}`).toBeInstanceOf(ImageDecodeError);
        }
      }
    }
  });
});
