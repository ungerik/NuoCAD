// The gallery's pictures (src/runtime/thumbnail.ts) and the PNG files they are kept in (src/project/png.ts).

import { describe, expect, it } from "vitest";
import { decodeOwnPng, encodePng } from "../src/project/png.js";
import { demoThumbnail, renderMeshes, THUMB_HEIGHT, THUMB_WIDTH } from "../src/runtime/thumbnail.js";
import { recordCalls } from "../src/runtime/record.js";
import { kernel, solver } from "./support.js";

describe("the gallery's pictures", () => {
  // Value: protects=a picture is written as a PNG any viewer opens (signature, chunks with their CRCs) and read back to
  // the same pixels, the same bytes every time; fails_when=a chunk's length or CRC is wrong, a row is shifted, or the
  // encoding stops being deterministic (a re-record would then change every picture); why_new=the gallery's pictures;
  // seam=encodePng, decodeOwnPng; no_claim=reading PNGs from other writers (decodeOwnPng refuses filtered rows).
  it("writes PNGs that read back to the same pixels", () => {
    const rgba = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 37) % 256);
    const png = encodePng(rgba, 3, 2);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(decodeOwnPng(png)).toEqual({ width: 3, height: 2, rgba });
    expect(encodePng(rgba, 3, 2)).toEqual(png);
    expect(() => encodePng(rgba, 4, 2)).toThrow(/not 4 × 2/);
    expect(() => decodeOwnPng(new Uint8Array(20))).toThrow(/not a PNG/);
  });

  // Value: protects=the finished part is drawn fitted in the middle of a transparent picture, its faces shaded in the
  // body colour and its edges dark; an empty design is an empty picture; fails_when=the fit leaves the part off-centre or
  // cut off, the background is filled, or the edges are lost under the faces; why_new=the gallery's pictures;
  // seam=demoThumbnail over a recorded log; no_claim=matching the viewport's lighting.
  it("draws the finished part in the middle, edges dark, background clear", () => {
    const r = recordCalls(kernel, solver, { description: "a block", calls: [
      { intent: "a sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "a square", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 40] } } },
      { intent: "done", call: { op: "sketch.finish", params: {} } },
      { intent: "a block", call: { op: "solid.extrude", params: { distance: 20 } } },
    ] });
    if (!r.ok) throw new Error(r.what);
    const { width, height, rgba } = decodeOwnPng(demoThumbnail(kernel, solver, r.log));
    expect([width, height]).toEqual([THUMB_WIDTH, THUMB_HEIGHT]);
    const px = (x: number, y: number) => [...rgba.subarray(4 * (y * width + x), 4 * (y * width + x) + 4)];
    expect(px(width / 2, height / 2)[3]).toBe(255); // the block, in the middle
    expect(px(2, 2)[3]).toBe(0); // the corners clear
    expect(px(width - 3, height - 3)[3]).toBe(0);
    const opaque = [];
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] === 255) opaque.push(rgba[i]! + rgba[i + 1]! + rgba[i + 2]!);
    expect(Math.min(...opaque)).toBeLessThan(3 * 40); // edges in the dark edge colour
    expect(Math.max(...opaque)).toBeGreaterThan(3 * 120); // lit faces
    // Fitted: the drawn part spans most of the picture's height or width, and stays clear of the borders.
    let top = height, bottom = 0, left = width, right = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (rgba[4 * (y * width + x) + 3]! > 0) (top = Math.min(top, y)), (bottom = Math.max(bottom, y)), (left = Math.min(left, x)), (right = Math.max(right, x));
    expect(Math.max((bottom - top) / height, (right - left) / width)).toBeGreaterThan(0.8);
    expect(Math.min(top, left, height - 1 - bottom, width - 1 - right)).toBeGreaterThan(5);
    expect(renderMeshes([], 4, 3).every((v) => v === 0)).toBe(true);
  });
});
