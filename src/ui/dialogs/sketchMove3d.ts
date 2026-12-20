// Move/Copy's 3D Manipulator (step W2 of docs/plans/2026-12-18-3d-sketches.md): the move about world X, Y and Z, ported
// from ui-egui sketch_move_ui.rs (Pose, rows, default_center, parameters, drag, rotated_angles, anchor_on_line,
// anchor_on_grid) and gizmo.rs (rotation, turn_of, axis_angle) with dialogs_move.rs euler_from_axis_angle at solidcraft
// b01cd951. The dialog's state is in sketchMove.ts; this file holds the rules of its 3D side, the handles are in
// viewport/SketchMoveHandles.tsx and viewport/Triad.tsx.
//
// The pose: a pivot `c` and a move `t` in world millimetres and the turns `r` in degrees about world X, then Y, then Z
// through the pivot (the order `sketch.move` `spatial` takes, wireGeom.ts spatialMotion). The handles stand at c + t.
// The pivot is the middle of the box round the entities' points (planar points, a 3D curve's drawn points, an exact
// curve's centre or first point) until a Center is picked, the anchor is moved or a handle is dragged; then it is kept
// (upstream keeps it from the moment the entities are known; NuoCAD's follows the entities until the first drag, as its
// plane form does). A Center picked puts the handles on that point without moving the staged geometry, as upstream's
// refresh does with save_anchor. OK sends `sketch.move` with `entities`, `copy` and `spatial {center, translate,
// rotation}`, always all three, as upstream's parameters.
//
// A ring drag turns about a world axis on top of the turns so far, and the three rotation fields take the X, Y and Z
// angles that make the whole turn (rotated_angles). They are written to a nanometre of a degree, where upstream writes
// twelve decimals: the same value, shorter text.

import type { SketchView } from "../../ops/cadops";
import type { OpCall } from "../../runtime/protocol";
import type { Vec3 } from "../../geom/types";
import { add, dot, sub } from "../../geom/vec3";
import { curvePoints } from "../../sketch/model";
import { spatialMotion } from "../../sketch/wireGeom";
import { formatLength, parseAngle, parseLength } from "../sketch/snap";
import { formatDragLength } from "./extrudeArrow";
import type { SketchMoveDialogState } from "./sketchMove";

type Vec2 = readonly [number, number];
type Px = { readonly x: number; readonly y: number };
type Mat = readonly [Vec3, Vec3, Vec3];
export type Fields3 = readonly [string, string, string];

/** The 3D Manipulator's pose (sketch_move_ui.rs Pose): pivot and move in world mm, turns in degrees about X, Y, Z. */
export interface Pose3 {
  readonly c: Vec3;
  readonly t: Vec3;
  readonly r: Vec3;
}

const AXES = ["X", "Y", "Z"] as const;

/** Where the handles stand (Pose::at). */
export function pose3At(p: Pose3): Vec3 {
  return add(p.c, p.t);
}

/** Where the pose takes the world point `q`: turned about the pivot, then moved (as the command moves it). */
export function placed3(p: Pose3, q: Vec3): Vec3 {
  return spatialMotion(p.c, p.r, p.t).point(q);
}

// ---- turns (gizmo.rs rotation, mul, turn_of; dialogs_move.rs euler_from_axis_angle) --------------------------------

/** The turn by `rad` about world axis `i` (0 X, 1 Y, 2 Z), as rows. */
function about(i: 0 | 1 | 2, rad: number): Mat {
  const c = Math.cos(rad), s = Math.sin(rad);
  if (i === 0) return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (i === 1) return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}

function mul(a: Mat, b: Mat): Mat {
  const row = (i: number): Vec3 => [0, 1, 2].map((j) => a[i]![0] * b[0]![j]! + a[i]![1] * b[1]![j]! + a[i]![2] * b[2]![j]!) as unknown as Vec3;
  return [row(0), row(1), row(2)];
}

