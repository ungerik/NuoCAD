// The sketch vocabulary (sketch.line, circles, arcs, points, the constraint commands, sketch.dimension, construction,
// delete) and the profiles extrude builds from. Oracle cases are solidcraft's tests/oracle/{02-cylinder,
// 19-l-bracket-constrained,20-slot-constrained,25-sketch-triangle}/expected.json, copied as data (ATTRIBUTION.md);
// their recipes' entities, constraints and dimensions are sent as the commands upstream's recipe translator sends.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { SKETCH_EDIT_KEYS, type SketchEditCommand } from "../src/ops/sketchops.js";
import { findProfiles } from "../src/sketch/profiles.js";
import { addCircle, addLine, addPoint, emptySketch } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const ORACLE = {
  "02-cylinder": { source: "analytic", volume_mm3: 35342.917352885175, area_mm2: 6126.105674500097, center_of_mass: [0.0, 0.0, 25.0], bbox: { min: [-15.0, -15.0, 0.0], max: [15.0, 15.0, 50.0] }, faces: 3 },
  "19-l-bracket-constrained": { source: "analytic", volume_mm3: 14720.0, area_mm2: 5472.0, center_of_mass: [20.956521739130434, 10.956521739130435, 10.0], bbox: { min: [0.0, 0.0, 0.0], max: [60.0, 40.0, 20.0] }, faces: 8 },
  "20-slot-constrained": { source: "analytic", volume_mm3: 2965.4866776461627, area_mm2: 1774.6902302738526, center_of_mass: [20.0, 0.0, 2.5], bbox: { min: [-6.0, -6.0, 0.0], max: [46.0, 6.0, 5.0] }, faces: 6 },
  "25-sketch-triangle": { source: "analytic", volume_mm3: 4032.1546015511467, area_mm2: 2274.0990841900384, center_of_mass: [22.87457478565265, 10.752412270803058, 2.5], bbox: { min: [0.0, 0.0, 0.0], max: [50.0, 32.257236812409175, 5.0] }, faces: 5 },
} as const;

type Measures = ReturnType<PilotCadOps["getState"]>["bodies"][number]["measures"];

function expectOracle(m: Measures, e: (typeof ORACLE)[keyof typeof ORACLE], tol = 1e-6) {
  expectClose(m.volume_mm3, e.volume_mm3, tol);
  expectClose(m.area_mm2, e.area_mm2, tol);
  expectClose(m.center_of_mass, e.center_of_mass, tol);
  expectClose(m.bbox.min, e.bbox.min, tol);
  expectClose(m.bbox.max, e.bbox.max, tol);
  expect(m.faces).toBe(e.faces);
}

function sketchOn(ops: PilotCadOps) {
  return must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
}

function body(ops: PilotCadOps, name?: string): Measures {
  const b = ops.getState().bodies.find((x) => !name || x.name === name);
  if (!b) throw new Error("no body");
  return b.measures;
}

function view(ops: PilotCadOps) {
  return ops.sketches().at(-1)!;
}

function pos(ops: PilotCadOps, ref: string): readonly [number, number] {
  const v = view(ops);
  const p = v.points.find((x) => x.id === ref);
  if (!p) throw new Error(`no point ${ref}`);
  return p.pos;
}

