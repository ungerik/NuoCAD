// The CREATE panel's shapes beyond lines, two-point rectangles, centre circles and arcs, ported from solidcraft's
// crates/engine/src/cmd/sketch.rs (rect_center, rect_three_point, circle_two, circle_three, polygon, slot_parts) and
// sketch_create.rs (midpoint_line, arc_tangent, slot_center_point), called through PilotCadOps as an agent would. Each
// closed shape is extruded 10 mm and its volume compared with the analytic area times the height.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

function view(ops: PilotCadOps) {
  return ops.sketches().at(-1)!;
}

function pos(ops: PilotCadOps, id: string): readonly [number, number] {
  const p = view(ops).points.find((x) => x.id === id);
  if (!p) throw new Error(`no point ${id}`);
  return p.pos;
}

/** The sketch finished and extruded 10 mm: the body's volume. */
function volume(ops: PilotCadOps): number {
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10 }, meta(ops, "10 mm")));
  return ops.getState().bodies[0]!.measures.volume_mm3!;
}

function dof(r: OpResult): number | undefined {
  return (r.evaluation.sketch as { dof?: number } | undefined)?.dof;
}

describe("rectangles", () => {
  it("sketch.rectangle.center: sides about the centre, held by construction diagonals and a centre point", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleCenter({ center: [10, 5], corner: [30, 15] }, meta(ops, "a centre rectangle")));
    const v = view(ops);
    const lines = v.curves.filter((c) => c.type === "line");
    expect(lines.filter((c) => !c.construction)).toHaveLength(4);
    expect(lines.filter((c) => c.construction)).toHaveLength(2);
    expectClose(pos(ops, "p1"), [-10, -5]);
    expectClose(pos(ops, "p3"), [30, 15]);
    expectClose(pos(ops, "p5"), [10, 5]); // the centre
    expect(v.constraints.map((c) => c.kind.kind).sort()).toEqual(["horizontal", "horizontal", "midpoint", "vertical", "vertical"]);
    expect(dof(r)).toBe(4); // centre (2), width and height
    expectClose(volume(ops), 40 * 20 * 10, 1e-6);
  });

  it("sketch.rectangle.center: a centre on the origin is tied to it", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [-8, 6] }, meta(ops, "about the origin")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident" && (c.kind.a === "origin" || c.kind.b === "origin"))).toBe(true);
    expect(dof(r)).toBe(2);
  });

  it("sketch.rectangle.three_point: a turned rectangle whose sides stay square to each other", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleThreePoint({ p0: [0, 0], p1: [30, 40], p2: [-8, 6] }, meta(ops, "a turned rectangle")));
    // The first edge is 50 long; p2 lies 10 from it on its left.
    expectClose(pos(ops, "p3"), [30 - 8, 40 + 6]);
    expectClose(pos(ops, "p4"), [-8, 6]);
    // p0 lands on the origin and is tied to it.
    expect(view(ops).constraints.map((c) => c.kind.kind).sort()).toEqual(["coincident", "parallel", "parallel", "perpendicular"]);
    expect(dof(r)).toBe(3); // its turn about the origin and its two sides
    expectClose(volume(ops), 50 * 10 * 10, 1e-6);
  });

  it("refuses degenerate rectangles with upstream's wording", () => {
    const ops = open();
    expect(refused(ops.sketch.rectangleCenter({ center: [1, 1], corner: [1, 5] }, meta(ops, "flat")), "BadParams").what).toContain("must differ from the centre in x and y");
    expect(refused(ops.sketch.rectangleThreePoint({ p0: [0, 0], p1: [10, 0], p2: [20, 0] }, meta(ops, "flat")), "BadParams").what).toContain("p2 must not be on the first edge");
    expect(refused(ops.sketch.rectangleThreePoint({ p0: [3, 3], p1: [3, 3], p2: [5, 5] }, meta(ops, "no edge")), "BadParams").what).toContain("p0 and p1 must differ");
  });
});

