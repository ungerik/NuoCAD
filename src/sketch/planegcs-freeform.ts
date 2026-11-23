// Tangency and curvature continuity (upstream Smooth) as planegcs holds them exactly, where a control point spline is in
// them through its end legs (spline.ts endLeg): a clamped B-spline leaves its end along its first leg, and its curvature
// there is zero exactly when its next control point lies on that line too. Upstream's own solver holds every pair by a
// residual over the sampled curve; planegcs has no such constraint, so model.ts (splineRefusal, smoothRefusal) admits
// only the pairs below. The constraint's id tags its first primitive; more take `<id>#<n>`, hidden ones `#<id>.<role>`.
// A fit point spline's end direction depends on every fit point (spline.ts fitEndDirection), which no planegcs primitive
// expresses: a Tangent to it holds the other curve at the direction the solve starts from, and planegcs.ts solves again
// while that direction moves (solveFollowingFitEnds below).

import type { Vec2 } from "../kernel/types.js";
import { curveById, pointById, type SketchArc, type SketchConstraint, type SketchCurve, type SketchModel, type SketchSpline } from "./model.js";
import { endLeg, fitEndDirection, sharedEnd } from "./spline.js";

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

/** The angle among `base + k·π` nearest `now` (radians). */
function nearestTurn(base: number, now: number): number {
  const k = Math.round((now - base) / Math.PI);
  return base + k * Math.PI;
}

const angleOf = (v: Vec2): number => Math.atan2(v[1], v[0]);

/** The fit point spline of a Tangent and the other curve, with the ends they share; null when neither is a fit point
 *  spline or no end is shared. */
function fitTangent(m: SketchModel, c: SketchConstraint): { fit: SketchSpline; fitEnd: string; other: SketchCurve; otherEnd: string } | null {
  if (c.kind.kind !== "tangent") return null;
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  const isFit = (x: SketchCurve): x is SketchSpline => x.type === "spline" && !x.control;
  if (!isFit(a) && !isFit(b)) return null;
  const shared = sharedEnd(m, a, b);
  if (!shared) return null;
  return isFit(a) ? { fit: a, fitEnd: shared.a, other: b, otherEnd: shared.b } : { fit: b as SketchSpline, fitEnd: shared.b, other: a, otherEnd: shared.a };
}

/** The vector of the other curve that the fit spline's direction holds, from its points: a line's own direction, an arc's
 *  radius at the shared end (square to its direction there), a control point spline's end leg. */
function heldVector(m: SketchModel, other: SketchCurve, otherEnd: string): { from: string; to: string; square: boolean } {
  if (other.type === "line") return { from: other.start, to: other.end, square: false };
  if (other.type === "arc") return { from: other.center, to: otherEnd, square: true };
  if (other.type === "spline" && other.control) {
    const leg = endLeg(other, otherEnd);
    return { from: leg.end, to: leg.next, square: false };
  }
  throw new RangeError("a fit point spline is held tangent to a line, an arc or a control point spline");
}

/** Tangent with a fit point spline at the end they share: the other curve's held vector at the spline's direction there
 *  as the solve starts (or square to it for an arc), along or against it as it stands now. */
function fitTangentPrims(m: SketchModel, c: SketchConstraint, driving: boolean): Primitive[] {
  const t = fitTangent(m, c);
  if (!t) return [];
  const dir = fitEndDirection(m, t.fit, t.fitEnd);
  if (!dir) return [];
  const v = heldVector(m, t.other, t.otherEnd);
  const now = angleOf([at(m, v.to)[0] - at(m, v.from)[0], at(m, v.to)[1] - at(m, v.from)[1]]);
  const angle = nearestTurn(angleOf(dir) + (v.square ? Math.PI / 2 : 0), now);
  return [{ id: c.id, type: "p2p_angle", p1_id: v.from, p2_id: v.to, angle, driving }];
}

/** The end directions of the sketch's fit point spline Tangents, in constraint order (null where one has none). */
function fitDirections(m: SketchModel): (Vec2 | null)[] {
  return m.constraints.flatMap((c) => {
    if (c.driven) return [];
    const t = fitTangent(m, c);
    return t ? [fitEndDirection(m, t.fit, t.fitEnd)] : [];
  });
}

/** Whether the sketch holds a Tangent to a fit point spline (the solve then follows its direction). */
export function hasFitTangents(m: SketchModel): boolean {
  return m.constraints.some((c) => !c.driven && fitTangent(m, c) !== null);
}

/** Most solves a fit point spline's moving direction takes, and how far (sine of the angle) it may still move in the
 *  last one: each pass holds the direction it starts from exactly, so the Tangent holds to that much. */
const FIT_TANGENT_PASSES = 8;
const FIT_TANGENT_TOL = 1e-10;

/** Solves `m` with `solve` again while a fit point spline Tangent's direction moved under the last solve (a fit point
 *  dragged, a dimension on one). The first pass solves as asked, holding the direction it starts from; the next ones hold
 *  the fit splines' points where that pass put them (`solve`'s argument), so only the other curves turn to the
 *  spline's new direction: left free, the spline's end moved to meet the held direction and turned it back the other
 *  way, pass after pass. A pass that fails, or directions that do not settle, leave the sketch as it was and fail. */
export function solveFollowingFitEnds<R extends { status: "ok" | "failed"; conflicting: readonly string[]; dof: number; redundant: readonly string[] }>(m: SketchModel, solve: (hold: readonly string[]) => R): R {
  if (!hasFitTangents(m)) return solve([]);
  const before = structuredClone({ points: m.points, curves: m.curves });
  const moved = (a: (Vec2 | null)[], b: (Vec2 | null)[]) =>
    a.length !== b.length || a.some((u, i) => {
      const v = b[i];
      return !u || !v ? u !== v : Math.abs(u[0] * v[1] - u[1] * v[0]) > FIT_TANGENT_TOL || u[0] * v[0] + u[1] * v[1] < 0;
    });
  const splinePoints = [...new Set(m.constraints.flatMap((c) => (c.driven ? [] : (fitTangent(m, c)?.fit.points ?? []))))];
  let held = fitDirections(m);
  let r = solve([]);
  for (let pass = 1; r.status === "ok"; pass++) {
    const now = fitDirections(m);
    if (!moved(held, now)) break;
    if (pass >= FIT_TANGENT_PASSES) {
      const ids = m.constraints.filter((c) => !c.driven && fitTangent(m, c) !== null).map((c) => c.id);
      r = { ...r, status: "failed", dof: -1, redundant: [], conflicting: ids };
      break;
    }
    held = now;
    r = solve(splinePoints);
  }
  if (r.status !== "ok") {
    m.points = before.points;
    m.curves = before.curves;
  }
  return r;
}

/** Tangent with a control point spline at the end they share, or with a fit point spline (fitTangentPrims). */
export function splineTangentPrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "tangent" } }, driving: boolean): Primitive[] {
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  if ((a.type === "spline" && !a.control) || (b.type === "spline" && !b.control)) return fitTangentPrims(m, c, driving);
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
