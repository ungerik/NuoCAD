// Sketch-point snapping, ported from ui-egui viewport.rs:2281-2308 (sketch_point_at) and sketch_tools.rs:316-417
// (refine_snap): an existing point within 8 px (+2 on the open sketch); unless Ctrl/Cmd or Alt suppresses snapping,
// where two lines, circles or arcs cross within 7 px (upstream 43565cd33, #4967; not with Shift), a line midpoint within
// 7 px (Shift: midpoints only, capture × 1.5), the Line tool's tangent and through-centre inferences, a point on a curve
// within 5.6 px, horizontal or vertical alignment with the tool's previous point, the Line tool's parallel, perpendicular
// and extension inferences (inference.ts), then the grid at minor/10. A snapped point carries the id the drawing command
// takes: the point's id, "x:<a>+<b>:x,y" (held on both curves, #15387), "mid:<line>" or "on:<curve>:x,y".

import type { SketchCurve } from "../../sketch/model";
import type { P2 } from "../../sketch/geom";
import { nearestOnPolyline } from "../../sketch/curves";
import { intersectionsWithin, type AnalyticShape } from "../../sketch/shape";
import { INFERENCE_LABEL, lines as lineInferences, tangent, throughCenter, type Inference } from "./inference";

export type { P2 };

export interface SnapCurve {
  readonly id: string;
  readonly type: SketchCurve["type"];
  /** A line's ends. */
  readonly a?: P2;
  readonly b?: P2;
  /** A circle's or an arc's centre and radius; an arc's counter-clockwise span. */
  readonly center?: P2;
  readonly r?: number;
  readonly a0?: number;
  readonly a1?: number;
  /** A free-form curve (an ellipse or a spline) as a polyline. */
  readonly poly?: readonly P2[];
  /** A construction curve: no tangent, parallel, perpendicular or extension inference from it. */
  readonly construction?: boolean;
}

export interface SnapInput {
  /** Cursor on the sketch plane, sketch coordinates. */
  readonly cursor: P2;
  /** mm per screen pixel. */
  readonly px: number;
  readonly points: readonly { readonly id: string; readonly pos: P2 }[];
  /** Lines (for midpoints and on-curve) as `lines`, or every curve as `curves`. */
  readonly lines?: readonly { readonly id: string; readonly a: P2; readonly b: P2 }[];
  readonly curves?: readonly SnapCurve[];
  /** The tool's previous point: the cursor aligns with it horizontally or vertically. */
  readonly prev?: P2 | null;
  /** Grid minor step (mm). */
  readonly minor: number;
  readonly snapOn: boolean;
  /** Ctrl/Cmd or Alt held: no snapping at all (prefs.rs:509 default CTRL_ALT). */
  readonly suppress: boolean;
  /** Shift held: midpoints only (tool_modifiers.rs:346-363). */
  readonly midpointsOnly: boolean;
  /** The Line tool: its inferences from the previous point (inference.ts) join the snaps. */
  readonly lineTool?: boolean;
}

export interface Snapped {
  readonly pos: P2;
  /** The snapped feature's label as the glyph shows it ("Pt", "X", "Mid", "On", "H", "V"), or null for grid and free
   *  points. */
  readonly label: string | null;
  readonly pointId?: string;
  /** What the drawing command takes for this point instead of [x, y]: a point id, "x:<a>+<b>:x,y", "mid:<line>",
   *  "on:<curve>:x,y". */
  readonly ref?: string;
  /** The inference guide (dashed), for H/V alignment: from the previous point to the cursor. */
  readonly guide?: readonly [P2, P2];
  /** The Line tool's inference the point snapped by: placing it adds its constraint. */
  readonly inference?: Inference;
}

/** 8 px, plus the open sketch's 2 px bonus (viewport.rs sketch_point_at): snapping only runs on the open sketch. */
const POINT_PX = 8 + 2;
const MID_PX = 7;
const ON_PX = 5.6;
const ALIGN_PX = 7;
/** How near (px) the pointer takes a crossing of two curves (refine_snap's `tol`). */
const CROSS_PX = 7;
/** Curves considered for a crossing, so a hostile sketch cannot stall the pointer (shape.rs MAX_INTERSECTION_CANDIDATES). */
const MAX_CROSSING_CANDIDATES = 256;
/** How near (mm) a crossing lies to both curves to count, and to a point to be that point's (shape.rs ON_CURVE). */
const ON_CURVE = 1e-4;

