// Where a sketch's constraint glyphs and dimensions go on screen, ported from ui-egui viewport.rs (constraint glyphs:
// 15 px boxes at the curve's midpoint or the point, 0.9 × 15 px to the left of the curve, stepped 17 px along it to
// avoid overlap, a leader when pushed more than 24 px away) and dim_view.rs (dimension lines, extension lines, 9 px
// arrows, the text box) and crates/sketch dims.rs (an arc's radius past its ends). One layout feeds both the drawing and
// the hit test. Lines whose midpoints meet share one MidPoint glyph (sketch_tools.rs glyph_group, upstream #3836).

import type { SketchView } from "../../ops/cadops";
import { annotated } from "../../sketch/annotation";
import { arcAngles, constraintName, constraintRefs, curvePoints, isAngle, isDimension, measureDimension, radiusOf, type DimensionKind, type SketchConstraint } from "../../sketch/model";
import { asModel, curvePolyline, planeOnScreen, pointAt, type P2, type Projector } from "../../sketch/geom";
import { patternGlyphs } from "./patterns";
import { angleText, lengthNumber, prefs, type Prefs } from "../prefs";
import { offsetDimensionPoints } from "../../sketch/offset";
import { edgeFrame } from "../../sketch/edgeDimension";

type S = { x: number; y: number };
/** A line's two ends (sketch coordinates). */
type Seg = readonly [P2, P2];

export interface Glyph {
  readonly id: string;
  /** The constraints the glyph stands for: its own, or every driving midpoint on a point lines' midpoints share. */
  readonly group: readonly string[];
  /** The c_* icon, or a letter (H, V). */
  readonly icon: string | null;
  readonly letter: string | null;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** The anchor, when the glyph was pushed away from it (a leader is drawn). */
  readonly leader: S | null;
}

export interface DimView {
  readonly id: string;
  readonly text: string;
  readonly driven: boolean;
  /** Text centre (screen) and box half-size. */
  readonly at: S;
  readonly half: { readonly w: number; readonly h: number };
  readonly lines: readonly (readonly [S, S])[];
  readonly arrows: readonly (readonly [S, S, S])[];
  /** An angle's arc; the arc a radius or diameter continues to its arrow. */
  readonly arcs: readonly (readonly S[])[];
}

const GLYPH = 15;
const STEP = 17;

const ICONS: Record<string, string> = {
  coincident: "c_coincident",
  point_on_curve: "c_coincident",
  point_along: "c_midpoint",
  midpoint: "c_midpoint",
  parallel: "c_parallel",
  perpendicular: "c_perpendicular",
  collinear: "c_collinear",
  tangent: "c_tangent",
  equal: "c_equal",
  concentric: "c_concentric",
  smooth: "c_smooth",
  symmetric: "c_symmetry",
  fix: "c_fix",
};

/** What a failing constraint holds, drawn in the conflict colour while the sketch's constraints conflict (upstream
 *  fe265d74b, #7244): the points and curves the conflicting constraints name, and the curves those points belong to. */
export function conflictHeld(sk: Pick<SketchView, "constraints" | "curves" | "report">): { points: Set<string>; curves: Set<string> } {
  const points = new Set<string>(), curves = new Set<string>();
  if (sk.report.status === "ok" || !sk.report.conflicting.length) return { points, curves };
  const failing = new Set(sk.report.conflicting);
  for (const c of sk.constraints) {
    if (!failing.has(c.id)) continue;
    const r = constraintRefs(c.kind);
    r.points.forEach((q) => points.add(q));
    r.curves.forEach((q) => curves.add(q));
  }
  for (const c of sk.curves) if (curvePoints(c).some((q) => points.has(q))) curves.add(c.id);
  return { points, curves };
}

/** The constraints one glyph stands for: a point at the middle of several lines (their midpoints meet) shows one
 *  MidPoint glyph, the first constraint's, for all of them; any other constraint stands for itself. */
export function glyphGroup(sk: SketchView, id: string): string[] {
  const c = sk.constraints.find((x) => x.id === id);
  if (!c || c.kind.kind !== "midpoint" || c.driven) return [id];
  const p = c.kind.point;
  return sk.constraints.filter((x) => !x.driven && x.kind.kind === "midpoint" && x.kind.point === p).map((x) => x.id);
}

/** What deleting glyph `id` removes (glyph_deletion): the constraints it stands for and, for a MidPoint glyph shared by
 *  several lines, their common point once nothing else holds it (it only tied the midpoints together) and it is not
 *  fixed (the origin is). */
export function glyphDeletion(sk: SketchView, id: string): string[] {
  const group = glyphGroup(sk, id);
  if (group.length < 2) return group;
  const p = (sk.constraints.find((x) => x.id === id)!.kind as { point: string }).point;
  const held = sk.curves.some((c) => curvePoints(c).includes(p)) || sk.constraints.some((c) => !group.includes(c.id) && constraintRefs(c.kind).points.includes(p));
  const pt = sk.points.find((q) => q.id === p);
  return held || !pt || pt.fixed ? group : [...group, p];
}

/** How a glyph draws (sketch_tools.rs glyphs): failing (any constraint it stands for conflicts) in the error colour, lit
 *  (selected or hovered) in the accent, else redundant (all of them implied by others) with its content dimmed; the box
 *  itself is never dimmed, so a lit or failing glyph reads at full strength. One that holds nothing now (spline.ts
 *  inactiveConstraints; NuoCAD's own) is dimmed too, and its box is dashed also while it is lit. */
