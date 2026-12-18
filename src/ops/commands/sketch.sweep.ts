// sketch.sweep (step L6 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; owner's decision 37): NuoCAD's own
// read-only command (upstream solidcraft has `joint.drive` and `joint.sweep`, which are not ported). Drives one
// driving dimension of a 2D sketch through `[from, to]` on a copy, starting each sample from the previous sample's
// solution so a planar linkage stays on one branch, and refining the step near failing samples (where a linkage is
// singular, such as an over-centre lock). Checks the sketch's constraints only: does not detect bodies colliding or
// spatial 3D motion.

import { isAngle, isDimension, resolvePoint } from "../../sketch/model.js";
import {
  buildSweepGrid,
  dimensionValueBounds,
  MAX_SWEEP_REFINE,
  MAX_SWEEP_SAMPLES,
  MIN_SWEEP_REFINE,
  sweepSketch,
} from "../../sketch/sweep.js";
import { errorText } from "../../util/error.js";
import { isRecord } from "../../util/json.js";
import { badParams, fail, kernelFailed, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, nullable, number, object, oneOf, optional, point2, sketchRef, text, type Infer, type Schema } from "../schema.js";

const ID = "sketch.sweep";

/** A strictly positive finite number (for `step`, matching upstream joint.sweep's positive step). */
function positiveNumber(description: string): Schema<number> {
  const base = number(description);
  const expected = "a positive finite number";
  return {
    ...base,
    check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? null : { pointer: at, expected, got: v }),
    json: () => ({ ...base.json(), exclusiveMinimum: 0 }),
  };
}

/** A finite number from `min` to `max` (for `refine`). */
function between(min: number, max: number, description: string): Schema<number> {
  const base = number(description);
  const expected = `a number from ${min} to ${max}`;
  return {
    ...base,
    check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }),
    json: () => ({ ...base.json(), minimum: min, maximum: max }),
  };
}

/** A dictionary of string keys to values matching `value` (for per-sample named point positions). */
function record<V>(value: Schema<V>, description: string): Schema<Record<string, V>> {
  return {
    kind: "object",
    optional: false,
    description,
    check: (v, at) => {
      if (!isRecord(v)) return { pointer: at || "/", expected: "an object mapping point names to [x, y] positions", got: v };
      for (const [k, item] of Object.entries(v)) {
        const bad = value.check(item, `${at}/${k}`);
        if (bad) return bad;
      }
      return null;
    },
    json: () => ({ type: "object", additionalProperties: value.json(), "x-kind": "object", description }),
  };
}

const params = object({
  sketch: optional(sketchRef("the sketch's sketch.create step id or its name; default the open sketch")),
  dimension: text(undefined, "the driving dimension's constraint id (e.g. \"k5\")"),
  from: number("start value of the sweep, in the dimension's unit (degrees for angle dimensions, mm for linear dimensions)"),
  to: number("end value of the sweep, in the dimension's unit; may be below, above, or equal to `from`"),
  step: optional(nullable(positiveNumber("step size between consecutive coarse samples, in the dimension's unit (mutually exclusive with `steps`)"))),
  steps: optional(nullable(count(1, MAX_SWEEP_SAMPLES - 1, `number of coarse intervals from \`from\` to \`to\`, producing \`steps + 1\` samples (default 36; mutually exclusive with \`step\`)`))),
  refine: optional(nullable(between(MIN_SWEEP_REFINE, MAX_SWEEP_REFINE, `refinement bracket tolerance in the dimension's unit near a failing sample (default 0.001)`))),
  points: optional(nullable(array(text(), { max: 1000 }, "point ids or curve endpoints (e.g. \"p3\", \"l2.end\") whose solved [x, y] positions to report at each solved sample"))),
});

const sampleSchema = object({
  value: number("the swept dimension's value at this sample, in `unit`"),
  solved: flag("whether the sketch solved at this sample"),
  dof: optional(integer("degrees of freedom left when `solved` is true")),
  conflicting: optional(array(text(), {}, "constraint ids the solver named as conflicting when `solved` is false")),
  points: optional(record(point2(), "positions [x, y] in mm of the requested `points` when `solved` is true")),
});

const rangeSchema = object({
  from: number("start of the solvable sub-range along the sweep, in `unit`"),
  to: number("end of the solvable sub-range along the sweep, in `unit`"),
});

const refinementSchema = object({
  from: number("earlier coarse sample value of the refined interval, in `unit`"),
  to: number("later coarse sample value of the refined interval, in `unit`"),
  kind: oneOf(["failure", "recovery", "entry"], "failure: confirmed where solving stops; recovery: coarse step failed but finer steps reached `to`; entry: refined where solving resumes after a failure"),
  solved: nullable(number(), "closest solved value found during refinement, in `unit`"),
  failed: nullable(number(), "closest failing value found during refinement, in `unit` (null on recovery)"),
  subdivisions: integer("number of refinement solves performed"),
  bracket: number("width of the bracket between `solved` and `failed`, in `unit` (0 on recovery)"),
});

