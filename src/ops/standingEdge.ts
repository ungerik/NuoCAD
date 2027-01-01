/**
 * The edge a step names as its body stands now. An edge is found again by the midpoint it had, and other edges can pass
 * that point too: where a later cut ends the edge there, or where another wall of a sheet touches it. Upstream has no such
 * step: it follows the edge through each operation's history.
 */

import { dist3, dot, sub, unit } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Body, EdgeAt, EdgeCurve, Vec3 } from "../kernel/types.js";

/** Whether `at` is the middle of the edge. */
export const middleAt = (at: Vec3) => (e: EdgeAt): boolean => dist3(e.mid, at) <= 1e-6;

/**
 * What stands on `now` of the edge whose midpoint was `at` on the body `was`: the edge itself while its middle is there
 * still, else what a cut left on the curve it had, both halves or one. None: no edge passes the point any more, or only
 * others do. A single edge through the point is taken as it is.
 */
export function standingEdges(kernel: Pick<Kernel, "take">, was: Body, now: Body, at: Vec3): readonly EdgeAt[] {
  const there = kernel.take({ op: "edgesAt", body: now, at });
  if (there.length < 2) return there;
  const own = kernel.take({ op: "edgesAt", body: was, at });
  const had = own.find(middleAt(at)) ?? own[0];
  const like = had ? there.filter((x) => sameCurve(had, x)) : there;
  const uncut = like.find(middleAt(at));
  return uncut ? [uncut] : like;
}

/** Whether two edges, both through a point, run on one curve there: the same line, or circle, or another curve of one kind and
 *  direction. The centre of a flat arc is only as good as its three points tell it (at 10 m radius over 100 mm, about
 *  1e-5 mm), so an arc is on a circle by its own points, not by its centre. */
function sameCurve({ curve: a, dir }: EdgeAt, { curve: b, dir: other }: EdgeAt): boolean {
  if (dir && other && Math.abs(dot(dir, other)) <= 1 - 1e-9) return false;
  if (a.kind === "line") return b.kind === "line" && Math.abs(dot(unit(sub(a.b, a.a)), unit(sub(b.b, b.a)))) > 1 - 1e-9;
  if (a.kind === "other") return b.kind === "other" && a.type === b.type;
  if ((b.kind !== "circle" && b.kind !== "arc") || Math.abs(dot(a.normal, b.normal)) <= 1 - 1e-9) return false;
  if (b.kind === "circle") return a.kind === "circle" ? dist3(a.center, b.center) <= 1e-6 && Math.abs(a.r - b.r) <= 1e-6 : onCircle(a, b);
  return onCircle(b, a);
}

/** Whether the ends and the middle of an arc lie on a circle, or on the circle of an arc that it is a part of. */
function onCircle(arc: EdgeCurve & { kind: "arc" }, c: EdgeCurve & { kind: "circle" | "arc" }): boolean {
  const r = c.kind === "circle" ? c.r : dist3(c.center, c.mid);
  return [arc.a, arc.mid, arc.b].every((p) => Math.abs(dist3(p, c.center) - r) <= 1e-6 && Math.abs(dot(sub(p, c.center), c.normal)) <= 1e-6);
}