describe("oracle cases built from the sketch vocabulary", () => {
  it("02-cylinder: a circle on XY extruded 50 mm", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 15 }, meta(ops, "the cylinder's outline")));
    expect(c.created).toEqual({ points: ["c1.center"], curves: ["c1"], constraints: ["k1"], dimensions: [] }); // the centre lands on the origin
    must(ops.sketch.finish({}, meta(ops, "done")));
    const e = must(ops.solid.extrude({ distance: 50, profiles: [{ curves: ["c1"] }], name: "Cylinder" }, meta(ops, "height")));
    expect(e.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:c1", "top"]);
    expectOracle(body(ops), ORACLE["02-cylinder"]);
  });

  it("19-l-bracket-constrained: six lines solved by axis constraints and four dimensions", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[1, 1], [55, -2], [57, 9], [10, 7], [9, 45], [-1, 38]], closed: true }, meta(ops, "a rough L")));
    for (const l of ["l1", "l3", "l5"]) must(ops.sketch.constraintHorizontalVertical({ line: l, mode: "horizontal" }, meta(ops, `${l} level`)));
    for (const l of ["l2", "l4", "l6"]) must(ops.sketch.constraintHorizontalVertical({ line: l, mode: "vertical" }, meta(ops, `${l} plumb`)));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "origin" }, meta(ops, "corner on the origin")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], type: "horizontal", value: 60 }, meta(ops, "60 long")));
    must(ops.sketch.dimension({ entities: ["l2.start", "l2.end"], type: "vertical", value: 8 }, meta(ops, "8 thick")));
    must(ops.sketch.dimension({ entities: ["l6.start", "l6.end"], type: "vertical", value: 40 }, meta(ops, "40 tall")));
    const last = must(ops.sketch.dimension({ entities: ["l5.start", "l5.end"], type: "horizontal", value: 8 }, meta(ops, "8 thick")));
    expect(last.evaluation.sketch).toMatchObject({ status: "ok", dof: 0 });
    expect(view(ops).determined!.curves).toHaveLength(6); // fully constrained: every curve determined
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, name: "LBracket" }, meta(ops, "20 deep")));
    expectOracle(body(ops), ORACLE["19-l-bracket-constrained"]);
  });

  it("20-slot-constrained: two centre-point arcs and two lines held tangent", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.arcCenterPoint({ center: [1, 1], start: [1, 7], sweep: 180 }, meta(ops, "left cap")));
    must(ops.sketch.arcCenterPoint({ center: [37, 2], start: [37, -3], sweep: 180 }, meta(ops, "right cap")));
    must(ops.sketch.line({ points: ["a1.end", "a2.start"] }, meta(ops, "lower side")));
    must(ops.sketch.line({ points: ["a2.end", "a1.start"] }, meta(ops, "upper side")));
    must(ops.sketch.constraintCoincident({ a: "a1.center", b: "origin" }, meta(ops, "left centre on the origin")));
    for (const [a, b] of [["a1", "l1"], ["l1", "a2"], ["a2", "l2"], ["l2", "a1"]] as const) must(ops.sketch.constraintTangent({ a, b }, meta(ops, `${a} tangent to ${b}`)));
    must(ops.sketch.constraintEqual({ a: "a1", b: "a2" }, meta(ops, "equal caps")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "horizontal" }, meta(ops, "level")));
    must(ops.sketch.dimension({ entities: ["a1"], type: "radius", value: 6 }, meta(ops, "R6")));
    must(ops.sketch.dimension({ entities: ["a1.center", "a2.center"], type: "horizontal", value: 40 }, meta(ops, "40 between centres")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Slot" }, meta(ops, "5 thick")));
    expectOracle(body(ops), ORACLE["20-slot-constrained"]);
  });

  it("25-sketch-triangle: two lengths and the angle at the origin", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[2, 1], [45, 3], [22, 35]], closed: true }, meta(ops, "a rough triangle")));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "origin" }, meta(ops, "on the origin")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "horizontal" }, meta(ops, "level base")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], value: 50 }, meta(ops, "base 50")));
    must(ops.sketch.dimension({ entities: ["l2.start", "l2.end"], value: 45 }, meta(ops, "side 45")));
    const angle = must(ops.sketch.dimension({ entities: ["l1", "l3"], value: 60, text_at: [8, 4] }, meta(ops, "60° at the origin")));
    expect(angle.evaluation.sketch).toMatchObject({ dof: 0 });
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Triangle" }, meta(ops, "5 thick")));
    expectOracle(body(ops), ORACLE["25-sketch-triangle"]);
  });
});

