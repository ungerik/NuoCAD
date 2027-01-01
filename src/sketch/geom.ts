// Sketch geometry as the UI draws and picks it, in sketch coordinates: curve polylines (lines, arcs, circles, splines), the
// screen-space hit test of ui-egui viewport.rs `pick` for sketch entities (points within 8 px, curves within 6 px, the
// open sketch's 2 px more), and the read-only model view the core's measuring functions take.

import type { SketchView } from "../ops/cadops";
import { arcAnglesAt, circumcircle, curvePoints, ORIGIN, type SketchCurve, type SketchModel } from "./model";
import { splineCurve } from "./spline";
import { ellipseCurve } from "./ellipse";
import { insidePolygon } from "../geom/polygon";

export type P2 = readonly [number, number];
export type Projector = (p: P2) => { x: number; y: number } | null;

/** A sketch view read as a model, sharing its arrays and offsets: the core's measuring helpers only read it (a caller
 *  that runs a command on it copies what the command changes, as Trim's dry run does). */
export function asModel(sk: SketchView): SketchModel {
  const m: SketchModel = { points: sk.points as SketchModel["points"], curves: sk.curves as SketchCurve[], constraints: [...sk.constraints], counters: {} };
  if (sk.offsets) m.offsets = sk.offsets as NonNullable<SketchModel["offsets"]>;
  return m;
}

/** A finished sketch's standalone points (viewport.rs standalone_points, upstream #3267): placed with Point, not a
 *  curve's ends or centre, and not the origin; they can still be picked, so they stay drawn. */
export function standalonePoints(sk: SketchView): SketchView["points"] {
  const used = new Set(sk.curves.flatMap(curvePoints));
  return sk.points.filter((p) => p.id !== ORIGIN && !used.has(p.id));
}

/** Where each id stands in a list of a sketch view, built once per list: the UI reads a snapshot's lists and changes
 *  none of them, so hover and pick, which look points and curves up for every curve on every pointer move, stay linear. */
const indexes = new WeakMap<readonly { readonly id: string }[], { readonly length: number; readonly at: Map<string, number> }>();

/** The entry `id` of `list` (the first, as `find` gives it), through its index; a list that changed length since is
 *  indexed again, and an entry not where the index says is looked for the slow way. */
function byId<T extends { readonly id: string }>(list: readonly T[], id: string): T | undefined {
  let ix = indexes.get(list);
  if (!ix || ix.length !== list.length) {
    const at = new Map<string, number>();
    list.forEach((x, i) => at.has(x.id) || at.set(x.id, i));
    ix = { length: list.length, at };
    indexes.set(list, ix);
  }
  const i = ix.at.get(id);
  const x = i === undefined ? undefined : list[i];
  return x?.id === id ? x : i === undefined ? undefined : list.find((y) => y.id === id);
}

export function pointAt(sk: SketchView, id: string): P2 | undefined {
  return byId(sk.points, id)?.pos;
}

/** The curve `id` of the sketch. */
export function curveAt(sk: SketchView, id: string): SketchCurve | undefined {
  return byId(sk.curves, id);
}

/** How far past the drawing an endless line is drawn, as a share of the drawing's longer side. */
const PAST_DRAWING = 0.25;
const drawings = new WeakMap<readonly unknown[], { readonly mid: P2; readonly reach: number }>();

/** An endless line through `a` and `b` as it is drawn: across everything in the sketch and a quarter past it. */
function acrossDrawing(sk: SketchView, a: P2, b: P2): P2[] {
  let box = drawings.get(sk.curves);
  if (!box) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const take = (p: P2, r = 0) => ((x0 = Math.min(x0, p[0] - r)), (y0 = Math.min(y0, p[1] - r)), (x1 = Math.max(x1, p[0] + r)), (y1 = Math.max(y1, p[1] + r)));
    for (const p of sk.points) take(p.pos);
    for (const c of sk.curves) {
      const at = c.type === "circle" || c.type === "ellipse" ? pointAt(sk, c.center) : undefined;
      if (at) take(at, (c as { r: number }).r);
    }
    box = { mid: [(x0 + x1) / 2, (y0 + y1) / 2], reach: Math.max(Math.hypot(x1 - x0, y1 - y0) / 2, 5) * (1 + 2 * PAST_DRAWING) };
    drawings.set(sk.curves, box);
  }
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(l > 1e-9)) return [a, b];
  const d: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], foot = (box.mid[0] - a[0]) * d[0] + (box.mid[1] - a[1]) * d[1];
  const from = Math.min(foot - box.reach, 0), to = Math.max(foot + box.reach, l);
  return [[a[0] + d[0] * from, a[1] + d[1] * from], [a[0] + d[0] * to, a[1] + d[1] * to]];
}

