// A sketch made with the outline of the face it lies on: sketch.create's `project_edges` (upstream sketch_on_plane,
// auto_project_face and redefine_in_place, read at solidcraft b01cd951; expectations from sketch_project_tests.rs
// a_new_sketch_on_a_face_… and sketch_face_tests.rs default_certified_borders_…, fixed_rebind_…). NuoCAD logs it as a
// sketch.create and a sketch.project in one undo step, with the face named by its step and role.

import { describe, expect, it } from "vitest";
import { COMMITTED_LIMIT, PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const face = (step: string, role = "top") => ({ face: { step, role } });
const view = (ops: PilotCadOps, id: string): SketchView => ops.sketches().find((k) => k.stepId === id)!;
const linked = (v: SketchView) => v.curves.filter((c) => c.link !== undefined);
/** The sketch's extent in its own plane: [min x, min y, max x, max y] of its points, the origin left out. */
function extent(v: SketchView): number[] {
  const at = v.points.filter((p) => p.id !== "origin").map((p) => p.pos);
  return [Math.min(...at.map((p) => p[0])), Math.min(...at.map((p) => p[1])), Math.max(...at.map((p) => p[0])), Math.max(...at.map((p) => p[1]))];
}

/** A 40 × 30 × 20 plate and a sketch open on its top, with the top's outline. */
function onTop() {
  const ops = new PilotCadOps(kernel, solver);
  const { extrude, rect } = box(ops);
  const before = ops.entries().length;
  const made = must(ops.sketch.create({ plane: face(extrude.feature), project_edges: true }, meta(ops, "on the top")));
  return { ops, plate: extrude.feature, rect: rect.feature, before, made, sketch: made.feature };
}

describe("sketch.create with project_edges", () => {
  it("brings the face's outline in, linked and fixed, and one undo takes both back", () => {
    const { ops, sketch, made, before } = onTop();
    const v = view(ops, sketch);
    expect(linked(v)).toHaveLength(4);
    expect(new Set(linked(v).map((c) => c.link))).toEqual(new Set([made.projected]));
    expect(made.created!.curves).toEqual(linked(v).map((c) => c.id));
    expect(v.profiles).toHaveLength(1);
    expect(v.report.dof).toBe(0);
    expect(extent(v)).toEqual([0, 0, 40, 30]);
    expect(ops.entries().slice(before).map((e) => (e.entry.kind === "op" ? e.entry.command : e.entry.kind))).toEqual(["sketch.create", "sketch.project"]);
    // The step log holds the plane alone: the option is the second step.
    expect(ops.foldedSteps().find((s) => s.stepId === sketch)!.params).toEqual({ plane: face(ops.foldedSteps()[3]!.stepId) });
    expect(made).toMatchObject({ revision: ops.getState().revision, head: ops.getState().head });
    must(ops.undo(meta(ops, "no")));
    expect(view(ops, sketch)).toBeUndefined();
    expect(ops.getState().activeSketch).toBeNull();
    must(ops.redo(meta(ops, "yes")));
    expect(linked(view(ops, sketch))).toHaveLength(4);
    must(ops.sketch.cancel({}, meta(ops, "cancel")));
    expect(view(ops, sketch)).toBeUndefined();
  });

  it("answers a retry of the same operation with the same result", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const m = meta(ops, "on the top");
    const params = { plane: face(extrude.feature), project_edges: true };
    const first = must(ops.sketch.create(params, m));
    const entries = ops.entries().length;
    expect(must(ops.sketch.create(params, m))).toEqual(first);
    expect(ops.entries()).toHaveLength(entries);
  });

  it("follows the body, and an extrude takes what was drawn rather than the outline", () => {
    const { ops, sketch, made, rect } = onTop();
    const c = must(ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(ops, "a boss")));
    must(ops.sketch.dimension({ entities: [c.created!.points[0]!, made.created!.curves[1]!], value: 30 }, meta(ops, "30 from the right edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Boss" }, meta(ops, "the boss")));
    const boss = () => must(ops.inspect.measure({ body: "Boss" })).bodies[0]!.measures;
    expectClose(boss().volume_mm3!, Math.PI * 9 * 5, 1e-3);
    must(ops.amend(rect, { p1: [50, 30] }, meta(ops, "wider")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 50, 30]);
    expectClose(boss().bbox.max[0], 23, 1e-6);
  });

  it("an extrude of the outline alone takes the whole face", () => {
    const { ops } = onTop();
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Lid" }, meta(ops, "a lid")));
    expectClose(must(ops.inspect.measure({ body: "Lid" })).bodies[0]!.measures.volume_mm3!, 6000, 1e-6);
  });

  it("is off without the key, does nothing on a plane, and is no key of the logged step", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const plain = must(ops.sketch.create({ plane: face(extrude.feature) }, meta(ops, "on the top")));
    expect(plain).not.toHaveProperty("projected");
    expect(view(ops, plain.feature).curves).toEqual([]);
    must(ops.sketch.cancel({}, meta(ops, "no")));
    const flat = must(ops.sketch.create({ plane: "XY", project_edges: true }, meta(ops, "on XY")));
    expect(view(ops, flat.feature).curves).toEqual([]);
    expect(ops.foldedSteps().at(-1)!.params).toEqual({ plane: "XY" });
    expect(refused(ops.amend(flat.feature, { project_edges: true }, meta(ops, "now")), "BadParams").what).toContain("sketch.project");
    must(ops.sketch.cancel({}, meta(ops, "no")));
    refused(ops.sketch.create({ plane: face(extrude.feature), project_edges: "yes" as never }, meta(ops, "a word")), "BadParams");
  });

  it("still makes the sketch on a face whose outline it cannot hold, and says why", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "an ellipse")));
    must(ops.sketch.ellipse({ center: [0, 0], major: [20, 0], minor: [0, 10] } as never, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const body = must(ops.solid.extrude({ distance: 10 }, meta(ops, "the body")));
    const made = must(ops.sketch.create({ plane: face(body.feature), project_edges: true }, meta(ops, "on the top")));
    expect(made.projected).toBeNull();
    expect(made.warnings[0]).toMatch(/outline is not in the sketch.*spline/);
    expect(ops.getState().activeSketch).toBe(made.feature);
    expect(view(ops, made.feature).curves).toEqual([]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  it("previews the outline and leaves the design as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const state = JSON.stringify(ops.getState()), entries = ops.entries().length;
    const p = must(ops.preview((m) => ops.sketch.create({ plane: face(extrude.feature), project_edges: true }, m)));
    expect(p.sketches.at(-1)!.curves).toHaveLength(4);
    expect(JSON.stringify(ops.getState())).toBe(state);
    expect(ops.entries()).toHaveLength(entries);
    must(ops.sketch.create({ plane: face(extrude.feature), project_edges: true }, meta(ops, "for real")));
  });

  it("previews without spending the results kept for a retry", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    // Past the bound: the oldest result still kept is the next one a new result pushes out.
    const metas = Array.from({ length: COMMITTED_LIMIT }, (_, i) => {
      const m = meta(ops, "back and forth");
      must(i % 2 ? ops.redo(m) : ops.undo(m));
      return m;
    });
    expect(ops.getOperation(metas[0]!.operationId)).toHaveProperty("result");
    must(ops.preview((m) => ops.sketch.create({ plane: face(extrude.feature), project_edges: true }, m)));
    expect(ops.getOperation(metas[0]!.operationId)).toHaveProperty("result");
  }, 120_000);
});

