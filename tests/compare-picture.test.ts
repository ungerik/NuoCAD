// inspect.silhouette and inspect.compare_picture (docs/plans/2026-12-18-agent-views.md, V5), against upstream's
// compare_picture_tests.rs and silhouette_tests.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e: synthetic reference pictures drawn in code, put into
// the design's assets (NuoCAD's core reads no files) and named by their asset, or by a canvas showing them. Upstream's
// two JPEG-only cases (a JPEG reference, a light JPEG's blurred outline) are left out: NuoCAD has no JPEG encoder to
// draw them with; the EXIF case is a PNG with an eXIf chunk, which the same orientation reader reads.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { decodeReference, MAX_REFERENCE_BYTES } from "../src/ops/comparePicture.js";
import { inspectComparePicture, type ComparedPicture } from "../src/ops/commands/inspect.compare_picture.js";
import type { SilhouetteResult } from "../src/ops/commands/inspect.silhouette.js";
import { decodeOwnPng } from "../src/project/png.js";
import { encodePng, paint, pngOf } from "./image-fixtures.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

type RGB = readonly [number, number, number];

/** Upstream box_body: a rectangle [0, 0]–[x1, y1] on XY extruded `z`; from the front it is x1 wide and z tall. */
function boxBody(name: string, x1: number, y1: number, z: number): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  box(ops, { p0: [0, 0], p1: [x1, y1], distance: z, name });
  return ops;
}

/** A PNG painted by `f`, put into the design's assets: its asset name. */
function asset(ops: PilotCadOps, w: number, h: number, f: (x: number, y: number) => RGB | readonly [number, number, number, number]): string {
  const bytes = encodePng(w, h, paint(w, h, (x, y) => {
    const c = f(x, y);
    return c.length === 4 ? c : [c[0], c[1], c[2], 255];
  }));
  return must(ops.addAsset(bytes)).asset;
}

/** Upstream rect_picture: a white rectangle x0..x1, y0..y1 on a grey backdrop. */
const rect = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number): RGB => (x >= x0 && x < x1 && y >= y0 && y < y1 ? [255, 255, 255] : [200, 200, 200]);

const compare = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.read("inspect.compare_picture", params)) as ComparedPicture;
const sides = (out: ComparedPicture) => [out.edges.top, out.edges.bottom, out.edges.left, out.edges.right];
const near = (v: number | null | undefined, want: number, tol: number) => v !== null && v !== undefined && Math.abs(v - want) <= tol;

