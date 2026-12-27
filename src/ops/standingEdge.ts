/**
 * The edge a step names as its body stands now. An edge is found again by the midpoint it had, and other edges can pass
 * that point too: where a later cut ends the edge there, or where another wall of a sheet touches it. Upstream has no such
 * step: it follows the edge through each operation's history.
 */

import { dist3, dot, sub, unit } from "../geom/vec3.js";
import type { Body, EdgeAt, GeometryKernel, Vec3 } from "../kernel/types.js";

/** Whether `at` is the middle of the edge. */
export const middleAt = (at: Vec3) => (e: EdgeAt): boolean => dist3(e.mid, at) <= 1e-6;

/**
 * What stands on `now` of the edge whose midpoint was `at` on the body `was`: the edge itself while its middle is there
 * still, else what a cut left on the curve it had, both halves or one. None: no edge passes the point any more, or only
 * others do. A single edge through the point is taken as it is.
 */
export function standingEdges(kernel: Pick<GeometryKernel, "edgesAt">, was: Body, now: Body, at: Vec3): readonly EdgeAt[] {
  const there = kernel.edgesAt(now, at);
  if (there.length < 2) return there;
  const own = kernel.edgesAt(was, at);
  const had = own.find(middleAt(at)) ?? own[0];
  const like = had ? there.filter((x) => sameCurve(had, x)) : there;
  const uncut = like.find(middleAt(at));
  return uncut ? [uncut] : like;
}

/** Whether two edges, both through a point, run on one curve there: the same line, or circle, or another curve of one kind and
 *  direction. */
function sameCurve({ curve: a, dir }: EdgeAt, { curve: b, dir: other }: EdgeAt): boolean {
  if (dir && other && Math.abs(dot(dir, other)) <= 1 - 1e-9) return false;
  if (a.kind === "line") return b.kind === "line" && Math.abs(dot(unit(sub(a.b, a.a)), unit(sub(b.b, b.a)))) > 1 - 1e-9;
  if (a.kind === "other") return b.kind === "other" && a.type === b.type;
  return (b.kind === "circle" || b.kind === "arc") && dist3(a.center, b.center) <= 1e-6 && Math.abs(dot(a.normal, b.normal)) > 1 - 1e-9;
}
