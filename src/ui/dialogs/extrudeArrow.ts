// The Extrude dialog's arrow on the canvas and its value box, ported from ui-egui canvas.rs (upstream read at solidcraft
// 578451de; the TODOS.md entry cites the same code at e9b1a077, lines 378-587): while Extrude is open with a profile
// picked, an arrow stands on the middle of the picked regions along the sketch's normal, as long as the distance (half
// of it, both ways, for Symmetric), at least 40 px. Dragging its tip or its stem sets the distance: snapped to a round
// step for the zoom (1, 2 or 5 times a power of ten, snap_step), free with Ctrl/Cmd or Alt held (prefs.rs
// manipulator_free_held, Alt on by default); pressed on the stem, the arrow keeps the gap to the pointer (#1740). The
// distance goes either way: dragged past the profile plane it turns negative, which extrudes the other way. A
// double-click on the arrow reverses One Side (#17402). The value box beside the tip shows the distance and takes it
// typed; it takes the keyboard as the dialog opens and after each pick, and while a drag changes the value it is
// selected whole, so typing replaces it.
//
// Extent Type All draws the arrow at the Through All reach past the bodies' boxes (extent.ts throughAllDistance) and a
// drag of it turns the extent into a Distance with the dragged value; To Object draws it to the object's level plus To
// Offset, and a drag sets To Offset (the arrow's tip stays under the pointer); Two Sides draws a second arrow for Distance
// 2 on the side extent.ts secondSide gives it, with a box of its own (upstream canvas.rs, #2183).
//
// Not ported: the taper handle beside the tip, the start offset, the stops at flat faces a drag passes (#2398, extrude_face_snap.rs), wheel stepping over the box
// (value_step.rs) and its step note, and the Preferences switch that hides the boxes (#9479). The arrow's base is the
// mean of the picked regions' outline points, each corner once and none from inside an edge two picked regions share
// (upstream merges the regions first, merge_regions, and takes the mean of the merged outline as a polyline within
// 0.01 mm). Like upstream's, it is a mean of vertices, not an area centroid: a line gives one point and an arc
// many, so a filleted corner or a D shape pulls the arrow towards its arcs.
//
// The Emboss dialog's depth arrow (embossHandles.ts, NuoCAD's own) runs on the same rules at a scale: its geometry's
// `scale` draws the arrow that many times as long as the value and divides the drag by it, so the value moves at
// 1/scale of the pointer's rate along the arrow and snaps to 1/scale of the zoom's step, while the tip stays under the
// pointer. Extrude's scale is 1.

import type { SketchView } from "../../ops/cadops";
import { secondSide, throughAllDistance, throughAllReaches } from "../../ops/extent";
import { pickKey } from "../../sketch/profiles";
import type { Dialog } from "../store";
import { add, camera, dot, halfHeight, sub, type V3 } from "../viewport/camera";
import { pixelSize, project, rayAt } from "../viewport/view";

export type ExtrudeDialog = Extract<Dialog, { kind: "extrude" }>;

/** The square about the arrow's tip a press takes the arrow in (canvas.rs ARROW_TIP), px. */
export const ARROW_TIP = 20;
/** How far from the arrow's stem a press still takes the arrow (canvas.rs ARROW_STEM_REACH), px. */
export const ARROW_STEM_REACH = 6;
/** The shortest arrow drawn (drag_arrow_to's `min`), px. */
export const ARROW_MIN_PX = 40;
/** How far the pointer moves before a press on the arrow is a drag (egui's max_click_dist), px. */
export const DRAG_THRESHOLD_PX = 6;
/** The decimals a snapped drag writes (Preferences › Length decimals, 2 by default upstream). */
export const LENGTH_DECIMALS = 2;