/** A curve as a polyline: an endless line across the drawing (acrossDrawing), a line's two ends, an arc counter-clockwise from start to end, a circle closed. */
export function curvePolyline(sk: SketchView, c: SketchCurve, maxStep = Math.PI / 48): P2[] {
  if (c.type === "spline") return splineCurve(asModel(sk), c);
  if (c.type === "ellipse") return ellipseCurve(asModel(sk), c);
  if (c.type === "line") {
    const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
    return a && b ? (c.lineType === "infinite" ? acrossDrawing(sk, a, b) : [a, b]) : [];
  }
  const ctr = pointAt(sk, c.center);
  if (!ctr) return [];
  let r: number, a0: number, a1: number;
  if (c.type === "circle") {
    r = c.r;
    a0 = 0;
    a1 = 2 * Math.PI;
  } else {
    const s = pointAt(sk, c.start), e = pointAt(sk, c.end);
    if (!s || !e) return [];
    r = Math.hypot(s[0] - ctr[0], s[1] - ctr[1]);
    [a0, a1] = arcAnglesAt(ctr, s, e);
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

/** The arc from `a` to `b` through `t` as a polyline (sketch.arc.three_point's preview): none where the command refuses
 *  (collinear points, a circle too large), as both use the model's circumcircle. */
export function arcThrough(a: P2, b: P2, t: P2): P2[] | null {
  const cc = circumcircle(a, t, b);
  if (!cc) return null;
  const ang = (q: P2) => Math.atan2(q[1] - cc.center[1], q[0] - cc.center[0]);
  const span = (from: number, to: number) => (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a0 = ang(a);
  const ccw = span(a0, ang(t)) < span(a0, ang(b));
  return arcPoints(cc.center, cc.r, a0, ccw ? a0 + span(a0, ang(b)) : a0 - span(ang(b), a0));
}

/** Where four points of the sketch plane land, as a text: they fix the plane's whole projection onto the screen, so two
 *  projectors with equal texts put every point of the plane alike. Null when one of them is not on screen: the rest do
 *  not tell the projection, and nothing may be kept by it. */
export function planeOnScreen(project: Projector): string | null {
  const at = ([[0, 0], [1, 0], [0, 1], [1, 1]] as P2[]).map(project);
  return at.includes(null) ? null : at.map((s) => `${s!.x},${s!.y}`).join(";");
}

type Pixel = { readonly x: number; readonly y: number };

/** A sketch as one projector puts it on screen: its points, and its curves as polylines with the pixels they span. */
interface SketchOnScreen {
  readonly plane: string | null;
  readonly points: readonly (Pixel | null)[];
  readonly curves: readonly { readonly line: readonly (Pixel | null)[]; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }[];
}

/** Each sketch view as it was last put on screen: the pointer moves far more often than the sketch or the camera does. A
 *  sketch view is a snapshot's, which nothing changes. */
const onScreen = new WeakMap<SketchView, SketchOnScreen>();

function sketchOnScreen(sk: SketchView, project: Projector): SketchOnScreen {
  const plane = planeOnScreen(project);
  const last = onScreen.get(sk);
  if (last && plane !== null && last.plane === plane) return last;
  const now: SketchOnScreen = {
    plane,
    points: sk.points.map((p) => project(p.pos)),
    curves: sk.curves.map((c) => {
      const line = curvePolyline(sk, c).map(project);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const s of line) if (s) x0 = Math.min(x0, s.x), y0 = Math.min(y0, s.y), x1 = Math.max(x1, s.x), y1 = Math.max(y1, s.y);
      return { line, x0, y0, x1, y1 };
    }),
  };
  onScreen.set(sk, now);
  return now;
}

export type SketchHit = { readonly kind: "point"; readonly id: string } | { readonly kind: "curve"; readonly id: string };

/** Distance in pixels from (x, y) to a polyline on screen, broken where a point is not on it. */
function pixelDistance(line: readonly (Pixel | null)[], x: number, y: number): number {
  let best = Infinity;
  let prev: Pixel | null = null;
  for (const s of line) {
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

/** Screen distances (px) a pick reaches: a point, a curve, and the bonus on the sketch being edited (viewport.rs pick). */
export const POINT_PICK_PX = 8;
const CURVE_PICK_PX = 6;
export const ACTIVE_PICK_BONUS_PX = 2;

/** The sketch entity under (x, y): the nearest point within POINT_PICK_PX, else the nearest curve within CURVE_PICK_PX
 *  (each ACTIVE_PICK_BONUS_PX more on the sketch being edited, viewport.rs pick). `points: false` leaves points out
 *  (curve-only picks). */
/** `skipLinked`: linked reference geometry is not picked (Projected Geometries off, tools.ts hidesLinked). */
export function pickSketch(sk: SketchView, project: Projector, x: number, y: number, opts: { active?: boolean; points?: boolean; curves?: boolean; preferMovable?: boolean; skipLinked?: boolean } = {}): SketchHit | null {
  const bonus = opts.active === false ? 0 : ACTIVE_PICK_BONUS_PX;
  const shown = sketchOnScreen(sk, project);
  if (opts.points !== false) {
    let best: { id: string; d: number; fixed: boolean } | null = null;
    for (const [i, p] of sk.points.entries()) {
      if (opts.skipLinked && p.link !== undefined) continue;
      const s = shown.points[i];
      if (!s) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      const fixed = p.fixed || p.id === ORIGIN;
      // `preferMovable` (no tool out): of points as near, a movable one wins over the origin or a fixed one, so a
      // point on the origin can be grabbed and dragged (upstream f937905cf, #4719).
      const tie = best !== null && Math.abs(d - best.d) <= 1e-9 && opts.preferMovable === true && best.fixed && !fixed;
      if (d <= POINT_PICK_PX + bonus && (!best || d < best.d - 1e-9 || tie)) best = { id: p.id, d, fixed };
    }
    if (best) return { kind: "point", id: best.id };
  }
  if (opts.curves !== false) {
    let best: { id: string; d: number } | null = null;
    const reach = CURVE_PICK_PX + bonus;
    for (const [i, c] of sk.curves.entries()) {
      if (opts.skipLinked && c.link !== undefined) continue;
      const { line, x0, y0, x1, y1 } = shown.curves[i]!;
      if (x < x0 - reach || x > x1 + reach || y < y0 - reach || y > y1 + reach) continue;
      const d = pixelDistance(line, x, y);
      if (d <= reach && (!best || d < best.d)) best = { id: c.id, d };
    }
    if (best) return { kind: "curve", id: best.id };
  }
  return null;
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
