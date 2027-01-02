// A sketch curve as a shape to cut and meet, ported from solidcraft's crates/sketch/src/shape.rs (Shape, param_on, point,
// intersections, intersections_within) with Trim's on_bounded: a segment, a circle from an angle counter-clockwise
// through a sweep, or a spline's or an ellipse's exact pieces. Trim, Break and Extend (modify.ts), the corners
// (corners.ts) and the offsets (offset.ts) share it.

import type { Vec2 } from "../kernel/types.js";
import { dist, isEndless, pointById, sub, type SketchCurve, type SketchModel } from "./model.js";
import { freeAt, freeMeetsCircle, freeMeetsFree, freeMeetsLine, freeNearest, type FreeCurve } from "./profiles-freeform.js";
import { splineCourse } from "./spline.js";
import { ellipseQuarters } from "./ellipse.js";

/** Within this (mm) a point is on a curve or at another point (upstream TOL * 10). */
export const CUT_TOL = 1e-6;
const TAU = 2 * Math.PI;
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const perp = (a: Vec2): Vec2 => [-a[1], a[0]];
const angle = (a: Vec2): number => Math.atan2(a[1], a[0]);

/** A curve's carrier and its bounded part: a segment `a`→`b` (t in [0, 1]), or a circle about `c` from angle `start`
 *  counter-clockwise through `sweep` (t is the angle past `start`; a whole circle sweeps 2π). */
export type AnalyticShape = { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2; /** It runs on past both (model.ts isEndless). */ readonly endless?: true } | { readonly kind: "round"; readonly c: Vec2; readonly r: number; readonly start: number; readonly sweep: number };

/** An analytic shape, or a spline or an ellipse as its exact pieces, t from 0 to their count (profiles-freeform.ts). A
 *  free shape cuts and stops other curves; it is not itself trimmed, broken or extended yet (modify.ts SPLINE_UNCUT). */
export type Shape = AnalyticShape | { readonly kind: "free"; readonly fc: FreeCurve };

const norm = (a: number) => ((a % TAU) + TAU) % TAU;

export function shapeOf(m: SketchModel, c: SketchCurve): Shape {
  if (c.type === "spline") return { kind: "free", fc: { ...splineCourse(m, c), closed: c.periodic } };
  if (c.type === "ellipse") return { kind: "free", fc: { ...ellipseQuarters(m, c), closed: true } };
  if (c.type === "line") return { kind: "line", a: pointById(m, c.start).pos, b: pointById(m, c.end).pos, ...(isEndless(c) ? { endless: true } : {}) };
  const ctr = pointById(m, c.center).pos;
  if (c.type === "circle") return { kind: "round", c: ctr, r: c.r, start: 0, sweep: TAU };
  const s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
  const start = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]);
  const sweep = norm(Math.atan2(e[1] - ctr[1], e[0] - ctr[0]) - start);
  return { kind: "round", c: ctr, r: dist(ctr, s), start, sweep: sweep < 1e-12 ? TAU : sweep };
}

export const isFull = (sh: Shape): boolean => (sh.kind === "round" && sh.sweep >= TAU - 1e-12) || (sh.kind === "free" && sh.fc.closed);
export const range = (sh: Shape): [number, number] => (sh.kind === "line" ? [0, 1] : sh.kind === "free" ? [0, sh.fc.pieces.length] : [0, sh.sweep]);

export function pointOf(sh: Shape, t: number): Vec2 {
  if (sh.kind === "free") return freeAt(sh.fc, t);
  if (sh.kind === "line") return [sh.a[0] + (sh.b[0] - sh.a[0]) * t, sh.a[1] + (sh.b[1] - sh.a[1]) * t];
  return [sh.c[0] + sh.r * Math.cos(sh.start + t), sh.c[1] + sh.r * Math.sin(sh.start + t)];
}

/** The parameter of `p` on the carrier (the angle past the start, in [0, 2π), on a circle). */
export function paramOf(sh: Shape, p: Vec2): number {
  if (sh.kind === "free") return freeNearest(sh.fc, p).u;
  if (sh.kind === "round") return norm(Math.atan2(p[1] - sh.c[1], p[0] - sh.c[0]) - sh.start);
  const d = sub(sh.b, sh.a), l2 = d[0] ** 2 + d[1] ** 2;
  return l2 > 0 ? ((p[0] - sh.a[0]) * d[0] + (p[1] - sh.a[1]) * d[1]) / l2 : 0;
}

/** The distance from `p` to the carrier (the whole line or circle). */
function carrierDist(sh: Shape, p: Vec2): number {
  if (sh.kind === "free") return freeNearest(sh.fc, p).d;
  if (sh.kind === "round") return Math.abs(dist(sh.c, p) - sh.r);
  const d = sub(sh.b, sh.a), l = Math.hypot(d[0], d[1]);
  return l > 0 ? Math.abs((p[0] - sh.a[0]) * d[1] - (p[1] - sh.a[1]) * d[0]) / l : dist(sh.a, p);
}

/** The parameter of `p` on the bounded curve, its ends included; null off it (upstream on_bounded). */
export function onBounded(sh: Shape, p: Vec2): number | null {
  if (sh.kind === "free") {
    const { u, d } = freeNearest(sh.fc, p);
    return d <= CUT_TOL ? u : null;
  }
  if (carrierDist(sh, p) > CUT_TOL) return null;
  const t = paramOf(sh, p);
  if (isFull(sh) || (sh.kind === "line" && sh.endless)) return t;
  const slack = CUT_TOL / Math.max(sh.kind === "line" ? dist(sh.a, sh.b) : sh.r, 1e-12);
  if (sh.kind === "round" && t > sh.sweep + slack && TAU - t <= slack) return 0; // just before the start
  return t >= -slack && t <= range(sh)[1] + slack ? t : null;
}

