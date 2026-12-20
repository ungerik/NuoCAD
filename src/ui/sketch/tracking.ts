// Alignment guides from hovered references (ui-egui inference.rs Tracking, upstream b72165fd3 #7903, 313d2bdb4 #8694,
// cce337f83 #9105): hovering within 8 px of a circle's or arc's centre or a line's midpoint remembers it, and while a
// drawing tool waits for a point, a sketch point too (an end, a corner, a free point; not the origin). The two most
// recent references are kept: a third drops the oldest, and hovering the older one again swaps them. When the pointer is
// within 6 px of the horizontal or vertical through a reference, and more than 8 px from it, a dashed guide runs from the
// reference to the pointer's foot on that axis, with a 4 px ring at the reference. Near the point where the horizontal
// through one reference meets the vertical through the other, both guides end there. The guides are visual only: they
// move no point and add no constraint (upstream's snap onto that meeting point is a preference, off by default).
// Ctrl/Cmd or Alt (snapping off) and a drag hide them; leaving the sketch forgets the references. With Projected
// Geometries off, hidden linked geometry is no reference (upstream view.rs sketch_curve_visible: what is not on screen is
// never taken).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import type { SketchView } from "../../ops/cadops";
import { ORIGIN } from "../../sketch/model";
import { curveAt, pointAt, type P2, type Projector } from "../../sketch/geom";
import { lineMidpoint } from "./midpoints";

export type TrackRef = { readonly kind: "curve" | "point"; readonly id: string };

/** How near (px) the pointer wakes a reference, and how far from one a guide must reach to show. */
const WAKE_PX = 8;
/** How near (px) the pointer must be to a reference's axis for its guide to show. */
const AXIS_PX = 6;

export interface Tracking {
  readonly sketch: string | null;
  readonly anchor: TrackRef | null;
  readonly previous: TrackRef | null;
}

export const EMPTY_TRACKING: Tracking = { sketch: null, anchor: null, previous: null };

/** Where a reference is: a line's midpoint, a circle's, arc's or ellipse's centre, or a point (a spline has none). */
export function referencePoint(sk: SketchView, r: TrackRef): P2 | null {
  if (r.kind === "point") return r.id === ORIGIN ? null : (pointAt(sk, r.id) ?? null);
  const c = curveAt(sk, r.id);
  if (!c) return null;
  if (c.type === "line") return lineMidpoint(sk, c.id);
  if (c.type === "spline") return null;
  return pointAt(sk, c.center) ?? null;
}

const same = (a: TrackRef | null, b: TrackRef | null) => a !== null && b !== null && a.kind === b.kind && a.id === b.id;

/** Whether reference `r` is linked reference geometry (a projected curve or point). */
function linkedRef(sk: SketchView, r: TrackRef | null): boolean {
  return r !== null && (r.kind === "point" ? sk.points.find((p) => p.id === r.id) : curveAt(sk, r.id))?.link !== undefined;
}

/** The tracking after the pointer moved to `cursor` (screen) over `sk`, and the guides to draw (sketch coordinates).
 *  `skipLinked` (Projected Geometries off, tools.ts hidesLinked): hidden linked geometry wakes no reference, and one
 *  remembered from before is let go. */
export function track(t: Tracking, sk: SketchView, project: Projector, cursor: { x: number; y: number }, onPlane: P2 | null, points: boolean, skipLinked = false): { tracking: Tracking; guides: [P2, P2][] } {
  let anchor = t.sketch === sk.stepId ? t.anchor : null;
  let previous = t.sketch === sk.stepId ? t.previous : null;
  if (skipLinked && linkedRef(sk, previous)) previous = null;
  if (skipLinked && linkedRef(sk, anchor)) [anchor, previous] = [previous, null];
  // Without a drawing tool waiting, remembered points are let go.
  if (!points) {
    if (anchor?.kind === "point") anchor = null;
    if (previous?.kind === "point") previous = null;
    if (!anchor) [anchor, previous] = [previous, null];
  }
  // The nearest reference under the pointer: centres and midpoints first, then points.
  let nearest = WAKE_PX;
  let hit: TrackRef | null = null;
  const consider = (r: TrackRef) => {
    const p = referencePoint(sk, r), s = p && project(p);
    const d = s ? Math.hypot(s.x - cursor.x, s.y - cursor.y) : Infinity;
    if (d < nearest) (nearest = d), (hit = r);
  };
  for (const c of sk.curves) if (!(skipLinked && c.link !== undefined)) consider({ kind: "curve", id: c.id });
  if (points) for (const p of sk.points) if (p.id !== ORIGIN && !(skipLinked && p.link !== undefined)) consider({ kind: "point", id: p.id });
  if (hit) {
    if (same(previous, hit)) [anchor, previous] = [previous, anchor];
    else if (!same(anchor, hit)) [anchor, previous] = [hit, anchor];
  }
  if (anchor && !referencePoint(sk, anchor)) [anchor, previous] = [previous, null];
  if (previous && !referencePoint(sk, previous)) previous = null;
  const tracking: Tracking = { sketch: sk.stepId, anchor, previous };
  const a = anchor && referencePoint(sk, anchor);
  if (!a || !onPlane) return { tracking, guides: [] };
  const b = previous && referencePoint(sk, previous);
  const screen = (p: P2) => project(p);
  // Near the meeting of one reference's horizontal and the other's vertical, both guides end there.
  if (b && Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6) {
    let best: { d: number; at: P2 } | null = null;
    for (const at of [[a[0], b[1]], [b[0], a[1]]] as P2[]) {
      if (Math.hypot(at[0] - a[0], at[1] - a[1]) < 1e-6 || Math.hypot(at[0] - b[0], at[1] - b[1]) < 1e-6) continue;
      const s = screen(at);
      const d = s ? Math.hypot(s.x - cursor.x, s.y - cursor.y) : Infinity;
      if (d < WAKE_PX && (!best || d < best.d)) best = { d, at };
    }
    if (best) {
      const span = (from: P2): [P2, P2][] => {
        const f = screen(from), m = screen(best!.at);
        return f && m && Math.hypot(f.x - m.x, f.y - m.y) > WAKE_PX ? [[from, best!.at]] : [];
      };
      return { tracking, guides: [...span(a), ...span(b)] };
    }
  }
  const axis = (from: P2): [P2, P2][] => {
    const o = screen(from);
    if (!o) return [];
    let off = AXIS_PX;
    let end: P2 | null = null;
    for (const c of [[onPlane[0], from[1]], [from[0], onPlane[1]]] as P2[]) {
      const s = screen(c);
      if (!s) continue;
      const d = Math.hypot(s.x - cursor.x, s.y - cursor.y);
      if (Math.hypot(o.x - s.x, o.y - s.y) > WAKE_PX && d < off) (off = d), (end = c);
    }
    return end ? [[from, end]] : [];
  };
  return { tracking, guides: [...axis(a), ...(b ? axis(b) : [])] };
}

/** The viewport's tracking: the references kept and the guides the last pointer move laid out. */
export const useTracking = create<{ tracking: Tracking; guides: [P2, P2][] }>()(() => ({ tracking: EMPTY_TRACKING, guides: [] }));