describe("circles", () => {
  it("sketch.circle.two_point: the points are the ends of a diameter", () => {
    const ops = open();
    must(ops.sketch.circleTwoPoint({ p0: [10, 0], p1: [30, 0] }, meta(ops, "a 2-point circle")));
    const c = view(ops).curves[0]!;
    expect(c.type === "circle" && c.r).toBeCloseTo(10, 9);
    expectClose(pos(ops, "c1.center"), [20, 0]);
    expectClose(volume(ops), Math.PI * 100 * 10, 1e-6);
  });

  it("sketch.circle.three_point: through three places, and kept on points it was given", () => {
    const ops = open();
    must(ops.sketch.point({ point: [10, 0] }, meta(ops, "a point")));
    must(ops.sketch.circleThreePoint({ p0: "p1", p1: [0, 10], p2: [-10, 0] }, meta(ops, "a 3-point circle")));
    const c = view(ops).curves[0]!;
    expect(c.type === "circle" && c.r).toBeCloseTo(10, 9);
    expectClose(pos(ops, "c1.center"), [0, 0]);
    expect(view(ops).constraints.filter((k) => k.kind.kind === "point_on_curve")).toEqual([expect.objectContaining({ kind: { kind: "point_on_curve", point: "p1", curve: "c1" } })]);
    expect(refused(ops.sketch.circleThreePoint({ p0: [0, 0], p1: [1, 1], p2: [2, 2] }, meta(ops, "collinear")), "BadParams").what).toContain("collinear");
  });
});

describe("polygons", () => {
  const hexInscribed = (3 * Math.sqrt(3)) / 2; // area of a regular hexagon per corner radius squared

  it("sketch.polygon.inscribed: corners on a construction circle, equal sides; regular with 4 freedoms", () => {
    const ops = open();
    const r = must(ops.sketch.polygonInscribed({ center: [50, 50], radius: 10, sides: 6 }, meta(ops, "a hexagon")));
    const v = view(ops);
    expect(v.curves.filter((c) => c.type === "line")).toHaveLength(6);
    expect(v.curves.filter((c) => c.type === "circle" && c.construction)).toHaveLength(1);
    expectClose(pos(ops, "p1"), [50, 60]); // the first corner at 90°, upstream's default angle
    expect(dof(r)).toBe(4); // centre, size, turn
    expectClose(volume(ops), hexInscribed * 100 * 10, 1e-6);
  });

  it("sketch.polygon.circumscribed: the radius reaches the middles of the sides", () => {
    const ops = open();
    const r = must(ops.sketch.polygonCircumscribed({ center: [50, 50], diameter: 20, sides: 6 }, meta(ops, "a hexagon about a circle")));
    expect(view(ops).curves.filter((c) => c.type === "circle" && c.construction)).toHaveLength(2);
    expect(dof(r)).toBe(4); // still regular (upstream #7395)
    expectClose(volume(ops), 2 * Math.sqrt(3) * 100 * 10, 1e-6); // apothem 10
  });

  it("sketch.polygon.edge: one side given, the polygon on its left", () => {
    const ops = open();
    must(ops.sketch.polygonEdge({ p0: [20, 20], p1: [30, 20], sides: 4 }, meta(ops, "a square on an edge")));
    expectClose(pos(ops, "p1"), [20, 20], 1e-9);
    expectClose(pos(ops, "p2"), [30, 20], 1e-9);
    expectClose(pos(ops, "p3"), [30, 30], 1e-9);
    expectClose(volume(ops), 100 * 10, 1e-6);
  });

  it("takes 6 sides by default and refuses a count outside 3 to 200", () => {
    const ops = open();
    must(ops.sketch.polygonInscribed({ center: [0, 0], radius: 5 }, meta(ops, "default sides")));
    expect(view(ops).curves.filter((c) => c.type === "line")).toHaveLength(6);
    refused(ops.sketch.polygonInscribed({ center: [0, 0], radius: 5, sides: 2 }, meta(ops, "two sides")), "BadParams");
    refused(ops.sketch.polygonEdge({ p0: [0, 0], p1: [1, 0], sides: 4.5 }, meta(ops, "half a side")), "BadParams");
  });
});