/** A line, circle or arc as the core's shape (shape.ts); null for a free-form curve, which has no crossing snap. */
function analytic(c: SnapCurve): AnalyticShape | null {
  if (c.poly) return null;
  if (c.type === "line" && c.a && c.b) return { kind: "line", a: c.a, b: c.b };
  if (!c.center || c.r === undefined) return null;
  if (c.type === "circle") return { kind: "round", c: c.center, r: c.r, start: 0, sweep: 2 * Math.PI };
  if (c.type === "arc" && c.a0 !== undefined && c.a1 !== undefined) return { kind: "round", c: c.center, r: c.r, start: c.a0, sweep: c.a1 - c.a0 };
  return null;
}

/** The distance from `q` to the curve as drawn: a segment between its ends, an arc within its span (shape.rs dist). */
function boundedDistance(sh: AnalyticShape, q: P2): number {
  if (sh.kind === "line") {
    const dx = sh.b[0] - sh.a[0], dy = sh.b[1] - sh.a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - sh.a[0]) * dx + (q[1] - sh.a[1]) * dy) / l2)) : 0;
    return Math.hypot(sh.a[0] + dx * t - q[0], sh.a[1] + dy * t - q[1]);
  }
  const off = (((Math.atan2(q[1] - sh.c[1], q[0] - sh.c[0]) - sh.start) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (sh.sweep >= 2 * Math.PI - 1e-12 || off <= sh.sweep) return Math.abs(Math.hypot(q[0] - sh.c[0], q[1] - sh.c[1]) - sh.r);
  const end = (t: number): number => Math.hypot(sh.c[0] + sh.r * Math.cos(t) - q[0], sh.c[1] + sh.r * Math.sin(t) - q[1]);
  return Math.min(end(sh.start), end(sh.start + sh.sweep));
}

/**
 * The crossing of two lines, circles or arcs nearest `p` within `tol` (shape.rs nearest_curve_intersection): only curves
 * within `tol` of `p` can cross near it, a crossing counts on both curves as drawn, and one that already has a point of
 * the sketch is left to that point. The curves come in sketch order, the earlier first.
 */
export function crossingNear(curves: readonly SnapCurve[], points: readonly { readonly pos: P2 }[], p: P2, tol: number): { pos: P2; a: string; b: string } | null {
  if (!(tol > 0) || !Number.isFinite(tol) || !p.every(Number.isFinite)) return null;
  const near: { id: string; sh: AnalyticShape }[] = [];
  for (const c of curves) {
    if (near.length >= MAX_CROSSING_CANDIDATES) break;
    const sh = analytic(c);
    if (sh && boundedDistance(sh, p) <= tol) near.push({ id: c.id, sh });
  }
  let best: { d: number; pos: P2; a: string; b: string } | null = null;
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const x = near[i]!, y = near[j]!;
      // The pair's crossing nearest p (shape.rs nearest_crossing).
      let q: P2 | null = null, d = Infinity;
      for (const c of intersectionsWithin(x.sh, y.sh)) {
        if (!c.every(Number.isFinite) || boundedDistance(x.sh, c) > ON_CURVE || boundedDistance(y.sh, c) > ON_CURVE) continue;
        const dc = Math.hypot(c[0] - p[0], c[1] - p[1]);
        if (dc < d) (q = c), (d = dc);
      }
      if (!q || d > tol || (best && d >= best.d)) continue;
      const at = q;
      if (points.some((pt) => Math.hypot(pt.pos[0] - at[0], pt.pos[1] - at[1]) <= ON_CURVE)) continue;
      best = { d, pos: [at[0], at[1]], a: x.id, b: y.id };
    }
  }
  return best && { pos: best.pos, a: best.a, b: best.b };
}

