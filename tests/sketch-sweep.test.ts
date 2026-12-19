// sketch.sweep (step L6 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; owner's decision 37):
// NuoCAD's own read-only command that drives one driving dimension of a 2D sketch through a range on a copy,
// continuing each sample from the previous sample's solved pose and refining the step near failing samples.
// Tested through PilotCadOps against hand-computed closed-form geometry for a four-bar linkage and an over-centre
// landing-gear retract, with explicit tolerances.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import type { SketchSweepParams, SketchSwept } from "../src/ops/commands/sketch.sweep.js";
import { validate } from "../src/ops/schema.js";
import { describeCommand } from "../src/runtime/commands.js";
import { extensionError, defineCommand } from "../src/ops/registry.js";
import { object } from "../src/ops/schema.js";
import { ok } from "../src/ops/errors.js";
import { DEFAULT_SWEEP_STEPS, MAX_SWEEP_REFINEMENTS, MAX_SWEEP_SOLVES } from "../src/sketch/sweep.js";
import { isAngle, MODEL_RANGE_MM, type SketchModel } from "../src/sketch/model.js";
import type { SketchSolver, SolveOptions, SolveReport } from "../src/sketch/solver.js";
import { kernel, meta, must, refused, solver } from "./support.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const POS_TOL_MM = 1e-6;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Closed-form circle-circle intersection: point at distance `r1` from `p1` and `r2` from `p2`, on `side` (+1 left of
 *  p1->p2, -1 right of p1->p2). Returns null when the triangle inequality fails. */
function circleIntersect(p1: readonly [number, number], r1: number, p2: readonly [number, number], r2: number, side: 1 | -1 = 1): [number, number] | null {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const s = Math.hypot(dx, dy);
  if (s === 0 || s > r1 + r2 + 1e-12 || s < Math.abs(r1 - r2) - 1e-12) return null;
  const a = (r1 * r1 - r2 * r2 + s * s) / (2 * s);
  const h2 = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(h2);
  const ex = dx / s, ey = dy / s;
  const nx = -ey, ny = ex;
  return [p1[0] + a * ex + side * h * nx, p1[1] + a * ey + side * h * ny];
}

function expectPointClose(got: readonly [number, number] | undefined, want: readonly [number, number], tol = POS_TOL_MM, label = ""): void {
  expect(got, label).toBeDefined();
  expect(Math.hypot(got![0] - want[0], got![1] - want[1]), `${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`).toBeLessThanOrEqual(tol);
}

/** Builds a planar four-bar linkage through PilotCadOps:
 *  - Ground pivots: O = origin (0, 0) and D = (d, 0) fixed
 *  - Crank O->P of length `r`, driven by `line_angle` at initial angle `initDeg`
 *  - Coupler P->Q of length `c`
 *  - Rocker D->Q of length `L`
 *  Returns the ops, sketch id, driving angle dimension id, and point ids for P and Q. */
function buildFourBar(
  { d, r, c, L, initDeg, finish = true }: { d: number; r: number; c: number; L: number; initDeg: number; finish?: boolean },
  customSolver: SketchSolver = solver,
) {
  const ops = new PilotCadOps(kernel, customSolver);
  const sk = must(ops.sketch.create({ plane: "XY", name: "FourBar" }, meta(ops, "four-bar sketch")));
  const rad = initDeg * DEG_TO_RAD;
  const p0: [number, number] = [r * Math.cos(rad), r * Math.sin(rad)];
  const q0 = circleIntersect(p0, c, [d, 0], L, 1)!;
  const crank = must(ops.sketch.line({ points: ["origin", p0], infer: false }, meta(ops, "crank")));
  const pId = crank.created!.points[0]!; // l1.end
  const coupler = must(ops.sketch.line({ points: [pId, q0], infer: false }, meta(ops, "coupler")));
  const qId = coupler.created!.points[0]!; // l2.end
  const rocker = must(ops.sketch.line({ points: [[d, 0], qId], infer: false }, meta(ops, "rocker")));
  const dId = rocker.created!.points[0]!; // l3.start
  must(ops.sketch.constraintFix({ entity: dId }, meta(ops, "fix ground pivot D")));
  must(ops.sketch.dimension({ entities: [crank.created!.curves[0]!], value: r }, meta(ops, "crank length")));
  must(ops.sketch.dimension({ entities: [coupler.created!.curves[0]!], value: c }, meta(ops, "coupler length")));
  must(ops.sketch.dimension({ entities: [rocker.created!.curves[0]!], value: L }, meta(ops, "rocker length")));
  const angleDim = must(ops.sketch.dimension({ entities: [crank.created!.curves[0]!], type: "angle", value: initDeg }, meta(ops, "crank angle")));
  if (finish) must(ops.sketch.finish({}, meta(ops, "finish four-bar")));
  return { ops, sketchId: sk.feature, dimId: angleDim.created!.dimensions[0]!, pId, qId, dId };
}

/** Builds a planar folding-drag-brace over-centre retract through PilotCadOps:
 *  - Airframe pivots: main trunnion O = origin (0, 0), brace mount A = (60, 0) fixed
 *  - Main gear leg O->B of length L1 = 80
 *  - Folding drag brace: upper link A->K (L2 = 50), lower link K->B (L3 = 50)
 *  - When driven by "leg": line_angle of leg O->B (exact collinear lock at beta = 90 deg, |AB| = 100 = L2 + L3).
 *  - When driven by "actuator": fixed actuator mount C = (100, 40), driving distance C->K = s
 *    (exact collinear lock at s = 70 mm where K = (30, 40) and B = (0, 80); over-centre for s > 70 mm up to
 *    s_max = sqrt((100 - 50/3)^2 + (40 - 10*sqrt(56)/3)^2) ≈ 84.6824 mm where O, K, B are collinear). */
function buildOverCentreRetract(mode: "leg" | "actuator") {
  const ops = new PilotCadOps(kernel, solver);
  const sk = must(ops.sketch.create({ plane: "XY", name: "Retract" }, meta(ops, "retract sketch")));
  // Start retracted: leg at beta = 40 deg (retracted toward +X), knee K on the folding (+cross) side of A->B.
  const b0: [number, number] = mode === "leg" ? [80 * Math.cos(40 * DEG_TO_RAD), 80 * Math.sin(40 * DEG_TO_RAD)] : [41.686709, 68.280438];
  const k0: [number, number] = mode === "leg" ? circleIntersect([60, 0], 50, b0, 50, -1)! : [85, 43.30127];
  const leg = must(ops.sketch.line({ points: ["origin", b0], infer: false }, meta(ops, "main leg")));
  const bId = leg.created!.points[0]!;
  const upper = must(ops.sketch.line({ points: [[60, 0], k0], infer: false }, meta(ops, "upper brace")));
  const aId = upper.created!.points[0]!;
  const kId = upper.created!.points[1]!;
  const lower = must(ops.sketch.line({ points: [kId, bId], infer: false }, meta(ops, "lower brace")));
  must(ops.sketch.constraintFix({ entity: aId }, meta(ops, "fix brace pivot A")));
  must(ops.sketch.dimension({ entities: [leg.created!.curves[0]!], value: 80 }, meta(ops, "leg length")));
  must(ops.sketch.dimension({ entities: [upper.created!.curves[0]!], value: 50 }, meta(ops, "upper brace length")));
  must(ops.sketch.dimension({ entities: [lower.created!.curves[0]!], value: 50 }, meta(ops, "lower brace length")));
  let dimId: string;
  if (mode === "leg") {
    const dim = must(ops.sketch.dimension({ entities: [leg.created!.curves[0]!], type: "angle", value: 40 }, meta(ops, "leg angle")));
    dimId = dim.created!.dimensions[0]!;
  } else {
    const cPt = must(ops.sketch.point({ point: [100, 40] }, meta(ops, "actuator pivot C")));
    const cId = cPt.created!.points[0]!;
    must(ops.sketch.constraintFix({ entity: cId }, meta(ops, "fix actuator pivot C")));
    const dim = must(ops.sketch.dimension({ entities: [cId, kId], value: 20 }, meta(ops, "actuator length")));
    dimId = dim.created!.dimensions[0]!;
  }
  must(ops.sketch.finish({}, meta(ops, "finish retract")));
  return { ops, sketchId: sk.feature, dimId, aId, bId, kId };
}