describe("slots", () => {
  const area = (length: number, w: number) => length * w + Math.PI * (w / 2) ** 2;

  it("sketch.slot.center_to_center: lines and equal caps held tangent, a construction axis and its middle", () => {
    const ops = open();
    const r = must(ops.sketch.slotCenterToCenter({ p0: [0, 20], p1: [30, 20], width: 10 }, meta(ops, "a slot")));
    const v = view(ops);
    expect(v.curves.map((c) => `${c.type}${c.construction ? "*" : ""}`)).toEqual(["line", "arc", "line", "arc", "line*"]);
    expect(v.constraints.map((c) => c.kind.kind).sort()).toEqual(["equal", "midpoint", "tangent", "tangent", "tangent", "tangent"]);
    expectClose(pos(ops, "p5"), [15, 20]); // the middle
    expect(dof(r)).toBe(5); // two centres and the width
    expectClose(volume(ops), area(30, 10) * 10, 1e-6);
  });

  it("sketch.slot.overall: p0 and p1 are the slot's outer ends", () => {
    const ops = open();
    must(ops.sketch.slotOverall({ p0: [0, 0], p1: [40, 0], width: 10 }, meta(ops, "an overall slot")));
    expectClose(pos(ops, "a2.center"), [5, 0]);
    expectClose(pos(ops, "a1.center"), [35, 0]);
    expect(refused(ops.sketch.slotOverall({ p0: [0, 0], p1: [8, 0], width: 10 }, meta(ops, "too short")), "BadParams").what).toContain("longer than it is wide");
    expectClose(volume(ops), area(30, 10) * 10, 1e-6);
  });

  it("sketch.slot.center_point: the slot's middle and one end's centre", () => {
    const ops = open();
    must(ops.sketch.slotCenterPoint({ center: [10, 10], end: [25, 10], width: 6 }, meta(ops, "a centre slot")));
    expectClose(pos(ops, "a2.center"), [-5, 10]);
    expectClose(volume(ops), area(30, 6) * 10, 1e-6);
  });

  it("refuses a slot without a positive width", () => {
    const ops = open();
    refused(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [10, 0], width: 0 }, meta(ops, "no width")), "BadParams");
    refused(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [0, 0], width: 3 }, meta(ops, "no length")), "BadParams");
  });
});

describe("sketch.line.midpoint", () => {
  it("runs from the end's mirror image through the middle, held there", () => {
    const ops = open();
    must(ops.sketch.lineMidpoint({ mid: [10, 10], end: [20, 15] }, meta(ops, "a midpoint line")));
    expectClose(pos(ops, "l1.start"), [0, 5]);
    expectClose(pos(ops, "l1.end"), [20, 15]);
    expect(view(ops).constraints).toEqual([expect.objectContaining({ kind: { kind: "midpoint", point: "p1", curve: "l1" } })]);
  });

  it("centres on a point it names, the origin included, and refuses an end on the middle", () => {
    const ops = open();
    must(ops.sketch.lineMidpoint({ mid: "origin", end: [10, 0] }, meta(ops, "about the origin")));
    expect(view(ops).constraints).toEqual([expect.objectContaining({ kind: { kind: "midpoint", point: "origin", curve: "l1" } })]);
    expectClose(pos(ops, "l1.start"), [-10, 0]);
    expect(refused(ops.sketch.lineMidpoint({ mid: [3, 3], end: [3, 3] }, meta(ops, "no length")), "BadParams").what).toContain("differ from the midpoint");
  });
});

describe("sketch.arc.tangent", () => {
  it("leaves a line's end along it and stays tangent", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    const r = must(ops.sketch.arcTangent({ start: "l1.end", end: [20, 20] }, meta(ops, "a tangent arc")));
    expect(r.created!.curves).toEqual(["a1"]);
    const v = view(ops);
    const arc = v.curves.find((c) => c.id === "a1")!;
    expect(arc.type === "arc" && arc.start).toBe("l1.end"); // counter-clockwise: it starts on the line's end
    expectClose(pos(ops, "a1.center"), [20, 10]);
    expect(v.constraints.some((c) => c.kind.kind === "tangent" && c.kind.a === "l1" && c.kind.b === "a1")).toBe(true);
  });

  it("turns clockwise when the end is on the right, and may end on an existing point", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.point({ point: [20, -20] }, meta(ops, "where it ends")));
    must(ops.sketch.arcTangent({ start: "l1.end", end: "p1" }, meta(ops, "a clockwise tangent arc")));
    const arc = view(ops).curves.find((c) => c.id === "a1")!;
    expect(arc.type === "arc" && arc.reversed).toBe(true);
    expect(arc.type === "arc" && [arc.start, arc.end].sort()).toEqual(["l1.end", "p1"]);
    expectClose(pos(ops, "a1.center"), [20, -10]);
  });

  it("chains from an arc's end, and refuses a start that is no end, or an end straight ahead", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcTangent({ start: "l1.end", end: [20, 20] }, meta(ops, "first arc")));
    // a1 ends at (20, 20) heading -x; a second arc to (0, 20) straight ahead is refused, one to (10, 30) is not.
    expect(refused(ops.sketch.arcTangent({ start: "a1.end", end: [0, 20] }, meta(ops, "straight on")), "BadParams").what).toContain("straight ahead");
    must(ops.sketch.arcTangent({ start: "a1.end", end: [10, 30] }, meta(ops, "second arc")));
    expect(refused(ops.sketch.arcTangent({ start: "mid:l1", end: [5, 5] }, meta(ops, "a midpoint")), "BadParams").what).toContain("end point of a line or arc");
    must(ops.sketch.point({ point: [50, 50] }, meta(ops, "a lone point")));
    expect(refused(ops.sketch.arcTangent({ start: "p1", end: [60, 60] }, meta(ops, "from a lone point")), "BadParams").what).toContain("no line, arc or spline ends at");
  });
});

