// Model geometry as constraint and dimension operands: an edge, a vertex or an origin axis named in a constraint's or
// dimension's operands is projected into the sketch first, in the same step, and the constraint holds to the projection,
// called through PilotCadOps as an agent would. Expectations are upstream's tests at solidcraft
// 578451de9388ba33580966cf0a486fdaa17e9eee: sketch_project_edge_tests.rs
// (a_line_is_constrained_collinear_with_an_edge_of_a_mirrored_body, #6348), sketch_ux_tests.rs
// (a_dimension_measures_a_model_edge, a_dimension_refuses_a_long_list_of_entities, #7912), sketch_constraints_tests.rs
// (coincident_takes_a_model_edge_midpoint, #17920) and sketch_axis_ref_tests.rs (the origin axis cases, #10669),
// translated to NuoCAD's references: a step and a role, never a point in space. The plate is 40 × 30 × 20 from the
// origin (tests/support.ts box), its back top edge `side:l3|top` along y = 30.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const view = (ops: PilotCadOps): SketchView => ops.sketches().at(-1)!;

function pt(v: SketchView, ref: string): [number, number] {
  const [cid, role] = ref.split(".");
  const c = role ? (v.curves.find((x) => x.id === cid) as unknown as Record<string, string> | undefined) : undefined;
  const id = c ? c[role!]! : ref;
  const p = v.points.find((q) => q.id === id);
  if (!p) throw new Error(`no point ${ref}`);
  return [p.pos[0], p.pos[1]];
}

/** The links the steps of the log recorded, with their sources. */
function links(ops: PilotCadOps): { id: string; source: unknown; ref: number }[] {
  return ops.entries().flatMap(({ entry }) => (entry as { decided?: { sketch?: { links?: { id: string; source: unknown; ref: number }[] } } }).decided?.sketch?.links ?? []);
}

/** A plate, then a sketch on XY with a line across it near the back. */
function plateAndLine(): { ops: PilotCadOps; plate: string; rect: string; line: string } {
  const ops = new PilotCadOps(kernel, solver);
  const { extrude, rect } = box(ops);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  const line = must(ops.sketch.line({ points: [[5, 25], [35, 27]], connect: false }, meta(ops, "a line"))).created!.curves[0]!;
  return { ops, plate: extrude.feature, rect: rect.feature, line };
}