const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (r: number): number => (r * 180) / Math.PI;

/** The whole turn the three angles (degrees) make: about X first, then Y, then Z (turn_of with ANGLE_ORDER). */
export function turnOf(r: Vec3): Mat {
  return mul(mul(about(2, rad(r[2])), about(1, rad(r[1]))), about(0, rad(r[0])));
}

/** The X, Y and Z angles (degrees) of a turn made about X, then Y, then Z (euler_from_axis_angle, read off the turn
 *  itself: R = Rz·Ry·Rx, whose last row is (−sin ry, cos ry sin rx, cos ry cos rx)). */
export function anglesOf(m: Mat): Vec3 {
  const ry = Math.asin(Math.min(1, Math.max(-1, -m[2][0])));
  // Half a turn about X or Y: only rx + rz shows; rz is kept at zero.
  if (Math.abs(m[2][1]) + Math.abs(m[2][2]) < 1e-9) return [deg(Math.atan2(-m[1][2], m[1][1])), deg(ry), 0];
  return [deg(Math.atan2(m[2][1], m[2][2])), deg(ry), deg(Math.atan2(m[1][0], m[0][0]))];
}

/** The angles after a ring turns `angle` radians about world axis `ring` on top of the turn `r` (rotated_angles). */
export function rotatedAngles(r: Vec3, ring: 0 | 1 | 2, angle: number): Vec3 {
  return anglesOf(mul(about(ring, angle), turnOf(r)));
}

/** The same placement with its handles at `target` (Pose::with_anchor): the pivot becomes the point the pose takes to
 *  `target`, the move what takes it there, so nothing staged moves. */
export function withAnchor3(p: Pose3, target: Vec3): Pose3 {
  const m = turnOf(p.r);
  const v = sub(sub(target, p.t), p.c);
  // The inverse of a turn is its transpose.
  const back: Vec3 = [m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2], m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2], m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2]];
  const c = add(p.c, back);
  return { c, t: sub(target, c), r: p.r };
}

// ---- the pivot (default_center, add_wire_anchors) -------------------------------------------------------------------

/** A sketch point in the world. */
export function sketchWorld(sk: Pick<SketchView, "frame">, q: Vec2): Vec3 {
  const f = sk.frame;
  return add(add(f.origin, f.xDir, q[0]), f.yDir, q[1]);
}

const pointPos = (sk: SketchView, id: string): Vec2 | null => sk.points.find((q) => q.id === id)?.pos ?? null;

/** The world points the entities are built on: a planar curve's points, a point, a 3D curve's drawn points, or for an
 *  exact one (a curve moved off the plane, which has none) its centre or first point (add_wire_anchors). */
export function entityWorldPoints(sk: SketchView, entities: readonly string[]): Vec3[] {
  const out: Vec3[] = [];
  for (const id of entities) {
    const c = sk.curves.find((x) => x.id === id);
    const w = c ? undefined : (sk.wires ?? []).find((x) => x.id === id);
    if (c) {
      for (const q of curvePoints(c)) {
        const p = pointPos(sk, q);
        if (p) out.push(sketchWorld(sk, p));
      }
    } else if (w) {
      if (w.fit.length) out.push(...w.fit);
      else for (const e of w.exact ?? []) out.push(e.type === "circle" ? e.origin : e.points[0]!);
    } else {
      const p = pointPos(sk, id);
      if (p) out.push(sketchWorld(sk, p));
    }
  }
  return out;
}

