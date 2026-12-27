// The construction axes, points and planes of src/ops/construct.ts, ported from solidcraft at 0b976da3
// (crates/engine/tests/unit/construct_tests.rs, whose parts and values these are): what each comes to, what it refuses in
// upstream's words, and that it follows what it was made from.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, reopened, solver } from "./support.js";

type P3 = readonly [number, number, number];
type Params = Record<string, unknown>;

const run = (ops: PilotCadOps, id: string, params: Params): OpResult => must(ops.execute(id, params, meta(ops, id)));
const amend = (ops: PilotCadOps, step: string, params: Params) => must(ops.amend(step, params, meta(ops, "amend")));
const status = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!;
/** Why a call is refused; nothing lands. */
const refusal = (ops: PilotCadOps, id: string, params: Params): string => {
  const before = ops.getState().revision;
  const r = ops.execute(id, params, meta(ops, "refused"));
  if (r.ok) throw new Error(`expected a refusal of ${id} ${JSON.stringify(params)}`);
  expect(ops.getState().revision).toBe(before);
  return `${r.error.what} ${JSON.stringify(r.error.context)}`;
};

const near = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const nearest = <T>(all: readonly T[], at: P3, where: (x: T) => P3): T => all.reduce((best, x) => (near(where(x), at) < near(where(best), at) ? x : best));
const topology = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!;
/** The face, edge or corner of a step nearest a point, as a call names it. */
const face = (ops: PilotCadOps, step: string, at: P3) => ({ face: { step, role: nearest(topology(ops, step).faces, at, (f) => f.center).role } });
const edge = (ops: PilotCadOps, step: string, at: P3) => ({ edge: { step, role: nearest(topology(ops, step).edges, at, (e) => e.midpoint).role } });
const vertex = (ops: PilotCadOps, step: string, at: P3) => ({ vertex: { step, role: nearest(topology(ops, step).vertices!, at, (v) => v.point).role } });

const axis = (ops: PilotCadOps, id: string, params: Params) => {
  const { feature } = run(ops, `construct.axis.${id}`, params);
  return { feature, now: () => ops.getState().axes!.find((a) => a.id === feature)! };
};
const point = (ops: PilotCadOps, id: string, params: Params) => {
  const { feature } = run(ops, `construct.point.${id}`, params);
  return { feature, now: () => ops.getState().points!.find((p) => p.id === feature)!.at };
};
const plane = (ops: PilotCadOps, id: string, params: Params) => {
  const { feature } = run(ops, `construct.plane.${id}`, params);
  return { feature, now: () => ops.getState().planes!.find((p) => p.id === feature)!.frame };
};
const XYZ = (x: number, y: number, z: number): P3 => [x, y, z];
/** `a` runs along `b`, either way. */
const along = (a: P3, b: P3) => {
  const l = Math.hypot(...b) * Math.hypot(...a);
  expect(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / l).toBeCloseTo(1, 9);
};
const pointsAlong = (a: P3, b: P3) => expect((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...b) * Math.hypot(...a))).toBeCloseTo(1, 9);

/** Upstream's part: a box 40 x 30 x 20 at the origin, a cylinder, a sphere and a torus. */
function part() {
  const ops = new PilotCadOps(kernel, solver);
  const b = run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Box" }).feature;
  const c = run(ops, "solid.cylinder", { base: [60, 0, 0], radius: 5, height: 10, name: "Cylinder", operation: "new" }).feature;
  const s = run(ops, "solid.sphere", { center: [0, 0, 60], radius: 5, name: "Sphere", operation: "new" }).feature;
  const t = run(ops, "solid.torus", { center: [0, 60, 0], major: 10, minor: 2, name: "Torus", operation: "new" }).feature;
  const side = { face: { step: c, role: topology(ops, c).faces.find((f) => Math.abs(f.center[2] - 5) < 1e-6)!.role } };
  const only = (step: string) => ({ face: { step, role: topology(ops, step).faces[0]!.role } });
  return { ops, b, c, s, t, side, ball: only(s), ring: only(t) };
}
type Part = ReturnType<typeof part>;
const top = (p: Part) => face(p.ops, p.b, [20, 15, 20]);
const right = (p: Part) => face(p.ops, p.b, [40, 15, 10]);
const back = (p: Part) => face(p.ops, p.b, [20, 30, 10]);
const corner = (p: Part, x: number, y: number, z: number) => vertex(p.ops, p.b, [x, y, z]);

/** A finished sketch on `on` with what `draw` puts in it. */
function sketch(ops: PilotCadOps, on: unknown, ...draw: [string, Params][]) {
  const id = run(ops, "sketch.create", { plane: on }).feature;
  const made = draw.map(([command, params]) => run(ops, command, params));
  run(ops, "sketch.finish", {});
  return { id, made, curve: (i = 0) => ({ sketch: id, curve: made[i]!.created!.curves[0]! }) };
}

