// src/ops/standingEdge.ts: an edge a step names, where a later cut ends it at its former middle or where another wall of a
// sheet touches it there. Every command that takes one stays with that edge instead of the first through the point.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, reopened, solver } from "./support.js";

type Params = Record<string, unknown>;

const run = (ops: PilotCadOps, id: string, params: Params): OpResult => must(ops.execute(id, params, meta(ops, id)));
const box = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.bbox;
const failures = (ops: PilotCadOps) => ops.getState().steps.filter((s) => s.status !== "ok").map((s) => `${s.command}: ${s.error}`);

/** A bar 100 mm long that a block cuts off at `x`; `cut` moves the block. The bar's top front edge is `edge`. */
function bar(x: number) {
  const ops = new PilotCadOps(kernel, solver);
  const step = run(ops, "solid.box", { corner: [0, 0, 0], length: 100, width: 10, height: 10, name: "Bar" }).feature;
  const tool = run(ops, "solid.box", { corner: [x, -5, -5], length: 60, width: 20, height: 20, name: "Tool", operation: "new" }).feature;
  run(ops, "solid.combine", { target: "Bar", tools: ["Tool"], operation: "cut" });
  return { ops, edge: { step, role: "+z|-y" }, cut: (to: number) => must(ops.amend(tool, { corner: [to, -5, -5] }, meta(ops, "cut elsewhere"))) };
}
type Bar = ReturnType<typeof bar>;