export function snapPoint(s: SnapInput): Snapped {
  const d = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (!s.midpointsOnly) {
    let best: { id: string; pos: P2; dist: number } | null = null;
    for (const p of s.points) {
      const dist = d(p.pos, s.cursor);
      if (dist <= POINT_PX * s.px && (!best || dist < best.dist)) best = { id: p.id, pos: p.pos, dist };
    }
    if (best) return { pos: best.pos, label: "Pt", pointId: best.id, ...(s.curves ? { ref: best.id } : {}) };
  }
  if (s.suppress) return { pos: s.cursor, label: null };
  // Where two curves cross, before a midpoint or a point on one curve (refine_snap, upstream 43565cd33 #4967): the point
  // goes as "x:<a>+<b>:x,y", which holds it on both (#15387).
  const crossing = !s.midpointsOnly && s.curves ? crossingNear(s.curves, s.points, s.cursor, CROSS_PX * s.px) : null;
  if (crossing) return { pos: crossing.pos, label: "X", ref: `x:${crossing.a}+${crossing.b}:${crossing.pos[0]},${crossing.pos[1]}` };
  const lines = s.lines ?? (s.curves ?? []).flatMap((c) => (c.type === "line" && c.a && c.b ? [{ id: c.id, a: c.a, b: c.b }] : []));
  const midTol = MID_PX * s.px * (s.midpointsOnly ? 1.5 : 1);
  for (const l of lines) {
    const mid: P2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
    if (d(mid, s.cursor) <= midTol) return { pos: mid, label: "Mid", ...(s.curves ? { ref: `mid:${l.id}` } : {}) };
  }
  if (s.midpointsOnly) return { pos: s.cursor, label: null };
  // The Line tool: a tangent point of a circle or arc, then a line through its centre, before "on the curve", which
  // would leave a chord free to miss the centre (refine_snap).
  const tol = ALIGN_PX * s.px;
  const inferred = (i: Inference | null): Snapped | null => (i ? { pos: i.at, label: INFERENCE_LABEL[i.kind], guide: i.guide, inference: i, ...(i.arg ? { ref: i.arg } : {}) } : null);
  const infer = s.lineTool && s.prev && s.curves ? { prev: s.prev, curves: s.curves } : null;
  const round = infer && (inferred(tangent(infer.curves, infer.prev, s.cursor, tol)) ?? inferred(throughCenter(infer.curves, infer.prev, s.cursor, tol)));
  if (round) return round;
  if (s.curves) {
    let best: { id: string; pos: P2; dist: number } | null = null;
    for (const c of s.curves) {
      const q = nearestOn(c, s.cursor);
      if (!q) continue;
      const dist = d(q, s.cursor);
      if (dist <= ON_PX * s.px && (!best || dist < best.dist)) best = { id: c.id, pos: q, dist };
    }
    if (best) return { pos: best.pos, label: "On", ref: `on:${best.id}:${best.pos[0]},${best.pos[1]}` };
  }
  if (s.prev) {
    const dx = s.cursor[0] - s.prev[0], dy = s.cursor[1] - s.prev[1];
    if (Math.abs(dy) < tol && Math.abs(dx) > tol) {
      const pos: P2 = [s.snapOn ? gridFree(s.cursor[0], s.prev[1], s.minor) : s.cursor[0], s.prev[1]];
      return { pos, label: "H", guide: [s.prev, pos] };
    }
    if (Math.abs(dx) < tol && Math.abs(dy) > tol) {
      const pos: P2 = [s.prev[0], s.snapOn ? gridFree(s.cursor[1], s.prev[0], s.minor) : s.cursor[1]];
      return { pos, label: "V", guide: [s.prev, pos] };
    }
  }
  // The Line tool: parallel or perpendicular to a line, or on a line's extension.
  const straight = infer && inferred(lineInferences(infer.curves, infer.prev, s.cursor, tol));
  if (straight) return straight;
  if (!s.snapOn) return { pos: s.cursor, label: null };
  return { pos: gridPoint(s.cursor, s.minor), label: null };
}

// The grid a point lands on (engine view.rs sketch_grid_point, upstream cf9706890 #7114, #9843): the crossing of the
// drawn grid's lines (step `minor`) when the pointer means it, else the finer lattice between them (minor / 10).

/** A lattice coordinate: divided by the inverse step, so 33 / 10 is exactly 3.3 where 33 × 0.1 is not (snapped values
 *  land in the log). */
function onStep(v: number, step: number, per: number): number {
  const inv = per / step;
  return Math.round(v * inv) / inv;
}

/** Whether the crossing `d` away takes the pointer, the lattice point being `l` away (sketch_grid_takes_crossing): a
 *  pointer exactly on a lattice point keeps it; within one fine step the crossing takes it; past that only when the
 *  lattice cannot hold it (over a quarter step off) and the crossing is no more than two fine steps away. */
