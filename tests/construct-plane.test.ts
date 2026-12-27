// construct.plane.offset and construct.plane.at_angle (src/ops/constructplane.ts), ported from solidcraft at b01cd951
// (crates/engine/src/cmd/features.rs plane_offset and plane_angle, crates/doc/src/document.rs resolve_plane_in and its
// tests): the frames they come to, and that a sketch on a plane follows whatever the plane is measured from.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult, type PlaneView } from "../src/ops/cadops.js";
import { applyDir, applyPoint, rotationMat, translationMat, mulMat, type Mat34 } from "../src/geom/placement.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P2 = [number, number];
type P3 = readonly [number, number, number];
const S = Math.SQRT1_2;

const fresh = () => new PilotCadOps(kernel, solver);
const planeOf = (ops: PilotCadOps, id: string): PlaneView => ops.getState().planes!.find((p) => p.id === id)!;
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>): OpResult => must(ops.execute(id, params, meta(ops, id)));
const offset = (ops: PilotCadOps, params: Record<string, unknown>) => run(ops, "construct.plane.offset", params);
const atAngle = (ops: PilotCadOps, params: Record<string, unknown>) => run(ops, "construct.plane.at_angle", params);
const amend = (ops: PilotCadOps, step: string, params: Record<string, unknown>) => must(ops.amend(step, params, meta(ops, "amend")));
const sketchOf = (ops: PilotCadOps, id: string) => ops.sketches().find((s) => s.stepId === id)!;
const status = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.status;
const refusal = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => {
  const before = ops.getState().revision;
  const r = ops.execute(id, params, meta(ops, "refused"));
  if (r.ok) throw new Error(`expected a refusal of ${JSON.stringify(params)}`);
  expect(ops.getState().revision).toBe(before);
  return `${r.error.what} ${JSON.stringify(r.error.context)}`;
};
const face = (step: string, role: string) => ({ face: { step, role } });
const parallel = (a: P3, b: P3) => {
  const l = Math.hypot(...b);
  expect(Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / l)).toBeCloseTo(1, 9);
};

/** The box's extrude, its rectangle's sketch, and the role of the side that faces +x. */
function solid(ops: PilotCadOps, p1: P2, distance: number, name = "Box") {
  const { sketch, extrude, rect } = box(ops, { p1, distance, name });
  const topo = ops.getState().steps.find((s) => s.stepId === extrude.feature)!.topology!;
  const right = topo.faces.find((f) => f.normal[0] > 0.9)!.role;
  return { sketch: sketch.feature, rect: rect.feature, body: extrude.feature, right, topo };
}

/** A finished sketch on `plane` with a rectangle, extruded 10 into a new body; the sketch's step id. */
function pad(ops: PilotCadOps, plane: string, p0: P2 = [-5, -5], p1: P2 = [5, 5], name = "Pad") {
  const sketch = run(ops, "sketch.create", { plane }).feature;
  run(ops, "sketch.rectangle.two_point", { p0, p1 });
  run(ops, "sketch.finish", {});
  const body = run(ops, "solid.extrude", { sketch, distance: 10, name }).feature;
  return { sketch, body };
}
const boxOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.bbox;

