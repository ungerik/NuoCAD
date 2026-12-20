// sketch.picture (docs/plans/2026-12-18-agent-views.md, V5; TODOS.md, "Later, for agents"): a picture of one sketch
// plane at a known mm per pixel. NuoCAD's own, so the oracle is geometry: a sketch point's pixel, read back through the
// reply's formula, lands on the point; a canvas's image shows where the canvas lies, at full opacity.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { SketchPictureResult } from "../src/ops/commands/sketch.picture.js";
import { gridSteps } from "../src/ops/sketchPicture.js";
import { decodeOwnPng } from "../src/project/png.js";
import { encodePng, paint } from "./image-fixtures.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const RED = [200, 60, 60] as const;

/** A 60 × 30 rectangle and a radius-15 circle at (40, 20) on XY, over an 80 × 40 mm canvas (1 mm a pixel) whose image
 *  is a red disc on cream, centred where the circle is. The sketch stays open. */
function design(): { ops: PilotCadOps; canvas: string } {
  const ops = new PilotCadOps(kernel, solver);
  const png = encodePng(80, 40, paint(80, 40, (x, y) => (Math.hypot(x + 0.5 - 40, y + 0.5 - 20) < 15 ? [...RED, 255] : [240, 230, 200, 255])));
  const asset = must(ops.addAsset(png)).asset;
  const canvas = must(ops.execute("canvas.insert", { path: asset, plane: "XY", width: 80, center: [40, 20] }, meta(ops, "a reference"))).feature!;
  must(ops.execute("sketch.create", { plane: "XY" }, meta(ops, "sketch")));
  must(ops.execute("sketch.rectangle.two_point", { p0: [0, 0], p1: [60, 30] }, meta(ops, "plate")));
  must(ops.execute("sketch.circle.center", { center: [40, 20], radius: 15 }, meta(ops, "hole")));
  return { ops, canvas };
}

const picture = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.read("sketch.picture", params)) as SketchPictureResult;
const pixels = (r: SketchPictureResult) => decodeOwnPng(Uint8Array.from(atob(r.images[0]!.data), (c) => c.charCodeAt(0)));
const rgbAt = (r: SketchPictureResult, at: readonly [number, number]) => {
  const img = pixels(r);
  const o = 4 * (Math.round(at[1]) * img.width + Math.round(at[0]));
  return [img.rgba[o]!, img.rgba[o + 1]!, img.rgba[o + 2]!];
};
/** A sketch point's pixel by the reply's region and scale (the inverse of pixel_to_sketch). */
const pixelOf = (r: SketchPictureResult, p: readonly [number, number]) => [(p[0] - r.region.min[0]) / r.mm_per_px - 0.5, (r.region.max[1] - p[1]) / r.mm_per_px - 0.5] as const;

