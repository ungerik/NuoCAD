// Sketch dimension sweep (step L6 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; owner's decision 37):
// drives one driving dimension of a 2D sketch through a range on a copy, starting each sample from the previous
// sample's solution so a linkage stays on one assembly branch, and refining the step near failures (where a linkage is
// singular, such as an over-centre lock, and planegcs converges worst). Pure sketch logic: mutates nothing on the
// caller's SketchModel and loads no WASM.

import { MIN_LENGTH_MM, type Vec2 } from "../kernel/types.js";
import { isAngle, isDimension, MODEL_RANGE_MM, pointById, radiusInRange, resolvePoint, type DimensionKind, type SketchModel } from "./model.js";
import type { Solve, SolveReport } from "./solver.js";

/** Default interval count when neither `step` nor `steps` is given. */
export const DEFAULT_SWEEP_STEPS = 36;
/** Default refinement bracket tolerance, in the swept dimension's unit (deg or mm). */
export const DEFAULT_SWEEP_REFINE = 1e-3;
/** Finest and coarsest `refine` tolerance accepted (deg or mm). */
export const MIN_SWEEP_REFINE = 1e-6;
export const MAX_SWEEP_REFINE = 1e3;
/** Most coarse samples one sweep takes (including both ends). */
export const MAX_SWEEP_SAMPLES = 2000;
/** Most refinement solves per transition (matches upstream joint.sweep's MAX_BISECTIONS). */
export const MAX_SWEEP_REFINEMENTS = 64;
/** Largest magnitude of a swept angle in degrees (ten full turns). */
export const MAX_SWEEP_ANGLE_DEG = 3600;
/** Most steps taken when walking from the sketch's current value to `from` to preserve branch continuity. */
const MAX_APPROACH_STEPS = 200;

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
  readonly points?: Readonly<Record<string, Vec2>>;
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

/** Whether a linear dimension kind requires a strictly positive value (never zero). */
export function requiresPositiveValue(kind: DimensionKind): boolean {
  return kind.kind === "length" || kind.kind === "radius" || kind.kind === "diameter" || kind.kind === "arc_length" || kind.kind === "offset_distance";
}

/** Valid numeric bounds `[min, max]` (in the command's external unit: degrees or mm) for a dimension kind. */
export function dimensionValueBounds(kind: DimensionKind): readonly [number, number] {
  if (isAngle(kind)) return [-MAX_SWEEP_ANGLE_DEG, MAX_SWEEP_ANGLE_DEG];
  return [requiresPositiveValue(kind) ? MIN_LENGTH_MM : 0, MODEL_RANGE_MM];
}