describe("construct.plane.offset", () => {
  it("puts a plane at a distance from an origin plane and from another plane", () => {
    const ops = fresh();
    const a = offset(ops, { base: "XY", offset: 12 });
    expect(a.name).toBe("Plane1");
    const b = offset(ops, { base: "Plane1", offset: -2.5, name: "Lower" });
    expect(planeOf(ops, b.feature).frame).toEqual({ origin: [0, 0, 9.5], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    amend(ops, a.feature, { offset: 20 });
    expectClose(planeOf(ops, b.feature).frame.origin, [0, 0, 17.5]);
    expect(offset(ops, { base: "XZ", offset: 3 }).name).toBe("Plane2");
  });

  it("takes a face's plane at the face's centre, and follows the face (upstream plane_offset_from_face)", () => {
    const ops = fresh();
    const s = solid(ops, [40, 20], 10);
    const top = offset(ops, { base: face(s.body, "top"), offset: 5 }).feature;
    const side = offset(ops, { base: face(s.body, s.right), offset: 3 }).feature;
    const laid = offset(ops, { base: face(s.body, "top"), offset: 5, centred: false }).feature;
    expectClose(planeOf(ops, top).frame.origin, [20, 10, 15]);
    expectClose(planeOf(ops, side).frame.origin, [43, 10, 5]);
    expectClose(planeOf(ops, laid).frame.origin, [0, 0, 15]);
    amend(ops, s.rect, { p1: [60, 30] });
    amend(ops, s.body, { distance: 12 });
    expectClose(planeOf(ops, top).frame.origin, [30, 15, 17]);
    expectClose(planeOf(ops, side).frame.origin, [63, 15, 6]);
  });

  it("centres on the face's area, not its corners", () => {
    const ops = fresh();
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.line", { points: [[20, 0], [60, 0], [60, 30], [0, 30], [0, 20], [20, 20]], closed: true });
    run(ops, "sketch.finish", {});
    const body = run(ops, "solid.extrude", { sketch, distance: 12, name: "L" }).feature;
    const p = offset(ops, { base: face(body, "top"), offset: 5 }).feature;
    expectClose(planeOf(ops, p).frame.origin, [50000 / 1400, 23000 / 1400, 17]);
  });

  it("takes a sketch's plane at the middle of what is drawn (upstream sketch_centre_plane)", () => {
    const ops = fresh();
    const sketch = run(ops, "sketch.create", { plane: "XY", name: "Base" }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [100, 100], p1: [140, 120] });
    run(ops, "sketch.finish", {});
    const p = offset(ops, { base: { sketch: "Base" }, offset: 5 }).feature;
    expect(planeOf(ops, p).frame).toEqual({ origin: [120, 110, 5], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    expect(ops.foldedSteps().find((s) => s.stepId === p)!.params["base"]).toEqual({ sketch });
    run(ops, "sketch.edit", { sketch });
    run(ops, "sketch.line", { points: [[140, 110], [200, 110]] });
    run(ops, "sketch.finish", {});
    expectClose(planeOf(ops, p).frame.origin, [150, 110, 5]);
  });

  it("bounds an arc by what it sweeps", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XY", name: "Arc" });
    run(ops, "sketch.arc.three_point", { start: [10, 0], through: [0, 10], end: [-10, 0] });
    run(ops, "sketch.finish", {});
    expectClose(planeOf(ops, offset(ops, { base: { sketch: "Arc" }, offset: 0 }).feature).frame.origin, [0, 5, 0]);
  });

  it("goes through a corner or a sketch point, and follows it", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const corner = s.topo.vertices!.find((v) => v.point[2] > 19 && v.point[0] > 39)!.role;
    const p = offset(ops, { base: "XY", through: { vertex: { step: s.body, role: corner } } }).feature;
    const q = offset(ops, { base: "YZ", through: { sketch: s.sketch, point: "l2.start" } }).feature;
    expectClose(planeOf(ops, p).frame.origin, [0, 0, 20]);
    expectClose(planeOf(ops, q).frame.origin, [40, 0, 0]);
    amend(ops, s.body, { distance: 33 });
    amend(ops, s.rect, { p1: [50, 30] });
    expectClose(planeOf(ops, p).frame.origin, [0, 0, 33]);
    expectClose(planeOf(ops, q).frame.origin, [50, 0, 0]);
  });

  // Upstream's reading of a round edge, a sphere, a torus and a sketch's circle as a point (construct.rs `centre`).
  it("goes through the centre of what is round, and follows it", () => {
    const ops = fresh();
    const rod = run(ops, "solid.cylinder", { base: [60, 5, 0], radius: 5, height: 10, name: "Rod" }).feature;
    const ball = run(ops, "solid.sphere", { center: [0, 0, 60], radius: 5, name: "Ball", operation: "new" }).feature;
    const ring = run(ops, "solid.torus", { center: [0, 60, 3], major: 10, minor: 2, name: "Ring", operation: "new" }).feature;
    const topo = (step: string) => ops.getState().steps.find((x) => x.stepId === step)!.topology!;
    const rim = { edge: { step: rod, role: topo(rod).edges.find((e) => e.midpoint[2] > 9.9)!.role } };
    const only = (step: string) => ({ face: { step, role: topo(step).faces[0]!.role } });
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    const circle = run(ops, "sketch.circle.center", { center: [7, -8], radius: 3 }).created!.curves[0]!;
    const line = run(ops, "sketch.line", { points: [[20, 0], [30, 0]] }).created!.curves[0]!;
    run(ops, "sketch.finish", {});
    const through = (base: string, point: unknown) => {
      const { feature } = offset(ops, { base, through: point });
      return () => planeOf(ops, feature).frame.origin;
    };
    const onRim = through("XY", rim);
    expectClose(onRim(), [0, 0, 10]);
    expectClose(through("XY", only(ball))(), [0, 0, 60]);
    expectClose(through("XY", only(ring))(), [0, 0, 3]);
    expectClose(through("YZ", { sketch, curve: circle })(), [7, 0, 0]);
    // A pivot reads them the same way: the plane turns about a line through the rod's axis.
    const turned = run(ops, "construct.plane.at_angle", { base: "XY", axis: "Y", angle: 90, direction_only: true, pivot: rim }).feature;
    expectClose(planeOf(ops, turned).frame.normal, [1, 0, 0]);
    expectClose(planeOf(ops, turned).frame.origin[0], 60);
    amend(ops, rod, { height: 25 });
    expectClose(onRim(), [0, 0, 25]);
    const straight = { edge: { step: solid(ops, [40, 30], 20).body, index: 0 } };
    expect(refusal(ops, "construct.plane.offset", { base: "XY", through: straight })).toContain("the edge is not circular");
    expect(refusal(ops, "construct.plane.offset", { base: "XY", through: { face: { step: rod, role: topo(rod).faces.find((f) => Math.abs(f.center[2] - 12.5) < 1e-6)!.role } } })).toContain("the face is not a sphere or torus");
    expect(refusal(ops, "construct.plane.offset", { base: "XY", through: { sketch, curve: line } })).toContain("is not a circle or arc");
  });

  it("refuses what it cannot measure from, and logs nothing", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ base: "XY" }, /\/offset/],
      [{ offset: 5 }, /\/base/],
      [{ base: "XY", offset: 5, through: { sketch: s.sketch, point: "l1.start" } }, /give `offset` or `through`, not both/],
      [{ base: "Nowhere", offset: 5 }, /construction plane by its step id or name/],
      [{ base: { sketch: s.sketch, curve: "l1" }, offset: 5 }, /\/base/],
      [{ base: { face: [0, 0, 20] }, offset: 5 }, /\/base/],
      [{ base: face(s.body, "nope"), offset: 5 }, /nope/],
      [{ base: "XY", offset: 5, centred: true }, /centred/],
      [{ base: "XY", through: [0, 0, 5] }, /construct_point/],
      [{ base: "XY", through: { sketch: s.sketch, point: "l9.start" } }, /l9\.start/],
      [{ base: "XY", offset: 5, name: "Top" }, /reserved/],
      [{ base: "XY", offset: 1e9 }, /\/offset/],
      [{ base: "XY", offset: 5, colour: 1 }, /colour/],
    ];
    for (const [params, words] of cases) expect(refusal(ops, "construct.plane.offset", params)).toMatch(words);
    const cylinder = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.circle.center", { center: [100, 0], radius: 5 });
    expect(refusal(ops, "construct.plane.offset", { base: "XY", offset: 5 })).toMatch(/being edited/);
    run(ops, "sketch.finish", {});
    const round = run(ops, "solid.extrude", { sketch: cylinder, distance: 10, name: "Rod" }).feature;
    const wall = ops.getState().steps.find((x) => x.stepId === round)!.topology!.faces.find((f) => f.role.startsWith("side"))!.role;
    expect(refusal(ops, "construct.plane.offset", { base: face(round, wall), offset: 5 })).toMatch(/curved/);
  });
});