export function glyphLook(g: Glyph, s: { lit: boolean; conflicting: ReadonlySet<string>; redundant: ReadonlySet<string>; inactive: ReadonlySet<string> }): { fill: string; edge: string; ink: string; dim: boolean; dashed: boolean } {
  const failing = g.group.some((id) => s.conflicting.has(id));
  const dashed = g.group.every((id) => s.inactive.has(id));
  const ink = failing ? "var(--error)" : s.lit ? "var(--accent)" : "var(--glyph_text)";
  return { fill: s.lit ? "var(--accent_soft)" : "var(--glyph_bg)", edge: failing || s.lit ? ink : "var(--glyph_edge)", ink, dim: !failing && !s.lit && (dashed || g.group.every((id) => s.redundant.has(id))), dashed };
}

/** A hovered glyph's label (sketch_tools.rs): its name with every id it stands for, and "redundant" when its own (first)
 *  constraint is, as upstream's label checks the hovered id (dimming needs all of them: glyphLook); "inactive" when it holds nothing now. */
export function glyphLabel(g: Glyph, redundant: ReadonlySet<string>, inactive: ReadonlySet<string>): string {
  if (inactive.has(g.id)) return `${g.name}, inactive: its curves no longer share an end`;
  return redundant.has(g.id) ? `${g.name}, redundant: already implied by other constraints` : g.name;
}

/** The curves and points a glyph's constraints tie together, lit while it is hovered or selected (for a shared MidPoint
 *  glyph, every line whose midpoint it holds). */
export function glyphEntities(sk: SketchView, g: Glyph): { curves: string[]; points: string[] } {
  const refs = sk.constraints.filter((c) => g.group.includes(c.id)).map((c) => constraintRefs(c.kind));
  return { curves: [...new Set(refs.flatMap((r) => r.curves))], points: [...new Set(refs.flatMap((r) => r.points))] };
}

/** Screen pixels per millimetre of the sketch plane below which the constraint glyphs hide: zoomed out that far, a
 *  10 mm feature is smaller than a glyph (sketch_tools.rs MIN_GLYPH_PX_PER_MM, upstream #8980). Preferences › Sketch ›
 *  "Hide glyphs zoomed out" (on by default) turns the hiding off. */
export const MIN_GLYPH_PX_PER_MM = 2;

/** Below MIN_GLYPH_PX_PER_MM, the glyphs still draw while the sketch's points and curves span at least this many screen
 *  pixels (the larger side of their bounds), twenty glyphs across: a large sketch that still fills the view keeps its
 *  glyphs, a small one far away loses them (sketch_tools.rs MIN_GLYPH_SPAN_PX, upstream 8f67c7fb9, #10518). */
export const MIN_GLYPH_SPAN_PX = 20 * GLYPH;

/** Whether the constraint glyphs draw at `pxPerMm` (sketch_tools.rs constraint_glyphs_visible_at_scale): always with the
 *  preference off; zoomed in far enough; or zoomed out while the sketch still spans the view (`spanPx`, measured only
 *  then). */
export function glyphsVisibleAtScale(pxPerMm: number, hideWhenZoomedOut: boolean, spanPx: () => number): boolean {
  return !hideWhenZoomedOut || pxPerMm >= MIN_GLYPH_PX_PER_MM || spanPx() >= MIN_GLYPH_SPAN_PX;
}

/** The larger side, in screen pixels, of the bounds of the sketch's points and curves (sketch_tools.rs sketch_span_px);
 *  it stops measuring once that reaches MIN_GLYPH_SPAN_PX. */
export function sketchSpanPx(sk: SketchView, project: Projector): number {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const side = () => Math.max(x1 - x0, y1 - y0);
  const at = function* () {
    for (const p of sk.points) yield p.pos;
    for (const c of sk.curves) yield* curvePolyline(sk, c);
  };
  for (const q of at()) {
    const s = project(q);
    if (!s) continue;
    x0 = Math.min(x0, s.x), y0 = Math.min(y0, s.y), x1 = Math.max(x1, s.x), y1 = Math.max(y1, s.y);
    if (side() >= MIN_GLYPH_SPAN_PX) return side();
  }
  return x0 <= x1 ? side() : 0;
}

/** The last span measured for each sketch, under the view it was measured in. */
const spans = new WeakMap<SketchView, { readonly view: string | null; readonly span: number }>();

/** sketchSpanPx, measured again only when the sketch or the view (planeOnScreen) changed: zoomed out the span walks every
 *  curve. */
export function cachedSketchSpanPx(sk: SketchView, project: Projector): number {
  const view = planeOnScreen(project);
  const hit = spans.get(sk);
  if (hit && view !== null && hit.view === view) return hit.span;
  const span = sketchSpanPx(sk, project);
  spans.set(sk, { view, span });
  return span;
}

/** The glyphs of a sketch's geometric constraints (one per constrained curve or point), clear of each other and of
 *  the dimension texts in `avoid`. */
