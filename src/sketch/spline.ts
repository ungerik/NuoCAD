// Splines in the sketch model (upstream CurveKind::Spline, crates/sketch/src/model.rs, and the spline commands of
// crates/engine/src/cmd/sketch_create.rs): a spline's positions, its curve as a polyline or as exact Bézier pieces, and
// the checks upstream's add_curve makes. The curve maths are in curves.ts; this file knows the model's ids.

import type { Vec2 } from "../kernel/types.js";
import { endToEnd, fitSpans, len, MAX_BEZIER_DEGREE, MAX_SPLINE_POINTS, nearestOnPolyline, splineBeziers, splinePolyline, validatePeriodicPoints } from "./curves.js";
import { coincidentGroups, curveEnds, pointById, type ConstraintKind, type SketchCurve, type SketchModel, type SketchSpline } from "./model.js";

/** The fit point spline's degree; a control point spline is cubic too (`sketch.spline.control_point`). */
export const SPLINE_DEGREE = 3;

/** The positions of a spline's points, in order (a periodic one's last is its first). */
export function splinePositions(m: SketchModel, s: SketchSpline): Vec2[] {
  return s.points.map((id) => pointById(m, id).pos);
}

/** The positions of a fit spline's tangent handles, one for each fit point but a periodic one's last; none without any. */
export function handlePositions(m: SketchModel, s: SketchSpline): Vec2[] | undefined {
  return s.handles?.map((id) => pointById(m, id).pos);
}

/** The spline's curve sampled as a polyline from its start to its end. */
export function splineCurve(m: SketchModel, s: SketchSpline): Vec2[] {
  return splinePolyline(splinePositions(m, s), s.control, s.degree, s.periodic, s.weights, handlePositions(m, s));
}

/** The spline's curve as exact Bézier pieces, in order (cubic for a fit spline, `degree + 1` points for a control one). Those
 *  of a spline with weights are rational: take splineCourse, which gives the weights with them. */
export function splinePieces(m: SketchModel, s: SketchSpline): Vec2[][] {
  return splineBeziers(splinePositions(m, s), s.control, s.degree, s.periodic, s.weights !== undefined, handlePositions(m, s));
}

/** The spline's exact pieces with their weights, where it has any: the one form every reader of its curve takes. */
export function splineCourse(m: SketchModel, s: SketchSpline): { pieces: Vec2[][]; weights?: number[][] } {
  return { pieces: splinePieces(m, s), ...(s.weights ? { weights: endToEnd(s.weights, s.degree) } : {}) };
}

/** Largest weight of a point; the least is one divided by it. */
const MAX_WEIGHT = 1e6;

/** How full the conic `s` is (rho, between 0 and 1: 0.5 a parabola, less an ellipse's arc, more a hyperbola's), or null for
 *  a spline that is no conic: one piece of degree 2 whose ends weigh 1. */
export function conicRho(s: SketchSpline): number | null {
  const w = s.weights;
  return w?.length === 3 && s.degree === 2 && w[0] === 1 && w[2] === 1 ? w[1]! / (1 + w[1]!) : null;
}

/** The point of the spline's curve nearest `q`. */
export function nearestOnSpline(m: SketchModel, s: SketchSpline, q: Vec2): Vec2 {
  return nearestOnPolyline(splineCurve(m, s), q).point;
}

/** Upstream add_curve's checks of a spline: 2 to 500 points (a periodic one's closing point among them), degree 1 to 9,
 *  a periodic one a cubic fit spline that closes on its first point through three distinct points with chords of
 *  length; consecutive points differ. */