describe("construct.plane.at_angle", () => {
  const cases: [string, Record<string, unknown>, { origin?: P3; normal: P3; holds?: P3 }][] = [
    ["XY about X", { base: "XY", axis: "X", angle: 45 }, { origin: [0, 0, 0], normal: [0, -S, S] }],
    ["X alone", { axis: "X", angle: 90 }, { normal: [0, -1, 0] }],
    ["Y alone", { axis: "Y", angle: -90 }, { normal: [-1, 0, 0] }],
    ["Z alone at 0", { axis: "Z", angle: 0 }, { normal: [0, 1, 0] }],
    ["Z alone at 90", { axis: "Z", angle: 90 }, { normal: [-1, 0, 0] }],
    ["an axis a degree off upright", { axis: { origin: [0, 0, 0], dir: [Math.sin(Math.PI / 180), 0, Math.cos(Math.PI / 180)] }, angle: 0 }, { normal: [-Math.cos(Math.PI / 180), 0, Math.sin(Math.PI / 180)] }],
    ["XY about a line above it", { base: "XY", axis: { origin: [12, 0, 5], dir: [0, 1, 0] }, angle: 30 }, { origin: [-0.8923048, 0, 6.669873], normal: [0.5, 0, Math.sqrt(3) / 2] }],
    ["XY spun about Z", { base: "XY", axis: "Z", angle: 90 }, { origin: [0, 0, 0], normal: [0, 0, 1] }],
    ["direction_only", { base: "XY", axis: { origin: [10, 0, 5], dir: [0, 1, 1] }, angle: 90, direction_only: true }, { origin: [0, 0, 0], normal: [1, 0, 0] }],
    ["direction_only about a pivot", { base: "XY", axis: "Y", angle: 90, direction_only: true, pivot: { sketch: "Sketch1", point: "p1" } }, { normal: [1, 0, 0], holds: [30, 0, 0] }],
    ["through_axis", { base: "XY", axis: { origin: [0, 0, 10], dir: [1, 0, 1] }, angle: 0, through_axis: true }, { normal: [-S, 0, S], holds: [0, 0, 10] }],
    ["whole turns", { base: "XY", axis: "X", angle: 1000001 }, { normal: [0, -Math.sin((281 * Math.PI) / 180), Math.cos((281 * Math.PI) / 180)] }],
  ];
  it.each(cases)("%s", (_what, params, want) => {
    const ops = fresh();
    // What a `pivot` names: Sketch1's point at (30, 10).
    const pivot = run(ops, "sketch.create", { plane: "XY" }).feature;
    const point = run(ops, "sketch.point", { point: [30, 10] }).created!.points[0]!;
    run(ops, "sketch.finish", {});
    const given = params["pivot"] ? { ...params, pivot: { sketch: pivot, point } } : params;
    const { frame } = planeOf(ops, atAngle(ops, given).feature);
    expectClose(frame.normal, want.normal, 1e-9);
    if (want.origin) expectClose(frame.origin, want.origin, 1e-6);
    if (want.holds) expectClose(frame.normal.reduce((s, n, i) => s + n * (want.holds![i]! - frame.origin[i]!), 0), 0, 1e-9);
    // The axes stay square and of unit length.
    const { xDir: x, yDir: y, normal: n } = frame;
    expectClose([Math.hypot(...x), Math.hypot(...y), x[0] * y[0] + x[1] * y[1] + x[2] * y[2]], [1, 1, 0], 1e-12);
    expectClose([x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]], n, 1e-12);
  });

  it("goes through an oblique axis at any angle", () => {
    for (const dir of [[1, 0, 1], [1e-7, 0, 1]] as P3[]) {
      const ops = fresh();
      const { frame } = planeOf(ops, atAngle(ops, { axis: { origin: [3, 5, 7], dir }, angle: 32 }).feature);
      for (const k of [0, 10]) expectClose(frame.normal.reduce((s, n, i) => s + n * ([3, 5, 7][i]! + k * dir[i]! - frame.origin[i]!), 0), 0, 1e-9);
    }
  });

  it("turns a face about an axis and follows the face", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const p = atAngle(ops, { base: face(s.body, "top"), axis: "X", angle: 45 }).feature;
    expectClose(planeOf(ops, p).frame.origin, [0, -20 * S, 20 * S]);
    expectClose(planeOf(ops, p).frame.normal, [0, -S, S]);
    amend(ops, s.body, { distance: 30 });
    expectClose(planeOf(ops, p).frame.origin, [0, -30 * S, 30 * S]);
  });

  it("turns about a line of a sketch, whichever way it was drawn", () => {
    for (const points of [[[0, 0], [30, 0]], [[30, 0], [0, 0]]]) {
      const ops = fresh();
      const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
      const line = run(ops, "sketch.line", { points }).created!.curves[0]!;
      run(ops, "sketch.finish", {});
      const flat = atAngle(ops, { axis: { sketch, curve: line }, angle: 0 }).feature;
      const p = atAngle(ops, { axis: { sketch, curve: line }, angle: 30 }).feature;
      parallel(planeOf(ops, flat).frame.normal, [0, 1, 0]);
      parallel(planeOf(ops, p).frame.normal, [0, Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)]);
      run(ops, "sketch.redefine", { sketch, plane: "XZ" });
      parallel(planeOf(ops, flat).frame.normal, [0, 0, 1]);
    }
  });

  it("turns about a model edge from the flat face along it, and records which", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const edge = s.topo.edges.find((e) => e.role.includes("top") && e.midpoint[0] > 39)!.role;
    const p = atAngle(ops, { axis: { edge: { step: s.body, role: edge } }, angle: 0 }).feature;
    const was = planeOf(ops, p).frame;
    // One of the two faces the edge bounds.
    expect([Math.abs(was.normal[0]), Math.abs(was.normal[2])].sort()).toEqual([0, 1]);
    amend(ops, s.body, { distance: 25 });
    const now = planeOf(ops, p).frame;
    expectClose(now.normal, was.normal);
    expectClose(now.normal[0] * (40 - now.origin[0]) + now.normal[2] * (25 - now.origin[2]), 0);
  });

  it("turns about a cylinder's axis, with a base to measure from", () => {
    const ops = fresh();
    const sketch = run(ops, "sketch.create", { plane: "XZ" }).feature;
    run(ops, "sketch.circle.center", { center: [10, 0], radius: 4 });
    run(ops, "sketch.finish", {});
    const body = run(ops, "solid.extrude", { sketch, distance: 20, name: "Rod" }).feature;
    const wall = ops.getState().steps.find((x) => x.stepId === body)!.topology!.faces.find((f) => f.role.startsWith("side"))!.role;
    const axis = face(body, wall);
    expect(refusal(ops, "construct.plane.at_angle", { axis, angle: 30 })).toMatch(/\/base/);
    const { frame } = planeOf(ops, atAngle(ops, { base: "XY", axis, angle: 90 }).feature);
    expectClose(frame.origin, [10, 0, 10]);
    expectClose(frame.normal, [1, 0, 0]);
  });

  it("turns about a circular edge's axis", () => {
    const ops = fresh();
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.circle.center", { center: [10, 5], radius: 4 });
    run(ops, "sketch.finish", {});
    const body = run(ops, "solid.extrude", { sketch, distance: 20, name: "Rod" }).feature;
    const rim = ops.getState().steps.find((x) => x.stepId === body)!.topology!.edges.find((e) => e.role.includes("top"))!.role;
    const { frame } = planeOf(ops, atAngle(ops, { base: "XZ", axis: { edge: { step: body, role: rim } }, angle: 90, through_axis: true }).feature);
    // Upright through the circle's centre.
    parallel(frame.normal, [1, 0, 0]);
    expectClose(frame.normal.reduce((s, n, i) => s + n * ([10, 5, 0][i]! - frame.origin[i]!), 0), 0, 1e-9);
  });

  it("refuses modes that exclude each other and an axis square to the plane", () => {
    const ops = fresh();
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ axis: "Q", angle: 5 }, /\/axis/],
      [{ base: "XY", axis: "X" }, /\/angle/],
      [{ base: "XY", axis: "Z", angle: 5, through_axis: true }, /square to the plane, so no plane/],
      [{ base: "XY", axis: "Z", angle: 5, direction_only: true }, /square to the plane, so it has no direction/],
      [{ base: "XY", axis: "X", angle: 5, direction_only: true, through_axis: true }, /pick one/],
      [{ axis: "X", angle: 5, direction_only: true }, /without `base`/],
      [{ base: "XY", axis: "X", angle: 5, pivot: { sketch: "S", point: "p1" } }, /`pivot` needs `direction_only`/],
      [{ base: { sketch: "S" }, axis: "X", angle: 5 }, /\/base/],
    ];
    for (const [params, words] of cases) expect(refusal(ops, "construct.plane.at_angle", params)).toMatch(words);
  });
});