describe("replay", () => {
  it("an amended earlier step leaves the shapes' ids and constraints as they landed", () => {
    const ops = open();
    const first = must(ops.sketch.circleCenter({ center: [100, 100], radius: 3 }, meta(ops, "a circle first")));
    must(ops.sketch.polygonInscribed({ center: [0, 0], radius: 10 }, meta(ops, "a hexagon")));
    must(ops.sketch.slotCenterToCenter({ p0: [30, 0], p1: [60, 0], width: 8 }, meta(ops, "a slot")));
    const before = view(ops);
    must(ops.amend(first.feature!, { center: [100, 100], radius: 4 }, meta(ops, "a larger circle")));
    const after = view(ops);
    expect(after.curves.map((c) => c.id)).toEqual(before.curves.map((c) => c.id));
    expect(after.constraints.map((c) => [c.id, c.kind.kind])).toEqual(before.constraints.map((c) => [c.id, c.kind.kind]));
    must(ops.edit.undo(meta(ops, "back")));
    must(ops.edit.undo(meta(ops, "back")));
    expect(view(ops).curves.filter((c) => c.type === "line")).toHaveLength(6);
  });
});

describe("sketch.draw.dimensioned with the new creators (upstream dimension_roles)", () => {
  const dims = (ops: PilotCadOps) => view(ops).constraints.filter((c) => "value" in c.kind && !c.driven).map((c) => [c.kind.kind, (c.kind as { value: number }).value]);

  it("a centre rectangle's width and height size its sides", () => {
    const ops = open();
    must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.center", params: { center: [0, 0], corner: [9, 4] }, dimensions: { width: 20, height: 10 } }, meta(ops, "20 × 10 about the origin")));
    expect(dims(ops)).toEqual([["length", 20], ["length", 10]]);
    expectClose(pos(ops, "p3"), [10, 5], 1e-6);
  });

  it("a 2-point circle's diameter and a 3-point circle's radius", () => {
    const ops = open();
    must(ops.sketch.drawDimensioned({ command: "sketch.circle.two_point", params: { p0: [50, 0], p1: [60, 0] }, dimensions: { diameter: 30 } }, meta(ops, "Ø30")));
    must(ops.sketch.drawDimensioned({ command: "sketch.circle.three_point", params: { p0: [-50, 0], p1: [-40, 10], p2: [-30, 0] }, dimensions: { radius: 4 } }, meta(ops, "R4")));
    expect(dims(ops)).toEqual([["diameter", 30], ["radius", 4]]);
  });

  it("a polygon's radius sizes its support circle; an edge polygon may take its side length instead", () => {
    const ops = open();
    must(ops.sketch.drawDimensioned({ command: "sketch.polygon.inscribed", params: { center: [0, 0], radius: 7, sides: 6 }, dimensions: { radius: 10 } }, meta(ops, "R10 hexagon")));
    expect(dims(ops)).toEqual([["radius", 10]]);
    const c = pos(ops, "c1.center"), corner = pos(ops, "p1");
    expect(Math.hypot(corner[0] - c[0], corner[1] - c[1])).toBeCloseTo(10, 6); // the corners lie on the support circle
    must(ops.sketch.drawDimensioned({ command: "sketch.polygon.edge", params: { p0: [30, 0], p1: [38, 0], sides: 4 }, dimensions: { length: 12 } }, meta(ops, "a 12 mm square")));
    expect(dims(ops).at(-1)).toEqual(["length", 12]);
    refused(ops.sketch.drawDimensioned({ command: "sketch.polygon.edge", params: { p0: [60, 0], p1: [68, 0] }, dimensions: { length: 12, radius: 3 } }, meta(ops, "both")), "BadParams");
  });

  it("a slot's length and width; an overall slot's length is its whole length", () => {
    const ops = open();
    must(ops.sketch.drawDimensioned({ command: "sketch.slot.center_to_center", params: { p0: [0, 0], p1: [20, 0], width: 6 }, dimensions: { length: 30, width: 8 } }, meta(ops, "a 30 mm slot")));
    expect(dims(ops)).toEqual([["length", 30], ["diameter", 8]]);
    must(ops.sketch.drawDimensioned({ command: "sketch.slot.overall", params: { p0: [0, 40], p1: [30, 40], width: 10 }, dimensions: { length: 50 } }, meta(ops, "50 overall")));
    const v = view(ops);
    const caps = v.curves.filter((c) => c.type === "arc").slice(2).map((c) => pos(ops, `${c.id}.center`));
    expect(Math.abs(caps[0]![0] - caps[1]![0]) + 10).toBeCloseTo(50, 6);
    refused(ops.sketch.drawDimensioned({ command: "sketch.slot.overall", params: { p0: [0, 80], p1: [30, 80], width: 10 }, dimensions: { length: 10 } }, meta(ops, "too short")), "BadParams");
  });

  it("a midpoint line's length keeps its middle", () => {
    const ops = open();
    must(ops.sketch.drawDimensioned({ command: "sketch.line.midpoint", params: { mid: [10, 10], end: [14, 10] }, dimensions: { length: 20 } }, meta(ops, "20 long about (10, 10)")));
    const a = pos(ops, "l1.start"), b = pos(ops, "l1.end"), m = pos(ops, "p1");
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(20, 6);
    expectClose(m, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 1e-6);
  });
});