const sweep = (ops: PilotCadOps, params: SketchSweepParams): SketchSwept => must(ops.sketch.sweep(params));

describe("sketch.sweep: four-bar linkage fixture (closed-form geometry)", () => {
  // Value: protects=a non-Grashof four-bar (d=100, r=40, c=70, L=60) swept through 0..180 deg reports the exact
  // analytical limit arccos(-0.6625) ≈ 131.4904 deg via refinement, tracks the upper assembly branch across every
  // solved sample to 1e-6 mm, and validates against the published result schema; fails_when=the solver jumps branches,
  // fails to refine past the coarse step, or misreports solvable_ranges/stopped_at/first_failure; why_new=L6 fixture 1;
  // seam=PilotCadOps.read("sketch.sweep"), sweepSketch; no_claim=3D spatial linkages or body collisions.
  it("finds the exact kinematic limit and tracks the upper branch on a non-Grashof four-bar", () => {
    const { ops, sketchId, dimId, pId, qId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 30 });
    const exactLimit = Math.acos(-5300 / 8000) * RAD_TO_DEG; // 131.4904258... deg
    const refine = 1e-3;
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 180, step: 15, refine, points: [pId, qId] });

    expect(validate("sketch.sweep", REGISTRY.get("sketch.sweep")!.result, r)).toBeNull();
    expect(r.sketch).toBe(sketchId);
    expect(r.dimension).toBe(dimId);
    expect(r.unit).toBe("deg");
    expect(r.from).toBe(0);
    expect(r.to).toBe(180);
    expect(r.step).toBe(15);
    expect(r.refine).toBe(refine);
    expect(r.solved_all).toBe(false);
    expect(r.samples).toHaveLength(13); // 0, 15, ..., 180

    // Refined limit brackets the closed-form arccos(-0.6625) within `refine`.
    expect(r.stopped_at).not.toBeNull();
    expect(r.first_failure).not.toBeNull();
    expect(r.stopped_at!).toBeLessThanOrEqual(exactLimit + 1e-6);
    expect(r.first_failure!).toBeGreaterThanOrEqual(exactLimit - 1e-6);
    expect(r.first_failure! - r.stopped_at!).toBeLessThanOrEqual(refine);
    expect(Math.abs(r.stopped_at! - exactLimit)).toBeLessThanOrEqual(refine);
    expect(r.solvable_ranges).toHaveLength(1);
    expect(r.solvable_ranges[0]!.from).toBe(0);
    expect(r.solvable_ranges[0]!.to).toBe(r.stopped_at);

    // Refinement is explicitly reported.
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]).toMatchObject({ from: 120, to: 135, kind: "failure", solved: r.stopped_at, failed: r.first_failure });
    expect(r.refinements[0]!.subdivisions).toBeGreaterThan(0);
    expect(r.refinements[0]!.bracket).toBeLessThanOrEqual(refine);

    // Every solved sample stays on the upper branch and matches closed-form geometry.
    for (const s of r.samples) {
      if (s.value <= exactLimit) {
        expect(s.solved, `at ${s.value} deg`).toBe(true);
        const rad = s.value * DEG_TO_RAD;
        const pWant: [number, number] = [40 * Math.cos(rad), 40 * Math.sin(rad)];
        const qWant = circleIntersect(pWant, 70, [100, 0], 60, 1)!;
        expectPointClose(s.points?.[pId], pWant, POS_TOL_MM, `P at ${s.value}°`);
        expectPointClose(s.points?.[qId], qWant, POS_TOL_MM, `Q at ${s.value}°`);
      } else {
        expect(s.solved, `at ${s.value} deg`).toBe(false);
        expect(s.points).toBeUndefined();
      }
    }
  });

  // Value: protects=sweeping a full 0..360 deg turn across a dead zone reports both solvable sub-ranges
  // ([0, 131.49°] and [228.51°, 360°]) and refines both the exit failure and the re-entry boundary; fails_when=the
  // sweep stops after the first failure or misses samples just past the dead zone because a direct jump fails;
  // why_new=contract requires multiple solvable sub-ranges; seam=sweepSketch dead-zone re-entry walk.
  it("reports both solvable sub-ranges and refines re-entry across a dead zone over 0..360°", () => {
    const { ops, dimId, qId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 0 });
    const limit = Math.acos(-5300 / 8000) * RAD_TO_DEG; // 131.4904...
    const resume = 360 - limit; // 228.5096...
    const refine = 1e-2;
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 360, step: 15, refine, points: [qId] });

    expect(r.solved_all).toBe(false);
    expect(r.solvable_ranges).toHaveLength(2);
    expect(r.solvable_ranges[0]!.from).toBe(0);
    expect(Math.abs(r.solvable_ranges[0]!.to - limit)).toBeLessThanOrEqual(refine);
    expect(Math.abs(r.solvable_ranges[1]!.from - resume)).toBeLessThanOrEqual(refine);
    expect(r.solvable_ranges[1]!.to).toBe(360);
    expect(r.refinements.map((x) => x.kind)).toEqual(["failure", "entry"]);
    expect(r.refinements[1]!.bracket).toBeLessThanOrEqual(refine);
    // Samples at 240..360 must all be marked solved after backwards recovery from the re-entry.
    for (const s of r.samples) {
      if (s.value >= 240) expect(s.solved, `at ${s.value}°`).toBe(true);
    }
  });

  // Value: protects=a Grashof crank-rocker (d=80, r=20, c=60, L=50) solves cleanly over a full 360 deg turn with zero
  // failures and stays on the upper branch throughout; fails_when=continuation loses the branch across 180 or 360 deg;
  // why_new=verifies the solved_all=true path on a full mechanism; seam=sweepSketch.
  it("sweeps a Grashof crank-rocker through a full 360° turn on one branch", () => {
    const { ops, dimId, qId } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 });
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 360, steps: 24, points: [qId] });

    expect(r.solved_all).toBe(true);
    expect(r.first_failure).toBeNull();
    expect(r.stopped_at).toBeNull();
    expect(r.solvable_ranges).toEqual([{ from: 0, to: 360 }]);
    expect(r.refinements).toEqual([]);
    expect(r.samples).toHaveLength(25);
    for (const s of r.samples) {
      expect(s.solved).toBe(true);
      const rad = s.value * DEG_TO_RAD;
      const qWant = circleIntersect([20 * Math.cos(rad), 20 * Math.sin(rad)], 60, [80, 0], 50, 1)!;
      expectPointClose(s.points?.[qId], qWant, POS_TOL_MM, `Q at ${s.value}°`);
    }
  });

  // Value: protects=reverse sweeps (`from > to`) start from an unsolvable angle (180 deg), report first_failure=180
  // and stopped_at=null, refine entry into [131.49°, 0°], and preserve sweep order in solvable_ranges;
  // fails_when=reverse direction inverts signs or drops the entry refinement; why_new=reverse range support.
  it("supports reverse sweeps (`from > to`) starting outside the solvable range", () => {
    const { ops, dimId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 45 });
    const limit = Math.acos(-5300 / 8000) * RAD_TO_DEG;
    const refine = 1e-2;
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 180, to: 0, step: 15, refine });

    expect(r.solved_all).toBe(false);
    expect(r.first_failure).toBe(180);
    expect(r.stopped_at).toBeNull();
    expect(r.solvable_ranges).toHaveLength(1);
    expect(Math.abs(r.solvable_ranges[0]!.from - limit)).toBeLessThanOrEqual(refine);
    expect(r.solvable_ranges[0]!.to).toBe(0);
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]!.kind).toBe("entry");
    expect(r.refinements[0]!.bracket).toBeLessThanOrEqual(refine);
  });
});

