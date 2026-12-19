// Sketch dimension sweep (step L6 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; owner's decision 37):
// drives one driving dimension of a 2D sketch through a range on a copy, starting each sample from the previous
// sample's solution so a linkage stays on one assembly branch, and refining the step near failures (where a linkage is
// singular, such as an over-centre lock, and planegcs converges worst). Pure sketch logic: mutates nothing on the
// caller's SketchModel and loads no WASM.

import { MIN_LENGTH_MM, type Vec2 } from "../kernel/types.js";
import { isAngle, isDimension, MODEL_RANGE_MM, radiusInRange, resolvePoint, type DimensionKind, type SketchModel } from "./model.js";
import type { Solve, SolveReport } from "./solver.js";

/** Default interval count when neither `step` nor `steps` is given. */
export const DEFAULT_SWEEP_STEPS = 36;
/** Default refinement bracket tolerance, in the swept dimension's unit (deg or mm). */
export const DEFAULT_SWEEP_REFINE = 1e-3;
/** Finest and coarsest `refine` tolerance accepted (deg or mm). */
export const MIN_SWEEP_REFINE = 1e-6;
export const MAX_SWEEP_REFINE = 1e3;
/** Largest `step` accepted, in the dimension's unit (matches upstream joint.sweep's MAX_STEP). */
export const MAX_SWEEP_STEP = 1e9;
/** Most coarse samples one sweep takes (including both ends). */
export const MAX_SWEEP_SAMPLES = 2000;
/** Most refinement solves per transition (matches upstream joint.sweep's MAX_BISECTIONS). */
export const MAX_SWEEP_REFINEMENTS = 64;
/** Most total solver calls across approach, coarse samples, and refinements in one sweep. */
export const MAX_SWEEP_SOLVES = 8000;
/** Most total sample × point position entries returned by one sweep. */
export const MAX_SWEEP_POINT_READINGS = 50_000;
/** Largest magnitude of a swept angle in degrees (ten full turns). */
export const MAX_SWEEP_ANGLE_DEG = 3600;
/** Most steps taken when walking from the sketch's current value to `from` to preserve branch continuity. */
const MAX_APPROACH_STEPS = 200;
/** Most driving dimension ids listed in an invalid `/dimension` refusal (matches errors.ts LISTED_CANDIDATES). */
const LISTED_DIMENSIONS = 5;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface SweepOptions {
  /** Constraint id of the driving dimension to sweep. */
  readonly dimension: string;
  /** Start value in the dimension's unit (degrees for angle dimensions, mm for linear dimensions). */
  readonly from: number;
  /** End value in the dimension's unit. May be below, above, or equal to `from`. */
  readonly to: number;
  /** Step size between consecutive coarse samples, in the dimension's unit (mutually exclusive with `steps`). */
  readonly step?: number;
  /** Number of coarse intervals from `from` to `to` (produces `steps + 1` samples; mutually exclusive with `step`). */
  readonly steps?: number;
  /** Refinement tolerance in the dimension's unit when a coarse step fails or resumes (default 1e-3). */
  readonly refine?: number;
  /** Named point references (point id or `<curve>.start|end|center|major`) whose solved positions to record per sample. */
  readonly points?: readonly string[];
}

export interface SweepSample {
  readonly value: number;
  readonly solved: boolean;
  readonly dof?: number;
  readonly conflicting?: readonly string[];
  readonly points?: Record<string, Vec2>;
}

export interface SweepRange {
  readonly from: number;
  readonly to: number;
}

export interface SweepRefinement {
  /** Earlier coarse sample value of the refined interval. */
  readonly from: number;
  /** Later coarse sample value of the refined interval. */
  readonly to: number;
  /** "failure": confirmed a boundary where solving stops; "recovery": coarse step failed but finer steps reached `to`;
   *  "entry": refined where solving resumes after a failing coarse sample. */
  readonly kind: "failure" | "recovery" | "entry";
  /** Closest solved value found during refinement (for "recovery": `to`). */
  readonly solved: number | null;
  /** Closest failing value found during refinement (`null` for "recovery"). */
  readonly failed: number | null;
  /** Number of refinement solves performed. */
  readonly subdivisions: number;
  /** Width of the bracket between `solved` and `failed` (`0` when `kind === "recovery"`). */
  readonly bracket: number;
}