const cube = (ops: PilotCadOps) => run(ops, "solid.box", { corner: [0, 20, 10], length: 5, width: 5, height: 5, name: "Cube", operation: "new" });
/** What takes the edge, and the size of what it makes. */
const takers: [string, (b: Bar) => () => unknown][] = [
  ["a revolve", ({ ops, edge }) => {
    const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature;
    run(ops, "sketch.rectangle.two_point", { p0: [5, 12], p1: [15, 14] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.revolve", { sketch, axis: { edge }, angle: 360, operation: "new", name: "Ring" });
    return () => box(ops, "Ring");
  }],
  ["a move", ({ ops, edge }) => {
    cube(ops);
    run(ops, "solid.move", { bodies: ["Cube"], about: { edge }, axis: [1, 0, 0], angle: 90 });
    return () => box(ops, "Cube");
  }],
  ["a circular pattern", ({ ops, edge }) => {
    cube(ops);
    run(ops, "solid.pattern.circular", { bodies: ["Cube"], axis: { edge }, count: 4 });
    return () => ops.getState().bodies.filter((b) => b.name !== "Bar").map((b) => b.measures.bbox);
  }],
  ["a plane at an angle", ({ ops, edge }) => {
    const plane = run(ops, "construct.plane.at_angle", { axis: { edge }, angle: 30 }).feature;
    return () => ops.getState().planes!.find((p) => p.id === plane)!.frame.normal;
  }],
];

describe("an edge a later cut ends at its former middle", () => {
  it.each(takers)("is still the one %s takes", (_what, take) => {
    const moved = bar(60), size = take(moved);
    moved.cut(50);
    expect(failures(moved.ops)).toEqual([]);
    const straight = bar(50), want = take(straight)();
    const flat = (x: unknown): number[] => (typeof x === "number" ? [x] : typeof x === "object" && x ? Object.values(x).flatMap(flat) : []);
    expectClose(flat(size()), flat(want));
    // The cut at 60 mm leaves the same line.
    moved.cut(60);
    expectClose(flat(size()), flat(want));
    expect(failures(reopened(moved.ops))).toEqual([]);
  });

  it("is still the one a sketch projects", () => {
    const { ops, edge, cut } = bar(60);
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.project", { refs: [{ edge }] });
    run(ops, "sketch.finish", {});
    const ends = () => ops.sketches().find((s) => s.stepId === sketch)!.points.filter((p) => p.link).map((p) => p.pos).sort((a, b) => a[0] - b[0]);
    expectClose(ends().flat(), [0, 0, 60, 0]);
    cut(50);
    expect(failures(ops)).toEqual([]);
    expectClose(ends().flat(), [0, 0, 50, 0]);
  });

  // The centre of so flat an arc is only as good as the three points it is read from.
  it.each(["right", "left"] as const)("is still the %s half of an arc 100 mm long and 10 m in radius", (side) => {
    const ops = new PilotCadOps(kernel, solver);
    const outline = run(ops, "sketch.create", { plane: "XY" }).feature;
    const sag = 10_000 - Math.sqrt(10_000 ** 2 - 50 ** 2);
    run(ops, "sketch.arc.three_point", { start: [0, 20], through: [50, 20 + sag], end: [100, 20] });
    run(ops, "sketch.line", { points: [[0, 20], [0, 0], [100, 0], [100, 20]] });
    run(ops, "sketch.finish", {});
    const step = run(ops, "solid.extrude", { sketch: outline, distance: 10, name: "Bar" }).feature;
    const edges = ops.getState().steps.find((s) => s.stepId === step)!.topology!.edges;
    const arc = edges.find((e) => Math.hypot(e.midpoint[0] - 50, e.midpoint[1] - 20 - sag, e.midpoint[2] - 10) < 1e-5)!;
    // Cut off 1 mm before the arc's middle, then exactly there.
    const corner = (gap: number) => (side === "right" ? [-10 - gap, -5, -5] : [arc.midpoint[0] + gap, -5, -5]);
    const tool = run(ops, "solid.box", { corner: corner(1), length: side === "right" ? arc.midpoint[0] + 10 : 100, width: 60, height: 30, name: "Tool", operation: "new" }).feature;
    run(ops, "solid.combine", { target: "Bar", tools: ["Tool"], operation: "cut" });
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    run(ops, "sketch.project", { refs: [{ edge: { step, role: arc.role } }] });
    run(ops, "sketch.finish", {});
    must(ops.amend(tool, { corner: corner(0) }, meta(ops, "cut at the middle")));
    expect(failures(ops)).toEqual([]);
    const xs = ops.sketches().find((s) => s.stepId === sketch)!.points.filter((p) => p.link && p.id.match(/start|end/)).map((p) => p.pos[0]).sort((a, b) => a - b);
    expectClose(xs, side === "right" ? [50, 100] : [0, 50], 1e-4);
  });

  it("is gone where only others pass that point", () => {
    const ops = new PilotCadOps(kernel, solver);
    const step = run(ops, "solid.box", { corner: [0, 0, 0], length: 100, width: 10, height: 10, name: "Bar" }).feature;
    // Both halves of the front go: what is left comes to a point where the edge's middle was.
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    for (const x of [0, 100]) run(ops, "sketch.line", { points: [[x, 0], [50, 0], [x, 5]], closed: true });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch, distance: 10, operation: "cut", targets: ["Bar"] });
    const edge = { step, role: "+z|-y" };
    for (const [id, params] of [["construct.plane.at_angle", { axis: { edge }, angle: 30 }], ["solid.pattern.circular", { bodies: ["Bar"], axis: { edge }, count: 2 }]] as const) {
      const r = ops.execute(id, params, meta(ops, id));
      expect(r.ok ? "accepted" : JSON.stringify(r.error)).toContain("edge +z|-y is no longer on Bar: a later step changed it");
    }
  });
});

describe("an edge that another wall of its sheet touches in the middle", () => {
  it.each([true, false])("is still the one Extend grows, the long wall drawn first: %s", (first) => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
    const lines = [[[0, 0], [20, 0]], [[10, 0], [10, 10]]];
    const curves = (first ? lines : [...lines].reverse()).map((points) => run(ops, "sketch.line", { points }).created!.curves[0]!);
    run(ops, "sketch.finish", {});
    const wall = run(ops, "surface.extrude", { sketch, curves, distance: 10, name: "T" }).feature;
    const ridge = ops.getState().steps.find((s) => s.stepId === wall)!.topology!.edges.find((e) => Math.hypot(e.midpoint[0] - 10, e.midpoint[1], e.midpoint[2] - 10) < 1e-6)!;
    run(ops, "surface.extend", { edges: [{ step: wall, role: ridge.role }], distance: 3 });
    expectClose(ops.getState().bodies[0]!.measures.area_mm2, 20 * 13 + 10 * 10);
  });
});