describe("sketch.sweep: over-centre retract fixture (closed-form geometry)", () => {
  // Value: protects=a folding drag-brace retract driven by leg angle reaches its exact collinear toggle lock at
  // beta = 90 deg (|AB| = sqrt(60^2 + 80^2) = 100 = 50 + 50, knee K = (30, 40)), refines the lock boundary within
  // `refine` even when coarse steps straddle 90 deg, and fails past 90 deg; fails_when=planegcs stalls short of the
  // singular collinear lock or refinement does not close the bracket; why_new=L6 fixture 2 (leg-driven lock).
  it("reaches the exact 90° collinear lock on a leg-driven retract and refines the lock boundary", () => {
    const { ops, dimId, bId, kId } = buildOverCentreRetract("leg");
    const refine = 1e-3;
    // Coarse step 15 deg from 20 to 110 lands at 20, 35, 50, 65, 80, 95, 110 — straddling the 90 deg lock.
    const r = sweep(ops, { sketch: "Retract", dimension: dimId, from: 20, to: 110, step: 15, refine, points: [bId, kId] });

    expect(validate("sketch.sweep", REGISTRY.get("sketch.sweep")!.result, r)).toBeNull();
    expect(r.unit).toBe("deg");
    expect(r.solved_all).toBe(false);
    expect(r.stopped_at).not.toBeNull();
    expect(r.first_failure).not.toBeNull();
    expect(Math.abs(r.stopped_at! - 90)).toBeLessThanOrEqual(refine);
    expect(r.first_failure!).toBeGreaterThan(90);
    expect(r.first_failure! - r.stopped_at!).toBeLessThanOrEqual(refine);
    expect(r.solvable_ranges).toEqual([{ from: 20, to: r.stopped_at! }]);
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]).toMatchObject({ from: 80, to: 95, kind: "failure", solved: r.stopped_at, failed: r.first_failure });
    expect(r.refinements[0]!.bracket).toBeLessThanOrEqual(refine);

    // Direct check right at the exact singular lock beta = 90 deg: B = (0, 80), K = (30, 40) (collinear midpoint).
    const atLock = sweep(ops, { sketch: "Retract", dimension: dimId, from: 40, to: 90, steps: 10, points: [bId, kId] });
    expect(atLock.solved_all).toBe(true);
    const last = atLock.samples.at(-1)!;
    expectPointClose(last.points?.[bId], [0, 80], 1e-4, "B at lock");
    expectPointClose(last.points?.[kId], [30, 40], 1e-3, "K at lock");
  });

  // Value: protects=an actuator-driven folding drag brace (driving linear distance s = |CK|) passes cleanly through
  // its exact straight-line dead centre at s = 70 mm into the over-centre locked region (signed area of A-K-B flips
  // from positive through zero to negative) and hits its closed-form fold limit at s_max ≈ 84.6824 mm; fails_when=
  // sweeping a linear distance fails, crosses onto the wrong branch at s=70, or miscomputes s_max; why_new=L6
  // fixture 2 (over-centre travel through lock, linear dimension).
  it("drives an actuator-driven retract through its exact 70 mm lock into over-centre up to the closed-form fold limit", () => {
    const { ops, dimId, bId, kId } = buildOverCentreRetract("actuator");
    // Closed-form fold limit: |OK| = L1 - L3 = 30 => cos(alpha) = -13/15, K_max = (50/3, 10*sqrt(56)/3), s_max = |C - K_max|.
    const kMaxX = 50 / 3;
    const kMaxY = (10 * Math.sqrt(56)) / 3;
    const sMax = Math.hypot(100 - kMaxX, 40 - kMaxY); // 84.6824417... mm
    const refine = 1e-3;
    const r = sweep(ops, { sketch: "Retract", dimension: dimId, from: 20, to: 95, step: 5, refine, points: [bId, kId] });

    expect(validate("sketch.sweep", REGISTRY.get("sketch.sweep")!.result, r)).toBeNull();
    expect(r.unit).toBe("mm");
    expect(r.solved_all).toBe(false);
    expect(Math.abs(r.stopped_at! - sMax)).toBeLessThanOrEqual(refine);
    expect(r.first_failure!).toBeGreaterThanOrEqual(sMax - 1e-6);
    expect(r.first_failure! - r.stopped_at!).toBeLessThanOrEqual(refine);
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]).toMatchObject({ from: 80, to: 85, kind: "failure" });

    // Signed cross product (K - A) × (B - A) with A = (60, 0): positive retracted, zero at s=70, negative over-centre.
    const crossAt = (val: number) => {
      const s = r.samples.find((x) => Math.abs(x.value - val) < 1e-9)!;
      expect(s.solved, `s=${val}`).toBe(true);
      const K = s.points![kId]!;
      const B = s.points![bId]!;
      return (K[0] - 60) * B[1] - K[1] * (B[0] - 60);
    };
    expect(crossAt(40)).toBeGreaterThan(2000);
    expect(Math.abs(crossAt(70))).toBeLessThan(1e-4);
    expect(crossAt(75)).toBeLessThan(-500); // genuinely over-centre!
    expect(crossAt(80)).toBeLessThan(-1500);

    // At s = 70 mm (exact lock), B = (0, 80) and K = (30, 40).
    const lockSample = r.samples.find((x) => Math.abs(x.value - 70) < 1e-9)!;
    expectPointClose(lockSample.points?.[bId], [0, 80], POS_TOL_MM, "B at s=70 mm");
    expectPointClose(lockSample.points?.[kId], [30, 40], POS_TOL_MM, "K at s=70 mm");
  });
});