describe("a construction plane measured from a moved body", () => {
  /** A 40 × 30 × 20 block with a hole through it, `between` run on it, then a plane on each kind of reference to it, named
   *  by the steps that made the block and the hole: the planes' ids. */
  function planesOn(ops: PilotCadOps, between: () => void) {
    const s = solid(ops, [40, 30], 20);
    const hole = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: 6, targets: ["Box"] }).feature;
    const bored = ops.getState().steps.find((x) => x.stepId === hole)!.topology!;
    const wall = bored.faces.find((f) => Math.hypot(f.center[0] - 10, f.center[1] - 10) < 3.5 && Math.abs(f.center[2] - 10) < 1)!.role;
    const rim = bored.edges.find((e) => Math.hypot(e.midpoint[0] - 10, e.midpoint[1] - 10) < 3.5 && e.midpoint[2] > 19)!.role;
    const long = s.topo.edges.find((e) => e.role.includes("top") && e.midpoint[0] > 39)!.role;
    const corner = { vertex: { step: s.body, role: s.topo.vertices!.find((v) => v.point[2] > 19 && v.point[0] > 39 && v.point[1] < 1)!.role } };
    const top = face(s.body, "top"), side = face(s.body, s.right), edge = { edge: { step: s.body, role: long } };
    between();
    const ids: Record<string, string> = {
      face: offset(ops, { base: side, offset: 3 }).feature,
      corner: offset(ops, { base: { face: { step: s.body, role: "bottom" } }, through: corner }).feature,
      "face and edge": atAngle(ops, { base: top, axis: edge, angle: 25 }).feature,
      "edge alone": atAngle(ops, { axis: edge, angle: 25 }).feature,
      "circular edge": atAngle(ops, { base: side, axis: { edge: { step: hole, role: rim } }, angle: 40, through_axis: true }).feature,
      "cylinder's axis": atAngle(ops, { base: side, axis: face(hole, wall), angle: 40 }).feature,
      pivot: atAngle(ops, { base: top, axis: edge, angle: 25, direction_only: true, pivot: corner }).feature,
    };
    return { ...s, ids };
  }
  const frames = (ops: PilotCadOps, ids: Record<string, string>) => Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, planeOf(ops, id).frame]));
  /** Each plane is the one of `still` carried by `m`. */
  function expectCarried(ops: PilotCadOps, ids: Record<string, string>, still: ReturnType<typeof frames>, m: Mat34) {
    for (const [k, now] of Object.entries(frames(ops, ids))) {
      const at = applyPoint(m, still[k]!.origin);
      expect({ k, normal: now.normal.map((v) => Math.round(v * 1e6) + 0) }).toEqual({ k, normal: applyDir(m, still[k]!.normal).map((v) => Math.round(v * 1e6) + 0) });
      expect(Math.abs(now.normal.reduce((sum, n, i) => sum + n * (now.origin[i]! - at[i]!), 0)), k).toBeLessThan(1e-7);
    }
  }
  const TURN = { axis: [1, 2, 3], origin: [5, 0, 0], angle: 35, translate: [7, -11, 13] };
  const turned = (angle: number) => mulMat(translationMat([7, -11, 13]), rotationMat([1, 2, 3], (angle * Math.PI) / 180, [5, 0, 0])!);
  const still = (() => {
    let was: ReturnType<typeof frames> | undefined;
    return () => {
      if (was) return was;
      const ops = fresh();
      return (was = frames(ops, planesOn(ops, () => {}).ids));
    };
  })();

  it("is where the move carried the face, edge, corner or cylinder it names, and follows the move's edits", () => {
    const ops = fresh();
    let move = "";
    const { ids } = planesOn(ops, () => (move = run(ops, "solid.move", { bodies: ["Box"], ...TURN }).feature));
    expectCarried(ops, ids, still(), turned(35));
    amend(ops, move, { angle: 10 });
    expectCarried(ops, ids, still(), turned(10));
    const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    expectCarried(PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry)), ids, still(), turned(10));
    must(ops.retract(move, meta(ops, "no move")));
    expectCarried(ops, ids, still(), translationMat([0, 0, 0]));
    expect(ops.getState().conflicts).toEqual([]);
  });

  // Upstream orients a model edge's or cylinder's line on every evaluation (canonical_dir: its largest component is
  // positive), so a body turned half round has the line running the other way through it, and the angle with it.
  it("leans the other way once the move turns the edge past the direction an axis runs in", () => {
    const [plain, half] = [25, -25].map((angle, i) => {
      const ops = fresh();
      const s = solid(ops, [40, 30], 20);
      const edge = s.topo.edges.find((e) => e.role.includes("top") && e.midpoint[0] > 39)!.role;
      if (i) run(ops, "solid.move", { bodies: ["Box"], axis: [0, 0, 1], angle: 180 });
      return planeOf(ops, atAngle(ops, { base: face(s.body, "top"), axis: { edge: { step: s.body, role: edge } }, angle }).feature).frame;
    });
    expectClose(half!.normal, [-plain!.normal[0], -plain!.normal[1], plain!.normal[2]]);
  });

  it("is where several moves carried it, the body moved with another too", () => {
    const ops = fresh();
    const { ids } = planesOn(ops, () => {
      box(ops, { p0: [100, 0], p1: [110, 10], name: "Other" });
      run(ops, "solid.move", { bodies: ["Box"], ...TURN });
      run(ops, "solid.move", { bodies: ["Other", "Box"], translate: [0, 0, 50] });
    });
    expectCarried(ops, ids, still(), mulMat(translationMat([0, 0, 50]), turned(35)));
  });

  // Upstream's ConstructionPlane evaluation records no bodies (eval.rs, `bodies: Vec::new()`), so move_constructions_with
  // leaves a plane where it is; only axes and points go along.
  it("stays where it was made when the body moves afterwards, with what is sketched on it", () => {
    const ops = fresh();
    const { ids, body, right } = planesOn(ops, () => {});
    pad(ops, ids["face"]!);
    run(ops, "solid.move", { bodies: ["Box"], ...TURN });
    expectCarried(ops, ids, still(), translationMat([0, 0, 0]));
    expectClose(boxOf(ops, "Pad").min[0], 43);
    // One made now, on the same face, is where the face is.
    const now = offset(ops, { base: face(body, right), offset: 3 }).feature;
    expectClose(planeOf(ops, now).frame.normal, applyDir(turned(35), [1, 0, 0]));
  });
});

