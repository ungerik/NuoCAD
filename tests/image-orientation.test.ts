// A picture's EXIF orientation (src/image/orientation.ts), ported from solidcraft crates/image-orientation/src/lib.rs
// and its tests at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (#19106, #19112). Upstream's test pictures are JPEGs its
// encoder writes; here the EXIF block goes into a fixture JPEG (tests/fixtures/images/baseline-444.jpg, 37 × 23) as an
// APP1 segment after its start, as upstream's `with_segment` adds one, and into PNGs as an `eXIf` chunk. Then the
// canvas commands on a turned picture: shaped, framed and traced as it shows (canvas_sketch.rs
// a_turned_picture_is_traced_as_its_canvas_shows_it), and recorded so a replay without the image shows it the same.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeImage } from "../src/image/decode.js";
import { exifOrientation, imageHeader, shownSize, turnUpright } from "../src/image/orientation.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { canvasHeight } from "../src/ops/canvas.js";
import { loadTraceImage } from "../src/ops/canvasTrace.js";
import { agentCall } from "./agent-call.js";
import { encodePng, paint, picture, pngOf } from "./image-fixtures.js";
import { kernel, meta, must, solver } from "./support.js";

const JPEG = new Uint8Array(readFileSync(new URL("./fixtures/images/baseline-444.jpg", import.meta.url)));
const STORED: [number, number] = [37, 23];

/** Upstream tiff(): a big-endian TIFF block whose IFD0 holds `entries`, each a tag, a type and one value. */
function tiff(entries: readonly (readonly [number, number, number])[]): Uint8Array {
  const out: number[] = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, (entries.length >> 8) & 255, entries.length & 255];
  for (const [tag, kind, value] of entries) out.push(tag >> 8, tag & 255, kind >> 8, kind & 255, 0, 0, 0, 1, (value >> 8) & 255, value & 255, 0, 0);
  out.push(0, 0, 0, 0);
  return new Uint8Array(out);
}
const cat = (...parts: readonly (Uint8Array | readonly number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), (at += p.length);
  return out;
};
const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0, 0];
/** Upstream with_segment(): `jpeg` with one more segment, `marker` holding `data`, first after its start. */
const withSegment = (jpeg: Uint8Array, marker: number, data: Uint8Array) => cat(jpeg.subarray(0, 2), [0xff, marker, ((data.length + 2) >> 8) & 255, (data.length + 2) & 255], data, jpeg.subarray(2));
/** Upstream app1(): the EXIF APP1 segment's data for orientation `value`. */
const app1 = (value: number) => cat(EXIF_ID, tiff([[0x0112, 3, value]]));
/** Upstream photo(): the fixture JPEG with `exif` (a TIFF block) as its EXIF block, or none. */
const photo = (exif: Uint8Array | null) => (exif ? withSegment(JPEG, 0xe1, cat(EXIF_ID, exif)) : JPEG);

const TINY = paint(32, 16, (x, y) => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]][(y >= 8 ? 2 : 0) + (x >= 16 ? 1 : 0)]!.concat(255) as [number, number, number, number]);
/** Upstream png(): a PNG of 32 by 16 pixels, with `exif` as an `eXIf` chunk before or after its pixels. */
function png(exif: Uint8Array | null, after = false): Uint8Array {
  const plain = encodePng(32, 16, TINY);
  if (!exif) return plain;
  // Split the encoded file into its chunks and put eXIf before or after IDAT.
  const chunks: [string, Uint8Array][] = [];
  for (let at = 8; at < plain.length; ) {
    const n = new DataView(plain.buffer, plain.byteOffset).getUint32(at);
    chunks.push([String.fromCharCode(...plain.subarray(at + 4, at + 8)), plain.slice(at + 8, at + 8 + n)]);
    at += 12 + n;
  }
  const i = chunks.findIndex(([t]) => t === "IDAT") + (after ? 1 : 0);
  chunks.splice(i, 0, ["eXIf", exif]);
  return pngOf(chunks);
}
/** Where a PNG's first `eXIf` chunk sits, whole: its length, kind, data and CRC. */
function exifChunk(file: Uint8Array): [number, number] {
  let at = 8;
  for (;;) {
    const n = new DataView(file.buffer, file.byteOffset).getUint32(at);
    if (String.fromCharCode(...file.subarray(at + 4, at + 8)) === "eXIf") return [at, at + 12 + n];
    at += 12 + n;
  }
}
const read = (b: Uint8Array) => {
  const h = imageHeader(b);
  return h && [h.format, h.stored, h.orientation];
};
/** The picture decoded and turned upright by the orientation its header gives (upstream decode_upright). */
const decoded = (b: Uint8Array) => {
  const h = imageHeader(b)!;
  const img = turnUpright(decodeImage(b), h.orientation);
  return { width: img.width, height: img.height, turned: h.orientation !== 1 };
};

