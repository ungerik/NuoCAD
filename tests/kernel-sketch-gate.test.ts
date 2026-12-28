// The sketch solver gate measures how far a solved sketch misses its constraints with its own code (step KS0 of
// docs/plans/2026-12-27-occt-kernel-module.md). This checks that measure against sketches whose error is known, with
// PlaneGCS alone: the Rust solver's module is built by scripts/kernel/lane-sketch.sh only.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Beside, run, solvesDiffer } from "../scripts/kernel/sketch/compare.js";
import { constraintError, misses, offsetMisses, offSpline } from "../scripts/kernel/sketch/constraint-error.js";
import { timingSet, unknownsOf } from "../scripts/kernel/sketch/timing-set.js";
import { addArc, addCircle, addConstraint, addLine, addPoint, curvePoints, emptySketch, type ConstraintKind, type SketchModel } from "../src/sketch/model.js";
import { applyOffset } from "../src/sketch/offset.js";
import { initPlanegcsSolver, type PlanegcsSolver } from "../src/sketch/planegcs.js";
import type { SketchSolver } from "../src/sketch/solver.js";

let solver: PlanegcsSolver;
beforeAll(async () => void (solver = await initPlanegcsSolver()));

/** Two lines from (0, 0) to (30, 1) and from (0, 10) to (40, 10), and circles of radius 5 and 2 about (0, 20) and (20, 20). */
function drawn(): SketchModel {
  const m = emptySketch();
  const [a, b, c, d, e, f] = ([[0, 0], [30, 1], [0, 10], [40, 10], [0, 20], [20, 20]] as const).map((at, i) => addPoint(m, at, `p${i + 1}`).id);
  addLine(m, a!, b!, false, "l1"), addLine(m, c!, d!, false, "l2");
  addCircle(m, { ref: e!, pos: [0, 20] }, 5, "c1"), addCircle(m, { ref: f!, pos: [20, 20] }, 2, "c2");
  return m;
}