/** The middle of the box round the entities' world points (default_center); null with none. */
export function defaultCenter3(sk: SketchView, entities: readonly string[]): Vec3 | null {
  const ps = entityWorldPoints(sk, entities);
  if (!ps.length) return null;
  const lo = [0, 1, 2].map((i) => Math.min(...ps.map((p) => p[i]!)));
  const hi = [0, 1, 2].map((i) => Math.max(...ps.map((p) => p[i]!)));
  return [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
}

/** The pivot: the one kept, the Center point, the plane form's anchor, or the entities' middle. */
export function pivot3(d: Pick<SketchMoveDialogState, "pivot3" | "center" | "entities">, sk: SketchView): Vec3 | null {
  if (d.pivot3) return d.pivot3;
  if (d.center && "point" in d.center) {
    const p = pointPos(sk, d.center.point);
    if (p) return sketchWorld(sk, p);
  }
  if (d.center && "at" in d.center) return sketchWorld(sk, d.center.at);
  return defaultCenter3(sk, d.entities);
}

// ---- fields, pose, call ---------------------------------------------------------------------------------------------

/** Three fields' values: empty reads as none (sketch_move_ui.rs vector), else the number each says; or the index of the
 *  first that does not read. */
function read3(text: Fields3, parse: (t: string) => number | null): Vec3 | number {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const v = text[i]!.trim() === "" ? 0 : parse(text[i]!);
    if (v === null || !Number.isFinite(v)) return i;
    out.push(v);
  }
  return out as unknown as Vec3;
}

const lengthError = (label: string) => `${label} must be a length such as 5 or 5 mm (parameter expressions are not ported yet)`;

/** The pose the 3D Manipulator stages, or why its fields do not make one (sketch_move_ui.rs pose). With Move Anchor on
 *  and Anchor X, Y and Z typed, they place the handles; one that does not read refuses rather than send the pivot it
 *  hides. */
export function pose3Of(d: SketchMoveDialogState, sk: SketchView): Pose3 | string {
  const c = d.entities.length ? pivot3(d, sk) : null;
  if (!c) return "Select the sketch curves or points to move first";
  const t = read3(d.move3, parseLength);
  if (typeof t === "number") return lengthError(`${AXES[t]} Distance`);
  const r = read3(d.turn3, parseAngle);
  if (typeof r === "number") return `${AXES[r]} Rotation must be a number of degrees such as 30 or 30 deg (parameter expressions are not ported yet)`;
  const pose = { c, t, r };
  if (d.anchor && d.anchorText3) {
    const at = read3(d.anchorText3, parseLength);
    if (typeof at === "number") return lengthError(`Anchor ${AXES[at]}`);
    return withAnchor3(pose, at);
  }
  return pose;
}

/** The call the 3D Manipulator makes (sketch_move_ui.rs parameters): the entities, Create Copy and `spatial` with the
 *  pivot, the move and the turns, all three always. A still pose is refused here, as the plane form's is, rather than
 *  sent for the command to refuse (its in-plane shortcut asks for a move or a turn). */
export function spatialCall(d: SketchMoveDialogState, sk: SketchView): OpCall | string {
  const p = pose3Of(d, sk);
  if (typeof p === "string") return p;
  if ([...p.t, ...p.r].every((v) => Math.abs(v) < 1e-9)) return "Type a distance or an angle to move by";
  return { op: "sketch.edit", command: "sketch.move", params: { entities: [...d.entities], copy: d.copy, spatial: { center: [...p.c], translate: [...p.t], rotation: [...p.r] } } };
}

/** A length a pose writes into a field: exact to a nanometre. */
const exact = (mm: number): string => `${Number(mm.toFixed(9)) + 0} mm`;
/** An angle a ring writes: exact to a nanodegree. */
const exactAngle = (d: number): string => `${Number(d.toFixed(9)) + 0} deg`;

/** The fields for a new pose `p` (save_anchor): the pivot kept, the distances written, the anchor's typed text gone. */
export function anchorPatch3(p: Pose3, target: Vec3): Partial<SketchMoveDialogState> {
  const next = withAnchor3(p, target);
  return { pivot3: next.c, move3: [exact(next.t[0]), exact(next.t[1]), exact(next.t[2])], anchorText3: null };
}