export function layoutGlyphs(sk: SketchView, project: Projector, avoid: readonly DimView[] = [], hideWhenZoomedOut = prefs().hide_constraint_glyphs_zoomed_out): Glyph[] {
  // One millimetre along the sketch's X near its origin, on screen.
  const o = project([0, 0]), x = project([1, 0]);
  if (o && x && !glyphsVisibleAtScale(Math.hypot(x.x - o.x, x.y - o.y), hideWhenZoomedOut, () => cachedSketchSpanPx(sk, project))) return [];
  const out: Glyph[] = [];
  const taken: S[] = [];
  const free = (p: S) =>
    !taken.some((q) => Math.abs(q.x - p.x) < GLYPH + 1 && Math.abs(q.y - p.y) < GLYPH + 1) &&
    !avoid.some((d) => Math.abs(d.at.x - p.x) < d.half.w + GLYPH / 2 + 1 && Math.abs(d.at.y - p.y) < d.half.h + GLYPH / 2 + 1);
  /** A glyph 0.9 × 15 px left of the direction `d` at `anchor`, stepped along `d` until it is clear. */
  const put = (c: SketchConstraint, anchor: S | null, d: S, icon: string | null, letter: string | null, name: string) => {
    if (!anchor) return;
    const n = { x: d.y, y: -d.x };
    const base = { x: anchor.x + n.x * 0.9 * GLYPH, y: anchor.y + n.y * 0.9 * GLYPH };
    let at = base;
    for (let k = 1; k <= 12 && !free(at); k++) {
      const s = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * STEP;
      at = { x: base.x + d.x * s, y: base.y + d.y * s };
    }
    taken.push(at);
    const far = Math.hypot(at.x - anchor.x, at.y - anchor.y) > 24;
    out.push({ id: c.id, group: groups.get(c.id) ?? [c.id], icon, letter, name, x: at.x, y: at.y, leader: far ? anchor : null });
  };
  const curveAnchor = (id: string): { at: S | null; d: S } => {
    const c = sk.curves.find((x) => x.id === id);
    if (!c) return { at: null, d: { x: 1, y: 0 } };
    const poly = curvePolyline(sk, c);
    const i = Math.floor((poly.length - 1) / 2);
    const a = project(poly[i]!), b = project(poly[Math.min(poly.length - 1, i + 1)]!);
    if (!a || !b) return { at: null, d: { x: 1, y: 0 } };
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const mid = c.type === "line" ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a;
    return { at: mid, d: { x: (b.x - a.x) / l, y: (b.y - a.y) / l } };
  };
  const pointAnchor = (id: string): S | null => {
    const p = pointAt(sk, id);
    return p ? project(p) : null;
  };
  // The driving midpoint constraints on each point, gathered once: the first one's glyph stands for all of them.
  const sharing = new Map<string, string[]>();
  const shown = shownConstraints(sk);
  for (const c of shown) if (c.kind.kind === "midpoint" && !c.driven) sharing.set(c.kind.point, [...(sharing.get(c.kind.point) ?? []), c.id]);
  const groups = new Map<string, readonly string[]>();
  for (const ids of sharing.values()) groups.set(ids[0]!, ids);
  const glyphs = patternGlyphs(sk);
  for (const c of shown) {
    const k = c.kind;
    if (isDimension(k)) continue;
    if (k.kind === "midpoint" && !c.driven && !groups.has(c.id)) continue; // shown by the first glyph on its point
    const name = `${constraintName(k)} (${(groups.get(c.id) ?? [c.id]).join(", ")})`;
    switch (k.kind) {
      case "horizontal":
      case "vertical": {
        const { at, d } = curveAnchor(k.curve);
        put(c, at, d, null, k.kind === "horizontal" ? "H" : "V", name);
        break;
      }
      case "horizontal_points":
      case "vertical_points": {
        const a = pointAnchor(k.a), b = pointAnchor(k.b);
        if (a && b) put(c, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { x: 1, y: 0 }, null, k.kind === "horizontal_points" ? "H" : "V", name);
        break;
      }
      case "coincident": put(c, pointAnchor(k.b), { x: 0.7071, y: -0.7071 }, ICONS[k.kind]!, null, name); break;
      case "point_on_curve":
      case "point_along":
      case "midpoint":
      case "fix": put(c, pointAnchor(k.point), { x: 0.7071, y: -0.7071 }, ICONS[k.kind]!, null, name); break;
      // On both mirrored points, as upstream draws one glyph per point of the pair.
      case "symmetric": for (const id of [k.a, k.b]) put(c, pointAnchor(id), { x: 0.7071, y: -0.7071 }, ICONS[k.kind]!, null, name); break;
      case "concentric": {
        for (const id of [k.a, k.b]) {
          const cu = sk.curves.find((x) => x.id === id);
          if (cu && (cu.type === "circle" || cu.type === "arc" || cu.type === "ellipse")) put(c, pointAnchor(cu.center), { x: 0.7071, y: -0.7071 }, ICONS[k.kind]!, null, name);
        }
        break;
      }
      // One glyph per pattern, on its first relation, at the centre or the seed (sketch_tools.rs glyph_constraints).
      case "pattern_point":
      case "pattern_radius": {
        const g = glyphs.get(c.id);
        if (g) put(c, pointAnchor(g.at), { x: 0.7071, y: -0.7071 }, g.icon, null, name);
        break;
      }
      default: {
        for (const id of [k.a, k.b]) {
          const { at, d } = curveAnchor(id);
          put(c, at, d, ICONS[k.kind] ?? null, null, name);
        }
      }
    }
  }
  return out;
}