describe("a sketch on a construction plane", () => {
  it("moves when the plane's distance, angle or parent face changes", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const p = offset(ops, { base: face(s.body, "top"), offset: 5 }).feature;
    const t = atAngle(ops, { base: p, axis: { origin: [0, 0, 0], dir: [1, 0, 0] }, angle: 0 }).feature;
    const made = pad(ops, p);
    const tilted = run(ops, "sketch.create", { plane: t }).feature;
    run(ops, "sketch.circle.center", { center: [0, 0], radius: 2 });
    run(ops, "sketch.finish", {});
    expectClose(boxOf(ops, "Pad").min, [15, 10, 25]);
    amend(ops, p, { offset: 9 });
    expectClose(boxOf(ops, "Pad").min[2], 29);
    amend(ops, s.body, { distance: 30 });
    expectClose(boxOf(ops, "Pad").min[2], 39);
    amend(ops, s.rect, { p1: [60, 30] });
    expectClose(boxOf(ops, "Pad").min, [25, 10, 39]);
    amend(ops, t, { angle: 90 });
    expectClose(sketchOf(ops, tilted).frame.normal, [0, -1, 0]);
    expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
    expect(ops.foldedSteps().find((x) => x.stepId === made.sketch)!.params["plane"]).toBe(p);
  });

  it("names the plane by its step, so a rename leaves it alone", () => {
    const ops = fresh();
    const p = offset(ops, { base: "XY", offset: 10, name: "Shelf" }).feature;
    const { sketch } = pad(ops, "Shelf");
    amend(ops, p, { name: "Ledge" });
    offset(ops, { base: "XY", offset: 50, name: "Shelf" });
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 10]);
    expect(refusal(ops, "construct.plane.offset", { base: "XY", offset: 1, name: "LEDGE" })).toMatch(/ledge/i);
    refused(ops.amend(p, { name: "Shelf" }, meta(ops, "taken")), "BadParams");
    refused(ops.amend(p, { name: null }, meta(ops, "no name")), "BadParams");
    refused(ops.amend(p, { name: "Front" }, meta(ops, "reserved")), "BadParams");
  });

  it("is redefined onto a plane before it, flipped to keep facing its way, never onto one after it", () => {
    const ops = fresh();
    const down = atAngle(ops, { base: "XY", axis: "X", angle: 180 }).feature;
    const { sketch } = pad(ops, "XY");
    const late = offset(ops, { base: "XY", offset: 3 }).feature;
    run(ops, "sketch.redefine", { sketch, plane: down });
    expectClose(sketchOf(ops, sketch).frame.normal, [0, 0, 1]);
    expect(refusal(ops, "sketch.redefine", { sketch, plane: late })).toMatch(/made before sketch/);
  });

  it("takes an expression for the distance and the angle", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "rise", expression: "12 mm" });
    const p = offset(ops, { base: "XY", offset: "rise * 2" }).feature;
    const t = atAngle(ops, { base: "XY", axis: "X", angle: "tilt = 30 deg" }).feature;
    const { sketch } = pad(ops, p);
    run(ops, "parameters.change", { name: "rise", expression: "20 mm" });
    run(ops, "parameters.change", { name: "tilt", expression: "90 deg" });
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 40]);
    expectClose(planeOf(ops, t).frame.normal, [0, -1, 0]);
  });
});

describe("a construction plane whose source is gone", () => {
  // Each kind of reference a plane keeps asks once its step is gone, and the answer is read in its place.
  it("asks for each kind of reference it names, and takes the answer", () => {
    type Solid = ReturnType<typeof solid>;
    const corner = (b: Solid) => ({ step: b.body, role: b.topo.vertices![0]!.role });
    const edge = (b: Solid) => ({ step: b.body, role: "side:l1|top" });
    const top = (b: Solid) => ({ step: b.body, role: "top" });
    const kinds: [string, (b: Solid) => { step: string; role: string }, (b: Solid) => [string, Record<string, unknown>]][] = [
      ["a face as the base", top, (b) => ["construct.plane.offset", { base: { face: top(b) }, offset: 1 }]],
      ["a corner to go through", corner, (b) => ["construct.plane.offset", { base: "XY", through: { vertex: corner(b) } }]],
      ["an edge as the axis", edge, (b) => ["construct.plane.at_angle", { base: "XY", axis: { edge: edge(b) }, angle: 30 }]],
      ["a corner as the pivot", corner, (b) => ["construct.plane.at_angle", { base: "XY", axis: "X", angle: 30, direction_only: true, pivot: { vertex: corner(b) } }]],
    ];
    for (const [what, named, call] of kinds) {
      const ops = fresh();
      const kept = solid(ops, [40, 30], 20), lost = solid(ops, [10, 10], 5, "Small");
      const [id, asked] = call(lost);
      const p = run(ops, id, asked).feature;
      const wanted = run(ops, ...call(kept)).feature;
      must(ops.retract(lost.body, meta(ops, "drop the small box")));
      const c = ops.getState().conflicts;
      expect(c.map((x) => x.ownerStep), what).toEqual([p]);
      must(ops.resolve(c[0]!.conflictKey, { rebind: named(kept) }, meta(ops, "answer")));
      expect(planeOf(ops, p).frame, what).toEqual(planeOf(ops, wanted).frame);
      must(ops.undo(meta(ops, "ask again")));
      must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { retract: true }, meta(ops, "let it go")));
      expect(ops.getState().planes!.map((x) => x.id), what).toEqual([wanted]);
    }
  });

  // An Offset Plane answered with a face started at the world origin laid onto the face, one made on that face at its centre;
  // Paste New copied the first as the second, so a sketch on the copy was shifted.
  it.each(["now", "before the centre was recorded"])("starts at the centre of the face it is answered with, and its copy where it does (answered %s)", (when) => {
    let ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    const box = run(ops, "solid.box", { corner: [100, 0, 0], length: 20, width: 10, height: 5, name: "Box" }).feature;
    const lost = offset(ops, { base: "XY", offset: 3 }).feature;
    const shelf = offset(ops, { base: lost, offset: 2, name: "Shelf" }).feature;
    const made = offset(ops, { base: face(box, "+z"), offset: 2, name: "Made" }).feature;
    pad(ops, shelf);
    must(ops.retract(lost, meta(ops, "drop the plane")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: box, role: "+z" } }, meta(ops, "the box's top")));
    const now = when === "now";
    if (!now) {
      // The entry as a version before this one wrote it.
      const entries = ops.entries().map(({ entry: e }) => (e.kind === "resolution" ? (({ decided: _, ...rest }) => rest)(e) : e));
      ops = PilotCadOps.fromEntries(kernel, solver, entries);
    }
    expectClose(planeOf(ops, made).frame.origin, [110, 5, 7]);
    expectClose(planeOf(ops, shelf).frame.origin, now ? [110, 5, 7] : [0, 0, 7]);
    expect(planeOf(reopened(ops), shelf).frame).toEqual(planeOf(ops, shelf).frame);
    const boxes = () => ops.getState().bodies.map((b) => [...b.measures.bbox.min, ...b.measures.bbox.max]);
    const before = boxes();
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    const copy = ops.getState().planes!.filter((x) => x.name === "Shelf" && x.id !== shelf);
    expect(copy).toHaveLength(1);
    expectClose(copy[0]!.frame.origin, planeOf(ops, shelf).frame.origin);
    expectClose(boxes().slice(before.length).flat(), before.flat());
  });

  it("leaves the sketch in conflict, answered by another plane or a flat face", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const other = offset(ops, { base: "XY", offset: 50, name: "Other" }).feature;
    const p = offset(ops, { base: "XY", offset: 10 }).feature;
    const { sketch } = pad(ops, p);
    must(ops.retract(p, meta(ops, "drop the plane")));
    const c = ops.getState().conflicts;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ ownerStep: sketch, ref: { step: p, role: "plane" } });
    refused(ops.resolve(c[0]!.conflictKey, { rebind: { step: s.sketch, role: "plane" } }, meta(ops, "no plane")), "UnresolvedReference");
    must(ops.resolve(c[0]!.conflictKey, { rebind: { step: "Other", role: "plane" } }, meta(ops, "the other plane")));
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 50]);
    amend(ops, other, { offset: 60 });
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 60]);
    must(ops.undo(meta(ops, "undo")));
    // The answer stays when the sketch is amended otherwise.
    amend(ops, sketch, { name: "Boss" });
    expect(ops.getState().conflicts).toEqual([]);
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 50]);
    must(ops.undo(meta(ops, "undo")));
    must(ops.undo(meta(ops, "undo")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: s.body, role: "top" } }, meta(ops, "the box's top")));
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 20]);
  });

  it("is in conflict itself, and a plane may not wait for what comes after it", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const p = offset(ops, { base: face(s.body, "top"), offset: 5 }).feature;
    const { sketch, body } = pad(ops, p);
    refused(ops.amend(p, { base: face(body, "top") }, meta(ops, "a circle")), "BadParams");
    refused(ops.amend(p, { base: p }, meta(ops, "itself")), "BadParams");
    must(ops.retract(s.body, meta(ops, "drop the box")));
    const c = ops.getState().conflicts;
    expect(c.map((x) => x.ownerStep)).toEqual([p]);
    expect(status(ops, sketch)).toBe("skipped");
    refused(ops.resolve(c[0]!.conflictKey, { rebind: { step: body, role: "top" } }, meta(ops, "later")), "BadParams");
    must(ops.resolve(c[0]!.conflictKey, { retract: true }, meta(ops, "let it go")));
    expect(ops.getState().planes).toBeUndefined();
  });
});

