// Splines in the sketch model (upstream CurveKind::Spline, crates/sketch/src/model.rs, and the spline commands of
// crates/engine/src/cmd/sketch_create.rs): a spline's positions, its curve as a polyline or as exact Bézier pieces, and
// the checks upstream's add_curve makes. The curve maths are in curves.ts; this file knows the model's ids.

import type { Vec2 } from "../kernel/types.js";
import { MAX_BEZIER_DEGREE, MAX_SPLINE_POINTS, nearestOnPolyline, splineBeziers, splineEndTangent, splinePolyline, validatePeriodicPoints } from "./curves.js";
import type { ConstraintKind, SketchCurve, SketchModel, SketchSpline } from "./model.js";

/** The fit point spline's degree; a control point spline is cubic too (`sketch.spline.control_point`). */
export const SPLINE_DEGREE = 3;

/** The positions of a spline's points, in order (a periodic one's last is its first). */
export function splinePositions(m: SketchModel, s: SketchSpline): Vec2[] {
  return s.points.map((id) => {
    const p = m.points.find((x) => x.id === id);
    if (!p) throw new RangeError(`no sketch point ${id}`);
    return p.pos;
  });
}

/** The spline's curve sampled as a polyline from its start to its end. */
export function splineCurve(m: SketchModel, s: SketchSpline): Vec2[] {
  return splinePolyline(splinePositions(m, s), s.control, s.degree, s.periodic);
}

/** The spline's curve as exact Bézier pieces, in order (cubic for a fit spline, `degree + 1` points for a control one). */
export function splinePieces(m: SketchModel, s: SketchSpline): Vec2[][] {
  return splineBeziers(splinePositions(m, s), s.control, s.degree, s.periodic);
}

/** The unit direction the spline leaves its start in (`atEnd`: arrives at its end in); null when it has none. */
export function splineTangent(m: SketchModel, s: SketchSpline, atEnd: boolean): Vec2 | null {
  return splineEndTangent(splinePositions(m, s), s.control, s.periodic, atEnd);
}

/** The point of the spline's curve nearest `q`. */
export function nearestOnSpline(m: SketchModel, s: SketchSpline, q: Vec2): Vec2 {
  return nearestOnPolyline(splineCurve(m, s), q).point;
}

/** Upstream add_curve's checks of a spline: 2 to 500 points, degree 1 to 9, a periodic one a cubic fit spline that
 *  closes on its first point through three distinct points with chords of length; consecutive points differ. */
export function checkSpline(m: SketchModel, s: SketchSpline): void {
  if (s.points.length < 2 || s.points.length > MAX_SPLINE_POINTS + (s.periodic ? 1 : 0) || !(Number.isInteger(s.degree) && s.degree >= 1 && s.degree <= MAX_BEZIER_DEGREE)) {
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

export function isSpline(c: SketchCurve): c is SketchSpline {
  return c.type === "spline";
}

/** Why a constraint on a spline's curve is refused, or null. A spline's points are ordinary solver points and take every
 *  point constraint; its curve is not in the solver (planegcs has no natural cubic through fit points), so a constraint
 *  that names the curve itself (point on it, tangent, equal, concentric, a radius) is refused. */
export function splineRefusal(m: SketchModel, k: ConstraintKind): string | null {
  const spline = (id: string) => m.curves.find((c) => c.id === id)?.type === "spline";
  switch (k.kind) {
    case "point_on_curve": return spline(k.curve) ? `${k.curve} is a spline: a point cannot be held on its curve; constrain its fit or control points instead` : null;
    case "tangent": return spline(k.a) || spline(k.b) ? `${spline(k.a) ? k.a : k.b} is a spline: tangency to a spline is not supported yet` : null;
    case "equal": return spline(k.a) || spline(k.b) ? "equal needs two lines or two circles/arcs" : null;
    default: return null;
  }
}