describe("sketch.sweep: step refinement recovery near a singularity", () => {
  // Value: protects=when a coarse step fails because the solver cannot converge across a large jump (as near a
  // singular over-centre lock), adaptive step halving walks through finer sub-steps to reach the coarse sample,
  // marks the sample solved, and records a `kind: "recovery"` refinement; fails_when=a coarse failure is immediately
  // reported as unsolvable without trying smaller continuation steps; why_new=plan open point limit 1 (finer step
  // before counting a failure).
  it("recovers from a coarse-step convergence failure via finer sub-steps and reports the recovery refinement", () => {
    // Wrap real PlanegcsSolver so any single solve that jumps the driven angle by > 5 deg fails to converge
    // (simulating a stiff/singular convergence radius), while smaller continuation steps solve normally.
    const maxSingleJumpRad = 5 * DEG_TO_RAD;
    const stiffSolver: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
        if (lineAngle && lineAngle.kind.kind === "line_angle") {
          const curveId = lineAngle.kind.curve;
          const target = lineAngle.kind.value;
          const l = model.curves.find((c) => c.id === curveId);
          if (l?.type === "line") {
            const s = model.points.find((p) => p.id === l.start)!.pos;
            const e = model.points.find((p) => p.id === l.end)!.pos;
            const prevAngle = Math.atan2(e[1] - s[1], e[0] - s[0]);
            let diff = Math.abs(target - prevAngle) % (2 * Math.PI);
            if (diff > Math.PI) diff = 2 * Math.PI - diff;
            if (diff > maxSingleJumpRad) {
              return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "stiff-planegcs" };
            }
          }
        }
        return solver.solve(model, options);
      },
    };

    const { ops, dimId, qId } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, stiffSolver);
    // Coarse step 15 deg > 5 deg jump limit: every coarse step fails first and must recover by subdividing!
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 45, step: 15, points: [qId] });

    expect(r.solved_all).toBe(true);
    expect(r.first_failure).toBeNull();
    expect(r.stopped_at).toBeNull();
    expect(r.solvable_ranges).toEqual([{ from: 0, to: 45 }]);
    expect(r.refinements).toHaveLength(3);
    for (const ref of r.refinements) {
      expect(ref.kind).toBe("recovery");
      expect(ref.failed).toBeNull();
      expect(ref.bracket).toBe(0);
      expect(ref.subdivisions).toBeGreaterThan(1);
    }
    for (const s of r.samples) {
      expect(s.solved).toBe(true);
      const rad = s.value * DEG_TO_RAD;
      const qWant = circleIntersect([20 * Math.cos(rad), 20 * Math.sin(rad)], 60, [80, 0], 50, 1)!;
      expectPointClose(s.points?.[qId], qWant, POS_TOL_MM, `Q at ${s.value}°`);
    }
  });
});

