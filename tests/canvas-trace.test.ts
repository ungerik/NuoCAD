// The canvas tracer, plan scans P5 (docs/plans/2026-12-13-plan-scans.md): canvas.to_sketch, ported from solidcraft
// crates/engine/src/cmd/canvas_sketch.rs at 54dafd856a4ca349dfce7ece7446447405a3a761. The first eleven cases are
// upstream's tests (names cited), called through PilotCadOps as an agent would, with upstream's pictures, values and
// tolerances (3 % on the whole picture's areas, 5 % on a picked region's). Then NuoCAD's own: the step's record (a replay
// and a reload never trace again), undo, amend and retract, an anchored canvas, the tracer's limits and its numbers
// against upstream's run (an oracle built from upstream's code with the image crate 0.25.10; values below).

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { loadTraceImage, sharedTolerance, tracePicture, traceRefusal } from "../src/ops/canvasTrace.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { agentCall } from "./agent-call.js";
import { encodePng, paint, picture, shapes } from "./image-fixtures.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function fresh(): PilotCadOps {
  return new PilotCadOps(kernel, solver);
}

const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => agentCall(ops, id, params, meta(ops, id)) as ReturnType<PilotCadOps["execute"]>;
const trace = (ops: PilotCadOps, params: Record<string, unknown>): OpResult => must(run(ops, "canvas.to_sketch", params));

/** A design with `bytes` as canvas "Pic": XY, 100 mm wide, centred at [10, 5] (half a millimetre a pixel). */
function placed(bytes: Uint8Array = shapes()): PilotCadOps {
  const ops = fresh();
  const path = must(ops.addAsset(bytes)).asset;
  must(run(ops, "canvas.insert", { path, plane: "XY", width: 100, center: [10, 5], name: "Pic" }));
  return ops;
}

/** Upstream at(): where image pixel (x, y) of the picture lies on the plane for the canvas placed above. */
const at = (x: number, y: number): [number, number] => [10 + x * 0.5 - 50, 5 + 25 - y * 0.5];

/** The areas of the profiles of the sketch a trace made, smallest first (upstream areas()). */
function areas(ops: PilotCadOps, r: OpResult): number[] {
  const inspected = must(ops.read("sketch.inspect", { sketch: r.sketch })) as { profiles: { area_mm2: number }[] };
  return inspected.profiles.map((p) => p.area_mm2).sort((a, b) => a - b);
}

const within = (a: number, want: number, rel: number) => Math.abs(a - want) < want * rel;
const counts = (r: OpResult) => [r.outlines, r.holes];
const DISC = Math.PI * 15 ** 2;