export interface SweepResult {
  readonly dimension: string;
  readonly unit: "deg" | "mm";
  readonly from: number;
  readonly to: number;
  readonly step: number;
  readonly refine: number;
  readonly solved_all: boolean;
  readonly solvable_ranges: readonly SweepRange[];
  readonly stopped_at: number | null;
  readonly first_failure: number | null;
  readonly samples: readonly SweepSample[];
  readonly refinements: readonly SweepRefinement[];
}

/** A validated sweep plan produced once by `prepareSweep` and consumed by `runSweepPlan`. */
export interface SweepPlan {
  readonly dimension: string;
  readonly dimIndex: number;
  readonly angle: boolean;
  readonly unit: "deg" | "mm";
  readonly currentVal: number;
  readonly from: number;
  readonly to: number;
  readonly grid: readonly number[];
  readonly step: number;
  readonly refine: number;
  readonly resolvedPoints: readonly (readonly [string, string])[];
}

export interface SweepPrepError {
  readonly pointer: string;
  readonly expected: string;
  readonly got: unknown;
}

export type SweepPreparation =
  | { readonly ok: true; readonly plan: SweepPlan }
  | { readonly ok: false; readonly error: SweepPrepError };

/** Whether a linear dimension kind requires a strictly positive value (never zero). */
function requiresPositiveValue(kind: DimensionKind): boolean {
  return kind.kind === "length" || kind.kind === "radius" || kind.kind === "diameter" || kind.kind === "arc_length" || kind.kind === "offset_distance";
}

/** Valid numeric bounds `[min, max]` (in the command's external unit: degrees or mm) for a dimension kind. */
function dimensionValueBounds(kind: DimensionKind): readonly [number, number] {
  if (isAngle(kind)) return [-MAX_SWEEP_ANGLE_DEG, MAX_SWEEP_ANGLE_DEG];
  return [requiresPositiveValue(kind) ? MIN_LENGTH_MM : 0, MODEL_RANGE_MM];
}

/** Builds the coarse sample values from `from` to `to`, plus the actual step size. Throws RangeError if out of bounds. */
function buildSweepGrid(from: number, to: number, step?: number, steps?: number): { values: number[]; step: number } {
  if (step !== undefined && steps !== undefined) throw new RangeError("give `step` or `steps`, not both");
  if (step !== undefined && !(Number.isFinite(step) && step > 0 && step <= MAX_SWEEP_STEP)) {
    throw new RangeError(`\`step\` must be a number above 0, at most ${MAX_SWEEP_STEP}`);
  }
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 1 || steps >= MAX_SWEEP_SAMPLES)) {
    throw new RangeError(`\`steps\` must be a whole number from 1 to ${MAX_SWEEP_SAMPLES - 1}`);
  }
  const span = Math.abs(to - from);
  if (span === 0) return { values: [from], step: 0 };
  if (step !== undefined) {
    if (step >= span) return { values: [from, to], step };
    const n = Math.floor(span / step);
    const rem = span - n * step;
    const extra = rem > 1e-12 * span ? 1 : 0;
    const total = n + 1 + extra;
    if (total > MAX_SWEEP_SAMPLES) {
      throw new RangeError(`step ${step} over span ${span} needs ${total} samples, more than the ${MAX_SWEEP_SAMPLES} limit; use a larger \`step\` or fewer \`steps\``);
    }
    const dir = to >= from ? 1 : -1;
    const values: number[] = [];
    for (let k = 0; k <= n; k++) values.push(from + dir * k * step);
    if (extra) values.push(to);
    else values[values.length - 1] = to;
    return { values, step };
  }
  const count = steps ?? DEFAULT_SWEEP_STEPS;
  const values: number[] = [];
  for (let i = 0; i <= count; i++) values.push(i === count ? to : from + (to - from) * (i / count));
  return { values, step: span / count };
}