describe("an image's EXIF orientation (upstream image-orientation tests)", () => {
  // Value: protects=a phone photo stored on its side shows upright, its size and its pixels agreeing; fails_when=the
  // header reader, the TIFF reader or the turn disagree; why_new=upstream #19112; seam=src/image/orientation.ts;
  // no_claim=the decoders' pixels (image-decode.test.ts).
  it("an_exif_orientation_turns_the_picture_upright", () => {
    expect(decoded(photo(null))).toEqual({ width: 37, height: 23, turned: false });
    expect(decoded(photo(tiff([[0x0112, 3, 6]])))).toEqual({ width: 23, height: 37, turned: true });
    // Orientation 1 is "as stored": nothing turns.
    expect(decoded(photo(tiff([[0x0112, 3, 1]])))).toEqual({ width: 37, height: 23, turned: false });
  });

  // The image crate's apply_orientation, pixel by pixel, on a 3 × 2 picture whose pixels are numbered 0 to 5.
  it("turns and mirrors pixels as the image crate's apply_orientation does", () => {
    const img = { width: 3, height: 2, rgba: new Uint8Array([0, 1, 2, 3, 4, 5].flatMap((v) => [v, 0, 0, 255])) };
    const ids = (o: number) => {
      const t = turnUpright(img, o);
      return { size: [t.width, t.height], ids: Array.from({ length: t.width * t.height }, (_, i) => t.rgba[i * 4]) };
    };
    // Stored:  0 1 2 / 3 4 5.
    expect(ids(1)).toEqual({ size: [3, 2], ids: [0, 1, 2, 3, 4, 5] });
    expect(ids(2)).toEqual({ size: [3, 2], ids: [2, 1, 0, 5, 4, 3] }); // FlipHorizontal
    expect(ids(3)).toEqual({ size: [3, 2], ids: [5, 4, 3, 2, 1, 0] }); // Rotate180
    expect(ids(4)).toEqual({ size: [3, 2], ids: [3, 4, 5, 0, 1, 2] }); // FlipVertical
    expect(ids(5)).toEqual({ size: [2, 3], ids: [0, 3, 1, 4, 2, 5] }); // Rotate90 then FlipH: the transpose
    expect(ids(6)).toEqual({ size: [2, 3], ids: [3, 0, 4, 1, 5, 2] }); // Rotate90, clockwise
    expect(ids(7)).toEqual({ size: [2, 3], ids: [5, 2, 4, 1, 3, 0] }); // Rotate270 then FlipH
    expect(ids(8)).toEqual({ size: [2, 3], ids: [2, 5, 1, 4, 0, 3] }); // Rotate270
    for (const o of [0, 9, 255, 1.5, -1]) expect(ids(o)).toEqual(ids(1));
  });

  it("the_header_and_the_decoder_agree_on_a_files_orientation", () => {
    const files: Uint8Array[] = [photo(null), png(null)];
    for (let value = 0; value <= 9; value++) {
      const exif = tiff([[0x0112, 3, value]]);
      files.push(photo(exif), png(exif));
      for (const other of [1, 6]) files.push(withSegment(photo(tiff([[0x0112, 3, other]])), 0xe1, app1(value)));
    }
    const damaged = [tiff([[0x0112, 3, 6]]).slice(0, 12), new Uint8Array([0x4d, 0x4d, 0, 0x2a, 0xff, 0xff, 0xff, 0xf0]), tiff([[0x0112, 4, 6]])];
    for (const exif of damaged) files.push(photo(exif), png(exif), withSegment(photo(tiff([[0x0112, 3, 6]])), 0xe1, cat(EXIF_ID, exif)));
    // A PNG's eXIf as its decoder reads it: one whose CRC is broken is skipped, and of two the first counts.
    const six = png(tiff([[0x0112, 3, 6]]));
    const broken = six.slice();
    broken[exifChunk(six)[1] - 1]! ^= 0xff;
    files.push(broken);
    const eight = png(tiff([[0x0112, 3, 8]]));
    const [, end] = exifChunk(six);
    files.push(cat(six.subarray(0, end), eight.subarray(...exifChunk(eight)), six.subarray(end)));
    for (const [n, file] of files.entries()) {
      const h = imageHeader(file)!;
      const d = decoded(file);
      expect([d.width, d.height], `case ${n}: ${JSON.stringify(h)}`).toEqual(shownSize(h.stored, h.orientation));
      expect(d.turned, `case ${n}`).toBe(h.orientation !== 1);
    }
    expect(imageHeader(broken)!.orientation).toBe(1);
    expect(imageHeader(files.at(-1)!)!.orientation).toBe(6);
  });

  it("a_files_header_gives_its_exif_orientation", () => {
    for (let value = 1; value <= 8; value++) {
      expect(read(photo(tiff([[0x0112, 3, value]]))), `${value}`).toEqual(["jpeg", STORED, value]);
      const little = new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, value, 0, 0, 0, 0, 0, 0, 0]);
      expect(read(photo(little)), `${value} little-endian`).toEqual(["jpeg", STORED, value]);
      expect(read(png(tiff([[0x0112, 3, value]]))), `${value}`).toEqual(["png", [32, 16], value]);
      expect(shownSize([32, 16], value)).toEqual(value >= 5 ? [16, 32] : [32, 16]);
    }
    expect(read(photo(null))).toEqual(["jpeg", STORED, 1]);
    expect(read(png(null))).toEqual(["png", [32, 16], 1]);
    // Headers alone, as the size checks read them.
    const pngHeader = cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], [0, 0, 2, 128, 0, 0, 1, 224], [8, 6, 0, 0, 0]);
    expect(read(pngHeader)).toEqual(["png", [640, 480], 1]);
    const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 1, 144, 2, 88, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(read(jpegHeader)).toEqual(["jpeg", [600, 400], 1]);
    expect(read(withSegment(jpegHeader, 0xe1, app1(6)))).toEqual(["jpeg", [600, 400], 6]);
    for (const neither of [new Uint8Array(), new TextEncoder().encode("GIF89a"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]) expect(read(neither)).toBeNull();
    expect([shownSize([3, 2], 0), shownSize([3, 2], 9), shownSize([3, 2], 255)]).toEqual([[3, 2], [3, 2], [3, 2]]);
  });

  it("a_png_signature_without_an_ihdr_is_not_a_header", () => {
    const file = cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], [0, 0, 2, 128, 0, 0, 1, 224], [8, 6, 0, 0, 0]);
    expect(read(file)).toEqual(["png", [640, 480], 1]);
    file.set([0x74, 0x45, 0x58, 0x74], 12); // tEXt
    expect(read(file)).toBeNull();
  });

  it("damaged_duplicate_or_late_exif_reads_as_stored", () => {
    const orientation = (b: Uint8Array) => imageHeader(b)?.orientation;
    for (const exif of [
      tiff([[0x0112, 3, 0]]),
      tiff([[0x0112, 3, 9]]),
      tiff([[0x0112, 3, 0xffff]]),
      tiff([[0x0112, 4, 6]]),
      tiff([[0x0110, 3, 6]]),
      tiff([[0x0112, 3, 6]]).slice(0, 12),
      new Uint8Array([0x4d, 0x4d, 0, 0x2a, 0xff, 0xff, 0xff, 0xf0]),
      new Uint8Array([0x58, 0x58, 0, 0x2a, 0, 0, 0, 8]),
      new Uint8Array(),
    ]) {
      expect(orientation(photo(exif)), `${exif}`).toBe(1);
      expect(orientation(png(exif)), `${exif}`).toBe(1);
    }
    const count = tiff([[0x0112, 3, 6]]);
    count[17] = 2;
    expect(orientation(photo(count)), "two values").toBe(1);
    expect(orientation(png(tiff([[0x0112, 3, 6]]), true)), "after IDAT").toBe(1);
    const late = cat(JPEG.subarray(0, JPEG.length - 2), [0xff, 0xe1, 0, 2 + 32], app1(6), [0xff, 0xd9]);
    expect(orientation(late), "after the scan").toBe(1);
    expect(orientation(withSegment(photo(tiff([[0x0112, 3, 1]])), 0xe1, app1(6))), "the last of two").toBe(1);
    expect(orientation(withSegment(photo(tiff([[0x0112, 3, 6]])), 0xe1, new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0"))), "XMP is no EXIF").toBe(6);
    const fill = new Uint8Array(16 << 20).fill(0xff);
    fill[1] = 0xd8;
    expect(imageHeader(fill)).toBeNull();
    // Mutated files give 1 to 8 or nothing, never a throw (upstream's seed and LCG).
    let seed = 0x0001_9106n;
    const M = (1n << 64n) - 1n;
    const originals = [photo(tiff([[0x0112, 3, 6]])), png(tiff([[0x0112, 3, 6]]))];
    for (let n = 0; n < 4000; n++) {
      const bytes = originals[n % 2]!.slice();
      for (let k = 0; k < 1 + (n % 4); k++) {
        seed = (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) & M;
        const at = Number(seed >> 33n) % Math.min(bytes.length, 160);
        bytes[at] = Number((seed >> 13n) & 255n);
      }
      const h = imageHeader(bytes);
      if (h) expect(h.orientation >= 1 && h.orientation <= 8, `case ${n}`).toBe(true);
    }
  });

  it("reads the image crate's IFD0 rules: the first SHORT Orientation of count 1 decides", () => {
    expect(exifOrientation(tiff([[0x0110, 3, 6], [0x0112, 3, 3]]))).toBe(3);
    expect(exifOrientation(tiff([[0x0112, 4, 6], [0x0112, 3, 8]]))).toBe(8);
    expect(exifOrientation(tiff([[0x0112, 3, 0], [0x0112, 3, 8]]))).toBe(1);
    expect(exifOrientation(null)).toBe(1);
  });
});

const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => agentCall(ops, id, params, meta(ops, id)) as ReturnType<PilotCadOps["execute"]>;

/** Upstream's drawing() (canvas_sketch.rs) stored 200 × 100 as a PNG with an eXIf of orientation 6: it shows 100 × 200. */
function turnedDrawing(): Uint8Array {
  const plain = picture();
  const ihdrEnd = 8 + 12 + 13;
  const exif = cat([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6], new Uint8Array(6));
  const chunk = pngOf([["eXIf", exif]]).subarray(8);
  return cat(plain.subarray(0, ihdrEnd), chunk, plain.subarray(ihdrEnd));
}

describe("canvases of a turned picture (upstream #19112)", () => {
  // Value: protects=a canvas of a photo stored on its side is shaped, traced and replayed upright; fails_when=the insert
  // ignores or forgets the orientation, or the tracer reads the stored pixels; why_new=upstream #19112 at 0d753a90;
  // seam=canvas.ts shownPixels, canvasops.ts insertDecision, canvasTrace.ts loadTraceImage; no_claim=the UI's texture.
  it("a_turned_picture_is_traced_as_its_canvas_shows_it", () => {
    const bytes = turnedDrawing();
    expect(imageHeader(bytes)).toEqual({ format: "png", stored: [200, 100], orientation: 6 });
    const ops = new PilotCadOps(kernel, solver);
    const path = must(ops.addAsset(bytes)).asset;
    const placed = must(run(ops, "canvas.insert", { path, plane: "XY", width: 50, name: "Photo" }));
    // The reply's pixels are as it shows; the canvas is twice as high as wide.
    expect(placed.pixels).toEqual([100, 200]);
    const view = ops.getState().canvases[0]!;
    expect([view.pixels, view.orientation, view.height]).toEqual([[200, 100], 6, 100]);
    const img = loadTraceImage(bytes, undefined, 6)!;
    expect([img.w, img.h]).toEqual([100, 200]);
    const r: OpResult = must(run(ops, "canvas.to_sketch", {}));
    expect([r.outlines, r.holes]).toEqual([2, 1]);
    const sketch = ops.sketches().find((s) => s.stepId === r.sketch)!;
    const xs = sketch.points.map((p) => p.pos[0]), ys = sketch.points.map((p) => p.pos[1]);
    const wide = Math.max(...xs) - Math.min(...xs), high = Math.max(...ys) - Math.min(...ys);
    // 80 by 170 pixels of drawing at 0.5 mm a pixel.
    expect(high > 1.5 * wide, `upright: ${wide} mm wide, ${high} mm high`).toBe(true);
    // The step records the orientation, so a replay without the image shapes the canvas the same.
    const entries = ops.entries().map((x) => x.entry);
    const insert = entries.find((e) => e.kind === "op" && e.command === "canvas.insert");
    expect(insert && insert.kind === "op" && insert.decided).toEqual({ format: "png", pixels: [200, 100], orientation: 6 });
    const again = PilotCadOps.fromEntries(kernel, solver, entries);
    expect(again.getState().canvases[0]!.height).toBe(100);
  });

  it("a canvas without an orientation shows its picture as stored, as a design saved before does", () => {
    const ops = new PilotCadOps(kernel, solver);
    const path = must(ops.addAsset(picture())).asset;
    must(run(ops, "canvas.insert", { path, plane: "XY", width: 50 }));
    const entries = ops.entries().map((x) => x.entry);
    const insert = entries.find((e) => e.kind === "op" && e.command === "canvas.insert");
    expect(insert && insert.kind === "op" && insert.decided).toEqual({ format: "png", pixels: [200, 100] });
    const view = ops.getState().canvases[0]!;
    expect([view.orientation, view.height, canvasHeight({ width: 50, pixels: [200, 100] })]).toEqual([undefined, 25, 25]);
  });
});