describe("drawing", () => {
  // Value: protects=a chained line shares its points, `infer` adds H/V only where exactly axis-aligned, a point landing
  // on the origin is tied to it, and the closed chain is a profile; fails_when=chained refs make new points, infer adds
  // constraints to slanted lines, or connect stops tying exact landings; why_new=the line tool sends these; seam=none.
  it("chains lines through shared points, infers axis constraints and connects to the origin", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const a = must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: true }, meta(ops, "base")));
    expect(a.created).toEqual({ points: ["l1.start", "l1.end"], curves: ["l1"], constraints: ["k1", "k2"], dimensions: [] }); // horizontal, then tied to the origin
    const b = must(ops.sketch.line({ points: ["l1.end", [30, 20]], infer: true }, meta(ops, "right side")));
    // Vertical and (it starts from l1 exactly square) nothing more: a perpendicular between two axis lines is implied.
    expect(b.created).toEqual({ points: ["l2.end"], curves: ["l2"], constraints: ["k3"], dimensions: [] });
    const c = must(ops.sketch.line({ points: ["l2.end", [5, 25], "l1.start"], infer: true }, meta(ops, "close it")));
    expect(c.created!.points).toEqual(["l3.end"]); // the chain ends on l1.start: no new point there
    const v = view(ops);
    expect(v.profiles).toHaveLength(1);
    expect(v.profiles[0]!.curves.slice().sort()).toEqual(["l1", "l2", "l3", "l4"]);
    expectClose(v.profiles[0]!.area, 625, 1e-6); // shoelace of (0,0) (30,0) (30,20) (5,25)
    expect(v.report.dof).toBeGreaterThan(0);
  });

  // Value: protects=a rectangle with a circle inside extrudes as a plate with a hole; a {curves} pick extrudes the
  // disc alone; construction curves bound nothing; fails_when=holes are dropped, the island is fused into the plate by
  // a pick, or construction curves make profiles; why_new=profiles of more than one loop were refused before; seam=none.
  it("finds holes and islands, and a pick extrudes one profile", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "plate")));
    must(ops.sketch.circleCenter({ center: [30, 20], diameter: 12 }, meta(ops, "hole")));
    must(ops.sketch.line({ points: [[5, 5], [55, 35]], construction: true }, meta(ops, "a construction diagonal")));
    const v = view(ops);
    expect(v.profiles.map((p) => p.curves.slice().sort())).toEqual([["l1", "l2", "l3", "l4"], ["c1"]]);
    expect(v.profiles[0]!.holes).toHaveLength(1);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 10, profiles: [0], name: "Plate" }, meta(ops, "the plate with its hole")));
    expect(plate.faces!.map((f) => f.role)).toContain("side:c1");
    expectClose(body(ops, "Plate").volume_mm3, (60 * 40 - Math.PI * 36) * 10, 1e-6);
    must(ops.solid.extrude({ distance: 3, profiles: [{ curves: ["c1"] }], name: "Plug" }, meta(ops, "just the disc")));
    expectClose(body(ops, "Plug").volume_mm3, Math.PI * 36 * 3, 1e-6);
    // A hole made of lines is traced the other way round from its outline, as a circle hole is turned.
    const frame = new PilotCadOps(kernel, solver);
    sketchOn(frame);
    must(frame.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [30, 20] }, meta(frame, "outside")));
    must(frame.sketch.rectangleTwoPoint({ p0: [10, 5], p1: [20, 15] }, meta(frame, "window")));
    must(frame.sketch.finish({}, meta(frame, "done")));
    must(frame.solid.extrude({ distance: 2, profiles: [0], name: "Frame" }, meta(frame, "a frame")));
    expectClose(body(frame).volume_mm3, (600 - 100) * 2, 1e-6);
    refused(ops.solid.extrude({ distance: 3, profiles: [] }, meta(ops, "no profiles")), "BadParams");
  });

  // Value: protects=a three-point arc closes a D-shaped profile with a line, and its wall gets the arc's role; the
  // arc's edge midpoint lies on the edge so a fillet finds it; fails_when=arcs are drawn as chords, the through point
  // is ignored, or edge midpoints use bounding-box centres; why_new=arcs are new; seam=none.
  it("closes a D shape with a three-point arc and fillets its curved edge", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[-10, 0], [10, 0]] }, meta(ops, "flat side")));
    const arc = must(ops.sketch.arcThreePoint({ start: "l1.end", end: "l1.start", through: [0, 10] }, meta(ops, "the round side")));
    expect(arc.created!.curves).toEqual(["a1"]);
    expect(arc.created!.points).toEqual(["a1.center"]); // both ends are l1's
    must(ops.sketch.finish({}, meta(ops, "done")));
    const d = must(ops.solid.extrude({ distance: 4, name: "D" }, meta(ops, "thickness")));
    expectClose(body(ops).volume_mm3, ((Math.PI * 100) / 2) * 4, 1e-6);
    const top = d.edges!.find((e) => e.role === "side:a1|top")!;
    expect(top).toBeDefined();
    const f = must(ops.solid.fillet({ edges: [{ step: d.feature, role: top.role }], radius: 1 }, meta(ops, "soften the curved top edge")));
    expect(f.evaluation.status).toBe("ok");
  });

  // Value: protects=the snapped point forms the line tool sends: "mid:<line>" adds a midpoint-constrained point and
  // "on:<curve>:x,y" a point kept on the curve; fails_when=either is parsed as an id; why_new=the UI's snapping; seam=none.
  it("takes mid: and on: snapped points", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "base")));
    must(ops.sketch.circleCenter({ center: [20, 30], radius: 10 }, meta(ops, "circle")));
    const l = must(ops.sketch.line({ points: ["mid:l1", "on:c1:20,10"] }, meta(ops, "from the middle to the circle")));
    const v = view(ops);
    const kinds = v.constraints.filter((c) => l.created!.constraints.includes(c.id)).map((c) => c.kind.kind);
    expect(kinds).toEqual(["midpoint", "point_on_curve"]);
    expectClose(pos(ops, l.created!.points[0]!), [20, 0], 1e-9);
    expectClose(pos(ops, l.created!.points[1]!), [20, 20], 1e-9);
  });
});