/** Builds the coarse sample values from `from` to `to`, plus the actual step size. Throws RangeError if out of bounds. */
export function buildSweepGrid(from: number, to: number, step?: number, steps?: number): { values: number[]; step: number } {
  if (step !== undefined && steps !== undefined) throw new RangeError("give `step` or `steps`, not both");
  const span = Math.abs(to - from);
  if (span === 0) return { values: [from], step: 0 };
  if (step !== undefined) {
    if (!(Number.isFinite(step) && step > 0)) throw new RangeError("`step` must be a positive finite number");
    const n = Math.floor(span / step);
    const rem = span - n * step;
    const extra = rem > 1e-12 * Math.max(1, step) ? 1 : 0;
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
  if (!Number.isInteger(count) || count < 1 || count >= MAX_SWEEP_SAMPLES) {
    throw new RangeError(`\`steps\` must be a whole number from 1 to ${MAX_SWEEP_SAMPLES - 1}`);
  }
  const values: number[] = [];
  for (let i = 0; i <= count; i++) values.push(i === count ? to : from + (to - from) * (i / count));
  return { values, step: span / count };
}

type SolveAttempt =
  | { readonly ok: true; readonly model: SketchModel; readonly report: SolveReport }
  | { readonly ok: false; readonly report: SolveReport };

interface MarchResult {
  readonly recovered: boolean;
  readonly solved: number;
  readonly solvedModel: SketchModel;
  readonly solvedReport: SolveReport;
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

/** Reads the named points' positions from a solved sketch model. */
function readPoints(m: SketchModel, resolvedPoints: readonly (readonly [string, string])[]): Record<string, Vec2> | undefined {
  if (!resolvedPoints.length) return undefined;
  const out: Record<string, Vec2> = {};
  for (const [label, pointId] of resolvedPoints) {
    const pos = pointById(m, pointId).pos;
    out[label] = [pos[0], pos[1]];
  }
  return out;
}

function makeSample(value: number, attempt: SolveAttempt, resolvedPoints: readonly (readonly [string, string])[]): SweepSample {
  if (attempt.ok) {
    const pts = readPoints(attempt.model, resolvedPoints);
    return { value, solved: true, dof: attempt.report.dof, ...(pts ? { points: pts } : {}) };
  }
  return { value, solved: false, conflicting: [...attempt.report.conflicting] };
}

/**
 * Adaptive step-halving continuation march from `startVal` (already solved in `startModel`) toward `targetVal`.
 * When a sub-step fails, halves the step size until either a smaller step succeeds (continuing toward `targetVal`,
 * which recovers from convergence failures near a singularity) or the step shrinks to `<= refine` (confirming a
 * genuine kinematic limit bracketed by `[solved, failed]` within `refine`).
 */
function marchRefine(
  startVal: number,
  startModel: SketchModel,
  startReport: SolveReport,
  targetVal: number,
  refine: number,
  solveAt: (seed: SketchModel, value: number) => SolveAttempt,
): MarchResult {
  const totalDist = Math.abs(targetVal - startVal);
  if (totalDist === 0) {
    return { recovered: true, solved: startVal, solvedModel: startModel, solvedReport: startReport, failed: null, subdivisions: 0, bracket: 0 };
  }
  const dir = targetVal >= startVal ? 1 : -1;
  const maxH = totalDist / 2;
  let cur = startVal;
  let curModel = startModel;
  let curReport = startReport;
  let h = maxH;
  let firstFailed = targetVal;
  let subdivisions = 0;
  let streak = 0;

  while (subdivisions < MAX_SWEEP_REFINEMENTS) {
    const rem = Math.abs(targetVal - cur);
    if (rem === 0) {
      return { recovered: true, solved: targetVal, solvedModel: curModel, solvedReport: curReport, failed: null, subdivisions, bracket: 0 };
    }
    const stepSize = Math.min(h, rem);
    const next = stepSize === rem ? targetVal : cur + dir * stepSize;
    const res = solveAt(curModel, next);
    subdivisions++;
    if (res.ok) {
      cur = next;
      curModel = res.model;
      curReport = res.report;
      streak++;
      if (cur === targetVal) {
        return { recovered: true, solved: targetVal, solvedModel: curModel, solvedReport: curReport, failed: null, subdivisions, bracket: 0 };
      }
      // Two consecutive successes at step `h`: cautiously speed back up after crossing an isolated singularity.
      if (streak >= 2) {
        h = Math.min(maxH, h * 2);
        streak = 0;
      }
    } else {
      streak = 0;
      firstFailed = next;
      const gap = Math.abs(next - cur);
      if (gap <= refine) {
        return { recovered: false, solved: cur, solvedModel: curModel, solvedReport: curReport, failed: next, subdivisions, bracket: gap };
      }
      h = gap / 2;
    }
  }
  return { recovered: false, solved: cur, solvedModel: curModel, solvedReport: curReport, failed: firstFailed, subdivisions, bracket: Math.abs(firstFailed - cur) };
}

/**
 * Drives `options.dimension` from `options.from` to `options.to` on a copy of `model`.
 * Each sample starts from the previous sample's solved pose so a linkage stays on one branch.
 * Never mutates `model`.
 */
export function sweepSketch(model: Readonly<SketchModel>, options: SweepOptions, solve: Solve): SweepResult {
  const dimIndex = model.constraints.findIndex((c) => c.id === options.dimension);
  if (dimIndex < 0) throw new RangeError(`no constraint ${options.dimension} in the sketch`);
  const constraint = model.constraints[dimIndex]!;
  if (!isDimension(constraint.kind)) throw new RangeError(`${options.dimension} is not a dimension`);
  if (constraint.driven) throw new RangeError(`${options.dimension} is a reference (driven) dimension; sweep a driving dimension`);

  const angle = isAngle(constraint.kind);
  const unit: "deg" | "mm" = angle ? "deg" : "mm";
  const [minVal, maxVal] = dimensionValueBounds(constraint.kind);
  if (!Number.isFinite(options.from) || options.from < minVal || options.from > maxVal) {
    throw new RangeError(`\`from\` must be between ${minVal} and ${maxVal} ${unit}`);
  }
  if (!Number.isFinite(options.to) || options.to < minVal || options.to > maxVal) {
    throw new RangeError(`\`to\` must be between ${minVal} and ${maxVal} ${unit}`);
  }
  const refine = options.refine ?? DEFAULT_SWEEP_REFINE;
  if (!Number.isFinite(refine) || refine < MIN_SWEEP_REFINE || refine > MAX_SWEEP_REFINE) {
    throw new RangeError(`\`refine\` must be a number from ${MIN_SWEEP_REFINE} to ${MAX_SWEEP_REFINE} ${unit}`);
  }

  // Resolve every requested point reference upfront against the source model.
  const resolvedPoints: [string, string][] = [];
  for (const ref of options.points ?? []) {
    const id = resolvePoint(model, ref);
    if (id === null) throw new RangeError(`no sketch point ${ref}`);
    resolvedPoints.push([ref, id]);
  }

  const { values: grid, step: actualStep } = buildSweepGrid(options.from, options.to, options.step, options.steps);

  const solveAt = (seed: SketchModel, valueInUnit: number): SolveAttempt => {
    const trial = structuredClone(seed);
    setDimensionValue(trial, dimIndex, valueInUnit, angle);
    const report = solve(trial);
    if (report.status === "ok" && modelInRange(trial)) return { ok: true, model: trial, report };
    return { ok: false, report };
  };

  // Seed from the sketch's current pose, walking continuously from the current dimension value to `from` so the
  // sweep starts on the sketch's assembly branch rather than jumping across branches.
  const currentVal = angle ? constraint.kind.value * RAD_TO_DEG : constraint.kind.value;
  const baseClone = structuredClone(model) as SketchModel;
  const initAttempt = solveAt(baseClone, currentVal);
  let initialSolvedModel: SketchModel | null = initAttempt.ok ? initAttempt.model : null;
  let closestSeed: SketchModel = initAttempt.ok ? initAttempt.model : baseClone;
  let startAttempt: SolveAttempt | null = null;

  if (initAttempt.ok) {
    const approachSpan = Math.abs(options.from - currentVal);
    if (approachSpan <= 1e-12) {
      startAttempt = initAttempt;
    } else {
      const approachStep = Math.max(actualStep > 0 ? actualStep : approachSpan / DEFAULT_SWEEP_STEPS, approachSpan / MAX_APPROACH_STEPS);
      const nApproach = Math.max(1, Math.ceil(approachSpan / approachStep));
      let curVal = currentVal;
      let curModel = initAttempt.model;
      let curReport = initAttempt.report;
      let reached = true;
      for (let k = 1; k <= nApproach; k++) {
        const nextVal = k === nApproach ? options.from : currentVal + (options.from - currentVal) * (k / nApproach);
        const stepRes = solveAt(curModel, nextVal);
        if (stepRes.ok) {
          curVal = nextVal;
          curModel = stepRes.model;
          curReport = stepRes.report;
          closestSeed = curModel;
        } else {
          const ref = marchRefine(curVal, curModel, curReport, nextVal, refine, solveAt);
          closestSeed = ref.solvedModel;
          if (ref.recovered) {
            curVal = nextVal;
            curModel = ref.solvedModel;
            curReport = ref.solvedReport;
          } else {
            reached = false;
            break;
          }
        }
      }
      if (reached) startAttempt = { ok: true, model: curModel, report: curReport };
    }
  }

  // Evaluate sample 0 (`from`).
  const firstAttempt = startAttempt ?? solveAt(closestSeed, grid[0]!);
  const samples: SweepSample[] = [makeSample(grid[0]!, firstAttempt, resolvedPoints)];
  const refinements: SweepRefinement[] = [];
  const ranges: SweepRange[] = [];

  let prevSolved = firstAttempt.ok;
  let curModel: SketchModel = firstAttempt.ok ? firstAttempt.model : closestSeed;
  let curReport: SolveReport = firstAttempt.report;
  let lastSolvedIdx = firstAttempt.ok ? 0 : -1;
  let openRangeStart: number | null = firstAttempt.ok ? grid[0]! : null;
  let firstFailure: number | null = firstAttempt.ok ? null : grid[0]!;
  let stoppedAt: number | null = null;

  if (firstAttempt.ok && initialSolvedModel === null) initialSolvedModel = firstAttempt.model;

  for (let i = 1; i < grid.length; i++) {
    const vPrev = grid[i - 1]!;
    const vCurr = grid[i]!;
    let res = solveAt(curModel, vCurr);

    if (prevSolved) {
      if (res.ok) {
        curModel = res.model;
        curReport = res.report;
        lastSolvedIdx = i;
        samples.push(makeSample(vCurr, res, resolvedPoints));
      } else {
        // Coarse step failed after a solved pose: refine with adaptive continuation before reporting a failure.
        const ref = marchRefine(vPrev, curModel, curReport, vCurr, refine, solveAt);
        if (ref.recovered) {
          curModel = ref.solvedModel;
          curReport = ref.solvedReport;
          lastSolvedIdx = i;
          refinements.push({ from: vPrev, to: vCurr, kind: "recovery", solved: vCurr, failed: null, subdivisions: ref.subdivisions, bracket: 0 });
          samples.push(makeSample(vCurr, { ok: true, model: ref.solvedModel, report: ref.solvedReport }, resolvedPoints));
        } else {
          curModel = ref.solvedModel;
          curReport = ref.solvedReport;
          refinements.push({ from: vPrev, to: vCurr, kind: "failure", solved: ref.solved, failed: ref.failed, subdivisions: ref.subdivisions, bracket: ref.bracket });
          ranges.push({ from: openRangeStart!, to: ref.solved });
          openRangeStart = null;
          if (firstFailure === null) {
            firstFailure = ref.failed;
            stoppedAt = ref.solved;
          }
          samples.push(makeSample(vCurr, res, resolvedPoints));
          prevSolved = false;
        }
      }
    } else {
      // Previously failing: if solving from the last boundary pose failed, also try the initial solved pose in case
      // a dead zone separated two branches of the mechanism.
      if (!res.ok && initialSolvedModel && initialSolvedModel !== curModel) {
        res = solveAt(initialSolvedModel, vCurr);
      }
      if (!res.ok) {
        samples.push(makeSample(vCurr, res, resolvedPoints));
      } else {
        // Solving resumed! Walk backwards across preceding failed samples so a direct-jump miss across a dead zone
        // is recovered and the entry into the new solvable sub-range is bracketed to `refine`.
        let backIdx = i;
        let backModel = res.model;
        let backReport = res.report;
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
          const ref = marchRefine(currVal, backModel, backReport, prevVal, refine, solveAt);
          totalSubdivisions += ref.subdivisions;
          if (ref.recovered) {
            samples[prevIdx] = makeSample(prevVal, { ok: true, model: ref.solvedModel, report: ref.solvedReport }, resolvedPoints);
            backModel = ref.solvedModel;
            backReport = ref.solvedReport;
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
          entryStart = ref.solved;
          entryFailed = ref.failed;
          entryBracket = ref.bracket;
          entryFrom = prevVal;
          entryTo = currVal;
          break;
        }

        if (recoveredAll) {
          // Backwards continuation reached `from`: every sample 0..i is solvable.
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
          const ref = marchRefine(currVal, backModel, backReport, prevVal, refine, solveAt);
          totalSubdivisions += ref.subdivisions;
          if (ref.recovered) {
            openRangeStart = ranges.pop()!.from;
            if (ranges.length === 0 && samples[0]!.solved) {
              firstFailure = null;
              stoppedAt = null;
            }
            refinements.push({ from: prevVal, to: vCurr, kind: "recovery", solved: vCurr, failed: null, subdivisions: totalSubdivisions, bracket: 0 });
          } else {
            openRangeStart = ref.solved;
            refinements.push({ from: prevVal, to: currVal, kind: "entry", solved: ref.solved, failed: ref.failed, subdivisions: totalSubdivisions, bracket: ref.bracket });
          }
        } else {
          openRangeStart = entryStart;
          refinements.push({ from: entryFrom, to: entryTo, kind: "entry", solved: entryStart, failed: entryFailed, subdivisions: totalSubdivisions, bracket: entryBracket });
        }

        curModel = res.model;
        curReport = res.report;
        lastSolvedIdx = i;
        samples.push(makeSample(vCurr, res, resolvedPoints));
        prevSolved = true;
      }
    }
  }

  if (openRangeStart !== null) {
    ranges.push({ from: openRangeStart, to: grid[grid.length - 1]! });
  }

  return {
    dimension: options.dimension,
    unit,
    from: options.from,
    to: options.to,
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