/** Where the arrow stands and how long it is, in the model. */
export interface ArrowGeometry {
  /** On the profile plane, at the middle of the picked regions. */
  readonly base: V3;
  /** The unit direction a growing distance points: the sketch's normal, turned round by Reverse Direction. */
  readonly n: V3;
  /** The length the arrow shows (half the distance for Symmetric), or null while the distance does not read. */
  readonly length: number | null;
  /** Symmetric's distance is the total: the arrow on each side shows half of it (ExtrudeConvention::TotalDistance). */
  readonly symmetric: boolean;
  /** What the arrow sets: Distance (absent), All's reach (a drag turns the extent into a Distance), or To Object's
   *  level plus To Offset (a drag sets To Offset). */
  readonly kind?: "distance" | "all" | "to";
  /** To Object: the object's level along the sketch's normal, from the profile plane. */
  readonly level?: number;
  /** The model length the arrow is drawn per unit of the value, 1 when absent (Extrude). Emboss's depth arrow is drawn
   *  EMBOSS_ARROW_SCALE (10) times its depth: a drag moves the value at a tenth of the pointer's rate and snaps it to a
   *  tenth of snapStep, and the tip stays under the pointer. */
  readonly scale?: number;
}

/** A round step for dragged values at this zoom: 1, 2 or 5 times a power of ten (canvas.rs snap_step). */
export function snapStep(halfHeight: number): number {
  const raw = Math.max(halfHeight / 40, 1e-4);
  const p = 10 ** Math.floor(Math.log10(raw));
  return raw / p < 2 ? p : raw / p < 5 ? 2 * p : 5 * p;
}

/** The parameter along the line `base + dir·t` closest to a view ray (canvas.rs along); null when looking straight
 *  along the line, where there is nothing to drag. `dir` and the ray's direction are unit vectors. */
export function alongLine(ray: { readonly origin: V3; readonly direction: V3 }, base: V3, dir: V3): number | null {
  const w0 = sub(base, ray.origin);
  const b = dot(dir, ray.direction), d = dot(dir, w0), e = dot(ray.direction, w0);
  const den = 1 - b * b;
  if (Math.abs(den) < 1e-6) return null;
  return (b * e - d) / den;
}

/** A snapped drag's length for the field: Length decimals, but never coarser than the step, so the text still matches
 *  what the arrow snapped to (length_input.rs model_drag, #9035). */
export function formatDragLength(mm: number, step: number, decimals = LENGTH_DECIMALS): string {
  const stepPlaces = step > 0 && Number.isFinite(step) ? Math.max(0, Math.ceil(-Math.log10(step))) : 0;
  return `${mm.toFixed(Math.min(8, Math.max(decimals, stepPlaces)))} mm`;
}

/** A free drag's length for the field, every significant digit (length_input.rs model). */
export function formatModelLength(mm: number): string {
  return `${mm} mm`;
}

/** The sketch the Extrude dialog takes its profiles from: the preview's copy while one is shown. */
export function extrudeDialogSketch(d: Pick<ExtrudeDialog, "sketch" | "editing">, sketches: readonly SketchView[], steps: readonly { readonly stepId: string; readonly params: Readonly<Record<string, unknown>> }[]): SketchView | null {
  const id = d.sketch ?? (d.editing ? String(steps.find((x) => x.stepId === d.editing)?.params["sketch"]) : null);
  return sketches.find((k) => k.stepId === id) ?? null;
}

/** What the arrows read from the model: the bodies' boxes (Through All's reach) and the To object's place (its level). */
export interface ArrowModel {
  readonly bodies: readonly { readonly min: V3; readonly max: V3 }[];
  /** A point on the To object (a flat face's centre, a corner), or null when it is not found. */
  readonly toPoint?: V3 | null;
}