const result = object({
  sketch: text(undefined, "the sketch's sketch.create step id"),
  dimension: text(undefined, "the driving dimension's constraint id"),
  unit: oneOf(["deg", "mm"], "the unit of `from`, `to`, `step`, `refine`, ranges, refinements and samples"),
  from: number("start value of the sweep, in `unit`"),
  to: number("end value of the sweep, in `unit`"),
  step: number("coarse step size used, in `unit` (0 when `from` equals `to`)"),
  refine: number("refinement tolerance used, in `unit`"),
  solved_all: flag("true when every sample solved (including coarse steps recovered by refinement)"),
  solvable_ranges: array(rangeSchema, {}, "contiguous sub-ranges along the sweep where the sketch solves"),
  stopped_at: nullable(number(), "last solved value before `first_failure` (refined), or null when all solved or `from` failed"),
  first_failure: nullable(number(), "first value along the sweep where solving fails (refined), or null when all solved"),
  samples: array(sampleSchema, {}, "per-sample solve status and requested point positions, from `from` to `to`"),
  refinements: array(refinementSchema, {}, "step refinements performed near failing or resuming samples"),
});

export type SketchSweepParams = Infer<typeof params>;
export type SketchSwept = Infer<typeof result>;

export const sketchSweep = defineCommand({
  id: ID,
  own: true,
  effects: "read-only",
  summary: "Drives one driving dimension of a 2D sketch through a range on a copy, starting each sample from the previous solution and refining near failures, to find where a planar linkage solves or locks. Checks the sketch's constraints only; does not detect bodies colliding or 3D motion.",
  params,
  result,
  supported: [
    "sketch (a step id or a name; default the open sketch)",
    "dimension (a driving dimension's constraint id: angle, line_angle, length, distance, radius, diameter, arc_length)",
    "from, to (degrees for angles, mm for linear dimensions; forward, reverse, or equal)",
    "step (coarse step size) or steps (coarse interval count, default 36); refine (default 0.001)",
    "points (point ids or curve endpoints whose [x, y] path to report per solved sample)",
  ],
  rejected: [
    "body collision or interference detection (checks the 2D sketch linkage only; place poses and inspect for collisions separately)",
    "3D spatial mechanisms (planar 2D sketches only; spatial linkages wait for joint.*)",
    "driven (reference) dimensions and geometric constraints",
    "step and steps given together",
  ],
  check: (p) => {
    if (p.step != null && p.steps != null) {
      return badParams(ID, "/steps", "absent when `step` is given: give `step` or `steps`, not both", p.steps);
    }
    return null;
  },
  read: (p, doc) => {
    const sketchId = p.sketch!;
    const sk = doc.state.sketches.get(sketchId)!;
    const m = sk.model;
    const drivingIds = m.constraints.filter((c) => isDimension(c.kind) && !c.driven).map((c) => c.id);
    const dim = m.constraints.find((c) => c.id === p.dimension);
    if (!dim) {
      return fail(badParams(ID, "/dimension", drivingIds.length ? `a driving dimension of the sketch (${drivingIds.join(", ")})` : "a driving dimension of the sketch (the sketch has none)", p.dimension));
    }
    if (!isDimension(dim.kind)) {
      return fail(badParams(ID, "/dimension", `a dimension constraint (${p.dimension} is a geometric constraint)`, p.dimension));
    }
    if (dim.driven) {
      return fail(badParams(ID, "/dimension", `a driving dimension (${p.dimension} is a reference/driven dimension)`, p.dimension));
    }

    const unit = isAngle(dim.kind) ? "deg" : "mm";
    const [minVal, maxVal] = dimensionValueBounds(dim.kind);
    if (p.from < minVal || p.from > maxVal) {
      return fail(badParams(ID, "/from", `a number from ${minVal} to ${maxVal} ${unit}`, p.from));
    }
    if (p.to < minVal || p.to > maxVal) {
      return fail(badParams(ID, "/to", `a number from ${minVal} to ${maxVal} ${unit}`, p.to));
    }

    const step = p.step ?? undefined;
    const steps = p.steps ?? undefined;
    const refine = p.refine ?? undefined;
    const points = p.points ?? undefined;

    if (points) {
      for (let i = 0; i < points.length; i++) {
        if (resolvePoint(m, points[i]!) === null) {
          return fail(badParams(ID, `/points/${i}`, "a point id or curve endpoint of the sketch", points[i]));
        }
      }
    }

    try {
      buildSweepGrid(p.from, p.to, step, steps);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      return fail(badParams(ID, step !== undefined ? "/step" : "/steps", e.message, step ?? steps));
    }

    try {
      const swept = sweepSketch(
        m,
        {
          dimension: p.dimension,
          from: p.from,
          to: p.to,
          ...(step !== undefined ? { step } : {}),
          ...(steps !== undefined ? { steps } : {}),
          ...(refine !== undefined ? { refine } : {}),
          ...(points !== undefined ? { points } : {}),
        },
        (model, options) => doc.replayer.solveSketch(model, options),
      );
      return ok({
        sketch: sketchId,
        ...swept,
        solvable_ranges: [...swept.solvable_ranges],
        samples: swept.samples.map((s) => ({
          value: s.value,
          solved: s.solved,
          ...(s.dof !== undefined ? { dof: s.dof } : {}),
          ...(s.conflicting !== undefined ? { conflicting: [...s.conflicting] } : {}),
          ...(s.points !== undefined ? { points: Object.fromEntries(Object.entries(s.points).map(([k, v]) => [k, [v[0], v[1]] as const])) } : {}),
        })),
        refinements: [...swept.refinements],
      });
    } catch (e) {
      return fail(kernelFailed(ID, errorText(e), "make the sketch smaller, use a larger step, or retry"));
    }
  },
});
