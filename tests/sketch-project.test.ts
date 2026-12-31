// Reference geometry in the sketcher: sketch.project, sketch.intersect, sketch.include_3d, sketch.break_link,
// sketch.redefine and a sketch on a face, called through DesignOps as an agent would. Expectations are upstream's
// tests at solidcraft 578451de9388ba33580966cf0a486fdaa17e9eee (crates/engine/src/cmd/sketch_project_tests.rs,
// browser.rs redefined_sketch_*), translated to NuoCAD's references: a step and a role, never a point in space.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult, type SketchView } from "../src/ops/cadops.js";
import type { GeometryKernel } from "../src/kernel/types.js";
import type { ErrorBase } from "../src/ops/errors.js";
import { box, expectClose, kernel, kernelReads, meta, must, refused, reopened, solver } from "./support.js";

/** The open (or named) sketch as the UI draws it. */
function view(ops: DesignOps, id?: string): SketchView {
  const s = ops.getState();
  return ops.sketches().find((k) => k.stepId === (id ?? s.activeSketch))!;
}

/** A curve's end positions (a line's), centre and radius (a circle's or arc's), from a sketch view. */
function geom(v: SketchView, id: string): { type: string; ends?: [number, number][]; center?: [number, number]; r?: number } {
  const c = v.curves.find((x) => x.id === id)!;
  const at = (p: string) => [...v.points.find((q) => q.id === p)!.pos] as [number, number];
  if (c.type === "line") return { type: "line", ends: [at(c.start), at(c.end)] };
  if (c.type === "circle") return { type: "circle", center: at(c.center), r: c.r };
  if (c.type !== "arc") throw new Error(`curve ${id} is a ${c.type}: geom reads lines, circles and arcs`);
  const center = at(c.center), s = at(c.start);
  return { type: "arc", center, r: Math.hypot(s[0] - center[0], s[1] - center[1]), ends: [s, at(c.end)] };
}

const linked = (v: SketchView) => v.curves.filter((c) => c.link !== undefined);

/** A 40 × 30 × 20 box from the origin (upstream box_part) and the step that built it. */
function plate(ops: DesignOps): { extrude: OpResult; rect: OpResult } {
  const { extrude, rect } = box(ops);
  return { extrude, rect };
}

describe("sketch.project", () => {
  // Value: protects=a model edge projects onto the sketch plane as an exact line, fixed and linked (upstream
  // project_edges_bodies_sketches_and_origin: the top edge at y = 30 lands at y = 30); fails_when=the edge is read from the
  // wrong body, projected along the wrong axis, or left free; why_new=the first port of sketch.project; seam=DesignOps →
  // replay → kernel.edgeCurve; no_claim=edges of filleted faces.
  it("projects a model edge as a fixed linked line", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch on XY")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back top edge")));
    expect(r.created!.curves).toHaveLength(1);
    const v = view(ops);
    const g = geom(v, r.created!.curves[0]!);
    expect(g.type).toBe("line");
    for (const p of g.ends!) expectClose(p[1], 30, 1e-9);
    expect(g.ends!.map((p) => p[0]).sort((a, b) => a - b)).toEqual([0, 40]);
    // Linked geometry is fixed: the sketch keeps no freedom for it.
    expect(v.points.filter((p) => r.created!.points.includes(p.id)).every((p) => p.fixed)).toBe(true);
    expect(v.report.dof).toBe(0);
  });

  // Value: protects=an index pick lands as the role it meant (guide §6: roles survive a replay, indices do not); a role
  // the body does not have is refused with the roles it has; fails_when=the log keeps the index or the refusal appends;
  // why_new=port; seam=cadops namedRefs; no_claim=none.
  it("records an index pick by its role and refuses a role the body lacks", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const edges = extrude.edges!;
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, index: edges[0]!.index } }] }, meta(ops, "an edge by index")));
    const step = ops.foldedSteps().find((s) => s.stepId === r.feature)!;
    expect(step.params["refs"]).toEqual([{ edge: { step: extrude.feature, role: edges[0]!.role } }]);
    const revision = ops.getState().revision;
    const e = refused(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l9|top" } }] }, meta(ops, "no such edge")), "UnresolvedReference");
    expect(JSON.stringify(e.context)).toContain("side:l3|top");
    expect(ops.getState().revision).toBe(revision);
  });

  // Value: protects=a vertex names the faces that meet there (owner decision 2026-11-19) and projects to a fixed point;
  // fails_when=vertex roles change shape or the point lands elsewhere; why_new=port (upstream drawing_on_a_model_vertex);
  // seam=kernel vertexRoles → projectedGeometry.ts; no_claim=vertices of a filleted body.
  it("projects a model vertex, named by the faces that meet there", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const vertices = ops.getState().steps.find((s) => s.stepId === extrude.feature)!.topology!.vertices!.map((v) => v.role);
    expect(vertices).toContain("side:l2|side:l3|top");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ vertex: { step: extrude.feature, role: "side:l2|side:l3|top" } }] }, meta(ops, "the far top corner")));
    expect(r.created!.curves).toEqual([]);
    const p = view(ops).points.find((q) => q.id === r.created!.points[0])!;
    expectClose([...p.pos], [40, 30], 1e-9);
    expect(p.fixed).toBe(true);
  });

  // Value: protects=a face's loops project as its boundary, one closed profile of 1200 mm² (upstream
  // sketch_on_face_projects_its_edges_and_follows_edits), a hole included; and the projection follows when the step that
  // made the face is amended (§7: a projected curve follows its source edge); fails_when=loops are missing, doubled, or
  // keep their old place; why_new=port; seam=kernel.faceGeometry, link.ts followLink; no_claim=faces whose shape changes.
  it("projects a face's loops and follows the face when its step is amended", () => {
    const ops = new DesignOps(kernel, solver);
    const { rect, extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")));
    expect(r.created!.curves).toHaveLength(4);
    expect(view(ops).profiles).toHaveLength(1);
    expectClose(view(ops).profiles[0]!.area, 1200);
    // A circle dimensioned 8 mm from the projected front edge.
    const front = r.created!.curves.find((id) => geom(view(ops), id).ends!.every((p) => Math.abs(p[1]) < 1e-9))!;
    const c = must(ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(ops, "a hole")));
    const circle = c.created!.curves[0]!;
    must(ops.sketch.dimension({ entities: [`${circle}.center`, front], value: 8 }, meta(ops, "8 from the front")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The plate grows to 50 mm: the loop follows, and the hole stays in it.
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "a wider plate")));
    const sk = ops.sketches().at(-1)!;
    expect(sk.finished).toBe(true);
    const areas = sk.profiles.map((p) => p.area).sort((a, b) => b - a);
    expectClose(areas[0]!, 1500 - Math.PI * 9);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=an offset of projected geometry (main's sketch.offset, #20) follows the projection when its source is
  // amended, as a copy follows any source; fails_when=the copy stays where the link was, or the offset step fails once the
  // link moves; why_new=the merge of offsets into the reference-geometry branch met the two following mechanisms for the
  // first time; seam=link.ts followLink then offset.ts solveFollowingSources on replay; no_claim=a rebuilt link's offsets.
  it("keeps an offset of projected geometry with its source when the source is amended", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude, rect } = box(ops, { name: "Plate" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")));
    must(ops.sketch.offset({ curves: r.created!.curves, distance: 3 }, meta(ops, "3 mm in")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const areas = () => ops.sketches().at(-1)!.profiles.map((p) => p.area).sort((a, b) => b - a);
    expectClose(areas()[0]!, 34 * 24);
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "a wider plate")));
    expectClose(areas()[0]!, 54 * 24);
    expectClose(areas()[1]!, 60 * 30 - 54 * 24);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=a pattern (main's sketch.pattern.rectangular, #25) of projected geometry makes ordinary copies, not
  // more linked geometry, and they follow the projection when its source is amended; fails_when=a copy carries the
  // link (Break Link and the edit guard would then treat it as projected) or stays where the link was; why_new=the merge
  // of patterns into the reference-geometry branch met the two following mechanisms for the first time; seam=pattern.ts
  // copies, link.ts followLink on replay; no_claim=a pattern seeded by a rebuilt link.
  it("patterns projected geometry into ordinary copies that follow the projection", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude, rect } = box(ops, { name: "Plate" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l1|top" } }] }, meta(ops, "the front edge")));
    const p = must(ops.sketch.patternRectangular({ entities: r.created!.curves, count: 3, spacing: 10, dir: [0, 1] }, meta(ops, "3 rows")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sk = () => ops.sketches().at(-1)!;
    expect(sk().curves.filter((c) => p.created!.curves.includes(c.id)).map((c) => c.link)).toEqual([undefined, undefined]);
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "a wider plate")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    const ends = sk().points.filter((q) => p.created!.points.includes(q.id)).map((q) => q.pos[0]).sort((a, b) => a - b);
    expect(ends).toEqual([0, 0, 60, 60].map((x) => expect.closeTo(x, 6)));
  });

  // Value: protects=a face with rounded corners and a hole at its centre projects whole: its arcs run the short way round
  // (the ring's area exact), and the bottom face, whose loops run the other way, lands on the same geometry (adds nothing);
  // the face is found though its centre lies in the hole (kernel FaceInfo.inside); fails_when=an arc whose normal faces
  // away is not reversed, or the face is looked up at its centre and reported gone; why_new=every face test so far has
  // straight edges and no centred hole; seam=projectedGeometry.ts projectCurve arcs, GeometryKernel.faceInside; no_claim=arcs seen edge-on.
  it("projects a rounded face with a hole at its centre, either side alike", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a rounded plate")));
    must(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 30], radius: 5 }, meta(ops, "rounded 5")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 4 }, meta(ops, "a centred hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plateStep = must(ops.solid.extrude({ distance: 10, name: "Rounded" }, meta(ops, "10 thick")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above it")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: plateStep.feature, role: "top" } }] }, meta(ops, "the top face")));
    const kinds = r.created!.curves.map((id) => geom(view(ops), id).type).sort();
    expect(kinds).toEqual(["arc", "arc", "arc", "arc", "circle", "line", "line", "line", "line"]);
    for (const id of r.created!.curves) {
      const g = geom(view(ops), id);
      if (g.type === "arc") expectClose(g.r!, 5);
    }
    const areas = view(ops).profiles.map((p) => p.area).sort((a, b) => b - a);
    expectClose(areas[0]!, 1200 - (4 - Math.PI) * 25 - Math.PI * 16, 1e-6);
    const again = refused(ops.sketch.project({ refs: [{ face: { step: plateStep.feature, role: "bottom" } }] }, meta(ops, "the bottom face")), "BadParams");
    expect(again.what).toContain("already projected");
  });

  // Value: protects=a projected circle keeps its radius (the solver pins it) and a circle edge projects exactly; and when the
  // source circle's radius is amended, the linked circle takes the new radius under its own id (link.ts followLink's
  // radius update), still pinned there; fails_when=the solver resizes it, it projects as a polygon, or a follow moves the
  // centre but keeps the old radius; why_new=no test amended a projected circle's source (the follow tests move lines and
  // points only); seam=the solver's linked radius, link.ts followLink; no_claim=a circle that changes into another shape.
  it("keeps a projected circle's radius, and takes the source's new one when it is amended", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    const rim = must(ops.sketch.circleCenter({ center: [80, 0], radius: 6 }, meta(ops, "radius 6")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "on XY")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "its rim")));
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.type).toBe("circle");
    expectClose(g.r!, 6);
    expectClose(g.center!, [80, 0]);
    // A diameter on a linked circle measures it: it cannot drive it.
    const e = refused(ops.sketch.dimension({ entities: [r.created!.curves[0]!], type: "diameter", value: 20 }, meta(ops, "resize it")), "BadParams");
    expect(e.what).toMatch(/conflict|determined/);
    // The disc's circle grows to 9: the projection follows it, same id, new radius, and the solver holds it there.
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rim.feature, { radius: 9 }, meta(ops, "a bigger disc")));
    expect(ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command} ${s.status} ${s.error}`)).toEqual([]);
    const after = geom(ops.sketches().at(-1)!, r.created!.curves[0]!);
    expect(after.type).toBe("circle");
    expectClose(after.r!, 9);
    expectClose(after.center!, [80, 0]);
    expect(ops.sketches().at(-1)!.report.dof).toBe(0);
  });

  // Value: protects=a curve that projects to an ellipse is refused with a typed error naming what waits (the brief: refuse
  // it until package 1's curve kinds land); fails_when=it lands as a polygon or a wrong circle; why_new=port;
  // seam=projectedGeometry.ts projectCurve NotPorted → cause not_ported; no_claim=ellipses themselves.
  it("refuses a circle that projects to an ellipse, saying ellipses are not ported", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    // A plane tilted 45° about X.
    const s = Math.SQRT1_2;
    must(ops.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, s, s] } }, meta(ops, "a tilted sketch")));
    const e = refused(ops.sketch.project({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "the rim")), "BadParams");
    expect(e.what).toContain("ellipse");
    expect(e.context["cause"]).toBe("not_ported");
    // Seen edge-on, the same circle is the line it covers.
    must(ops.sketch.cancel({}, meta(ops, "not that one")));
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a front sketch")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "the rim from the front")));
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.type).toBe("line");
    expect(g.ends!.map((p) => p[0]).sort((a, b) => a - b)).toEqual([-5, 5].map((x) => expect.closeTo(x, 9)));
    expectClose(g.ends![0]![1], -10, 1e-9);
  });

  // Value: protects=what the sketch already shows is not laid twice, and a call with nothing new is refused (upstream
  // projecting_what_the_face_sketch_already_shows_adds_no_second_copy); fails_when=a second copy lands; why_new=port;
  // seam=link.ts geometryPresent; no_claim=none.
  it("adds no second copy of what is already projected", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const edge = { edge: { step: extrude.feature, role: "side:l1|top" } };
    must(ops.sketch.project({ refs: [edge] }, meta(ops, "front edge")));
    const e = refused(ops.sketch.project({ refs: [edge] }, meta(ops, "again")), "BadParams");
    // It says which projected reference holds the line (upstream #34661).
    expect(e.what).toContain(`already projected into this sketch: edge side:l1|top of step ${extrude.feature} (in this sketch as projected reference j1 from edge side:l1|top of step ${extrude.feature})`);
    const r = must(ops.sketch.project({ refs: [edge, "origin"] }, meta(ops, "again, and the origin")));
    expect(r.created!.curves).toEqual([]);
    expect(r.created!.points).toHaveLength(1);
    expect(r.already_projected).toEqual([`edge side:l1|top of step ${extrude.feature}`]);
  });

  // Upstream projecting_what_the_face_sketch_already_shows_adds_no_second_copy (#34661): an edge a face's outline brought
  // in is named by the face's reference, not its own.
  it("names the face's reference when an edge of its outline is projected again", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top")));
    const e = refused(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l1|top" } }] }, meta(ops, "its front edge")), "BadParams");
    expect(e.what).toContain(`(in this sketch as projected reference j1 from face top of step ${extrude.feature})`);
  });

  // Upstream the_sketchs_own_plane_picked_with_a_face_leaves_the_face_projected (#34453): the sketch's own plane has no
  // line on itself; the face beside it still projects its four edges and the reply names the plane.
  it("leaves out a plane parallel to the sketch picked with a face", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const top = { face: { step: extrude.feature, role: "top" } };
    const alone = refused(ops.sketch.project({ refs: [{ plane: "XY" }] }, meta(ops, "its own plane")), "BadParams");
    expect(alone.what).toContain("projects to nothing on this sketch plane");
    const r = must(ops.sketch.project({ refs: [{ plane: "XY" }, top] }, meta(ops, "the plane and the top")));
    expect(r.created!.curves).toHaveLength(4);
    expect(r.projects_to_nothing).toEqual(["XY plane"]);
    expect(r.already_projected).toBeUndefined();
    // Opened again, the step gives the same four edges, still linked to the face.
    const again = reopened(ops);
    expect(view(again).curves).toEqual(view(ops).curves);
    const none = refused(ops.sketch.project({ refs: [{ plane: "XY" }, top] }, meta(ops, "nothing new")), "BadParams");
    expect(none.what).toContain("already projected");
  });
});

describe("sketch.project: other sketches, the origin, axes and planes, outlines", () => {
  // Value: protects=a curve of an earlier sketch projects into another sketch (upstream project_edges_bodies_sketches:
  // the circle stays a circle); the refusals of #17933 (a later sketch's geometry, with how to fix it) and of a sketch's
  // own geometry; fails_when=those refusals vanish or change the document; why_new=port; seam=projectedGeometry.ts sketch sources;
  // no_claim=an earlier sketch edited after the projection (TODOS.md).
  it("projects an earlier sketch's curve and refuses a later sketch's", () => {
    const ops = new DesignOps(kernel, solver);
    const first = must(ops.sketch.create({ plane: "XY", name: "Earlier" }, meta(ops, "the earlier sketch")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 6 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Later" }, meta(ops, "50 mm up")));
    const r = must(ops.sketch.project({ refs: [{ sketch: "Earlier", curve: "c1" }, { sketch: first.feature, point: "c1.center" }] }, meta(ops, "the circle and its centre")));
    const v = view(ops);
    const c = geom(v, r.created!.curves[0]!);
    expect(c.type).toBe("circle");
    expectClose(c.center!, [80, 0]);
    // The name is recorded as the sketch's step id.
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["refs"]).toEqual([{ sketch: first.feature, curve: "c1" }, { sketch: first.feature, point: "c1.center" }]);
    const own = refused(ops.sketch.project({ refs: [{ sketch: "Later", curve: r.created!.curves[0]! }] }, meta(ops, "itself")), "BadParams");
    expect(own.what).toContain("a sketch cannot project its own geometry");
    must(ops.sketch.line({ points: [[0, 0], [20, 10]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch: first.feature }, meta(ops, "back to the earlier one")));
    const revision = ops.getState().revision;
    for (const ref of [{ sketch: "Later", curve: "l1" }, { sketch: "Later", point: "l1.start" }]) {
      const e = refused(ops.sketch.project({ refs: ["origin", ref] }, meta(ops, "from the later sketch")), "BadParams");
      expect(e.what).toContain("sketch `Later` comes after this sketch in the timeline");
      expect(e.what).not.toContain("no longer exists");
    }
    expect(ops.getState().revision).toBe(revision);
  });

  // Value: protects=a projection of an earlier sketch's curve sees the sketch as its last finish leaves it, an Edit Sketch
  // session further down the log included (the step waits for that finish, and the rest of its sketch with it); fails_when=
  // the projection keeps the curve where it was before the edit; why_new=port (upstream evaluates the source sketch as one
  // feature); seam=replay producersOf for link steps; no_claim=none.
  it("follows an earlier sketch edited later in the log", () => {
    const ops = new DesignOps(kernel, solver);
    const a = must(ops.sketch.create({ plane: "XY", name: "A" }, meta(ops, "sketch A")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 6 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "B" }, meta(ops, "sketch B")));
    const r = must(ops.sketch.project({ refs: [{ sketch: "A", curve: "c1" }] }, meta(ops, "A's circle")));
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line after it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch: a.feature }, meta(ops, "back to A")));
    must(ops.sketch.move({ entities: ["c1"], translate: [5, 0] }, meta(ops, "move the circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command} ${s.status} ${s.error}`)).toEqual([]);
    const b = ops.sketches().find((k) => k.stepId !== a.feature)!;
    expectClose(geom(b, r.created!.curves[0]!).center!, [85, 0]);
    expect(b.curves.map((c) => c.id)).toContain("l1");
  });

  // Value: protects=the origin projects to a point, an axis to its line (a point seen end on), a plane to its trace on the
  // sketch plane (#17765) and a parallel plane to nothing (refused); fails_when=a trace is offset or a parallel plane lands;
  // why_new=port; seam=projectedGeometry.ts planeTrace; no_claim=construction planes and axes (not ported).
  it("projects the origin, an axis and a plane's trace", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "5 mm up")));
    const r = must(ops.sketch.project({ refs: ["origin", { axis: "Y" }, { plane: "XZ" }, "Z", { plane: "YZ" }] }, meta(ops, "the origin, Y, XZ, Z and YZ")));
    const v = view(ops);
    // YZ's trace is the Y axis's line, already there: it adds nothing (upstream link_geometry_present).
    expect(r.created!.curves).toHaveLength(2);
    const [y, xz] = r.created!.curves.map((id) => geom(v, id));
    for (const p of y!.ends!) expectClose(p[0], 0, 1e-12);
    expect(y!.ends!.map((p) => p[1]).sort((a, b) => a - b)).toEqual([-100, 100]);
    for (const p of xz!.ends!) expectClose(p[1], 0, 1e-12);
    // The origin, and the Z axis seen end on, are points at the sketch's origin.
    const lone = v.points.filter((p) => r.created!.points.includes(p.id) && !v.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id)));
    expect(lone).toHaveLength(2);
    for (const p of lone) expectClose([...p.pos], [0, 0], 1e-12);
    const e = refused(ops.sketch.project({ refs: [{ plane: "XY" }] }, meta(ops, "a parallel plane")), "BadParams");
    expect(e.what).toContain("projects to nothing");
    // A plane at an angle lands on the line where the two meet.
    must(ops.sketch.cancel({}, meta(ops, "again")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, Math.SQRT1_2, Math.SQRT1_2] } }, meta(ops, "a tilted sketch")));
    const t = must(ops.sketch.project({ refs: [{ plane: "XY" }] }, meta(ops, "XY's trace")));
    const line = geom(view(ops), t.created!.curves[0]!);
    for (const p of line.ends!) expectClose(p[1], 0, 1e-12);
  });

  // Value: protects=a body's outline seen along the sketch normal: a box's 40 × 30 outline, 4 curves (upstream), a disc's
  // circle exactly; and Project with projection_link false makes normal geometry (upstream
  // project_whole_body_can_create_unlinked_geometry); fails_when=inner edges or hidden rims join the outline, or unlinked
  // geometry stays fixed; why_new=port; seam=kernel.silhouette (OCCT hidden-line removal); no_claim=outlines of curved
  // faces at an angle (an ellipse is refused).
  it("projects a body's outline, linked or not", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "on XY")));
    const r = must(ops.sketch.project({ refs: [{ body: { step: extrude.feature } }] }, meta(ops, "the box's outline")));
    expect(r.created!.curves).toHaveLength(4);
    expectClose(view(ops).profiles[0]!.area, 1200);
    must(ops.sketch.cancel({}, meta(ops, "again, unlinked")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "on XY")));
    const u = must(ops.sketch.project({ refs: [{ body: { step: extrude.feature } }], projection_link: false }, meta(ops, "the outline, unlinked")));
    expect(u.created!.curves).toHaveLength(4);
    const v = view(ops);
    expect(linked(v)).toEqual([]);
    expect(v.report.dof).toBe(8);
  });
});