describe("canvas.to_sketch (upstream canvas_sketch.rs tests)", () => {
  // Value: protects=a picture becomes a sketch lying on it, in one undo step; fails_when=the threshold, the outlines'
  // nesting, the pixel-to-plane map or the unit breaks; why_new=upstream's own case; seam=cadops.ts traceCanvas;
  // no_claim=the exact curves (the oracle case below).
  it("canvas_becomes_a_sketch_on_it", () => {
    const ops = placed(picture());
    const r = trace(ops, {});
    expect(counts(r)).toEqual([2, 1]);
    expect(r.name).toBe("Pic sketch");
    expect(ops.getState().activeSketch).toBeNull();
    // Ring (40, 15 px at 0.5 mm/px) and the 60 × 60 px square (30 × 30 mm).
    const a = areas(ops, r);
    const ring = Math.PI * (20 ** 2 - 7.5 ** 2);
    expect(a.some((x) => within(x, ring, 0.03)), `${a}`).toBe(true);
    expect(a.some((x) => within(x, 900, 0.03)), `${a}`).toBe(true);
    // One undo step removes it again.
    must(ops.undo(meta(ops, "undo")));
    expect(ops.sketches()).toHaveLength(0);
    expect(ops.getState().steps.filter((s) => s.status !== "retracted").map((s) => s.command)).toEqual(["canvas.insert"]);
    refused(run(ops, "canvas.to_sketch", { canvas: "nope" }), "BadParams");
  });

  it("a_picked_colour_region_is_traced_alone", () => {
    const ops = placed();
    // The red disc, both reds (tolerance 20): one loop, the blue square left out.
    const r = trace(ops, { at: at(75, 50), tolerance: 20 });
    expect(counts(r)).toEqual([1, 0]);
    const a = areas(ops, r);
    expect(a).toHaveLength(1);
    expect(within(a[0]!, DISC, 0.05), `${a} vs ${DISC}`).toBe(true);
    // The default tolerance reads the same.
    expect(counts(trace(ops, { at: at(75, 50) }))).toEqual([1, 0]);
    // The blue square alone.
    const sq = areas(ops, trace(ops, { at: at(150, 50) }));
    expect(sq.length === 1 && within(sq[0]!, 900, 0.05), `${sq}`).toBe(true);
  });

  it("several_picked_regions_are_traced_into_one_sketch", () => {
    const ops = placed();
    const r = trace(ops, { at: [at(75, 50), at(150, 50)] });
    expect(counts(r)).toEqual([2, 0]);
    const a = areas(ops, r);
    expect(a).toHaveLength(2);
    expect(within(a[0]!, DISC, 0.05) && within(a[1]!, 900, 0.05), `${a}`).toBe(true);
    // The same point twice, or a point in each shade of the disc, is still one region.
    expect(counts(trace(ops, { at: [at(75, 50), at(75, 50), at(50, 50)], tolerance: 0 }))).toEqual([1, 0]);
  });

  it("touching_picked_regions_make_one_outline", () => {
    const ops = placed();
    // At tolerance 0 the bright ring and the darker centre are two regions that touch: together one solid disc.
    const r = trace(ops, { at: [at(75, 50), at(50, 50)], tolerance: 0 });
    expect(counts(r)).toEqual([1, 0]);
    const a = areas(ops, r);
    expect(a.length === 1 && within(a[0]!, DISC, 0.05), `${a}`).toBe(true);
  });

  it("one_point_in_a_list_or_alone_reads_the_same", () => {
    const ops = placed();
    const p = at(150, 50);
    const alone = trace(ops, { at: p });
    const listed = trace(ops, { at: [p] });
    const object = trace(ops, { at: { x: p[0], y: p[1] } });
    expect(areas(ops, listed)).toEqual(areas(ops, alone));
    expect(areas(ops, object)).toEqual(areas(ops, alone));
  });

  it("tolerance_decides_whether_a_darker_shade_joins", () => {
    const ops = placed();
    // Tolerance 0: only the bright ring, with the darker centre a hole; 20: both shades, a solid disc.
    expect(counts(trace(ops, { at: at(75, 50), tolerance: 0 }))).toEqual([1, 1]);
    expect(counts(trace(ops, { at: at(75, 50), tolerance: 20 }))).toEqual([1, 0]);
  });

  it("picking_the_background_keeps_the_shapes_as_holes", () => {
    const ops = placed();
    expect(counts(trace(ops, { at: at(5, 5), tolerance: 5 }))).toEqual([1, 2]);
  });

  it("a_pick_that_selects_nothing_useful_is_refused", () => {
    const ops = placed();
    expect(refused(run(ops, "canvas.to_sketch", { at: [1000, 1000] }), "BadParams").what).toContain("outside the canvas image");
    // One bad point among good ones refuses the call.
    expect(refused(run(ops, "canvas.to_sketch", { at: [at(75, 50), [1000, 1000]] }), "BadParams").what).toContain("outside the canvas image");
    expect(refused(run(ops, "canvas.to_sketch", { at: at(75, 50), tolerance: 100 }), "BadParams").what).toContain("whole picture");
    // Nothing is added.
    expect(ops.sketches()).toHaveLength(0);
    expect(ops.getState().steps).toHaveLength(1);
  });

  it("without_a_pick_the_whole_picture_is_traced_as_before", () => {
    const ops = placed(picture());
    const plain = trace(ops, {});
    const nulls = trace(ops, { at: null, tolerance: null });
    for (const r of [plain, nulls]) expect(counts(r)).toEqual([2, 1]);
    expect(areas(ops, nulls)).toEqual(areas(ops, plain));
    // Each trace makes its own sketch, named after the canvas (upstream free_sketch_name).
    expect(nulls.name).toBe("Pic sketch (2)");
  });

  it("hostile_region_params_never_panic", () => {
    const ops = placed();
    const bad: Record<string, unknown>[] = [
      { at: "here" },
      { at: [1] },
      { at: { x: 1 } },
      { at: [] },
      { at: [[1, 2], "x"] },
      { at: [[1, 2], [3]] },
      { at: [[[1, 2]]] },
      { at: Array.from({ length: 65 }, () => [1, 2]) },
      { at: at(75, 50), tolerance: -1 },
      { at: at(75, 50), tolerance: 101 },
      { at: at(75, 50), tolerance: "high" },
      { tolerance: [1] },
    ];
    for (const p of bad) refused(run(ops, "canvas.to_sketch", p), "BadParams");
    // Out of the modelling range ([1e308, -1e308]) is refused by the params; the rest run or are refused, never throw.
    for (const p of [{ at: [1e308, -1e308] }, { at: [-1e-320, 1e-320] }, { at: [0, 0], tolerance: 0 }, { at: [-40, 30], tolerance: 1e-300 }]) {
      const r = run(ops, "canvas.to_sketch", p);
      expect(r.ok || r.error.code === "BadParams", JSON.stringify(p)).toBe(true);
    }
    expect(ops.getState().activeSketch).toBeNull();
  });

  // A PNG header declaring a 100 000 × 100 000 image (no pixel data) is refused from its declared size, before any
  // decoding. NuoCAD refuses inserting it already (canvas.ts MAX_CANVAS_PIXELS), so the tracer's own check is called.
  it("huge_declared_images_are_refused_before_decoding", () => {
    const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
    for (const v of [100_000, 100_000]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
    b.push(8, 6, 0, 0, 0, 0, 0, 0, 0);
    expect(traceRefusal(new Uint8Array(b))).toContain("40 megapixels");
    expect(traceRefusal(new TextEncoder().encode("<svg/>"))).toBe("only PNG and JPEG canvases can be traced");
    // Within the canvas cap but past the tracer's (8192 × 8192 is 67 megapixels): refused by the tracer, nothing added.
    const big = [...b];
    big.splice(16, 8, 0, 0, 0x20, 0, 0, 0, 0x20, 0);
    const ops = fresh();
    const path = must(ops.addAsset(new Uint8Array(big))).asset;
    must(run(ops, "canvas.insert", { path, width: 100 }));
    expect(refused(run(ops, "canvas.to_sketch", {}), "BadParams").what).toContain("40 megapixels");
    expect(ops.getState().steps).toHaveLength(1);
  });
});

describe("canvas.to_sketch's regions, resolution and keep_small_contours (upstream canvas_sketch.rs tests at 0d753a90)", () => {
  // Value: protects=each picked region floods with its own tolerance, into one sketch; fails_when=regions share one
  // tolerance or trace into several sketches; why_new=upstream's new `regions` (0d753a90); seam=canvasTrace.ts traceInk.
  it("regions_keep_independent_tolerances_and_share_one_sketch", () => {
    const ops = placed();
    const before = ops.sketches().length;
    const r1 = trace(ops, { regions: [{ at: at(75, 50), tolerance: 0 }, { at: at(150, 50), tolerance: 20 }] });
    expect(counts(r1)).toEqual([2, 1]);
    expect(ops.sketches()).toHaveLength(before + 1);
    const r2 = trace(ops, { regions: [{ at: at(75, 50), tolerance: 20 }, { at: at(150, 50), tolerance: 0 }] });
    expect(counts(r2)).toEqual([2, 0]);
    const legacy = trace(ops, { at: [at(75, 50), at(150, 50)], tolerance: 20 });
    expect(areas(ops, r2)).toEqual(areas(ops, legacy));
  });

  it("equal_region_tolerances_keep_legacy_geometry_and_saved_sketches", () => {
    const ops = placed();
    const legacy = trace(ops, { at: [at(75, 50), at(150, 50)], tolerance: 20 });
    const oldAreas = areas(ops, legacy);
    const independent = trace(ops, { regions: [{ at: at(75, 50), tolerance: 20 }, { at: at(150, 50), tolerance: 20 }] });
    expect([independent.curves, independent.outlines, independent.holes]).toEqual([legacy.curves, legacy.outlines, legacy.holes]);
    expect(areas(ops, independent)).toEqual(oldAreas);
    // A fresh replay of the log, without the picture, builds both sketches as they were; the step records `regions`.
    const entries = ops.entries().map((x) => x.entry);
    const step = entries.filter((e) => e.kind === "op" && e.command === "canvas.to_sketch").at(-1);
    expect(step && step.kind === "op" && step.params["regions"]).toEqual([{ at: at(75, 50), tolerance: 20 }, { at: at(150, 50), tolerance: 20 }]);
    const again = PilotCadOps.fromEntries(kernel, solver, entries);
    expect(areas(again, legacy)).toEqual(oldAreas);
    expect(areas(again, independent)).toEqual(areas(ops, independent));
  });

  it("small_contour_retention_is_opt_in_for_explicit_regions", () => {
    // A 100 px square with a 5 px hole, and a 5 px square apart: below upstream's minimum area (0.0004 of the picture).
    const png = encodePng(512, 256, paint(512, 256, (x, y) => ((x >= 50 && x < 150 && y >= 50 && y < 150 && !(x >= 90 && x < 95 && y >= 90 && y < 95)) || (x >= 300 && x < 305 && y >= 50 && y < 55) ? [0, 0, 0, 255] : [255, 255, 255, 255])));
    const regions = [{ at: [-176, 48], tolerance: 0 }, { at: [46, 76], tolerance: 0 }];
    const runOn = (params: Record<string, unknown>) => {
      const ops = fresh();
      const path = must(ops.addAsset(png)).asset;
      must(run(ops, "canvas.insert", { path, plane: "XY", width: 512 }));
      const r = trace(ops, params);
      return { counts: counts(r), curves: r.curves, areas: areas(ops, r) };
    };
    const legacy = runOn({ at: [[-176, 48], [46, 76]], tolerance: 0 });
    const omitted = runOn({ regions });
    const disabled = runOn({ regions, keep_small_contours: false });
    const enabled = runOn({ regions, keep_small_contours: true });
    expect(legacy.counts).toEqual([1, 0]);
    expect(omitted).toEqual(legacy);
    expect(disabled).toEqual(omitted);
    expect(enabled.counts).toEqual([2, 1]);
  });

  // Upstream requested_resolution_preserves_source_pixels_without_upscaling, through loadTraceImage (upstream's
  // PreparedTrace::with_resolution reads the picture as load does) and the params check.
  it("requested_resolution_preserves_source_pixels_without_upscaling", () => {
    const png = encodePng(1280, 640, paint(1280, 640, () => [20, 40, 60, 255]));
    for (const [resolution, dims] of [[512, [512, 256]], [1024, [1024, 512]], [2048, [1280, 640]], [40_000_000, [1280, 640]]] as const) {
      const img = loadTraceImage(png, resolution)!;
      expect([img.w, img.h]).toEqual(dims);
    }
    // The default is 512 (upstream prepared_preview_keeps_the_512_pixel_limit).
    const wide = loadTraceImage(encodePng(1024, 256, paint(1024, 256, () => [20, 40, 60, 255])))!;
    expect([wide.w, wide.h]).toEqual([512, 128]);
    const ops = placed();
    for (const value of [0, -1, 1.5, 40_000_001, "1024"]) refused(run(ops, "canvas.to_sketch", { resolution: value }), "BadParams");
    expect(counts(trace(ops, { resolution: null }))).toEqual(counts(trace(ops, {})));
    // A finer working picture traces the same shapes.
    const fine = trace(ops, { at: at(150, 50), resolution: 1024 });
    expect(areas(ops, fine).every((a) => within(a, 900, 0.05)), `${areas(ops, fine)}`).toBe(true);
  });

  it("independent_regions_keep_legacy_defaults_and_refuse_mixed_forms", () => {
    const ops = placed();
    const legacy = trace(ops, { at: [at(75, 50), at(150, 50)] });
    const independent = trace(ops, { regions: [{ at: at(75, 50), tolerance: 20 }, { at: at(150, 50), tolerance: 20 }] });
    expect(areas(ops, independent)).toEqual(areas(ops, legacy));
    expect(counts(trace(ops, { regions: null }))).toEqual(counts(trace(ops, {})));
    const one = { at: [1, 2], tolerance: 20 };
    for (const p of [
      { regions: [] },
      { regions: Array.from({ length: 65 }, () => one) },
      { regions: [{ at: [1, 2] }] },
      { regions: [{ at: [1], tolerance: 20 }] },
      { regions: [{ at: [1, 2], tolerance: -1 }] },
      { regions: [{ at: [1, 2], tolerance: 101 }] },
      { regions: [{ at: [1, 2], tolerance: "high" }] },
      { regions: [one], at: [1, 2] },
      { regions: [one], tolerance: 20 },
      { regions: [{ ...one, extra: 1 }] },
      { regions: "here" },
      { keep_small_contours: true },
      { at: [1, 2], keep_small_contours: true },
      { regions: [one], keep_small_contours: "yes" },
    ]) {
      refused(run(ops, "canvas.to_sketch", p), "BadParams");
    }
    // A region off the picture is refused as an `at` off it is.
    expect(refused(run(ops, "canvas.to_sketch", { regions: [{ at: [1000, 1000], tolerance: 0 }] }), "BadParams").what).toContain("outside the canvas image");
  });
});

describe("canvas.to_sketch in NuoCAD's log", () => {
  // Value: protects=a traced sketch replays from its record, never from the picture; fails_when=the decision is not
  // recorded, the trial's record leaks into the log, or replay re-traces; why_new=NuoCAD's append-only log; seam=replay.ts
  // sketchEdit; no_claim=the tracer's numbers.
  it("records what it traced: a fresh replay without the image builds the same sketch", () => {
    const ops = placed(picture());
    const r = trace(ops, {});
    const entries = ops.entries().map((x) => x.entry);
    const step = entries.find((e) => e.kind === "op" && e.command === "canvas.to_sketch");
    expect(step && step.kind === "op" && step.params).toEqual({ canvas: entries[0]!.kind === "op" ? ops.getState().steps[0]!.stepId : "", sketch: r.sketch });
    // The record is the sketch decision only: the tracer's curves are not kept beside it.
    expect(step && step.kind === "op" && Object.keys(step.decided ?? {})).toEqual(["sketch"]);
    // No assets: the replay never reads the picture.
    const again = PilotCadOps.fromEntries(kernel, solver, entries);
    expect(again.sketches()).toEqual(ops.sketches());
    expect(areas(again, r)).toEqual(areas(ops, r));
  });

  it("saves and opens again through the runtime; a file without its image opens to the same sketch", () => {
    const rt = new CadRuntime(kernel, solver);
    const added = rt.handle({ kind: "asset.add", bytes: picture() });
    const path = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
    const m = (id: string, params: Record<string, unknown>, rev: number) => rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id, params }, intent: id, expectedRevision: rev } });
    expect(m("canvas.insert", { path, width: 100, center: [10, 5], name: "Pic" }, 0)).toMatchObject({ kind: "mutated", ok: true });
    const traced = m("canvas.to_sketch", {}, 1);
    expect(traced).toMatchObject({ kind: "mutated", ok: true });
    const sketches = traced.kind === "mutated" && traced.ok ? traced.snapshot.sketches : [];
    expect(sketches).toHaveLength(1);
    const saved = rt.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    for (const assets of [saved.assets, undefined]) {
      const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log: saved.log, ...(assets ? { assets } : {}) });
      expect(opened).toMatchObject({ kind: "opened", ok: true });
      expect(opened.kind === "opened" && opened.ok && opened.snapshot.sketches).toEqual(sketches);
    }
  });

  it("is one step that is not amended; retracting it empties its sketch, and canvas changes leave the sketch alone", () => {
    const ops = placed(picture());
    const r = trace(ops, { name: "Outline" });
    expect(r.name).toBe("Outline");
    const before = ops.sketches()[0]!;
    const stepId = ops.getState().steps.find((s) => s.command === "canvas.to_sketch")!.stepId;
    expect(refused(ops.amend(stepId, { tolerance: 5 }, meta(ops, "again")), "BadParams").what).toContain("trace again");
    // Moving the canvas later does not move what was traced (upstream: the curves are the sketch's).
    must(run(ops, "canvas.edit", { canvas: "Pic", center: [50, 50] }));
    expect(ops.sketches()[0]!.points).toEqual(before.points);
    must(ops.retract(stepId, meta(ops, "take the curves back")));
    expect(ops.sketches()[0]!.curves).toHaveLength(0);
  });

  it("refuses while a sketch is being edited, a design with no canvas, a sent `sketch` and an unknown key", () => {
    const empty = fresh();
    expect(refused(run(empty, "canvas.to_sketch", {}), "BadParams").what).toContain("the design has no canvas");
    const ops = placed(picture());
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    expect(refused(run(ops, "canvas.to_sketch", {}), "BadParams").what).toContain("finish the sketch being edited first");
    must(ops.sketch.finish({}, meta(ops, "done")));
    refused(run(ops, "canvas.to_sketch", { sketch: "s1" }), "BadParams");
    refused(run(ops, "canvas.to_sketch", { colour: "red" }), "BadParams");
    refused(run(ops, "canvas.to_sketch", { name: "  " }), "BadParams");
  });

  it("traces an anchored canvas where its frame shows it, into the anchor sketch's plane", () => {
    const ops = placed(picture());
    const framed = must(run(ops, "canvas.frame_sketch", { canvas: "Pic" }));
    const plain = placed(picture());
    const a = areas(ops, trace(ops, {}));
    // Anchored at its own corners: the same picture in the same place, so the same areas.
    expect(a).toEqual(areas(plain, trace(plain, {})).map((x) => expect.closeTo(x, 6)) as unknown as number[]);
    void framed;
  });

  it("traces a picture in a batch, and the batch undoes as one", () => {
    const ops = placed(picture());
    const r = must(ops.batch([{ command: "canvas.to_sketch", params: {} }, { command: "canvas.to_sketch", params: { at: at(150, 50) } }], meta(ops, "two")));
    expect(r.batch).toHaveLength(2);
    expect(ops.sketches()).toHaveLength(2);
    must(ops.undo(meta(ops, "undo")));
    expect(ops.sketches()).toHaveLength(0);
  });
});

