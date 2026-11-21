// Tangency and curvature continuity (upstream Smooth) as planegcs holds them exactly, where a control point spline is in
// them through its end legs (spline.ts endLeg): a clamped B-spline leaves its end along its first leg, and its curvature
// there is zero exactly when its next control point lies on that line too. Upstream's own solver holds every pair by a
// residual over the sampled curve; planegcs has no such constraint, so model.ts (splineRefusal, smoothRefusal) admits
// only the pairs below. The constraint's id tags its first primitive; more take `<id>#<n>`, hidden ones `#<id>.<role>`.

import type { Vec2 } from "../kernel/types.js";
import { curveById, pointById, type SketchArc, type SketchConstraint, type SketchCurve, type SketchModel, type SketchSpline } from "./model.js";
import { endLeg, sharedEnd } from "./spline.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

const at = (m: SketchModel, id: string): Vec2 => pointById(m, id).pos;

/** An arc's counter-clockwise direction at its point `p`, as planegcs parametrises it. */
function arcDirection(m: SketchModel, a: SketchArc, p: string): Vec2 {
  const c = at(m, a.center), q = at(m, p);
  return [-(q[1] - c[1]), q[0] - c[0]];
}

/** 0 or π, whichever the angle from `u` to `v` is nearer. */
function nearestStraight(u: Vec2, v: Vec2): number {
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) > Math.PI / 2 ? Math.PI : 0;
}

/** Tangent with a control point spline at the end they share. */
export function splineTangentPrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "tangent" } }, driving: boolean): Primitive[] {
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  const shared = sharedEnd(m, a, b);
  // An end no longer shared (an edit moved it, or let go of the tie) holds nothing: the constraint is inert rather than
  // failing every later solve of the sketch, as planegcs.ts's line-and-arc tangency falls back to whole-curve tangency.
  if (!shared) return [];
  const [s, o, sEnd, oEnd] = a.type === "spline" ? [a, b, shared.a, shared.b] : [b as SketchSpline, a, shared.b, shared.a];
  const leg = endLeg(s, sEnd);
  if (o.type === "line") return [{ id: c.id, type: "point_on_line_pl", p_id: leg.next, l_id: o.id, driving }];
  if (o.type === "spline") {
    const other = endLeg(o, oEnd);
    return [{ id: c.id, type: "point_on_line_ppp", p_id: other.next, lp1_id: leg.end, lp2_id: leg.next, driving }];
  }
  if (o.type !== "arc") throw new RangeError("a control point spline is held tangent to a line, an arc or another control point spline");
  // The leg as a hidden line, tangent to the arc where they meet (FreeCAD's endpoint tangency, as planegcs.ts sharedEnd).
  const legLine = `#${c.id}.leg`;
  const u: Vec2 = [at(m, leg.next)[0] - at(m, leg.end)[0], at(m, leg.next)[1] - at(m, leg.end)[1]];
  return [
    { id: legLine, type: "line", p1_id: leg.end, p2_id: leg.next },
    { id: c.id, type: "angle_via_point", crv1_id: legLine, crv2_id: o.id, p_id: oEnd, angle: nearestStraight(u, arcDirection(m, o, oEnd)), driving },
  ];
}

/** Curvature continuity (upstream Smooth) of the pairs smoothRefusal admits. */
export function smoothPrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "smooth" } }, driving: boolean): Primitive[] {
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  const shared = sharedEnd(m, a, b);
  if (!shared) return [];
  // Two lines meeting at an end: parallel there is collinear, and neither bends.
  if (a.type === "line" && b.type === "line") return [{ id: c.id, type: "parallel", l1_id: a.id, l2_id: b.id, driving }];
  // Two arcs through one point with one centre: one circle there, tangent with equal curvature (not an S).
  if (a.type === "arc" && b.type === "arc") return [{ id: c.id, type: "p2p_coincident", p1_id: a.center, p2_id: b.center, driving }];
  const [l, s, sEnd] = lineAndSpline(a, b, shared);
  const leg = endLeg(s, sEnd);
  return [
    { id: c.id, type: "point_on_line_pl", p_id: leg.next, l_id: l.id, driving },
    ...(leg.after ? [{ id: `${c.id}#2`, type: "point_on_line_pl", p_id: leg.after, l_id: l.id, driving }] : []),
  ];
}

function lineAndSpline(a: SketchCurve, b: SketchCurve, shared: { a: string; b: string }): [SketchCurve, SketchSpline, string] {
  if (a.type === "line" && b.type === "spline" && b.control) return [a, b, shared.b];
  if (b.type === "line" && a.type === "spline" && a.control) return [b, a, shared.a];
  throw new RangeError("curvature continuity holds two lines, two arcs, or a line and a control point spline");
}