/** The two points a distance to a circle's edge measures between (upstream circle_edge geometry, #4064): the point and
 *  the edge along the radius through it; the line's foot and the edge nearest it (or farthest, `far`); the two edges
 *  along the centres' line (for nested circles, the narrowest gap; a far edge faces away from the other circle). Null
 *  when an entity is missing. */
export function edgeEnds(sk: SketchView, k: Extract<DimensionKind, { kind: "point_circle_distance" | "line_circle_distance" | "circle_distance" }>): [P2, P2] | null {
  const m = asModel(sk);
  const round = (id: string) => {
    const c = sk.curves.find((x) => x.id === id);
    if (!c || (c.type !== "circle" && c.type !== "arc")) return null;
    const ctr = pointAt(sk, c.center);
    return ctr ? { c: ctr, r: radiusOf(m, c) } : null;
  };
  const toward = (from: P2, to: P2): P2 => {
    const d: P2 = [to[0] - from[0], to[1] - from[1]], l = Math.hypot(d[0], d[1]);
    return l > 1e-12 ? [d[0] / l, d[1] / l] : [1, 0];
  };
  const along = (o: P2, u: P2, t: number): P2 => [o[0] + u[0] * t, o[1] + u[1] * t];
  if (k.kind === "point_circle_distance") {
    const f = edgeFrame(m, k);
    return f ? [f.p1, f.p0] : null;
  }
  if (k.kind === "line_circle_distance") {
    const l = sk.curves.find((x) => x.id === k.a), c = round(k.b);
    if (l?.type !== "line" || !c) return null;
    const a = pointAt(sk, l.start), b = pointAt(sk, l.end);
    if (!a || !b) return null;
    const d: P2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] ** 2 + d[1] ** 2 || 1;
    const t = ((c.c[0] - a[0]) * d[0] + (c.c[1] - a[1]) * d[1]) / l2, foot: P2 = [a[0] + d[0] * t, a[1] + d[1] * t];
    // With `far`, the edge that faces away from the line (upstream dim_frame, #26202).
    return [foot, along(c.c, toward(c.c, foot), k.far ? -c.r : c.r)];
  }
  // Between the edge points that face each other, a far edge the one facing away (upstream dim_frame, #26202).
  const f = edgeFrame(m, k);
  return f ? [f.p0, f.p1] : null;
}

/** A dimension's text (dim_view.rs): lengths in mm without the unit, "R…", "⌀…", "12.3°", "(…)" driven. */
export function dimensionText(k: DimensionKind, driven: boolean, value = k.value, p: Prefs = prefs()): string {
  // A length says its unit, with the Length decimals preference (default 2), as the value inputs and the pointer's
  // coordinates do (dim_view.rs label, upstream #1155); an angle with Angle decimals (default 1; upstream 9c891e89e,
  // #18253).
  const len = (v: number) => `${lengthNumber(v, p)} mm`;
  const deg = (v: number) => angleText((v * 180) / Math.PI, p);
  const t = k.kind === "radius" ? `R${len(value)}` : k.kind === "diameter" || (k.kind === "point_line_distance" && k.across) ? `⌀${len(value)}` : k.kind === "angle" || k.kind === "line_angle" ? deg(value) : len(value);
  return driven ? `(${t})` : t;
}

/** The constraints drawn on a sketch: all but those a group holds (sketch/groups.ts), unless it shows them. */
function shownConstraints(sk: SketchView): readonly SketchConstraint[] {
  const held = new Set((sk.groups ?? []).flatMap((g) => (g.show_held ? [] : g.held)));
  return held.size ? sk.constraints.filter((c) => !held.has(c.id)) : sk.constraints;
}

/** Dimension lines, arrows and text boxes in screen space; `px` is mm per pixel (for default text positions). */
export function layoutDimensions(sk: SketchView, project: Projector, px: number, p: Prefs = prefs()): DimView[] {
  const m = asModel(sk);
  const out: DimView[] = [];
  /** Text boxes laid out so far (screen), in draw order. */
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const overlaps = (v: DimView) => placed.some((q) => Math.abs(q.x - v.at.x) < q.w + v.half.w - 0.5 && Math.abs(q.y - v.at.y) < q.h + v.half.h - 0.5);
  for (const c of shownConstraints(sk)) {
    if (!isDimension(c.kind)) continue;
    let v = layoutDimension(sk, m, c, c.textAt ?? null, project, px, p);
    // A text that would land on an already laid-out dimension's text steps to the next row, up to six times: across the
    // dimension line for a linear one, out from its centre for the rest (dim_view.rs show, upstream #44).
    for (let i = 0; i < 6 && v && overlaps(v.view); i++) {
      const row = (2 * v.view.half.h + 2) * px;
      v = layoutDimension(sk, m, c, [v.at[0] + v.away[0] * row, v.at[1] + v.away[1] * row], project, px, p) ?? v;
    }
    if (!v) continue;
    placed.push({ x: v.view.at.x, y: v.view.at.y, w: v.view.half.w, h: v.view.half.h });
    out.push(v.view);
  }
  return out;
}

/** One dimension laid out with its text at `textAt` (sketch coordinates; null: its default place): the view, where its
 *  text is, and the way it steps clear of another text (unit vector, sketch coordinates). */