describe("sketch.sweep: read-only invariants, validation and own-command registration", () => {
  // Value: protects=sketch.sweep appends no log entry, leaves the sketch's solved positions and dimension value
  // untouched, works on both open and finished sketches (by name, step id, or default open), and is refused by
  // execute(); fails_when=sweep mutates sk.model in place or writes an entry; why_new=core read contract.
  it("writes no log entry, mutates no sketch, and works on open and finished sketches", () => {
    const { ops, sketchId, dimId, qId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 30, finish: false });
    const revBefore = ops.getState().revision;
    const headBefore = ops.getState().head;
    const inspectBefore = must(ops.sketch.inspect({}));

    // Default open sketch (sketch omitted): works!
    const rOpen = sweep(ops, { dimension: dimId, from: 0, to: 60, steps: 6, points: [qId, "l1.end"] });
    expect(rOpen.sketch).toBe(sketchId);
    expect(rOpen.solved_all).toBe(true);
    expect(rOpen.samples[0]!.points?.["l1.end"]).toBeDefined();
    expect(ops.getState().revision).toBe(revBefore);
    expect(ops.getState().head).toBe(headBefore);
    expect(must(ops.sketch.inspect({}))).toEqual(inspectBefore);

    // Finish sketch: works by step id and by name; omitting sketch when none is open is UnresolvedReference.
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const revFinished = ops.getState().revision;
    expect(sweep(ops, { sketch: sketchId, dimension: dimId, from: 30, to: 30 }).samples).toHaveLength(1);
    expect(sweep(ops, { sketch: "FourBar", dimension: dimId, from: 30, to: 30 }).step).toBe(0);
    expect(ops.getState().revision).toBe(revFinished);
    refused(ops.read("sketch.sweep", { dimension: dimId, from: 0, to: 10 }), "UnresolvedReference");
    refused(ops.execute("sketch.sweep", { sketch: sketchId, dimension: dimId, from: 0, to: 10 }, meta(ops, "not a mutation")), "BadParams");
  });

  // Value: protects=every invalid parameter combination is refused as BadParams at the offending JSON pointer
  // (unknown dimension, geometric constraint, driven dimension, both step and steps, out-of-range value, too many
  // samples, unknown point); fails_when=a check is missing or throws instead of returning a typed refusal.
  it("refuses invalid dimensions, ranges, step options and point references with BadParams", () => {
    const { ops, sketchId, dimId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 30, finish: false });
    // Add a driven (reference) dimension on the crank-to-rocker distance so we can test rejecting driven dims.
    const driven = must(ops.sketch.dimension({ entities: ["l1.end", "l3.start"], driven: true }, meta(ops, "driven dist")));
    const drivenId = driven.created!.dimensions[0]!;
    // k1 is the Fix constraint (non-dimension).
    const fixId = must(ops.sketch.inspect({})).constraints.find((c) => c.name === "Fix")!.id;
    // Length dimension (strictly positive linear).
    const lenId = must(ops.sketch.inspect({})).constraints.find((c) => c.name === "Length")!.id;

    expect(refused(ops.read("sketch.sweep", { sketch: "Nope", dimension: dimId, from: 0, to: 10 }), "UnresolvedReference").context["candidates"]).toContain("FourBar");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: "k999", from: 0, to: 10 }), "BadParams").context["pointer"]).toBe("/dimension");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: fixId, from: 0, to: 10 }), "BadParams").context["pointer"]).toBe("/dimension");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: drivenId, from: 0, to: 10 }), "BadParams").context["pointer"]).toBe("/dimension");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: dimId, from: 0, to: 10, step: 1, steps: 10 }), "BadParams").context["pointer"]).toBe("/steps");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: dimId, from: 0, to: 100, step: 0.001 }), "BadParams").context["pointer"]).toBe("/step");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: lenId, from: 0, to: 50 }), "BadParams").context["pointer"]).toBe("/from");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: lenId, from: 10, to: -5 }), "BadParams").context["pointer"]).toBe("/to");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: dimId, from: 0, to: 5000 }), "BadParams").context["pointer"]).toBe("/to");
    expect(refused(ops.read("sketch.sweep", { sketch: sketchId, dimension: dimId, from: 0, to: 10, points: ["l1.end", "no_point"] }), "BadParams").context["pointer"]).toBe("/points/1");
  });

  // Value: protects=sketch.sweep follows the NuoCAD own-command convention: marked `own: true` in the registry,
  // absent from upstream's extracted command list and overlay, listed in port-docs-allowlist.txt, described with
  // its params/result schemas, and explicitly states it does not detect bodies colliding; fails_when=upstream adds
  // sketch.sweep, the collision disclaimer is dropped, or describeCommand stops serving it.
  it("is registered as NuoCAD's own read and states it does not detect bodies colliding", () => {
    const def = REGISTRY.get("sketch.sweep")!;
    expect(def.own).toBe(true);
    expect(def.effects).toBe("read-only");
    expect(def.summary.toLowerCase()).toContain("does not detect bodies colliding");

    const overlay = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, unknown> };
    const upstream = fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8");
    const allowed = fs.readFileSync(path.join(ROOT, "scripts/port-docs-allowlist.txt"), "utf8").split("\n").map((l) => l.split(" ")[0]);
    expect(overlay.entries["sketch.sweep"]).toBeUndefined();
    expect(upstream).not.toContain('"sketch.sweep"');
    expect(allowed).toContain("sketch.sweep");

    const desc = must(describeCommand("sketch.sweep"));
    expect(desc.registered).toBe(true);
    expect(desc.effects).toBe("read-only");
    expect(desc.summary).toBe(def.summary);
    expect(desc.params).toMatchObject({ type: "object", additionalProperties: false });
    expect(desc.result).toMatchObject({ type: "object", additionalProperties: false });

    // Extensions may not set `own: true` (reserved for NuoCAD's own commands).
    const ext = {
      id: "test.ext.own",
      version: "1.0.0",
      commands: [defineCommand({ id: "test.ext.own/probe", own: true, effects: "read-only", summary: "bad", params: object({}), result: object({}), read: () => ok({}) })],
    };
    expect(extensionError(ext)).toContain("own is NuoCAD's own");
  });

  // Value: protects=review-found edge cases: (1) step larger than span keeps [from, to] (never drops `from`), and
  // step > MAX_SWEEP_STEP is refused; (2) hitting MAX_SWEEP_REFINEMENTS keeps `failed` strictly ahead of `solved`
  // (`bracket > 0`); (3) angle approach wraps mod 360° so sweeping from 240..360° on a 30° four-bar avoids the dead
  // zone; (4) unknown `/dimension` lists at most 5 candidates; fails_when=any of these four regressions recurs.
  it("handles huge steps, refinement budget exhaustion, wrapped angle approaches, and capped candidate lists", () => {
    // 1. Huge step >= span emits [from, to]; step > 1e9 is refused; from === to still validates step/steps.
    const { ops, dimId, qId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 30 });
    expect(refused(ops.read("sketch.sweep", { sketch: "FourBar", dimension: dimId, from: 30, to: 30, step: -1 }), "BadParams").context["pointer"]).toBe("/step");
    expect(refused(ops.read("sketch.sweep", { sketch: "FourBar", dimension: dimId, from: 30, to: 30, steps: 0 }), "BadParams").context["pointer"]).toBe("/steps");
    expect(refused(ops.read("sketch.sweep", { sketch: "FourBar", dimension: dimId, from: 0, to: 10, step: 1e308 }), "BadParams").context["pointer"]).toBe("/step");
    const bigStep = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 60, step: 1e9 });
    expect(bigStep.samples.map((s) => s.value)).toEqual([0, 60]);
    expect(bigStep.solvable_ranges).toEqual([{ from: 0, to: 60 }]);

    // 2. Angle approach wraps mod 360°: built at 30°, sweeping from 240° to 360° approaches via 390° -> 240°
    //    (avoiding the dead zone at 131.49°) and solves from sample 0 on the upper branch!
    const wrapped = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 240, to: 360, step: 20, points: [qId] });
    expect(wrapped.solved_all).toBe(true);
    expect(wrapped.samples[0]!.value).toBe(240);
    expect(wrapped.samples[0]!.solved).toBe(true);
    const p240: [number, number] = [40 * Math.cos(240 * DEG_TO_RAD), 40 * Math.sin(240 * DEG_TO_RAD)];
    expectPointClose(wrapped.samples[0]!.points?.[qId], circleIntersect(p240, 70, [100, 0], 60, 1)!, POS_TOL_MM, "Q at 240° via wrapped approach");

    // 3. Stiff solver hitting MAX_SWEEP_REFINEMENTS (span = 100°, max single jump = 2°): `failed` must stay
    //    strictly ahead of `solved` with `bracket > 0` (never stale `failed <= solved`).
    const stiff2: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
        if (lineAngle && lineAngle.kind.kind === "line_angle") {
          const curveId = lineAngle.kind.curve;
          const target = lineAngle.kind.value;
          const l = model.curves.find((c) => c.id === curveId);
          if (l?.type === "line") {
            const s = model.points.find((p) => p.id === l.start)!.pos;
            const e = model.points.find((p) => p.id === l.end)!.pos;
            const prev = Math.atan2(e[1] - s[1], e[0] - s[0]);
            let diff = Math.abs(target - prev) % (2 * Math.PI);
            if (diff > Math.PI) diff = 2 * Math.PI - diff;
            if (diff > 2 * DEG_TO_RAD) return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "stiff-2" };
          }
        }
        return solver.solve(model, options);
      },
    };
    const { ops: stiffOps, dimId: stiffDim } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, stiff2);
    const exhausted = sweep(stiffOps, { sketch: "FourBar", dimension: stiffDim, from: 0, to: 100, steps: 1, refine: 1e-4 });
    expect(exhausted.solved_all).toBe(false);
    expect(exhausted.refinements[0]!.subdivisions).toBe(MAX_SWEEP_REFINEMENTS);
    expect(exhausted.first_failure!).toBeGreaterThan(exhausted.stopped_at!);
    expect(exhausted.refinements[0]!.bracket).toBeGreaterThan(0);

    // 4. Driving dimension candidate list in `/dimension` BadParams is capped at 5.
    const manyOps = new PilotCadOps(kernel, solver);
    must(manyOps.sketch.create({ plane: "XY", name: "Many" }, meta(manyOps, "sketch with 7 dims")));
    for (let i = 0; i < 7; i++) {
      const l = must(manyOps.sketch.line({ points: [[i * 20, 0], [i * 20 + 10, 0]], infer: false }, meta(manyOps, `line ${i}`)));
      must(manyOps.sketch.dimension({ entities: [l.created!.curves[0]!], value: 10 }, meta(manyOps, `len ${i}`)));
    }
    const badDim = refused(manyOps.read("sketch.sweep", { dimension: "k999", from: 5, to: 15 }), "BadParams");
    expect(badDim.context["expected"]).toContain("… 2 more");
  });
});