describe("inspect.silhouette", () => {
  // Value: protects=the outline's frame, scale and run-length rows, the three things compare_picture builds on;
  // fails_when=the projection's axes flip, the scale drops the 4:1 width cap, or the rows run off by a pixel;
  // why_new=V5 ports inspect.silhouette; seam=none; no_claim=perspective outlines (the next test).
  it("frames a box from the front at the rows asked for", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const s = must(ops.read("inspect.silhouette", { view: "front", rows: 60 })) as SilhouetteResult;
    expect(s.height).toBe(60);
    expect(s.width).toBe(40);
    expect(s.mm_per_px).toBe(0.5);
    expect(s.box_mm).toEqual([[0, 0], [20, 30]]);
    expect(s.right).toEqual([1, 0, 0]);
    expect(s.up).toEqual([0, 0, 1]);
    expect(s.projection).toBe("parallel");
    expect(s.bodies).toBe(1);
    expect(s.mask).toHaveLength(60);
    expect(s.mask.every((row) => row.length === 1 && row[0]![0] === 0 && row[0]![1] === 40)).toBe(true);
    // From the top the 20 x 10 footprint; upstream's view names in any case.
    const top = must(ops.read("inspect.silhouette", { view: "TOP", rows: 20 })) as SilhouetteResult;
    expect([top.width, top.height]).toEqual([40, 20]);
  });

  // Value: protects=the camera in degrees (NuoCAD's) and a perspective outline; fails_when=degrees are read as radians
  // or the perspective scale is dropped; why_new=the departure from upstream's radians; seam=none; no_claim=none.
  it("takes a camera in degrees, parallel or in perspective", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const front = must(ops.read("inspect.silhouette", { view: "front" })) as SilhouetteResult;
    const same = must(ops.read("inspect.silhouette", { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 200 } })) as SilhouetteResult;
    expect(same.width).toBe(front.width);
    expect(same.box_mm).toEqual(front.box_mm);
    const side = must(ops.read("inspect.silhouette", { camera: { target: [0, 0, 0], yaw: 90, pitch: 0, distance: 200 }, rows: 30 })) as SilhouetteResult;
    expect(side.box_mm[1]![0] - side.box_mm[0]![0]).toBeCloseTo(10, 6);
    const persp = must(ops.read("inspect.silhouette", { camera: { target: [10, 5, 15], yaw: 0, pitch: 0, distance: 100, fov: 30 } })) as SilhouetteResult;
    expect(persp.projection).toBe("perspective");
    // The near face (y 0) is larger than the parallel outline's 20 mm: 100 / (100 - 5) of it.
    expect(persp.box_mm[1]![0] - persp.box_mm[0]![0]).toBeCloseTo((20 * 100) / 95, 3);
  });

  // Value: protects=upstream's refusals and clamps; fails_when=view and camera together pass, an unknown body or an
  // eye inside the model answers, or rows out of range is refused instead of clamped; why_new=V5; seam=none;
  // no_claim=param_warnings (not ported).
  it("refuses what upstream refuses and clamps the rows", () => {
    const ops = boxBody("Plate", 40, 30, 10);
    expect(refused(ops.read("inspect.silhouette", { view: "front", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 5 } }), "BadParams").what).toContain("not both");
    expect(refused(ops.read("inspect.silhouette", { view: "sideways" }), "BadParams").context["pointer"]).toBe("/view");
    expect(refused(ops.read("inspect.silhouette", { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 0 } }), "BadParams").what).toContain("positive distance");
    // Upstream #34653: an angle out of range is named, not the distance.
    for (const fov of [-1, 180, 400]) expect(refused(ops.read("inspect.silhouette", { camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 200, fov } }), "BadParams").what).toContain("camera `fov` must be a number from 0 up to, but not including, 180 degrees");
    expect(refused(ops.read("inspect.silhouette", { bodies: "Nope" }), "UnresolvedReference")).toMatchObject({
      what: expect.stringContaining('"Nope" names no body'),
      context: { ref: "Nope", candidates: ["Plate"] },
    });
    expect(refused(ops.read("inspect.silhouette", { bodies: [] }), "BadParams").what).toContain("nothing visible");
    expect(refused(ops.read("inspect.silhouette", { camera: { target: [20, 15, 5], yaw: 0, pitch: 0, distance: 1, fov: 40 } }), "BadParams").what).toContain("behind the camera");
    expect((must(ops.read("inspect.silhouette", { rows: 0 })) as SilhouetteResult).height).toBe(16);
    expect((must(ops.read("inspect.silhouette", { rows: 5000 })) as SilhouetteResult).height).toBe(1024);
    expect((must(ops.read("inspect.silhouette", { bodies: "Plate", view: "Home" })) as SilhouetteResult).bodies).toBe(1);
  });
});