describe("construct.axis", () => {
  it("goes through a cylinder, a cone or a torus", () => {
    const p = part();
    const c = axis(p.ops, "through_cylinder", { face: p.side });
    expect(c.now().name).toBe("Axis1");
    expectClose([c.now().origin[0], c.now().origin[1]], [60, 0]);
    along(c.now().dir, [0, 0, 1]);
    const t = axis(p.ops, "through_cylinder", { face: p.ring }).now();
    expectClose([t.origin[0], t.origin[1]], [0, 60]);
    along(t.dir, [0, 0, 1]);
    expect(refusal(p.ops, "construct.axis.through_cylinder", { face: top(p) })).toContain("the face is not a cylinder, cone or torus");
    // It follows the cylinder.
    amend(p.ops, p.c, { base: [70, 5, 0] });
    expectClose([c.now().origin[0], c.now().origin[1]], [70, 5]);
  });

  it("goes through a cone, whose axis comes from its circles", () => {
    const { ops, extrude } = (() => {
      const ops = new PilotCadOps(kernel, solver);
      const k = sketch(ops, "XY", ["sketch.circle.center", { center: [7, 3], radius: 10 }]);
      return { ops, extrude: run(ops, "solid.extrude", { sketch: k.id, distance: 10, taper: -20, name: "Cone" }).feature };
    })();
    const side = topology(ops, extrude).faces.find((f) => Math.abs(f.center[2]) > 1e-6 && Math.abs(f.center[2] - 10) > 1e-6)!;
    const a = axis(ops, "through_cylinder", { face: { face: { step: extrude, role: side.role } } }).now();
    expectClose([a.origin[0], a.origin[1]], [7, 3]);
    along(a.dir, [0, 0, 1]);
  });

  // The kernel gives a cone by two circles 10 mm apart along its side: with a small one the second lies past the tip.
  it.each([20, 5, 3, 1.5])("goes through a 1 mm chamfer of a cylinder of radius %d, and a plane touches it", (radius) => {
    const ops = new PilotCadOps(kernel, solver);
    const c = run(ops, "solid.cylinder", { base: [0, 0, 0], radius, height: 10, name: "Pin" }).feature;
    const bevel = run(ops, "solid.chamfer", { edges: [edge(ops, c, [0, 0, 10]).edge], distance: 1 }).feature;
    const cone = { face: { step: bevel, role: topology(ops, bevel).faces.find((f) => f.center[2] > 9.1 && f.center[2] < 9.9)!.role } };
    const a = axis(ops, "through_cylinder", { face: cone }).now();
    // From the tip to where it opens: down.
    expectClose([a.origin[0], a.origin[1], ...a.dir], [0, 0, 0, 0, -1]);
    const h = Math.SQRT1_2, on = XYZ(radius - 0.5, 0, 9.5);
    const t = plane(ops, "tangent", { face: cone, at: on }).now();
    expectClose([...t.normal, ...t.origin], [h, 0, h, ...on]);
    const n = axis(ops, "normal_to_face", { face: cone, point: { point: [on[0] + 1, 0, on[2] + 1] } }).now();
    expectClose([...n.dir, ...n.origin], [h, 0, h, ...on]);
  });

  it("stands square on a face, a round face or a plane, through a point", () => {
    const p = part();
    const on = axis(p.ops, "normal_to_face", { face: top(p), point: { point: [10, 10, 25] } }).now();
    expectClose(on.origin, [10, 10, 20]);
    along(on.dir, [0, 0, 1]);
    const c = axis(p.ops, "normal_to_face", { face: p.side, point: { point: [70, 0, 5] } }).now();
    expectClose(c.origin, [65, 0, 5]);
    along(c.dir, [1, 0, 0]);
    const xz = axis(p.ops, "normal_to_face", { face: { plane: "XZ" }, point: { point: [10, 10, 25] } }).now();
    expectClose(xz.origin, [10, 0, 25]);
    along(xz.dir, [0, 1, 0]);
    run(p.ops, "construct.plane.offset", { base: "XY", offset: 7, name: "Shelf" });
    const shelf = axis(p.ops, "normal_to_face", { face: { plane: "Shelf" }, point: { point: [3, 4, 50] } }).now();
    expectClose(shelf.origin, [3, 4, 7]);
    along(shelf.dir, [0, 0, 1]);
    expect(refusal(p.ops, "construct.axis.normal_to_face", { face: p.side, point: { point: [60, 0, 5] } })).toContain("the point is on the face's axis");
  });

  it("goes where two planes meet, through two points and along an edge", () => {
    const p = part();
    const planes = axis(p.ops, "two_planes", { a: { plane: "XZ" }, b: right(p) }).now();
    expectClose([planes.origin[0], planes.origin[1]], [40, 0]);
    along(planes.dir, [0, 0, 1]);
    expect(refusal(p.ops, "construct.axis.two_planes", { a: { plane: "XY" }, b: top(p) })).toContain("the planes are parallel");
    const points = axis(p.ops, "two_points", { a: corner(p, 0, 0, 0), b: corner(p, 40, 30, 20) }).now();
    pointsAlong(points.dir, [40, 30, 20]);
    expect(refusal(p.ops, "construct.axis.two_points", { a: { point: [1, 2, 3] }, b: { point: [1, 2, 3] } })).toContain("the two points coincide");
    const e = axis(p.ops, "edge", { edge: edge(p.ops, p.b, [20, 0, 0]) }).now();
    along(e.dir, [1, 0, 0]);
    expectClose([e.origin[1], e.origin[2]], [0, 0]);
    expect(refusal(p.ops, "construct.axis.edge", { edge: edge(p.ops, p.c, [55, 0, 10]) })).toContain("the edge is not straight");
    expect(refusal(p.ops, "construct.axis.edge", { edge: corner(p, 0, 0, 0) })).toContain("pick an edge, line or axis");
  });

  it("runs the other way with reverse, takes X, Y and Z for the origin's axes only, and keeps its name to its kind", () => {
    const p = part();
    const a = axis(p.ops, "two_points", { a: { point: [0, 0, 0] }, b: { point: [0, 0, 9] }, reverse: true, name: "Spindle" });
    expectClose(a.now().dir, [0, 0, -1]);
    expect(refusal(p.ops, "construct.axis.edge", { edge: { axis: "Z" }, name: "x" })).toContain("reserved for an axis of the origin (X)");
    expect(refusal(p.ops, "construct.axis.edge", { edge: { axis: "Z" }, name: "SPINDLE" })).toContain("a name no other construction axis of the component has");
    run(p.ops, "construct.point.vertex", { point: { point: [0, 0, 0] }, name: "Spindle" });
    const same = axis(p.ops, "edge", { edge: { axis: "Spindle" } });
    amend(p.ops, a.feature, { reverse: null, name: "Shaft" });
    expectClose(same.now().dir, [0, 0, 1]);
    expect(p.ops.foldedSteps().find((x) => x.stepId === same.feature)!.params["edge"]).toEqual({ axis: a.feature });
  });
});