/** Where the arrow stands (canvas.rs anchor and draw): null until a profile of the sketch is picked. */
export function extrudeArrow(d: ExtrudeDialog, sk: SketchView | null, parse: (text: string) => number | null, model: ArrowModel = { bodies: [] }): ArrowGeometry | null {
  if (!sk) return null;
  const picked = new Set(d.profiles.map(pickKey));
  const regions = sk.profiles.filter((p) => picked.has(pickKey(p.pick)));
  if (!regions.length) return null;
  // The mean of the outline points (each piece within 0.01 mm, profiles.ts SAG, as upstream's polyline(1e-2)) of the
  // picked regions merged (upstream merge_regions): each corner once, and none from inside an edge two picked regions
  // share, which the merged outline no longer has. A shared point lies inside such an edge when both its neighbours
  // along the outline are shared too; the edge's ends, where the outline turns away, stay.
  const key = ([x, y]: readonly [number, number]) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  const owners = new Map<string, number>();
  for (const r of regions) for (const k of new Set(r.outer.map(key))) owners.set(k, (owners.get(k) ?? 0) + 1);
  const shared = (p: readonly [number, number]) => (owners.get(key(p)) ?? 0) > 1;
  const seen = new Set<string>();
  let sx = 0, sy = 0, count = 0;
  for (const r of regions) {
    const pts = r.outer, n = pts.length;
    pts.forEach((p, i) => {
      const k = key(p);
      if (seen.has(k)) return;
      if (n > 2 && shared(p) && shared(pts[(i + n - 1) % n]!) && shared(pts[(i + 1) % n]!)) return;
      seen.add(k);
      sx += p[0];
      sy += p[1];
      count++;
    });
  }
  if (!count) return null;
  const f = sk.frame;
  const u = sx / count, v = sy / count;
  const base = add(add(f.origin, f.xDir, u), f.yDir, v);
  const symmetric = d.direction === "symmetric";
  const extent = d.extent ?? "distance";
  if (extent === "to") {
    // To Object runs toward its object along the normal: the level plus the offset, in the direction travelled.
    const level = model.toPoint ? dot(sub(model.toPoint, f.origin), f.normal) : null;
    const off = d.toOffset?.trim() ? parse(d.toOffset) : 0;
    const length = level === null || off === null ? null : level + (level >= 0 ? off : -off);
    return { base, n: f.normal, length, symmetric: false, kind: "to", ...(level !== null ? { level } : {}) };
  }
  // Reverse Direction turns the arrow round; Symmetric has no direction to reverse.
  const sign = !symmetric && d.reverse ? -1 : 1;
  const n: V3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
  if (extent === "all") {
    const length = model.bodies.length ? throughAllDistance(throughAllReaches(model.bodies, f.origin, f.normal)) : null;
    return { base, n, length, symmetric, kind: "all" };
  }
  const distance = parse(d.distance);
  const length = distance === null ? null : symmetric ? distance * 0.5 : distance;
  return { base, n, length, symmetric };
}

/** Two Sides' second arrow (canvas.rs, "Distance 2"): from the same base, on the side extent.ts secondSide gives
 *  Distance 2 (the other way from the first side; a negative Distance 2 turns it), as long as Distance 2, or Through
 *  All's reach for Extent Type 2 All. Null for One Side and Symmetric, and while the first arrow has no length. */
export function secondArrow(d: ExtrudeDialog, first: ArrowGeometry | null, sk: SketchView | null, parse: (text: string) => number | null, model: ArrowModel = { bodies: [] }): ArrowGeometry | null {
  if (d.direction !== "two" || !first || first.length === null || !sk) return null;
  const f = sk.frame;
  // The first side along the sketch's normal, signed, and whether it was reached from the model.
  const along = dot(first.n, f.normal) * first.length;
  const reached = first.kind === "to" || first.kind === "all";
  const side = secondSide(along, along < 0, reached);
  const n: V3 = [f.normal[0] * side, f.normal[1] * side, f.normal[2] * side];
  if ((d.extent2 ?? "distance") === "all") {
    const length = model.bodies.length ? throughAllDistance(throughAllReaches(model.bodies, f.origin, f.normal)) : null;
    return { base: first.base, n, length, symmetric: false, kind: "all" };
  }
  return { base: first.base, n, length: parse(d.distance2 ?? ""), symmetric: false };
}

/** To Offset for a drag of To Object's arrow that wrote `text` (the length along the arrow): the length less the
 *  object's level, in the direction travelled. */