describe("the tracer against upstream's run (oracle: canvas_sketch.rs with the image crate 0.25.10)", () => {
  // Value: protects=the port's numbers, not only its counts; fails_when=a step of load, blur, Otsu, marching squares,
  // Douglas–Peucker, sharpening or the Bézier fit drifts; why_new=upstream's tests check counts and areas only;
  // seam=canvasTrace.ts; no_claim=decoders (image-decode.test.ts).
  it("traces upstream's pictures to the curves upstream makes", () => {
    const own = { kind: "own", center: [10, 5], width: 100, angle: 0, flip: false } as const;
    const sum = (cs: readonly (readonly number[])[]) => cs.reduce((s, c) => s + c.reduce((a, b) => a + b, 0), 0);
    const img = loadTraceImage(picture())!;
    expect([img.w, img.h]).toEqual([200, 100]);
    const t = tracePicture(img, own, null);
    if ("error" in t) throw new Error(t.error);
    // The oracle's run: 33 curves (16 lines, 17 cubics; 2 outlines, 1 hole), join 0.005 mm, these curves first and last,
    // and the sum of every coordinate. Matched to 1e-12 mm (measured: 7e-15).
    expect([t.curves.length, t.curves.filter((c) => c.length === 4).length, t.outlines, t.holes, t.join]).toEqual([33, 16, 2, 1, 0.005]);
    const close = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) < 1e-12);
    expect(close(t.curves[0]!, [-18.75, 24.333333333333332, -21.266603306320253, 24.277408815415104, -23.97005340626658, 23.27994659373342, -25.75, 21.5]), `${t.curves[0]}`).toBe(true);
    expect(close(t.curves.at(-1)!, [-11.75, 11.666666666666668, -17.25, 11.833333333333332]), `${t.curves.at(-1)}`).toBe(true);
    expect(Math.abs(sum(t.curves) - -382.2936923321615)).toBeLessThan(1e-9);
    // A picked region of upstream's shapes(): the bright ring at tolerance 0, with the darker centre a hole.
    const r = tracePicture(loadTraceImage(shapes())!, own, sharedTolerance([at(75, 50)], 0));
    if ("error" in r) throw new Error(r.error);
    expect([r.curves.length, r.outlines, r.holes]).toEqual([27, 1, 1]);
    expect(close(r.curves[0]!, [-18.25, 19.333333333333336, -20.684156282035534, 19.270919069691395, -23.28357546813949, 17.94386507711742, -24.75, 16])).toBe(true);
    expect(Math.abs(sum(r.curves) - -719.0477547306417)).toBeLessThan(1e-9);
  });

  it("refuses a picture with nothing on it, and one too small to hold an outline", () => {
    const blank = loadTraceImage(encodePng(40, 20, paint(40, 20, () => [255, 255, 255, 255])))!;
    expect(tracePicture(blank, { kind: "own", center: [0, 0], width: 40, angle: 0, flip: false }, null)).toEqual({ error: expect.stringContaining("no outline found in the image") });
    const dot = loadTraceImage(encodePng(40, 20, paint(40, 20, (x, y) => (x === 20 && y === 10 ? [0, 0, 0, 255] : [255, 255, 255, 255]))))!;
    expect(tracePicture(dot, { kind: "own", center: [0, 0], width: 40, angle: 0, flip: false }, sharedTolerance([[0.5, -0.5]], 0))).toEqual({ error: expect.stringContaining("no outline found for that region") });
  });
});