describe("construct.point", () => {
  it("is put at a corner, where two edges and where three planes meet", () => {
    const p = part();
    const v = point(p.ops, "vertex", { point: corner(p, 40, 30, 20) });
    expectClose(v.now(), [40, 30, 20]);
    const two = point(p.ops, "two_edges", { a: edge(p.ops, p.b, [20, 0, 0]), b: edge(p.ops, p.b, [40, 0, 10]) });
    expectClose(two.now(), [40, 0, 0]);
    const three = point(p.ops, "three_planes", { a: right(p), b: back(p), c: top(p) });
    expectClose(three.now(), [40, 30, 20]);
    amend(p.ops, p.b, { length: 50, height: 22 });
    expectClose(v.now(), [50, 30, 22]);
    expectClose(two.now(), [50, 0, 0]);
    expectClose(three.now(), [50, 30, 22]);
    expect(refusal(p.ops, "construct.point.two_edges", { a: { axis: "X" }, b: edge(p.ops, p.b, [25, 30, 0]) })).toContain("the edges are parallel");
    expect(refusal(p.ops, "construct.point.three_planes", { a: { plane: "XY" }, b: top(p), c: { plane: "XZ" } })).toContain("two of the planes are parallel");
    expect(refusal(p.ops, "construct.point.vertex", { point: { plane: "XY" } })).toContain("pick a point, vertex or sketch point");
  });

  it("is the centre of a round edge, a sphere or a torus", () => {
    const p = part();
    expectClose(point(p.ops, "center", { of: edge(p.ops, p.c, [55, 0, 10]) }).now(), [60, 0, 10]);
    expectClose(point(p.ops, "center", { of: p.ball }).now(), [0, 0, 60]);
    expectClose(point(p.ops, "center", { of: p.ring }).now(), [0, 60, 0]);
    expect(refusal(p.ops, "construct.point.center", { of: top(p) })).toContain("the face is not a sphere or torus");
    expect(refusal(p.ops, "construct.point.center", { of: edge(p.ops, p.b, [20, 0, 0]) })).toContain("the edge is not circular");
    const k = sketch(p.ops, "XY", ["sketch.circle.center", { center: [80, 10], radius: 3 }], ["sketch.line", { points: [[90, 0], [95, 5]] }]);
    expectClose(point(p.ops, "center", { of: k.curve(0) }).now(), [80, 10, 0]);
    expect(refusal(p.ops, "construct.point.center", { of: k.curve(1) })).toContain("is not a circle or arc");
  });

  it("is the average of points, and follows them", () => {
    const p = part();
    expectClose(point(p.ops, "average", { points: [corner(p, 0, 0, 0), corner(p, 40, 30, 20)] }).now(), [20, 15, 10]);
    expectClose(point(p.ops, "average", { points: [corner(p, 0, 0, 0), corner(p, 40, 0, 0), corner(p, 0, 30, 0)] }).now(), [40 / 3, 10, 0]);
    const a = point(p.ops, "vertex", { point: { point: [0, 0, 0] }, name: "A" });
    const mid = point(p.ops, "average", { points: [{ construct_point: "A" }, { point: [10, 20, 30] }, { point: [10, 0, 0] }, { point: [0, 20, 30] }] });
    expectClose(mid.now(), [5, 10, 15]);
    amend(p.ops, a.feature, { point: { point: [-20, 0, 0] } });
    expectClose(mid.now(), [0, 10, 15]);
    expect(refusal(p.ops, "construct.point.average", { points: [corner(p, 0, 0, 0)] })).toContain("two or more points");
    expect(refusal(p.ops, "construct.point.average", { points: "Box" })).toContain("two or more points");
  });

  it("is where an edge or the axis of a round edge meets a plane", () => {
    const p = part();
    expectClose(point(p.ops, "edge_plane", { edge: edge(p.ops, p.b, [20, 0, 0]), plane: { plane: { origin: [12, 0, 0], normal: [1, 0, 0] } } }).now(), [12, 0, 0]);
    expect(refusal(p.ops, "construct.point.edge_plane", { edge: edge(p.ops, p.b, [20, 0, 0]), plane: { plane: "XY" } })).toContain("the edge is parallel to the plane");
    const ops = new PilotCadOps(kernel, solver);
    const cyl = run(ops, "solid.cylinder", { base: [0, 0, 0], radius: 23, height: 20, name: "Can" }).feature;
    const rim = edge(ops, cyl, [-23, 0, 20]);
    const at = (plane: unknown, other_side = false) => point(ops, "edge_plane", { edge: rim, plane, ...(other_side ? { other_side } : {}) });
    const [yz, yzOther, xz, xzOther] = [at({ plane: "YZ" }), at({ plane: "YZ" }, true), at({ plane: "XZ" }), at({ plane: "XZ" }, true)];
    expectClose(yz.now().map(Math.abs), [0, 23, 20]);
    expectClose(yzOther.now(), [0, -yz.now()[1], 20]);
    expectClose(xz.now().map(Math.abs), [23, 0, 20]);
    expectClose(xzOther.now(), [-xz.now()[0], 0, 20]);
    expectClose(at({ plane: "XY" }).now(), [0, 0, 0]);
    const signs = () => [yz, yzOther, xz, xzOther].map((x) => x.now().map((v) => Math.sign(Math.round(v)) || 0));
    const sides = signs();
    amend(ops, cyl, { radius: 30 });
    expect(signs()).toEqual(sides);
    const beside = (x: number) => ({ plane: { origin: [x, 0, 0], normal: [1, 0, 0] } });
    expectClose(at(beside(30)).now(), [30, 0, 20], 1e-5);
    expectClose(at(beside(30), true).now(), [30, 0, 20], 1e-5);
    expect(refusal(ops, "construct.point.edge_plane", { edge: rim, plane: beside(40) })).toContain("the curve does not cross the plane");
  });

  it("is where a sketch curve crosses a plane", () => {
    const ops = new PilotCadOps(kernel, solver);
    const upright = (x: number) => ({ plane: { origin: [x, 0, 0], normal: [1, 0, 0] } });
    const s = sketch(ops, "XY",
      ["sketch.spline.control_point", { points: [[0, 0], [10, 8], [20, -3], [30, 5]] }],
      ["sketch.circle.center", { center: [50, 0], radius: 5 }],
      ["sketch.spline.control_point", { points: [[0, -2.925], [10, 8.25], [20, -18.7416666666667], [30, 16.1]] }]);
    expectClose(point(ops, "edge_plane", { edge: s.curve(0), plane: upright(15) }).now(), [15, 2.5, 0]);
    const a = point(ops, "edge_plane", { edge: s.curve(1), plane: upright(50) }).now();
    const b = point(ops, "edge_plane", { edge: s.curve(1), plane: upright(50), other_side: true }).now();
    expectClose([a[0], Math.abs(a[1]), b[0], a[1] + b[1]], [50, 5, 50, 0]);
    expectClose(point(ops, "edge_plane", { edge: s.curve(1), plane: upright(55) }).now(), [55, 0, 0], 1e-5);
    expect(refusal(ops, "construct.point.edge_plane", { edge: s.curve(2), plane: { plane: "XZ" } })).toContain("the curve crosses the plane more than twice");
    expect(refusal(ops, "construct.point.edge_plane", { edge: s.curve(1), plane: { plane: "XY" } })).toContain("the curve lies in the plane, or part of it does");
  });

  it("is a part of the way along an edge or curve by its length", () => {
    const p = part();
    const q = point(p.ops, "along_path", { path: edge(p.ops, p.b, [20, 0, 0]), t: 0.25 }).now();
    expect(Math.min(near(q, [10, 0, 0]), near(q, [30, 0, 0]))).toBeLessThan(1e-9);
    const s = sketch(p.ops, "XY", ["sketch.arc.center_point", { center: [0, 0], start: [10, 0], end: [0, 10] }]);
    const third = point(p.ops, "along_path", { path: s.curve(), t: "1/3" }).now();
    expectClose(third, [10 * Math.cos(Math.PI / 6), 5, 0], 1e-12);
    for (const t of [1.5, -0.25, "2"]) expect(refusal(p.ops, "construct.point.along_path", { path: s.curve(), t })).toContain("0 (its start) to 1 (its end)");
    expect(refusal(p.ops, "construct.point.along_path", { path: s.curve(), t: "2 mm" })).toContain("/t");
    expect(refusal(p.ops, "construct.point.along_path", { path: s.curve(), chain: 1 })).toContain("true or false");
    expect(refusal(p.ops, "construct.point.along_path", { path: top(p) })).toContain("pick an edge or sketch curve as the path");
  });

  it("runs along the smooth chain an edge is in", () => {
    const { ops, b } = part();
    // The upright edges rounded: the top rim is one smooth loop.
    const uprights = [[0, 0, 10], [40, 0, 10], [40, 30, 10], [0, 30, 10]].map((m) => edge(ops, b, m as unknown as P3).edge);
    const round = run(ops, "solid.fillet", { edges: uprights, radius: 5 }).feature;
    const path = edge(ops, round, [20, 0, 20]);
    const [start, end, half] = [0, 1, 0.5].map((t) => point(ops, "along_path", { path, t, chain: true }).now());
    expectClose(start!, end!);
    expect(Math.min(near(start!, [5, 0, 20]), near(start!, [35, 0, 20]))).toBeLessThan(1e-6);
    expectClose(half!, [40 - start![0], 30, 20]);
    expectClose(point(ops, "along_path", { path }).now(), [20, 0, 20]);
  });

  it("runs along an open chain from one corner to the other, and refuses one that branches", () => {
    const { ops, b } = part();
    const round = run(ops, "solid.fillet", { edges: [edge(ops, b, [40, 30, 10]).edge], radius: 10 }).feature;
    const path = edge(ops, round, [15, 30, 20]);
    const ends = [0, 1].map((t) => point(ops, "along_path", { path, t, chain: true }).now());
    expect(ends.map((e) => (near(e, [0, 30, 20]) < 1e-6 ? "back" : near(e, [40, 0, 20]) < 1e-6 ? "front" : String(e))).sort()).toEqual(["back", "front"]);
    const s = sketch(ops, "XY", ["sketch.line", { points: [[100, 0], [110, 0]] }], ["sketch.line", { points: [[110, 0], [120, 0]] }], ["sketch.line", { points: [[110, 0], [130, 0.01]] }]);
    expect(refusal(ops, "construct.point.along_path", { path: s.curve(0), chain: true })).toContain("the tangent chain branches at a point");
  });
});