/** Validates sweep options against `model` once and builds the coarse sample grid. */
export function prepareSweep(model: Readonly<SketchModel>, options: SweepOptions): SweepPreparation {
  const dimIndex = model.constraints.findIndex((c) => c.id === options.dimension);
  if (dimIndex < 0) {
    const drivingIds = model.constraints.filter((c) => isDimension(c.kind) && !c.driven).map((c) => c.id);
    let expected: string;
    if (!drivingIds.length) expected = "a driving dimension of the sketch (the sketch has none)";
    else if (drivingIds.length <= LISTED_DIMENSIONS) expected = `a driving dimension of the sketch (${drivingIds.join(", ")})`;
    else expected = `a driving dimension of the sketch (${drivingIds.slice(0, LISTED_DIMENSIONS).join(", ")}, … ${drivingIds.length - LISTED_DIMENSIONS} more)`;
    return { ok: false, error: { pointer: "/dimension", expected, got: options.dimension } };
  }
  const constraint = model.constraints[dimIndex]!;
  if (!isDimension(constraint.kind)) {
    return { ok: false, error: { pointer: "/dimension", expected: `a dimension constraint (${options.dimension} is a geometric constraint)`, got: options.dimension } };
  }
  if (constraint.driven) {
    return { ok: false, error: { pointer: "/dimension", expected: `a driving dimension (${options.dimension} is a reference/driven dimension)`, got: options.dimension } };
  }

  const angle = isAngle(constraint.kind);
  const unit: "deg" | "mm" = angle ? "deg" : "mm";
  const [minVal, maxVal] = dimensionValueBounds(constraint.kind);
  if (!Number.isFinite(options.from) || options.from < minVal || options.from > maxVal) {
    return { ok: false, error: { pointer: "/from", expected: `a number from ${minVal} to ${maxVal} ${unit}`, got: options.from } };
  }
  if (!Number.isFinite(options.to) || options.to < minVal || options.to > maxVal) {
    return { ok: false, error: { pointer: "/to", expected: `a number from ${minVal} to ${maxVal} ${unit}`, got: options.to } };
  }
  const refine = options.refine ?? DEFAULT_SWEEP_REFINE;
  if (!Number.isFinite(refine) || refine < MIN_SWEEP_REFINE || refine > MAX_SWEEP_REFINE) {
    return { ok: false, error: { pointer: "/refine", expected: `a number from ${MIN_SWEEP_REFINE} to ${MAX_SWEEP_REFINE} ${unit}`, got: options.refine } };
  }

  const resolvedPoints: [string, string][] = [];
  const points = options.points ?? [];
  for (let i = 0; i < points.length; i++) {
    const ref = points[i]!;
    const id = resolvePoint(model, ref);
    if (id === null) {
      return { ok: false, error: { pointer: `/points/${i}`, expected: "a point id or curve endpoint of the sketch", got: ref } };
    }
    resolvedPoints.push([ref, id]);
  }

  let grid: number[];
  let step: number;
  try {
    ({ values: grid, step } = buildSweepGrid(options.from, options.to, options.step, options.steps));
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    const pointer = options.step !== undefined && options.steps !== undefined ? "/steps" : options.step !== undefined ? "/step" : "/steps";
    return { ok: false, error: { pointer, expected: e.message, got: pointer === "/step" ? options.step : options.steps } };
  }

  if (grid.length * resolvedPoints.length > MAX_SWEEP_POINT_READINGS) {
    return {
      ok: false,
      error: {
        pointer: "/points",
        expected: `at most ${MAX_SWEEP_POINT_READINGS} total point readings (${grid.length} samples × ${resolvedPoints.length} points exceeds limit; request fewer points or fewer steps)`,
        got: points.length,
      },
    };
  }

  const currentVal = angle ? constraint.kind.value * RAD_TO_DEG : constraint.kind.value;
  return {
    ok: true,
    plan: {
      dimension: options.dimension,
      dimIndex,
      angle,
      unit,
      currentVal,
      from: options.from,
      to: options.to,
      grid,
      step,
      refine,
      resolvedPoints,
    },
  };
}

interface SolvedPose {
  readonly value: number;
  readonly model: SketchModel;
  readonly report: SolveReport;
}

type SolveAttempt =
  | { readonly ok: true; readonly pose: SolvedPose }
  | { readonly ok: false; readonly report: SolveReport };

interface MarchResult {
  readonly recovered: boolean;
  readonly pose: SolvedPose;
  readonly failed: number | null;
  readonly subdivisions: number;
  readonly bracket: number;
}

/** Whether every solved point and curve radius stays finite and inside the modelling range. */
function modelInRange(m: SketchModel): boolean {
  for (const p of m.points) {
    if (!Number.isFinite(p.pos[0]) || !Number.isFinite(p.pos[1]) || Math.abs(p.pos[0]) > MODEL_RANGE_MM || Math.abs(p.pos[1]) > MODEL_RANGE_MM) return false;
  }
  for (const c of m.curves) {
    if ((c.type === "circle" || c.type === "ellipse") && !radiusInRange(c.r)) return false;
  }
  return true;
}