describe("constraints and dimensions", () => {
  // Value: protects=upstream apply_in_order: the first-picked line stays and the second turns; a constraint that
  // over-constrains is refused with nothing appended; a redundant geometric one is kept; fails_when=the hold order is
  // ignored, a conflict lands as a failed step, or redundancy refuses; why_new=strict edits are new; seam=none.
  it("moves the second pick, refuses a conflict and keeps a redundant constraint", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[0, 10], [30, 25]] }, meta(ops, "b")));
    must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "b follows a")));
    expectClose(pos(ops, "l1.end"), [40, 0], 1e-9); // the first pick stayed
    const [s, e] = [pos(ops, "l2.start"), pos(ops, "l2.end")];
    expectClose(e[1] - s[1], 0, 1e-9);
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "a is level")));
    const kept = must(ops.sketch.constraintHorizontalVertical({ line: "l2", mode: "horizontal" }, meta(ops, "b is level too")));
    expect(kept.evaluation.sketch!.redundant).toContain(kept.created!.constraints[0]);
    const rev = ops.getState().revision;
    const no = refused(ops.sketch.constraintPerpendicular({ a: "l1", b: "l2" }, meta(ops, "and square to it")), "BadParams");
    expect(no.what).toContain("over-constrain");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=the first length dimension of an unsized sketch scales the whole sketch (#1365), later ones
  // distort; a dimension the sketch already determines is refused unless if_redundant: "driven"; an amend of the value
  // replays; fails_when=scaling is skipped or applied twice, redundancy goes undetected, or amends do not re-solve;
  // why_new=the dimension tool sends scale_sketch and if_redundant; seam=none.
  it("scales on the first dimension, refuses a determined one and replays an amended value", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const w = must(ops.sketch.dimension({ entities: ["l1"], value: 60, scale_sketch: true }, meta(ops, "60 wide")));
    expectClose(pos(ops, "p3"), [60, 30], 1e-9); // scaled ×3 about the origin, so the height came along
    const h = must(ops.sketch.dimension({ entities: ["l2"], value: 40, scale_sketch: true }, meta(ops, "40 tall")));
    expectClose(pos(ops, "p3"), [60, 40], 1e-9); // the second dimension only moves what it measures
    expect(h.evaluation.sketch!.dof).toBe(0);
    expect(refused(ops.sketch.dimension({ entities: ["l3"] }, meta(ops, "the top too")), "BadParams").what).toContain("driven");
    const ref = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top, for reference")));
    expect(view(ops).constraints.find((c) => c.id === ref.created!.dimensions[0])!.driven).toBe(true);
    must(ops.amend(w.feature, { value: 70 }, meta(ops, "wider")));
    expectClose(pos(ops, "p3"), [70, 40], 1e-9);
    expect(view(ops).constraints.find((c) => c.id === ref.created!.dimensions[0])!.kind).toMatchObject({ kind: "length" });
  });

  // Value: protects=diameter/radius, point-to-line distance and the angle between lines, each placed by entity kind;
  // equal and concentric on circles; fails_when=type inference picks the wrong kind; why_new=the dimension tool infers
  // types from picks; seam=none.
  it("infers dimension types from the picked entities", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 5 }, meta(ops, "a")));
    must(ops.sketch.circleCenter({ center: [12, 9], radius: 2 }, meta(ops, "b")));
    const d = must(ops.sketch.dimension({ entities: ["c1"], value: 16 }, meta(ops, "Ø16")));
    expect(view(ops).constraints.find((c) => c.id === d.created!.dimensions[0])!.kind).toMatchObject({ kind: "diameter", value: 16 });
    must(ops.sketch.constraintConcentric({ a: "c1", b: "c2" }, meta(ops, "share a centre")));
    expectClose(pos(ops, "c2.center"), pos(ops, "c1.center"), 1e-9);
    must(ops.sketch.constraintEqual({ a: "c1", b: "c2" }, meta(ops, "same size")));
    expect((view(ops).curves.find((c) => c.id === "c2") as { r: number }).r).toBeCloseTo(8, 9);
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "base")));
    must(ops.sketch.line({ points: ["l1.start", [20, 20]] }, meta(ops, "slant")));
    const ang = must(ops.sketch.dimension({ entities: ["l1", "l2"], value: 30 }, meta(ops, "30°")));
    expect(view(ops).constraints.find((c) => c.id === ang.created!.dimensions[0])!.kind).toMatchObject({ kind: "angle" });
    // Both lines may turn (the solver moves the sketch as little as it can): the angle between them is what holds.
    const [b0, b1, s0, s1] = [pos(ops, "l1.start"), pos(ops, "l1.end"), pos(ops, "l1.start"), pos(ops, "l2.end")]; // l2 starts at l1.start
    expectClose(((Math.atan2(s1[1] - s0[1], s1[0] - s0[0]) - Math.atan2(b1[1] - b0[1], b1[0] - b0[0])) * 180) / Math.PI, 30, 1e-6);
    const pl = must(ops.sketch.dimension({ entities: ["c1.center", "l1"], value: 25 }, meta(ops, "centre 25 above the base")));
    expect(view(ops).constraints.find((c) => c.id === pl.created!.dimensions[0])!.kind).toMatchObject({ kind: "point_line_distance" });
    const [q, l0, l1] = [pos(ops, "c1.center"), pos(ops, "l1.start"), pos(ops, "l1.end")];
    expectClose(Math.abs((l1[0] - l0[0]) * (q[1] - l0[1]) - (l1[1] - l0[1]) * (q[0] - l0[0])) / Math.hypot(l1[0] - l0[0], l1[1] - l0[1]), 25, 1e-6);
  });

  // Value: protects=fix holds a point where it is, unfix releases it, and the dof report follows; midpoint and
  // collinear apply; fails_when=fix toggling leaves constraints behind; why_new=the CONSTRAINTS panel; seam=none.
  it("fixes, unfixes, and applies midpoint and collinear", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[5, 5], [25, 5]] }, meta(ops, "a")));
    const before = must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "pin it"))).evaluation.sketch!.dof;
    expect(before).toBe(0);
    expect(must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "release it"))).evaluation.sketch!.dof).toBe(4);
    must(ops.sketch.point({ point: [3, 9] }, meta(ops, "a point")));
    must(ops.sketch.constraintMidpoint({ point: "p1", line: "l1" }, meta(ops, "in the middle")));
    expectClose(pos(ops, "p1"), [(pos(ops, "l1.start")[0] + pos(ops, "l1.end")[0]) / 2, (pos(ops, "l1.start")[1] + pos(ops, "l1.end")[1]) / 2], 1e-9);
    must(ops.sketch.line({ points: [[30, 8], [40, 9]] }, meta(ops, "b")));
    must(ops.sketch.constraintCollinear({ a: "l1", b: "l2" }, meta(ops, "on a's line")));
    const [a0, a1] = [pos(ops, "l1.start"), pos(ops, "l1.end")], b1 = pos(ops, "l2.end");
    expectClose((a1[0] - a0[0]) * (b1[1] - a0[1]) - (a1[1] - a0[1]) * (b1[0] - a0[0]), 0, 1e-6);
  });
});