describe("conflicts, Break Link and edits of linked geometry", () => {
  // Value: protects=§7 for links: the extrude retracted, the projection is a conflict keyed by its reference with the
  // candidates; a rebind to another body's edge answers it and the curve lands there; fails_when=the step fails or keeps a
  // stale curve; why_new=port; seam=replay.readRefs, cadops.resolve; no_claim=rebinds to steps after the sketch.
  it("conflicts when its source goes, and a rebind answers it", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const other = box(ops, { p0: [0, 0], p1: [10, 10], distance: 5, name: "Small" }).extrude;
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    const c = ops.getState().conflicts;
    expect(c).toHaveLength(1);
    expect(c[0]!.conflictKey).toBe(`${r.feature}:${extrude.feature}:side:l3|top`);
    must(ops.resolve(c[0]!.conflictKey, { rebind: { step: other.feature, role: "side:l3|top" } }, meta(ops, "the small box's back edge")));
    expect(ops.getState().conflicts).toEqual([]);
    const g = geom(ops.sketches().at(-1)!, r.created!.curves[0]!);
    for (const p of g.ends!) expectClose(p[1], 10, 1e-9);
  });

  // Value: protects=Trim, Extend and Break refuse projected curves until Break Link, naming it (upstream
  // trim_refuses_projected_edges_until_break_link, #8979); Break Link makes the geometry free (upstream
  // break_link_makes_normal_geometry: 8 degrees of freedom) and refuses a link that does not exist; fails_when=a
  // projected curve is cut or Break Link leaves points fixed; why_new=port; seam=sketchops guard, link.ts breakLink;
  // no_claim=none.
  it("refuses to trim projected curves until Break Link makes them free", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the top")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "its border")));
    const curve = r.created!.curves[0]!;
    const e = refused(ops.sketch.trim({ curve, at: [20, 15] }, meta(ops, "trim it")), "BadParams");
    expect(e.what).toContain("Break Link");
    expect(e.what).toContain("projected");
    refused(ops.sketch.breakLink({ link: "j99" }, meta(ops, "no such link")), "BadParams");
    must(ops.sketch.breakLink({ entities: [curve] }, meta(ops, "free them")));
    const v = view(ops);
    expect(linked(v)).toEqual([]);
    expect(v.report.dof).toBe(8);
    must(ops.sketch.trim({ curve, at: [20, 0] }, meta(ops, "now it trims")));
  });

  // Value: protects=upstream break_link keeps the geometry where it was: an edge projected and freed by Break Link stays
  // where it was when the link was broken when an earlier step widens the plate, live and on a fresh replay; the step
  // records the freed positions; fails_when=the freed line follows the amended edge; why_new=port (the first port let it
  // follow); seam=replay sketchEdit → link.ts placeFreed; no_claim=none.
  it("leaves what Break Link freed where it was when the source moves", () => {
    const ops = new DesignOps(kernel, solver);
    const { rect, extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l2|top" } }] }, meta(ops, "the right edge")));
    const b = must(ops.sketch.breakLink({ entities: [r.created!.curves[0]!] }, meta(ops, "free it")));
    expect(ops.foldedSteps().find((s) => s.stepId === b.feature)).toBeDefined();
    expect(ops.entries().at(-1)!.entry).toMatchObject({ decided: { freed: { points: expect.any(Object) } } });
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "a wider plate")));
    const xs = (o: DesignOps) => o.sketches().at(-1)!.points.filter((p) => p.id !== "origin").map((p) => p.pos[0]);
    for (const x of xs(ops)) expectClose(x, 40, 1e-9);
    for (const x of xs(DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)))) expectClose(x, 40, 1e-9);
  });

  // Value: protects=a projected curve can start as construction (upstream projected_references_can_start_as_construction)
  // and keeps the flag when an amend makes it follow (#17751); deleting one projected edge keeps the others (upstream
  // deleting_one_edge_of_a_projected_face_keeps_the_others_as_they_were); fails_when=the flag is lost on replay or the
  // delete brings the edge back; why_new=port; seam=link.ts followLink and pruneLinks; no_claim=none.
  it("keeps construction through a follow, and a delete of one projected edge", () => {
    const ops = new DesignOps(kernel, solver);
    const { rect, extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }], construction: true }, meta(ops, "the border, construction")));
    must(ops.sketch.delete({ entities: [r.created!.curves[0]!] }, meta(ops, "not that edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rect.feature, { p1: [50, 30] }, meta(ops, "a wider plate")));
    const sk = ops.sketches().at(-1)!;
    expect(sk.curves.map((c) => c.id)).toEqual(r.created!.curves.slice(1));
    expect(sk.curves.every((c) => c.construction)).toBe(true);
    expect(Math.max(...sk.points.map((p) => p.pos[0]))).toBeCloseTo(50, 9);
  });

  // Value: protects=upstream a_tab_on_a_projected_face_follows_the_face_when_its_projection_is_rebuilt: a tab drawn from a
  // corner of a projected face, its side held on the face's edge, follows the face when the face changes shape (a second
  // hole: the link is rebuilt, keeping the ids of what still has a counterpart) and grows; fails_when=the step fails on
  // the new shape, or the tab loses its corner or edge and stays behind; why_new=port of link_rebuild.rs; seam=link.ts
  // rebuildLink under replay; no_claim=the join (NuoCAD's extrude makes a new body).
  it("rebuilds a link whose face changed shape, keeping what is drawn on it", () => {
    const ops = new DesignOps(kernel, solver);
    const outline = must(ops.sketch.create({ plane: "XY", name: "Plate" }, meta(ops, "the plate")));
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "60 by 40")));
    must(ops.sketch.circleCenter({ center: [15, 20], diameter: 6 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "10 thick")));
    must(ops.sketch.create({ plane: { face: { step: plate.feature, role: "top" } } }, meta(ops, "on the top")));
    const border = must(ops.sketch.project({ refs: [{ face: { step: plate.feature, role: "top" } }] }, meta(ops, "the top's border")));
    const v = view(ops);
    const right = border.created!.curves.find((id) => { const g = geom(v, id); return g.type === "line" && g.ends!.every((p) => Math.abs(p[0] - 60) < 1e-9); })!;
    const r = v.curves.find((c) => c.id === right)! as { start: string; end: string };
    const corner = Math.abs(v.points.find((p) => p.id === r.end)!.pos[1] - 40) < 1e-9 ? `${right}.end` : `${right}.start`;
    const tab = must(ops.sketch.line({ points: [corner, [75, 40], [75, 25], `on:${right}:60,25`], closed: true, infer: true }, meta(ops, "a tab")));
    must(ops.sketch.dimension({ entities: [tab.created!.curves[0]!], value: 15 }, meta(ops, "15 out")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The plate gets a second hole (its top face changes shape) and grows to 80 mm.
    must(ops.sketch.edit({ sketch: outline.feature }, meta(ops, "back to the plate")));
    must(ops.sketch.circleCenter({ center: [40, 20], diameter: 6 }, meta(ops, "a second hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rect.feature, { p1: [80, 40] }, meta(ops, "80 wide")));
    const failed = ops.getState().steps.filter((s) => s.status !== "ok");
    expect(failed.map((s) => `${s.command} ${s.status} ${s.error}`)).toEqual([]);
    const sk = ops.sketches().at(-1)!;
    // The border kept its right edge's id, and the tab reaches 15 mm past the grown edge.
    expect(sk.curves.some((c) => c.id === right)).toBe(true);
    expect(Math.max(...sk.points.map((p) => p.pos[0]))).toBeCloseTo(95, 6);
    expect(sk.curves.filter((c) => c.link !== undefined && c.type === "circle")).toHaveLength(2);
    // §10: the rebuild's ids and the tab's recorded anchors replay fresh from the log to the same sketch.
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)).sketches().at(-1)!;
    expect(fresh.curves.map((c) => c.id)).toEqual(sk.curves.map((c) => c.id));
    for (const p of sk.points) expectClose([...fresh.points.find((q) => q.id === p.id)!.pos], [...p.pos], 1e-6);
  });

  // Value: protects=upstream saved_halves (#17175, #18297): a face loop projected as a circle's two half-arcs, whose source
  // later reads as one circle, keeps both halves under their ids, laid on the new circle, so what is drawn on a half stays;
  // fails_when=followLink skips savedHalves and rebuilds the link as one new circle (`j1.c1`), dropping a1, a2 and their
  // points; why_new=the one gap of the branch's coverage audit (no test fed a split circle a whole one); seam=none;
  // no_claim=a source split into more than two arcs, or two whole circles that share a size.
  it("keeps a projected circle's two halves when its source reads as one circle", () => {
    const ops = new DesignOps(kernel, solver);
    const disc = must(ops.sketch.create({ plane: "XY", name: "Disc" }, meta(ops, "the disc")));
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [5, 0], sweep: 180 }, meta(ops, "the upper half")));
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [-5, 0], sweep: 180 }, meta(ops, "the lower half")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const body = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "10 thick")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above it")));
    const r = must(ops.sketch.project({ refs: [{ face: { step: body.feature, role: "top" } }] }, meta(ops, "the top face")));
    // The face's loop is the two half-arcs the disc was drawn with.
    expect(r.created!.curves.map((id) => geom(view(ops), id).type)).toEqual(["arc", "arc"]);
    const [upper] = r.created!.curves;
    const spoke = must(ops.sketch.line({ points: [`${upper}.start`, [20, 0]] }, meta(ops, "a spoke from the upper half's start")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The disc is drawn again as one circle of radius 6: its top face now reads as one circle.
    must(ops.sketch.edit({ sketch: disc.feature }, meta(ops, "back to the disc")));
    must(ops.sketch.delete({ entities: ["a1", "a2"] }, meta(ops, "no halves")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 6 }, meta(ops, "one circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.find((s) => s.stepId === body.feature)!.topology!.faces.map((f) => f.role)).toContain("side:c1");
    expect(ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command} ${s.status} ${s.error}`)).toEqual([]);
    const sk = ops.sketches().at(-1)!;
    // Both halves kept their ids and lie on the new circle, each half of it, and the spoke still starts on one.
    expect(linked(sk).map((c) => c.id)).toEqual(r.created!.curves);
    let sweep = 0;
    for (const id of r.created!.curves) {
      const g = geom(sk, id);
      expect(g.type).toBe("arc");
      expectClose(g.center!, [0, 0]);
      expectClose(g.r!, 6);
      const [a, b] = g.ends!;
      sweep += (((Math.atan2(b![1], b![0]) - Math.atan2(a![1], a![0])) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    }
    expectClose(sweep, 2 * Math.PI);
    expect(sk.curves.some((c) => c.id === spoke.created!.curves[0])).toBe(true);
    expectClose(Math.hypot(...geom(sk, spoke.created!.curves[0]!).ends![0]!), 6);
    // §10: a fresh replay of the log gives the same halves.
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)).sketches().at(-1)!;
    expect(fresh.curves.map((c) => c.id)).toEqual(sk.curves.map((c) => c.id));
  });

  // Value: protects=a negative distance (#23) to a projected corner flips the free point, never the linked one, and on
  // replay after the source moved flips again from the followed corner; fails_when=linked points are not held, so the
  // corner moves, or replay flips (or solves) against the corner's old place; why_new=the #23 merge put the flip after link
  // follows in applyDecision; no test mixed the two; seam=none; no_claim=point-line distances to projected lines.
  it("flips a negative distance to a projected corner on the free side, from where the corner now is", () => {
    const ops = new DesignOps(kernel, solver);
    const { rect, extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ vertex: { step: extrude.feature, role: "side:l2|side:l3|top" } }] }, meta(ops, "the far top corner")));
    const corner = r.created!.points[0]!;
    const p = must(ops.sketch.point({ point: [50, 30] }, meta(ops, "a point right of it"))).created!.points[0]!;
    // The free point is named first, so the flip has to pass over the linked corner (named second) to move it.
    must(ops.sketch.dimension({ entities: [p, corner], type: "horizontal", value: -8 }, meta(ops, "8 to its other side")));
    const at = (id: string) => [...view(ops).points.find((q) => q.id === id)!.pos];
    expectClose(at(corner), [40, 30], 1e-9);
    expectClose(at(p)[0]!, 32);
    must(ops.sketch.finish({}, meta(ops, "done")));
    // The plate grows to 60: the corner follows; the point, drawn at 50 (now left of it), flips to its right.
    must(ops.amend(rect.feature, { p1: [60, 30] }, meta(ops, "a wider plate")));
    expect(ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command} ${s.status} ${s.error}`)).toEqual([]);
    const sk = ops.sketches().at(-1)!;
    const pos = (id: string) => [...sk.points.find((q) => q.id === id)!.pos];
    expectClose(pos(corner), [60, 30], 1e-9);
    expectClose(pos(p)[0]!, 68);
  });

  // Value: protects=§10 for a step that records something new: the project step replayed fresh from its log (Open) builds
  // what the live document shows, and its amended form (an earlier step changed under it) too; fails_when=the recorded
  // links or ids do not replay; why_new=guide §10; seam=DesignOps.fromEntries; no_claim=none.
  it("replays fresh from the log what it built live, before and after an amend", () => {
    const ops = new DesignOps(kernel, solver);
    const { rect, extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }, { vertex: { step: extrude.feature, role: "side:l1|side:l2|top" } }] }, meta(ops, "border and a corner")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const shape = (o: DesignOps) => o.sketches().map((k) => ({ points: k.points, curves: k.curves, profiles: k.profiles.map((p) => p.area) }));
    expect(shape(DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)))).toEqual(shape(ops));
    must(ops.amend(rect.feature, { p0: [-10, 0] }, meta(ops, "longer to the left")));
    expect(Math.min(...ops.sketches().at(-1)!.points.map((p) => p.pos[0]))).toBeCloseTo(-10, 9);
    expect(shape(DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)))).toEqual(shape(ops));
  });

  // Value: protects=an amended Project step keeps the link id it gave (adoptIds for links), so a later Break Link by that
  // id still finds it, live and on a fresh replay; fails_when=the re-run mints j2 and `break_link {link: "j1"}` fails with
  // "no link j1"; why_new=review finding (amend renamed links); seam=sketchops adoptIds → adoptLinkIds; no_claim=a step
  // whose amend changes how many references it links.
  it("keeps a link's id when its step is amended", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: ["X"] }, meta(ops, "the X axis")));
    expect(linked(view(ops)).map((c) => c.link)).toEqual(["j1"]);
    must(ops.amend(r.feature, { construction: true }, meta(ops, "as construction")));
    expect(linked(view(ops)).map((c) => [c.link, c.construction])).toEqual([["j1", true]]);
    must(ops.sketch.breakLink({ link: "j1" }, meta(ops, "free it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(linked(view(ops, ops.sketches().at(-1)!.stepId))).toEqual([]);
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
    // A new link after the amend is minted past the kept one.
    must(ops.sketch.edit({ sketch: ops.sketches().at(-1)!.stepId }, meta(ops, "open it again")));
    must(ops.sketch.project({ refs: ["Y"] }, meta(ops, "the Y axis")));
    expect(linked(view(ops)).map((c) => c.link)).toEqual(["j2"]);
  });

  // Value: protects=an amend that drops a reference keeps each remaining link's own id (matched by its source, not its
  // position), so a later Break Link by id still frees the geometry it named; fails_when=adoptLinkIds renames by position,
  // Y's link becomes j1, and the Break Link of j2 fails with "no link j2"; why_new=/code-review finding; seam=sketchops
  // adoptLinkIds; no_claim=a rebind (it keeps the id at the reference's index).
  it("keeps each link's id when an amend drops a reference before it", () => {
    const ops = new DesignOps(kernel, solver);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: ["X", "Y"] }, meta(ops, "both axes")));
    expect(linked(view(ops)).map((c) => c.link)).toEqual(["j1", "j2"]);
    must(ops.sketch.breakLink({ link: "j2" }, meta(ops, "free the Y axis")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(r.feature, { refs: ["Y"] }, meta(ops, "only the Y axis")));
    expect(ops.getState().steps.filter((x) => x.status !== "ok").map((x) => `${x.command} ${x.status} ${x.error}`)).toEqual([]);
    // The Y axis's line is the one Break Link freed: nothing is linked any more, and the one line runs along x = 0.
    expect(linked(view(ops, sk.feature))).toEqual([]);
    const lines = view(ops, sk.feature).curves.filter((c) => c.type === "line");
    expect(lines).toHaveLength(1);
    for (const p of geom(view(ops, sk.feature), lines[0]!.id).ends!) expectClose(p[0], 0, 1e-9);
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=a corner is read from the body as it stands, as an edge and a face are: one a fillet before the
  // projection rounded away is refused, a corner the fillet left is still projected; fails_when=the vertex is read from
  // the producer's topology alone and a point lands where there is no material; why_new=/ship Red Team finding;
  // seam=projectedGeometry.ts readLink vertex; no_claim=a corner moved rather than removed.
  it("refuses a corner a fillet removed before the projection", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l2|side:l3" }], radius: 2 }, meta(ops, "round the back right edge")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const e = refused(ops.sketch.project({ refs: [{ vertex: { step: extrude.feature, role: "side:l2|side:l3|top" } }] }, meta(ops, "the rounded corner")), "BadParams");
    expect(e.what).toContain("no longer on");
    must(ops.sketch.project({ refs: [{ vertex: { step: extrude.feature, role: "side:l1|side:l2|top" } }] }, meta(ops, "a corner still there")));
  });

  // Value: protects=a projection reads the body as it stood at the step's own place in the log: a sketch that projects
  // another sketch's circle and a model edge waits for an Edit Sketch of that sketch later in the log, so replay runs its
  // session after a fillet that comes later in the log; the edge it projected is still the sharp one it read, every step
  // ok; fails_when=the session reads the body as replay has built it, after the fillet, and the edge projection fails as
  // "no longer on Box"; why_new=/ship Red Team finding; seam=replay bodyAt; no_claim=a sketch on a face (same read).
  it("reads the body as it stood at the projection's place in the log", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const a = must(ops.sketch.create({ plane: "XY", name: "A" }, meta(ops, "sketch A")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const b = must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "sketch B above")));
    must(ops.sketch.project({ refs: [{ sketch: "A", curve: "c1" }] }, meta(ops, "A's circle")));
    const e = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back top edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(ops, "round that edge")));
    must(ops.sketch.edit({ sketch: a.feature }, meta(ops, "open A again")));
    must(ops.sketch.move({ entities: ["c1"], translate: [5, 0] }, meta(ops, "move the circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.filter((x) => x.status !== "ok").map((x) => `${x.command} ${x.status} ${x.error}`)).toEqual([]);
    const g = geom(view(ops, b.feature), e.created!.curves[0]!);
    for (const p of g.ends!) expectClose(p[1], 30, 1e-9);
    // The circle follows A's edit.
    const circle = view(ops, b.feature).curves.find((c) => c.type === "circle" && c.link !== undefined)!;
    expectClose(geom(view(ops, b.feature), circle.id).center!, [25, 15], 1e-9);
  });

  // Value: protects=a fillet rebound onto a later extrude is built right after it, so a projection between that extrude
  // and the next fillet reads the rebound fillet's body: the corner edge it rounded is gone and the projection is refused,
  // as it would be had the fillet been made there; fails_when=bodyAt files the rebound fillet at its own (earlier) place in
  // the log and returns the later extrude's sharp body, so the projection silently keeps an edge the model has rounded;
  // why_new=/ship pass-2 Red Team finding; seam=replay buildBody's bodyHistory order; no_claim=none.
  it("reads a fillet rebound onto a later extrude as standing after that extrude", () => {
    const ops = new DesignOps(kernel, solver);
    const e1 = box(ops, { name: "Box" }).extrude;
    const corner = "side:l1|side:l2";
    const fa = must(ops.solid.fillet({ edges: [{ step: e1.feature, role: corner }], radius: 2 }, meta(ops, "a corner")));
    must(ops.retract(e1.feature, meta(ops, "orphan it")));
    const e2 = must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "extrude again")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const p = must(ops.sketch.project({ refs: [{ edge: { step: e2.feature, role: corner } }] }, meta(ops, "e2's corner edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.fillet({ edges: { all: e2.feature }, radius: 0.5 }, meta(ops, "soften everything")));
    expect(ops.getState().steps.find((x) => x.stepId === p.feature)!.status).toBe("ok");
    const key = ops.getState().conflicts.find((c) => c.ownerStep === fa.feature)!.conflictKey;
    must(ops.resolve(key, { rebind: { step: e2.feature, role: corner } }, meta(ops, "the corner onto e2")));
    // The rebound fillet now stands right after e2, before the projection: the corner edge is rounded away, and the
    // projection is a conflict a rebind or a retract answers.
    expect(ops.getState().steps.find((x) => x.stepId === fa.feature)!.status).toBe("ok");
    expect(ops.getState().steps.find((x) => x.stepId === p.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining("no longer on Box") });
    // The conflict names the edges still on the body, and a rebind to one of them answers it.
    const c = ops.getState().conflicts.find((x) => x.ownerStep === p.feature)!;
    expect(c.candidates).not.toContain(corner);
    expect(c.candidates).toContain("side:l3|top");
    must(ops.resolve(c.conflictKey, { rebind: { step: e2.feature, role: "side:l3|top" } }, meta(ops, "the back top edge instead")));
    expect(ops.getState().steps.find((x) => x.stepId === p.feature)!.status).toBe("ok");
  });

  // Value: protects=a Project step keeps geometry whose source is gone only while the Break Link it relies on frees it:
  // when an amend makes that Break Link fail (what it names is deleted first), retracting the source makes the step a
  // conflict again rather than leaving a stale link; fails_when=detachedRefs counts every later Break Link on the path as
  // freeing, so the step stays ok with an orphaned link; why_new=/ship review (outside voice); seam=replay relied;
  // no_claim=steps between the two that built on the kept geometry.
  it("conflicts again when the Break Link a kept projection relied on fails", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const p = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back top edge")));
    const projected = p.created!.curves[0]!;
    const drawn = must(ops.sketch.line({ points: [[0, -10], [10, -10]] }, meta(ops, "a line"))).created!.curves[0]!;
    const del = must(ops.sketch.delete({ entities: [drawn] }, meta(ops, "remove it")));
    must(ops.sketch.breakLink({ entities: [projected] }, meta(ops, "free the edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    expect(ops.getState().conflicts).toEqual([]);
    must(ops.amend(del.feature, { entities: [projected] }, meta(ops, "remove the projected edge instead")));
    expect(ops.getState().steps.find((x) => x.command === "sketch.break_link")!.status).not.toBe("ok");
    expect(ops.getState().conflicts.map((c) => c.ownerStep)).toEqual([p.feature]);
  });

  // Value: protects=a fillet's faces, edges and corners carry roles (the faces it trims keep theirs, a round is named
  // after the edge it replaced, upstream F<feature>:blend(<edge>)), so they are taken as a sketch plane and a projection
  // reference, and a position number is not a role of it; fails_when=the fillet numbers its faces by position again, or a
  // reference to its round is refused; why_new=/ship review (outside voice), then the fillet's names (red team);
  // seam=GeometryKernel.fillet names, cadops NAMED_STEPS; no_claim=a round OCCT splits in two.
  it("takes a fillet's faces and edges by their roles", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "round an edge")));
    expect(refused(ops.sketch.create({ plane: { face: { step: f.feature, role: "face:0" } } }, meta(ops, "on the fillet's face:0")), "UnresolvedReference").context["candidates"]).toContain("top");
    must(ops.sketch.create({ plane: { face: { step: f.feature, role: "top" } } }, meta(ops, "on the fillet's top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const rim = f.edges!.find((e) => e.role.includes(`${f.feature}:blend(side:l1|top)`) && e.role.includes("top"))!;
    must(ops.sketch.project({ refs: [{ edge: { step: f.feature, role: rim.role } }] }, meta(ops, "the round's top rim")));
    // The extrude's role reads the filleted body as it stands.
    must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "an edge the fillet left")));
  });

  // Value: protects=an amend of a sketch.create that moves its plane is checked and tried as Redefine Sketch Plane is: a
  // face of the body the sketch itself builds is refused (no entry logged), and a face picked by index is recorded by its
  // role; fails_when=the generic amend commits the plane and the sketch, its steps and its body drop out (a cycle);
  // why_new=/ship review (Red Team); seam=cadops replane; no_claim=keepFacing (Redefine's own test).
  it("checks an amend of a sketch's plane as Redefine Sketch Plane does", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const sketch = ops.foldedSteps().find((x) => x.command === "sketch.create")!.stepId;
    const entries = ops.entries().length;
    expect(refused(ops.amend(sketch, { plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "onto its own body")), "BadParams").what).toContain("before sketch");
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
    const top = ops.getState().steps.find((x) => x.stepId === extrude.feature)!.topology!.faces.find((x) => x.role === "top")!;
    const sk2 = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a second sketch")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(sk2.feature, { plane: { face: { step: extrude.feature, index: top.index } } }, meta(ops, "onto the top, by index")));
    expect(ops.foldedSteps().find((x) => x.stepId === sk2.feature)!.params["plane"]).toEqual({ face: { step: extrude.feature, role: "top" } });
  });

  // Value: protects=a rebind of a sketch's face conflict is tried before it lands: a curved face, which a sketch cannot
  // sit on, is refused with no entry logged and the conflict left open; fails_when=resolve appends it untried, the sketch
  // fails as curved and its steps are skipped with no conflict left to answer; why_new=/ship review (testing specialist);
  // seam=cadops resolve trial; no_claim=a projection's rebind (same trial).
  it("refuses to rebind a sketch's face conflict onto a curved face", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [6, 6] }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    const key = ops.getState().conflicts[0]!.conflictKey;
    const entries = ops.entries().length;
    expect(refused(ops.resolve(key, { rebind: { step: disc.feature, role: "side:c1" } }, meta(ops, "the rim")), "BadParams").what).toContain("curved");
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().conflicts.map((c) => c.conflictKey)).toEqual([key]);
  });

  // Value: protects=geometry that no longer follows its source survives the source going: a projection made with
  // projection_link: false, or whose link a later Break Link frees (by id or by an entity), keeps its recorded curve when
  // the body's extrude is retracted, and the Break Link still finds its link, live and on a fresh replay;
  // fails_when=replay reads every reference again, so the step conflicts, its curve disappears and Break Link fails with
  // "no link j1"; why_new=/ship outside-voice finding; seam=replay readRefs detachedRefs; no_claim=a link still live.
  it("keeps detached geometry when its source is retracted", () => {
    for (const mode of ["unlinked", "by id", "by entity"] as const) {
      const ops = new DesignOps(kernel, solver);
      const { extrude } = plate(ops);
      const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }], ...(mode === "unlinked" ? { projection_link: false } : {}) }, meta(ops, "the back top edge")));
      if (mode === "by id") must(ops.sketch.breakLink({ link: "j1" }, meta(ops, "free it")));
      if (mode === "by entity") must(ops.sketch.breakLink({ entities: [r.created!.curves[0]!] }, meta(ops, "free it")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const line = () => geom(view(ops, sk.feature), r.created!.curves[0]!);
      const was = line();
      must(ops.retract(extrude.feature, meta(ops, "no plate")));
      expect(ops.getState().steps.filter((x) => x.status !== "ok" && x.status !== "retracted").map((x) => `${mode}: ${x.command} ${x.status}`)).toEqual([]);
      expect(ops.getState().conflicts, mode).toEqual([]);
      expect(line()).toEqual(was);
      expect(linked(view(ops, sk.feature)), mode).toEqual([]);
      const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
      expect(geom(view(fresh, sk.feature), r.created!.curves[0]!)).toEqual(was);
    }
    // A link still live conflicts as before.
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back top edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    expect(ops.getState().conflicts).toHaveLength(1);
  });

  // Value: protects=a projected edge is read from the body as it stands: one a fillet before the projection removed is
  // gone (the step fails), not projected from the body the edge was first built on; fails_when=the fallback to the
  // producer's own body projects a sharp edge the model no longer has; why_new=review finding; seam=projectedGeometry.ts readLink
  // edge; no_claim=faces split by a later step (their inside point may land in the cut).
  it("refuses an edge a fillet removed before the projection", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(ops, "round the back top edge")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const e = refused(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the edge the fillet took")), "BadParams");
    expect(e.what).toContain("no longer on");
  });
});

