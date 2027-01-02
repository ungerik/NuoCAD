// Snapping while sketch geometry is dragged, ported from ui-egui drag_snap.rs (find, moving_points, release): the dragged
// point (or a dragged line's ends) snaps to another point within 8 px, else to a line's middle within 8 px, else onto a
// curve within 6 px, and otherwise lines up horizontally and vertically with other points within 6 px (each axis on its
// own, with a dashed guide). Letting go on a point, a midpoint or a curve adds the matching constraint in the drag's own
// step (sketch.drag `constraint`, upstream sketch.drag_end's); lining up adds none. Ctrl/Cmd or Alt held suppresses it
// (prefs.rs suppress_sketch_snap, default CTRL_ALT).
//
// NuoCAD adaptations: ends tied to a moving point by a Coincident (NuoCAD joins drawn ends with Coincident constraints,
// where upstream shares the point) move with it, so they and their curves are no targets; and a selection's circles and
// arcs slide whole (src/sketch/drag.ts), so their points are no targets either, though only lines' ends snap, as upstream.

import type { SketchView } from "../../ops/cadops";
import { coincidentGroups, curvePoints } from "../../sketch/model";
import { asModel, type P2 } from "../../sketch/geom";
import { nearestOn, type SnapCurve } from "./snap";

export type DragSnapTarget =
  /** Another point (its id): Coincident on release. */
  | { readonly kind: "point"; readonly id: string }
  /** The middle of a line (its id): MidPoint on release. */
  | { readonly kind: "mid"; readonly id: string }
  /** On a curve (its id): Coincident (point on curve) on release. */
  | { readonly kind: "on"; readonly id: string }
  /** Lined up with other points: no constraint. */
  | { readonly kind: "align" };

export interface DragSnap {
  /** The moving point that snapped. */
  readonly point: string;
  /** Where it goes. */
  readonly at: P2;
  /** The move added to the cursor's. */
  readonly offset: P2;
  readonly target: DragSnapTarget;
  /** The dashed guides of lining up, sketch coordinates. */
  readonly guides: readonly (readonly [P2, P2])[];
}

/** Snap distances, in screen pixels (drag_snap.rs). */
const POINT_PX = 8;
const CURVE_PX = 6;
const ALIGN_PX = 6;

const SNAP_LABELS: Readonly<Record<DragSnapTarget["kind"], string>> = { point: "Pt", mid: "Mid", on: "On", align: "" };

/** The glyph a snap shows beside its ring (drag_snap.rs Snap::label). */
export function snapLabel(s: DragSnap): string {
  return SNAP_LABELS[s.target.kind];
}

/**
 * The points a drag of `entities` (the grabbed point or curve id, then the selection dragged with it) moves and snaps
 * (`own`), and the points that are no targets (`exclude`): those moving, and every point of a curve one of them is on
 * (drag_snap.rs moving_points). Only lines slide whole; a circle or arc grabbed alone changes its radius, so it has no
 * point that snaps. A point held at the middle of a line moves with a line whose ends both move, and a dragged point
 * held at a line's middle takes the line along (#10086). `exclude` also names the curves a moving point is already held
 * on (a point-on-curve constraint): sliding the point along one would snap onto it and tie the point there twice.
 */
export function movingPoints(sk: SketchView, entities: readonly string[]): { own: string[]; exclude: Set<string> } {
  const hasPoint = (id: string) => sk.points.some((p) => p.id === id);
  const own = new Set<string>();
  /** Points a drag with a selection slides besides `own`: its circles' and arcs' (src/sketch/drag.ts plan). */
  const slid = new Set<string>();
  for (const e of entities) {
    if (hasPoint(e)) {
      own.add(e);
      continue;
    }
    const c = sk.curves.find((x) => x.id === e);
    if (c?.type === "line") [c.start, c.end].forEach((q) => own.add(q));
    else if (c && entities.length > 1) curvePoints(c).forEach((q) => slid.add(q));
  }
  const middles = sk.constraints.flatMap((k) => {
    if (k.driven || k.kind.kind !== "midpoint") return [];
    const l = sk.curves.find((x) => x.id === (k.kind as { curve: string }).curve);
    return l?.type === "line" ? [[k.kind.point, l.start, l.end] as const] : [];
  });
  for (const [p, a, b] of middles) if (own.has(a) && own.has(b)) own.add(p);
  const moved = new Set([...own, ...slid]);
  for (const [p, a, b] of middles) if (own.has(p)) moved.add(a).add(b);
  // Ends tied to a moving point by a Coincident move with it.
  const groups = coincidentGroups(asModel(sk));
  const tied = new Set([...moved].map((q) => groups.get(q) ?? q));
  for (const p of sk.points) if (tied.has(groups.get(p.id) ?? p.id)) moved.add(p.id);
  const exclude = new Set(moved);
  for (const c of sk.curves) {
    const pts = curvePoints(c);
    if (pts.some((q) => moved.has(q))) pts.forEach((q) => exclude.add(q));
  }
  // An end joined by a Coincident to an excluded one is the same corner (upstream shares the point), so it and the
  // curves on it are no targets either: a dragged line's free end let go there would squash the line.
  const corners = new Set([...exclude].map((q) => groups.get(q) ?? q));
  for (const p of sk.points) if (corners.has(groups.get(p.id) ?? p.id)) exclude.add(p.id);
  for (const k of sk.constraints) if (!k.driven && (k.kind.kind === "point_on_curve" || k.kind.kind === "point_along") && own.has(k.kind.point)) exclude.add(k.kind.curve);
  return { own: sk.points.filter((p) => own.has(p.id)).map((p) => p.id), exclude };
}