describe("typed values while drawing", () => {
  // Value: protects=upstream sketch.draw.dimensioned: a shape and its typed values land as one step, each value a
  // driving dimension, and a value the sketch already determines becomes driven instead of refusing the shape;
  // fails_when=the dimensions are dropped, land as separate steps, or a determined one refuses the shape;
  // why_new=the value boxes of the line, rectangle and circle tools send it; seam=none.
  it("adds the typed dimensions with the shape, driven where the sketch already has them", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const rev = ops.getState().revision;
    const r = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [50, 20] }, dimensions: { width: 50, height: 20 } }, meta(ops, "a 50 × 20 plate")));
    expect(ops.getState().revision).toBe(rev + 1);
    expect(r.created!.dimensions).toHaveLength(2);
    expect(r.evaluation.sketch!.dof).toBe(0);
    // Drawn onto the plate's top side: the shared side's length is already the plate's width.
    const on = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 20], p1: [50, 30] }, dimensions: { width: 50, height: 10 } }, meta(ops, "a strip on top")));
    const kinds = view(ops).constraints.filter((c) => on.created!.dimensions.includes(c.id)).map((c) => c.driven);
    expect(kinds).toEqual([true, false]);
    const line = must(ops.sketch.drawDimensioned({ command: "sketch.line", params: { points: [[60, 0], [80, 10]] }, dimensions: { length: 30, angle: 45 } }, meta(ops, "a 30 mm line at 45°")));
    const [a, b] = [pos(ops, `${line.created!.curves[0]}.start`), pos(ops, `${line.created!.curves[0]}.end`)];
    expectClose(Math.hypot(b[0] - a[0], b[1] - a[1]), 30, 1e-9);
    expectClose((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI, 45, 1e-9);
    refused(ops.sketch.drawDimensioned({ command: "sketch.circle.center", params: { center: [0, 50], radius: 5 }, dimensions: { width: 3 } }, meta(ops, "a circle's width")), "BadParams");
  });
});