function layoutDimension(sk: SketchView, m: ReturnType<typeof asModel>, c: SketchConstraint, textAt: P2 | null, project: Projector, px: number, p: Prefs): { view: DimView; at: P2; away: P2 } | null {
  const P = (id: string) => pointAt(sk, id);
  // Preferences › Sketch › Dimension text size scales the value and its box (prefs.rs dimension_text_scale, c1500382e).
  const scale = p.dimension_text_scale;
  {
    const k = c.kind;
    if (!isDimension(k)) return null;
    let value = k.value;
    try {
      if (c.driven) value = measureDimension(m, k);
    } catch {
      return null;
    }
    const text = annotated(dimensionText(k, c.driven && c.role !== "auxiliary", value, p), c, isAngle(k) ? (v) => (v * 180) / Math.PI : undefined);
    const half = { w: (text.length * 7.6 * scale) / 2 + 3, h: 10 * scale };
    /** How far across its measured line a linear dimension's unplaced text sits: 22 px, or more when its box (drawn
     *  level on screen) reaches further across than that, so it keeps 8 px clear (dims.rs linear_offset, #12482). */
    const linearOff = (n: P2) => Math.max(22, Math.abs(half.w * n[0]) + Math.abs(half.h * n[1]) + 8) * px;
    let away: P2 = [0, 1];
    const lines: [S, S][] = [];
    const arrows: [S, S, S][] = [];
    const arcs: S[][] = [];
    const seg = (a: P2, b: P2) => {
      const sa = project(a), sb = project(b);
      if (sa && sb) lines.push([sa, sb]);
    };
    const arrow = (tip: P2, from: P2) => {
      const st = project(tip), sf = project(from);
      if (!st || !sf) return;
      const l = Math.hypot(sf.x - st.x, sf.y - st.y) || 1;
      const u = { x: (sf.x - st.x) / l, y: (sf.y - st.y) / l }, n = { x: -u.y, y: u.x };
      const base = { x: st.x + u.x * 9, y: st.y + u.y * 9 };
      arrows.push([st, { x: base.x + n.x * 3, y: base.y + n.y * 3 }, { x: base.x - n.x * 3, y: base.y - n.y * 3 }]);
    };
    let at: P2 | null = textAt;
    const off = 24 * px;
    switch (k.kind) {
      case "distance":
      case "length":
      case "distance_x":
      case "distance_y": {
        let a: P2 | undefined, b: P2 | undefined;
        if (k.kind === "length") {
          const l = sk.curves.find((x) => x.id === k.curve);
          if (l?.type !== "line") return null;
          a = P(l.start), b = P(l.end);
        } else a = P(k.a), b = P(k.b);
        if (!a || !b) return null;
        if (k.kind === "distance_x" || k.kind === "distance_y") {
          const h = k.kind === "distance_x";
          at ??= h ? [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + linearOff([0, 1])] : [Math.max(a[0], b[0]) + linearOff([1, 0]), (a[1] + b[1]) / 2];
          away = h ? [0, at[1] >= Math.max(a[1], b[1]) ? 1 : -1] : [at[0] >= Math.max(a[0], b[0]) ? 1 : -1, 0];
          const ea: P2 = h ? [a[0], at[1]] : [at[0], a[1]], eb: P2 = h ? [b[0], at[1]] : [at[0], b[1]];
          seg(a, ea), seg(b, eb), seg(ea, eb), arrow(ea, eb), arrow(eb, ea);
        } else {
          const d: P2 = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]) || 1;
          const n: P2 = [-d[1] / l, d[0] / l];
          at ??= [(a[0] + b[0]) / 2 + n[0] * linearOff(n), (a[1] + b[1]) / 2 + n[1] * linearOff(n)];
          const h = (at[0] - a[0]) * n[0] + (at[1] - a[1]) * n[1];
          away = h < 0 ? [-n[0], -n[1]] : n;
          const ea: P2 = [a[0] + n[0] * h, a[1] + n[1] * h], eb: P2 = [b[0] + n[0] * h, b[1] + n[1] * h];
          seg(a, ea), seg(b, eb), seg(ea, eb), arrow(ea, eb), arrow(eb, ea);
        }
        break;
      }
      case "point_line_distance": {
        const q = P(k.point), l = sk.curves.find((x) => x.id === k.curve);
        if (!q || l?.type !== "line") return null;
        const a = P(l.start), b = P(l.end);
        if (!a || !b) return null;
        const d: P2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] ** 2 + d[1] ** 2 || 1;
        const t = ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / l2;
        const foot: P2 = [a[0] + d[0] * t, a[1] + d[1] * t];
        // A diameter runs to the same place on the line's other side.
        const f: P2 = k.across ? [2 * foot[0] - q[0], 2 * foot[1] - q[1]] : foot;
        const u: P2 = [d[0] / Math.sqrt(l2), d[1] / Math.sqrt(l2)];
        at ??= [(q[0] + f[0]) / 2 + u[0] * off, (q[1] + f[1]) / 2 + u[1] * off];
        const s = (at[0] - f[0]) * u[0] + (at[1] - f[1]) * u[1];
        const qa: P2 = [q[0] + u[0] * s, q[1] + u[1] * s], fa: P2 = [f[0] + u[0] * s, f[1] + u[1] * s];
        seg(q, qa), seg(f, fa), seg(qa, fa), arrow(qa, fa), arrow(fa, qa);
        break;
      }
      // To a circle's edge (upstream #4064): an aligned dimension between the two points it measures between.
      case "point_circle_distance":
      case "line_circle_distance":
      case "circle_distance": {
        const ends = edgeEnds(sk, k);
        if (!ends) return null;
        const [a, b] = ends;
        // Along x or y: between the circles' extreme points along it, drawn as a horizontal or vertical distance
        // (082ddf5740, 3680647ea1).
        if (k.kind !== "line_circle_distance" && k.axis) {
          const h = k.axis === "horizontal";
          at ??= h ? [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + linearOff([0, 1])] : [Math.max(a[0], b[0]) + linearOff([1, 0]), (a[1] + b[1]) / 2];
          away = h ? [0, at[1] >= Math.max(a[1], b[1]) ? 1 : -1] : [at[0] >= Math.max(a[0], b[0]) ? 1 : -1, 0];
          const ea: P2 = h ? [a[0], at[1]] : [at[0], a[1]], eb: P2 = h ? [b[0], at[1]] : [at[0], b[1]];
          seg(a, ea), seg(b, eb), seg(ea, eb), arrow(ea, eb), arrow(eb, ea);
          break;
        }
        const d: P2 = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]);
        const u: P2 = l > 1e-12 ? [d[0] / l, d[1] / l] : [1, 0], n: P2 = [-u[1], u[0]];
        at ??= [(a[0] + b[0]) / 2 + n[0] * off, (a[1] + b[1]) / 2 + n[1] * off];
        const h = (at[0] - a[0]) * n[0] + (at[1] - a[1]) * n[1];
        const ea: P2 = [a[0] + n[0] * h, a[1] + n[1] * h], eb: P2 = [b[0] + n[0] * h, b[1] + n[1] * h];
        seg(a, ea), seg(b, eb), seg(ea, eb), arrow(ea, eb), arrow(eb, ea);
        break;
      }
      // An arc's length: an arc beside it, its text at the middle (dim_view.rs ArcLength).
      case "arc_length": {
        const cu = sk.curves.find((x) => x.id === k.curve);
        if (cu?.type !== "arc") return null;
        const ctr = P(cu.center), st = P(cu.start);
        if (!ctr || !st) return null;
        const [a0, a1] = arcAngles(m, cu), r = Math.hypot(st[0] - ctr[0], st[1] - ctr[1]);
        const mid = (a0 + a1) / 2;
        const rr = at ? Math.hypot(at[0] - ctr[0], at[1] - ctr[1]) : r + off;
        at ??= [ctr[0] + rr * Math.cos(mid), ctr[1] + rr * Math.sin(mid)];
        const n = Math.max(4, Math.ceil((a1 - a0) / (Math.PI / 36)));
        const arc: S[] = [];
        for (let i = 0; i <= n; i++) {
          const t = a0 + ((a1 - a0) * i) / n, q = project([ctr[0] + rr * Math.cos(t), ctr[1] + rr * Math.sin(t)]);
          if (q) arc.push(q);
        }
        arcs.push(arc);
        for (const t of [a0, a1]) seg([ctr[0] + r * Math.cos(t), ctr[1] + r * Math.sin(t)], [ctr[0] + rr * Math.cos(t), ctr[1] + rr * Math.sin(t)]);
        break;
      }
      case "radius":
      case "diameter": {
        const cu = sk.curves.find((x) => x.id === k.curve);
        if (!cu || cu.type === "line" || cu.type === "spline") return null;
        const ctr = P(cu.center);
        if (!ctr) return null;
        const r = k.kind === "radius" ? value : value / 2;
        let u: P2, l: number, out: P2;
        if (cu.type === "ellipse") {
          // An ellipse's radius is its radius across: the arrow points at the vertex across the major axis, on the side
          // the label is, and its line runs on along the axis as far as the label reaches.
          const mj = P(cu.major);
          if (!mj) return null;
          const ml = Math.hypot(mj[0] - ctr[0], mj[1] - ctr[1]) || 1;
          const across: P2 = [-(mj[1] - ctr[1]) / ml, (mj[0] - ctr[0]) / ml];
          const side = at && (at[0] - ctr[0]) * across[0] + (at[1] - ctr[1]) * across[1] < 0 ? -1 : 1;
          u = [across[0] * side, across[1] * side];
          at ??= [ctr[0] + u[0] * (r + off), ctr[1] + u[1] * (r + off)];
          l = (at[0] - ctr[0]) * u[0] + (at[1] - ctr[1]) * u[1];
          out = [ctr[0] + u[0] * l, ctr[1] + u[1] * l];
        } else {
          at ??= [ctr[0] + (r + off) * Math.SQRT1_2, ctr[1] + (r + off) * Math.SQRT1_2];
          const d: P2 = [at[0] - ctr[0], at[1] - ctr[1]];
          l = Math.hypot(d[0], d[1]) || 1;
          u = [d[0] / l, d[1] / l];
          out = at;
        }
        away = u;
        const rim: P2 = [ctr[0] + u[0] * r, ctr[1] + u[1] * r];
        if (k.kind === "radius") {
          seg(ctr, l > r ? out : rim), arrow(rim, ctr);
        } else {
          const other: P2 = [ctr[0] - u[0] * r, ctr[1] - u[1] * r];
          seg(other, l > r ? out : rim), arrow(rim, other), arrow(other, rim);
        }
        // An arrow past an arc's ends points at the arc continued round to it (upstream #3393).
        if (cu.type === "arc") {
          const [a0, a1] = arcAngles(m, cu);
          for (const tip of k.kind === "radius" ? [u] : [u, [-u[0], -u[1]] as P2]) {
            const ext = arcExtension(ctr, r, a0, a1 - a0, Math.atan2(tip[1], tip[0]), 4 * px);
            const pts = ext?.map(project).filter((x): x is S => x !== null) ?? [];
            if (pts.length > 1) arcs.push(pts);
          }
        }
        break;
      }
      // The arc in the sector between the two rays, a ray along each measured line, and arrows at the arc's ends (dims.rs
      // dim_frame_at and dim_layout_sized, DimFrame::Angular).
      case "angle":
      case "line_angle": {
        const f = angleFrame(sk, k, value, at);
        if (!f) return null;
        const { vertex: o, a0, sweep, reach } = f;
        const on = (t: number, r: number): P2 => [o[0] + r * Math.cos(t), o[1] + r * Math.sin(t)];
        const arrowLen = 9 * px, over = 4 * px;
        at ??= on(a0 + sweep / 2, 48 * px);
        const d: P2 = [at[0] - o[0], at[1] - o[1]], l = Math.hypot(d[0], d[1]);
        if (l > 0) away = [d[0] / l, d[1] / l];
        const r = Math.max(l, arrowLen), a1 = a0 + sweep;
        // Each ray runs out past the arc, or on to the line it measures: lines that do not meet have their vertex where
        // their extensions cross, and the rays keep the dimension attached to them (upstream #15610).
        for (const [t, line] of [[a0, reach[0]], [a1, reach[1]]] as const) {
          const along = line ? rayReach(o, [Math.cos(t), Math.sin(t)], line) : 0;
          seg(on(t, along < 0 ? along : Math.min(r * 0.15, 9 * px)), on(t, along > r + over ? along : r + over));
        }
        const arc = (from: number, by: number) => {
          const n = Math.min(200, Math.max(2, Math.ceil(by / 0.08)));
          const pts = Array.from({ length: n + 1 }, (_, i) => project(on(from + (by * i) / n, r))).filter((x): x is S => x !== null);
          if (pts.length > 1) arcs.push(pts);
        };
        /** An arrow at angle `t` of the arc, pointing counter-clockwise (`way` 1) or clockwise (-1) along it. */
        const tip = (t: number, way: 1 | -1) => {
          const q = on(t, r);
          arrow(q, [q[0] + way * Math.sin(t) * arrowLen, q[1] - way * Math.cos(t) * arrowLen]);
        };
        if (r * sweep > 2.5 * arrowLen) {
          arc(a0, sweep), tip(a0, -1), tip(a1, 1);
        } else {
          // Too narrow for its arrows: they stand outside the sector, pointing in.
          const tail = (2 * arrowLen) / r;
          arc(a0 - tail, sweep + 2 * tail), tip(a0, 1), tip(a1, -1);
        }
        // A text beyond the sector: the arc reaches round to it, the shorter way.
        const ta = turn(Math.atan2(d[1], d[0]) - a0);
        if (l > 0 && ta > sweep) ta - sweep < 2 * Math.PI - ta ? arc(a1, ta - sweep) : arc(a0 + ta, 2 * Math.PI - ta);
        break;
      }
      case "radius_gap": {
        // Along a radius, from one circle to the other (a released offset's arc or circle).
        const ca = sk.curves.find((x) => x.id === k.a), cb = sk.curves.find((x) => x.id === k.b);
        if (!ca || !cb || (ca.type !== "arc" && ca.type !== "circle") || (cb.type !== "arc" && cb.type !== "circle")) return null;
        const ctr = P(ca.center);
        if (!ctr) return null;
        const ra = radiusOf(m, ca), rb = radiusOf(m, cb);
        let t = Math.PI / 4;
        if (ca.type === "arc") {
          const [a0, a1] = arcAngles(m, ca);
          t = (a0 + a1) / 2;
        }
        const u: P2 = [Math.cos(t), Math.sin(t)];
        const a: P2 = [ctr[0] + u[0] * ra, ctr[1] + u[1] * ra], b: P2 = [ctr[0] + u[0] * rb, ctr[1] + u[1] * rb];
        at ??= [(a[0] + b[0]) / 2 - u[1] * off * 0.5, (a[1] + b[1]) / 2 + u[0] * off * 0.5];
        away = [-u[1], u[0]];
        seg(a, b), arrow(a, b), arrow(b, a);
        break;
      }
      case "offset_distance": {
        // From the middle of the offset's first source, square to it, to its copy (upstream offset_dimension_points).
        const ends = offsetDimensionPoints(m, k.curve);
        if (!ends) return null;
        const [a, b] = ends;
        const d: P2 = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]) || 1;
        at ??= [(a[0] + b[0]) / 2 - (d[1] / l) * off * 0.5, (a[1] + b[1]) / 2 + (d[0] / l) * off * 0.5];
        away = [-d[1] / l, d[0] / l];
        seg(a, b), arrow(a, b), arrow(b, a);
        break;
      }
    }
    const sat = at ? project(at) : null;
    if (!sat || !at) return null;
    return { view: { id: c.id, text, driven: c.driven, at: sat, half, lines, arrows, arcs }, at, away };
  }
}