function takesCrossing(d: number, l: number, fine: number): boolean {
  if (l <= fine * 1e-3 && d > fine * 1e-3) return false;
  return d <= fine || (l > fine / 4 && d <= fine * 2);
}

/** The grid point a free sketch point lands on. */
export function gridPoint(p: P2, minor: number): P2 {
  const fine = minor / 10;
  const crossing: P2 = [onStep(p[0], minor, 1), onStep(p[1], minor, 1)];
  const lattice: P2 = [onStep(p[0], minor, 10), onStep(p[1], minor, 10)];
  const d = Math.hypot(crossing[0] - p[0], crossing[1] - p[1]), l = Math.hypot(lattice[0] - p[0], lattice[1] - p[1]);
  return takesCrossing(d, l, fine) ? crossing : lattice;
}

/** The free coordinate of a point lined up with `fixed` on the other axis: the crossing only when the line it lines up
 *  with is a drawn grid line, else the finer lattice (sketch_grid_free). */
export function gridFree(free: number, fixed: number, minor: number): number {
  const fine = minor / 10;
  const lattice = onStep(free, minor, 10);
  if (Math.abs(onStep(fixed, minor, 1) - fixed) > minor * 1e-6) return lattice;
  const crossing = onStep(free, minor, 1);
  return takesCrossing(Math.abs(crossing - free), Math.abs(lattice - free), fine) ? crossing : lattice;
}

/** The nearest point of a curve to `q` (an arc's: within its span; null off it). */
export function nearestOn(c: SnapCurve, q: P2): P2 | null {
  if (c.poly) return nearestOnPolyline(c.poly, q).point;
  if (c.type === "line" && c.a && c.b) {
    const dx = c.b[0] - c.a[0], dy = c.b[1] - c.a[1], l2 = dx * dx + dy * dy;
    if (!(l2 > 0)) return null;
    const t = ((q[0] - c.a[0]) * dx + (q[1] - c.a[1]) * dy) / l2;
    if (t <= 0 || t >= 1) return null;
    return [c.a[0] + dx * t, c.a[1] + dy * t];
  }
  if (!c.center || c.r === undefined) return null;
  let t = Math.atan2(q[1] - c.center[1], q[0] - c.center[0]);
  if (c.type === "arc" && c.a0 !== undefined && c.a1 !== undefined) {
    while (t < c.a0) t += 2 * Math.PI;
    if (t > c.a1) return null;
  }
  return [c.center[0] + c.r * Math.cos(t), c.center[1] + c.r * Math.sin(t)];
}

/** A length typed into a value box or dialog field: a number with an optional "mm" (valueOrExpr takes an expression). */
export function parseLength(text: string): number | null {
  const m = /^\s*([-+]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?)\s*(mm)?\s*$/i.exec(text);
  if (!m) return null;
  const v = Number(m[1]!.replace(",", "."));
  return Number.isFinite(v) ? v : null;
}

/** An angle typed into a value box: a number of degrees with an optional "deg" or "°". */
export function parseAngle(text: string): number | null {
  const m = /^\s*([-+]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?)\s*(deg|°)?\s*$/i.exec(text);
  if (!m) return null;
  const v = Number(m[1]!.replace(",", "."));
  return Number.isFinite(v) ? v : null;
}

/** A value box's text as a call sends it (decision 50 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, upstream
 *  value boxes): the number a plain length or angle comes to (`10`, `10 mm`, `5 deg`), else the trimmed text as an
 *  expression over the design's parameters (`width / 2`, `1 in`) or a definition (`depth = 15`), which the core evaluates,
 *  refuses with its reason, or turns into a parameter in the same undo step; null for an empty box. */
export function valueOrExpr(text: string, parse: (text: string) => number | null): number | string | null {
  const t = text.trim();
  if (!t) return null;
  return parse(t) ?? t;
}

/** Lengths written by the UI: up to 3 decimals, trailing zeros trimmed, " mm" (canvas.rs:364-368 format_len). */
export function formatLength(v: number): string {
  return `${Number(v.toFixed(3))} mm`;
}

/** Lengths a value box writes: bare, in mm (prefs.rs show_mm_bare), so a 66 px box shows the whole number. */
export function formatBare(v: number): string {
  return `${Number(v.toFixed(3))}`;
}

/** Angles written by a value box: one decimal, " deg" (sketch_dims.rs fmt). */
export function formatAngle(degrees: number): string {
  return `${degrees.toFixed(1)} deg`;
}