describe("editing", () => {
  // Value: protects=deleting a curve takes its constraints and own points, keeps shared points another curve uses,
  // and construction toggles; fails_when=dangling constraints survive (the solver would throw) or shared points go;
  // why_new=Delete and X in the sketcher; seam=none.
  it("deletes curves with their constraints and toggles construction", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    must(ops.sketch.construction({ curves: ["l1"] }, meta(ops, "the base is construction")));
    expect(view(ops).profiles).toHaveLength(0);
    must(ops.sketch.construction({ curves: ["l1"] }, meta(ops, "and back")));
    must(ops.sketch.delete({ entities: ["l2"] }, meta(ops, "drop the right side")));
    const v = view(ops);
    expect(v.curves.map((c) => c.id)).toEqual(["l1", "l3", "l4"]);
    expect(v.points.map((p) => p.id)).toEqual(["origin", "p1", "p2", "p3", "p4"]); // l2's points are l1's and l3's
    expect(v.constraints.some((c) => JSON.stringify(c.kind).includes('"l2"'))).toBe(false);
    expect(refused(ops.sketch.delete({ entities: ["origin"] }, meta(ops, "the origin")), "BadParams").what).toContain("origin");
  });

  // Value: protects=profile finding refuses crossing curves with their ids, and a T-junction's dangling line bounds
  // nothing while a splitting line makes two regions; fails_when=crossings build garbage or dangling chains break the
  // loop; why_new=profiles.ts is new; seam=none.
  it("splits regions at shared vertices and names crossing curves", () => {
    const m = emptySketch();
    const pts = ([[0, 0], [20, 0], [20, 10], [0, 10], [10, 0], [10, 10]] as const).map((p) => addPoint(m, p).id);
    const [a, b, c, d, e, f] = pts as [string, string, string, string, string, string];
    addLine(m, a, e), addLine(m, e, b), addLine(m, b, c), addLine(m, c, f), addLine(m, f, d), addLine(m, d, a);
    expect(findProfiles(m).profiles).toHaveLength(1);
    addLine(m, e, f); // the middle wall
    const two = findProfiles(m).profiles;
    expect(two.map((p) => p.area)).toEqual([100, 100]);
    const g = addPoint(m, [15, 5]).id;
    addLine(m, e, g); // dangling from a vertex: bounds nothing, crosses nothing
    expect(findProfiles(m).profiles).toHaveLength(2);
    // A line tangent to a circle only touches it: the disc stays a profile.
    const t = emptySketch();
    const disc = addCircle(t, { pos: [0, 0] }, 5);
    const ta = addPoint(t, [-8, 5]).id, tb = addPoint(t, [8, 5]).id;
    addLine(t, ta, tb);
    expect(findProfiles(t).profiles.map((p) => p.outer.segments[0]!.curveId)).toEqual([disc.id]);
    // A line ending on another's interior (a T-junction) and one crossing it are both named.
    const tj = addPoint(m, [5, 5]).id, tk = addPoint(m, [5, 0]).id;
    addLine(m, tj, tk); // ends on the bottom edge between its vertices
    expect(findProfiles(m).error).toContain("cross");
    const n = emptySketch();
    const nq = ([[0, 0], [10, 0], [10, 10], [0, 10]] as const).map((q) => addPoint(n, q).id);
    nq.forEach((q, k) => addLine(n, q, nq[(k + 1) % 4]!));
    addLine(n, addPoint(n, [5, -5]).id, addPoint(n, [5, 5]).id); // crosses the bottom edge
    expect(findProfiles(n).error).toContain("cross");
  });
});