/** An angle in [0, 2π). */
const turn = (t: number): number => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

/** Where an angle is drawn: its vertex, the direction `a0` its arc starts at, counter-clockwise by `sweep`, and the
 *  measured lines its two rays reach (null: the x direction of a line's own angle). Two lines make the same angle in two
 *  opposite sectors around their crossing: the arc goes in the one the text at `textAt` sits in (upstream #11800),
 *  otherwise in the one whose rays point at the lines (dims.rs dim_frame, dim_frame_at, dim_reach). */
function angleFrame(sk: SketchView, k: Extract<DimensionKind, { kind: "angle" | "line_angle" }>, value: number, textAt: P2 | null): { vertex: P2; a0: number; sweep: number; reach: readonly [Seg | null, Seg | null] } | null {
  const ends = (id: string): Seg | null => {
    const l = sk.curves.find((x) => x.id === id);
    if (l?.type !== "line") return null;
    const a = pointAt(sk, l.start), b = pointAt(sk, l.end);
    return a && b ? [a, b] : null;
  };
  if (k.kind === "line_angle") {
    const l = ends(k.curve);
    if (!l) return null;
    // Below the x direction for a negative angle.
    return { vertex: l[0], a0: value < 0 ? value : 0, sweep: turn(Math.abs(value)), reach: [null, null] };
  }
  const la = ends(k.a), lb = ends(k.b);
  if (!la || !lb) return null;
  const unit = ([a, b]: Seg, or: P2): P2 => {
    const d: P2 = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]);
    return l > 0 ? [d[0] / l, d[1] / l] : or;
  };
  const mid = ([a, b]: Seg): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const da = unit(la, [1, 0]), ub = unit(lb, [0, 1]), db: P2 = k.flip ? [-ub[0], -ub[1]] : ub;
  const den = da[0] * db[1] - da[1] * db[0], ma = mid(la), mb = mid(lb);
  let vertex: P2;
  if (Math.abs(den) < 1e-12) vertex = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2];
  else {
    const t = ((lb[0][0] - la[0][0]) * db[1] - (lb[0][1] - la[0][1]) * db[0]) / den;
    vertex = [la[0][0] + da[0] * t, la[0][1] + da[1] * t];
  }
  const toLines = (ma[0] - vertex[0]) * da[0] + (ma[1] - vertex[1]) * da[1] + (mb[0] - vertex[0]) * db[0] + (mb[1] - vertex[1]) * db[1];
  let a0 = Math.atan2(da[1], da[0]) + (toLines >= 0 ? 0 : Math.PI);
  const sweep = turn(Math.atan2(den, da[0] * db[0] + da[1] * db[1]));
  if (textAt) {
    const t: P2 = [textAt[0] - vertex[0], textAt[1] - vertex[1]];
    const within = (from: number) => Math.hypot(t[0], t[1]) > 1e-12 && turn(Math.atan2(t[1], t[0]) - from) <= sweep;
    if (!within(a0) && within(a0 + Math.PI)) a0 += Math.PI;
  }
  return { vertex, a0, sweep, reach: [la, lb] };
}