describe("inspect.compare_picture", () => {
  // Value: protects=a matching picture scores high with flat edges, and the overlay comes only when asked, as a PNG in
  // images; fails_when=the fit, the slide or the stations drift, or the overlay leaks into a plain reply;
  // why_new=upstream a_matching_picture_scores_high_with_flat_edges; seam=none; no_claim=none.
  it("scores a matching picture high with flat edges", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const ref = asset(ops, 200, 280, rect(20, 20, 180, 260));
    const out = compare(ops, { reference: ref, view: "front" });
    expect(out.overlap).toBeGreaterThan(0.95);
    for (const side of sides(out)) for (const e of side) expect(near(e, 0, 0.6)).toBe(true);
    expect(out.images).toBeUndefined();
    expect(out.picture).toEqual({ width: 160, height: 240, source: ref });
    const shown = compare(ops, { reference: ref, view: "front", overlay: true });
    expect(shown.images).toHaveLength(1);
    const png = decodeOwnPng(Uint8Array.from(Buffer.from(shown.images![0]!.data, "base64")));
    // The picture's 160 x 240 part with the 8 px margin on each side.
    expect([png.width, png.height]).toEqual([176, 256]);
  });

  // Value: protects=a step in one edge shows up in mm at the stations over it; fails_when=the stations or the mm per
  // pixel are off; why_new=upstream a_step_in_the_bottom_edge_shows_up_in_mm; seam=none; no_claim=none.
  it("shows a step in the bottom edge in mm", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const aligned = compare(ops, { reference: asset(ops, 200, 280, rect(20, 20, 180, 260)), view: "front" });
    const stepped = compare(ops, {
      reference: asset(ops, 200, 280, (x, y) => (x >= 20 && x < 180 && y >= 20 && y < (x >= 100 ? 225 : 260) ? [255, 255, 255] : [200, 200, 200])),
      view: "front",
    });
    for (const e of aligned.edges.bottom) expect(near(e, 0, 0.6)).toBe(true);
    stepped.edges.bottom.slice(0, 4).forEach((e) => expect(near(e, 0, 0.6)).toBe(true));
    stepped.edges.bottom.slice(4).forEach((e) => expect(near(e, 4.375, 0.6)).toBe(true));
    expect(stepped.overlap).toBeLessThan(aligned.overlap);
  });

  // Value: protects=upstream #1486's pinned example: overlap 0.865 and the upright 10 mm short; fails_when=the XZ
  // plane's orientation, the height rows or the slide differ from upstream's; why_new=upstream
  // the_issue_bracket_pins_overlap_and_the_short_upright; seam=none; no_claim=none.
  it("pins the issue's bracket: overlap 0.865, the upright 10 mm short", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XZ", name: "Profile" }, meta(ops, "the profile")));
    must(ops.sketch.line({ points: [[0, 0], [40, 0], [40, 6], [6, 6], [6, 30], [0, 30]], closed: true }, meta(ops, "the L")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, direction: "negative", name: "Bracket" }, meta(ops, "the bracket")));
    const ref = asset(ops, 840, 840, (x, y) => ((x >= 20 && x < 820 && y >= 20 && y < 140) || (x >= 20 && x < 140 && y >= 20 && y < 820) ? [255, 255, 255] : [200, 200, 200]));
    const out = compare(ops, { reference: ref, view: "front", rows: 480, overlay: false });
    expect(Math.abs(out.overlap - 0.865)).toBeLessThanOrEqual(0.01);
    const [top, bottom, left, right] = sides(out);
    expect(near(bottom![0], -10, 0.2)).toBe(true);
    for (let i = 1; i < 9; i++) expect(near(bottom![i], 0, 0.1)).toBe(true);
    for (let i = 0; i < 9; i++) {
      expect(near(top![i], 0, 0.1)).toBe(true);
      for (const side of [left!, right!]) if (side[i] !== null) expect(Math.abs(side[i]!)).toBeLessThanOrEqual(0.1);
    }
  });

  // Value: protects=the border flood: a gradient backdrop, a part touching the border, a studio backdrop (the strict
  // retry) and a transparent one; fails_when=any of upstream's background rules is lost; why_new=upstream
  // a_gradient_backdrop_still_separates_from_the_part and ordinary_pictures_keep_their_part; seam=none; no_claim=JPEG.
  it("finds the part on gradient, studio, border-touching and transparent backdrops", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const gradient = asset(ops, 200, 300, (x, y) => (x >= 20 && x < 180 && y >= 20 && y < 280 ? [255, 255, 255] : [200 + Math.floor(y / 30), 200, 200]));
    expect(compare(ops, { reference: gradient, view: "front" }).overlap).toBeGreaterThan(0.9);
    expect(compare(ops, { reference: asset(ops, 200, 280, rect(0, 20, 160, 260)), view: "front" }).overlap).toBeGreaterThan(0.95);
    const studio = asset(ops, 200, 280, (x, y) => (x >= 20 && x < 180 && y >= 20 && y < 260 ? [255, 255, 255] : [245, 245, 245]));
    expect(compare(ops, { reference: studio, view: "front" }).overlap).toBeGreaterThan(0.95);
    const alpha = asset(ops, 200, 280, (x, y) => (x >= 20 && x < 180 && y >= 20 && y < 260 ? [90, 90, 90, 255] : [0, 0, 0, 0]));
    expect(compare(ops, { reference: alpha, view: "front" }).overlap).toBeGreaterThan(0.95);
  });

  // Value: protects=crops in fractions and pixels, their refusals, and part_fills_crop; fails_when=a crop's units or
  // bounds differ from upstream's; why_new=upstream crop_takes_one_part_off_the_board, crop_px_has_explicit_units,
  // a_tight_crop_can_declare_the_box_is_the_part; seam=none; no_claim=none.
  it("crops one part off a board, in pixels or fractions, or declares the box the part", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const two = asset(ops, 400, 300, (x, y) => {
      const left = x >= 20 && x < 180 && y >= 20 && y < 260;
      const right = x >= 210 && x < 390 && y >= 5 && y < 295 && !(x >= 300 && x < 390 && y >= 100 && y < 200);
      return left || right ? [255, 255, 255] : [200, 200, 200];
    });
    const cropped = compare(ops, { reference: two, view: "front", crop_fraction: [0, 0, 0.5, 1] });
    expect(cropped.picture.width).toBe(160);
    expect(cropped.overlap).toBeGreaterThan(0.95);
    expect(compare(ops, { reference: two, view: "front" }).overlap).toBeLessThan(cropped.overlap);

    const px = asset(ops, 200, 280, rect(20, 20, 180, 260));
    expect(compare(ops, { reference: px, view: "front", crop_px: [10, 10, 180, 260] }).overlap).toBeGreaterThan(0.95);
    const dot = asset(ops, 200, 280, rect(100, 100, 101, 101));
    expect(refused(ops.read("inspect.compare_picture", { reference: dot, crop_px: [0, 0, 1, 1] }), "BadParams").what).toContain("no part found");
    expect(refused(ops.read("inspect.compare_picture", { reference: px, crop_px: [0, 0, 10, 10], crop_fraction: [0, 0, 0.1, 0.1] }), "BadParams").what).toContain("not both");
    expect(refused(ops.read("inspect.compare_picture", { reference: px, crop_fraction: [0, 0, 1.5, 1] }), "BadParams").what).toContain("0..1");

    const tightOps = boxBody("Box", 17, 10, 20);
    const tight = asset(tightOps, 100, 100, (x) => (x < 85 ? [255, 255, 255] : [200, 200, 200]));
    expect(compare(tightOps, { reference: tight, view: "front", overlay: false }).overlap).toBeLessThan(0.5);
    const declared = compare(tightOps, { reference: tight, view: "front", crop_px: [0, 0, 85, 100], part_fills_crop: true, overlay: false });
    expect(declared.overlap).toBeGreaterThan(0.95);
    expect(Math.abs(declared.mm_per_px.x - 0.2)).toBeLessThan(0.01);
    const tiny = asset(tightOps, 4, 4, () => [255, 255, 255]);
    expect(refused(tightOps.read("inspect.compare_picture", { reference: tiny, part_fills_crop: true, crop_px: [0, 0, 1, 1] }), "BadParams").what).toContain("2 x 2");
  });

  // Value: protects=one uniform scale: fit both never stretches, width is the default, a short picture splits the
  // overhang; fails_when=the axes are scaled apart again; why_new=upstream fit_both_never_stretches_the_axes_apart and
  // fit_width_keeps_the_models_aspect; seam=none; no_claim=none.
  it("fits by one uniform scale", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const square = asset(ops, 220, 220, rect(10, 10, 210, 210));
    const both = compare(ops, { reference: square, view: "front", fit: "both", overlay: false });
    expect(Math.abs(both.overlap - 200 / 300)).toBeLessThan(0.02);
    expect(Math.abs(both.aspect_mismatch - 1.5)).toBeLessThan(0.01);
    const plain = compare(ops, { reference: square, view: "front", overlay: false });
    expect(plain.overlap).toBe(both.overlap);
    expect(plain.edges).toEqual(both.edges);

    const short = compare(ops, { reference: asset(ops, 200, 220, rect(20, 20, 180, 180)), view: "front", fit: "width" });
    expect(Math.abs(short.overlap - 160 / 240)).toBeLessThan(0.05);
    for (let i = 0; i < 9; i++) {
      const b = short.edges.bottom[i]!, t = short.edges.top[i]!;
      expect(b).toBeGreaterThanOrEqual(0);
      expect(t).toBeGreaterThanOrEqual(0);
      expect(Math.abs(b + t - 10)).toBeLessThan(0.6);
    }
  });

  // Value: protects=the fitted model takes the grid cap, so a sliver runs; fails_when=the model mask is sized by width
  // alone (half a million rows); why_new=upstream a_narrow_model_fits_the_grid_not_the_memory; seam=none; no_claim=none.
  it("fits a narrow model into the grid, not the memory", () => {
    const ops = boxBody("Sliver", 2, 1, 1000);
    expect(compare(ops, { reference: asset(ops, 1030, 1010, rect(3, 5, 1027, 1005)), view: "front", overlay: false }).overlap).toBeLessThan(0.1);
  });

  // Value: protects=outline only: holes are filled on both sides, and the summary says so; fails_when=a hole counts on
  // one side only; why_new=upstream a_through_hole_counts_the_same_on_both_sides and
  // the_compare_is_outline_only_holes_are_not_compared; seam=none; no_claim=none.
  it("compares outlines only: holes are filled on both sides", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [200, 200], distance: 10, name: "Plate" });
    must(ops.sketch.create({ plane: "XY", name: "Hole" }, meta(ops, "the hole")));
    must(ops.sketch.rectangleTwoPoint({ p0: [50, 50], p1: [150, 150] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, operation: "cut" }, meta(ops, "through")));
    const holed = (x: number, y: number): RGB => (x >= 10 && x < 210 && y >= 10 && y < 210 && !(x >= 60 && x < 160 && y >= 60 && y < 160) ? [255, 255, 255] : [200, 200, 200]);
    const out = compare(ops, { reference: asset(ops, 220, 220, holed), view: "top", overlay: false });
    expect(out.overlap).toBeGreaterThan(0.98);
    for (const side of sides(out)) for (const e of side) expect(near(e, 0, 0.6)).toBe(true);

    const solid = boxBody("Plate", 200, 10, 200);
    expect(compare(solid, { reference: asset(solid, 220, 220, holed), view: "front", overlay: false }).overlap).toBeGreaterThan(0.98);
    expect(inspectComparePicture.summary).toContain("holes are not compared");
  });

  // Value: protects=hostile and empty references fail with upstream's reasons; fails_when=a non-image, a flat or a
  // transparent picture, or a reference that names nothing answers; why_new=upstream
  // hostile_and_empty_references_fail_cleanly; seam=none; no_claim=files (the core reads none).
  it("refuses hostile and empty references cleanly", () => {
    const ops = boxBody("Box", 20, 10, 30);
    expect(refused(ops.read("inspect.compare_picture", {}), "BadParams").context["pointer"]).toBe("/reference");
    const missingRef = refused(ops.read("inspect.compare_picture", { reference: "no-such-canvas" }), "BadParams");
    expect(missingRef.what).toContain("names a canvas");
    expect(missingRef.what).toContain("by the read tool");
    expect(missingRef.what).not.toContain("compare_picture tool");
    // Unclipped inputs: a long reference is clipped to 200 characters in both what and context.got.
    const longRef = "x".repeat(400);
    const longErr = refused(ops.read("inspect.compare_picture", { reference: longRef }), "BadParams");
    expect(longErr.what.length).toBeLessThan(400);
    expect(String(longErr.context["got"]).length).toBeLessThan(300);
    // MAX_REFERENCE_BYTES is enforced before decoding.
    expect(decodeReference(new Uint8Array(MAX_REFERENCE_BYTES + 1))).toMatchObject({ ok: false, what: expect.stringContaining("MiB limit") });
    expect(refused(ops.read("inspect.compare_picture", { reference: `assets/${"0".repeat(64)}.png` }), "BadParams").what).toContain("holds no image");
    expect(refused(ops.read("inspect.compare_picture", { reference: asset(ops, 64, 64, () => [200, 200, 200]) }), "BadParams").what).toContain("no part found");
    expect(refused(ops.read("inspect.compare_picture", { reference: asset(ops, 64, 64, () => [0, 0, 0, 0]) }), "BadParams").what).toContain("transparent");
    const ref = asset(ops, 200, 280, rect(20, 20, 180, 260));
    expect(refused(ops.read("inspect.compare_picture", { reference: ref, fit: "diagonal" }), "BadParams").context["pointer"]).toBe("/fit");
    expect(refused(ops.read("inspect.compare_picture", { reference: ref, overlay: "overlay.png" }), "BadParams").context["pointer"]).toBe("/overlay");
  });

  // Value: protects=alpha decides only when most of the border is see-through, and a faint part on a clear backdrop is
  // still the part; fails_when=one translucent pixel switches the read to alpha; why_new=upstream
  // one_translucent_pixel_does_not_switch_to_alpha; seam=none; no_claim=none.
  it("does not switch to alpha for one translucent pixel", () => {
    const ops = boxBody("Square", 4, 1, 4);
    const speck = asset(ops, 60, 60, (x, y) => {
      const c = x >= 10 && x < 50 && y >= 10 && y < 50 ? 255 : 128;
      return [c, c, c, x === 5 && y === 55 ? 254 : 255];
    });
    const out = compare(ops, { reference: speck, view: "front", overlay: false });
    expect(Math.abs(out.mm_per_px.x - 0.1)).toBeLessThan(0.01);
    expect(out.overlap).toBeGreaterThan(0.9);
    const faint = compare(ops, { reference: asset(ops, 60, 60, (x, y) => (x >= 10 && x < 50 && y >= 10 && y < 50 ? [255, 255, 255, 100] : [0, 0, 0, 0])), view: "front", overlay: false });
    expect(faint.overlap).toBeGreaterThan(0.9);
    expect(Math.abs(faint.mm_per_px.x - 0.1)).toBeLessThan(0.01);
  });

  // Value: protects=a picture stored turned (EXIF orientation 6) is measured as shown; fails_when=the orientation is not
  // applied to the reference; why_new=upstream an_exif_orientation_is_applied_to_the_reference (#19138), as a PNG's
  // eXIf; seam=none; no_claim=JPEG's APP1 (image-orientation.test.ts reads both).
  it("applies the reference's EXIF orientation", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const part = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) => (x >= x0 && x < x1 && y >= y0 && y < y1 ? [255, 255, 255, 255] as const : [200, 200, 200, 255] as const);
    const upright = must(ops.addAsset(encodePng(200, 280, paint(200, 280, part(20, 20, 180, 260))))).asset;
    // The same part stored a quarter turned, 280 wide and 200 tall, tagged 6 ("turn it a quarter clockwise").
    const stored = encodePng(280, 200, paint(280, 200, part(20, 20, 260, 180)));
    const tiff = Uint8Array.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
    const ihdrEnd = 8 + 12 + 13;
    const exif = pngOf([["eXIf", tiff]]).subarray(8);
    const tagged = new Uint8Array(stored.length + exif.length);
    tagged.set(stored.subarray(0, ihdrEnd));
    tagged.set(exif, ihdrEnd);
    tagged.set(stored.subarray(ihdrEnd), ihdrEnd + exif.length);
    const turned = must(ops.addAsset(tagged)).asset;
    const size = (ref: string) => compare(ops, { reference: ref, view: "front", overlay: false }).picture;
    expect(size(turned)).toEqual({ ...size(upright), source: turned });
    expect(size(upright).height).toBeGreaterThan(size(upright).width);
  });

  // Value: protects=a canvas names its image as reference, by id or name; fails_when=a canvas reference is not
  // resolved to its asset; why_new=NuoCAD's reference (no files in the core); seam=none; no_claim=a canvas's placement
  // (the compare is of the picture alone, as upstream's).
  it("takes a canvas, by its id or its name, as the reference", () => {
    const ops = boxBody("Box", 20, 10, 30);
    const ref = asset(ops, 200, 280, rect(20, 20, 180, 260));
    const inserted = must(ops.execute("canvas.insert", { path: ref, plane: "XZ", width: 25, name: "Concept" }, meta(ops, "the concept picture")));
    const byId = compare(ops, { reference: inserted.feature, view: "front" });
    expect(byId.overlap).toBeGreaterThan(0.95);
    expect(compare(ops, { reference: "Concept", view: "front" }).overlap).toBe(byId.overlap);
  });
});