/** The handles to `target` without moving the staged geometry. */
export function placeAnchor3(d: SketchMoveDialogState, sk: SketchView, target: Vec3): Partial<SketchMoveDialogState> | null {
  const p = pose3Of(d, sk);
  return typeof p === "string" ? null : anchorPatch3(p, target);
}

/** Anchor X, Y and Z typed: kept as typed, and once all three read the handles go there. */
export function typeAnchor3(d: SketchMoveDialogState, sk: SketchView, text: Fields3): Partial<SketchMoveDialogState> {
  const at = read3(text, parseLength);
  const placed = typeof at === "number" ? null : placeAnchor3({ ...d, anchorText3: null }, sk, at);
  return { ...(placed ?? {}), anchorText3: [text[0], text[1], text[2]] };
}

/** Anchor X, Y and Z where the handles stand, for fields not being typed. */
export function anchorFields3(d: SketchMoveDialogState, sk: SketchView): Fields3 {
  if (d.anchorText3) return d.anchorText3;
  const p = pose3Of(d, sk);
  const at = typeof p === "string" ? pivot3(d, sk) : pose3At(p);
  return at ? [formatLength(at[0]), formatLength(at[1]), formatLength(at[2])] : ["", "", ""];
}

// ---- drags (sketch_move_ui.rs drag) ---------------------------------------------------------------------------------

/** The canvas box's labels: 0–2 the distances, 3–5 the rotations (canvas_field). */
export const BOX_FIELDS3: readonly { readonly label: string; readonly key: "move3" | "turn3"; readonly i: 0 | 1 | 2 }[] = [
  { label: "X Distance", key: "move3", i: 0 },
  { label: "Y Distance", key: "move3", i: 1 },
  { label: "Z Distance", key: "move3", i: 2 },
  { label: "X Rotation", key: "turn3", i: 0 },
  { label: "Y Rotation", key: "turn3", i: 1 },
  { label: "Z Rotation", key: "turn3", i: 2 },
];

/** What a drag adds to: the pose at the press and the distances' text then. */
export interface DragStart3 {
  readonly pose: Pose3;
  readonly text: Fields3;
}

export function dragStart3(d: SketchMoveDialogState, sk: SketchView): DragStart3 | null {
  const pose = pose3Of(d, sk);
  return typeof pose === "string" ? null : { pose, text: d.move3 };
}

/**
 * The distances after a drag that moved the handles by `delta` (world mm, already on the step): each distance the drag
 * moved is its value at the press plus the drag, the others keep their text. An arrow (`axis`) shows its distance in
 * the canvas box. The pivot is kept from the press, so adding entities after a drag moves nothing staged.
 */
export function translateDrag3(start: DragStart3, delta: Vec3, step: number, free: boolean, axis: 0 | 1 | 2 | null): Partial<SketchMoveDialogState> {
  const write = (i: 0 | 1 | 2): string => {
    if (Math.abs(delta[i]) < 1e-12) return start.text[i];
    const mm = start.pose.t[i] + delta[i];
    return free || step <= 0 ? formatLength(mm) : formatDragLength(mm, step);
  };
  return { pivot3: start.pose.c, move3: [write(0), write(1), write(2)], ...(axis !== null ? { field3: axis } : {}) };
}

/** The rotations after ring `ring` turned `angle` radians since the press (snapped by the caller): the angles that make
 *  the press's turn and the ring's together; the canvas box shows the ring's rotation. */
export function ringDrag3(start: DragStart3, ring: 0 | 1 | 2, angle: number): Partial<SketchMoveDialogState> {
  const r = rotatedAngles(start.pose.r, ring, angle);
  return { pivot3: start.pose.c, turn3: [exactAngle(r[0]), exactAngle(r[1]), exactAngle(r[2])], field3: (3 + ring) as 3 | 4 | 5 };
}

// ---- the anchor's snaps (anchor_on_line, anchor_on_grid) -----------------------------------------------------------

