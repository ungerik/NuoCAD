// A sketch's 3D curves in the view (step W1 of docs/plans/2026-12-18-3d-sketches.md), as upstream's sketch3d.rs `show`
// and view.rs `sketch_lines` draw them at b01cd951: the curves as the sketch's own lines, the drawn points of the sketch
// being edited as 6 px squares, a control point spline's control polygon dashed under them. Their points are in world
// coordinates already (views.ts sketchesOf), so they are projected as they are, not through the sketch's frame.

import type { Vec3 } from "../../kernel/types";
import type { SketchView, WireView } from "../../ops/cadops";
import { ACTIVE_PICK_BONUS_PX, POINT_PICK_PX, type SketchHit } from "../../sketch/geom";
import { isPointWire as isPointWireModel } from "../../sketch/wire";

/** A world point's screen position (view.ts project), null when it is behind the camera. */
export type WorldProjector = (p: Vec3) => { x: number; y: number } | null;

/** How far (px) a click reaches a 3D curve, as a sketch curve (geom.ts CURVE_PICK_PX). */
const WIRE_PICK_PX = 6;

export function wiresOf(sk: SketchView): readonly WireView[] {
  return sk.wires ?? [];
}

/** Whether `id` names one of the sketch's 3D curves or points. */
export function isWireId(sk: SketchView, id: string): boolean {
  return wiresOf(sk).some((w) => w.id === id);
}

/** A 3D point (`q<n>`): one fit point, no line. */
export function isPointWire(w: WireView): boolean {
  return isPointWireModel(w);
}

/** The control polygon of each control point spline (sketch3d.rs control_polygons). */
export function controlPolygons(sk: SketchView): Vec3[][] {
  return wiresOf(sk).flatMap((w) => (w.control !== undefined && w.fit.length > 1 ? [[...w.fit]] : []));
}

/** Every drawn point: each curve's fit (or control) points and each 3D point (sketch3d.rs drawn_points). */
export function drawnPoints(sk: SketchView): { wire: string; index: number; at: Vec3 }[] {
  return wiresOf(sk).flatMap((w) => w.fit.map((at, index) => ({ wire: w.id, index, at })));
}

/** World bounds of the 3D curves (view.rs sketch_bounds), for Fit. */
export function wireBounds(sk: SketchView): Vec3[] {
  return wiresOf(sk).flatMap((w) => [...w.pts]);
}

/** Screen-space distance from (x, y) to the segment a–b. */
export function segmentDistance(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }, x: number, y: number): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
  return Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
}

/** The 3D point or curve under (x, y): the nearest 3D point within POINT_PICK_PX, else the nearest curve within
 *  WIRE_PICK_PX (each ACTIVE_PICK_BONUS_PX more on the sketch being edited). A point is picked as a point, a curve by
 *  its id; its inner points are moved by `sketch.move3d` (step W3), not picked here. `points` and `curves` false leave that kind
 *  out, as pickSketch's do, so a point left out does not hide the curve under it. */
export function pickWire(sk: SketchView, project: WorldProjector, x: number, y: number, opts: { active?: boolean; points?: boolean; curves?: boolean } = {}): (SketchHit & { d: number }) | null {
  const bonus = opts.active === false ? 0 : ACTIVE_PICK_BONUS_PX;
  let point: { id: string; d: number } | null = null;
  let curve: { id: string; d: number } | null = null;
  for (const w of wiresOf(sk)) {
    if (isPointWire(w)) {
      if (opts.points === false) continue;
      const s = project(w.fit[0]!);
      const d = s ? Math.hypot(s.x - x, s.y - y) : Infinity;
      if (d <= POINT_PICK_PX + bonus && (!point || d < point.d)) point = { id: w.id, d };
      continue;
    }
    if (opts.curves === false) continue;
    let best = Infinity;
    let prev = w.pts.length ? project(w.pts[0]!) : null;
    for (let i = 1; i < w.pts.length; i++) {
      const s = project(w.pts[i]!);
      if (prev && s) best = Math.min(best, segmentDistance(prev, s, x, y));
      prev = s;
    }
    if (best <= WIRE_PICK_PX + bonus && (!curve || best < curve.d)) curve = { id: w.id, d: best };
  }
  if (point) return { kind: "point", id: point.id, d: point.d };
  return curve ? { kind: "curve", id: curve.id, d: curve.d } : null;
}
