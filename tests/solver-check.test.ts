// NuoCAD holds every answer of the sketch solver against the sketch's own constraints (src/sketch/kernel-solver.ts,
// constraint-error.ts). The kernel here is a stand-in that answers with the positions a test gives it, so that wrong
// answers can be shown: the solver itself gives none that is known.

import { describe, expect, it } from "vitest";
import type { SketchKernel } from "../src/kernel/client/sketch.js";
import type { Vec2 } from "../src/kernel/types.js";
import { DesignOps } from "../src/ops/cadops.js";
import { inTheWay } from "../src/ops/sketchops.js";
import { constraintError, misses, missedBy } from "../src/sketch/constraint-error.js";
import { KernelSolver } from "../src/sketch/kernel-solver.js";
import { addArc, addConstraint, addEllipse, addLine, addPoint, addSpline, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import type { SketchSolver, SolveOptions, SolveReport } from "../src/sketch/solver.js";
import { kernel, meta, must, solver } from "./support.js";

const NONE: ReadonlySet<string> = new Set();

/** A kernel that puts the points it is given where `places` says and leaves the others and the radii. */
function answering(at: Record<string, Vec2>): { solver: KernelSolver } {
  const run = (request: { sketch: { points: { id: string; pos: Vec2 }[]; curves: { r?: number }[] } }) => {
    const { points, curves } = request.sketch;
    return { ok: true, value: { points: points.map((p) => at[p.id] ?? p.pos), radii: curves.map((c) => c.r ?? null), dof: 0, redundant: [] } };
  };
  return { solver: new KernelSolver({ run, reproduction: () => { throw new Error("no crash here"); } } as unknown as SketchKernel) };
}

/** A line from (0, 0) to (30, 1), to be level, with a reference dimension of its length. */
function slanted(): SketchModel {
  const m = emptySketch();
  addPoint(m, [0, 0], "p1"), addPoint(m, [30, 1], "p2"), addLine(m, "p1", "p2", false, "l1");
  addConstraint(m, { kind: "horizontal", curve: "l1" });
  addConstraint(m, { kind: "distance", a: "p1", b: "p2", value: 30 }, true);
  return m;
}

describe("an answer of the sketch solver that misses a constraint", () => {
  it("is taken when it meets them, within a millionth of a millimetre", () => {
    const m = slanted();
    expect(answering({ p2: [30, 9e-7] }).solver.solve(m)).toMatchObject({ status: "ok" });
    expect(pointById(m, "p2").pos).toEqual([30, 9e-7]);
  });

  it("is refused with the constraint's name and how far it is off, and the sketch stays as it was", () => {
    const m = slanted(), before = structuredClone(m);
    const report: SolveReport = answering({ p1: [5, 5], p2: [30, 5.25] }).solver.solve(m);
    expect(report).toMatchObject({ status: "failed", dof: -1, conflicting: [m.constraints[0]!.id] });
    expect(report.reason).toBe(`the sketch solver's solution misses ${m.constraints[0]!.id} (horizontal) by 0.25 mm, so it is not used; make the change in smaller steps or another way`);
    expect(m).toEqual(before);
  });

  it("is refused when a place is no number, also of a point nothing holds", () => {
    const m = slanted(), before = structuredClone(m);
    addPoint(m, [7, 7], "free"), addPoint(before, [7, 7], "free");
    expect(answering({ p2: [30, 0], free: [NaN, 7] }).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: expect.stringContaining("misses free (point)") });
    expect(m).toEqual(before);
  });

  it("is refused when an arc's ends are not on one circle", () => {
    const m = emptySketch();
    const arc = addArc(m, { pos: [0, 0] }, { pos: [5, 0] }, { pos: [0, 5] }, false, "a1");
    expect(answering({ [arc.end]: [0, 6] }).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: expect.stringContaining("misses a1 (arc) by 1 mm") });
  });

  it("may be off by more in a sketch of many metres, as its coordinates are", () => {
    const m = slanted();
    addPoint(m, [600_000, 0], "far");
    expect(answering({ p2: [30, 5e-4] }).solver.solve(m)).toMatchObject({ status: "ok" });
    expect(answering({ p2: [30, 7e-4] }).solver.solve(slantedFar())).toMatchObject({ status: "failed" });
  });
});