/** Whether two solved models sit on the same assembly branch (all shared point positions match within tolerance). */
function sameBranch(a: SketchModel, b: SketchModel): boolean {
  // Use the bounding-box span of non-origin points so off-origin linkages keep linkage-scale tolerance.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of a.points) {
    if (p.id === "origin") continue;
    if (p.pos[0] < minX) minX = p.pos[0];
    if (p.pos[0] > maxX) maxX = p.pos[0];
    if (p.pos[1] < minY) minY = p.pos[1];
    if (p.pos[1] > maxY) maxY = p.pos[1];
  }
  const extent = Number.isFinite(minX) ? Math.max(1, maxX - minX, maxY - minY) : 1;
  const tol = 1e-2 * extent;
  const bPos = new Map(b.points.map((p) => [p.id, p.pos] as const));
  for (const p of a.points) {
    const q = bPos.get(p.id);
    if (!q) continue;
    if (Math.hypot(p.pos[0] - q[0], p.pos[1] - q[1]) > tol) return false;
  }
  return true;
}

/** Sets constraint `dimIndex` on a cloned model to `valueInUnit` (converting degrees to radians for angles). */
function setDimensionValue(m: SketchModel, dimIndex: number, valueInUnit: number, angle: boolean): void {
  const c = m.constraints[dimIndex]!;
  const k = c.kind as DimensionKind;
  const internal = angle ? valueInUnit * DEG_TO_RAD : valueInUnit;
  m.constraints[dimIndex] = { ...c, kind: { ...k, value: internal } };
  if (k.kind === "offset_distance" && m.offsets) {
    const idx = m.offsets.findIndex((o) => o.outputs.includes(k.curve) || o.roles?.some((r) => r.output === k.curve));
    if (idx >= 0) {
      const o = m.offsets[idx]!;
      m.offsets[idx] = { ...o, distance: (o.distance < 0 ? -1 : 1) * Math.abs(internal) };
    }
  }
}

/** Reads the named points' positions from a solved sketch model (re-resolving curve roles if an offset arc revived). */
function readPoints(m: SketchModel, resolvedPoints: readonly (readonly [string, string])[]): Record<string, Vec2> | undefined {
  if (!resolvedPoints.length) return undefined;
  const byId = new Map(m.points.map((p) => [p.id, p.pos] as const));
  const out: Record<string, Vec2> = {};
  for (const [label, pointId] of resolvedPoints) {
    let pos = byId.get(pointId);
    if (!pos && label.includes(".")) {
      const freshId = resolvePoint(m, label);
      if (freshId !== null) pos = byId.get(freshId);
    }
    if (pos) out[label] = [pos[0], pos[1]];
  }
  return out;
}

function makeSample(value: number, attempt: SolveAttempt, resolvedPoints: readonly (readonly [string, string])[]): SweepSample {
  if (attempt.ok) {
    const pts = readPoints(attempt.pose.model, resolvedPoints);
    return { value, solved: true, dof: attempt.pose.report.dof, ...(pts ? { points: pts } : {}) };
  }
  return { value, solved: false, conflicting: [...attempt.report.conflicting] };
}

/**
 * Adaptive step-halving continuation march from `start` (already solved) toward `targetVal`.
 * When a sub-step fails, halves the step size until either a smaller step succeeds (continuing toward `targetVal`,
 * which recovers from convergence failures near a singularity) or the step shrinks to `<= refine` (confirming a
 * genuine kinematic limit bracketed by `[pose.value, failed]` within `refine`).
 */