/** Whether a point is locked where it is: fixed, or held by a Fix (model.rs point_locked). */
export function pointLocked(sk: Pick<SketchView, "points" | "constraints">, id: string): boolean {
  return sk.points.some((p) => p.id === id && p.fixed) || sk.constraints.some((k) => k.kind.kind === "fix" && k.kind.point === id);
}

/**
 * The best snap for the points in `moving` (each id and where the cursor's move puts it), `px` millimetres per pixel
 * (drag_snap.rs find): points first, then midpoints, then curves, each the nearest; else lining up. Points in `exclude`
 * are no targets, nor are curves using one or named in it.
 */
export function findDragSnap(sk: Pick<SketchView, "points" | "curves">, curves: readonly SnapCurve[], moving: readonly (readonly [string, P2])[], exclude: ReadonlySet<string>, px: number): DragSnap | null {
  if (!moving.length || !(px > 0 && Number.isFinite(px))) return null;
  const targets = sk.points.filter((p) => !exclude.has(p.id));
  const freeIds = new Set(sk.curves.filter((c) => !exclude.has(c.id) && !curvePoints(c).some((q) => exclude.has(q))).map((c) => c.id));
  const shapes = curves.filter((c) => freeIds.has(c.id));
  /** The nearest snap of one kind within `reach`: `candidates` gives where a moving point at `p` could go. */
  const nearest = (reach: number, candidates: (p: P2) => (readonly [P2, DragSnapTarget])[]): DragSnap | null => {
    let best: { dist: number; snap: DragSnap } | null = null;
    for (const [point, p] of moving) {
      for (const [at, target] of candidates(p)) {
        const dist = Math.hypot(p[0] - at[0], p[1] - at[1]);
        if (dist < reach && (!best || dist < best.dist)) best = { dist, snap: { point, at, offset: [at[0] - p[0], at[1] - p[1]], target, guides: [] } };
      }
    }
    return best?.snap ?? null;
  };
  const points = targets.map((t) => [t.pos, { kind: "point", id: t.id }] as const);
  const mids = shapes.flatMap((c) => (c.type === "line" && c.a && c.b ? [[[(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2] as P2, { kind: "mid", id: c.id }] as const] : []));
  return (
    nearest(POINT_PX * px, () => points) ??
    nearest(POINT_PX * px, () => mids) ??
    nearest(CURVE_PX * px, (p) => shapes.flatMap((c) => {
      const q = nearestOn(c, p);
      return q ? [[q, { kind: "on", id: c.id }] as const] : [];
    })) ??
    alignSnap(targets, moving, ALIGN_PX * px)
  );
}

/** Lining up: the nearest horizontal and the nearest vertical alignment within `tol`, each on its own axis. */
function alignSnap(targets: readonly { pos: P2 }[], moving: readonly (readonly [string, P2])[], tol: number): DragSnap | null {
  type Line = { dist: number; mi: string; p: P2; t: P2 };
  let h: Line | null = null;
  let v: Line | null = null;
  for (const [mi, p] of moving) {
    for (const { pos: t } of targets) {
      const dy = Math.abs(p[1] - t[1]), dx = Math.abs(p[0] - t[0]);
      if (dy < tol && dx > tol && (!h || dy < h.dist)) h = { dist: dy, mi, p, t };
      if (dx < tol && dy > tol && (!v || dx < v.dist)) v = { dist: dx, mi, p, t };
    }
  }
  const mi = h?.mi ?? v?.mi;
  if (mi === undefined) return null;
  const offset: [number, number] = [v ? v.t[0] - v.p[0] : 0, h ? h.t[1] - h.p[1] : 0];
  const base = moving.find((m) => m[0] === mi)![1];
  const at: P2 = [base[0] + offset[0], base[1] + offset[1]];
  // Each guide runs from the point lined up with to the moving point that lines up with it, where the snap puts it (both
  // alignments move it; on a dragged line they may be its two ends).
  const guides: (readonly [P2, P2])[] = [];
  if (h) guides.push([h.t, [h.p[0] + offset[0], h.t[1]]]);
  if (v) guides.push([v.t, [v.t[0], v.p[1] + offset[1]]]);
  return { point: mi, at, offset, target: { kind: "align" }, guides };
}

/** The constraint of the snap a drag lets go on, as sketch.drag `constraint` takes it (drag_snap.rs release): none for
 *  lining up. */
export function releaseConstraint(s: DragSnap | null): { command: string; params: Record<string, string> } | null {
  if (!s) return null;
  switch (s.target.kind) {
    case "point":
    case "on": return { command: "sketch.constraint.coincident", params: { a: s.point, b: s.target.id } };
    case "mid": return { command: "sketch.constraint.midpoint", params: { point: s.point, line: s.target.id } };
    case "align": return null;
  }
}