describe("construction planes in a design with components", () => {
  it("belong to the component they are made in, and go with it", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const part = run(ops, "component.create", { name: "Part", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 100] }).feature;
    const p = offset(ops, { base: "XY", offset: 7, name: "Shelf" });
    expect(planeOf(ops, p.feature)).toMatchObject({ component: part, name: "Shelf" });
    expect(refusal(ops, "construct.plane.offset", { base: face(s.body, "top"), offset: 1 })).toMatch(/own component/);
    const list = must(ops.component.list({})).components;
    expect(list.map((c) => c.construction)).toEqual([[], ["Shelf"]]);
    // A sketch of the design on the part's plane is where the part stands.
    run(ops, "component.activate", { component: "root" });
    const { sketch } = pad(ops, p.feature);
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 107]);
    amend(ops, p.feature, { offset: 9 });
    expectClose(sketchOf(ops, sketch).frame.origin, [0, 0, 109]);
  });

  it("do not move beside one of the same name", () => {
    const ops = fresh();
    const mine = offset(ops, { base: "XY", offset: 1, name: "Shelf" }).feature;
    const part = run(ops, "component.create", { name: "Part" }).feature;
    offset(ops, { base: "XY", offset: 7, name: "shelf" });
    run(ops, "component.activate", { component: "root" });
    expect(refusal(ops, "component.move_features", { features: [mine], component: part })).toMatch(/already has a construction plane named `shelf`/);
    amend(ops, mine, { name: "Ledge" });
    run(ops, "component.move_features", { features: [mine], component: part });
    expect(planeOf(ops, mine).component).toBe(part);
  });

  it("do not move together when two share a name", () => {
    const ops = fresh();
    const moving = ["A", "B"].map((name) => {
      run(ops, "component.create", { name, parent: "root" });
      return offset(ops, { base: "XY", offset: 1, name: "Shelf" }).feature;
    });
    const part = run(ops, "component.create", { name: "Part", parent: "root" }).feature;
    expect(refusal(ops, "component.move_features", { features: moving, component: part })).toMatch(/two moving construction planes share the name `Shelf`/);
  });

  it("are gone with a deleted component", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    offset(ops, { base: "XY", offset: 7 });
    run(ops, "component.activate", { component: "root" });
    const kept = offset(ops, { base: "XY", offset: 1 }).feature;
    run(ops, "component.delete", { component: part });
    expect(ops.getState().planes!.map((p) => p.id)).toEqual([kept]);
  });

  it("are copied with their component, keeping their names and what is built on them", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    const p = offset(ops, { base: "XY", offset: 7, name: "Shelf" });
    pad(ops, p.feature);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    const planes = ops.getState().planes!;
    expect(planes.map((x) => x.name)).toEqual(["Shelf", "Shelf"]);
    const copy = planes.find((x) => x.id !== p.feature)!;
    amend(ops, copy.id, { offset: 30 });
    expect(ops.getState().bodies.map((b) => b.measures.bbox.min[2]).sort((a, b) => a - b)).toEqual([7, 30]);
  });
});

/** A component at `x` along X with a plane 1 above its XY plane (and a 10 × 10 × 5 block when asked); the active component. */
function shelf(ops: PilotCadOps, name: string, x: number, block = false) {
  const component = run(ops, "component.create", { name, parent: "root", transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0] }).feature;
  const plane = offset(ops, { base: "XY", offset: 1, name: `${name} plane` }).feature;
  if (!block) return { component, plane };
  const { extrude } = box(ops, { p1: [10, 10], distance: 5 });
  return { component, plane, body: extrude.feature };
}