describe("sketch.constraint.symmetry", () => {
  it("mirrors two points about a line; the first point and the line stay", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -10], [0, 10]] }, meta(ops, "a mirror line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    must(ops.sketch.point({ point: [5, 3] }, meta(ops, "a")));
    must(ops.sketch.point({ point: [-7, 1] }, meta(ops, "b")));
    const r = must(ops.sketch.constraintSymmetry({ a: "p1", b: "p2", line: "l1" }, meta(ops, "p2 mirrors p1")));
    expect(view(ops).constraints.find((c) => c.id === r.created!.constraints[0])!.kind).toEqual({ kind: "symmetric", a: "p1", b: "p2", curve: "l1" });
    expectClose(pos(ops, "p1"), [5, 3], 1e-6);
    expectClose(pos(ops, "p2"), [-5, 3], 1e-6);
  });

  it("mirrors two lines end to nearest end, and two circles by their centres with equal radii", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "a mirror line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    must(ops.sketch.line({ points: [[2, 0], [8, 5]] }, meta(ops, "right")));
    must(ops.sketch.line({ points: [[-9, 6], [-1, 1]] }, meta(ops, "left, drawn the other way")));
    must(ops.sketch.constraintSymmetry({ a: "l2", b: "l3", line: "l1" }, meta(ops, "mirror the lines")));
    expectClose(pos(ops, "l3.end"), [-2, 0], 1e-6); // l2.start's mirror is nearest l3.end
    expectClose(pos(ops, "l3.start"), [-8, 5], 1e-6);
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 3 }, meta(ops, "right circle")));
    must(ops.sketch.circleCenter({ center: [-11, 9], radius: 5 }, meta(ops, "left circle")));
    must(ops.sketch.constraintSymmetry({ a: "c1", b: "c2", line: "l1" }, meta(ops, "mirror the circles")));
    expectClose(pos(ops, "c2.center"), [-10, 10], 1e-6);
    expect(view(ops).curves.find((c) => c.id === "c2")!).toMatchObject({ r: expect.closeTo(3, 6) });
  });

  it("is symmetric about a point through a construction line it is the middle of", () => {
    const ops = open();
    must(ops.sketch.point({ point: [4, 2] }, meta(ops, "a")));
    must(ops.sketch.point({ point: [-3, -3] }, meta(ops, "b")));
    must(ops.sketch.constraintSymmetry({ a: "p1", b: "p2", line: "origin" }, meta(ops, "about the origin")));
    expectClose(pos(ops, "p2"), [-4, -2], 1e-6);
    const join = view(ops).curves.at(-1)!;
    expect(join).toMatchObject({ type: "line", construction: true });
  });

  it("takes the sketch axes, and refuses a point on itself and mixed picks", () => {
    const ops = open();
    must(ops.sketch.point({ point: [4, 2] }, meta(ops, "a")));
    must(ops.sketch.point({ point: [-3, -3] }, meta(ops, "b")));
    must(ops.sketch.circleCenter({ center: [9, 9], radius: 1 }, meta(ops, "a circle")));
    // The sketch's y axis (sketch-axes.test.ts has upstream's cases): p2 goes to p1's mirror image across it.
    must(ops.sketch.constraintSymmetry({ a: "p1", b: "p2", line: "y" }, meta(ops, "the y axis")));
    expectClose(pos(ops, "p2"), [-4, 2], 1e-6);
    expect(refused(ops.sketch.constraintSymmetry({ a: "p1", b: "c1", line: "origin" }, meta(ops, "mixed")), "BadParams").what).toContain("two points or two curves");
    refused(ops.sketch.constraintSymmetry({ a: "p1", b: "p2" }, meta(ops, "no line")), "BadParams");
  });
});