describe("picked regions across projected references", () => {
  // Value: protects=upstream #5302 (16286249): a drawn rectangle the projected outline of the face cuts in two is one
  // region to pick: a pick of either piece extrudes the whole rectangle (1000 mm³, not 500), and the face's own region
  // around it is not taken; fails_when=only the piece under the pick is extruded, or the face region joins it;
  // why_new=port; seam=cadops extrudeDecision → sketch/linkRegions.ts; no_claim=a counterbore's rim inside the profile
  // (no cut is ported to build one).
  it("extrudes the whole drawn profile when projected curves cut it", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "side:l1" } } }, meta(ops, "on the front")));
    must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "side:l1" } }] }, meta(ops, "its border")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [20, 30] }, meta(ops, "a tab over the top edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.sketches().at(-1)!.profiles.length).toBe(3);
    const e = must(ops.solid.extrude({ distance: 5, profiles: [{ point: [15, 15] }], name: "Tab" }, meta(ops, "the tab")));
    expectClose(must(ops.inspect.measure({ body: "Tab" })).bodies[0]!.measures.volume_mm3, 1000);
    // The step records both pieces by their curves.
    const recorded = ops.foldedSteps().find((s) => s.stepId === e.feature)!.picks!;
    expect(recorded).toHaveLength(2);
  });
});

