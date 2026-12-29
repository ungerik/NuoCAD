// Splines in the sketch model (upstream CurveKind::Spline, crates/sketch/src/model.rs, and the spline commands of
// crates/engine/src/cmd/sketch_create.rs): a spline's positions, its curve as a polyline or as exact Bézier pieces, and
// the checks upstream's add_curve makes. The curve maths are in curves.ts; this file knows the model's ids.

import type { Vec2 } from "../kernel/types.js";
import { fitSpans, len, MAX_BEZIER_DEGREE, MAX_SPLINE_POINTS, nearestOnPolyline, splineBeziers, splinePolyline, validatePeriodicPoints } from "./curves.js";
import { coincidentGroups, curveEnds, pointById, type ConstraintKind, type SketchCurve, type SketchModel, type SketchSpline } from "./model.js";

/** The fit point spline's degree; a control point spline is cubic too (`sketch.spline.control_point`). */
export const SPLINE_DEGREE = 3;

/** The positions of a spline's points, in order (a periodic one's last is its first). */
export function splinePositions(m: SketchModel, s: SketchSpline): Vec2[] {
  return s.points.map((id) => pointById(m, id).pos);
}

/** The spline's curve sampled as a polyline from its start to its end. */
export function splineCurve(m: SketchModel, s: SketchSpline): Vec2[] {
  return splinePolyline(splinePositions(m, s), s.control, s.degree, s.periodic);
}

/** The spline's curve as exact Bézier pieces, in order (cubic for a fit spline, `degree + 1` points for a control one). */
export function splinePieces(m: SketchModel, s: SketchSpline): Vec2[][] {
  return splineBeziers(splinePositions(m, s), s.control, s.degree, s.periodic);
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

/** The ends where curves `a` and `b` meet: an end of each in one coincident group (a shared point or a Coincident). */
export function sharedEnd(m: SketchModel, a: SketchCurve, b: SketchCurve): { a: string; b: string } | null {
  const ea = curveEnds(a), eb = curveEnds(b);
  if (!ea || !eb) return null;
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  for (const p of ea) {
    const q = eb.find((x) => root(x) === root(p));
    if (q !== undefined) return { a: p, b: q };
  }
  return null;
}

/** Whether constraint `k` holds nothing as the sketch stands: a Smooth, or a Tangent with a spline, whose curves no longer
 *  share an end (their Coincident was deleted, or an edit moved it). It waits there rather than fail every later solve. */
export function isApart(m: SketchModel, k: ConstraintKind): boolean {
  if (k.kind !== "smooth" && k.kind !== "tangent") return false;
  const a = m.curves.find((c) => c.id === k.a), b = m.curves.find((c) => c.id === k.b);
  if (!a || !b || (k.kind === "tangent" && a.type !== "spline" && b.type !== "spline")) return false;
  return !sharedEnd(m, a, b);
}

/** A control spline's end leg at its end `end`: the end point and the next control point, which carry its direction
 *  there (a clamped B-spline leaves along its first leg), and the one after, which with them carries its curvature. */
export function endLeg(s: SketchSpline, end: string): { end: string; next: string; after?: string } {
  const pts = s.points[0] === end ? s.points : [...s.points].reverse();
  return { end: pts[0]!, next: pts[1]!, ...(pts.length > 2 ? { after: pts[2]! } : {}) };
}

/** The unit direction a fit point spline (not periodic) leaves its end point `end` into its curve (upstream
 *  spline_end_tangent_mode: the natural cubic's derivative there), or null at no end or a degenerate one. It depends on
 *  every fit point (chord-length parameters). */
export function fitEndDirection(m: SketchModel, s: SketchSpline, end: string): Vec2 | null {
  if (s.control || s.periodic) return null;
  const spans = fitSpans(splinePositions(m, s));
  if (!spans.length) return null;
  const d: Vec2 | null = end === s.points[0] ? spans[0]![2] : end === s.points.at(-1) ? [-spans.at(-1)![3][0], -spans.at(-1)![3][1]] : null;
  // len, not Math.hypot: a recorded step keeps what this gives to the last bit, in every engine (curves.ts len).
  const l = d ? len(d[0], d[1]) : 0;
  return d && l > 1e-12 && Number.isFinite(l) ? [d[0] / l, d[1] / l] : null;
}

/** Why a constraint on a spline's curve is refused, or null. A spline's points are ordinary solver points and take every
 *  point constraint. What names its curve is refused, but where NuoCAD has the constraint: Tangent of a control point spline
 *  to a line, an arc or another control point spline at an end they share, and of a fit point spline (not periodic) to a
 *  line, an arc or a control point spline there. The solver could hold more, as upstream does (TODOS.md "What the sketch
 *  solver holds and NuoCAD does not offer"). */
export function splineRefusal(m: SketchModel, k: ConstraintKind): string | null {
  const curve = (id: string) => m.curves.find((c) => c.id === id);
  const spline = (id: string) => curve(id)?.type === "spline";
  switch (k.kind) {
    case "point_on_curve": return spline(k.curve) ? `${k.curve} is a spline: a point cannot be held on its curve; constrain its fit or control points instead` : null;
    case "tangent": {
      if (!spline(k.a) && !spline(k.b)) return null;
      const a = curve(k.a)!, b = curve(k.b)!;
      const fits = [a, b].filter((c): c is SketchSpline => c.type === "spline" && !c.control);
      if (fits.length === 2) return `${fits[0]!.id} and ${fits[1]!.id} are fit point splines: their directions at an end depend on all their points, so two of them take no tangency yet`;
      const kind = fits.length ? "a fit point spline" : "a control point spline";
      const periodic = fits.find((c) => c.periodic);
      if (periodic) return `${periodic.id} is a periodic spline: it has no end to be tangent at`;
      const other = [a, b].find((c) => c.type !== "spline");
      if (other && other.type !== "line" && other.type !== "arc") return `${kind} is held tangent to a line, an arc or ${fits.length ? "a" : "another"} control point spline, not to ${other.type === "circle" ? "a circle" : "an ellipse"}`;
      if (!sharedEnd(m, a, b)) return `${kind} is held tangent only where it and the other curve share an end`;
      return null;
    }
    case "equal": return spline(k.a) || spline(k.b) ? "equal needs two lines or two circles/arcs" : null;
    default: return null;
  }
}

/** Upstream Smooth's checks and the pairs NuoCAD offers (curvature continuity where two curves share an end):
 *  two lines (collinear), two arcs (one centre), a line and a control point spline (its next two control points on the
 *  line); a line and an arc never are, and a fit point spline, an ellipse or a circle takes none yet. */
export function smoothRefusal(m: SketchModel, k: ConstraintKind): string | null {
  if (k.kind !== "smooth") return null;
  const a = m.curves.find((c) => c.id === k.a), b = m.curves.find((c) => c.id === k.b);
  if (!a || !b) return null;
  if (a.id === b.id || !sharedEnd(m, a, b)) return "curvature continuity needs two curves sharing an end point";
  const kinds = [a, b].map((c) => (c.type === "spline" ? (c.control ? "control" : "fit") : c.type)).sort().join("+");
  switch (kinds) {
    case "line+line":
    case "arc+arc":
    case "control+line": return null;
    case "arc+line": return "a line and an arc cannot be curvature continuous: a line does not bend";
    default:
      return kinds.includes("fit") ? "a fit point spline's curvature at an end depends on all its points: it takes no curvature continuity yet"
        : kinds.includes("control") ? "a control point spline is held curvature continuous with a line only (its curvature to an arc or another spline is not linear in its points)"
        : "curvature continuity needs two curves sharing an end point";
  }
}
