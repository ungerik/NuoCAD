// The rows a sketch is read as (docs/plans/2026-11-21-agent-interface.md, "Entity tables"): one shape per entity
// wherever it is shown, so sketch.inspect, a change report's `inferred` and an over-constraint refusal's
// `context.conflicting` say a constraint alike. The shape is sketch.inspect's (src/sketch/inspect.ts, PR #23), with
// stage 1's `redundant` on each row.

import { inspectedConstraint } from "../sketch/inspect.js";
import type { SketchConstraint } from "../sketch/model.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point2, text, tuple, union, type Infer } from "./schema.js";

/** How a fit spline goes through one of its fit points (sketch/splineHandles.ts fitTangents). */
export const fitTangent = {
  point: text(undefined, "the fit point"),
  direction: nullable(number(), "the way the curve goes there, in degrees counter-clockwise from the sketch's x; null where it stands still"),
  strength: number("the length of its derivative there per unit of chord: 1 is the pace of the chord"),
  curvature: tuple([nullable(number()), nullable(number())], "its curvature in 1/mm where it comes in and where it leaves, positive to its left: the two differ where a handle was set; null at an open end's other side"),
  handle: optional(text(undefined, "its tangent handle, where the spline has them")),
  line: optional(text(undefined, "the construction line from the one to the other, for constraints")),
};

/** A constraint: its id, upstream's type name, its kind, the kind's own fields as the sketch model names them (a
 *  dimension's value in mm, or degrees for an angle), its placed text, whether it is a reference (driven) and whether the
 *  last solve named it redundant. */
export const constraintRowSchema = object({
  id: text(),
  name: text(200, "upstream's type name: Horizontal, Length, Coincident, ..."),
  type: text(200, "the constraint's kind as the sketch model names it: horizontal, length, coincident, ..."),
  a: optional(text()),
  b: optional(text()),
  curve: optional(text()),
  point: optional(text()),
  p: optional(text(undefined, "a pattern copy's seed point")),
  q: optional(text(undefined, "a pattern copy's point")),
  center: optional(nullable(text(undefined, "a circular pattern's centre point; null for a rectangular one"))),
  angle: optional(number("a circular pattern copy's turn, in radians as the model stores it")),
  offset: optional(point2("a rectangular pattern copy's offset from its seed")),
  directions: optional(array(nullable(tuple([text(), point2()])), {}, "a pattern copy's direction lines")),
  reverse: optional(flag("an offset measured to the other side")),
  inside: optional(flag("a distance to a circle's edge measured from inside it")),
  circles: optional(oneOf(["crossing", "nested", "overall", "far_a", "far_b"], "which edges a distance between two circles measures: crossing (the overlap) or nested (one inside the other) between near edges, overall (both far edges), far_a or far_b (the far edge of a or of b)")),
  across: optional(flag("a distance from a construction line shown as the diameter of what turns about it: `value` is twice the distance")),
  far: optional(flag("a distance from a point or a line measured to the circle's far edge")),
  axis: optional(oneOf(["horizontal", "vertical"], "a distance to a circle's edge measured along x (horizontal) or y (vertical) rather than aligned")),
  at: optional(point2("where a fix holds its point")),
  flip: optional(flag("an angle measured to the second line's reversed direction")),
  value: optional(number("mm, or degrees for an angle")),
  scaled_by: optional(number("how many times as long as its own step set it a later sketch.transform, sketch.group.ungroup or sketch.toggle_diameter made the dimension: an amend of that step gives `value` divided by this")),
  text_at: optional(point2("where a dimension's text was placed")),
  tolerance: optional(union([object({ plus: number("how far above the value"), minus: number("how far below it") }), object({ upper: number("the largest size"), lower: number("the smallest") }), object({ fit: text(4, "an ISO 286 class") })], "{plus, minus}, {upper, lower} or {fit}", "the dimension's tolerance (sketch.dimension_tolerance), mm or degrees")),
  role: optional(oneOf(["auxiliary", "exact"], "a dimension shown for information only, or a theoretically exact one")),
  count: optional(integer("how many like features the dimension stands for")),
  driven: flag("a reference dimension: it shows what the sketch measures and drives nothing"),
  redundant: flag("stage 1: the last solve named it redundant"),
});
export type ConstraintRow = Infer<typeof constraintRowSchema>;

/** The row of constraint `c`: sketch.inspect's, with `redundant` from the ids the last solve named redundant. */
export function constraintRow(c: SketchConstraint, redundant: ReadonlySet<string> | readonly string[]): ConstraintRow {
  return { ...(inspectedConstraint(c) as unknown as ConstraintRow), redundant: "has" in redundant ? redundant.has(c.id) : redundant.includes(c.id) };
}

/** The rows of the constraints `ids` names that the sketch holds, in the order `ids` names them, at most `limit`. */
export function constraintRows(constraints: readonly SketchConstraint[], ids: readonly string[], redundant: readonly string[], limit = 20): ConstraintRow[] {
  const byId = new Map(constraints.map((c) => [c.id, c]));
  const red = new Set(redundant);
  return ids.flatMap((id) => (byId.has(id) ? [constraintRow(byId.get(id)!, red)] : [])).slice(0, limit);
}