describe("conflict resolution for every kind of reference", () => {
  /** A plate, a second box, a sketch with the reference projected, and the plate's extrude retracted: one conflict. */
  function conflicted(ref: (plate: string, sketch: string) => unknown) {
    const ops = new DesignOps(kernel, solver);
    const source = must(ops.sketch.create({ plane: "XY", name: "Source" }, meta(ops, "a source sketch")));
    must(ops.sketch.line({ points: [[0, 0], [20, 10]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const other = must(ops.sketch.create({ plane: "XY", name: "Other" }, meta(ops, "another source")));
    must(ops.sketch.line({ points: [[5, 5], [25, 15]] }, meta(ops, "another line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const { extrude } = box(ops, { name: "Plate" });
    const small = box(ops, { p0: [0, 0], p1: [10, 10], distance: 5, name: "Small" }).extrude;
    const sk = must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const p = must(ops.sketch.project({ refs: [ref(extrude.feature, source.feature)] }, meta(ops, "the reference")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return { ops, extrude: extrude.feature, small: small.feature, source: source.feature, other: other.feature, sketch: sk.feature, project: p.feature };
  }

  // Value: protects=the state matrix of conflict resolution: for an edge, face, corner, body, sketch curve and sketch point,
  // the source gone is one conflict keyed by the reference, a rebind of the same kind closes it and the projection reads
  // the new source, and a retract takes the projection off the path; fails_when=a kind's rebind is refused or checked as an
  // edge, or a retract leaves the conflict open; why_new=the /ship state-machines review found these cells untested;
  // seam=cadops resolve → replay readRefs; no_claim=the sketch on a face (tested on its own above).
  const kinds: [string, (plate: string, source: string) => unknown, (small: string, other: string) => { step: string; role?: string }][] = [
    ["edge", (p) => ({ edge: { step: p, role: "side:l3|top" } }), (s) => ({ step: s, role: "side:l3|top" })],
    ["face", (p) => ({ face: { step: p, role: "top" } }), (s) => ({ step: s, role: "top" })],
    ["vertex", (p) => ({ vertex: { step: p, role: "side:l2|side:l3|top" } }), (s) => ({ step: s, role: "side:l2|side:l3|top" })],
    ["body", (p) => ({ body: { step: p } }), (s) => ({ step: s })],
    ["curve", (_p, src) => ({ sketch: src, curve: "l1" }), (_s, o) => ({ step: o, role: "l1" })],
    ["point", (_p, src) => ({ sketch: src, point: "l1.end" }), (_s, o) => ({ step: o, role: "l1.end" })],
  ];
  for (const [kind, ref, to] of kinds) {
    it(`${kind}: a gone source conflicts, a rebind of the same kind closes it, a retract takes the step off`, () => {
      for (const action of ["rebind", "retract"] as const) {
        const c = conflicted(ref);
        must(c.ops.retract(kind === "curve" || kind === "point" ? c.source : c.extrude, meta(c.ops, "the source goes")));
        const open = c.ops.getState().conflicts;
        expect(open.map((x) => x.ownerStep)).toEqual([c.project]);
        const choice = action === "rebind" ? { rebind: to(c.small, c.other) } : { retract: true as const };
        must(c.ops.resolve(open[0]!.conflictKey, choice, meta(c.ops, action)));
        expect(c.ops.getState().conflicts).toEqual([]);
        const status = c.ops.getState().steps.find((s) => s.stepId === c.project)!.status;
        expect(status).toBe(action === "rebind" ? "ok" : "retracted");
      }
    });
  }

  // Value: protects=a rebind must name geometry made before the projection's sketch and not the sketch itself, as replay
  // reads it (an edge's rebind too); fails_when=such a rebind is accepted and the step fails on replay; why_new=the /ship
  // review found the order checked against the projection step, and no check at all for an edge; seam=cadops rebindError;
  // no_claim=a fillet's rebind (it may name a later producer, unchanged).
  it("refuses a rebind to a later body or to the sketch's own curve", () => {
    const c = conflicted((p) => ({ edge: { step: p, role: "side:l3|top" } }));
    const later = box(c.ops, { p0: [0, 0], p1: [5, 5], distance: 2, name: "Later" }).extrude;
    must(c.ops.retract(c.extrude, meta(c.ops, "no plate")));
    const key = c.ops.getState().conflicts[0]!.conflictKey;
    const e = refused(c.ops.resolve(key, { rebind: { step: later.feature, role: "side:l3|top" } }, meta(c.ops, "a later box")), "BadParams");
    expect(e.what).toContain("before");
    refused(c.ops.resolve(key, { rebind: { step: c.sketch, role: "l1" } }, meta(c.ops, "itself")), "BadParams");
    must(c.ops.resolve(key, { rebind: { step: c.small, index: 0 } }, meta(c.ops, "an earlier edge, by index")));
    expect(c.ops.getState().conflicts).toEqual([]);
  });

  // Value: protects=a retract answering any one reference takes the step off, even when an earlier reference is gone too;
  // fails_when=replay stops at the first gone reference and raises a new conflict for it instead; why_new=the /ship Red Team
  // found the retract skipped; seam=replay readRefs; no_claim=a rebind on one reference with another gone (that conflict stays open).
  it("keeps a step retracted when another of its references goes later", () => {
    const c = conflicted((_p, src) => ({ sketch: src, curve: "l1" }));
    const ops = c.ops;
    // A second projection that reads both sources: the curve first, the plate's top second.
    must(ops.sketch.edit({ sketch: c.sketch }, meta(ops, "back up high")));
    const both = must(ops.sketch.project({ refs: [{ sketch: c.source, curve: "l1" }, { face: { step: c.extrude, role: "top" } }] }, meta(ops, "both")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(c.extrude, meta(ops, "no plate")));
    const plateGone = ops.getState().conflicts.filter((x) => x.ownerStep === both.feature);
    expect(plateGone).toHaveLength(1);
    must(ops.resolve(plateGone[0]!.conflictKey, { retract: true }, meta(ops, "drop it")));
    must(ops.retract(c.source, meta(ops, "no source either")));
    expect(ops.getState().conflicts.filter((x) => x.ownerStep === both.feature)).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === both.feature)!.status).toBe("retracted");
  });

  // Value: protects=a rebuilt link's new pieces keep their ids when later steps mint (named after the link, not counted);
  // fails_when=a step drawn from a rebuilt point fails, or the next drawing renumbers the rebuilt pieces; why_new=the /ship
  // Red Team reproduced it (a line from a rebuilt hole's centre failed with "no sketch point"); seam=link.ts rebuildLink;
  // no_claim=none.
  it("keeps a rebuilt link's ids when later steps draw on them", () => {
    const ops = new DesignOps(kernel, solver);
    const outline = must(ops.sketch.create({ plane: "XY" }, meta(ops, "the plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "40 by 30")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "10 thick")));
    const sk = must(ops.sketch.create({ plane: { face: { step: plate.feature, role: "top" } } }, meta(ops, "on the top")));
    must(ops.sketch.project({ refs: [{ face: { step: plate.feature, role: "top" } }] }, meta(ops, "the border")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch: outline.feature }, meta(ops, "back to the plate")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 3 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const rebuilt = () => ops.sketches().find((k) => k.stepId === sk.feature)!;
    const circle = rebuilt().curves.find((c) => c.type === "circle" && c.link !== undefined)! as { id: string; center: string };
    must(ops.sketch.edit({ sketch: sk.feature }, meta(ops, "back to the top")));
    must(ops.sketch.line({ points: [circle.center, [30, 25]] }, meta(ops, "a line from the hole's centre")));
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 1 }, meta(ops, "another circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command} ${s.error}`)).toEqual([]);
    expect(rebuilt().curves.find((c) => c.id === circle.id)?.type).toBe("circle");
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
  });
});

describe("sketch.intersect and sketch.include_3d", () => {
  // Value: protects=a body cut by the sketch plane gives its section (upstream intersect_cuts_a_body_with_the_sketch_plane:
  // a cylinder's circle, one profile); an edge crossing the plane gives a point; a face gives the section of that face
  // alone (one line, not the body's four), and a face the plane misses is refused; fails_when=the section is offset or
  // missing, or a face reference cuts the whole body (kernel.section's faceAt ignored); why_new=the face form of Intersect
  // had no test (only bodies and edges); seam=kernel.section, projectedGeometry.ts crossings; no_claim=sections through curved faces
  // at an angle.
  it("cuts a body and an edge with the sketch plane", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 7 }, meta(ops, "r 7")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const cyl = must(ops.solid.extrude({ distance: 30, name: "Cylinder" }, meta(ops, "30 tall")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 12], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "12 up")));
    const r = must(ops.sketch.intersect({ refs: [{ body: { step: cyl.feature } }] }, meta(ops, "the section")));
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.type).toBe("circle");
    expectClose(g.r!, 7);
    expect(view(ops).profiles).toHaveLength(1);
    must(ops.sketch.cancel({}, meta(ops, "again")));
    const { extrude } = box(ops, { p0: [20, 0], p1: [30, 10], name: "Block" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 12], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "12 up")));
    const p = must(ops.sketch.intersect({ refs: [{ edge: { step: extrude.feature, role: "side:l1|side:l2" } }], construction: true }, meta(ops, "where the corner crosses")));
    expect(p.created!.curves).toEqual([]);
    expectClose([...view(ops).points.find((q) => q.id === p.created!.points[0])!.pos], [30, 0]);
    const again = refused(ops.sketch.intersect({ refs: [{ edge: { step: extrude.feature, role: "side:l1|side:l2" } }] }, meta(ops, "again")), "BadParams");
    expect(again.what).toContain("already intersected");
    // The block's front face (y = 0) cut at z = 12: the one line across it, from x = 20 to 30.
    const f = must(ops.sketch.intersect({ refs: [{ face: { step: extrude.feature, role: "side:l1" } }] }, meta(ops, "the front face's section")));
    expect(f.created!.curves).toHaveLength(1);
    const line = geom(view(ops), f.created!.curves[0]!);
    expect(line.type).toBe("line");
    for (const q of line.ends!) expectClose(q[1], 0, 1e-9);
    expect(line.ends!.map((q) => q[0]).sort((a, b) => a - b)).toEqual([20, 30].map((x) => expect.closeTo(x, 9)));
    // The block's top (z = 20) does not reach the plane.
    const miss = refused(ops.sketch.intersect({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face")), "BadParams");
    expect(miss.what).toContain("does not meet");
  });

  // Value: protects=Intersect reads a face from the body as it stands, as Project does: a face a step before the sketch
  // took off the body is refused as gone, not as missing the plane; fails_when=Intersect sections the producer's face
  // without checking it is still there and says "does not meet this sketch plane"; why_new=/code-review finding;
  // seam=projectedGeometry.ts readLink face; no_claim=a real kernel removing a face (a stub kernel stands in, as for a sketch on one).
  it("refuses to intersect a face a step before it removed, as gone", () => {
    const filleted = new WeakSet<object>();
    const gone: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      fillet: (...a) => { const r = kernel.fillet(...a); filleted.add(r.body); return r; },
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate: (b, p, t) => kernel.tessellate(b, p, t),
      // The front face (y = 0) is gone from a filleted body.
      faceGeometry: (b, at) => (filleted.has(b) && Math.abs(at[1]) < 1e-9 ? null : kernel.faceGeometry(b, at)),
    };
    const ops = new DesignOps(gone, solver);
    const { extrude } = plate(ops);
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(ops, "round the back top edge")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 12], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "12 up")));
    const e = refused(ops.sketch.intersect({ refs: [{ face: { step: extrude.feature, role: "side:l1" } }] }, meta(ops, "the front face's section")), "BadParams");
    expect(e.what).toContain("no longer on");
    expect(e.what).not.toContain("does not meet");
  });

  // Value: protects=Include 3D takes an edge in the sketch plane as itself and refuses one that leaves the plane with a
  // typed error (3D curves are not ported); fails_when=an off-plane edge is flattened silently; why_new=port;
  // seam=projectedGeometry.ts readLink include; no_claim=3D wires.
  it("includes an edge in the plane and refuses one that leaves it", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the top")));
    const r = must(ops.sketch.include3d({ refs: [{ edge: { step: extrude.feature, role: "side:l1|top" } }] }, meta(ops, "the front top edge")));
    expect(r.created!.curves).toHaveLength(1);
    // The front top edge lies in the top face's plane: included as itself, from (0, 0) to (40, 0) on the face's frame.
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.ends!.map((p) => [Math.round(p[0] * 1e9) / 1e9, Math.round(p[1] * 1e9) / 1e9]).sort((a, b) => a[0]! - b[0]!)).toEqual([[0, 0], [40, 0]]);
    const e = refused(ops.sketch.include3d({ refs: [{ edge: { step: extrude.feature, role: "side:l1|side:l2" } }] }, meta(ops, "a vertical edge")), "BadParams");
    expect(e.context["cause"]).toBe("not_ported");
  });
});

describe("a sketch on a face, and sketch.redefine", () => {
  // Value: protects=a sketch on a flat face sits on it (upstream's face frame: origin where the world origin lands, x along
  // world X on a horizontal face), refuses a curved face and flip, and moves with the face when its step is amended;
  // fails_when=the sketch stays where the face was; why_new=owner decision 2026-11-19 (port sketch-on-face); seam=replay
  // sketchPlane, sketchplane.ts faceFrame; no_claim=auto-projection of the face's edges (sketch.auto_project, not in scope).
  it("puts a sketch on a face and moves it with the face", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the top")));
    expect(view(ops).frame).toEqual({ origin: [0, 0, 20], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Boss" }, meta(ops, "the boss")));
    expectClose(ops.inspect.measure({ body: "Boss" }).ok ? must(ops.inspect.measure({ body: "Boss" })).bodies[0]!.measures.bbox.max[2] : 0, 25);
    must(ops.amend(extrude.feature, { distance: 30 }, meta(ops, "a thicker plate")));
    expectClose(must(ops.inspect.measure({ body: "Boss" })).bodies[0]!.measures.bbox.max[2], 35);
    expect(ops.foldedSteps().find((s) => s.stepId === sk.feature)!.params["plane"]).toEqual({ face: { step: extrude.feature, role: "top" } });
    // A side face: its normal out of the material, x the horizontal direction Z × n.
    must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "side:l1" } } }, meta(ops, "on the front")));
    const f = view(ops).frame;
    expectClose([...f.normal], [0, -1, 0]);
    expectClose([...f.xDir], [1, 0, 0]);
    must(ops.sketch.cancel({}, meta(ops, "no")));
    refused(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } }, flip: "x" }, meta(ops, "flip a face")), "BadParams");
    refused(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "side:l9" } } }, meta(ops, "no such face")), "UnresolvedReference");
  });

  // Value: protects=a curved face is refused as the sketch lands (no failed step in the log), and a sketch on a face whose
  // step is retracted is a conflict keyed by the face (§7) that a rebind to another body's face answers, the sketch moving
  // onto it; fails_when=the create trial is dropped (a failed step is logged), or replay keeps the sketch where the face
  // was or fails it instead of a conflict; why_new=the face test covers flip and a missing role only, not sketchPlane's
  // curved, conflict and rebind branches; seam=cadops sketch.create trial, replay sketchPlane; no_claim=a retract answer.
  it("refuses a curved face, and conflicts when the face's step goes until a rebind moves it", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    const entries = ops.entries().length;
    const curved = refused(ops.sketch.create({ plane: { face: { step: disc.feature, role: "side:c1" } } }, meta(ops, "on the rim")), "BadParams");
    expect(curved.what).toContain("curved");
    expect(ops.entries()).toHaveLength(entries);
    const { extrude } = plate(ops);
    const small = box(ops, { p0: [0, 0], p1: [10, 10], distance: 5, name: "Small" }).extrude;
    const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [6, 6] }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    const c = ops.getState().conflicts;
    expect(c.map((x) => x.conflictKey)).toEqual([`${sk.feature}:${extrude.feature}:top`]);
    const rebind = ops.resolve(c[0]!.conflictKey, { rebind: { step: small.feature, role: "top" } }, meta(ops, "the small box's top"));
    expect(rebind.ok ? "accepted" : `${rebind.error.code}: ${rebind.error.what}`, "a face conflict is answered by a rebind to a face").toBe("accepted");
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.sketches().find((k) => k.stepId === sk.feature)!.frame.origin).toEqual([0, 0, 5]);
  });

  // Value: protects=a sketch on a face whose face a step before it removed is a conflict keyed by the face (owner decision
  // 2026-11-21: not built on a plane the model no longer has, and asked about as a retracted face is), whose candidates
  // are the faces still there, and a rebind to one moves the sketch onto it; the face is read from the body as it stands,
  // not from the body its extrude first built; fails_when=sketchPlane falls back to the producer's own body (the sketch
  // stays on a ghost plane), fails the step instead of a conflict, or offers the gone face; why_new=review finding;
  // seam=replay sketchPlane, with a kernel stub that reports the front face gone from the filleted body (OCCT cannot
  // fillet a face away whole); no_claim=a face only split by a later step.
  it("makes a sketch on a face a step before it removed a conflict, which a rebind answers", () => {
    const filleted = new WeakSet<object>();
    const gone: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      fillet: (...a) => { const r = kernel.fillet(...a); filleted.add(r.body); return r; },
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate: (b, p, t) => kernel.tessellate(b, p, t),
      // The front face (y = 0) is gone from a filleted body.
      faceGeometry: (b, at) => (filleted.has(b) && Math.abs(at[1]) < 1e-9 ? null : kernel.faceGeometry(b, at)),
    };
    // Live: the sketch is refused as it lands, naming the faces still there.
    const live = new DesignOps(gone, solver);
    const { extrude } = plate(live);
    must(live.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(live, "round the back top edge")));
    const e = refused(live.sketch.create({ plane: { face: { step: extrude.feature, role: "side:l1" } } }, meta(live, "on the front")), "UnresolvedReference");
    expect(e.fix).toContain("side:l2");
    expect(e.fix).not.toMatch(/side:l1(,|$)/);
    // Replayed: a log whose face was there when it was written makes the sketch a conflict.
    const ops = new DesignOps(kernel, solver);
    const built = plate(ops);
    must(ops.solid.fillet({ edges: [{ step: built.extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(ops, "round the back top edge")));
    const sk = must(ops.sketch.create({ plane: { face: { step: built.extrude.feature, role: "side:l1" } } }, meta(ops, "on the front")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [6, 6] }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const replayed = DesignOps.fromEntries(gone, solver, ops.entries().map((x) => x.entry));
    expect(replayed.getState().steps.find((x) => x.stepId === sk.feature)).toMatchObject({ status: "conflict" });
    const [c] = replayed.getState().conflicts;
    expect(c!.conflictKey).toBe(`${sk.feature}:${built.extrude.feature}:side:l1`);
    expect(c!.candidates).toContain("side:l2");
    expect(c!.candidates).not.toContain("side:l1");
    // A rebind to the right side moves the sketch onto it.
    must(replayed.resolve(c!.conflictKey, { rebind: { step: built.extrude.feature, role: "side:l2" } }, meta(replayed, "onto the right side")));
    expect(replayed.getState().conflicts).toEqual([]);
    expect(replayed.getState().steps.find((x) => x.stepId === sk.feature)!.status).toBe("ok");
    expectClose(replayed.sketches().find((k) => k.stepId === sk.feature)!.frame.normal, [1, 0, 0]);
  });

  // Value: protects=a retract answering a sketch-on-face conflict takes the sketch, and what is drawn in it, off the path;
  // fails_when=resolve's linked branch refuses the retract or replay keeps the sketch failing; why_new=the /ship state-
  // machine specialist (pass 2) found the cell untested; seam=cadops resolve → replay sketchPlane; no_claim=its rebind.
  it("takes a sketch on a face off the path when its conflict is answered by a retract", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [6, 6] }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    const [c] = ops.getState().conflicts;
    must(ops.resolve(c!.conflictKey, { retract: true }, meta(ops, "drop the sketch")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === sk.feature)!.status).toBe("retracted");
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  // Value: protects=a rebind may name a sketch by its name, as a projection may, and lands under the sketch's step id;
  // fails_when=resolve compares the name with step ids and refuses an earlier sketch as later; why_new=the /ship
  // adversarial reader (Step 11) found the refusal misleading; seam=cadops sketchNamed; no_claim=two sketches of one name.
  it("takes a rebind that names the sketch by its name", () => {
    const ops = new DesignOps(kernel, solver);
    const source = must(ops.sketch.create({ plane: "XY", name: "Source" }, meta(ops, "a source")));
    must(ops.sketch.line({ points: [[0, 0], [20, 10]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY", name: "Other" }, meta(ops, "another source")));
    must(ops.sketch.line({ points: [[5, 5], [25, 15]] }, meta(ops, "another line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const p = must(ops.sketch.project({ refs: [{ sketch: source.feature, curve: "l1" }] }, meta(ops, "the line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(source.feature, meta(ops, "no source")));
    const [c] = ops.getState().conflicts;
    must(ops.resolve(c!.conflictKey, { rebind: { step: "Other", role: "l1" } }, meta(ops, "the other sketch's line")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === p.feature)!.status).toBe("ok");
  });

  // Value: protects=Redefine is tried before it lands: a plane on which a step of the sketch would fail (a projected rim
  // that becomes an ellipse) is refused, naming the step, and the log does not grow; fails_when=the redefine's dry run is
  // dropped and an amend lands that fails the projection; why_new=the redefine tests cover planes that work only;
  // seam=cadops sketch.redefine draft; no_claim=a step that would become a conflict or a skip there.
  it("refuses a redefine on which a step of the sketch would fail", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    const sk = must(ops.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above it")));
    const p = must(ops.sketch.project({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "the rim")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const entries = ops.entries().length;
    const s = Math.SQRT1_2;
    const e = refused(ops.sketch.redefine({ sketch: sk.feature, plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, s, s] } }, meta(ops, "tilt it")), "BadParams");
    expect(e.what).toContain(`sketch.project ${p.feature}`);
    expect(e.what).toContain("ellipse");
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
  });

  // Value: protects=upstream redefined_sketch_moves_its_extrude: XY to XZ moves the extrude (sketch y along -Z); a bad plane
  // or sketch is refused; the move is an amend of sketch.create, not a step of its own (owner decision 2026-11-19);
  // fails_when=redefine appends an op or leaves the body; why_new=port; seam=cadops.sketch.redefine; no_claim=none.
  it("moves a sketch and its extrude to another plane, as an amend", () => {
    const ops = new DesignOps(kernel, solver);
    const { sketch } = box(ops, { p1: [10, 20], distance: 5 });
    const bbox = () => must(ops.inspect.measure({})).bodies[0]!.measures.bbox;
    expectClose(bbox().max[2], 5);
    const steps = ops.foldedSteps().length;
    must(ops.sketch.redefine({ sketch: sketch.feature, plane: "XZ" }, meta(ops, "stand it up")));
    expect(ops.foldedSteps()).toHaveLength(steps);
    expect(ops.entries().at(-1)!.entry.kind).toBe("amend");
    expectClose(bbox().max[2], 0);
    expectClose(bbox().min[2], -20);
    refused(ops.sketch.redefine({ sketch: sketch.feature, plane: "nope" }, meta(ops, "a bad plane")), "BadParams");
    refused(ops.sketch.redefine({ sketch: "999", plane: "XY" }, meta(ops, "a bad sketch")), "BadParams");
  });

  // Value: protects=a sketch.create amended with `flip: true` (which the typed call takes) replays, turned about the axis
  // the typed call would have recorded (flipAxis), live and on a fresh replay; fails_when=replay accepts only "x", "y" and
  // false, so the amend commits and then fails the sketch and everything built from it; why_new=review finding;
  // seam=replay sketchPlane → sketchplane.ts flipAxis; no_claim=none.
  it("replays a sketch amended with flip: true", () => {
    const ops = new DesignOps(kernel, solver);
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 20] }, meta(ops, "10 by 20")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(sk.feature, { flip: true }, meta(ops, "turned over")));
    expect(ops.getState().steps.map((s) => s.status)).toEqual(["ok", "ok", "ok"]);
    // XY's y axis does not climb: true turns it about x (y and the normal reversed).
    const f = view(ops, sk.feature).frame;
    expectClose([...f.xDir, ...f.yDir, ...f.normal], [1, 0, 0, 0, -1, 0, 0, 0, -1]);
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(["ok", "ok", "ok"]);
  });

  // Value: protects=replay refuses a flip on a face as the typed call does (upstream flip_param: a face already faces
  // outward), so a log written by hand never builds a sketch facing into the material; fails_when=sketchPlane applies the
  // flip and the sketch builds upside down; why_new=/code-review finding; seam=replay sketchPlane; no_claim=none.
  it("refuses a flip on a face when a log carries one", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    const sk = must(ops.sketch.create({ plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "on the top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const entries = ops.entries().map((e) => e.entry).map((e) => ("stepId" in e && e.stepId === sk.feature && "params" in e ? { ...e, params: { ...e.params, flip: true } } : e));
    const fresh = DesignOps.fromEntries(kernel, solver, entries);
    expect(fresh.getState().steps.find((x) => x.stepId === sk.feature)).toMatchObject({ status: "failed", error: expect.stringContaining("a face already faces outward") });
  });

  // Value: protects=upstream redefined_sketch_keeps_facing_the_way_it_did (#12705, #11467): a sketch drawn facing the viewer
  // on XZ keeps facing the way it did on a plane that faces the other way (the flip it took is recorded), back on XZ it
  // is where it started, an explicit flip is taken as given, `flip: false` takes the plane's own side; fails_when=the sketch
  // turns upside down or back to front; why_new=port of #12705; seam=sketchplane.ts keepFacing; no_claim=construction
  // planes (an explicit frame stands in for upstream's Front30).
  it("keeps the sketch facing the way it did", () => {
    const ops = new DesignOps(kernel, solver);
    const front30 = { origin: [0, 30, 0], x_dir: [1, 0, 0], y_dir: [0, 0, -1] };
    const sk = must(ops.sketch.create({ plane: "XZ", flip: "x" }, meta(ops, "facing the viewer")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 20] }, meta(ops, "10 by 20")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "5 thick")));
    const bbox = () => {
      const b = must(ops.inspect.measure({})).bodies[0]!.measures.bbox;
      return [b.min[1], b.max[1], b.min[2], b.max[2]];
    };
    const flip = () => ops.foldedSteps().find((s) => s.stepId === sk.feature)!.params["flip"];
    const before = bbox();
    expectClose(before, [-5, 0, 0, 20]);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: front30 }, meta(ops, "30 mm forward")));
    expect(flip()).toBe("x");
    expectClose(bbox(), [25, 30, 0, 20]);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: "XZ" }, meta(ops, "back")));
    expect(flip()).toBe("x");
    expectClose(bbox(), before);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: "XZ", flip: "y" }, meta(ops, "turned about y")));
    expect(flip()).toBe("y");
    expectClose(bbox(), [-5, 0, -20, 0]);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: { origin: [0, 10, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a plane facing the same way")));
    expect(flip()).toBeUndefined();
    expectClose(bbox(), [5, 10, 0, 20]);
    must(ops.sketch.redefine({ sketch: sk.feature, plane: front30, flip: false }, meta(ops, "its own side")));
    expect(flip()).toBeUndefined();
    expectClose(bbox(), [30, 35, -20, 0]);
    // §10: the recorded flips replay fresh from the log (the last redefine, and every one before it on the path).
    must(ops.sketch.redefine({ sketch: sk.feature, plane: "XZ" }, meta(ops, "back, keeping its facing")));
    const replayed = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    const b = must(replayed.inspect.measure({})).bodies[0]!.measures.bbox;
    expectClose([b.min[1], b.max[1], b.min[2], b.max[2]], bbox());
    refused(ops.sketch.redefine({ sketch: sk.feature, plane: "XZ", flip: "sideways" as never }, meta(ops, "sideways")), "BadParams");
  });

  // Value: protects=Redefine onto a face moves the sketch there; a face of a body built after the sketch is refused
  // (upstream: a new attachment may only depend on geometry before the sketch); fails_when=a cycle lands; why_new=port;
  // seam=cadops placedPlane; no_claim=none.
  it("redefines onto a face of an earlier body and refuses a later one", () => {
    const ops = new DesignOps(kernel, solver);
    const first = box(ops);
    const extrude = first.extrude;
    const second = box(ops, { p0: [5, 5], p1: [10, 10], distance: 3, name: "Peg" });
    must(ops.sketch.redefine({ sketch: second.sketch.feature, plane: { face: { step: extrude.feature, role: "top" } } }, meta(ops, "onto the plate")));
    expectClose(must(ops.inspect.measure({ body: "Peg" })).bodies[0]!.measures.bbox.min[2], 20);
    const e = refused(ops.sketch.redefine({ sketch: first.sketch.feature, plane: { face: { step: second.extrude.feature, role: "top" } } }, meta(ops, "onto a later body")), "BadParams");
    expect(e.what).toContain("before");
  });
});