describe("sketch.sweep: offset_distance, backwards branch recovery and solver fault guards", () => {
  // Value: protects=sweeping an `offset_distance` dimension keeps `m.offsets[idx].distance` synced with preserved sign,
  // refines the inward collapse limit (5 mm on a 20x10 rectangle), appends the final `to` sample when `span` is not
  // divisible by `step`, and defaults to `DEFAULT_SWEEP_STEPS` when neither `step` nor `steps` is given;
  // fails_when=offset_distance updates only the constraint without syncing `m.offsets`, flips offset side, or drops `to`;
  // why_new=covers `setDimensionValue` offset_distance branch, non-divisible `step`, and default `steps`; seam=none.
  it("sweeps an offset_distance dimension up to inward collapse, handles non-divisible steps and default step count", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "OffsetBox" }, meta(ops, "offset sketch")));
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "20x10 rect")));
    const [l1, l2] = rect.created!.curves;
    must(ops.sketch.constraintFix({ entity: `${l1}.start` }, meta(ops, "fix origin corner")));
    must(ops.sketch.dimension({ entities: [l1!], value: 20 }, meta(ops, "width 20")));
    must(ops.sketch.dimension({ entities: [l2!], value: 10 }, meta(ops, "height 10")));
    const off = must(ops.sketch.offset({ curves: [l1!], distance: 2, side: [10, 5] }, meta(ops, "inward offset 2 mm")));
    const offsetDimId = must(ops.sketch.inspect({})).constraints.find((c) => c.name === "Offset")!.id;
    const cornerRef = `${off.created!.curves[0]!}.start`;
    must(ops.sketch.finish({}, meta(ops, "finish offset sketch")));
    const inspectBefore = must(ops.sketch.inspect({ sketch: "OffsetBox" }));

    // Non-divisible step 2.5 over 1..7 -> grid [1, 3.5, 6, 7]; inward offset of 20x10 rectangle collapses at 5 mm.
    const refine = 1e-2;
    const r = sweep(ops, { sketch: "OffsetBox", dimension: offsetDimId, from: 1, to: 7, step: 2.5, refine, points: [cornerRef] });
    expect(validate("sketch.sweep", REGISTRY.get("sketch.sweep")!.result, r)).toBeNull();
    expect(r.unit).toBe("mm");
    expect(r.samples.map((s) => s.value)).toEqual([1, 3.5, 6, 7]);
    expect(r.solved_all).toBe(false);
    expect(r.samples[0]!.solved).toBe(true);
    expect(r.samples[1]!.solved).toBe(true);
    expect(r.samples[2]!.solved).toBe(false);
    expect(r.samples[3]!.solved).toBe(false);
    expect(Math.abs(r.stopped_at! - 5)).toBeLessThanOrEqual(refine);
    expect(r.first_failure!).toBeGreaterThanOrEqual(5 - 1e-6);
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]!.kind).toBe("failure");

    // Verify inward corner actually moved inward from 1 mm inset to 3.5 mm inset (sign preserved).
    const pAt1 = r.samples[0]!.points![cornerRef]!;
    const pAt35 = r.samples[1]!.points![cornerRef]!;
    expect(Math.min(pAt1[0], 20 - pAt1[0])).toBeCloseTo(1, 5);
    expect(Math.min(pAt1[1], 10 - pAt1[1])).toBeCloseTo(1, 5);
    expect(Math.min(pAt35[0], 20 - pAt35[0])).toBeCloseTo(3.5, 5);
    expect(Math.min(pAt35[1], 10 - pAt35[1])).toBeCloseTo(3.5, 5);

    // Omitting both `step` and `steps` uses DEFAULT_SWEEP_STEPS (36 intervals -> 37 samples).
    const defRun = sweep(ops, { sketch: "OffsetBox", dimension: offsetDimId, from: 1, to: 4 });
    expect(defRun.solved_all).toBe(true);
    expect(defRun.samples).toHaveLength(DEFAULT_SWEEP_STEPS + 1);
    expect(must(ops.sketch.inspect({ sketch: "OffsetBox" }))).toEqual(inspectBefore);
  });

  // Value: protects=backwards recovery adjacent to `lastSolvedIdx` merges `solvable_ranges` and splices out the
  // obsolete `"failure"` refinement when `sameBranch` holds, but refuses to merge and emits `"entry"` when resuming
  // lands on the opposite assembly branch; fails_when=transient forward failure stays fragmented or a branch jump is
  // silently merged into one continuous range; why_new=exercises `sameBranch` and lines 546-568 (previously uncovered);
  // seam=none.
  it("merges backwards recovery on the same branch and separates it on a branch flip", () => {
    const readAngles = (model: SketchModel): { prevDeg: number; targetDeg: number } | null => {
      const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
      if (!lineAngle || lineAngle.kind.kind !== "line_angle") return null;
      const curveId = lineAngle.kind.curve;
      const l = model.curves.find((c) => c.id === curveId);
      if (l?.type !== "line") return null;
      const s = model.points.find((p) => p.id === l.start)!.pos;
      const e = model.points.find((p) => p.id === l.end)!.pos;
      return { prevDeg: Math.atan2(e[1] - s[1], e[0] - s[0]) * RAD_TO_DEG, targetDeg: lineAngle.kind.value * RAD_TO_DEG };
    };

    const makeDirectionalSolver = (flipOnResume: boolean): SketchSolver => ({
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        const ang = readAngles(model);
        if (ang) {
          // Block forward motion into (25, 35] so coarse sample 30° fails going forward, while 60° solves and walking
          // backwards from 60° through 30° to 0° succeeds.
          if (ang.prevDeg < ang.targetDeg - 1e-6 && ang.targetDeg > 25 && ang.targetDeg <= 35) {
            return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "directional-trap" };
          }
          if (flipOnResume && ang.targetDeg >= 55) {
            // Seed coupler-rocker joint Q on the lower branch (-Y) before solving at 60° so recovery lands flipped.
            const qPt = model.points.find((p) => p.id === "l2.end");
            if (qPt && qPt.pos[1] > 0) qPt.pos = [qPt.pos[0], -qPt.pos[1]];
          }
        }
        return solver.solve(model, options);
      },
    });

    // Case A: Same assembly branch -> merges ranges, splices obsolete failure refinement, solved_all becomes true.
    const same = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, makeDirectionalSolver(false));
    const rSame = sweep(same.ops, { sketch: "FourBar", dimension: same.dimId, from: 0, to: 60, step: 30, refine: 1e-2, points: [same.qId] });
    expect(rSame.solved_all).toBe(true);
    expect(rSame.first_failure).toBeNull();
    expect(rSame.stopped_at).toBeNull();
    expect(rSame.solvable_ranges).toEqual([{ from: 0, to: 60 }]);
    expect(rSame.samples.every((s) => s.solved)).toBe(true);
    expect(rSame.refinements).toHaveLength(1);
    expect(rSame.refinements[0]).toMatchObject({ from: 0, to: 60, kind: "recovery", solved: 60, failed: null, bracket: 0 });

    // Case B: Opposite assembly branch -> does NOT merge ranges; keeps both failure and entry refinements.
    const flipped = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, makeDirectionalSolver(true));
    const rFlip = sweep(flipped.ops, { sketch: "FourBar", dimension: flipped.dimId, from: 0, to: 60, step: 30, refine: 1e-2, points: [flipped.qId] });
    expect(rFlip.solved_all).toBe(false);
    expect(rFlip.solvable_ranges).toHaveLength(2);
    expect(rFlip.refinements.map((x) => x.kind)).toEqual(["failure", "entry"]);
    // Sample at 60° landed on the lower branch (-Y), confirming the branch jump was detected.
    expect(rFlip.samples[2]!.points![flipped.qId]![1]).toBeLessThan(0);
  });

  // Value: protects=when sample 0 fails initially and a later coarse sample walks backwards all the way to `grid[0]`,
  // `samples[0]` is rewritten as solved, `first_failure`/`stopped_at` reset to null, `solved_all` becomes true, and a
  // `"recovery"` refinement is recorded; fails_when=sample 0 stays failed after full backwards recovery;
  // why_new=exercises `recoveredAll` branch (lines 539-545, previously uncovered); seam=none.
  it("recovers sample 0 via backwards continuation and clears the initial failure", () => {
    let sweepActive = false;
    const sample0Trap: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        if (sweepActive) {
          const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
          if (lineAngle && lineAngle.kind.kind === "line_angle") {
            const curveId = lineAngle.kind.curve;
            const l = model.curves.find((c) => c.id === curveId);
            if (l?.type === "line") {
              const s = model.points.find((p) => p.id === l.start)!.pos;
              const e = model.points.find((p) => p.id === l.end)!.pos;
              const prevDeg = Math.atan2(e[1] - s[1], e[0] - s[0]) * RAD_TO_DEG;
              const targetDeg = lineAngle.kind.value * RAD_TO_DEG;
              // Fail at 0° when seeded from near 0°, but succeed when approached backwards from > 5°.
              if (Math.abs(targetDeg) < 1e-6 && prevDeg <= 5) {
                return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "sample0-trap" };
              }
            }
          }
        }
        return solver.solve(model, options);
      },
    };

    const { ops, dimId, qId } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, sample0Trap);
    sweepActive = true;
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 30, step: 30, refine: 1e-2, points: [qId] });
    expect(r.solved_all).toBe(true);
    expect(r.first_failure).toBeNull();
    expect(r.stopped_at).toBeNull();
    expect(r.solvable_ranges).toEqual([{ from: 0, to: 30 }]);
    expect(r.samples).toHaveLength(2);
    expect(r.samples[0]!.solved).toBe(true);
    expect(r.samples[1]!.solved).toBe(true);
    expect(r.refinements).toHaveLength(1);
    expect(r.refinements[0]).toMatchObject({ from: 0, to: 30, kind: "recovery", solved: 0, failed: null, bracket: 0 });
  });

  // Value: protects=`modelInRange` rejects solved poses whose coordinates escape `MODEL_RANGE_MM` or turn non-finite,
  // and `sketch.sweep` catches solver exceptions as typed `KernelFailed` refusals without mutating the document;
  // fails_when=corrupted coordinates pass as solved or a solver crash escapes as an uncaught throw;
  // why_new=exercises `modelInRange` false path and `sketch.sweep`'s `catch -> kernelFailed`; seam=none.
  it("rejects out-of-range solver poses via modelInRange and turns solver throws into KernelFailed", () => {
    let mode: "normal" | "explode" | "throw" = "normal";
    const faultySolver: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        if (mode === "throw") throw new Error("simulated solver crash");
        const rep = solver.solve(model, options);
        if (mode === "explode" && rep.status === "ok") {
          const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
          if (lineAngle && lineAngle.kind.kind === "line_angle" && lineAngle.kind.value * RAD_TO_DEG >= 25) {
            model.points[0]!.pos = [MODEL_RANGE_MM * 2, 0];
          }
        }
        return rep;
      },
    };

    const { ops, dimId } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, faultySolver);
    const revBefore = ops.getState().revision;

    // 1. Out-of-range point coordinate reported with status:"ok" is treated as unsolved.
    mode = "explode";
    const r = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 0, to: 30, step: 10, refine: 1e-2 });
    expect(r.solved_all).toBe(false);
    expect(r.samples.map((s) => s.solved)).toEqual([true, true, true, false]);
    expect(Math.abs(r.stopped_at! - 25)).toBeLessThanOrEqual(1e-2);

    // 2. Solver throwing an exception is returned as typed KernelFailed without changing revision.
    mode = "throw";
    const err = refused(ops.sketch.sweep({ sketch: "FourBar", dimension: dimId, from: 0, to: 30, step: 10 }), "KernelFailed");
    expect(err.what).toContain("simulated solver crash");
    expect(ops.getState().revision).toBe(revBefore);
  });

  // Value: protects=all-unsolvable dead-zone and single-point sweeps return empty solvable_ranges, null stopped_at,
  // first_failure=from, and no refinements; distance dimensions allow from=0; empty-dimension sketches report "has none";
  // refine and combined samples*points bounds return BadParams; fails_when=any of these boundary contracts regresses;
  // why_new=covers all-failing sweep, non-positive distance bound, empty sketch, refine bounds, and payload cap; seam=none.
  it("handles all-unsolvable sweeps, zero distance bounds, empty sketches, refine limits, and combined point-reading caps", () => {
    const { ops, dimId, qId } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: 30 });

    const dead = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 150, to: 210, step: 15 });
    expect(validate("sketch.sweep", REGISTRY.get("sketch.sweep")!.result, dead)).toBeNull();
    expect(dead.solved_all).toBe(false);
    expect(dead.solvable_ranges).toEqual([]);
    expect(dead.stopped_at).toBeNull();
    expect(dead.first_failure).toBe(150);
    expect(dead.refinements).toEqual([]);
    expect(dead.samples.every((s) => !s.solved && s.dof === undefined)).toBe(true);

    const single = sweep(ops, { sketch: "FourBar", dimension: dimId, from: 180, to: 180 });
    expect(single.solved_all).toBe(false);
    expect(single.solvable_ranges).toEqual([]);
    expect(single.stopped_at).toBeNull();
    expect(single.first_failure).toBe(180);
    expect(single.step).toBe(0);

    // Combined samples * points cap: 1001 samples * 60 points = 60,060 > 50,000 -> BadParams at /points.
    const tooManyReadings = refused(
      ops.read("sketch.sweep", { sketch: "FourBar", dimension: dimId, from: 0, to: 60, steps: 1000, points: Array.from({ length: 60 }, () => qId) }),
      "BadParams",
    );
    expect(tooManyReadings.context["pointer"]).toBe("/points");

    // Empty driving-dimension sketch, from=0 on distance dimension, and refine outside [1e-6, 1000].
    const eOps = new PilotCadOps(kernel, solver);
    must(eOps.sketch.create({ plane: "XY", name: "Empty" }, meta(eOps, "empty sketch")));
    const noDims = refused(eOps.read("sketch.sweep", { dimension: "k1", from: 0, to: 10 }), "BadParams");
    expect(noDims.context["pointer"]).toBe("/dimension");
    expect(noDims.context["expected"]).toContain("has none");

    const pt = must(eOps.sketch.point({ point: [10, 0] }, meta(eOps, "free point")));
    const dist = must(eOps.sketch.dimension({ entities: ["origin", pt.created!.points[0]!], value: 10 }, meta(eOps, "distance")));
    const dId = dist.created!.dimensions[0]!;
    const distSweep = sweep(eOps, { dimension: dId, from: 0, to: 10, steps: 2 });
    expect(distSweep.samples[0]!.value).toBe(0);
    expect(distSweep.solved_all).toBe(true);
    expect(refused(eOps.read("sketch.sweep", { dimension: dId, from: 1, to: 10, refine: 1e-7 }), "BadParams").context["pointer"]).toBe("/refine");
    expect(refused(eOps.read("sketch.sweep", { dimension: dId, from: 1, to: 10, refine: 1001 }), "BadParams").context["pointer"]).toBe("/refine");
  });

  // Value: protects=complementary-arc angle approach when shorter <=180° arc hits a dead zone, off-origin translation
  // invariance in sameBranch, and global MAX_SWEEP_SOLVES budget cap across repeated refinement transitions;
  // fails_when=263°-arc linkage approaches into dead zone, off-origin branch flip falsely merges, or stiff sweep exceeds budget;
  // why_new=exercises Red Team & security specialist findings (complementary approach, off-origin sameBranch, global solve cap); seam=none.
  it("falls back to complementary angle approach, keeps off-origin sameBranch invariant, and caps total solver calls", () => {
    // 1. Complementary angle approach: non-Grashof four-bar solvable on [-131.49°, +131.49°] (263° contiguous arc).
    //    Built at -110° on the upper branch; sweeping from +110° to -110° wraps the shorter arc (+220° -> -140°) into
    //    the dead zone at 228.51°, so approach must fall back to the complementary arc (-110° -> 0° -> +110°).
    const { ops: arcOps, dimId: arcDim, qId: arcQ } = buildFourBar({ d: 100, r: 40, c: 70, L: 60, initDeg: -110 });
    const arcSweep = sweep(arcOps, { sketch: "FourBar", dimension: arcDim, from: 110, to: -110, step: 20, points: [arcQ] });
    expect(arcSweep.solved_all).toBe(true);
    const p110: [number, number] = [40 * Math.cos(110 * DEG_TO_RAD), 40 * Math.sin(110 * DEG_TO_RAD)];
    expectPointClose(arcSweep.samples[0]!.points?.[arcQ], circleIntersect(p110, 70, [100, 0], 60, 1)!, POS_TOL_MM, "Q at +110° via complementary approach");

    // 2. Off-origin sameBranch: a 40 mm four-bar translated to (2000, -200) must still detect an elbow flip (~30 mm)
    //    rather than inflating tolerance from distance-to-origin (~20 mm).
    const dx = 2000;
    const dy = -200;
    const flipOffOriginSolver: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
        if (lineAngle && lineAngle.kind.kind === "line_angle") {
          const curveId = lineAngle.kind.curve;
          const l = model.curves.find((c) => c.id === curveId);
          if (l?.type === "line") {
            const s = model.points.find((p) => p.id === l.start)!.pos;
            const e = model.points.find((p) => p.id === l.end)!.pos;
            const prevDeg = Math.atan2(e[1] - s[1], e[0] - s[0]) * RAD_TO_DEG;
            const targetDeg = lineAngle.kind.value * RAD_TO_DEG;
            if (prevDeg < targetDeg - 1e-6 && targetDeg > 25 && targetDeg <= 35) {
              return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "directional-trap" };
            }
            if (targetDeg >= 55) {
              const qPt = model.points.find((p) => p.id === "l2.end");
              if (qPt && qPt.pos[1] > dy) qPt.pos = [qPt.pos[0], 2 * dy - qPt.pos[1]];
            }
          }
        }
        return solver.solve(model, options);
      },
    };
    const offOps = new PilotCadOps(kernel, flipOffOriginSolver);
    must(offOps.sketch.create({ plane: "XY", name: "OffOrigin" }, meta(offOps, "off-origin four-bar")));
    const oA: [number, number] = [dx, dy];
    const oP: [number, number] = [dx + 10, dy];
    const oB: [number, number] = [dx + 40, dy];
    const oQ = circleIntersect(oP, 30, oB, 25, 1)!;
    const oCrank = must(offOps.sketch.line({ points: [oA, oP], infer: false }, meta(offOps, "crank")));
    const oAId = oCrank.created!.points[0]!;
    const oPId = oCrank.created!.points[1]!;
    const oCoupler = must(offOps.sketch.line({ points: [oPId, oQ], infer: false }, meta(offOps, "coupler")));
    const oQId = oCoupler.created!.points[0]!;
    const oRocker = must(offOps.sketch.line({ points: [oB, oQId], infer: false }, meta(offOps, "rocker")));
    const oBId = oRocker.created!.points[0]!;
    must(offOps.sketch.constraintFix({ entity: oAId }, meta(offOps, "fix A")));
    must(offOps.sketch.constraintFix({ entity: oBId }, meta(offOps, "fix B")));
    must(offOps.sketch.dimension({ entities: [oCrank.created!.curves[0]!], value: 10 }, meta(offOps, "r=10")));
    must(offOps.sketch.dimension({ entities: [oCoupler.created!.curves[0]!], value: 30 }, meta(offOps, "c=30")));
    must(offOps.sketch.dimension({ entities: [oRocker.created!.curves[0]!], value: 25 }, meta(offOps, "L=25")));
    const oDim = must(offOps.sketch.dimension({ entities: [oCrank.created!.curves[0]!], value: 0, type: "angle" }, meta(offOps, "theta"))).created!.dimensions[0]!;
    must(offOps.sketch.finish({}, meta(offOps, "finish off-origin")));
    const offRes = sweep(offOps, { sketch: "OffOrigin", dimension: oDim, from: 0, to: 60, step: 30, refine: 1e-2, points: [oQId] });
    expect(offRes.solved_all).toBe(false);
    expect(offRes.solvable_ranges).toHaveLength(2);
    expect(offRes.refinements.map((x) => x.kind)).toEqual(["failure", "entry"]);
    expect(offRes.samples[2]!.points![oQId]![1]).toBeLessThan(dy);

    // 3. Global solve budget cap: stiff solver requiring tiny sub-steps over 1999 coarse steps hits MAX_SWEEP_SOLVES
    //    and fails explicitly with KernelFailed instead of silently fabricating kinematic locks.
    let calls = 0;
    const stiffCountingSolver: SketchSolver = {
      solve(model: SketchModel, options?: SolveOptions): SolveReport {
        calls++;
        const lineAngle = model.constraints.find((c) => !c.driven && isAngle(c.kind));
        if (lineAngle && lineAngle.kind.kind === "line_angle") {
          const curveId = lineAngle.kind.curve;
          const l = model.curves.find((c) => c.id === curveId);
          if (l?.type === "line") {
            const s = model.points.find((p) => p.id === l.start)!.pos;
            const e = model.points.find((p) => p.id === l.end)!.pos;
            const prevDeg = Math.atan2(e[1] - s[1], e[0] - s[0]) * RAD_TO_DEG;
            const targetDeg = lineAngle.kind.value * RAD_TO_DEG;
            let delta = Math.abs(targetDeg - prevDeg) % 360;
            if (delta > 180) delta = 360 - delta;
            if (delta > 0.5) {
              return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "stiff-budget" };
            }
          }
        }
        return solver.solve(model, options);
      },
    };
    const { ops: capOps, dimId: capDim } = buildFourBar({ d: 80, r: 20, c: 60, L: 50, initDeg: 0 }, stiffCountingSolver);
    calls = 0;
    const budgetErr = refused(capOps.sketch.sweep({ sketch: "FourBar", dimension: capDim, from: 0, to: 3600, steps: 1999, refine: 1e-6 }), "KernelFailed");
    expect(budgetErr.what).toContain(`${MAX_SWEEP_SOLVES}-solve budget`);
    expect(calls).toBe(MAX_SWEEP_SOLVES);
  });
});