function slantedFar(): SketchModel {
  const m = slanted();
  addPoint(m, [600_000, 0], "far");
  return m;
}

describe("how far a constraint is missed", () => {
  it("counts both half-axes of two equal ellipses", () => {
    const m = emptySketch();
    addEllipse(m, { pos: [0, 0] }, { pos: [10, 0] }, 4, "e1"), addEllipse(m, { pos: [40, 0] }, { pos: [40, 13] }, 5, "e2");
    addConstraint(m, { kind: "equal", a: "e1", b: "e2" });
    expect(constraintError(m, m.constraints[0]!)).toBeCloseTo(3, 12);
  });

  it("gives a smooth join ten times the room of the others", () => {
    // Two circles' arcs run on into one another at (0, 0) with the same direction; their curvatures differ by `off`.
    const joined = (off: number) => {
      const m = emptySketch(), r = 10 + off;
      addArc(m, { pos: [0, 10] }, { pos: [0, 0] }, { pos: [10, 10] }, false, "a1");
      const start = m.curves[0]! as { start: string };
      addArc(m, { pos: [0, r] }, { pos: [-r, r] }, { ref: start.start, pos: [0, 0] }, false, "a2");
      addConstraint(m, { kind: "smooth", a: "a1", b: "a2" });
      return m;
    };
    // Curvatures 1/10 and 1/(10 + off) part by about off/2 over a length of 10.
    const near = joined(1.2e-5), far = joined(2.4e-5);
    expect(constraintError(near, near.constraints[0]!)).toBeCloseTo(6e-6, 8);
    expect(missedBy(near, NONE)).toEqual([]);
    expect(missedBy(far, NONE)).toMatchObject([{ kind: "smooth" }]);
  });

  it("asks for no reference dimension, and for nothing it is told to leave out", () => {
    const m = slanted();
    expect(missedBy(m, NONE)).toMatchObject([{ kind: "horizontal", error: 1 }]);
    expect(missedBy(m, new Set([m.constraints[0]!.id]))).toEqual([]);
  });
});

/** The solver, but for the solves that `fails` answers itself. */
function but(fails: (m: SketchModel, o: SolveOptions) => Partial<SolveReport> | null): SketchSolver {
  return {
    solve(m, o = {}) {
      const failed = fails(m, o);
      return failed ? { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "test", ...failed } : solver.solve(m, o);
    },
    determined: (m) => solver.determined(m),
    freedoms: (m, d) => solver.freedoms(m, d),
  };
}

/** A design with an open sketch of two lines, solved by `using`. */
function lines(using: SketchSolver) {
  const ops = new DesignOps(kernel, using);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  const line = (points: readonly Vec2[]) => ops.execute("sketch.line", { points, infer: false, connect: false }, meta(ops, "a line"));
  must(line([[0, 0], [30, 0]])), must(line([[0, 10], [30, 14]]));
  return { ops, line };
}