describe("how far a sketch misses its constraints, as the sketch solver gate counts it", () => {
  it.each<[ConstraintKind, number]>([
    [{ kind: "horizontal", curve: "l1" }, 1],
    [{ kind: "vertical", curve: "l1" }, 30],
    [{ kind: "coincident", a: "p1", b: "p3" }, 10],
    [{ kind: "parallel", a: "l1", b: "l2" }, Math.atan2(1, 30) * Math.hypot(30, 1)],
    [{ kind: "equal", a: "c1", b: "c2" }, 3],
    [{ kind: "tangent", a: "l2", b: "c1" }, 5],
    [{ kind: "point_on_curve", point: "p3", curve: "c1" }, 5],
    [{ kind: "distance", a: "p5", b: "p6", value: 18 }, 2],
    [{ kind: "radius", curve: "c1", value: 4 }, 1],
    // 20 apart, less both radii.
    [{ kind: "circle_distance", a: "c1", b: "c2", value: 10 }, 3],
    [{ kind: "fix", point: "p2", at: [30, 4] }, 3],
  ])("%o is missed by %f mm", (kind, mm) => {
    const m = drawn();
    addConstraint(m, kind);
    expect(constraintError(m, m.constraints[0]!)).toBeCloseTo(mm, 9);
  });

  it("finds the copies of an offset that stay behind their sources, or lie at another distance", () => {
    const { model } = timingSet().find((t) => t.name === "offset-16")!;
    expect(solver.solve(model).status).toBe("ok");
    expect(offsetMisses(model).length).toBeGreaterThan(0);
    expect(misses(model)[0]!.error).toBeLessThan(1e-6);
    const copies = new Set(model.offsets!.flatMap((o) => o.outputs).flatMap((id) => curvePoints(model.curves.find((c) => c.id === id)!)));
    for (const p of model.points) if (copies.has(p.id)) p.pos = [p.pos[0] + 5, p.pos[1] + 5];
    expect(misses(model)[0]!).toMatchObject({ kind: "offset", error: expect.closeTo(5 * Math.SQRT2, 6) });
  });

  it("finds a copy that lies at the right distance on the wrong side of its source", () => {
    const m = emptySketch(), c = addPoint(m, [0, 0], "c").id;
    addCircle(m, { ref: c, pos: [0, 0] }, 10, "k1");
    const [copy] = applyOffset(m, { curves: ["k1"], side: [0, 1], distance: 2 })[0]!.curves;
    expect(misses(m)[0]!.error).toBeLessThan(1e-12);
    const k = m.curves.find((x) => x.id === copy)! as { r: number };
    expect(k.r).toBeCloseTo(8, 12);
    k.r = 12;
    expect(misses(m)[0]!).toMatchObject({ kind: "offset", error: expect.closeTo(4, 9) });
  });

  it("finds a point on a long spline whose nearest sample is farther than another piece", () => {
    const near = [[0, 2], [1, 2]] as const, long = [[-1000, 0], [1010, 0]] as const;
    expect(offSpline([near, long], [0, 0])).toBeLessThan(1e-6);
  });

  it("counts a constraint it cannot measure as missed, and does not throw", () => {
    const m = drawn();
    m.constraints = [{ id: "k1", kind: { kind: "concentric", a: "l1", b: "c1" }, driven: false }];
    const report = { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "" } as const, solved = run({ solve: () => report }, m);
    expect(solved.report).toBe(report);
    expect(solvesDiffer({ report, ms: 0 }, solved, m, m).differs).toEqual(["rust misses"]);
  });

  it("calls a position that is no number, and a line shrunk to nothing, a difference", () => {
    const m = drawn(), off = structuredClone(m), report = { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "" } as const;
    off.points[2]!.pos = [NaN, 0];
    expect(solvesDiffer({ report, ms: 0 }, { report, ms: 0 }, m, off).differs).toEqual(["no position"]);
    const shrinks: SketchSolver = { solve: (s) => ((s.points.find((p) => p.id === "p2")!.pos = [0, 0]), report) };
    const rs = run(shrinks, structuredClone(m));
    expect(solvesDiffer({ report, ms: 0 }, rs, m, m).differs).toEqual(["rust collapses"]);
  });

  it("finds nothing missed in what PlaneGCS solves of the timing set, and each edit before it is solved", () => {
    for (const t of timingSet()) {
      if (t.beyond || t.fails || t.options || unknownsOf(t.model) > 120) continue;
      expect(misses(t.model)[0]!.error, `${t.name}, edited`).toBeGreaterThan(1e-3);
      expect(solver.solve(t.model).status, t.name).toBe("ok");
      expect(misses(t.model)[0]!.error, `${t.name}, solved`).toBeLessThan(1e-6);
    }
  });

  it("writes down a solver that moves a point it was told to hold", () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), "gate-")), "solves.jsonl");
    const still = { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "" } as const;
    const moves = { solve: (s: SketchModel) => ((s.points.find((p) => p.id === "p2")!.pos = [30, 2]), still) } as unknown as Required<SketchSolver>;
    const stays = { solve: () => still } as unknown as Required<SketchSolver>;
    new Beside(stays, moves, out, () => "here").solve(drawn(), { hold: ["p2"] });
    expect((JSON.parse(readFileSync(out, "utf8")) as { differs: string[] }).differs).toContain("rust lets go");
  });

  it("writes down a held arc whose radius changes, on either solver", () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), "gate-")), "solves.jsonl"), m = emptySketch();
    addArc(m, { pos: [0, 0] }, { pos: [5, 0] }, { pos: [0, 5] }, false, "a1");
    const report = { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "" } as const;
    const grows = { solve: (s: SketchModel) => (s.points.forEach((p) => (p.pos = [p.pos[0] * 1.6, p.pos[1] * 1.6])), report) } as unknown as Required<SketchSolver>;
    new Beside(grows, grows, out, () => "here").solve(m, { holdRadii: ["a1"] });
    expect((JSON.parse(readFileSync(out, "utf8")) as { differs: string[] }).differs).toEqual(["planegcs lets go", "rust lets go"]);
  });
});

describe("the crate that answers the sketch requests", () => {
  it("is at the ledger's pin, and built from the source at that commit with NuoCAD's patches (docs/solidcraft-porting-guide.md §13.4)", () => {
    const read = (f: string) => readFileSync(path.resolve(import.meta.dirname, "..", f), "utf8");
    const { pin } = JSON.parse(read("docs/solidcraft-port-ledger.json")) as { pin: string };
    expect(read("kernel/sketch/Cargo.toml")).toContain(`rev = "${pin}"`);
    // Without this cargo would build the commit as it is, without the patches, and the lock file would name it.
    expect(read("kernel/wasm-sketch/Cargo.toml")).toContain('solidcraft-sketch = { path = "../build/solidcraft/crates/sketch" }');
    expect(read("kernel/wasm-sketch/Cargo.lock")).not.toContain("git+");
  });
});