describe("model edges and vertices as constraint operands (#6348)", () => {
  // Value: protects=Collinear with a model edge projects it and holds the line on it in one step (one log entry, one
  // undo), the edge recorded by its role; the line follows the edge when the plate is amended, live and on a fresh
  // replay (a_line_is_constrained_collinear_with_an_edge_of_a_mirrored_body, on a plain plate: NuoCAD has no mirror
  // feature); fails_when=the edge is not projected, needs a second step, or the line keeps its old place;
  // why_new=the operands waited for the link model (#27); seam=cadops namedOperands → replay readRefs → links.ts
  // projectOperands; no_claim=mirrored or patterned bodies.
  it("holds a line collinear with a model edge, and follows it", () => {
    const { ops, plate, rect, line } = plateAndLine();
    const entries = ops.entries().length;
    const out = must(ops.sketch.constraintCollinear({ a: line, b: { edge: { step: plate, role: "side:l3|top" } } }, meta(ops, "on the back edge")));
    expect(out.created!.curves).toHaveLength(1); // the projected edge
    expect(ops.entries()).toHaveLength(entries + 1);
    expect(links(ops)).toEqual([expect.objectContaining({ source: { edge: { step: plate, role: "side:l3|top" } }, ref: 0 })]);
    for (const end of ["start", "end"]) expectClose(pt(view(ops), `${line}.${end}`)[1], 30, 1e-6);
    must(ops.undo(meta(ops, "undo it")));
    expect(view(ops).curves.filter((c) => c.link !== undefined)).toEqual([]);
    expectClose(pt(view(ops), `${line}.start`)[1], 25, 1e-9);
    must(ops.redo(meta(ops, "redo it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rect, { p1: [40, 50] }, meta(ops, "a deeper plate")));
    for (const end of ["start", "end"]) expectClose(pt(view(ops), `${line}.${end}`)[1], 50, 1e-6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    for (const end of ["start", "end"]) expectClose(pt(fresh.sketches().at(-1)!, `${line}.${end}`)[1], 50, 1e-6);
  });

  // Value: protects=Coincident with a model vertex puts the line's end on the corner, which follows the corner
  // (a_line_is_constrained_collinear_with_an_edge_of_a_mirrored_body's vertex half); an index pick lands as its role;
  // fails_when=the vertex is refused or the point stays; why_new=port; seam=namedRef for vertices; no_claim=none.
  it("puts a line's end on a model vertex picked by index, recorded by its role", () => {
    const { ops, plate, rect, line } = plateAndLine();
    const vertices = ops.getState().steps.find((s) => s.stepId === plate)!.topology!.vertices!;
    const corner = vertices.find((v) => v.role === "side:l2|side:l3|top")!;
    const r = must(ops.sketch.constraintCoincident({ a: `${line}.end`, b: { vertex: { step: plate, index: corner.index } } }, meta(ops, "onto the far corner")));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["b"]).toEqual({ vertex: { step: plate, role: "side:l2|side:l3|top" } });
    expectClose(pt(view(ops), `${line}.end`), [40, 30], 1e-6);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(rect, { p1: [60, 30] }, meta(ops, "a wider plate")));
    expectClose(pt(view(ops), `${line}.end`), [60, 30], 1e-6);
  });

  // Value: protects=an amend that sends a model operand picked by index records it by its role, as the edit does (porting
  // guide §6: references are named by step and role); fails_when=amend appends the params as sent, so a later change to
  // the plate's edge order moves the constraint; why_new=the red team of 2026-11-22's /ship; seam=none; no_claim=amends
  // of sketch.project refs (the same path, tested by the reference-geometry suite's own amend).
  it("records an amended operand picked by index by its role", () => {
    const { ops, plate, line } = plateAndLine();
    const vertices = ops.getState().steps.find((s) => s.stepId === plate)!.topology!.vertices!;
    const near = vertices.find((v) => v.role === "side:l1|side:l2|top")!;
    const far = vertices.find((v) => v.role === "side:l2|side:l3|top")!;
    const r = must(ops.sketch.constraintCoincident({ a: `${line}.end`, b: { vertex: { step: plate, index: near.index } } }, meta(ops, "onto a corner")));
    must(ops.amend(r.feature, { a: `${line}.end`, b: { vertex: { step: plate, index: far.index } } }, meta(ops, "onto the far corner")));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["b"]).toEqual({ vertex: { step: plate, role: "side:l2|side:l3|top" } });
    expectClose(pt(view(ops), `${line}.end`), [40, 30], 1e-6);
  });

  // Value: protects=an edge's middle, {midpoint: {edge}}, ties the point to the middle of the projected line with a
  // MidPoint constraint (coincident_takes_a_model_edge_midpoint, #17920); fails_when=the point goes anywhere on the edge;
  // why_new=port (3bab870ae); seam=projectOperands' midpoint → coincident's {midpoint}; no_claim=other commands.
  it("puts a point at a model edge's middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above the plate")));
    const p = must(ops.sketch.point({ point: [40, 80], connect: false }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: p, b: { midpoint: { edge: { step: extrude.feature, role: "side:l2|top" } } } }, meta(ops, "the right edge's middle")));
    expectClose(pt(view(ops), p), [40, 15], 1e-6);
    expect(view(ops).constraints.some((k) => k.kind.kind === "midpoint")).toBe(true);
    expect(links(ops)).toHaveLength(1);
  });

  // Value: protects=a reference the body does not have, a step that built nothing, and a malformed operand are refused
  // and change nothing (the reference that misses every edge, and a_lowercase_origin_axis_object_is_refused);
  // fails_when=a refusal lands a step; why_new=port; seam=paramsError, namedOperands; no_claim=none.
  it("refuses a missing edge, a malformed operand and a lowercase axis, changing nothing", () => {
    const { ops, plate, line } = plateAndLine();
    const entries = ops.entries().length;
    refused(ops.sketch.constraintCollinear({ a: line, b: { edge: { step: plate, role: "side:l9|top" } } }, meta(ops, "no such edge")), "UnresolvedReference");
    refused(ops.sketch.constraintCollinear({ a: line, b: { edge: { step: "s-none", role: "top" } } }, meta(ops, "no such step")), "UnresolvedReference");
    refused(ops.sketch.constraintParallel({ a: line, b: { face: { step: plate, role: "top" } } as never }, meta(ops, "a face")), "BadParams");
    refused(ops.sketch.dimension({ entities: [line, { axis: "x" } as never], value: 12 }, meta(ops, "lowercase")), "BadParams");
    refused(ops.sketch.constraintParallel({ a: line, b: { midpoint: { edge: { step: plate, role: "side:l3|top" } } } as never }, meta(ops, "a middle")), "BadParams");
    const many = [line, ...Array.from({ length: 1000 }, () => ({ edge: { step: plate, role: "side:l3|top" } }))];
    expect(refused(ops.sketch.dimension({ entities: many }, meta(ops, "too many")), "BadParams").what).toContain("entities");
    expect(ops.entries()).toHaveLength(entries);
    expect(view(ops).curves.some((c) => c.link !== undefined)).toBe(false);
  });

  // Value: protects=an operand naming an edge its step built but a later fillet took off the body is refused as gone
  // ("no longer on Box"), as Project refuses it, for a constraint and a dimension alike, landing nothing;
  // fails_when=cadops' built-topology check skips OPERAND_KEYS and the refusal says the role does not exist on the step;
  // why_new=only Project's gone refusal had a test; seam=none; no_claim=the replayed conflict (covered above).
  it("refuses an edge a later fillet took off the body as gone, not as missing", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l3|top" }], radius: 2 }, meta(ops, "round the back top edge")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const line = must(ops.sketch.line({ points: [[5, 25], [35, 27]], connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    const entries = ops.entries().length;
    const edge = { edge: { step: extrude.feature, role: "side:l3|top" } };
    const whys = [
      refused(ops.sketch.constraintCollinear({ a: line, b: edge }, meta(ops, "on the rounded edge")), "BadParams").what,
      refused(ops.sketch.dimension({ entities: [`${line}.start`, edge], value: 3 }, meta(ops, "3 from the rounded edge")), "BadParams").what,
    ];
    for (const why of whys) {
      expect(why).toContain("edge side:l3|top");
      expect(why).toContain("is no longer on Box");
      expect(why).not.toContain("does not name");
    }
    expect(ops.entries()).toHaveLength(entries);
    expect(view(ops).curves.some((c) => c.link !== undefined)).toBe(false);
  });

  // Value: protects=§7 for operands: the plate retracted, the constraint step is a conflict keyed by its operand's
  // reference; a rebind to another body's edge answers it and the line lands there; fails_when=the step fails or keeps
  // the old place; why_new=the operand reads the design on replay like a projection; seam=replay producersOf/readRefs,
  // cadops.resolve; no_claim=none.
  it("conflicts when the edge's step goes, and a rebind answers it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const other = box(ops, { p0: [0, 0], p1: [10, 10], distance: 5, name: "Small" }).extrude;
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const line = must(ops.sketch.line({ points: [[5, 25], [35, 27]], connect: false }, meta(ops, "a line"))).created!.curves[0]!;
    const r = must(ops.sketch.constraintCollinear({ a: line, b: { edge: { step: extrude.feature, role: "side:l3|top" } } }, meta(ops, "on the back edge")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.retract(extrude.feature, meta(ops, "no plate")));
    const c = ops.getState().conflicts;
    expect(c).toHaveLength(1);
    expect(c[0]!.conflictKey).toBe(`${r.feature}:${extrude.feature}:side:l3|top`);
    must(ops.resolve(c[0]!.conflictKey, { rebind: { step: other.feature, role: "side:l3|top" } }, meta(ops, "the small box's back edge")));
    expect(ops.getState().conflicts).toEqual([]);
    for (const end of ["start", "end"]) expectClose(pt(view(ops), `${line}.${end}`)[1], 10, 1e-6);
  });
});