// Upstream #37722, its canvas_sketch.rs cases: a 100 mm wide canvas of a square picture.
describe("canvas.to_sketch of a picture with transparency", () => {
  type Rgba = readonly [number, number, number, number];
  const CLEAR: Rgba = [0, 0, 0, 0], WHITE: Rgba = [255, 255, 255, 255], BLACK: Rgba = [0, 0, 0, 255];
  const painted = (size: number, colour: (x: number, y: number) => Rgba): PilotCadOps => {
    const ops = fresh();
    const path = must(ops.addAsset(encodePng(size, size, paint(size, size, colour)))).asset;
    must(run(ops, "canvas.insert", { path, plane: "XY", width: 100 }));
    return ops;
  };
  const between = (v: number, lo: number, hi: number) => v >= lo && v < hi;
  const square = (x: number, y: number, half: number) => between(x, 100 - half, 100 + half) && between(y, 100 - half, 100 + half);
  const oneOf = (ops: PilotCadOps, r: OpResult, want: number) => {
    const a = areas(ops, r);
    expect(a.length === 1 && within(a[0]!, want, 0.03), `${a} vs ${want}`).toBe(true);
  };

  it("a_drawing_of_any_colour_on_transparency_is_traced", () => {
    // The larger picture is reduced to the working size first.
    for (const size of [200, 1200]) {
      for (const colour of [WHITE, [255, 255, 0, 255], [128, 128, 128, 255], BLACK] as const) {
        const ops = painted(size, (x, y) => (between(x, size / 4, (size / 4) * 3) && between(y, size / 4, (size / 4) * 3) ? colour : CLEAR));
        for (const params of [{}, { at: [0, 0] }]) {
          const r = trace(ops, params);
          expect(counts(r), `${size} ${colour}`).toEqual([1, 0]);
          oneOf(ops, r, 2500);
        }
      }
    }
  });

  it("a_dark_outline_with_a_white_fill_on_transparency_keeps_its_hole", () => {
    expect(counts(trace(painted(200, (x, y) => (square(x, y, 40) ? WHITE : square(x, y, 50) ? BLACK : CLEAR)), {}))).toEqual([1, 1]);
  });

  it("dark_specks_do_not_hide_a_white_drawing_on_transparency", () => {
    const ops = painted(200, (x, y) => (!square(x, y, 50) ? CLEAR : x % 20 === 5 && y % 20 === 5 ? BLACK : WHITE));
    const r = trace(ops, {});
    expect(counts(r)).toEqual([1, 0]);
    oneOf(ops, r, 2500);
  });

  it("a_white_drawing_on_the_border_is_traced_not_the_transparency", () => {
    const ops = painted(200, (x) => (x < 150 ? WHITE : CLEAR));
    oneOf(ops, trace(ops, {}), 7500);
  });

  it("a_pick_on_transparency_finds_dark_faint_and_white_shapes", () => {
    const small = painted(200, (x, y) => (square(x, y, 4) ? BLACK : CLEAR));
    expect(counts(trace(small, { regions: [{ at: [0, 0], tolerance: 0 }], keep_small_contours: true }))).toEqual([1, 0]);
    const faint = painted(200, (x, y) => (square(x, y, 50) ? [0, 0, 0, 20] : CLEAR));
    oneOf(faint, trace(faint, { at: [0, 0], tolerance: 0 }), 2500);
    const pair = painted(200, (x, y) => (!between(y, 70, 130) ? CLEAR : between(x, 20, 80) ? WHITE : between(x, 120, 180) ? BLACK : CLEAR));
    for (const x of [-25, 25]) oneOf(pair, trace(pair, { at: [x, 0] }), 900);
  });

  it("a_blank_picture_has_no_outline", () => {
    for (const colour of [CLEAR, WHITE, [255, 255, 255, 100]] as const) {
      expect(refused(run(painted(200, () => colour), "canvas.to_sketch", {}), "BadParams").what).toContain("no outline found in the image");
    }
  });
});