describe("refusals and edge cases of reference geometry", () => {
  // Value: protects=every malformed or misdirected reference call is BadParams naming what was wrong, and appends nothing:
  // projectedGeometry.ts parseLinkRef's forms, Intersect given the origin or a plane, Break Link with neither link nor entities or on
  // unlinked geometry, an unknown sketch name; fails_when=a parse branch accepts a bad form, the Intersect kind filter or a
  // Break Link guard is dropped, or a refusal lands an entry; why_new=pass-1 tests reach only the happy forms and
  // "already projected"; seam=none; no_claim=the wording beyond the substrings checked.
  it("refuses malformed references and misdirected calls, appending nothing", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "10 up")));
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a drawn line")));
    const step = extrude.feature;
    const cases: [string, () => ReturnType<typeof ops.sketch.project>, string][] = [
      ["no refs", () => ops.sketch.project({ refs: [] }, meta(ops, "nothing")), "1 to 1000 references"],
      ["an unknown string", () => ops.sketch.project({ refs: ["W"] }, meta(ops, "W")), "\"origin\", \"X\", \"Y\" or \"Z\""],
      ["a number", () => ops.sketch.project({ refs: [7] }, meta(ops, "7")), "a reference: \"origin\""],
      ["two kinds at once", () => ops.sketch.project({ refs: [{ edge: { step, role: "side:l1|top" }, face: { step, role: "top" } }] }, meta(ops, "both")), "and nothing else"],
      ["an extra key in the step ref", () => ops.sketch.project({ refs: [{ edge: { step, role: "side:l1|top", at: 1 } }] }, meta(ops, "extra")), "the step that built the body"],
      ["a role and an index", () => ops.sketch.project({ refs: [{ face: { step, role: "top", index: 0 } }] }, meta(ops, "both names")), "the step that built the body"],
      ["a body with a role", () => ops.sketch.project({ refs: [{ body: { step, role: "top" } }] }, meta(ops, "body role")), "{body: {step}}: a step that built the body"],
      ["a sketch ref without curve or point", () => ops.sketch.project({ refs: [{ sketch: "Earlier" }] }, meta(ops, "bare sketch")), "needs `curve` or `point`"],
      ["a sketch ref with both", () => ops.sketch.project({ refs: [{ sketch: "Earlier", curve: "l1", point: "l1.start" }] }, meta(ops, "both")), "needs `curve` or `point`"],
      ["a sketch ref with another key", () => ops.sketch.project({ refs: [{ sketch: "Earlier", edge: "l1" }] }, meta(ops, "odd key")), "and nothing else"],
      ["an axis W", () => ops.sketch.project({ refs: [{ axis: "W" }] }, meta(ops, "W axis")), "a construction axis cannot be projected yet"],
      ["a plane AB", () => ops.sketch.project({ refs: [{ plane: "AB" }] }, meta(ops, "AB plane")), "a construction plane cannot be projected yet"],
      ["an unknown sketch", () => ops.sketch.project({ refs: [{ sketch: "Nope", curve: "c1" }] }, meta(ops, "no such sketch")), "no sketch `Nope`"],
      ["Intersect of the origin", () => ops.sketch.intersect({ refs: ["origin"] }, meta(ops, "the origin")), "what crosses the sketch plane"],
      ["Intersect of a plane", () => ops.sketch.intersect({ refs: [{ plane: "XZ" }] }, meta(ops, "XZ")), "what crosses the sketch plane"],
      ["Break Link of nothing", () => ops.sketch.breakLink({}, meta(ops, "no link")), "a link id (j1)"],
      ["Break Link of a drawn line", () => ops.sketch.breakLink({ entities: ["l1"] }, meta(ops, "not linked")), "l1 is not linked geometry"],
    ];
    const entries = ops.entries().length, revision = ops.getState().revision;
    for (const [name, run, says] of cases) {
      const e = refused(run(), "BadParams");
      expect(e.what, name).toContain(says);
    }
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().revision).toBe(revision);
  });

  // Value: protects=projectedGeometry.ts producer(): a model reference to a body built after the sketch is refused naming the order,
  // and a reference whose producer is on the path but did not build (its rectangle retracted) makes the step
  // skipped, not a conflict and not failed; fails_when=the order check is dropped (a cycle lands) or LinkSkipped is
  // reported as a conflict; why_new=pass-1 covers a later sketch's geometry and a retracted producer, not these two
  // branches; seam=none; no_claim=a producer that fails in the kernel (a retracted rectangle stands in for it).
  it("refuses a body built after the sketch, and skips a projection whose producer did not build", () => {
    const ops = new DesignOps(kernel, solver);
    const early = must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "an early sketch")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const later = box(ops);
    must(ops.sketch.edit({ sketch: early.feature }, meta(ops, "back to the early sketch")));
    const entries = ops.entries().length;
    const e = refused(ops.sketch.project({ refs: [{ edge: { step: later.extrude.feature, role: "side:l3|top" } }] }, meta(ops, "a later body's edge")), "BadParams");
    expect(e.what).toContain("comes after this sketch in the timeline");
    expect(ops.entries()).toHaveLength(entries);
    must(ops.sketch.finish({}, meta(ops, "done")));
    // A projection of the box's edge from a sketch after it, then the box's rectangle is retracted: the extrude has no
    // profile and builds nothing, so the projection waits (skipped) instead of asking for a rebind.
    const sk = must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: later.extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(later.rect.feature, meta(ops, "no outline")));
    const status = (id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
    expect(status(later.extrude.feature).status).not.toBe("ok");
    expect(status(r.feature).status).toBe("skipped");
    expect(ops.getState().conflicts).toEqual([]);
    expect(status(sk.feature).status).toBe("ok");
  });

  // Value: protects=sketchops applySketchEdit's link guard for Move and Mirror: Move of a linked curve is refused naming
  // Break Link; Move with copy and Mirror make copies that are the user's own (no link, points free) while the source stays
  // linked; fails_when=KEEPS_LINKS loses sketch.move, or a copy keeps the link (fixed, follows the model); why_new=pass-1
  // covers the guard for Trim only and never copies linked geometry; seam=none; no_claim=rotations and Fillet/Chamfer/Extend.
  it("refuses to move linked geometry and copies it as free geometry", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back edge")));
    const edge = r.created!.curves[0]!;
    const e = refused(ops.sketch.move({ entities: [edge], translate: [0, 5] }, meta(ops, "move it")), "BadParams");
    expect(e.what).toContain("Break Link");
    expect(e.what).toContain("Move");
    const before = new Set(view(ops).curves.map((c) => c.id));
    const copy = must(ops.sketch.move({ entities: [edge], translate: [0, 5], copy: true }, meta(ops, "a copy 5 up")));
    const axis = must(ops.sketch.line({ points: [[0, 50], [40, 50]] }, meta(ops, "a mirror line"))).created!.curves[0]!;
    const mirrored = must(ops.sketch.mirror({ entities: [edge], line: axis }, meta(ops, "its mirror image")));
    const v = view(ops);
    const fresh = v.curves.filter((c) => !before.has(c.id) && c.id !== axis);
    expect(fresh).toHaveLength(2);
    expect(fresh.every((c) => c.link === undefined)).toBe(true);
    const freshPoints = v.points.filter((p) => [...(copy.created!.points), ...(mirrored.created!.points)].includes(p.id));
    expect(freshPoints.length).toBeGreaterThan(0);
    expect(freshPoints.every((p) => !p.fixed && p.link === undefined)).toBe(true);
    const ys = fresh.map((c) => geom(v, c.id).ends!.map((p) => p[1]));
    expect(ys.map((y) => y.map((n) => Math.round(n * 1e6) / 1e6)).sort()).toEqual([[35, 35], [70, 70]]);
    // The source is still linked, where it was.
    expect(v.curves.find((c) => c.id === edge)!.link).toBeDefined();
    for (const p of geom(v, edge).ends!) expectClose(p[1], 30, 1e-9);
  });

  // Value: protects=projectedGeometry.ts projectCurve and crossings for faces and circles seen edge-on: a side face square to the sketch
  // plane projects as one line end to end (its vertical edges add nothing); a circle edge square to the plane intersects
  // in its two crossing points; a circle lying in the plane is refused for Intersect; fails_when=edge-on edges land as
  // degenerate lines, a crossing is lost or doubled, or the in-plane circle yields points; why_new=pass-1 covers an edge-on
  // circle for Project only; seam=none; no_claim=arcs crossing the plane at one end.
  it("projects a face seen edge-on as one line and intersects a circle square to the plane", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = plate(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above the plate")));
    const f = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "side:l1" } }] }, meta(ops, "the front face, edge-on")));
    const lines = f.created!.curves.map((id) => geom(view(ops), id)).filter((g) => g.type === "line");
    expect(lines).toHaveLength(f.created!.curves.length);
    const spans = lines.map((g) => g.ends!.map((p) => p[0]).sort((a, b) => a - b));
    expect(Math.min(...spans.map((s) => s[0]!))).toBeCloseTo(0, 9);
    expect(Math.max(...spans.map((s) => s[1]!))).toBeCloseTo(40, 9);
    for (const g of lines) for (const p of g.ends!) expectClose(p[1], 0, 1e-9);
    expect(lines.every((g) => Math.hypot(g.ends![0]![0] - g.ends![1]![0], g.ends![0]![1] - g.ends![1]![1]) > 1e-6)).toBe(true);
    must(ops.sketch.cancel({}, meta(ops, "again")));
    must(ops.sketch.create({ plane: "XY", name: "Disc" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [100, 0], radius: 5 }, meta(ops, "r 5")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a front sketch")));
    const x = must(ops.sketch.intersect({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "where the rim crosses XZ")));
    expect(x.created!.curves).toEqual([]);
    const pts = view(ops).points.filter((p) => x.created!.points.includes(p.id)).map((p) => [...p.pos]).sort((a, b) => a[0]! - b[0]!);
    expect(pts).toHaveLength(2);
    expectClose(pts.flat(), [95, -10, 105, -10], 1e-9);
    must(ops.sketch.cancel({}, meta(ops, "again")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "on the disc's top plane")));
    const flat = refused(ops.sketch.intersect({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "the rim in the plane")), "BadParams");
    expect(flat.what).toContain("lies in the sketch plane");
  });
});

