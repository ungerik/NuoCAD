// The crossing-point reference "x:<a>+<b>:x,y" (upstream #15387, 53941c82e; sketch_project.rs curve_intersection_arg and
// snap_points, shape.rs nearest_crossing): a new point where two lines, circles or arcs of the sketch cross, the
// crossing nearest x,y, held on both curves by point-on-curve constraints so it follows them. Drawing commands take it
// wherever they take "on:<curve>:x,y"; the UI's intersection snap sends it.

import type { Vec2 } from "../kernel/types.js";
import { addConstraint, addPoint, curveById, type SketchModel } from "./model.js";
import { intersectionsWithin, onBounded, shapeOf } from "./shape.js";

/** The longest "x:" reference read (upstream: 256 characters after the prefix, 128 per curve id). */
const MAX_REF = 256;
const MAX_ID = 128;

export interface CrossingRef {
  readonly a: string;
  readonly b: string;
  readonly near: Vec2;
}

/** Reads "x:<a>+<b>:x,y"; null for a string that is not one; RangeError for a malformed one (upstream's refusals). */
export function parseCrossing(v: string, what = "point"): CrossingRef | null {
  if (!v.startsWith("x:")) return null;
  const t = v.slice(2);
  if (t.length > MAX_REF) throw new RangeError(`${what}: the "x:" reference is too long`);
  const colon = t.lastIndexOf(":");
  if (colon < 0) throw new RangeError(`${what}: "x:" needs two curve ids and a point ("x:<a>+<b>:x,y")`);
  const ids = t.slice(0, colon).split("+");
  if (ids.length !== 2) throw new RangeError(`${what}: "x:" needs two distinct curve ids`);
  const [a, b] = ids as [string, string];
  if (!a || !b || a === b || a.length > MAX_ID || b.length > MAX_ID) throw new RangeError(`${what}: "x:" needs two distinct curve ids`);
  const xy = t.slice(colon + 1).split(",").map((s) => s.trim()).filter((s) => s !== "").map(Number);
  if (xy.length !== 2 || !xy.every(Number.isFinite)) throw new RangeError(`${what}: the "x:" point must be two finite numbers`);
  return { a, b, near: [xy[0]!, xy[1]!] };
}

/** Where curves `a` and `b` cross nearest `near`, on both as drawn (bounded); null when they do not meet. */
export function nearestCrossing(m: SketchModel, a: string, b: string, near: Vec2): Vec2 | null {
  const sa = shapeOf(m, curveById(m, a)), sb = shapeOf(m, curveById(m, b));
  let best: Vec2 | null = null, bestD = Infinity;
  for (const q of intersectionsWithin(sa, sb)) {
    if (!q.every(Number.isFinite) || onBounded(sa, q) === null || onBounded(sb, q) === null) continue;
    const d = Math.hypot(q[0] - near[0], q[1] - near[1]);
    if (d < bestD) (best = q), (bestD = d);
  }
  return best;
}

/** Places the point a crossing reference names, held on both curves; its id. */
export function placeCrossing(m: SketchModel, r: CrossingRef, what = "point"): string {
  const at = nearestCrossing(m, r.a, r.b, r.near);
  if (!at) throw new RangeError(`${what}: ${r.a} and ${r.b} do not meet`);
  const q = addPoint(m, at);
  addConstraint(m, { kind: "point_on_curve", point: q.id, curve: r.a });
  addConstraint(m, { kind: "point_on_curve", point: q.id, curve: r.b });
  return q.id;
}