/** The lines the sketch shows with the pose staged (anchor_on_line): its planar lines and its two-point 3D lines; a picked
 *  one is drawn where the pose takes it, and with Create Copy where it was as well. */
export function shownSegments3(d: SketchMoveDialogState, sk: SketchView, p: Pose3): [Vec3, Vec3][] {
  const picked = new Set(d.entities);
  const out: [Vec3, Vec3][] = [];
  const line = (id: string, a: Vec3, b: Vec3) => {
    if (picked.has(id)) out.push([placed3(p, a), placed3(p, b)]);
    if (d.copy || !picked.has(id)) out.push([a, b]);
  };
  for (const c of sk.curves) {
    if (c.type !== "line") continue;
    const a = pointPos(sk, c.start), b = pointPos(sk, c.end);
    if (a && b) line(c.id, sketchWorld(sk, a), sketchWorld(sk, b));
  }
  for (const w of sk.wires ?? []) if (!w.arc && w.control === undefined && !w.exact?.length && w.fit.length === 2) line(w.id, w.fit[0]!, w.fit[1]!);
  return out;
}

/** How far from a line a press still takes it, and from an end or the middle, px. */
const REACH_PX = 10;

function segDist(q: Px, a: Px, b: Px): number {
  const abx = b.x - a.x, aby = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((q.x - a.x) * abx + (q.y - a.y) * aby) / Math.max(abx * abx + aby * aby, 1e-12)));
  return Math.hypot(a.x + abx * t - q.x, a.y + aby * t - q.y);
}

/** The point of segment a–b nearest the view ray (viewport.rs ray_segment_closest). */
export function raySegmentClosest(ray: { readonly origin: Vec3; readonly direction: Vec3 }, a: Vec3, b: Vec3): Vec3 {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  if (len2 <= 0) return a;
  const w0 = sub(a, ray.origin);
  const bb = dot(ab, ray.direction), dd = dot(ab, w0), e = dot(ray.direction, w0);
  const den = len2 - bb * bb;
  const s = Math.abs(den) < 1e-12 ? 0 : Math.min(1, Math.max(0, (bb * e - dd) / den));
  return add(a, ab, s);
}

/**
 * Where a press at `px` puts the anchor on a line the sketch shows (anchor_on_line): the nearest line within REACH_PX; on
 * it, an end or the middle within that reach, else the point nearest the view ray rounded along the line to `step`
 * (as it lies, with no step). Null with no line there.
 */
export function anchorOnLine3(lines: readonly (readonly [Vec3, Vec3])[], px: Px, ray: { readonly origin: Vec3; readonly direction: Vec3 }, screen: (q: Vec3) => Px | null, step: number): Vec3 | null {
  let best: { d: number; a: Vec3; b: Vec3 } | null = null;
  for (const [a, b] of lines) {
    const sa = screen(a), sb = screen(b);
    if (!sa || !sb) continue;
    const d = segDist(px, sa, sb);
    if (d <= REACH_PX && (!best || d < best.d)) best = { d, a, b };
  }
  if (!best) return null;
  const { a, b } = best;
  const at = raySegmentClosest(ray, a, b);
  if (step <= 0) return at;
  let near: { d: number; q: Vec3 } | null = null;
  for (const q of [a, b, add(a, sub(b, a), 0.5)]) {
    const s = screen(q);
    const d = s ? Math.hypot(s.x - px.x, s.y - px.y) : Infinity;
    if (d < REACH_PX && (!near || d < near.d)) near = { d, q };
  }
  if (near) return near.q;
  const ab = sub(b, a);
  const len = Math.hypot(ab[0], ab[1], ab[2]);
  if (len <= 0) return a;
  const along = dot(sub(at, a), ab) / len;
  const r = Math.min(len, Math.max(0, Math.round(along / step) * step));
  return add(a, ab, r / len);
}