export function checkSpline(m: SketchModel, s: SketchSpline): void {
  if (s.periodic && s.points.length > MAX_SPLINE_POINTS) throw new RangeError(`a periodic spline takes up to ${MAX_SPLINE_POINTS - 1} points: its closing point on the first is its ${MAX_SPLINE_POINTS}th`);
  if (s.points.length < 2 || s.points.length > MAX_SPLINE_POINTS || !(Number.isInteger(s.degree) && s.degree >= 1 && s.degree <= MAX_BEZIER_DEGREE)) {
    throw new RangeError(`a spline needs 2 to ${MAX_SPLINE_POINTS} points and degree 1 to ${MAX_BEZIER_DEGREE}`);
  }
  if (s.weights) {
    if (!s.control || s.periodic) throw new RangeError("only a control point spline has weights");
    if (s.weights.length !== s.points.length || (s.points.length - 1) % s.degree !== 0) throw new RangeError("a spline with weights has one for each point, and the points of whole Bézier pieces");
    if (!s.weights.every((w) => w >= 1 / MAX_WEIGHT && w <= MAX_WEIGHT)) throw new RangeError(`a weight is between ${1 / MAX_WEIGHT} and ${MAX_WEIGHT}`);
  }
  if (s.handles) {
    const n = s.periodic ? s.points.length - 1 : s.points.length;
    if (s.control) throw new RangeError("only a fit point spline has tangent handles");
    if (s.handles.length !== n || new Set([...s.handles, ...s.points.slice(0, n)]).size !== 2 * n) throw new RangeError("a spline with tangent handles has one of its own for each fit point");
  }
  const pos = splinePositions(m, s);
  for (let i = 1; i < pos.length; i++) {
    if (s.points[i] === s.points[i - 1] || Math.hypot(pos[i]![0] - pos[i - 1]![0], pos[i]![1] - pos[i - 1]![1]) < 1e-9) throw new RangeError("consecutive points must differ");
  }
  if (s.periodic) {
    if (s.control || s.degree !== SPLINE_DEGREE) throw new RangeError("periodic mode requires a cubic fit spline");
    if (s.points[0] !== s.points[s.points.length - 1]) throw new RangeError("a periodic spline ends on its first point");
    validatePeriodicPoints(pos);
  }
}

/** Why two consecutive points of a spline cannot be in one place. */
export function consecutiveTogether(id: string): string {
  return `that would put two consecutive points of spline ${id} on one another`;
}

/** Why spline `s` no longer makes a curve where an edit left its points (two consecutive ones on one another, or a
 *  periodic one unable to close: checkSpline refuses either when it is drawn), or null. Every spline is drawn to its
 *  profile from its points, so one such spline would leave the sketch without profiles. */
export function splineDefect(m: SketchModel, s: SketchSpline): string | null {
  const pos = splinePositions(m, s);
  for (let i = 1; i < pos.length; i++) {
    if (Math.hypot(pos[i]![0] - pos[i - 1]![0], pos[i]![1] - pos[i - 1]![1]) < 1e-9) return consecutiveTogether(s.id);
  }
  if (!s.periodic) return null;
  try {
    validatePeriodicPoints(pos);
    return null;
  } catch (e) {
    return `that would leave periodic spline ${s.id} unable to close: ${(e as Error).message}`;
  }
}

/** The point that is an end of both `a` and `b`, or null. */
export function sharedPoint(a: SketchCurve, b: SketchCurve): string | null {
  const eb = curveEnds(b);
  return curveEnds(a)?.find((p) => eb?.includes(p)) ?? null;
}

/** The ends where curves `a` and `b` meet: a point they share, else an end of each in one coincident group. Where they meet
 *  at both ends a Tangent is held at the one found first, as in the solver (upstream touch_point). */
export function sharedEnd(m: SketchModel, a: SketchCurve, b: SketchCurve): { a: string; b: string } | null {
  const ea = curveEnds(a), eb = curveEnds(b);
  if (!ea || !eb) return null;
  const shared = sharedPoint(a, b);
  if (shared !== null) return { a: shared, b: shared };
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  for (const p of ea) {
    const q = eb.find((x) => root(x) === root(p));
    if (q !== undefined) return { a: p, b: q };
  }
  return null;
}

/** The points that define curve `c` and lie on it: a fit point spline's, and the end of an ellipse's major axis. */
export function ownPoints(c: SketchCurve): readonly string[] {
  return c.type === "ellipse" ? [c.major] : c.type === "spline" && !c.control ? c.points : [];
}

/** The ends where a Smooth of `a` and `b` is held: sharedEnd, but ends that one Coincident ties go before those joined through
 *  other points (upstream smooth_ends). */
export function smoothEnd(m: SketchModel, a: SketchCurve, b: SketchCurve): { a: string; b: string } | null {
  if (sharedPoint(a, b) === null) {
    const tied = (p: string, q: string) => m.constraints.some(({ kind: k }) => k.kind === "coincident" && ((k.a === p && k.b === q) || (k.a === q && k.b === p)));
    for (const p of curveEnds(a) ?? []) for (const q of curveEnds(b) ?? []) if (tied(p, q)) return { a: p, b: q };
  }
  return sharedEnd(m, a, b);
}

/** Whether constraint `k` holds nothing as the sketch stands: a Smooth whose curves no longer share an end (their Coincident
 *  was deleted, or an edit moved it). It waits there rather than fail every later solve, and sketch.solve and its glyph
 *  say so (inactiveConstraints). A Tangent goes on holding: its curves then touch anywhere along them. */