describe("a design whose sketch fails for a reason that is no conflict", () => {
  it("keeps what is drawn next, and Finish Sketch gives the reason", () => {
    let missed = false;
    const { ops, line } = lines(but(() => (missed ? { conflicting: ["k1"], reason: "the solution misses k1 by 0.25 mm" } : null)));
    missed = true;
    expect(line([[0, 20], [30, 20]])).toMatchObject({ ok: true });
    expect(ops.sketches()[0]!.curves).toHaveLength(3);
    // An agent reads why, as the palette says it.
    const told = { status: "failed", failing: ["k1"], reason: "the solution misses k1 by 0.25 mm" };
    expect(must(ops.read("sketch.solve", {}))).toMatchObject(told);
    expect(must(ops.read("sketch.inspect", {}))).toMatchObject(told);
    ops.sketch.finish({}, meta(ops, "done"));
    expect(ops.getState().steps.at(-1)).toMatchObject({ status: "failed", error: "sketch does not solve: the solution misses k1 by 0.25 mm" });
  });

  it("refuses what would fail every later solve as well", () => {
    let large = false;
    const { ops, line } = lines(but(() => (large ? { reason: "the sketch is too large", lasting: true } : null)));
    large = true;
    expect(line([[0, 20], [30, 20]])).toMatchObject({ ok: false, error: { what: expect.stringContaining("the sketch is too large") } });
    expect(ops.sketches()[0]!.curves).toHaveLength(2);
  });

  it("tries the other ways to meet a constraint when one solution only misses the tolerance", () => {
    const holds: string[] = [];
    // Nothing solves but with the second line held: the plain solve misses, and names the constraint it misses.
    const { ops } = lines(but((m, { hold = [] }) => {
      if (!m.constraints.length || misses(m)[0]!.error < 1e-6) return null;
      holds.push(hold.join());
      return hold.includes("l2.start") && !hold.includes("l1.start") ? null : { conflicting: m.constraints.map((c) => c.id), reason: "the solution misses it" };
    }));
    expect(ops.execute("sketch.constraint.parallel", { a: "l1", b: "l2" }, meta(ops, "parallel"))).toMatchObject({ ok: true });
    expect(holds).toContain("");
  });

  it.each([false, true])("finds what a constraint conflicts with although the solver cannot read one of the sketches it tries (tried first: %s)", (first) => {
    const before = slanted(), m = slanted();
    for (const x of [before, m]) {
      addConstraint(x, { kind: "fix", point: "p1", at: [0, 0] });
      if (first) x.constraints = [x.constraints.at(-1)!, ...x.constraints.slice(0, -1)];
    }
    const added = addConstraint(m, { kind: "vertical", curve: "l1" }).id;
    const level = m.constraints.find((c) => c.kind.kind === "horizontal")!.id, fixed = m.constraints.find((c) => c.kind.kind === "fix")!.id;
    const solve = (x: SketchModel) => {
      if (!x.constraints.some((c) => c.id === fixed)) throw new RangeError("not a sketch for the solver");
      return solver.solve(x);
    };
    const report: SolveReport = { status: "failed", dof: -1, redundant: [], conflicting: [added], solver: "test" };
    expect(inTheWay(m, before, report, solve)).toEqual([level]);
  });
});

describe("a join whose curves came apart", () => {
  // A Smooth waits for its curves to meet; a Tangent goes on holding, and they touch somewhere along them.
  it.each(["smooth", "tangent"] as const)("holds nothing as a Smooth, and touches on as a Tangent: %s", (kind) => {
    const m = emptySketch();
    const p = ([[0, 0], [10, 0], [10, 0], [15, 3], [20, 8], [30, 9]] as const).map((at, i) => addPoint(m, at, `p${i + 1}`).id);
    addLine(m, p[0]!, p[1]!, false, "l1");
    addSpline(m, p.slice(2).map((ref) => ({ ref, pos: pointById(m, ref).pos })), true, 3, false, "s1");
    const tie = addConstraint(m, { kind: "coincident", a: p[1]!, b: p[2]! }).id;
    const join = addConstraint(m, { kind, a: "l1", b: "s1" });
    expect(solver.solve(m)).toMatchObject({ status: "ok" });
    m.constraints = m.constraints.filter((c) => c.id !== tie);
    pointById(m, p[5]!).pos = [30, 20], pointById(m, p[3]!).pos = [12, 9];
    if (kind === "tangent") {
      expect(constraintError(m, join)).toBeGreaterThan(1);
      expect(solver.solve(m)).toMatchObject({ status: "ok" });
      expect(constraintError(m, join)).toBeLessThan(1e-6);
      return;
    }
    expect(constraintError(m, join)).toBe(0);
    expect(solver.solve(m)).toMatchObject({ status: "ok" });
    expect(pointById(m, p[3]!).pos).toEqual([12, 9]);
    expect(solver.determined(m).points.size).toBeLessThan(2);
  });
});