function marchRefine(
  start: SolvedPose,
  targetVal: number,
  refine: number,
  solveAt: (seed: SketchModel, value: number) => SolveAttempt,
  canSolve: () => boolean,
): MarchResult {
  const totalDist = Math.abs(targetVal - start.value);
  if (totalDist === 0) {
    return { recovered: true, pose: start, failed: null, subdivisions: 0, bracket: 0 };
  }
  const dir = targetVal >= start.value ? 1 : -1;
  const maxH = totalDist / 2;
  let cur: SolvedPose = start;
  let h = maxH;
  let nearestFailed = targetVal;
  let subdivisions = 0;
  let streak = 0;

  while (subdivisions < MAX_SWEEP_REFINEMENTS && canSolve()) {
    const rem = Math.abs(targetVal - cur.value);
    if (rem === 0) {
      return { recovered: true, pose: cur, failed: null, subdivisions, bracket: 0 };
    }
    const stepSize = Math.min(h, rem);
    const next = stepSize === rem ? targetVal : cur.value + dir * stepSize;
    const res = solveAt(cur.model, next);
    subdivisions++;
    if (res.ok) {
      cur = res.pose;
      streak++;
      // If continuation stepped onto or past an earlier failed trial, that value is no longer failing.
      if ((nearestFailed - cur.value) * dir <= 0) nearestFailed = targetVal;
      if (cur.value === targetVal) {
        return { recovered: true, pose: cur, failed: null, subdivisions, bracket: 0 };
      }
      // Two consecutive successes at step `h`: cautiously speed back up after crossing an isolated singularity.
      if (streak >= 2) {
        h = Math.min(maxH, h * 2);
        streak = 0;
      }
    } else {
      streak = 0;
      nearestFailed = next;
      const gap = Math.abs(next - cur.value);
      if (gap <= refine) {
        return { recovered: false, pose: cur, failed: next, subdivisions, bracket: gap };
      }
      h = gap / 2;
    }
  }
  return { recovered: false, pose: cur, failed: nearestFailed, subdivisions, bracket: Math.abs(nearestFailed - cur.value) };
}