describe("arcs, axes and other sketches' curves as references", () => {
  /** A 40 × 30 plate with 5 mm rounded corners, 10 thick: its top edge `side:a3|top` is the quarter arc about (35, 25, 10)
   *  from (40, 25) to (35, 30). */
  function rounded(ops: DesignOps): string {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a rounded plate")));
    must(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 30], radius: 5 }, meta(ops, "rounded 5")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return must(ops.solid.extrude({ distance: 10, name: "Rounded" }, meta(ops, "10 thick"))).feature;
  }

  // Value: protects=projectedGeometry.ts projectCurve for an arc seen edge-on: the line covers only as far as the arc reaches along it
  // (a quarter arc about x = 35 covers x 35..40 from the front), not its whole diameter; fails_when=the arc branch takes the
  // circle's -r..r span, so the line runs from x = 30; why_new=every edge-on test so far is a
  // whole circle (its no_claim names arcs seen edge-on); seam=none; no_claim=arcs that pass through a diameter end mid-sweep.
  it("projects an arc seen edge-on as the line it covers, not its circle's diameter", () => {
    const ops = new DesignOps(kernel, solver);
    const plateStep = rounded(ops);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a front sketch")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: plateStep, role: "side:a3|top" } }] }, meta(ops, "the back-right corner's top arc")));
    expect(r.created!.curves).toHaveLength(1);
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.type).toBe("line");
    // XZ's y runs along -Z: the top (z = 10) is at y = -10.
    for (const p of g.ends!) expectClose(p[1], -10, 1e-9);
    expectClose(g.ends!.map((p) => p[0]).sort((a, b) => a - b), [35, 40], 1e-6);
  });

  // Value: protects=projectedGeometry.ts crossings for an arc: of the two points where its circle crosses the sketch plane, only the
  // one on the arc's sweep is kept (the plane x = 37 meets the circle about (35, 25) at y = 25 ± √21; the quarter arc from
  // 0° to 90° holds only y = 25 + √21); fails_when=the sweep filter is dropped or measured from the wrong end, so a second
  // point lands off the edge or the true one is lost; why_new=Intersect is tested on lines and whole circles only (no arc);
  // seam=none; no_claim=arcs whose crossings fall on an end point.
  it("intersects an arc edge only where the arc itself crosses the plane", () => {
    const ops = new DesignOps(kernel, solver);
    const plateStep = rounded(ops);
    must(ops.sketch.create({ plane: { origin: [37, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "a plane across x = 37")));
    const r = must(ops.sketch.intersect({ refs: [{ edge: { step: plateStep, role: "side:a3|top" } }] }, meta(ops, "where the top arc crosses")));
    expect(r.created!.curves).toEqual([]);
    expect(r.created!.points).toHaveLength(1);
    const p = view(ops).points.find((q) => q.id === r.created!.points[0])!;
    expectClose([...p.pos], [25 + Math.sqrt(21), 10], 1e-6);
    expect(p.fixed).toBe(true);
  });

  // Value: protects=Intersect takes an axis (editParamsError's axis allowance) and gives the point where it pierces the
  // sketch plane, for each axis that does (Z and Y through a tilted plane offset from the origin: (-3, 0) and (-3, -5√2)),
  // and refuses an axis parallel to the plane (X on a plane 5 mm above XY) as meeting nothing; fails_when=the axis is
  // refused as not crossing, the crossing is read along the wrong direction, or a parallel axis lands a point;
  // why_new=hostile-params lands an Intersect of Z on the richer design, but checks no crossing point or a parallel axis;
  // seam=none; no_claim=construction axes (not ported).
  it("intersects the axes that pierce the sketch plane and refuses one parallel to it", () => {
    const ops = new DesignOps(kernel, solver);
    const s = Math.SQRT1_2;
    must(ops.sketch.create({ plane: { origin: [3, 0, 5], x_dir: [1, 0, 0], y_dir: [0, s, s] } }, meta(ops, "a tilted plane")));
    const r = must(ops.sketch.intersect({ refs: ["Z", { axis: "Y" }] }, meta(ops, "where Z and Y pierce it")));
    expect(r.created!.curves).toEqual([]);
    const pts = view(ops).points.filter((q) => r.created!.points.includes(q.id)).map((q) => [...q.pos]).sort((a, b) => b[1]! - a[1]!);
    expect(pts).toHaveLength(2);
    expectClose(pts.flat(), [-3, 0, -3, -5 * Math.SQRT2], 1e-6);
    must(ops.sketch.cancel({}, meta(ops, "again")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "5 mm up")));
    const entries = ops.entries().length;
    const e = refused(ops.sketch.intersect({ refs: ["X"] }, meta(ops, "the X axis, parallel")), "BadParams");
    expect(e.what).toContain("does not meet");
    expect(ops.entries()).toHaveLength(entries);
  });

  // Value: protects=Include 3D of another sketch's geometry: a circle of a sketch on the same plane comes in as itself, a
  // line of a sketch on another plane that happens to lie in this one is taken, one of its lines that leaves the plane is
  // refused with cause not_ported, and a point off the plane is projected (upstream Include projects points);
  // fails_when=inPlane judges a sketch curve by its own sketch's plane, the sketch branch's off-plane refusal is dropped
  // (a 3D line is flattened silently), or a point off the plane is refused; why_new=Include 3D is tested on model edges
  // only; seam=none; no_claim=3D wires themselves (not ported).
  it("includes another sketch's curves that lie in the plane and refuses one that leaves it", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Flat" }, meta(ops, "a flat sketch")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 6 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XZ", name: "Upright" }, meta(ops, "an upright sketch")));
    // l1 runs along XZ's x at y = 0: the world X axis, which lies in XY. l2 climbs out of it.
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "along the floor")));
    must(ops.sketch.line({ points: [[20, 0], [30, 10]] }, meta(ops, "a rising line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "on XY")));
    const r = must(ops.sketch.include3d({ refs: [{ sketch: "Flat", curve: "c1" }, { sketch: "Upright", curve: "l1" }, { sketch: "Upright", point: "l2.end" }] }, meta(ops, "the circle, the floor line and a raised point")));
    const v = view(ops);
    const kinds = r.created!.curves.map((id) => geom(v, id));
    expect(kinds.map((k) => k.type).sort()).toEqual(["circle", "line"]);
    const circle = kinds.find((k) => k.type === "circle")!;
    expectClose([...circle.center!, circle.r!], [80, 0, 6]);
    const line = kinds.find((k) => k.type === "line")!;
    expectClose(line.ends!.flat().map((n) => Math.abs(n)).sort((a, b) => a - b), [0, 0, 0, 10], 1e-9);
    // l2's end, (30, 0, -10) in the world, lands at (30, 0).
    const lone = v.points.filter((p) => r.created!.points.includes(p.id) && !v.curves.some((c) => c.type === "line" && (c.start === p.id || c.end === p.id)) && !v.curves.some((c) => c.type === "circle" && c.center === p.id));
    expect(lone).toHaveLength(1);
    expectClose([...lone[0]!.pos], [30, 0], 1e-9);
    const entries = ops.entries().length;
    const e = refused(ops.sketch.include3d({ refs: [{ sketch: "Upright", curve: "l2" }] }, meta(ops, "the rising line")), "BadParams");
    expect(e.what).toContain("leaves the sketch plane");
    expect(e.context["cause"]).toBe("not_ported");
    expect(ops.entries()).toHaveLength(entries);
  });

  // Value: protects=projectedGeometry.ts sketchCurveWorld for an arc: an earlier sketch's arc projects as an arc about the same centre,
  // counter-clockwise from its start to its end (r 5 from (55, 0) to (50, 5)); its spline is refused with cause
  // not_ported, naming the spline; fails_when=the arc's ends or centre are mapped wrong, the arc comes in the long way
  // round, or a spline is flattened or fails untyped; why_new=sketch sources are tested with lines, circles and points
  // only; seam=none; no_claim=ellipses (refused by the same branch, not exercised here).
  it("projects an earlier sketch's arc as itself and refuses its spline as not ported", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Curves" }, meta(ops, "a sketch of curves")));
    must(ops.sketch.arcCenterPoint({ center: [50, 0], start: [55, 0], end: [50, 5] }, meta(ops, "a quarter arc")));
    must(ops.sketch.splineFitPoint({ points: [[60, 0], [65, 5], [70, 0]] }, meta(ops, "a spline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "20 up")));
    const r = must(ops.sketch.project({ refs: [{ sketch: "Curves", curve: "a1" }] }, meta(ops, "the arc")));
    const g = geom(view(ops), r.created!.curves[0]!);
    expect(g.type).toBe("arc");
    expectClose([...g.center!, g.r!], [50, 0, 5], 1e-9);
    expectClose(g.ends!.flat(), [55, 0, 50, 5], 1e-9);
    const entries = ops.entries().length;
    const e = refused(ops.sketch.project({ refs: [{ sketch: "Curves", curve: "s1" }] }, meta(ops, "the spline")), "BadParams");
    expect(e.what).toContain("spline");
    expect(e.context["cause"]).toBe("not_ported");
    expect(ops.entries()).toHaveLength(entries);
  });
});

describe("sketch.inspect of linked geometry", () => {
  // Value: protects=sketch.inspect names the link behind each projected curve and point and lists the sketch's links as
  // saved (upstream inspect.rs sketch_json: a curve's `link` skipped when absent, a point's `link` null, `links` the
  // sketch's own), and a linked circle reads locked as upstream's curve_locked has it; fails_when=projected geometry reads
  // only as fixed, a drawn curve gets a link key, or
  // Break Link leaves the link in the report; why_new=the report carried no links after #27 ported them;
  // seam=DesignOps.sketch.inspect → sketch/inspect.ts → link.ts's model; no_claim=intersect and include links (the same
  // fields, from the same model), a link's upstream-only keys (face_name, lost and the rest, listed as rejected).
  it("names each linked curve's and point's link, lists the links, and drops them on Break Link", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a disc")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 6 }, meta(ops, "radius 6")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const disc = must(ops.solid.extrude({ distance: 10, name: "Disc" }, meta(ops, "a disc")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "on XY")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: disc.feature, role: "side:c1|top" } }] }, meta(ops, "its rim")));
    const drawn = must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a drawn line")));
    const rim = r.created!.curves[0]!;

    const s = must(ops.sketch.inspect({}));
    expect(s.links).toHaveLength(1);
    const link = s.links[0]!;
    expect(link).toEqual({ id: link.id, kind: "project", source: { edge: { step: disc.feature, role: "side:c1|top" } }, ref: 0 });
    const circle = s.curves.find((c) => c.id === rim)!;
    expect(circle.type).toBe("circle");
    expect(circle.link).toBe(link.id);
    // A linked circle is locked, radius included; a drawn circle's radius would leave it unfixed.
    expect(circle.fixed).toBe(true);
    for (const p of r.created!.points) expect(s.points.find((q) => q.id === p)!.link).toBe(link.id);
    const line = s.curves.find((c) => c.id === drawn.created!.curves[0]!)!;
    expect("link" in line).toBe(false);
    for (const p of drawn.created!.points) expect(s.points.find((q) => q.id === p)!.link).toBeNull();

    must(ops.sketch.breakLink({ link: link.id }, meta(ops, "unlink the rim")));
    const after = must(ops.sketch.inspect({}));
    expect(after.links).toEqual([]);
    expect(after.curves.some((c) => "link" in c)).toBe(false);
    expect(after.points.every((q) => q.link === null)).toBe(true);
    expect(after.curves.find((c) => c.id === rim)!.fixed).toBe(false);
  });
});