describe("construct.plane from picked geometry", () => {
  it("lies midway between two planes, or halves the angle between them", () => {
    const p = part();
    const mid = plane(p.ops, "midplane", { a: { plane: "XY" }, b: top(p) });
    expect(mid.now()).toEqual({ origin: [0, 0, 10], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    amend(p.ops, p.b, { height: 30 });
    expectClose(mid.now().origin, [0, 0, 15]);
    const diagonal = plane(p.ops, "midplane", { a: right(p), b: face(p.ops, p.b, [20, 30, 15]) }).now();
    const off = (q: P3) => (q[0] - diagonal.origin[0]) * diagonal.normal[0] + (q[1] - diagonal.origin[1]) * diagonal.normal[1] + (q[2] - diagonal.origin[2]) * diagonal.normal[2];
    expectClose([off([40, 30, 0]), off([41, 31, 5])], [0, 0]);
    expect(refusal(p.ops, "construct.plane.midplane", { a: { plane: "XY" }, b: p.side })).toContain("the face is not planar");
  });

  it("goes through two edges, an axis and a point, or three points", () => {
    const p = part();
    const on = (f: { origin: P3; normal: P3 }, ...q: P3[]) => q.forEach((x) => expect(Math.abs((x[0] - f.origin[0]) * f.normal[0] + (x[1] - f.origin[1]) * f.normal[1] + (x[2] - f.origin[2]) * f.normal[2])).toBeLessThan(1e-9));
    on(plane(p.ops, "two_edges", { a: edge(p.ops, p.b, [20, 0, 0]), b: edge(p.ops, p.b, [20, 30, 20]) }).now(), [0, 0, 0], [40, 0, 0], [40, 30, 20]);
    expect(refusal(p.ops, "construct.plane.two_edges", { a: edge(p.ops, p.b, [20, 0, 0]), b: edge(p.ops, p.b, [40, 15, 20]) })).toContain("the edges are not in one plane");
    expect(refusal(p.ops, "construct.plane.two_edges", { a: { axis: "X" }, b: edge(p.ops, p.b, [20, 0, 0]) })).toContain("the edges are on one line");
    const three = plane(p.ops, "three_points", { a: corner(p, 0, 0, 0), b: corner(p, 40, 0, 0), c: corner(p, 40, 30, 20) });
    on(three.now(), [0, 0, 0], [40, 0, 0], [40, 30, 20]);
    expect(refusal(p.ops, "construct.plane.three_points", { a: { point: [0, 0, 0] }, b: { point: [1, 1, 1] }, c: { point: [3, 3, 3] } })).toContain("the three points are on one line");
    const held = plane(p.ops, "axis_point", { axis: { axis: "Z" }, point: { point: [10, 20, 30] } }).now();
    along(held.normal, [-20, 10, 0]);
    expect(refusal(p.ops, "construct.plane.axis_point", { axis: { axis: "Z" }, point: { point: [0, 0, 5] } })).toContain("use Plane Through Point, Square To Line");
    // A round edge stands for its centre; about the axis itself it says no one point.
    along(plane(p.ops, "axis_point", { axis: { axis: "Z" }, point: edge(p.ops, p.c, [55, 0, 10]) }).now().normal, [0, 1, 0]);
    expect(refusal(p.ops, "construct.plane.axis_point", { axis: p.side, point: edge(p.ops, p.c, [55, 0, 10]) })).toContain("the edge's centre is on the axis");
  });

  it("stands square to a plane along a line, and square to a line at a point", () => {
    const p = part();
    along(plane(p.ops, "perpendicular", { plane: face(p.ops, p.b, [20, 15, 0]), line: edge(p.ops, p.b, [20, 0, 0]) }).now().normal, [0, 1, 0]);
    along(plane(p.ops, "perpendicular", { plane: { plane: "XZ" }, line: { axis: "Z" } }).now().normal, [1, 0, 0]);
    expect(refusal(p.ops, "construct.plane.perpendicular", { plane: { plane: "XY" }, line: { axis: "Z" } })).toContain("the line is square to the plane");
    const z = plane(p.ops, "square_to_line", { line: { axis: "Z" }, point: { point: [0, 0, 5] } }).now();
    along(z.normal, [0, 0, 1]);
    expectClose(z.origin, [0, 0, 5]);
    const e = plane(p.ops, "square_to_line", { line: edge(p.ops, p.b, [20, 0, 0]), point: corner(p, 40, 30, 0) }).now();
    along(e.normal, [1, 0, 0]);
    expectClose(e.origin, [40, 30, 0]);
    along(plane(p.ops, "square_to_line", { line: p.side, point: { point: [0, 0, 5] } }).now().normal, [0, 0, 1]);
  });

  it("touches a round face where it is picked or where a reference turns it", () => {
    const p = part();
    const tangent = (params: Params) => plane(p.ops, "tangent", params).now();
    const c = tangent({ face: p.side, at: [65, 0, 5] });
    along(c.normal, [1, 0, 0]);
    expectClose(c.origin, [65, 0, 5]);
    const s = tangent({ face: p.ball, at: [0, 0, 65] });
    along(s.normal, [0, 0, 1]);
    expectClose(s.origin, [0, 0, 65]);
    // Picked 60 degrees round, turned to face along XZ's normal.
    const round: P3 = [60 + 5 * Math.cos(Math.PI / 3), 5 * Math.sin(Math.PI / 3), 5];
    const turned = tangent({ face: p.side, at: round, reference: { plane: "XZ" } });
    along(turned.normal, [0, 1, 0]);
    expectClose(turned.origin, [60, 5, 5]);
    expectClose(tangent({ face: p.side, at: round, reference: { plane: "XZ" }, angle: 30 }).normal, [-0.5, Math.sqrt(3) / 2, 0]);
    const byFace = tangent({ face: p.side, at: round, reference: right(p) });
    along(byFace.normal, [1, 0, 0]);
    expectClose(byFace.origin, [65, 0, 5]);
    const torus = tangent({ face: p.ring, at: [0, 72, 0], reference: { plane: "XZ" } });
    along(torus.normal, [0, 1, 0]);
    expectClose(torus.origin[1], 72);
    expectClose(tangent({ face: p.ball, at: [3, 0, 56], reference: { plane: "XY" } }).origin[2], 55);
    const no = (params: Params) => refusal(p.ops, "construct.plane.tangent", params);
    expect(no({ face: p.side, at: round, reference: { plane: "XY" } })).toContain("the reference is square to the face's axis");
    expect(no({ face: p.ball, at: [0, 0, 65], reference: { plane: "XY" }, angle: 30 })).toContain("a sphere has no axis to turn the plane about");
    expect(no({ face: p.side, at: round, angle: 30 })).toContain("`angle` turns the plane from a `reference`: give one");
    expect(no({ face: p.side, at: "top" })).toContain("/at");
    expect(no({ face: p.side, reference: { plane: "XZ" }, point: { point: [65, 0, 5] } })).toContain("give one or the other");
    expect(no({ face: { plane: "XY" }, point: { point: [65, 0, 5] } })).toContain("pick a face");
  });

  it("follows a parameter that turns it", () => {
    const p = part();
    run(p.ops, "parameters.add", { name: "lean", expression: "0 deg" });
    const t = plane(p.ops, "tangent", { face: p.side, at: [60, 5, 5], reference: { plane: "XZ" }, angle: "lean" });
    expectClose(t.now().normal, [0, 1, 0]);
    run(p.ops, "parameters.change", { name: "lean", expression: "30 deg" });
    expectClose(t.now().normal, [-0.5, Math.sqrt(3) / 2, 0]);
  });

  it("touches a face where a point on it, or on a face joined smoothly to it, is", () => {
    const { ops, b } = part();
    const round = run(ops, "solid.fillet", { edges: [edge(ops, b, [40, 30, 10]).edge], radius: 10 }).feature;
    const rim = edge(ops, round, [15, 30, 20]);
    const at = point(ops, "along_path", { path: rim, t: 0.5, chain: true, name: "Run" });
    const side = face(ops, round, [15, 30, 10]);
    const t = plane(ops, "tangent", { face: side, point: { construct_point: "Run" } });
    const q = at.now();
    const out: P3 = q[0] <= 30 ? [0, 1, 0] : q[1] <= 20 ? [1, 0, 0] : [(q[0] - 30) / 10, (q[1] - 20) / 10, 0];
    expectClose(t.now().normal, out, 1e-5);
    expectClose(t.now().origin, q, 1e-5);
    amend(ops, at.feature, { t: 0.05 });
    const flat = at.now();
    expectClose(t.now().normal, flat[1] > 29 ? [0, 1, 0] : [1, 0, 0]);
    expect(refusal(ops, "construct.plane.tangent", { face: side, point: { point: [20, 15, 10] } })).toContain("the point is not on the picked face or a face joined smoothly to it");
  });

  it("keeps a hole's side out of its axis where a point places it", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { corner: [-20, -20, 0], length: 40, width: 40, height: 12, name: "Block" });
    const cut = run(ops, "solid.cylinder", { base: [0, 0, 0], radius: 5, height: 10, operation: "cut", targets: ["Block"] }).feature;
    const wall = topology(ops, cut).faces.find((f) => Math.abs(f.center[2] - 5) < 1e-6)!;
    const picked = { face: { step: cut, role: wall.role } };
    const bare = plane(ops, "tangent", { face: picked, at: [5, 0, 5] }).now();
    const placed = plane(ops, "tangent", { face: picked, point: { point: [5, 0, 5] } }).now();
    expectClose(bare.normal, [1, 0, 0]);
    expectClose(placed.normal, bare.normal);
  });

  it("touches a free-form face where it is nearest the pick", () => {
    const ops = new PilotCadOps(kernel, solver);
    const k = sketch(ops, "XY", ["sketch.ellipse", { center: [0, 0], major: [20, 0], minor_radius: 10 }]);
    const body = run(ops, "solid.extrude", { sketch: k.id, distance: 10, name: "Oval" }).feature;
    const wall = topology(ops, body).faces.find((f) => Math.abs(f.center[2] - 5) < 1e-6)!;
    const picked = { face: { step: body, role: wall.role } };
    const t = plane(ops, "tangent", { face: picked, at: [12, 8, 5] }).now();
    expectClose(t.origin, [12, 8, 5], 1e-6);
    // The normal of x²/400 + y²/100 = 1 there.
    pointsAlong(t.normal, [12 / 400, 8 / 100, 0]);
    expect(refusal(ops, "construct.plane.tangent", { face: picked, at: [12, 8, 5], reference: { plane: "XZ" } })).toContain("a reference lines the plane up only on a cylinder, cone, sphere or torus");
    expect(refusal(ops, "construct.axis.normal_to_face", { face: picked, point: { point: [30, 0, 5] } })).toContain("the face's surface is not a plane, cylinder, cone, sphere or torus");
  });

  it("lies across a path, or along it out of the wall beside it", () => {
    const p = part();
    const across = plane(p.ops, "along_path", { path: edge(p.ops, p.b, [20, 0, 0]) }).now();
    along(across.normal, [1, 0, 0]);
    expectClose(across.origin, [20, 0, 0]);
    expect(refusal(p.ops, "construct.plane.along_path", { path: edge(p.ops, p.b, [20, 0, 0]), orientation: "along" })).toContain("a straight path spans no plane");
    const rim = edge(p.ops, p.c, [55, 0, 10]);
    const beside = plane(p.ops, "along_path", { path: rim, orientation: "along", t: 0.3 }).now();
    const radial: P3 = [beside.origin[0] - 60, beside.origin[1], beside.origin[2] - 10];
    expectClose(Math.hypot(...radial), 5);
    pointsAlong(beside.normal, radial);
    expect(refusal(p.ops, "construct.plane.along_path", { path: rim, orientation: "sideways" })).toContain("across");
  });

  it("faces a hole's axis along the hole's rim, as its wall does", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "solid.box", { corner: [-20, -20, 0], length: 40, width: 40, height: 10, name: "Plate" });
    const cut = run(ops, "solid.cylinder", { base: [0, 0, 0], radius: 5, height: 10, operation: "cut", targets: ["Plate"] }).feature;
    const rim = topology(ops, cut).edges.find((e) => Math.abs(Math.hypot(e.midpoint[0], e.midpoint[1]) - 5) < 1e-6 && Math.abs(e.midpoint[2] - 10) < 1e-6)!;
    const f = plane(ops, "along_path", { path: { edge: { step: cut, role: rim.role } }, orientation: "along", t: 0.2 }).now();
    pointsAlong(f.normal, [-f.origin[0], -f.origin[1], 0]);
  });

  it("follows a 3D sketch curve", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "sketch.create3d", {});
    const id = ops.getState().activeSketch!;
    const line = run(ops, "sketch.line3d", { points: [[10, 20, 10], [30, 35, 40]] }).created!.wires![0]!;
    run(ops, "sketch.finish", {});
    const wire = { sketch: id, curve: line };
    expectClose(point(ops, "along_path", { path: wire }).now(), [20, 27.5, 25]);
    expectClose(point(ops, "along_path", { path: wire, t: 0.25 }).now(), [15, 23.75, 17.5]);
    along(axis(ops, "edge", { edge: wire }).now().dir, [20, 15, 30]);
  });

  it("turns over with reverse and keeps its x", () => {
    const p = part();
    const f = plane(p.ops, "three_points", { a: { point: [0, 0, 1] }, b: { point: [10, 0, 1] }, c: { point: [0, 10, 1] } }).now();
    const r = plane(p.ops, "three_points", { a: { point: [0, 0, 1] }, b: { point: [10, 0, 1] }, c: { point: [0, 10, 1] }, reverse: true }).now();
    expectClose(r.normal, f.normal.map((x) => -x));
    expectClose(r.xDir, f.xDir);
  });
});

