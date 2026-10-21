// Sketch geometry as the UI draws and picks it, in sketch coordinates: curve polylines (lines, arcs, circles), the
// screen-space hit test of ui-egui viewport.rs `pick` for sketch entities (points within 8 px, curves within 6 px, the
// open sketch's 2 px more), and the read-only model view the core's measuring functions take.

import type { SketchView } from "../../ops/cadops";
import { arcAngles, curvePoints, type SketchCurve, type SketchModel } from "../../sketch/model";

export type P2 = readonly [number, number];
export type Projector = (p: P2) => { x: number; y: number } | null;

/** A sketch view read as a model: the core's measuring helpers only read it. */
export function asModel(sk: SketchView): SketchModel {
  return { points: sk.points as SketchModel["points"], curves: sk.curves as SketchCurve[], constraints: [...sk.constraints], counters: {} };
}

/** A finished sketch's standalone points (viewport.rs standalone_points, upstream #3267): placed with Point, not a
 *  curve's ends or centre, and not the origin; they can still be picked, so they stay drawn. */
export function standalonePoints(sk: SketchView): SketchView["points"] {
  const used = new Set(sk.curves.flatMap(curvePoints));
  return sk.points.filter((p) => p.id !== "origin" && !used.has(p.id));
}

export function pointAt(sk: SketchView, id: string): P2 | undefined {
  return sk.points.find((p) => p.id === id)?.pos;
}

/** A curve as a polyline: a line's two ends, an arc counter-clockwise from start to end, a circle closed. */
export function curvePolyline(sk: SketchView, c: SketchCurve, maxStep = Math.PI / 48): P2[] {
  if (c.type === "line") {
    const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
    return a && b ? [a, b] : [];
  }
  const ctr = pointAt(sk, c.center);
  if (!ctr) return [];
  let r: number, a0: number, a1: number;
  if (c.type === "circle") {
    r = c.r;
    a0 = 0;
    a1 = 2 * Math.PI;
  } else {
    const s = pointAt(sk, c.start);
    if (!s) return [];
    r = Math.hypot(s[0] - ctr[0], s[1] - ctr[1]);
    [a0, a1] = arcAngles(asModel(sk), c);
  }
  return arcPoints(ctr, r, a0, a1, maxStep);
}

export function arcPoints(c: P2, r: number, a0: number, a1: number, maxStep = Math.PI / 48): P2[] {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / maxStep));
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + ((a1 - a0) * i) / n;
    out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  return out;
}

/** The circle through three points (null when they are collinear). */
export function circumcircle(a: P2, b: P2, c: P2): { center: P2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const center: P2 = [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
  return { center, r: Math.hypot(center[0] - a[0], center[1] - a[1]) };
}

/** The arc from `a` to `b` through `t` as a polyline (sketch.arc.three_point's preview). */
export function arcThrough(a: P2, b: P2, t: P2): P2[] | null {
  const cc = circumcircle(a, t, b);
  if (!cc) return null;
  const ang = (q: P2) => Math.atan2(q[1] - cc.center[1], q[0] - cc.center[0]);
  const span = (from: number, to: number) => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a0 = ang(a);
  const ccw = span(a0, ang(t)) < span(a0, ang(b));
  return arcPoints(cc.center, cc.r, a0, ccw ? a0 + span(a0, ang(b)) : a0 - span(ang(b), a0));
}

export type SketchHit = { readonly kind: "point"; readonly id: string } | { readonly kind: "curve"; readonly id: string };

/** Distance in pixels from (x, y) to a projected polyline. */
export function polylineDistance(pts: readonly P2[], project: Projector, x: number, y: number): number {
  let best = Infinity;
  let prev: { x: number; y: number } | null = null;
  for (const p of pts) {
    const s = project(p);
    if (!s) {
      prev = null;
      continue;
    }
    if (prev) {
      const dx = s.x - prev.x, dy = s.y - prev.y, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - prev.x) * dx + (y - prev.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(prev.x + dx * t - x, prev.y + dy * t - y));
    }
    prev = s;
  }
  return best;
}

/** The sketch entity under (x, y): the nearest point within 8 px, else the nearest curve within 6 px (each 2 px
 *  more on the sketch being edited, viewport.rs pick). `points: false` leaves points out (curve-only picks). */
export function pickSketch(sk: SketchView, project: Projector, x: number, y: number, opts: { active?: boolean; points?: boolean; curves?: boolean } = {}): SketchHit | null {
  const bonus = opts.active === false ? 0 : 2;
  if (opts.points !== false) {
    let best: { id: string; d: number } | null = null;
    for (const p of sk.points) {
      const s = project(p.pos);
      if (!s) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d <= 8 + bonus && (!best || d < best.d)) best = { id: p.id, d };
    }
    if (best) return { kind: "point", id: best.id };
  }
  if (opts.curves !== false) {
    let best: { id: string; d: number } | null = null;
    for (const c of sk.curves) {
      const d = polylineDistance(curvePolyline(sk, c), project, x, y);
      if (d <= 6 + bonus && (!best || d < best.d)) best = { id: c.id, d };
    }
    if (best) return { kind: "curve", id: best.id };
  }
  return null;
}

/** Point-in-polygon (even-odd) for profile picks. */
export function insidePolygon(p: P2, poly: readonly P2[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

/** The profile of a sketch under a sketch point: the smallest outer loop containing it and none of whose holes does. */
export function profileAt(sk: SketchView, p: P2): number | null {
  let best: { i: number; area: number } | null = null;
  sk.profiles.forEach((pr, i) => {
    if (!insidePolygon(p, pr.outer) || pr.holes.some((h) => insidePolygon(p, h))) return;
    if (!best || pr.area < best.area) best = { i, area: pr.area };
  });
  return best ? (best as { i: number }).i : null;
}