/** How far the ray from `vertex` along the unit `u` reaches the segment `s`: the distance to its nearest point, negative
 *  behind the vertex, 0 when the segment is not on the ray's line (dims.rs ray_reach). */
function rayReach(vertex: P2, u: P2, [a, b]: Seg): number {
  const d: P2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] ** 2 + d[1] ** 2;
  const t = l2 > 1e-24 ? Math.min(1, Math.max(0, ((vertex[0] - a[0]) * d[0] + (vertex[1] - a[1]) * d[1]) / l2)) : 0;
  const v: P2 = [a[0] + d[0] * t - vertex[0], a[1] + d[1] * t - vertex[1]];
  const along = v[0] * u[0] + v[1] * u[1];
  return Math.hypot(v[0] - u[0] * along, v[1] - u[1] * along) > 1e-6 * (1 + Math.abs(along)) ? 0 : along;
}

/** The arc around `c` from the nearer end of the arc (`start`, counter-clockwise by `sweep`) round to angle `at` and
 *  `over` past it; null when `at` lies on the arc (upstream dims.rs arc_extension). */
export function arcExtension(c: P2, r: number, start: number, sweep: number, at: number, over: number): P2[] | null {
  if (!(r > 0 && Number.isFinite(r) && Number.isFinite(sweep) && Number.isFinite(at))) return null;
  const tau = 2 * Math.PI;
  const ta = (((at - start) % tau) + tau) % tau;
  if (ta <= sweep + 1e-9) return null;
  const past = over / r;
  const afterEnd = ta - sweep, beforeStart = tau - ta;
  const [a0, span] = afterEnd <= beforeStart ? [start + sweep, afterEnd + past] : [at - past, beforeStart + past];
  const n = Math.min(200, Math.max(2, Math.ceil(Math.abs(span) / 0.08)));
  return Array.from({ length: n + 1 }, (_, i) => [c[0] + r * Math.cos(a0 + (span * i) / n), c[1] + r * Math.sin(a0 + (span * i) / n)] as P2);
}

/** The annotation under (x, y): a dimension's text box, else a glyph box. */
export function pickAnnotation(glyphs: readonly Glyph[], dims: readonly DimView[], x: number, y: number): string | null {
  for (const d of dims) if (Math.abs(x - d.at.x) <= d.half.w && Math.abs(y - d.at.y) <= d.half.h) return d.id;
  for (const g of glyphs) if (Math.abs(x - g.x) <= GLYPH / 2 + 1 && Math.abs(y - g.y) <= GLYPH / 2 + 1) return g.id;
  return null;
}