describe("a body's geometry named by a step that built no body", () => {
  // Value: protects=a face plane, a projection's edge and a conflict's rebind that name a sketch step where a body's step
  // belongs are refused in the words of steps that built a body ("use one of the steps …", "build a body first"), with
  // those steps as candidates; fails_when=the refusal calls the candidates sketches (they are extrudes) and tells the
  // agent to create a sketch; why_new=review note of PR #29 (the three refusals used the sketches noun);
  // seam=DesignOps placedPlane, the link refs' check and rebindError → errors.ts unresolvedReference; no_claim=a step that
  // is off the path.
  it("names the steps that built a body, for a face plane, a projected edge and a rebind", () => {
    const ops = new DesignOps(kernel, solver);
    const { sketch: outline, extrude } = box(ops);
    const steps = (e: ErrorBase) => {
      expect(e.what).toContain("names no step on the path that built a body");
      // With no body on the path there is nothing to list: build one first.
      expect(e.fix).toMatch(/^(use one of the steps |build a body first)/);
      expect(e.fix).not.toContain("sketch");
      return e.context["candidates"];
    };
    expect(steps(refused(ops.sketch.create({ plane: { face: { step: outline.feature, role: "top" } } }, meta(ops, "on the outline's top")), "UnresolvedReference"))).toEqual([extrude.feature]);

    must(ops.sketch.create({ plane: { origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "up high")));
    expect(steps(refused(ops.sketch.project({ refs: [{ edge: { step: outline.feature, role: "side:l3|top" } }] }, meta(ops, "an edge of the outline")), "UnresolvedReference"))).toEqual([extrude.feature]);

    must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no box")));
    const key = ops.getState().conflicts[0]!.conflictKey;
    expect(steps(refused(ops.resolve(key, { rebind: { step: outline.feature, role: "side:l3|top" } }, meta(ops, "onto the outline")), "UnresolvedReference"))).toEqual([]);
  });
});