describe("sketch.toggle_driven", () => {
  it("makes a dimension a reference and drives the sketch again at the value it measures then", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 30 }, meta(ops, "30 long")));
    const id = d.created!.dimensions[0]!;
    must(ops.sketch.toggleDriven({ constraint: id }, meta(ops, "a reference")));
    expect(view(ops).constraints.find((c) => c.id === id)!.driven).toBe(true);
    must(ops.sketch.drag({ entity: "l1.end", to: [40, 0] }, meta(ops, "longer now")));
    expect(view(ops).constraints.find((c) => c.id === id)!.kind).toMatchObject({ value: expect.closeTo(40, 6) });
    must(ops.sketch.toggleDriven({ constraint: id }, meta(ops, "driving again")));
    const c = view(ops).constraints.find((k) => k.id === id)!;
    expect([c.driven, (c.kind as { value: number }).value]).toEqual([false, expect.closeTo(40, 6)]);
    // The step froze the value it set: undoing the drag and replaying keeps it driving.
    must(ops.edit.undo(meta(ops, "back")));
    must(ops.edit.redo(meta(ops, "forward")));
    expect(view(ops).constraints.find((k) => k.id === id)!.driven).toBe(false);
  });

  it("refuses driving a dimension the sketch already determines, and a constraint that is no dimension", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 30 }, meta(ops, "30 long")));
    const ref = must(ops.sketch.dimension({ entities: ["l1"], driven: true }, meta(ops, "a reference length")));
    expect(refused(ops.sketch.toggleDriven({ constraint: ref.created!.dimensions[0]!, driven: false }, meta(ops, "drive it twice")), "BadParams").what).toContain("determined");
    expect(refused(ops.sketch.toggleDriven({ constraint: "k1" }, meta(ops, "the horizontal")), "BadParams").what).toContain("not a dimension");
  });

  // Value: protects=toggle_driven's `value` for an angle (upstream dim_view.rs make_driving, #10018): degrees in, stored
  // and driven in radians, the lines turning to the typed angle in the one step; a value past MAX_TYPED_VALUE or not
  // finite is refused; fails_when=the degrees are stored as radians (30 turns the lines by 30 rad), or a huge value
  // reaches the solver; why_new=the UI test drives a length only and checks no refusal's reason; seam=none;
  // no_claim=expressions (not ported).
  it("drives an angle at the typed degrees and refuses an unbounded value", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: false }, meta(ops, "a base line")));
    must(ops.sketch.line({ points: [[0, 0], [20, 20]], infer: false }, meta(ops, "a leaning line")));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "l2.start" }, meta(ops, "joined")));
    const ref = must(ops.sketch.dimension({ entities: ["l1", "l2"], driven: true }, meta(ops, "a reference angle")));
    const id = ref.created!.dimensions[0]!;
    expect(view(ops).constraints.find((c) => c.id === id)!.kind.kind).toBe("angle");
    must(ops.sketch.toggleDriven({ constraint: id, driven: false, value: 30 }, meta(ops, "drive it at 30°")));
    const c = view(ops).constraints.find((k) => k.id === id)!;
    expect([c.driven, (c.kind as { value: number }).value]).toEqual([false, expect.closeTo(Math.PI / 6, 12)]);
    const heading = (l: string) => {
      const k = view(ops).curves.find((x) => x.id === l) as { start: string; end: string };
      const [a, b] = [pos(ops, k.start), pos(ops, k.end)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    };
    expect(Math.abs(heading("l2") - heading("l1")) * (180 / Math.PI)).toBeCloseTo(30, 6);
    expect(view(ops).report.status).toBe("ok");
    must(ops.sketch.toggleDriven({ constraint: id, driven: true }, meta(ops, "a reference again")));
    for (const value of [2e9, Infinity, Number.NaN]) {
      expect(refused(ops.sketch.toggleDriven({ constraint: id, driven: false, value }, meta(ops, "too much")), "BadParams").what, String(value)).toMatch(/\/value must be a finite number/);
    }
  });
  // Value: protects=a typed value for a dimension that already drives (an earlier switch to a reference undone or
  // retracted) is checked as strictly as the switch to driving: one the sketch cannot meet is refused, not landed as a
  // step that leaves the sketch unsolved; fails_when=that branch returns strict: false; why_new=/code-review finding;
  // seam=none; no_claim=a value the sketch can meet (sketcher-ui.test.ts sets one).
  it("refuses a typed value a driving dimension cannot reach", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: false }, meta(ops, "a line")));
    const id = must(ops.sketch.dimension({ entities: ["l1"], value: 30 }, meta(ops, "30 long"))).created!.dimensions[0]!;
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "both ends pinned")));
    refused(ops.sketch.toggleDriven({ constraint: id, driven: false, value: 40 }, meta(ops, "40 long while pinned at 30")), "BadParams");
    expect(view(ops).report.status).toBe("ok");
    must(ops.sketch.toggleDriven({ constraint: id, driven: false, value: 30 }, meta(ops, "30, as it is")));
  });

  // Value: protects=a negative value typed into a dimension whose step holds no value (AutoConstrain's, a freed driven
  // one) flips its free side to the other side of its reference at the magnitude, as upstream's parameters.change does
  // (parameters.rs normalize_negative_dimension → Sketch::flip_for_negative_dimension, #17503), and the dimension keeps
  // the magnitude; a replay flips again from the sketch as it stands; fails_when=toggle_driven refuses a negative value,
  // or stores it negative; why_new=TODOS "Sketch: what the 2026-11-22 round left" (the inline editor asked for a length
  // above zero there); seam=none; no_claim=expressions (not ported).
  it("flips a sided distance typed negative to the other side, keeping the magnitude", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    const dims = must(ops.sketch.autoConstrain({}, meta(ops, "constrain it"))).created!.dimensions;
    const dx = dims.find((id) => view(ops).constraints.find((c) => c.id === id)!.kind.kind === "distance_x")!;
    must(ops.sketch.toggleDriven({ constraint: dx, driven: false, value: -14 }, meta(ops, "14 to the left of the origin")));
    expectClose(pos(ops, "c1.center"), [-14, 15], 1e-6);
    expect(view(ops).constraints.find((c) => c.id === dx)).toMatchObject({ driven: false, kind: { kind: "distance_x", value: expect.closeTo(14, 9) } });
    expect(view(ops).report.status).toBe("ok");
    // Undo and redo replay the step: it flips again from the circle back on the right, landing on the left.
    must(ops.edit.undo(meta(ops, "back")));
    expectClose(pos(ops, "c1.center"), [20, 15], 1e-6);
    must(ops.edit.redo(meta(ops, "forward")));
    expectClose(pos(ops, "c1.center"), [-14, 15], 1e-6);

    // A freed reference distance drives again at a negative value: the free end goes to the other side.
    must(ops.sketch.line({ points: [[50, 0], [60, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.constraintFix({ entities: ["l1.start"] }, meta(ops, "its start pinned")));
    const ref = must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], driven: true }, meta(ops, "a reference distance"))).created!.dimensions[0]!;
    must(ops.sketch.toggleDriven({ constraint: ref, driven: false, value: -8 }, meta(ops, "8, the other way")));
    expectClose(pos(ops, "l1.start"), [50, 0], 1e-6);
    expectClose(pos(ops, "l1.end"), [42, 0], 1e-6);
    expect(view(ops).constraints.find((c) => c.id === ref)).toMatchObject({ driven: false, kind: { value: expect.closeTo(8, 9) } });
  });

  // Value: protects=a negative value where no flip applies is refused naming why, as sketch.dimension refuses it: a
  // diameter (a size is never negative), and a distance whose two sides are both fixed; fails_when=the negative value is
  // stored and handed to the solver; why_new=the flip above; seam=none; no_claim=zero for a sided distance (taken as
  // sketch.dimension takes it).
  it("refuses a negative size, and a negative distance whose sides are both fixed", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    const dims = must(ops.sketch.autoConstrain({}, meta(ops, "constrain it"))).created!.dimensions;
    const kind = (id: string) => view(ops).constraints.find((c) => c.id === id)!.kind.kind;
    const diameter = dims.find((id) => kind(id) === "diameter")!;
    expect(refused(ops.sketch.toggleDriven({ constraint: diameter, driven: false, value: -12 }, meta(ops, "a negative size")), "BadParams").what).toMatch(/never negative/);
    must(ops.sketch.line({ points: [[50, 0], [60, 0]], infer: false }, meta(ops, "a line")));
    const ref = must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], driven: true }, meta(ops, "a reference distance"))).created!.dimensions[0]!;
    must(ops.sketch.constraintFix({ entities: ["l1.start", "l1.end"] }, meta(ops, "both ends pinned")));
    expect(refused(ops.sketch.toggleDriven({ constraint: ref, driven: false, value: -10 }, meta(ops, "the other way, pinned")), "BadParams").what).toMatch(/neither side can move/);
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=zero typed into a sided distance through toggle_driven drives it at zero, as sketch.dimension takes
  // it (the point lands on its reference), while a size at zero is still refused; fails_when=the length-above-zero check
  // this branch narrowed to sizes applies to distances again, or the sided branch lets a zero diameter through;
  // why_new=the tests above type negative values only (the refusal test's no_claim); seam=none; no_claim=which side a
  // later negative value takes from zero (flipForNegative's default side).
  it("takes zero for a sided distance, and refuses it for a size", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    const dims = must(ops.sketch.autoConstrain({}, meta(ops, "constrain it"))).created!.dimensions;
    const kind = (id: string) => view(ops).constraints.find((c) => c.id === id)!.kind.kind;
    const dx = dims.find((id) => kind(id) === "distance_x")!;
    const diameter = dims.find((id) => kind(id) === "diameter")!;
    expect(refused(ops.sketch.toggleDriven({ constraint: diameter, driven: false, value: 0 }, meta(ops, "no size")), "BadParams").what).toMatch(/greater than zero/);
    must(ops.sketch.toggleDriven({ constraint: dx, driven: false, value: 0 }, meta(ops, "on the y axis")));
    expectClose(pos(ops, "c1.center"), [0, 15], 1e-6);
    expect(view(ops).constraints.find((c) => c.id === dx)).toMatchObject({ driven: false, kind: { kind: "distance_x", value: 0 } });
    expect(view(ops).report.status).toBe("ok");
  });
});

