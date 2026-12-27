// A sketch made with the outline of the face it lies on: sketch.create's `project_edges` (upstream sketch_on_plane,
// auto_project_face and redefine_in_place, read at solidcraft b01cd951; expectations from sketch_project_tests.rs
// a_new_sketch_on_a_face_… and sketch_face_tests.rs default_certified_borders_…, fixed_rebind_…). NuoCAD logs it as a
// sketch.create and a sketch.project in one undo step, with the face named by its step and role.

import { describe, expect, it } from "vitest";
import { COMMITTED_LIMIT, PilotCadOps, type CadOps, type SketchView } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { sketchHolePoints } from "../src/ops/hole.js";
import type { SketchModel } from "../src/sketch/model.js";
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
function onTop(first?: (ops: PilotCadOps) => void) {
  const ops = new PilotCadOps(kernel, solver);
  first?.(ops);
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

  it("is in the public CadOps type", () => {
    const ops: CadOps & PilotCadOps = new PilotCadOps(kernel, solver);
    const create: CadOps["sketch"]["create"] = ops.sketch.create;
    expect(must(create({ plane: "XY", project_edges: true }, meta(ops, "on a plane"))).projected).toBeUndefined();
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

  it("is refused whole while another sketch is open", () => {
    const { ops, plate } = onTop();
    const entries = ops.entries().length;
    refused(ops.sketch.create({ plane: face(plate, "side:l1"), project_edges: true }, meta(ops, "another")), "Disabled");
    expect(ops.entries()).toHaveLength(entries);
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

  it("moves onto a construction plane as it stands, and follows the plane", () => {
    const { ops, sketch } = onTop((o) => must(o.execute("construct.plane.offset", { base: "XZ", offset: 7, name: "Shelf" }, meta(o, "a plane"))));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plane = ops.getState().planes![0]!.id;
    const was = view(ops, sketch);
    must(ops.sketch.redefine({ sketch, plane: "Shelf" }, meta(ops, "onto the shelf")));
    expectClose(view(ops, sketch).frame.origin, [0, 7, 0]);
    expect(view(ops, sketch).points).toEqual(was.points);
    must(ops.amend(plane, { offset: 9 }, meta(ops, "further")));
    expectClose(view(ops, sketch).frame.origin, [0, 9, 0]);
    expect(view(ops, sketch).points).toEqual(was.points);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // TODOS.md, "Construction geometry: what the ports of 2026-12-22 and 2026-12-27 left": a sketch made on a face is answered with a face.
  it("does not take a construction plane as the answer to its lost face", () => {
    const { ops, plate } = onTop((o) => must(o.execute("construct.plane.offset", { base: "XY", offset: 7 }, meta(o, "a plane"))));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(plate, meta(ops, "no plate")));
    refused(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: ops.getState().planes![0]!.id, role: "plane" } }, meta(ops, "the plane")), "UnresolvedReference");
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

  // The plate gained a bore after the outline was projected: its circle is in the link under an id the replay gave it.
  function boredLater() {
    const d = onTop();
    must(d.ops.sketch.finish({}, meta(d.ops, "done")));
    const base = d.ops.foldedSteps()[0]!.stepId;
    must(d.ops.sketch.edit({ sketch: base }, meta(d.ops, "back to the plate")));
    must(d.ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(d.ops, "a bore")));
    must(d.ops.sketch.finish({}, meta(d.ops, "done again")));
    const bore = linked(view(d.ops, d.sketch)).find((c) => c.type === "circle")!;
    if (bore.type !== "circle") throw new Error("no bore in the outline");
    return { ...d, bore };
  }

  it("keeps the ids of what the outline gained since it was projected, and what is drawn on it", () => {
    const { ops, sketch, bore, plate } = boredLater();
    must(ops.sketch.edit({ sketch }, meta(ops, "back to the top")));
    must(ops.sketch.dimension({ entities: [bore.id], value: 6, driven: true }, meta(ops, "how wide the bore is")));
    must(ops.sketch.line({ points: [bore.center, [30, 20]] }, meta(ops, "a line from the bore")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const was = view(ops, sketch);
    for (const plane of ["XZ", face(plate, "side:l1")]) {
      must(ops.sketch.redefine({ sketch, plane }, meta(ops, "moved")));
      expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
      expect(view(ops, sketch).points).toEqual(was.points);
      expect(view(ops, sketch).curves).toEqual(was.curves);
      expect(view(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((x) => x.entry)), sketch).curves).toEqual(was.curves);
      must(ops.undo(meta(ops, "back")));
    }
  });

  it("freezes a projection as it stands when it is amended to, and follows again without losing its ids", () => {
    const { ops, sketch, bore, rect } = boredLater();
    must(ops.sketch.edit({ sketch }, meta(ops, "back to the top")));
    must(ops.sketch.dimension({ entities: [bore.id], value: 6, driven: true }, meta(ops, "how wide the bore is")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const was = view(ops, sketch);
    const outline = ops.foldedSteps().find((s) => s.command === "sketch.project")!.stepId;
    must(ops.amend(outline, { frozen: true, construction: true }, meta(ops, "hold it")));
    expect(view(ops, sketch).points).toEqual(was.points);
    expect(view(ops, sketch).curves).toEqual(was.curves.map((c) => ({ ...c, construction: true })));
    must(ops.amend(rect, { p1: [60, 30] }, meta(ops, "wider")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 40, 30]);
    // An option sent with the value it has anyway is no reason to read the face again.
    must(ops.amend(outline, { projection_link: true, frozen: true }, meta(ops, "as it is")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 40, 30]);
    must(ops.amend(outline, { frozen: false }, meta(ops, "follow the plate")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 60, 30]);
    expect(linked(view(ops, sketch)).map((c) => c.id)).toEqual(linked(was).map((c) => c.id));
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
  });

  it("projects frozen from the start with `frozen: true`", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude, rect } = box(ops);
    const { feature: sketch } = must(ops.sketch.create({ plane: face(extrude.feature) }, meta(ops, "on the top")));
    must(ops.sketch.project({ refs: [face(extrude.feature)], frozen: true }, meta(ops, "the outline, held")));
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "wider")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 40, 30]);
  });

  it("holds an outline projected by hand as it holds its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const { feature: sketch } = must(ops.sketch.create({ plane: face(extrude.feature) }, meta(ops, "on the top")));
    must(ops.sketch.project({ refs: [face(extrude.feature)] }, meta(ops, "the outline")));
    const was = view(ops, sketch).points;
    must(ops.sketch.redefine({ sketch, plane: "XZ" }, meta(ops, "moved")));
    expect(view(ops, sketch).points).toEqual(was);
  });

  it("holds the outline of a sketch that was moved to another component", () => {
    const { ops, sketch } = drawn();
    const { component } = must(ops.component.create({ name: "Lid", activate: false }, meta(ops, "a part")));
    must(ops.component.moveFeatures({ features: [sketch], component: component! }, meta(ops, "into it")));
    const was = view(ops, sketch);
    expect(was.component).toBe(component);
    must(ops.sketch.redefine({ sketch, plane: "XZ" }, meta(ops, "upright")));
    expect(view(ops, sketch).points).toEqual(was.points);
    expect(view(ops, sketch).frame).not.toEqual(was.frame);
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
  });

  it("stays linked when the move is refused", () => {
    const { ops, sketch, plate, rect, made } = onTop();
    // An edge along x is a point from the YZ plane, where the dimension on it has no line.
    must(ops.sketch.delete({ entities: [made.created!.curves[0]!] }, meta(ops, "the front edge of the outline goes")));
    const line = must(ops.sketch.project({ refs: [{ edge: { step: plate, role: "bottom|side:l1" } }] }, meta(ops, "the lower edge"))).created!.curves[0]!;
    const point = must(ops.sketch.point({ point: [5, 9] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.dimension({ entities: [point, line], value: 9 }, meta(ops, "9 from it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const entries = ops.entries().length, state = JSON.stringify(ops.getState());
    expect(refused(ops.sketch.redefine({ sketch, plane: "YZ" }, meta(ops, "sideways")), "BadParams").what).toMatch(/sketch\.dimension .* would fail/);
    expect(ops.entries()).toHaveLength(entries);
    expect(JSON.stringify(ops.getState())).toBe(state);
    must(ops.amend(rect, { p1: [50, 30] }, meta(ops, "wider")));
    expect(extent(view(ops, sketch))).toEqual([0, 0, 50, 30]);
  });

  /** A lid extruded from the outline of a plate that is then deleted; before them an elliptic disc and a smaller plate. */
  function lostFace() {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "an ellipse")));
    must(ops.sketch.ellipse({ center: [0, 0], major: [20, 0], minor: [0, 10] } as never, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const oval = must(ops.solid.extrude({ distance: 10, name: "Oval" }, meta(ops, "the oval"))).feature;
    const big = box(ops).extrude.feature;
    const small = box(ops, { p0: [0, 0], p1: [10, 12], distance: 5, name: "Small" }).extrude.feature;
    const { feature: sketch } = must(ops.sketch.create({ plane: face(big), project_edges: true }, meta(ops, "on the plate")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, name: "Lid" }, meta(ops, "a lid")));
    must(ops.retract(big, meta(ops, "no plate")));
    return { ops, small, oval, sketch, key: ops.getState().conflicts[0]!.conflictKey };
  }

  it("previews an answer with the outline it brings back, and reports what both answers changed", () => {
    const { ops, small, sketch, key } = lostFace();
    const entries = ops.entries().length;
    const choice = { rebind: { step: small, role: "top" } };
    const shown = must(ops.preview((m) => ops.resolve(key, choice, m)));
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().conflicts).toHaveLength(1);
    const r = must(ops.resolve(key, choice, meta(ops, "the small one")));
    expect(shown.sketches.find((k) => k.stepId === sketch)!.points).toEqual(view(ops, sketch).points);
    expect(shown.bodies.map((b) => b.name).sort()).toEqual(["Lid", "Oval", "Small"]);
    expect(r.created_bodies).toEqual(["Lid"]);
    expect(r.changed!.bodies!.map((b) => [b.name, b.change])).toEqual([["Lid", "created"]]);
    expect(r.warnings).toEqual([]);
    expect(r).toMatchObject({ revision: ops.getState().revision, head: ops.getState().head });
  });

  it("leaves the outline's conflict open on a face whose outline the sketch cannot hold", () => {
    const { ops, oval, sketch, key } = lostFace();
    const r = must(ops.resolve(key, { rebind: { step: oval, role: "top" } }, meta(ops, "the oval")));
    // The sketch has its answer; the outline asks still, and the reply says so.
    expectClose([...view(ops, sketch).frame.origin], [0, 0, 10]);
    const [left, ...more] = ops.getState().conflicts;
    expect(more).toEqual([]);
    expect(ops.foldedSteps().find((s) => s.stepId === left!.ownerStep)!.command).toBe("sketch.project");
    expect(r.warnings.join("\n")).toContain(left!.conflictKey);
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().conflicts.map((x) => x.conflictKey)).toEqual([key]);
  });
});