describe("the face's outline when the sketch moves", () => {
  /** A hole 8 mm from the plate's front edge, on the top, finished. */
  function drawn() {
    const d = onTop();
    const c = must(d.ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(d.ops, "a hole")));
    must(d.ops.sketch.dimension({ entities: [c.created!.points[0]!, d.made.created!.curves[0]!], value: 8 }, meta(d.ops, "8 from the front")));
    must(d.ops.sketch.finish({}, meta(d.ops, "done")));
    return d;
  }

  // Upstream fixed_rebind_freezes_current_resized_borders_and_only_detaches_auto_links, with the link frozen rather than
  // broken: the dimensions on it hold it in place, and it stays reference geometry for the features built on the sketch.
  it("keeps its curves, resized as they are, in place on another face or plane, in one undo step", () => {
    const { ops, sketch, plate, rect, made } = drawn();
    must(ops.solid.extrude({ distance: 5, name: "Boss" }, meta(ops, "the boss")));
    const volume = () => must(ops.inspect.measure({ body: "Boss" })).bodies[0]!.measures.volume_mm3!;
    must(ops.amend(rect, { p1: [50, 30] }, meta(ops, "wider")));
    const was = view(ops, sketch);
    expect(extent(was)).toEqual([0, 0, 50, 30]);
    for (const plane of [face(plate, "side:l1"), "XZ"]) {
      const p = must(ops.preview((m) => ops.sketch.redefine({ sketch, plane }, m)));
      expect(p.sketches.find((k) => k.stepId === sketch)!.points).toEqual(was.points);
      expect(view(ops, sketch)).toEqual(was);
      must(ops.sketch.redefine({ sketch, plane }, meta(ops, "moved")));
      const now = view(ops, sketch);
      expect(now.frame).not.toEqual(was.frame);
      expect(now.curves).toEqual(was.curves);
      expect(now.points).toEqual(was.points);
      expectClose(volume(), Math.PI * 9 * 5, 1e-3);
      expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
      expect(view(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((x) => x.entry)), sketch)).toEqual(now);
      must(ops.undo(meta(ops, "back")));
      expect(view(ops, sketch)).toEqual(was);
    }
    // Frozen: neither the plate's width nor its end reaches it, until it is told to follow again.
    must(ops.sketch.redefine({ sketch, plane: "XY" }, meta(ops, "down")));
    must(ops.amend(rect, { p1: [60, 30] }, meta(ops, "wider still")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 50, 30]);
    const outline = ops.foldedSteps().find((s) => s.command === "sketch.project")!.stepId;
    must(ops.amend(outline, { frozen: false }, meta(ops, "follow the plate")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 60, 30]);
    expect(linked(view(ops, sketch)).map((c) => c.id)).toEqual(made.created!.curves);
  });

  it("stays linked when the sketch is put on the face it is on", () => {
    const { ops, sketch, plate } = drawn();
    const top = ops.getState().steps.find((s) => s.stepId === plate)!.topology!.faces.find((f) => f.role === "top")!.index;
    must(ops.sketch.redefine({ sketch, plane: { face: { step: plate, index: top } } }, meta(ops, "the same face")));
    expect(linked(view(ops, sketch))).toHaveLength(4);
  });

  it("takes the answer the sketch's own conflict got, in one undo step", () => {
    const ops = new PilotCadOps(kernel, solver);
    const big = box(ops).extrude.feature;
    const small = box(ops, { p0: [0, 0], p1: [10, 12], distance: 5, name: "Small" }).extrude.feature;
    const { feature: sketch } = must(ops.sketch.create({ plane: face(big), project_edges: true }, meta(ops, "on the plate")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(big, meta(ops, "no plate")));
    const [c, ...more] = ops.getState().conflicts;
    expect(more).toEqual([]);
    expect(c!.ownerStep).toBe(sketch);
    must(ops.resolve(c!.conflictKey, { rebind: { step: small, role: "top" } }, meta(ops, "the small one")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(linked(view(ops, sketch))).toHaveLength(4);
    expect(extent(view(ops, sketch))).toEqual([0, 0, 10, 12]);
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().conflicts.map((x) => x.conflictKey)).toEqual([c!.conflictKey]);
  });

  it("stays frozen when another option of it is amended, also with its face gone", () => {
    const { ops, sketch, plate, rect } = drawn();
    must(ops.sketch.redefine({ sketch, plane: "XZ" }, meta(ops, "moved")));
    must(ops.amend(rect, { p1: [60, 30] }, meta(ops, "wider")));
    const outline = ops.foldedSteps().find((s) => s.command === "sketch.project")!.stepId;
    const was = view(ops, sketch).points;
    must(ops.amend(outline, { construction: true }, meta(ops, "as construction")));
    expect(view(ops, sketch).points).toEqual(was);
    expect(linked(view(ops, sketch)).map((c) => c.construction)).toEqual([true, true, true, true]);
    must(ops.retract(plate, meta(ops, "no plate")));
    must(ops.amend(outline, { construction: false }, meta(ops, "as drawn")));
    expect(view(ops, sketch).points).toEqual(was);
    expect(linked(view(ops, sketch)).map((c) => c.construction)).toEqual([false, false, false, false]);
  });

  it("stays linked when the sketch is put on the face a rebind gave it, and is frozen when it leaves that face", () => {
    const ops = new PilotCadOps(kernel, solver);
    const big = box(ops).extrude.feature;
    const small = box(ops, { p0: [0, 0], p1: [10, 12], distance: 5, name: "Small" });
    const { feature: sketch } = must(ops.sketch.create({ plane: face(big), project_edges: true }, meta(ops, "on the plate")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(big, meta(ops, "no plate")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: small.extrude.feature, role: "top" } }, meta(ops, "the small one")));
    must(ops.sketch.redefine({ sketch, plane: face(small.extrude.feature) }, meta(ops, "the same face")));
    must(ops.amend(small.rect.feature, { p1: [14, 12] }, meta(ops, "wider")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 14, 12]);
    must(ops.sketch.redefine({ sketch, plane: "XZ" }, meta(ops, "off it")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 14, 12]);
    must(ops.amend(small.rect.feature, { p1: [18, 12] }, meta(ops, "wider still")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 14, 12]);
  });
});