describe("hostile params", () => {
  // Value: protects=the guide's §10 hostile-params pattern over every sketch edit: each key alone with null, ±1e308,
  // an expression, an unbalanced string, [] and {}, and the bare value as params, on a sketch with a rectangle, comes
  // back as a typed refusal (or lands), never a throw and never Internal; fails_when=an evaluator path throws past the
  // RangeError guard or a bound is missing; why_new=the sketch vocabulary is new; seam=none; no_claim=the rest of the
  // catalogue (each unit adds its commands as it lands).
  it("never throws and never answers Internal", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const hostile: unknown[] = [null, 1e308, -1e308, "1/0", "((((((((((1", [], {}];
    for (const [cmd, keys] of Object.entries(SKETCH_EDIT_KEYS) as [SketchEditCommand, readonly string[]][]) {
      for (const key of keys) {
        for (const v of hostile) {
          const r = ops.execute(cmd, { [key]: v }, meta(ops, `hostile ${cmd} ${key}`));
          if (!r.ok) expect(r.error.code, `${cmd} {${key}: ${JSON.stringify(v)}}`).not.toBe("Internal");
        }
      }
      for (const v of hostile) {
        const r = ops.execute(cmd, v as Record<string, unknown>, meta(ops, `bare ${cmd}`));
        expect(r.ok, `${cmd} bare ${JSON.stringify(v)}`).toBe(false);
        if (!r.ok) expect(r.error.code).toBe("BadParams");
      }
    }
    expect(view(ops).report.status).toBe("ok"); // nothing hostile landed in a way that broke the sketch
  });
});