/** The volume of body `name`. */
const volume = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures.volume_mm3!;
const V90 = { shape: "v", angle: 90, depth: 2 };

// The outline is there to draw against. A feature that names no curves or points takes what was drawn, and the outline
// only where nothing else is, as an extrude takes its profiles.
describe("features that name nothing on a sketch with an outline", () => {
  /** A 40 × 30 × 20 plate whose top a sketch of one line lies on, `prepare`d before the line. */
  function engraved(prepare: "outline" | "none" | "projected by hand", curves: "all" | "the line" = "all"): number {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const { feature: sketch } = must(ops.sketch.create({ plane: face(extrude.feature), ...(prepare === "outline" ? { project_edges: true } : {}) }, meta(ops, "on the top")));
    if (prepare === "projected by hand") must(ops.sketch.project({ refs: [face(extrude.feature)] }, meta(ops, "the face")));
    const line = must(ops.sketch.line({ points: [[10, 15], [30, 15]] }, meta(ops, "the groove"))).created!.curves;
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(must(ops.execute("solid.engrave", { sketch, tool: V90, ...(curves === "all" ? {} : { curves: line }) }, meta(ops, "engrave"))).evaluation.status).toBe("ok");
    return 24000 - volume(ops, "Box");
  }

  it("engraves the drawn line, not the edges of the face", () => {
    const alone = engraved("none");
    expectClose(engraved("outline"), alone, 1e-6);
    // A face projected by hand is engraved with the rest, as in designs saved before the outline came with the sketch.
    expectClose(engraved("projected by hand", "the line"), alone, 1e-6);
    expect(engraved("projected by hand")).toBeGreaterThan(alone * 2);
  });

  it("engraves the outline when nothing else is drawn, and what is drawn after an amend says it is no outline", () => {
    const { ops, sketch } = onTop();
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.execute("solid.engrave", { sketch, tool: V90 }, meta(ops, "along the edges")));
    const round = 24000 - volume(ops, "Box");
    expect(round).toBeGreaterThan(200);
    const outline = ops.foldedSteps().find((s) => s.command === "sketch.project")!;
    expect(outline.params["outline"]).toBe(true);
    const ids = linked(view(ops, sketch)).map((c) => c.id);
    must(ops.amend(outline.stepId, { outline: false }, meta(ops, "drawn geometry from now on")));
    expect(view(ops, sketch).links!.map((l) => l.reference)).toEqual([undefined]);
    expect(linked(view(ops, sketch)).map((c) => c.id)).toEqual(ids);
    must(ops.amend(outline.stepId, { outline: true }, meta(ops, "the outline again")));
    expect(view(ops, sketch).links!.map((l) => l.reference)).toEqual([true]);
    expectClose(24000 - volume(ops, "Box"), round, 1e-6);
  });

  it("keeps a frozen outline out too, and a broken link's curves in", () => {
    const { ops, sketch, made } = onTop();
    must(ops.sketch.line({ points: [[10, 15], [30, 15]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.redefine({ sketch, plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "off the face")));
    expect(view(ops, sketch).links!.map((l) => l.reference)).toEqual([true]);
    must(ops.execute("solid.engrave", { sketch, tool: V90 }, meta(ops, "engrave")));
    expectClose(24000 - volume(ops, "Box"), engraved("none"), 1e-6);
    must(ops.undo(meta(ops, "no engraving")));
    must(ops.execute("sketch.edit", { sketch }, meta(ops, "back in")));
    must(ops.sketch.breakLink({ link: made.projected! }, meta(ops, "the outline is drawn geometry now")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    must(ops.execute("solid.engrave", { sketch, tool: V90 }, meta(ops, "engrave all")));
    expect(24000 - volume(ops, "Box")).toBeGreaterThan(engraved("none") * 2);
  });

  it("trims a sheet by the drawn line, not by the edges of the face", () => {
    const { ops, sketch } = onTop();
    must(ops.sketch.line({ points: [[20, -20], [20, 50]] }, meta(ops, "the cut")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above")));
    must(ops.sketch.rectangleTwoPoint({ p0: [-10, -10], p1: [50, 40] }, meta(ops, "a sheet")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.patch({ profiles: [0], name: "Sheet" }, meta(ops, "the sheet")));
    must(ops.surface.trim({ body: "Sheet", curves: { sketch }, keep: [0, 5, 30] }, meta(ops, "its left half")));
    expectClose(must(ops.inspect.measure({ body: "Sheet" })).bodies[0]!.measures.area_mm2, 1500, 1e-6);
  });

  it("drills the drawn point, and leaves a bore the plate gains later as wide as it is", () => {
    const { ops, sketch } = onTop();
    const plan = ops.foldedSteps()[0]!.stepId;
    must(ops.sketch.point({ point: [30, 20] }, meta(ops, "a hole site")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.hole({ sketch, diameter: 8 }, meta(ops, "an 8 mm hole")));
    expectClose(24000 - volume(ops, "Box"), Math.PI * 16 * 20, 1e-3);
    must(ops.execute("sketch.edit", { sketch: plan }, meta(ops, "back to the plate")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "a 4 mm bore")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(linked(view(ops, sketch))).toHaveLength(5);
    expectClose(24000 - volume(ops, "Box"), Math.PI * (16 + 4) * 20, 1e-3);
  });

  /** A plate with a 6 mm bore, and on its top a line and a hole site 24 mm from the bore's rim, which the dimension names
   *  as the body's edge. */
  function besideABore() {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the plate")));
    const bore = must(ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(ops, "a bore"))).created!.curves[0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "the plate"))).feature;
    const { feature: sketch } = must(ops.sketch.create({ plane: face(plate), project_edges: true }, meta(ops, "on the top")));
    const site = must(ops.sketch.point({ point: [30, 20] }, meta(ops, "a hole site"))).created!.points[0]!;
    const line = must(ops.sketch.line({ points: [[5, 25], [20, 25]] }, meta(ops, "a groove"))).created!.curves;
    const rim = { edge: { step: plate, role: `side:${bore}|top` } };
    const dimension = must(ops.sketch.dimension({ entities: [site, rim], value: 24 }, meta(ops, "24 from the bore"))).feature;
    must(ops.sketch.finish({}, meta(ops, "done")));
    return { ops, plate, sketch, site, line, dimension };
  }

  it("leaves out a body's edge a dimension names: a hole does not widen the bore it is measured from", () => {
    const { ops, sketch, line, dimension } = besideABore();
    const links = () => view(ops, sketch).links!.map((l) => l.reference);
    expect(links()).toEqual([true, true]);
    const before = volume(ops, "Box");
    must(ops.solid.hole({ sketch, diameter: 8 }, meta(ops, "one hole")));
    expectClose(before - volume(ops, "Box"), Math.PI * 16 * 20, 1e-3);
    must(ops.undo(meta(ops, "no hole")));
    must(ops.execute("solid.engrave", { sketch, tool: V90 }, meta(ops, "the default")));
    const byDefault = volume(ops, "Box");
    must(ops.undo(meta(ops, "no groove")));
    must(ops.execute("solid.engrave", { sketch, tool: V90, curves: line }, meta(ops, "the line")));
    expectClose(byDefault, volume(ops, "Box"), 1e-6);
    must(ops.amend(dimension, { value: 23 }, meta(ops, "23 from the bore")));
    expect(links()).toEqual([true, true]);
    // What a read answers fits the schema it publishes.
    expect(REGISTRY.get("sketch.inspect")!.result!.check(must(ops.read("sketch.inspect", { sketch })), "")).toBeNull();
  });

  it("keeps such an edge drawn in a design saved before it was marked, also when its dimension is amended", () => {
    const { ops, plate, sketch, dimension } = besideABore();
    must(ops.solid.hole({ sketch, diameter: 8 }, meta(ops, "a hole")));
    const entries = ops.entries().map((e) => structuredClone(e.entry));
    for (const e of entries) if (e.kind === "op" && e.stepId === dimension) for (const l of (e.decided!["sketch"] as unknown as { links: { reference?: true }[] }).links) delete l.reference;
    const old = PilotCadOps.fromEntries(kernel, solver, entries);
    const both = Math.PI * (16 + 16) * 20; // the hole, and the bore widened to it
    expectClose(24000 - volume(old, "Box"), both, 1e-3);
    must(old.amend(dimension, { value: 23 }, meta(old, "a value")));
    expect(view(old, sketch).links!.map((l) => l.reference)).toEqual([true, undefined]);
    must(old.amend(dimension, { entities: [view(old, sketch).points.find((p) => p.link === undefined && p.id !== "origin")!.id, { edge: { step: plate, role: "side:l1|top" } }], value: 18 }, meta(old, "from another edge")));
    expect(view(old, sketch).links!.map((l) => l.reference)).toEqual([true, undefined]);
  });

  it("drills a point held on a body's corner once", () => {
    const { ops, plate, sketch } = onTop();
    const own = must(ops.sketch.point({ point: [35, 25] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: own, b: { vertex: { step: plate, role: "bottom|side:l2|side:l3" } } }, meta(ops, "over the corner")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(sketchHolePoints(view(ops, sketch) as unknown as SketchModel)).toEqual([own]);
  });
});