describe("construct.plane, construct.axis and construct.point choose their command", () => {
  it("takes the first that builds from the references", () => {
    const p = part();
    const s = sketch(p.ops, "XZ", ["sketch.line", { points: [[0, 40], [10, 50]] }]);
    const cases: [string, unknown[], Params | undefined, string][] = [
      ["construct.plane", [top(p)], { offset: 5 }, "construct.plane.offset"],
      ["construct.plane", [corner(p, 40, 30, 20), { plane: "XY" }], undefined, "construct.plane.offset"],
      // The centre of something round is a point the plane goes through.
      ["construct.plane", [edge(p.ops, p.c, [60, 0, 10]), { plane: "XY" }], undefined, "construct.plane.offset"],
      ["construct.plane", [p.ball, top(p)], undefined, "construct.plane.offset"],
      ["construct.plane", [{ plane: "XY" }, edge(p.ops, p.b, [20, 0, 20])], undefined, "construct.plane.perpendicular"],
      ["construct.plane", [{ plane: "XY" }, top(p)], undefined, "construct.plane.midplane"],
      ["construct.plane", [{ axis: "Z" }], { angle: 30 }, "construct.plane.at_angle"],
      ["construct.plane", [{ plane: "XY" }, { axis: "X" }], { angle: 30 }, "construct.plane.at_angle"],
      ["construct.plane", [corner(p, 0, 0, 0), corner(p, 40, 0, 0), corner(p, 40, 30, 20)], undefined, "construct.plane.three_points"],
      ["construct.plane", [s.curve()], undefined, "construct.plane.along_path"],
      ["construct.axis", [p.side], undefined, "construct.axis.through_cylinder"],
      ["construct.axis", [{ plane: "XZ" }, { plane: "YZ" }], undefined, "construct.axis.two_planes"],
      ["construct.point", [corner(p, 40, 30, 20)], undefined, "construct.point.vertex"],
      ["construct.point", [right(p), back(p), top(p)], undefined, "construct.point.three_planes"],
      ["construct.point", [edge(p.ops, p.b, [20, 0, 0])], { t: 0.25 }, "construct.point.along_path"],
    ];
    for (const [tool, refs, other, method] of cases) {
      const r = run(p.ops, tool, { refs, ...(other ? { with: other } : {}) });
      expect(r.method, `${tool} ${JSON.stringify(refs)}`).toBe(method);
      expect(status(p.ops, r.feature).command).toBe(method);
    }
  });

  it("refuses what no command takes", () => {
    const p = part();
    expect(refusal(p.ops, "construct.plane", { refs: [{ point: [0, 0, 0] }, { point: [1, 0, 0] }] })).toContain("pick a plane or planar face");
    expect(refusal(p.ops, "construct.axis", { refs: [corner(p, 0, 0, 0)] })).toContain("pick an edge, line or axis");
    // A plane alone is nothing yet: upstream says so in Offset Plane's words, the first command that takes it.
    expect(refusal(p.ops, "construct.plane", { refs: [{ plane: "XY" }] })).toContain("construct.plane.offset: /offset must be");
    expect(refusal(p.ops, "construct.point", { refs: [{ plane: "XY" }] })).toContain("pick a point, vertex or sketch point");
    expect(refusal(p.ops, "construct.plane", { refs: [top(p)], with: { offset: 5, sideways: 1 } })).toContain("Midplane");
    expect(refusal(p.ops, "construct.plane", { refs: [] })).toContain("one to three references");
    // Plane at Angle is not what was asked for without an angle, so its missing angle is not the reason.
    expect(refusal(p.ops, "construct.plane", { refs: [{ plane: "XY" }, { plane: "XZ" }, { plane: "YZ" }] })).toContain("pick a point, vertex or sketch point");
    expect(refusal(p.ops, "construct.plane", { refs: [p.side, { plane: "XY" }] })).toContain("the face is not a sphere or torus");
    // A bare text is a plane's name, never a line's.
    expect(refusal(p.ops, "construct.plane.axis_point", { axis: "X", point: { point: [10, 5, 0] } })).toContain("{axis: X, Y, Z");
    // A face that is not there is the reason, not the offset it would need; for a plane that is there, the offset is.
    const gone = p.ops.execute("construct.plane", { refs: [{ face: { step: p.b, role: "nope" } }] }, meta(p.ops, "gone"));
    expect(gone).toMatchObject({ ok: false, error: { code: "UnresolvedReference" } });
    expect(refusal(p.ops, "construct.plane", { refs: [{ plane: "Nope" }] })).toContain("a construction plane by its step id or name");
    expect(refusal(p.ops, "construct.plane", { refs: [{ sketch: "Nope" }] })).toContain("a sketch on the path");
    expect(refusal(p.ops, "construct.plane", { refs: [{ plane: "XY" }] })).toContain("/offset");
  });

  it("touches a face where the reference says it was picked", () => {
    const p = part();
    const { feature, method } = run(p.ops, "construct.plane", { refs: [{ ...p.side, at: [65, 0, 5] }] });
    expect(method).toBe("construct.plane.tangent");
    const f = p.ops.getState().planes!.find((x) => x.id === feature)!.frame;
    expectClose([...f.origin, ...f.normal], [65, 0, 5, 1, 0, 0]);
    expect(p.ops.foldedSteps().find((s) => s.stepId === feature)!.params).toMatchObject({ face: p.side, at: [65, 0, 5] });
    // Another command takes the face alone; another tool, and another kind of reference, has no such place.
    expect(run(p.ops, "construct.plane", { refs: [{ ...top(p), at: [1, 1, 20] }], with: { offset: 2 } }).method).toBe("construct.plane.offset");
    expect(refusal(p.ops, "construct.axis", { refs: [{ ...p.side, at: [65, 0, 5] }] })).toContain("/refs/0");
    expect(refusal(p.ops, "construct.plane", { refs: [{ ...p.side, at: [65, 0] }] })).toContain("/refs/0");
  });
});