export function draggedToOffset(geom: Pick<ArrowGeometry, "level">, text: string): string | null {
  const v = parseFloat(text);
  if (!Number.isFinite(v) || geom.level === undefined) return null;
  const off = geom.level >= 0 ? v - geom.level : geom.level - v;
  return `${Math.round(off * 1e9) / 1e9} mm`;
}

/** The length the arrow is drawn with: at least `min` (the 40 px stub), keeping its sign (drag_arrow_to's `tip`). */
export function drawnLength(length: number, min: number): number {
  return Math.abs(length) < min ? (length < 0 ? -min : min) : length;
}

/** The distance from `p` to the segment from `a` to `b` on screen (canvas.rs to_segment). */
export function toSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const vx = b.x - a.x, vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + vx * t), p.y - (a.y + vy * t));
}

/** Whether a press at `p` is on the arrow's stem rather than at its tip (drag_arrow_to's `on_stem`): a stem press
 *  keeps its gap to the arrow's end through the drag. */
export function onStem(p: { x: number; y: number }, bs: { x: number; y: number }, ts: { x: number; y: number }): boolean {
  const atTip = Math.abs(p.x - ts.x) <= ARROW_TIP / 2 && Math.abs(p.y - ts.y) <= ARROW_TIP / 2;
  return !atTip && toSegment(p, bs, ts) <= ARROW_STEM_REACH;
}

/** Rounds to the nearest integer, a half away from zero, as Rust's f64::round does (snap_step's callers): Math.round
 *  takes -7.5 up to -7. */
export function roundHalfAway(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

/**
 * The Distance a drag writes (drag_arrow_to and draw): `along` is where the pointer is along the arrow's line, less
 * the gap a stem press keeps; snapped to `step` unless `free`. The value goes either way (extrudes are signed): a
 * snapped drag across the profile plane passes through 0, which the preview refuses ("extrude distance is zero") until
 * the pointer moves on, as upstream's does (extrude_preview.rs, #3254). For Symmetric the arrow shows half the
 * distance, so the dragged half is doubled and written as a snapped length, a free drag's too: upstream's draw writes
 * the doubled `shown_value` with format_len_drag either way.
 */
export function draggedDistance(geom: Pick<ArrowGeometry, "symmetric">, along: number, step: number, free: boolean): string {
  const v = free ? along : roundHalfAway(along / step) * step;
  const text = free ? formatModelLength(v) : formatDragLength(v, step);
  if (!geom.symmetric) return text;
  // The shown half goes through its text first, as upstream's `shown_value` does.
  return formatDragLength(parseFloat(text) / 0.5, step);
}

// ---- the arrow on screen, pressed and dragged (drag_arrow_to), at the live camera (viewport/view.ts) --------------------

type Px = { x: number; y: number };

/** The arrow on screen: its base, its tip (none while the distance does not read) and, for Symmetric, the tip of the
 *  arrow the other way (drawn half the distance, without the 40 px stub). */
export function arrowOnScreen(geom: ArrowGeometry): { bs: Px; ts: Px | null; back: Px | null } {
  const min = ARROW_MIN_PX * pixelSize(camera.get());
  const l = geom.length === null ? null : geom.length * (geom.scale ?? 1);
  return {
    bs: project(geom.base),
    ts: l === null ? null : project(add(geom.base, geom.n, drawnLength(l, min))),
    back: geom.symmetric && l !== null ? project(add(geom.base, geom.n, -l)) : null,
  };
}

/** Where along the arrow's line the view ray through a viewport pixel passes closest. */
export function alongAt(geom: ArrowGeometry, p: Px): number | null {
  const r = rayAt(p.x, p.y);
  return alongLine({ origin: r.origin.toArray() as unknown as V3, direction: r.direction.toArray() as unknown as V3 }, geom.base, geom.n);
}

/** A press on the arrow at `p`: the gap the drag keeps between the pointer and the arrow's end, 0 at the tip (#1740). */
export function pressGap(geom: ArrowGeometry, p: Px): number {
  const { bs, ts } = arrowOnScreen(geom);
  if (!ts || geom.length === null || !onStem(p, bs, ts)) return 0;
  const at = alongAt(geom, p);
  return at === null ? 0 : at - geom.length * (geom.scale ?? 1);
}

/** The step a snapped drag of the arrow writes at the live zoom: snapStep, a `scale` times finer for a scaled arrow. */
export function arrowStep(geom: Pick<ArrowGeometry, "scale">): number {
  return snapStep(halfHeight(camera.get())) / (geom.scale ?? 1);
}

/** The Distance the drag writes with the pointer at `p` (null when looking straight along the arrow), snapped to the
 *  zoom's step unless `free`. A scaled arrow writes the pointer's place along it divided by its scale, on its finer step
 *  (arrowStep). */
export function dragTo(geom: ArrowGeometry, gap: number, p: Px, free: boolean): string | null {
  const at = alongAt(geom, p);
  return at === null ? null : draggedDistance(geom, (at - gap) / (geom.scale ?? 1), arrowStep(geom), free);
}

/** What a double-click on the arrow changes (#17402): One Side and Two Sides reverse; Symmetric has no direction to
 *  reverse, and To Object runs toward its object. */
export function reversedByDoubleClick(d: ExtrudeDialog): Partial<ExtrudeDialog> | null {
  return d.direction !== "symmetric" && (d.extent ?? "distance") !== "to" ? { reverse: !d.reverse } : null;
}

// ---- where the value box goes (canvas.rs value_box_full, clear_of_dialog, keep_in_view, rect_at) ----------------------

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The gap left between a value box and what it must not cover (canvas.rs DIALOG_GAP), px. */
export const DIALOG_GAP = 4;

const intersects = (a: Rect, b: Rect): boolean => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
const translate = (r: Rect, dx: number, dy: number): Rect => ({ ...r, left: r.left + dx, top: r.top + dy });

/** A rectangle kept inside the drawing area: one that would leave it moves back to its edge (#18722). */
export function keepInView(r: Rect, view: Rect | null): Rect {
  if (!view) return r;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(hi, lo));
  return { ...r, left: clamp(r.left, view.left, view.left + view.width - r.width), top: clamp(r.top, view.top, view.top + view.height - r.height) };
}