/** Where two carriers meet, a touch within `tol` counting as one point (upstream intersections_within: a line or circle
 *  the solver made tangent touches within rounding noise, #588, #5074). Trim, Break and Extend cut with it. */
export function intersectionsWithin(p: Shape, q: Shape, tol = CUT_TOL): Vec2[] {
  if (p.kind === "free" || q.kind === "free") {
    const [f, o] = p.kind === "free" ? [p.fc, q] : [(q as Shape & { kind: "free" }).fc, p];
    return o.kind === "free" ? freeMeetsFree(f, o.fc) : o.kind === "line" ? freeMeetsLine(f, o.a, o.b, tol) : freeMeetsCircle(f, o.c, o.r, tol);
  }
  if (p.kind === "line" && q.kind === "line") {
    const d1 = sub(p.b, p.a), d2 = sub(q.b, q.a), den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-12 * Math.hypot(...d1) * Math.hypot(...d2)) return [];
    const w = sub(q.a, p.a), t = (w[0] * d2[1] - w[1] * d2[0]) / den;
    return [pointOf(p, t)];
  }
  if (p.kind === "round" && q.kind === "line") return intersectionsWithin(q, p, tol);
  if (p.kind === "line" && q.kind === "round") {
    const d = sub(p.b, p.a), l = Math.hypot(d[0], d[1]);
    if (!(l > 0)) return [];
    const u: Vec2 = [d[0] / l, d[1] / l], w = sub(q.c, p.a);
    const along = w[0] * u[0] + w[1] * u[1], off = Math.abs(w[0] * u[1] - w[1] * u[0]);
    const foot: Vec2 = [p.a[0] + u[0] * along, p.a[1] + u[1] * along];
    if (off > q.r + tol) return [];
    if (off >= q.r - tol) return [foot];
    const h = Math.sqrt(q.r * q.r - off * off);
    return [[foot[0] - u[0] * h, foot[1] - u[1] * h], [foot[0] + u[0] * h, foot[1] + u[1] * h]];
  }
  if (p.kind !== "round" || q.kind !== "round") return [];
  const d = dist(p.c, q.c);
  if (d < 1e-12 || d > p.r + q.r + tol || d < Math.abs(p.r - q.r) - tol) return [];
  const a = (p.r * p.r - q.r * q.r + d * d) / (2 * d);
  const u: Vec2 = [(q.c[0] - p.c[0]) / d, (q.c[1] - p.c[1]) / d], base: Vec2 = [p.c[0] + u[0] * a, p.c[1] + u[1] * a];
  const h2 = p.r * p.r - a * a;
  if (h2 <= tol * Math.max(p.r, 1)) return [base];
  const h = Math.sqrt(h2);
  return [[base[0] - u[1] * h, base[1] + u[0] * h], [base[0] + u[1] * h, base[1] - u[0] * h]];
}

/** Where two carriers meet, exactly (upstream intersections: whole lines and circles; callers pick by range). A touch is
 *  no point unless the roots meet: an offset's joints and its self-crossing check take the crossings as they come. */
export function intersections(x: AnalyticShape, y: AnalyticShape): Vec2[] {
  if (x.kind === "line" && y.kind === "line") {
    const r = sub(x.b, x.a), s = sub(y.b, y.a), den = cross(r, s);
    if (Math.abs(den) < 1e-12 * Math.hypot(...r) * Math.hypot(...s)) return [];
    return [add(x.a, scale(r, cross(sub(y.a, x.a), s) / den))];
  }
  if (x.kind === "round" && y.kind === "round") {
    const dv = sub(y.c, x.c), d = Math.hypot(...dv);
    if (d < 1e-12 || d > x.r + y.r || d < Math.abs(x.r - y.r)) return [];
    const a = (x.r * x.r - y.r * y.r + d * d) / (2 * d), h = Math.sqrt(Math.max(0, x.r * x.r - a * a));
    const mid = add(x.c, scale(dv, a / d)), n = scale(perp(dv), 1 / d);
    return [add(mid, scale(n, h)), sub(mid, scale(n, h))];
  }
  const [l, c] = x.kind === "line" ? [x, y as Extract<AnalyticShape, { kind: "round" }>] : [y as Extract<AnalyticShape, { kind: "line" }>, x];
  const d = sub(l.b, l.a), f = sub(l.a, c.c);
  const qa = dot(d, d), qb = 2 * dot(f, d), qc = dot(f, f) - c.r * c.r, disc = qb * qb - 4 * qa * qc;
  if (qa < 1e-24 || disc < 0) return [];
  const sq = Math.sqrt(disc);
  return [add(l.a, scale(d, (-qb - sq) / (2 * qa))), add(l.a, scale(d, (-qb + sq) / (2 * qa)))];
}

/** The parameter of `p` strictly inside a shape, `tol` from its ends (upstream Shape::param_on); null off it. */
export function paramOn(sh: AnalyticShape, p: Vec2, tol: number): number | null {
  if (sh.kind === "line") {
    const d = sub(sh.b, sh.a), l2 = dot(d, d);
    if (l2 < 1e-24) return null;
    const t = dot(sub(p, sh.a), d) / l2, q = add(sh.a, scale(d, t)), l = Math.sqrt(l2);
    return dist(q, p) <= tol && t * l > tol && (1 - t) * l > tol ? t : null;
  }
  if (Math.abs(dist(p, sh.c) - sh.r) > tol) return null;
  const off = norm(angle(sub(p, sh.c)) - sh.start), angTol = tol / Math.max(sh.r, 1e-12);
  if (sh.sweep >= TAU - 1e-12) return off;
  return off > angTol && off < sh.sweep - angTol ? off : null;
}