describe("a sketch rebound to another component", () => {
  // The rebind keeps no placement of the plane that is gone: the sketch is where one made on the new plane is, and stays
  // there in its own part when the new plane's part moves later, as that one does.
  it("lies where a sketch made on the plane or face it was given lies", () => {
    const ops = fresh();
    const a = shelf(ops, "A", 100), b = shelf(ops, "B", 200, true);
    run(ops, "component.create", { name: "C", parent: "root", transform: [1, 0, 0, 0, 0, 1, 0, 7, 0, 0, 1, 0] });
    const { sketch } = pad(ops, a.plane);
    expectClose(sketchOf(ops, sketch).frame.origin, [100, -7, 1]);
    must(ops.retract(a.plane, meta(ops, "drop the plane")));
    const key = ops.getState().conflicts[0]!.conflictKey;
    must(ops.resolve(key, { rebind: { step: b.plane, role: "plane" } }, meta(ops, "the other part's plane")));
    const made = pad(ops, b.plane, [-5, -5], [5, 5], "Second").sketch;
    expectClose(sketchOf(ops, sketch).frame.origin, [200, -7, 1]);
    expect(sketchOf(ops, sketch).frame).toEqual(sketchOf(ops, made).frame);
    run(ops, "occurrence.move", { occurrence: b.component, translate: [0, 0, 50] });
    expect(sketchOf(ops, sketch).frame).toEqual(sketchOf(ops, made).frame);
    // The log reads back to the same design.
    const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    const reopened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
    expect(sketchOf(reopened, sketch).frame).toEqual(sketchOf(ops, sketch).frame);
  });

  it("lies on the face it was given, where that face's part stands", () => {
    const ops = fresh();
    const a = shelf(ops, "A", 100), b = shelf(ops, "B", 200, true);
    run(ops, "component.create", { name: "C", parent: "root" });
    const { sketch } = pad(ops, a.plane);
    must(ops.retract(a.plane, meta(ops, "drop the plane")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: b.body!, role: "top" } }, meta(ops, "the other part's block")));
    expect(sketchOf(ops, sketch).frame.origin[2]).toBeCloseTo(5, 9);
    expect(sketchOf(ops, sketch).frame.origin[0]).toBeGreaterThan(199);
  });

  it("is copied with its component as it was answered", () => {
    const ops = fresh();
    const a = shelf(ops, "A", 100), b = shelf(ops, "B", 200);
    const c = run(ops, "component.create", { name: "C", parent: "root" }).feature;
    pad(ops, a.plane);
    must(ops.retract(a.plane, meta(ops, "drop the plane")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: b.plane, role: "plane" } }, meta(ops, "the other plane")));
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: c });
    expect(ops.sketches().map((s) => s.frame.origin)).toEqual([[200, 0, 1], [200, 0, 1]]);
  });
});

describe("Paste New of a component with answered references", () => {
  it("copies each answer in the place of the reference that was lost", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    const s = solid(ops, [40, 30], 20);
    const lost = offset(ops, { base: "XY", offset: 1, name: "Lost" }).feature;
    offset(ops, { base: "XY", offset: 2, name: "Kept" });
    const third = offset(ops, { base: lost, offset: 10, name: "Third" }).feature;
    const onLost = pad(ops, lost).sketch;
    const onFace = offset(ops, { base: lost, offset: 3, name: "Fourth" }).feature;
    must(ops.retract(lost, meta(ops, "drop the first")));
    const answer = (owner: string, rebind: { step: string; role: string }) =>
      must(ops.resolve(ops.getState().conflicts.find((c) => c.ownerStep === owner)!.conflictKey, { rebind }, meta(ops, "answer")));
    answer(third, { step: "Kept", role: "plane" });
    answer(onLost, { step: "Kept", role: "plane" });
    answer(onFace, { step: s.body, role: "top" });
    const heights = () => ops.getState().planes!.map((p) => [p.name, p.frame.origin[2]]);
    const before = heights();
    expect(before).toEqual([["Kept", 2], ["Third", 12], ["Fourth", 23]]);
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    expect(heights()).toEqual([...before, ...before]);
    // The copy's planes are measured from the copy's: the original's no longer move them.
    const kept = ops.getState().planes!.filter((p) => p.name === "Kept");
    amend(ops, kept[1]!.id, { offset: 5 });
    expect(heights()).toEqual([...before, ["Kept", 5], ["Third", 15], ["Fourth", 23]]);
    expect(ops.getState().conflicts).toEqual([]);
  });

  it("copies a fillet whose edge was answered by another", () => {
    const ops = fresh();
    const part = run(ops, "component.create", { name: "Part" }).feature;
    const { sketch, extrude } = box(ops, { p1: [40, 30], distance: 20 });
    void sketch;
    const edges = ops.getState().steps.find((x) => x.stepId === extrude.feature)!.topology!.edges.map((e) => e.role);
    const first = run(ops, "solid.fillet", { edges: [{ step: extrude.feature, role: edges[0]! }], radius: 2 }).feature;
    const top = ops.getState().steps.find((x) => x.stepId === first)!.topology!.edges[0]!.role;
    const second = run(ops, "solid.fillet", { edges: [{ step: first, role: top }], radius: 1 }).feature;
    must(ops.retract(first, meta(ops, "drop the first fillet")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === second)!;
    must(ops.resolve(c.conflictKey, { rebind: { step: extrude.feature, role: edges[0]! } }, meta(ops, "the box's edge")));
    const volume = () => ops.getState().bodies.map((b) => Math.round(b.measures.volume_mm3! * 1e6) / 1e6);
    const was = volume();
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    expect(volume()).toEqual([...was, ...was]);
  });
});

describe("an axis by a direction", () => {
  // Such a direction, brought to length 1, comes to nothing, and the plane would lie as if no angle were given.
  it("is refused when the direction is longer than a number holds", () => {
    const ops = fresh();
    expect(refusal(ops, "construct.plane.at_angle", { base: "XY", axis: { origin: [0, 0, 10], dir: [1.4e308, 1.4e308, 0] }, angle: 45 })).toMatch(/\/axis/);
    const long = atAngle(ops, { base: "XY", axis: { origin: [0, 0, 10], dir: [1e150, 1e150, 0] }, angle: 45 }).feature;
    expect(planeOf(ops, long).frame.normal[2]).toBeCloseTo(S, 12);
  });
});

describe("a sketch turned over on its construction plane", () => {
  it("keeps the plane it was given, and where that plane was picked", () => {
    const ops = fresh();
    const a = shelf(ops, "A", 100), b = shelf(ops, "B", 200);
    run(ops, "component.create", { name: "C", parent: "root" });
    const { sketch } = pad(ops, a.plane);
    must(ops.retract(a.plane, meta(ops, "drop the plane")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: { step: b.plane, role: "plane" } }, meta(ops, "the other plane")));
    run(ops, "occurrence.move", { occurrence: b.component, translate: [0, 0, 50] });
    for (const [flip, normal] of [[true, -1], [false, 1], ["y", -1], ["x", -1], [null, 1]] as const) {
      amend(ops, sketch, { flip });
      expect(ops.getState().conflicts).toEqual([]);
      expectClose(sketchOf(ops, sketch).frame.origin, [200, 0, 1]);
      expect(sketchOf(ops, sketch).frame.normal[2]).toBeCloseTo(normal, 12);
    }
    refused(ops.amend(sketch, { flip: "z" }, meta(ops, "no axis")), "BadParams");
  });
});