describe("compare_picture through MCP", () => {
  // Value: protects=an agent's path to compare_picture: the read tool reads a reference file (nuocad-mcp), passes a
  // canvas name through, and shows the overlay as an image, not as base64 text; fails_when=the reference file reaches
  // the core as a path (refused as no asset or canvas), a canvas named "Plan" is read as a file, or the overlay stays
  // in the JSON; why_new=V5 (upstream's compare_picture tool, as the read tool here); seam=nuocadTools with
  // nodeImageReader over a temp directory; no_claim=the tab (the same read runs there).
  it("reads a reference file, keeps a canvas name, and sends the overlay as an image", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { loadCadRuntime } = await import("../src/lib/index.js");
    const { callTool, nuocadTools, toolContext } = await import("../src/lib/mcp.js");
    const { nodeImageReader } = await import("../src/lib/mcp-server.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-compare-"));
    try {
      fs.writeFileSync(path.join(dir, "front.png"), encodePng(176, 256, paint(176, 256, (x, y) => { const c = rect(48, 48, 128, 208)(x, y); return [c[0], c[1], c[2], 255]; })));
      const ctx = toolContext(await loadCadRuntime());
      const tools = nuocadTools({ images: nodeImageReader({ root: dir }) });
      const rev = ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
      const steps = [["sketch.create", { plane: "XY" }], ["sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 20] }], ["sketch.finish", {}], ["solid.extrude", { distance: 40, name: "Box" }]] as const;
      expect((await callTool(tools, "batch", { steps: steps.map(([id, params]) => ({ id, params })), intent: "a box", expected_revision: rev }, ctx)).isError).toBeFalsy();

      const r = await callTool(tools, "read", { id: "inspect.compare_picture", params: { reference: "front.png", overlay: true } }, ctx);
      expect(r.isError, r.text).toBeFalsy();
      const out = (r.structured as { value: unknown }).value as { overlap: number; picture: { width: number; height: number; source: string }; images: { mimeType: string; bytes: number }[] };
      expect(out.overlap).toBe(1);
      expect(out.picture.source).toMatch(/^assets\/[0-9a-f]{64}\.png$/);
      expect(out.images).toEqual([{ mimeType: "image/png", bytes: r.images![0]!.data.length }]);
      expect(r.images).toHaveLength(1);
      expect(decodeOwnPng(r.images![0]!.data)).toMatchObject({ width: out.picture.width + 16, height: out.picture.height + 16 });
      expect(r.text).not.toContain("iVBOR");

      // The read dropped its temporary asset from the runtime's AssetStore instead of leaking it.
      const reused = await callTool(tools, "read", { id: "inspect.compare_picture", params: { reference: out.picture.source } }, ctx);
      expect(reused.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("holds no image") } });

      // A name with no extension or slash is a canvas's: it reaches the command as it is, and is refused there.
      const named = await callTool(tools, "read", { id: "inspect.compare_picture", params: { reference: "Plan" } }, ctx);
      expect(named.structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/reference" } } });
      // A canvas named like a file is the canvas, not a file (none is in the folder by that name).
      const rev2 = ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
      const inserted = await callTool(tools, "execute", { id: "canvas.insert", params: { path: "front.png", plane: "XZ", width: 44, name: "plan.png" }, intent: "the picture as a canvas", expected_revision: rev2 }, ctx);
      expect(inserted.isError, inserted.text).toBeFalsy();
      const byCanvas = await callTool(tools, "read", { id: "inspect.compare_picture", params: { reference: "plan.png" } }, ctx);
      expect((byCanvas.structured as { value: { overlap: number; picture: { source: string } } }).value).toMatchObject({ overlap: 1, picture: { source: "plan.png" } });
      // A file the reader refuses is refused at the reference.
      expect((await callTool(tools, "read", { id: "inspect.compare_picture", params: { reference: "missing.png" } }, ctx)).structured).toMatchObject({ error: { what: expect.stringContaining("no such file"), context: { pointer: "/params/reference" } } });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
