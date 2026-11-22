// Ellipses in the sketch model (upstream CurveKind::Ellipse, crates/sketch/src/model.rs, and sketch_create.rs ellipse):
// the curve's exact pieces (Sketch::exact_segs: four rational quadratic Béziers, weight 1/√2, between the axis ends), its
// polyline, the nearest point, and which constraints may name it. The maths are in curves.ts.

import type { Vec2 } from "../kernel/types.js";
import { ellipsePolyline, len, nearestOnPolyline } from "./curves.js";
import { pointById, type ConstraintKind, type SketchEllipse, type SketchLine, type SketchModel } from "./model.js";

/** The ellipse's centre, the end of its major axis and the radius across it. */
export function ellipseFrame(m: SketchModel, e: SketchEllipse): { c: Vec2; major: Vec2; r: number } {
  return { c: pointById(m, e.center).pos, major: pointById(m, e.major).pos, r: e.r };
}

/** Upstream exact_segs of an ellipse: the quarter from each axis end to the next, counter-clockwise from the major end,
 *  as a rational quadratic Bézier (the apex where the quarter's end tangents meet, weight 1/√2). Points and weights. */
export function ellipseQuarters(m: SketchModel, e: SketchEllipse): { pieces: Vec2[][]; weights: number[][] } {
  const { c, major, r } = ellipseFrame(m, e);
  const u: Vec2 = [major[0] - c[0], major[1] - c[1]], a = len(u[0], u[1]);
  const v: Vec2 = [(-u[1] / a) * r, (u[0] / a) * r];
  const corners: Vec2[] = [[c[0] + u[0], c[1] + u[1]], [c[0] + v[0], c[1] + v[1]], [c[0] - u[0], c[1] - u[1]], [c[0] - v[0], c[1] - v[1]]];
  const w = Math.SQRT1_2;
  const pieces = corners.map((p, i) => {
    const q = corners[(i + 1) % 4]!;
    return [p, [p[0] + q[0] - c[0], p[1] + q[1] - c[1]] as Vec2, q];
  });
  return { pieces, weights: pieces.map(() => [1, w, 1]) };
}

/** The ellipse as a closed polyline (upstream ellipse_polyline). */
export function ellipseCurve(m: SketchModel, e: SketchEllipse): Vec2[] {
  const { c, major, r } = ellipseFrame(m, e);
  return ellipsePolyline(c, major, r);
}

/** The point of the ellipse nearest `q`: the nearest sample, then Newton on the angle. */
export function nearestOnEllipse(m: SketchModel, e: SketchEllipse, q: Vec2): Vec2 {
  const { c, major, r } = ellipseFrame(m, e);
  const u: Vec2 = [major[0] - c[0], major[1] - c[1]], a = len(u[0], u[1]);
  const ux: Vec2 = [u[0] / a, u[1] / a], vy: Vec2 = [-ux[1], ux[0]];
  // In the ellipse's own frame: x along the major axis, y across it.
  const d: Vec2 = [q[0] - c[0], q[1] - c[1]];
  const x = d[0] * ux[0] + d[1] * ux[1], y = d[0] * vy[0] + d[1] * vy[1];
  const poly = ellipsePolyline([0, 0], [a, 0], r);
  const near = nearestOnPolyline(poly, [x, y]).point;
  let t = Math.atan2(near[1] / r, near[0] / a);
  for (let i = 0; i < 30; i++) {
    const px = a * Math.cos(t), py = r * Math.sin(t), dx = -a * Math.sin(t), dy = r * Math.cos(t);
    const g = (px - x) * dx + (py - y) * dy;
    const h = dx * dx + dy * dy + (px - x) * -px + (py - y) * -py;
    if (!(Math.abs(h) > 1e-300)) break;
    const step = g / h;
    t -= step;
    if (Math.abs(step) < 1e-15) break;
  }
  const px = a * Math.cos(t), py = r * Math.sin(t);
  return [c[0] + ux[0] * px + vy[0] * py, c[1] + ux[1] * px + vy[1] * py];
}

/** The construction axis lines of ellipse `e` (upstream Sketch::ellipse_axis_lines): lines its centre bisects (a driving
 *  Midpoint), the major one ending at its major end, the minor one ending at a point held on the ellipse. */
export function ellipseAxisLines(m: SketchModel, e: SketchEllipse): { major?: string; minor?: string } {
  const held = m.constraints.flatMap((k) => (!k.driven && k.kind.kind === "midpoint" && k.kind.point === e.center ? [k.kind.curve] : []));
  const lines = m.curves.filter((c): c is SketchLine => c.type === "line" && held.includes(c.id));
  const on = (q: string) => m.constraints.some((k) => !k.driven && k.kind.kind === "point_on_curve" && k.kind.point === q && k.kind.curve === e.id);
  const major = lines.find((l) => l.start === e.major || l.end === e.major)?.id;
  const minor = lines.find((l) => l.id !== major && (on(l.start) || on(l.end)))?.id;
  return { ...(major ? { major } : {}), ...(minor ? { minor } : {}) };
}

/** The ellipse whose axis line `l` is (upstream Sketch::ellipse_of_axis), if any. */
export function ellipseOfAxis(m: SketchModel, l: string): string | undefined {
  if (m.curves.find((c) => c.id === l)?.type !== "line") return undefined;
  return m.curves.find((e) => {
    if (e.type !== "ellipse") return false;
    const axes = ellipseAxisLines(m, e);
    return axes.major === l || axes.minor === l;
  })?.id;
}

/** Why a constraint naming an ellipse's curve is refused, or null. planegcs solves its own ellipse: a point on it, a
 *  line tangent to it and its minor radius (a radius dimension, as upstream) are held, and Equal holds two ellipses'
 *  minor radii equal (NuoCAD's own: upstream refuses it, and its Mirror leaves a copied ellipse's radius free);
 *  Concentric, a diameter, Equal to a circle or an arc and tangency to anything but a line are not ported. */
export function ellipseRefusal(m: SketchModel, k: ConstraintKind): string | null {
  const ellipse = (id: string) => m.curves.find((c) => c.id === id)?.type === "ellipse";
  const type = (id: string) => m.curves.find((c) => c.id === id)?.type;
  switch (k.kind) {
    case "tangent": {
      if (!ellipse(k.a) && !ellipse(k.b)) return null;
      const other = ellipse(k.a) ? k.b : k.a;
      return type(other) === "line" ? null : `${ellipse(k.a) ? k.a : k.b} is an ellipse: it is held tangent to a line only`;
    }
    case "equal": return ellipse(k.a) !== ellipse(k.b) ? `${ellipse(k.a) ? k.a : k.b} is an ellipse: Equal holds it to another ellipse only` : null;
    case "concentric": return ellipse(k.a) || ellipse(k.b) ? `${ellipse(k.a) ? k.a : k.b} is an ellipse: Concentric is not ported for ellipses` : null;
    case "diameter": return ellipse(k.curve) ? `${k.curve} is an ellipse: dimension its minor radius (a radius dimension) instead` : null;
    default: return null;
  }
}