/** Executes a validated `SweepPlan` on a copy of `model`. Never mutates `model`. */
export function runSweepPlan(model: Readonly<SketchModel>, plan: SweepPlan, solve: Solve): SweepResult {
  const { dimIndex, angle, unit, currentVal, from, to, grid, step: actualStep, refine, resolvedPoints } = plan;

  let totalSolves = 0;
  const canSolve = (): boolean => totalSolves < MAX_SWEEP_SOLVES;
  const solveAt = (seed: SketchModel, valueInUnit: number): SolveAttempt => {
    if (!canSolve()) {
      return { ok: false, report: { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "sweep-budget" } };
    }
    totalSolves++;
    const trial = structuredClone(seed);
    setDimensionValue(trial, dimIndex, valueInUnit, angle);
    const report = solve(trial);
    if (report.status === "ok" && modelInRange(trial)) {
      return { ok: true, pose: { value: valueInUnit, model: trial, report } };
    }
    return { ok: false, report };
  };

  // Seed from the sketch's current pose, walking continuously from the current dimension value to `from` so the
  // sweep starts on the sketch's assembly branch rather than jumping across branches. For 2π-periodic angles, try
  // the shorter wrapped arc (<= 180°) first and, if that stalls at a dead zone, try the complementary arc around
  // the circle before falling back to an unguided direct jump.
  const baseClone = structuredClone(model) as SketchModel;
  const initAttempt = solveAt(baseClone, currentVal);
  let initialSolvedModel: SketchModel | null = initAttempt.ok ? initAttempt.pose.model : null;
  let closestSeed: SketchModel = initAttempt.ok ? initAttempt.pose.model : baseClone;
  let startAttempt: SolveAttempt | null = null;

  if (initAttempt.ok) {
    const walkApproach = (approachStart: number): { reached: boolean; pose: SolvedPose; seed: SketchModel } => {
      const span = Math.abs(from - approachStart);
      const approachStep = Math.max(actualStep > 0 ? actualStep : span / DEFAULT_SWEEP_STEPS, span / MAX_APPROACH_STEPS);
      const nApproach = Math.max(1, Math.ceil(span / approachStep));
      let curPose: SolvedPose = { ...initAttempt.pose, value: approachStart };
      let seed: SketchModel = curPose.model;
      for (let k = 1; k <= nApproach; k++) {
        const nextVal = k === nApproach ? from : approachStart + (from - approachStart) * (k / nApproach);
        const stepRes = solveAt(curPose.model, nextVal);
        if (stepRes.ok) {
          curPose = stepRes.pose;
          seed = curPose.model;
        } else {
          const ref = marchRefine(curPose, nextVal, refine, solveAt, canSolve);
          seed = ref.pose.model;
          if (ref.recovered) {
            curPose = ref.pose;
          } else {
            return { reached: false, pose: curPose, seed };
          }
        }
      }
      return { reached: true, pose: curPose, seed };
    };

    const approachStart = angle ? from - (((((from - currentVal) % 360) + 540) % 360) - 180) : currentVal;
    const approachSpan = Math.abs(from - approachStart);
    if (approachSpan <= 1e-12) {
      startAttempt = { ok: true, pose: { ...initAttempt.pose, value: from } };
    } else {
      const first = walkApproach(approachStart);
      closestSeed = first.seed;
      if (first.reached) {
        startAttempt = { ok: true, pose: first.pose };
      } else if (angle) {
        const altStart = from >= approachStart ? approachStart + 360 : approachStart - 360;
        const alt = walkApproach(altStart);
        if (alt.reached) {
          closestSeed = alt.seed;
          startAttempt = { ok: true, pose: alt.pose };
        }
      }
    }
  }

  // Evaluate sample 0 (`from`), falling back to `initialSolvedModel` if the approach stalled at a distant singularity.
  let firstAttempt = startAttempt ?? solveAt(closestSeed, grid[0]!);
  if (!firstAttempt.ok && initialSolvedModel && initialSolvedModel !== closestSeed) {
    firstAttempt = solveAt(initialSolvedModel, grid[0]!);
  }
  const samples: SweepSample[] = [makeSample(grid[0]!, firstAttempt, resolvedPoints)];
  const refinements: SweepRefinement[] = [];
  const ranges: SweepRange[] = [];

  let prevSolved = firstAttempt.ok;
  let curPose: SolvedPose | null = firstAttempt.ok ? firstAttempt.pose : null;
  let curSeed: SketchModel = firstAttempt.ok ? firstAttempt.pose.model : closestSeed;
  let lastSolvedIdx = firstAttempt.ok ? 0 : -1;
  let lastSolvedModel: SketchModel | null = firstAttempt.ok ? firstAttempt.pose.model : null;
  let lastFailureRefIdx: number | null = null;
  let openRangeStart: number | null = firstAttempt.ok ? grid[0]! : null;
  let firstFailure: number | null = firstAttempt.ok ? null : grid[0]!;
  let stoppedAt: number | null = null;

  if (firstAttempt.ok && initialSolvedModel === null) initialSolvedModel = firstAttempt.pose.model;

  for (let i = 1; i < grid.length; i++) {
    const vPrev = grid[i - 1]!;
    const vCurr = grid[i]!;
    let res = solveAt(curSeed, vCurr);

    if (prevSolved) {
      if (res.ok) {
        curPose = res.pose;
        curSeed = res.pose.model;
        lastSolvedIdx = i;
        lastSolvedModel = res.pose.model;
        lastFailureRefIdx = null;
        samples.push(makeSample(vCurr, res, resolvedPoints));
      } else {
        // Coarse step failed after a solved pose: refine with adaptive continuation before reporting a failure.
        const ref = marchRefine(curPose!, vCurr, refine, solveAt, canSolve);
        if (ref.recovered) {
          curPose = ref.pose;
          curSeed = ref.pose.model;
          lastSolvedIdx = i;
          lastSolvedModel = ref.pose.model;
          lastFailureRefIdx = null;
          refinements.push({ from: vPrev, to: vCurr, kind: "recovery", solved: vCurr, failed: null, subdivisions: ref.subdivisions, bracket: 0 });
          samples.push(makeSample(vCurr, { ok: true, pose: ref.pose }, resolvedPoints));
        } else {
          curPose = ref.pose;
          curSeed = ref.pose.model;
          lastFailureRefIdx = refinements.length;
          refinements.push({ from: vPrev, to: vCurr, kind: "failure", solved: ref.pose.value, failed: ref.failed, subdivisions: ref.subdivisions, bracket: ref.bracket });
          ranges.push({ from: openRangeStart!, to: ref.pose.value });
          openRangeStart = null;
          if (firstFailure === null) {
            firstFailure = ref.failed;
            stoppedAt = ref.pose.value;
          }
          samples.push(makeSample(vCurr, res, resolvedPoints));
          prevSolved = false;
        }
      }
    } else {
      // Previously failing: if solving from the last boundary pose failed, also try the initial solved pose in case
      // a dead zone separated two solvable sub-ranges.
      if (!res.ok && initialSolvedModel && initialSolvedModel !== curSeed) {
        res = solveAt(initialSolvedModel, vCurr);
      }
      if (!res.ok) {
        samples.push(makeSample(vCurr, res, resolvedPoints));
      } else {
        if (initialSolvedModel === null) initialSolvedModel = res.pose.model;
        // Solving resumed! Walk backwards across preceding failed samples so a direct-jump miss across a dead zone
        // is recovered and the entry into the new solvable sub-range is bracketed to `refine`.
        let backIdx = i;
        let backPose = res.pose;
        let totalSubdivisions = 0;
        let entryStart = vCurr;
        let entryFailed: number | null = null;
        let entryBracket = 0;
        let entryFrom = vPrev;
        let entryTo = vCurr;
        let recoveredAll = false;

        while (backIdx - 1 > lastSolvedIdx) {
          const prevIdx = backIdx - 1;
          const prevVal = grid[prevIdx]!;
          const currVal = grid[backIdx]!;
          const ref = marchRefine(backPose, prevVal, refine, solveAt, canSolve);
          totalSubdivisions += ref.subdivisions;
          if (ref.recovered) {
            samples[prevIdx] = makeSample(prevVal, { ok: true, pose: ref.pose }, resolvedPoints);
            backPose = ref.pose;
            backIdx = prevIdx;
            entryStart = prevVal;
            entryFrom = prevVal;
            entryTo = currVal;
            if (prevIdx === 0) {
              recoveredAll = true;
              break;
            }
            continue;
          }
          entryStart = ref.pose.value;
          entryFailed = ref.failed;
          entryBracket = ref.bracket;
          entryFrom = prevVal;
          entryTo = currVal;
          break;
        }

        if (recoveredAll) {
          openRangeStart = grid[0]!;
          if (firstFailure === grid[0]!) {
            firstFailure = null;
            stoppedAt = null;
          }
          refinements.push({ from: grid[0]!, to: vCurr, kind: "recovery", solved: grid[0]!, failed: null, subdivisions: totalSubdivisions, bracket: 0 });
        } else if (backIdx - 1 === lastSolvedIdx && lastSolvedIdx >= 0) {
          // Recovered back to the first failed sample right after `lastSolvedIdx`: refine the gap against `lastSolvedIdx`.
          const prevVal = grid[lastSolvedIdx]!;
          const currVal = grid[backIdx]!;
          const ref = marchRefine(backPose, prevVal, refine, solveAt, canSolve);
          totalSubdivisions += ref.subdivisions;
          if (ref.recovered && lastSolvedModel && sameBranch(lastSolvedModel, ref.pose.model)) {
            // Same assembly branch bridged cleanly across the interval: drop the obsolete failure refinement and merge.
            const merged = ranges.pop()!;
            openRangeStart = merged.from;
            if (lastFailureRefIdx !== null) {
              refinements.splice(lastFailureRefIdx, 1);
              lastFailureRefIdx = null;
            }
            if (ranges.length === 0 && samples[0]!.solved) {
              firstFailure = null;
              stoppedAt = null;
            }
            refinements.push({ from: prevVal, to: vCurr, kind: "recovery", solved: vCurr, failed: null, subdivisions: totalSubdivisions, bracket: 0 });
          } else {
            openRangeStart = ref.recovered ? currVal : ref.pose.value;
            refinements.push({ from: prevVal, to: currVal, kind: "entry", solved: openRangeStart, failed: ref.recovered ? prevVal : ref.failed, subdivisions: totalSubdivisions, bracket: ref.recovered ? Math.abs(currVal - prevVal) : ref.bracket });
          }
        } else {
          openRangeStart = entryStart;
          refinements.push({ from: entryFrom, to: entryTo, kind: "entry", solved: entryStart, failed: entryFailed, subdivisions: totalSubdivisions, bracket: entryBracket });
        }

        curPose = res.pose;
        curSeed = res.pose.model;
        lastSolvedIdx = i;
        lastSolvedModel = res.pose.model;
        lastFailureRefIdx = null;
        samples.push(makeSample(vCurr, res, resolvedPoints));
        prevSolved = true;
      }
    }
  }

  if (openRangeStart !== null) {
    ranges.push({ from: openRangeStart, to: grid[grid.length - 1]! });
  }

  return {
    dimension: plan.dimension,
    unit,
    from,
    to,
    step: actualStep,
    refine,
    solved_all: firstFailure === null,
    solvable_ranges: ranges,
    stopped_at: stoppedAt,
    first_failure: firstFailure,
    samples,
    refinements,
  };
}