describe("model edges as dimension operands (#7912)", () => {
  // Value: protects=a dimension from a sketch point to a model edge projects the edge and holds the distance to it
  // (a_dimension_measures_a_model_edge: 25 from the front edge); a free line dimensioned to a projected edge gets no
  // Parallel (a_line_dimensioned_to_a_projected_edge_gets_no_parallel); fails_when=the edge is refused as an entity, or
  // the line is kept parallel to it; why_new=port (184d4720b); seam=projectOperands for entities; no_claim=none.
  it("dimensions a point to a model edge, and a line to one without a Parallel", () => {
    const { ops, plate, line } = plateAndLine();
    const q = must(ops.sketch.point({ point: [20, 25], connect: false }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.dimension({ entities: [q, { edge: { step: plate, role: "side:l1|top" } }] }, meta(ops, "to the front edge")));
    expect(links(ops)).toHaveLength(1);
    const d = view(ops).constraints.find((k) => k.kind.kind === "point_line_distance")!;
    expectClose((d.kind as { value: number }).value, 25, 1e-9);
    must(ops.sketch.dimension({ entities: [line, { edge: { step: plate, role: "side:l1|top" } }], value: 12 }, meta(ops, "the line 12 from it")));
    expect(view(ops).constraints.some((k) => k.kind.kind === "parallel")).toBe(false);
    expect(links(ops)).toHaveLength(2);
  });
});

describe("origin axes as operands (#10669)", () => {
  // Value: protects=a point picked with an origin axis goes onto the axis's projection, either pick order, Z seen end on
  // being the point where it pierces the sketch, and stays on X when dragged (coincident_takes_an_origin_axis_reference);
  // fails_when=an axis object is refused or the point leaves it; why_new=port (b41c817b1); seam=projectOperands {axis};
  // no_claim=the UI's picks of the origin axes.
  it("puts points on the origin axes", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const u = must(ops.sketch.point({ point: [7, 9], connect: false }, meta(ops, "u"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: u, b: { axis: "X" } }, meta(ops, "u on X")));
    expectClose(pt(view(ops), u)[1], 0, 1e-7);
    const v = must(ops.sketch.point({ point: [3, 4], connect: false }, meta(ops, "v"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: { axis: "Y" }, b: v }, meta(ops, "v on Y")));
    expectClose(pt(view(ops), v)[0], 0, 1e-7);
    const w = must(ops.sketch.point({ point: [5, -2], connect: false }, meta(ops, "w"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: w, b: { axis: "Z" } }, meta(ops, "w on Z")));
    expectClose(pt(view(ops), w), [0, 0], 1e-7);
    must(ops.sketch.drag({ entity: u, to: [12, 6] }, meta(ops, "drag u")));
    expectClose(pt(view(ops), u)[1], 0, 1e-7);
  });

  // Value: protects=a line dimensioned to an origin axis, either pick order, is the distance to it and is kept parallel
  // to it (dimension_measures_a_line_to_an_origin_axis); fails_when=its length is set or one end only holds the
  // distance; why_new=port; seam=dimension's keepParallel for {axis} links; no_claim=the reported measured value.
  it("keeps a line parallel to the origin axis it is dimensioned to, either pick order", () => {
    for (const axisFirst of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      const l = must(ops.sketch.line({ points: [[-4, 7], [10, 7]] }, meta(ops, "a line"))).created!.curves[0]!;
      must(ops.sketch.dimension({ entities: axisFirst ? [{ axis: "X" }, l] : [l, { axis: "X" }], value: 12 }, meta(ops, "12 from X")));
      const [s, e] = [pt(view(ops), `${l}.start`), pt(view(ops), `${l}.end`)];
      expectClose(Math.abs(s[1]), 12, 1e-7);
      expectClose(e[1] - s[1], 0, 1e-7);
      expect(Math.abs(Math.hypot(e[0] - s[0], e[1] - s[1]) - 12)).toBeGreaterThan(1);
    }
  });
});