export function isApart(m: SketchModel, k: ConstraintKind): boolean {
  if (k.kind !== "smooth") return false;
  const a = m.curves.find((c) => c.id === k.a), b = m.curves.find((c) => c.id === k.b);
  return a !== undefined && b !== undefined && !sharedEnd(m, a, b);
}

/** A control spline's end leg at its end `end`: the end point and the next control point, which carry its direction
 *  there (a clamped B-spline leaves along its first leg), and the one after, which with them carries its curvature. */
export function endLeg(s: SketchSpline, end: string): { end: string; next: string; after?: string } {
  const pts = s.points[0] === end ? s.points : [...s.points].reverse();
  return { end: pts[0]!, next: pts[1]!, ...(pts.length > 2 ? { after: pts[2]! } : {}) };
}

/** The unit direction a fit point spline (not periodic) leaves its end point `end` into its curve (upstream
 *  spline_end_tangent_mode: the natural cubic's derivative there, or towards its tangent handle), or null at no end or a
 *  degenerate one. Without handles it depends on every fit point (chord-length parameters). */
export function fitEndDirection(m: SketchModel, s: SketchSpline, end: string): Vec2 | null {
  if (s.control || s.periodic) return null;
  const at = end === s.points[0] ? 0 : end === s.points.at(-1) ? s.points.length - 1 : null;
  if (at === null) return null;
  let d: Vec2 | null;
  if (s.handles) {
    // Either end's handle lies on the curve's side of it.
    const p = pointById(m, end).pos, h = pointById(m, s.handles[at]!).pos;
    d = [h[0] - p[0], h[1] - p[1]];
  } else {
    const spans = fitSpans(splinePositions(m, s));
    if (!spans.length) return null;
    d = at === 0 ? spans[0]![2] : [-spans.at(-1)![3][0], -spans.at(-1)![3][1]];
  }
  // len, not Math.hypot: a recorded step keeps what this gives to the last bit, in every engine (curves.ts len).
  const l = d ? len(d[0], d[1]) : 0;
  return d && l > 1e-12 && Number.isFinite(l) ? [d[0] / l, d[1] / l] : null;
}

/** The constraints that hold nothing as the sketch stands (isApart), which its glyphs and the solve's report show. */
export function inactiveConstraints(m: SketchModel): string[] {
  return m.constraints.flatMap((k) => (!k.driven && isApart(m, k.kind) ? [k.id] : []));
}

/** Why a constraint on a spline's curve is refused, or null. A point is held on the curve and a Tangent touches it, at an
 *  end it shares or anywhere along it, as upstream; a spline has no length or radius that Equal could compare. */
export function splineRefusal(m: SketchModel, k: ConstraintKind): string | null {
  const spline = (id: string) => m.curves.find((c) => c.id === id)?.type === "spline";
  return k.kind === "equal" && (spline(k.a) || spline(k.b)) ? "equal needs two lines or two circles/arcs" : null;
}

/** The highest degree of a control point spline whose curvature at an end the solver reads exactly (upstream end_curvature). */
const SMOOTH_DEGREE = 3;

/** Why a Smooth (curvature continuity where two curves share an end) is refused, or null: upstream's checks, and the pairs
 *  that no solve can hold. */
export function smoothRefusal(m: SketchModel, k: ConstraintKind): string | null {
  if (k.kind !== "smooth") return null;
  const a = m.curves.find((c) => c.id === k.a), b = m.curves.find((c) => c.id === k.b);
  if (!a || !b) return null;
  if (a.id === b.id || !sharedEnd(m, a, b)) return "curvature continuity needs two curves sharing an end point";
  const pair = [a, b], rational = pair.find((c) => c.type === "spline" && c.weights);
  if (rational) return `${rational.id} is a conic or another curve whose points have weights: Curvature holds splines without weights, lines and arcs; draw a control point spline instead`;
  const has = (type: SketchCurve["type"]) => pair.some((c) => c.type === type);
  const fit = pair.find((c) => c.type === "spline" && !c.control && !c.handles);
  if (has("arc") && has("line")) return "a line and an arc cannot be curvature continuous: a line does not bend";
  if (has("arc") && fit) return `${fit.id} is a fit point spline, which ends straight: it cannot be curvature continuous with an arc; give it tangent handles (sketch.spline.handles) or draw a control point spline instead`;
  const high = has("line") ? undefined : pair.find((c): c is SketchSpline => c.type === "spline" && c.control && c.degree > SMOOTH_DEGREE);
  if (high) return `${high.id} has degree ${high.degree}: a control point spline of a degree above ${SMOOTH_DEGREE} is held curvature continuous with a line only`;
  return null;
}