describe("sketch create params validation", () => {
  // Generated by /ship coverage audit.
  // Value: protects=new create commands refuse out-of-range sides/width and draw.dimensioned refuses foreign inner keys,
  // naming the bad pointer; fails_when=a guard in editParamsError is dropped or points at the wrong key;
  // why_new=no test sent bad sides, width or nested params; seam=none; no_claim=solver behaviour of valid shapes
  it("names the bad key for sides, width and a dimensioned draw's inner params", () => {
    const ops = open();
    expect(refused(ops.sketch.polygonInscribed({ center: [0, 0], radius: 5, sides: 2 }, meta(ops, "two sides")), "BadParams").what).toContain("/sides");
    expect(refused(ops.sketch.polygonInscribed({ center: [0, 0], radius: 5, diameter: 10 } as never, meta(ops, "both")), "BadParams").what).toContain("/diameter");
    expect(refused(ops.sketch.slotCenterToCenter({ p0: [0, 0], p1: [10, 0], width: 0 }, meta(ops, "no width")), "BadParams").what).toContain("/width");
    const nested = refused(ops.sketch.drawDimensioned({ command: "sketch.circle.center", params: { center: [0, 0], radius: 5, sketch: "x" }, dimensions: { radius: 5 } }, meta(ops, "a sketch key inside")), "BadParams");
    expect(nested.what).toContain("/params/sketch");
    const inner = refused(ops.sketch.drawDimensioned({ command: "sketch.polygon.inscribed", params: { center: [0, 0], radius: 5, sides: 99999 }, dimensions: {} }, meta(ops, "bad inner")), "BadParams");
    expect(inner.what).toContain("/sides");
    expect(inner.context).toMatchObject({ within: "sketch.draw.dimensioned" });
    expect(view(ops).curves).toHaveLength(0);
  });
});