describe("a plane turned about a sketch line that turns (upstream #38500)", () => {
  /** `v` turned by `degrees` about Z. */
  const aboutZ = (v: P3, degrees: number): [number, number, number] => {
    const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
  };
  const along = (a: number) => [[0, 0], [20 * Math.cos((a * Math.PI) / 180), 20 * Math.sin((a * Math.PI) / 180)]];
  /** A line from the origin on XY, `a` degrees from X, and a plane turned 30 degrees about it, from XY or the line alone. */
  const slanted = (base: string | null, a: number) => {
    const ops = fresh();
    const sketch = run(ops, "sketch.create", { plane: "XY", name: "Guide" }).feature;
    const line = run(ops, "sketch.line", { points: along(a), infer: false }).feature;
    run(ops, "sketch.finish", {});
    const params = { ...(base === null ? {} : { base }), axis: { sketch, curve: "l1" }, angle: "30 deg" };
    return { ops, params, line, plane: atAngle(ops, params).feature };
  };
  const turn = (ops: PilotCadOps, line: string, a: number) => amend(ops, line, { points: along(a) });
  const normal = (ops: PilotCadOps, plane: string) => planeOf(ops, plane).frame.normal;
  const opened = (ops: PilotCadOps, along = true) => {
    const entries = ops.entries().map(({ entry: e }) => {
      if (along || e.kind !== "op" || e.decided?.["along_line"] === undefined) return e;
      const { decided: _, ...old } = e;
      return old;
    });
    return PilotCadOps.fromEntries(kernel, solver, entries);
  };

  for (const base of ["XY", null])
    for (const made of [134, 314])
      it(`keeps its tilt from ${base ?? "the line alone"}, made at ${made} degrees`, () => {
        const { ops, params, line, plane } = slanted(base, made);
        const first = normal(ops, plane);
        const follows = (o: PilotCadOps) => {
          for (const a of [136, 200, 316, 40, made]) {
            turn(o, line, a);
            expectClose(normal(o, plane), aboutZ(first, a - made), 1e-9);
          }
        };
        follows(ops);
        follows(opened(ops));
        // An edit past the angle keeps the side, whether it names the line again or not.
        turn(ops, line, made + 60);
        amend(ops, plane, params);
        follows(ops);
        turn(ops, line, made + 60);
        amend(ops, plane, { angle: 40 });
        amend(ops, plane, { angle: "30 deg" });
        follows(ops);
      });

  it("opens on the side it was saved, and keeps that side once it is edited", () => {
    const { ops, params, line, plane } = slanted("XY", 134);
    const first = normal(ops, plane);
    const old = opened(ops, false);
    expectClose(normal(old, plane), first, 1e-9);
    // The tilt from Z mirrored: turned the other way about the line.
    const other = (a: number) => {
      const n = aboutZ(first, a - 134);
      return [-n[0], -n[1], n[2]];
    };
    turn(old, line, 136);
    expectClose(normal(old, plane), other(136), 1e-9);
    amend(old, plane, params);
    for (const a of [136, 134, 40]) {
      turn(old, line, a);
      expectClose(normal(old, plane), other(a), 1e-9);
    }
  });
});

describe("a plane with its normal reversed (upstream #32606)", () => {
  it("turns over the sketches and planes built on it, and turns back", () => {
    const ops = fresh();
    const datum = offset(ops, { base: "XY", offset: 5, reverse: true, name: "Datum" }).feature;
    expect(planeOf(ops, datum).frame).toEqual({ origin: [0, 0, 5], xDir: [1, 0, 0], yDir: [0, -1, 0], normal: [0, 0, -1] });
    const upper = offset(ops, { base: "Datum", offset: 10, name: "Upper" }).feature;
    expectClose(planeOf(ops, upper).frame.origin, [0, 0, -5]);
    const { sketch } = pad(ops, "Upper", [0, 0], [4, 6]);
    expectClose(sketchOf(ops, sketch).frame.normal, [0, 0, -1]);
    expectClose(boxOf(ops, "Pad").min, [0, -6, -15]);
    expectClose(boxOf(ops, "Pad").max, [4, 0, -5]);
    amend(ops, datum, { reverse: false });
    expectClose(planeOf(ops, upper).frame.origin, [0, 0, 15]);
    expectClose(boxOf(ops, "Pad").min, [0, 0, 15]);
    amend(ops, datum, { reverse: true });
    amend(ops, datum, { reverse: null });
    expectClose(planeOf(ops, upper).frame.origin, [0, 0, 15]);
  });

  it("stands in the same place at an angle", () => {
    const ops = fresh();
    const s = solid(ops, [40, 20], 10);
    const params = { base: face(s.body, "top"), axis: { edge: { step: s.body, role: "side:l1|top" } }, angle: 30 };
    const plain = planeOf(ops, atAngle(ops, params).feature).frame, turned = planeOf(ops, atAngle(ops, { ...params, reverse: true }).feature).frame;
    expect(turned.origin).toEqual(plain.origin);
    expect(turned.xDir).toEqual(plain.xDir);
    expectClose(turned.normal, plain.normal.map((n) => -n), 0);
    expectClose(turned.yDir, plain.yDir.map((n) => -n), 0);
  });

  it("takes true or false alone", () => {
    const ops = fresh();
    expect(refusal(ops, "construct.plane.offset", { base: "XY", offset: 5, reverse: "yes" })).toMatch(/reverse/);
    expect(refusal(ops, "construct.plane.at_angle", { base: "XY", axis: "X", angle: 5, reverse: 1 })).toMatch(/reverse/);
  });
});

describe("the face a construction plane covers", () => {
  // The rectangles are the plate's faces laid onto each plane by hand.
  it("is the one its definition reaches, through the planes between, seen along the plane's normal", () => {
    const ops = fresh();
    const s = solid(ops, [40, 30], 20);
    const origin = offset(ops, { base: "XY", offset: 1 }).feature;
    expect(planeOf(ops, origin).face).toBeUndefined();
    const top = offset(ops, { base: face(s.body, "top"), offset: 5 }).feature;
    expectClose(planeOf(ops, top).face!, [-20, -15, 20, 15]);
    const higher = offset(ops, { base: top, offset: 5 }).feature;
    expectClose(planeOf(ops, higher).face!, [-20, -15, 20, 15]);
    // Turned 60 degrees about the line along X through its origin, the face, 10 below, looks half as deep and lies 10 sin 60
    // down the plane.
    const tilted = run(ops, "construct.plane.at_angle", { base: higher, axis: "X", angle: 60, direction_only: true }).feature;
    expectClose(planeOf(ops, tilted).face!, [-20, -7.5 - 10 * Math.sin(Math.PI / 3), 20, 7.5 - 10 * Math.sin(Math.PI / 3)]);
    // A plane of a sketch covers no face, whatever the sketch lies on.
    const { sketch } = pad(ops, top);
    expect(planeOf(ops, offset(ops, { base: { sketch }, offset: 2 }).feature).face).toBeUndefined();
  });

  it("is measured in the component the plane is in, wherever that stands", () => {
    const ops = fresh();
    run(ops, "component.create", { name: "Part", transform: [0, -1, 0, 5, 1, 0, 0, 6, 0, 0, 1, 100] });
    const s = solid(ops, [40, 30], 20);
    expectClose(planeOf(ops, offset(ops, { base: face(s.body, "top"), offset: 5 }).feature).face!, [-20, -15, 20, 15]);
  });
});