/**
 * Where a value box goes so it does not cover the command window (#6608), inside the drawing area: whole, beside the
 * window (leaving DIALOG_GAP), its left side tried first, then right, above and below; the first side that clears it
 * wins, and a box no side clears keeps its place. The extrude's arrow is no obstacle: its box sits past the tip.
 */
export function clearOfDialog(rect: Rect, dialog: Rect | null, view: Rect | null): Rect {
  const r = keepInView(rect, view);
  if (!dialog || !intersects(r, dialog)) return r;
  const sides: [number, number][] = [
    [dialog.left - DIALOG_GAP - (r.left + r.width), 0],
    [dialog.left + dialog.width + DIALOG_GAP - r.left, 0],
    [0, dialog.top - DIALOG_GAP - (r.top + r.height)],
    [0, dialog.top + dialog.height + DIALOG_GAP - r.top],
  ];
  for (const [dx, dy] of sides) {
    const moved = keepInView(translate(r, dx, dy), view);
    if (!intersects(moved, dialog)) return moved;
  }
  return r;
}

/** The value box's top-left corner (draw): beside the arrow's tip at +(14, −12), or at +(16, −30) from the base while
 *  the distance does not read and there is no arrow; then clear of the command window and inside the view. */
export function valueBoxRect(tip: { x: number; y: number } | null, base: { x: number; y: number }, size: { width: number; height: number }, dialog: Rect | null, view: Rect | null): Rect {
  const at = tip ? { x: tip.x + 14, y: tip.y - 12 } : { x: base.x + 16, y: base.y - 30 };
  return clearOfDialog({ left: at.x, top: at.y, ...size }, dialog, view);
}