describe("sketch.picture", () => {
  // Value: protects=the scale and the pixel formula an agent converts with; fails_when=the y axis is not flipped, the
  // region is not grown to whole pixels from its top-left, or a label's pixel is off; why_new=V5 builds the picture;
  // seam=none; no_claim=anti-aliasing of the lines.
  it("draws the open sketch at a fixed mm per pixel, its ids where the formula puts them", () => {
    const { ops } = design();
    const r = picture(ops, { layers: ["sketch", "ids"], size: 800 });
    expect(r.width).toBe(800);
    // The default region: the sketch and the canvas (0..80 × 0..40) with a 5% margin, 88 mm across 800 pixels.
    expect(r.mm_per_px).toBeCloseTo(0.11, 12);
    expect(r.region.min[0]).toBeCloseTo(-4, 9);
    expect(r.region.max[1]).toBeCloseTo(44, 9);
    expect(r.height).toBe(Math.ceil(48 / 0.11));
    expect(r.pixel_to_sketch).toBe("x = -4 + (px + 0.5) * 0.11, y = 44 - (py + 0.5) * 0.11 (px right, py down from the top-left pixel)");
    expect(r.grid).toBeNull();
    const p3 = r.labelled!.find((l) => l.label === "p3")!;
    const want = pixelOf(r, [60, 30]);
    expect(Math.abs(p3.pixel[0] - want[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(p3.pixel[1] - want[1])).toBeLessThanOrEqual(1);
    // The point is drawn there, dark on paper.
    expect(Math.max(...rgbAt(r, want))).toBeLessThan(120);
    expect(r.labelled!.map((l) => l.label)).toEqual(expect.arrayContaining(["l1", "l2", "l3", "l4", "c1", "p1", "p2", "p3", "p4"]));
    expect(r.canvases).toEqual([{ canvas: expect.any(String), name: "Canvas1", drawn: "the image layer is off" }]);
  });

  // Value: protects=the reference image at full opacity, where the canvas lies; fails_when=the canvas is drawn at its
  // opacity, mirrored, or off by its centre; why_new=V5 (the image layer); seam=none; no_claim=JPEG canvases (the same
  // decoder as compare_picture).
  it("shows a canvas on the plane at full opacity, and says why others are left out", () => {
    const { ops, canvas } = design();
    must(ops.execute("sketch.finish", {}, meta(ops, "done")));
    const sk = ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId;
    const r = picture(ops, { sketch: sk, layers: ["image"], region: { min: [20, 0], max: [60, 40] }, mm_per_px: 0.5 });
    expect([r.width, r.height]).toEqual([80, 80]);
    expect(r.canvases).toEqual([{ canvas, name: "Canvas1" }]);
    expect(rgbAt(r, pixelOf(r, [40, 20]))).toEqual([...RED]);
    expect(rgbAt(r, pixelOf(r, [22, 38]))).toEqual([240, 230, 200]);

    must(ops.execute("canvas.insert", { path: ops.getState().canvases[0]!.asset, plane: "XZ", width: 10, name: "Side" }, meta(ops, "a side view")));
    must(ops.execute("canvas.edit", { canvas, visible: false }, meta(ops, "hide it")));
    const hidden = picture(ops, { sketch: sk, layers: ["image"], region: { min: [20, 0], max: [60, 40] }, mm_per_px: 0.5 });
    expect(hidden.canvases).toEqual([
      { canvas, name: "Canvas1", drawn: "hidden" },
      { canvas: expect.any(String), name: "Side", drawn: "on another plane" },
    ]);
    expect(rgbAt(hidden, pixelOf(hidden, [40, 20]))).toEqual([250, 250, 248]);
  });

  // Value: protects=the grid's steps and refusals for pictures too large or ambiguous; fails_when=a 10 000 px picture is
  // drawn, mm_per_px and size both pass, or a region upside down passes; why_new=V5; seam=none; no_claim=none.
  it("picks grid steps, and refuses what it cannot draw", () => {
    expect(gridSteps(0.11)).toEqual({ major: 10, minor: 2 });
    expect(gridSteps(1)).toEqual({ major: 100, minor: 20 });
    expect(gridSteps(0.03)).toEqual({ major: 5, minor: 1 });
    expect(gridSteps(0.02).major).toBeCloseTo(2, 12);
    expect(gridSteps(0.02).minor).toBeCloseTo(0.5, 12);
    const { ops } = design();
    expect(picture(ops, {}).grid).toEqual({ major: 10, minor: 2 });
    expect(refused(ops.read("sketch.picture", { mm_per_px: 0.01 }), "BadParams")).toMatchObject({ context: { pointer: "/mm_per_px" } });
    expect(refused(ops.read("sketch.picture", { mm_per_px: 1, size: 100 }), "BadParams")).toMatchObject({ context: { pointer: "/size" } });
    expect(refused(ops.read("sketch.picture", { region: { min: [10, 0], max: [0, 10] } }), "BadParams")).toMatchObject({ context: { pointer: "/region" } });
    expect(refused(ops.read("sketch.picture", { layers: ["shading"] }), "BadParams").context).toMatchObject({ pointer: "/layers/0" });
    must(ops.execute("sketch.finish", {}, meta(ops, "done")));
    // No sketch open and none named.
    refused(ops.read("sketch.picture", {}), "UnresolvedReference");
  });
});