describe("a construction step in the design", () => {
  it("holds a sketch, feeds the two measured planes, and is a conflict when what it names is gone", () => {
    const p = part();
    const a = axis(p.ops, "through_cylinder", { face: p.side, name: "Bore" });
    const at = point(p.ops, "vertex", { point: corner(p, 40, 30, 20), name: "Tip" });
    const turned = plane(p.ops, "at_angle", { base: "XZ", axis: "Bore", angle: 90 });
    along(turned.now().normal, [1, 0, 0]);
    const through = plane(p.ops, "offset", { base: "XY", through: { construct_point: "Tip" } });
    expectClose(through.now().origin, [0, 0, 20]);
    const mid = plane(p.ops, "midplane", { a: { plane: "XY" }, b: { plane: "Plane2" } });
    const s = run(p.ops, "sketch.create", { plane: mid.feature }).feature;
    run(p.ops, "sketch.rectangle.two_point", { p0: [100, 0], p1: [110, 10] });
    run(p.ops, "sketch.finish", {});
    amend(p.ops, p.b, { height: 40 });
    amend(p.ops, a.feature, { name: "Shaft" });
    amend(p.ops, at.feature, { name: "Peak" });
    expectClose(p.ops.sketches().find((k) => k.stepId === s)!.frame.origin, [0, 0, 20]);
    const again = reopened(p.ops);
    expect(again.getState().planes).toEqual(p.ops.getState().planes);
    expect(again.getState().axes).toEqual(p.ops.getState().axes);
    expect(again.getState().points).toEqual(p.ops.getState().points);
    must(p.ops.retract(at.feature, meta(p.ops, "retract")));
    const lost = status(p.ops, through.feature);
    expect([lost.status, lost.conflict?.ref]).toEqual(["conflict", { step: at.feature, role: "point" }]);
    // Another point of the design answers it.
    const other = point(p.ops, "vertex", { point: { point: [0, 0, 8] }, name: "Other" });
    const late = p.ops.resolve(lost.conflict!.conflictKey, { rebind: { step: other.feature, role: "point" } }, meta(p.ops, "resolve"));
    expect(late.ok).toBe(false);
  });

  it("answers a conflict with another axis made before it", () => {
    const p = part();
    const [a, b] = [axis(p.ops, "edge", { edge: { axis: "Z" }, name: "One" }), axis(p.ops, "edge", { edge: { axis: "X" }, name: "Two" })];
    const c = axis(p.ops, "edge", { edge: { axis: "One" } });
    must(p.ops.retract(a.feature, meta(p.ops, "retract")));
    const { conflict } = status(p.ops, c.feature);
    must(p.ops.resolve(conflict!.conflictKey, { rebind: { step: b.feature, role: "axis" } }, meta(p.ops, "resolve")));
    along(c.now().dir, [1, 0, 0]);
  });

  it("follows an edge a cut shortens to its middle, which other edges meet in then", () => {
    const ops = new PilotCadOps(kernel, solver);
    const bar = run(ops, "solid.box", { corner: [0, 0, 0], length: 100, width: 10, height: 10, name: "Bar" }).feature;
    const tool = run(ops, "solid.box", { corner: [60, -5, -5], length: 60, width: 20, height: 20, name: "Tool", operation: "new" }).feature;
    run(ops, "solid.combine", { target: "Bar", tools: ["Tool"], operation: "cut" });
    const top = { edge: { step: bar, role: "+z|-y" } };
    const line = axis(ops, "edge", { edge: top }), mid = point(ops, "along_path", { path: top, t: 0.5 });
    expectClose([...mid.now()], [30, 0, 10]);
    const move = (x: number) => must(ops.amend(tool, { corner: [x, -5, -5] }, meta(ops, "cut elsewhere")));
    move(50);
    along(line.now().dir, [1, 0, 0]);
    expectClose([...mid.now()], [25, 0, 10]);
    // A slot there: the line is the same.
    must(ops.amend(tool, { corner: [50, -5, -5], length: 1 }, meta(ops, "a slot")));
    along(line.now().dir, [1, 0, 0]);
    expectClose([...reopened(ops).getState().axes![0]!.dir], [...line.now().dir]);
  });

  it("keeps to an edge where a fillet or another wall of a sheet touches its middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = run(ops, "solid.box", { corner: [0, 0, 0], length: 20, width: 30, height: 10, name: "Box" }).feature;
    const top = { edge: { step: box, role: "+z|-y" } };
    const round = run(ops, "solid.fillet", { edges: [{ step: box, role: "-x|-y" }], radius: 8 }).feature;
    const line = axis(ops, "edge", { edge: top }), mid = point(ops, "along_path", { path: top, t: 0.5 }), chained = point(ops, "along_path", { path: top, t: 1, chain: true });
    expectClose([...mid.now()], [14, 0, 10]);
    const end = chained.now();
    must(ops.amend(round, { radius: 10 }, meta(ops, "to the middle")));
    along(line.now().dir, [1, 0, 0]);
    expectClose([...mid.now()], [15, 0, 10]);
    expectClose([...chained.now()], [...end]);

    // Walls that meet in a T share no edge: a corner of one is on the middle of the other's, whichever was drawn first.
    for (const across of [true, false]) {
      const sheet = new PilotCadOps(kernel, solver);
      const sketch = run(sheet, "sketch.create", { plane: "XY" }).feature;
      const lines = [[[0, 0], [20, 0]], [[10, 0], [10, 10]]];
      const ids = (across ? lines : [...lines].reverse()).map((points) => run(sheet, "sketch.line", { points }).created!.curves[0]!);
      run(sheet, "sketch.finish", {});
      const wall = run(sheet, "surface.extrude", { sketch, curves: ids, distance: 10, name: "T" }).feature;
      const ridge = topology(sheet, wall).edges.find((e) => Math.hypot(e.midpoint[0] - 10, e.midpoint[1], e.midpoint[2] - 10) < 1e-6)!;
      const path = { edge: { step: wall, role: ridge.role } };
      along(axis(sheet, "edge", { edge: path }).now().dir, [1, 0, 0]);
      for (const chain of [false, true]) expectClose([...point(sheet, "along_path", { path, t: 0.5, chain }).now()], [10, 0, 10]);
      const quarter = [false, true].map((chain) => point(sheet, "along_path", { path, t: 0.25, chain }).now());
      for (const q of quarter) expectClose([Math.abs(q[0] - 10), q[1], q[2]], [5, 0, 10]);
    }
  });

  it("faces a plane along a rim as the rim's own faces do, also at the end a slanted cut made at its middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    const disc = run(ops, "solid.cylinder", { base: [0, 0, 0], radius: 10, height: 10, name: "Disc" }).feature;
    const bevel = run(ops, "solid.chamfer", { edges: [edge(ops, disc, [-10, 0, 10]).edge], distance: 1 }).feature;
    const rim = nearest(topology(ops, bevel).edges, [-10, 0, 9], (e) => e.midpoint), path = { edge: { step: bevel, role: rim.role } };
    expectClose([...rim.midpoint], [-10, 0, 9]);
    // Its face runs through the middle of the rim, 30° off the radius there.
    const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    run(ops, "sketch.line", { points: [[-10 - 9 * c, -9 * s], [-10 + 40 * c, 40 * s], [-10 + 40 * c + 40 * s, 40 * s - 40 * c], [-10 - 9 * c + 40 * s, -9 * s - 40 * c]], closed: true });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch, distance: 20, operation: "cut", targets: ["Disc"] });
    const at = (t: number) => plane(ops, "along_path", { path, t, orientation: "along" }).now();
    const [cut, beside] = [[1, 0.999], [0, 0.001]].map((ts) => ts.map(at)).find(([x]) => Math.hypot(x!.origin[0] + 10, x!.origin[1]) < 1e-6)!;
    expectClose([...cut!.normal], [...beside!.normal], 0.02);
  });

  it("follows a spline edge that a cut along another spline ends at its middle", () => {
    const ops = new PilotCadOps(kernel, solver);
    const prism = (points: number[][], back: number[][], name: string, z = 0, height = 10) => {
      const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
      run(ops, "sketch.spline.fit_point", { points });
      run(ops, "sketch.line", { points: back });
      run(ops, "sketch.finish", {});
      return run(ops, "solid.extrude", { sketch, distance: height, operation: "new", name }).feature;
    };
    const wavy = prism([[-20, 0], [-8, 3], [0, 0], [7, -4], [20, 0]], [[20, 0], [20, 30], [-20, 30], [-20, 0]], "Wavy");
    const ridge = topology(ops, wavy).edges.filter((e) => Math.abs(e.midpoint[2] - 10) < 1e-6 && e.midpoint[1] < 5).sort((a, b) => Math.abs(a.midpoint[0]) - Math.abs(b.midpoint[0]))[0]!;
    const [x, y] = ridge.midpoint, path = { edge: { step: wavy, role: ridge.role } };
    prism([[x, y - 10], [x - 1, y - 5], [x, y], [x + 2, y + 15], [x, y + 40]], [[x, y + 40], [x - 40, y + 40], [x - 40, y - 10], [x, y - 10]], "Cutter", -5, 20);
    run(ops, "solid.combine", { target: "Wavy", tools: ["Cutter"], operation: "cut" });
    const ends = [0, 1].map((t) => point(ops, "along_path", { path, t }).now()).sort((a, b) => a[0] - b[0]);
    expectClose([...ends[0]!, ...ends[1]!], [x, y, 10, 20, 0, 10], 1e-6);
  });

  it("says when a cut leaves both halves of a path", () => {
    const ops = new PilotCadOps(kernel, solver);
    const bar = run(ops, "solid.box", { corner: [0, 0, 0], length: 100, width: 10, height: 10, name: "Bar" }).feature;
    // A wedge on top whose tip touches the middle of the front edge.
    const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
    run(ops, "sketch.line", { points: [[50, 0], [55, 5], [45, 5]], closed: true });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch, distance: 5, operation: "join", targets: ["Bar"] });
    const top = { edge: { step: bar, role: "+z|-y" } };
    along(axis(ops, "edge", { edge: top }).now().dir, [1, 0, 0]);
    expect(refusal(ops, "construct.point.along_path", { path: top, t: 0.5 })).toContain("a later step cut it in two");
    expectClose([...point(ops, "along_path", { path: top, t: 0.5, chain: true }).now()], [50, 0, 10]);

    // The same at a cusp, where a curve has no direction to tell it by.
    const other = new PilotCadOps(kernel, solver);
    const profile = run(other, "sketch.create", { plane: "XY" }).feature;
    run(other, "sketch.spline.control_point", { points: [[-20, 0], [20, 30], [-20, 30], [20, 0]] });
    run(other, "sketch.line", { points: [[20, 0], [20, 60], [-20, 60], [-20, 0]] });
    run(other, "sketch.finish", {});
    const block = run(other, "solid.extrude", { sketch: profile, distance: 10, operation: "new", name: "B" }).feature;
    const cusp = topology(other, block).edges.find((e) => Math.hypot(e.midpoint[0], e.midpoint[1] - 22.5, e.midpoint[2] - 10) < 1e-6)!;
    const wedge = run(other, "sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
    run(other, "sketch.line", { points: [[0, 22.5], [5, 35], [-5, 35]], closed: true });
    run(other, "sketch.finish", {});
    run(other, "solid.extrude", { sketch: wedge, distance: 5, operation: "join", targets: ["B"] });
    expect(refusal(other, "construct.point.along_path", { path: { edge: { step: block, role: cusp.role } }, t: 0.5 })).toContain("a later step cut it in two");
  });

  it("starts at the face's centre when a plane it was made from is answered by a face", () => {
    const ops = new PilotCadOps(kernel, solver);
    const box = run(ops, "solid.box", { corner: [100, 0, 0], length: 10, width: 20, height: 30, name: "Box" }).feature;
    const level = run(ops, "construct.plane.offset", { base: "XY", offset: 20 }).feature;
    const side = { plane: "XZ" }, top = { face: { step: box, role: "+z" } };
    const [answered, named] = [plane(ops, "midplane", { a: { plane: level }, b: side }), plane(ops, "midplane", { a: top, b: side })];
    must(ops.retract(level, meta(ops, "retract")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: top.face }, meta(ops, "resolve")));
    expectClose([...answered.now().origin, ...answered.now().normal], [...named.now().origin, ...named.now().normal]);
  });

  it("finds where lines that are nearly parallel meet", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [from, rise] of [[2000, 6e-6], [1000, 1e-5]] as const) {
      const a = run(ops, "construct.axis.two_points", { a: { point: [from, 0, 0] }, b: { point: [from + 1000, rise, 0] } }).feature;
      expectClose([...point(ops, "two_edges", { a: { axis: a }, b: { axis: "X" } }).now()], [from, 0, 0], 1e-3);
    }
  });

  it("keeps an answer to a plane or point that is gone when something else of the step is edited", () => {
    const p = part();
    const offset = (d: number) => run(p.ops, "construct.plane.offset", { base: "XY", offset: d });
    const [a, b, c] = [offset(10), offset(20), offset(40)];
    const mid = run(p.ops, "construct.plane.midplane", { a: a.name, b: b.name });
    const height = () => p.ops.getState().planes!.find((x) => x.id === mid.feature)!.frame.origin[2];
    must(p.ops.retract(a.feature, meta(p.ops, "retract")));
    must(p.ops.resolve(p.ops.getState().conflicts[0]!.conflictKey, { rebind: { step: c.feature, role: "plane" } }, meta(p.ops, "resolve")));
    expect(height()).toBeCloseTo(30, 9);
    must(p.ops.amend(mid.feature, { name: "Half" }, meta(p.ops, "rename")));
    expect(p.ops.getState().conflicts).toEqual([]);
    expect(height()).toBeCloseTo(30, 9);

    const at = (x: number) => run(p.ops, "construct.point.vertex", { point: { point: [x, 0, 0] } }).feature;
    const [q, r, t] = [at(0), at(30), at(60)];
    const mean = run(p.ops, "construct.point.average", { points: [{ construct_point: q }, { construct_point: r }] }).feature;
    const x = () => p.ops.getState().points!.find((y) => y.id === mean)!.at[0];
    must(p.ops.retract(q, meta(p.ops, "retract")));
    must(p.ops.resolve(p.ops.getState().conflicts[0]!.conflictKey, { rebind: { step: t, role: "point" } }, meta(p.ops, "resolve")));
    expect(x()).toBeCloseTo(45, 9);
    // The list with one point more: the entry that names what is gone stays, with its answer.
    must(p.ops.amend(mean, { points: [{ construct_point: q }, { construct_point: r }, { point: [90, 0, 0] }] }, meta(p.ops, "one more")));
    expect(p.ops.getState().conflicts).toEqual([]);
    expect(x()).toBeCloseTo(60, 9);
  });

  it("is refused while it names nothing, or what comes after it", () => {
    const p = part();
    expect(refusal(p.ops, "construct.axis.edge", { edge: { axis: "Nowhere" } })).toContain("a construction axis by its step id or name (none yet)");
    expect(refusal(p.ops, "construct.axis.edge", { edge: { sketch: "Nowhere", curve: "l1" } })).toContain("a sketch on the path");
    expect(refusal(p.ops, "construct.axis.edge", {})).toContain("/edge");
    expect(refusal(p.ops, "construct.axis.edge", { edge: { axis: "Z" }, along: true })).toContain("absent");
    const first = axis(p.ops, "edge", { edge: { axis: "Z" } });
    const second = axis(p.ops, "edge", { edge: { axis: "X" }, name: "Later" });
    const r = p.ops.amend(first.feature, { edge: { axis: second.feature } }, meta(p.ops, "amend"));
    expect(r.ok ? "" : JSON.stringify(r.error)).toContain("made before construction axis");
  });
});

