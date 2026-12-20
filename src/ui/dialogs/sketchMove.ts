// Move/Copy Sketch Entities (M): the dialog's state, the call it makes and what a click in the sketch puts into it,
// ported from ui-egui sketch_modify_ui.rs (Mod::Move: rows, refresh_move, commands, point_to_point) at solidcraft
// b01cd951. The dialog never changes the design until OK; its preview is the same call (SketchMoveDialog.tsx). It
// replaces NuoCAD's own two-click Move tool.
//
// The inputs are upstream's: Entities (the curves and points to move, the selection when the dialog opens), Center (a
// sketch point the turn is about), From and To (two sketch points; their difference fills X Distance and Y Distance, as
// refresh_move fills them). The values: X Distance, Y Distance and Angle, and Create Copy. sketch.move turns the
// entities by Angle about the centre, then moves them by X and Y Distance.
//
// The pose (upstream sketch_move_ui.rs Pose, 7e99baf300, taken into the sketch plane): a pivot `c`, the move `t` and the
// turn `a`. The handles stand at c + t, where the move takes the pivot (the turn leaves it where it is). Upstream's 3D
// form pivots on the middle of the box round the entities' points until a Center is picked or the anchor is moved
// (default_center), and NuoCAD's does too; upstream's plane form turns about the sketch origin when no Center is picked,
// which its handles do not show. Move Anchor (7e99baf300's snapping pivot) puts the handles elsewhere without moving
// the staged geometry (Pose::with_anchor): a click on a line puts them on it, at an end or the middle within 10 px, else
// rounded along it to a tenth of the sketch grid; a click elsewhere puts them on the grid; the arrows drag them along
// x or y, the square and the ball onto a line or across the plane; Anchor X and Anchor Y take them to a typed place.
// Turned off, the arrows and the ring move and turn about the new pivot. A Center picked moves the pivot the same way.
//
// In a sketch with 3D on when the dialog opens (sketch_modify_ui.rs Move three_d), Z Distance moves the entities along
// the sketch's normal as well (`sketch.move` `z`), and the handles get a Z arrow and the XZ and YZ squares. The 3D
// Manipulator (sketch_move_ui.rs, step W2 of docs/plans/2026-12-18-3d-sketches.md) moves and turns about world X, Y and
// Z instead: its rules are in sketchMove3d.ts. Move Anchor serves both: upstream has it in the 3D Manipulator only, and
// NuoCAD took it into the plane earlier.
//
// Not ported: expressions in the fields. From and To write the distances once, when
// the second of them is picked: upstream writes them on every frame while both are picked, so a typed distance does
// not hold; NuoCAD's does. The anchor snaps to the sketch's lines as upstream's does, not to its other curves.

import type { SketchView } from "../../ops/cadops";
import type { OpCall } from "../../runtime/protocol";
import type { Vec3 } from "../../geom/types";
import { toLocal } from "../../geom/frame";
import { curvePoints, ORIGIN } from "../../sketch/model";
import { formatLength, parseAngle, parseLength } from "../sketch/snap";
import { isPointWire, segmentDistance } from "../sketch/wires";
import { formatDragLength } from "./extrudeArrow";
import { placeAnchor3, spatialCall, sketchWorld } from "./sketchMove3d";
import { unported } from "../unported";

type Vec2 = readonly [number, number];
type Px = { readonly x: number; readonly y: number };

export interface SketchMoveDialogState {
  readonly kind: "sketchMove";
  /** The curves and points to move or copy, in pick order. */
  readonly entities: readonly string[];
  /** The pivot: a sketch point picked as Center, a place in the sketch, or null for the middle of the box round the
   *  entities' points. */
  readonly center: { readonly point: string } | { readonly at: Vec2 } | null;
  /** From and To: sketch points whose difference X and Y Distance take. */
  readonly from: string | null;
  readonly to: string | null;
  /** The selection input a click in the sketch fills: 0 Entities, 1 Center, 2 From, 3 To. */
  readonly input: 0 | 1 | 2 | 3;
  readonly x: string;
  readonly y: string;
  readonly angle: string;
  /** Create Copy: the moved copies are added and the entities stay. */
  readonly copy: boolean;
  /** Move Anchor: clicks and drags place the pivot without moving the staged geometry (sketch_move_ui.rs anchor_mode). */
  readonly anchor: boolean;
  /** Anchor X and Anchor Y as typed, while they differ from where the pivot is; null shows where it is. */
  readonly anchorText: readonly [string, string] | null;
  /** The value the canvas box beside the handles holds: 0 X Distance, 1 Y Distance, 2 Angle, 3 Z Distance
   *  (dialogs_move.rs value_field: the field of the arrow or ring last dragged). */
  readonly field: 0 | 1 | 2 | 3;
  /** The sketch had 3D on when the dialog opened (sketch_modify_ui.rs Move three_d): Z Distance shows. */
  readonly threeD: boolean;
  /** Z Distance: along the sketch's normal, with `threeD`. */
  readonly z: string;
  /** 3D Manipulator (sketch_move_ui.rs spatial_mode): the move about world X, Y and Z (sketchMove3d.ts). */
  readonly spatial: boolean;
  /** Its X, Y and Z Distance, and X, Y and Z Rotation, as typed. */
  readonly move3: readonly [string, string, string];
  readonly turn3: readonly [string, string, string];
  /** Its pivot in world mm once kept (a Center picked, the anchor moved, a handle dragged); null: from the picks. */
  readonly pivot3: Vec3 | null;
  /** Its Anchor X, Y and Z as typed, while they differ from where the handles are; null shows where they are. */
  readonly anchorText3: readonly [string, string, string] | null;
  /** The value its canvas box holds: 0–2 the distances, 3–5 the rotations (sketchMove3d.ts BOX_FIELDS3). */
  readonly field3: 0 | 1 | 2 | 3 | 4 | 5;
}

/** The dialog as Move opens it (sketch_modify_ui.rs start): the selection becomes its entities; with some, a click
 *  fills Center next. */
export function newMoveDialog(entities: readonly string[], threeD = false): SketchMoveDialogState {
  return {
    kind: "sketchMove", entities: [...entities], center: null, from: null, to: null, input: entities.length ? 1 : 0, x: "0 mm", y: "0 mm", angle: "0 deg", copy: false, anchor: false, anchorText: null, field: 0,
    threeD, z: "0 mm", spatial: false, move3: ["0 mm", "0 mm", "0 mm"], turn3: ["0 deg", "0 deg", "0 deg"], pivot3: null, anchorText3: null, field3: 0,
  };
}

/** The pivot, the move and the turn (degrees) the dialog stages (sketch_move_ui.rs Pose). */
export interface Pose {
  readonly c: Vec2;
  readonly t: Vec2;
  readonly a: number;
  /** Along the sketch's normal, in a 3D sketch (Z Distance); absent is none. */
  readonly z?: number;
}

/** Where the handles stand: the pivot, moved (Pose::at). */
export function poseAt(p: Pose): Vec2 {
  return [p.c[0] + p.t[0], p.c[1] + p.t[1]];
}

/** `q` turned `deg` degrees about `c`. */
export function turned(q: Vec2, c: Vec2, deg: number): Vec2 {
  const r = (deg * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
  const u = q[0] - c[0], v = q[1] - c[1];
  return [c[0] + u * cos - v * sin, c[1] + u * sin + v * cos];
}

/** Where the pose puts the sketch point `q`: turned about the pivot, then moved. */
export function placed(p: Pose, q: Vec2): Vec2 {
  const r = turned(q, p.c, p.a);
  return [r[0] + p.t[0], r[1] + p.t[1]];
}

/** The same placement with its handles at `target` (Pose::with_anchor): the pivot becomes the point the pose takes to
 *  `target` and the move what takes it there, so nothing staged moves. */
export function withAnchor(p: Pose, target: Vec2): Pose {
  const c = turned([target[0] - p.t[0], target[1] - p.t[1]], p.c, -p.a);
  return { c, t: [target[0] - c[0], target[1] - c[1]], a: p.a, ...(p.z !== undefined ? { z: p.z } : {}) };
}

/** The same placement turned about `c` instead: the move becomes what keeps every staged point where it was, so a
 *  Center picked after a turn moves nothing (the pivot is the picked point, as `sketch.move` gets it). */
export function aboutPivot(p: Pose, c: Vec2): Pose {
  const at = placed(p, c);
  return { c, t: [at[0] - c[0], at[1] - c[1]], a: p.a, ...(p.z !== undefined ? { z: p.z } : {}) };
}

/** A field's value: empty reads as none (sketch_move_ui.rs vector), else the number it says, or null. */
function read(text: string, parse: (t: string) => number | null): number | null {
  return text.trim() === "" ? 0 : parse(text);
}

/** The points the entities are built on: their own, and each curve's. */
function entityPoints(sk: SketchView, entities: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of entities) {
    const c = sk.curves.find((x) => x.id === id);
    if (c) for (const q of curvePoints(c)) out.add(q);
    else if (sk.points.some((q) => q.id === id)) out.add(id);
  }
  return out;
}

const pos = (sk: SketchView, id: string): Vec2 | null => sk.points.find((q) => q.id === id)?.pos ?? null;
const wirePointWorld = (sk: SketchView, id: string): Vec3 | null => {
  const w = (sk.wires ?? []).find((x) => x.id === id);
  return w && isPointWire(w) ? w.fit[0]! : null;
};

/** The middle of the box round the entities' points (including 3D wires projected onto the sketch plane); null with none. */
export function defaultCenter(sk: SketchView, entities: readonly string[]): Vec2 | null {
  let lo: [number, number] | null = null, hi: [number, number] | null = null;
  const include = (p: Vec2) => {
    lo = lo ? [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])] : [p[0], p[1]];
    hi = hi ? [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])] : [p[0], p[1]];
  };
  for (const id of entityPoints(sk, entities)) {
    const p = pos(sk, id);
    if (p) include(p);
  }
  for (const id of entities) {
    const w = (sk.wires ?? []).find((x) => x.id === id);
    if (!w) continue;
    const pts = w.fit.length ? w.fit : (w.exact ?? []).map((e) => (e.type === "circle" ? e.origin : e.points[0]!));
    for (const q of pts) include(toLocal(sk.frame, q));
  }
  return lo && hi ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] : null;
}

/** The pivot: the Center point (planar or 3D point projected onto the plane), the place given or the entities' middle. */
export function pivot(d: Pick<SketchMoveDialogState, "center" | "entities">, sk: SketchView): Vec2 | null {
  if (d.center && "point" in d.center) {
    const p = pos(sk, d.center.point);
    if (p) return p;
    const w = wirePointWorld(sk, d.center.point);
    return w ? toLocal(sk.frame, w) : null;
  }
  if (d.center) return d.center.at;
  return defaultCenter(sk, d.entities);
}

/** The pose the dialog stages, or why its fields do not make one. */
export function poseOf(d: SketchMoveDialogState, sk: SketchView): Pose | string {
  if (!d.entities.length) return "Select the sketch curves or points to move first";
  const c = pivot(d, sk);
  if (!c) return "Select the sketch curves or points to move first";
  const x = read(d.x, parseLength), y = read(d.y, parseLength), a = read(d.angle, parseAngle);
  if (x === null) return `X Distance must be a length such as 5 or 5 mm ${unported().parameterExpressions}`;
  if (y === null) return `Y Distance must be a length such as 5 or 5 mm ${unported().parameterExpressions}`;
  if (a === null) return `Angle must be a number of degrees such as 30 or 30 deg ${unported().parameterExpressions}`;
  if (!d.threeD) return { c, t: [x, y], a };
  const z = read(d.z, parseLength);
  if (z === null) return `Z Distance must be a length such as 5 or 5 mm ${unported().parameterExpressions}`;
  return { c, t: [x, y], a, z };
}

/** The call the dialog makes, or why it cannot yet (sketch_modify_ui.rs commands, Mod::Move): sketch.move with the
 *  entities, the move, with a turn the turn and its pivot (the Center point by its id), with a Z Distance `z`; Create
 *  Copy adds `copy`. The 3D Manipulator makes its own (sketchMove3d.ts spatialCall). */
export function moveCall(d: SketchMoveDialogState, sk: SketchView): OpCall | string {
  if (d.spatial) return spatialCall(d, sk);
  const p = poseOf(d, sk);
  if (typeof p === "string") return p;
  const z = p.z ?? 0;
  if (Math.abs(p.t[0]) < 1e-9 && Math.abs(p.t[1]) < 1e-9 && Math.abs(p.a) < 1e-9 && Math.abs(z) < 1e-9) return "Type a distance or an angle to move by";
  const params: { entities: string[]; translate: [number, number]; angle?: number; center?: [number, number] | string; z?: number; copy?: boolean } = { entities: [...d.entities], translate: [p.t[0], p.t[1]] };
  if (Math.abs(z) >= 1e-9) params.z = z;
  if (Math.abs(p.a) >= 1e-9) {
    params.angle = p.a;
    params.center = d.center && "point" in d.center && pos(sk, d.center.point) ? d.center.point : [p.c[0], p.c[1]];
  }
  if (d.copy) params.copy = true;
  return { op: "sketch.edit", command: "sketch.move", params };
}

/** A length a pose writes into a field: exact to a nanometre, so the staged geometry stays where it was. */
export function exactLength(mm: number): string {
  return `${Number(mm.toFixed(9)) + 0} mm`;
}

/** The fields for a new pivot `c` and move `t` (the turn unchanged): the anchor's typed text goes. */
function poseFields(p: Pose): Pick<SketchMoveDialogState, "x" | "y" | "anchorText"> {
  return { x: exactLength(p.t[0]), y: exactLength(p.t[1]), anchorText: null };
}

/** The handles to `target` without moving the staged geometry (sketch_move_ui.rs save_anchor). */
export function placeAnchor(d: SketchMoveDialogState, sk: SketchView, target: Vec2): Partial<SketchMoveDialogState> | null {
  const p = poseOf(d, sk);
  if (typeof p === "string") return null;
  const next = withAnchor(p, target);
  return { center: { at: next.c }, ...poseFields(next) };
}

/** Anchor X and Anchor Y typed (sketch_move_ui.rs rows, the anchor fields): the text is kept as typed, and once both read
 *  the handles go there. */
export function typeAnchor(d: SketchMoveDialogState, sk: SketchView, text: readonly [string, string]): Partial<SketchMoveDialogState> {
  const x = parseLength(text[0]), y = parseLength(text[1]);
  const placedThere = x !== null && y !== null ? placeAnchor(d, sk, [x, y]) : null;
  return { ...(placedThere ?? {}), anchorText: [text[0], text[1]] };
}


/** Center cleared (its chip's ×, or a second click on its point): the pivot falls back to the middle of the entities,
 *  and X and Y Distance are written for it so the staged geometry stays where it is, a turn already typed included, as
 *  a Center picked keeps it (pickIntoMove). */
export function clearCenter(d: SketchMoveDialogState, sk: SketchView): Partial<SketchMoveDialogState> {
  const p = poseOf(d, sk);
  const c = defaultCenter(sk, d.entities);
  if (typeof p === "string" || !c) return { center: null };
  return { center: null, ...poseFields(aboutPivot(p, c)) };
}

/** A click in the open sketch, into the dialog's active input (dialogs.rs selection inputs): an entity toggles in or
 *  out; Center, From and To take a point, a second click on the same point clearing it. A string says why the click
 *  does not fit. From and To picked fill X and Y Distance with To − From (refresh_move, point_to_point). */
export function pickIntoMove(d: SketchMoveDialogState, sk: SketchView, hit: { kind: "skpoint" | "skcurve"; id: string }): Partial<SketchMoveDialogState> | string {
  if (d.input === 0) {
    if (hit.id === ORIGIN) return "The sketch origin cannot move";
    return { entities: d.entities.includes(hit.id) ? d.entities.filter((x) => x !== hit.id) : [...d.entities, hit.id] };
  }
  const name = d.input === 1 ? "Center" : d.input === 2 ? "From" : "To";
  if (hit.kind !== "skpoint") return `${name}: pick a sketch point (an end, a centre, the origin or a point)`;
  if (d.input === 1) {
    if (d.center && "point" in d.center && d.center.point === hit.id) return d.spatial ? { center: null } : clearCenter(d, sk);
    const flatAt = pos(sk, hit.id);
    const w3 = wirePointWorld(sk, hit.id);
    // The 3D Manipulator: the handles go to the point, the staged geometry stays (sketch_move_ui.rs refresh, save_anchor).
    if (d.spatial) {
      const worldAt = flatAt ? sketchWorld(sk, flatAt) : w3;
      return { center: { point: hit.id }, ...(worldAt ? placeAnchor3(d, sk, worldAt) ?? {} : {}) };
    }
    const planarAt = flatAt ?? (w3 ? toLocal(sk.frame, w3) : null);
    const p = poseOf(d, sk);
    if (!planarAt || typeof p === "string") return { center: { point: hit.id } };
    return { center: { point: hit.id }, ...poseFields(aboutPivot(p, planarAt)) };
  }
  const key = d.input === 2 ? "from" : "to";
  const value = d[key] === hit.id ? null : hit.id;
  const next = { ...d, [key]: value };
  const a = next.from ? pos(sk, next.from) : null, b = next.to ? pos(sk, next.to) : null;
  return {
    [key]: value,
    ...(key === "from" && value !== null && next.to === null ? { input: 3 as const } : {}),
    ...(a && b ? { x: exactLength(b[0] - a[0]), y: exactLength(b[1] - a[1]), field: 0 as const } : {}),
  };
}

/** The entities the dialog lights in the sketch: its picks. */
export function moveDialogPicks(d: { kind: string } | null): string[] {
  if (d?.kind !== "sketchMove") return [];
  const m = d as SketchMoveDialogState;
  return [...m.entities, ...[m.center && "point" in m.center ? m.center.point : null, m.from, m.to].filter((x): x is string => x !== null)];
}

// ---- the handles (ui-egui canvas.rs sketch_move_triad and sketch_move_drag, 270e96a7d8; gizmo.rs) ---------------------

/** The arrows' length on screen, px (gizmo.rs LEN_PX). The arrows run from STEM_FROM of it, the square spans SQUARE of
 *  it in both directions, and the ring's radius is RING of it (gizmo.rs shapes, RING). */
export const TRIAD_LEN_PX = 110;
export const STEM_FROM = 0.18;
export const SQUARE: readonly [number, number] = [0.25, 0.45];
export const RING = 0.62;
/** The turn's step without a modifier, degrees (gizmo.rs show_with: 5°). */
export const TURN_STEP_DEG = 5;

/** What a drag adds to: the distances and the turn as they read at the press, and the distances' text then. */
export interface DragStart {
  readonly x: number;
  readonly y: number;
  readonly a: number;
  readonly text: readonly [string, string];
  /** Z Distance at the press and its text, in a 3D sketch. */
  readonly z?: number;
  readonly zText?: string;
}

/** The values a drag starts from (sketch_move_drag's drag0), or null while a field does not read. */
export function dragStart(d: SketchMoveDialogState): DragStart | null {
  const x = read(d.x, parseLength), y = read(d.y, parseLength), a = read(d.angle, parseAngle);
  if (x === null || y === null || a === null) return null;
  if (!d.threeD) return { x, y, a, text: [d.x, d.y] };
  const z = read(d.z, parseLength);
  return z === null ? null : { x, y, a, text: [d.x, d.y], z, zText: d.z };
}

/** `v` on the step, unless free (gizmo.rs snap). */
const snapTo = (v: number, step: number, free: boolean): number => (free || step <= 0 ? v : Math.round(v / step) * step);

/**
 * X, Y and Z Distance after a drag of the arrows (`axes` the one it moves along) or of a square or the ball by `delta`
 * along the sketch's x, y and normal (canvas.rs sketch_move_drag): each moved distance is its value at the press plus
 * the drag, snapped to `step` (snap_step at the view's zoom) unless `free`; a distance the drag does not move keeps its
 * text. Z Distance moves only in a 3D sketch. An arrow shows its distance in the canvas box (show_handle_value); the
 * squares and the ball leave the box alone.
 */
export function translateDrag(start: DragStart, axes: readonly boolean[], delta: readonly number[], step: number, free: boolean): Partial<SketchMoveDialogState> {
  const value = [start.x, start.y, start.z ?? 0], text = [start.text[0], start.text[1], start.zText ?? ""];
  const write = (i: 0 | 1 | 2): string => {
    const v = snapTo(delta[i] ?? 0, step, free);
    if (!axes[i] || v === 0) return text[i]!;
    const mm = value[i]! + v;
    return free ? formatLength(mm) : formatDragLength(mm, step);
  };
  const patch: Partial<SketchMoveDialogState> = { x: write(0), y: write(1), ...(start.zText !== undefined ? { z: write(2) } : {}) };
  const moved = [0, 1, 2].filter((i) => axes[i]);
  return moved.length === 1 ? { ...patch, field: moved[0] === 2 ? 3 : (moved[0] as 0 | 1) } : patch;
}

/** Angle after the ring has turned `turned` radians since the press, in TURN_STEP_DEG steps unless `free`, written to
 *  a hundredth of a degree (sketch_move_drag's Rotate); the canvas box shows the Angle. */
export function turnDrag(start: DragStart, turned: number, free: boolean): Partial<SketchMoveDialogState> {
  const deg = start.a + (snapTo(turned, (TURN_STEP_DEG * Math.PI) / 180, free) * 180) / Math.PI;
  return { angle: `${Math.round(deg * 100) / 100 + 0} deg`, field: 2 };
}

/** The angle from `last` to `now` the short way round (gizmo.rs show_with, the ring's unwrapping). */
export function turnBetween(last: number, now: number): number {
  let d = now - last;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** The canvas box's label and the field it writes. */
export const BOX_FIELDS: readonly { readonly label: string; readonly key: "x" | "y" | "angle" | "z" }[] = [{ label: "X Distance", key: "x" }, { label: "Y Distance", key: "y" }, { label: "Angle", key: "angle" }, { label: "Z Distance", key: "z" }];

// ---- the anchor's snaps (sketch_move_ui.rs anchor_on_line, anchor_on_grid, grid_step) -------------------------------

/** How far from a line a press still takes it, and from an end or the middle, px (anchor_on_line's 10 px). */
export const LINE_REACH_PX = 10;

/** The anchor's step (sketch_move_ui.rs grid_step): a tenth of the sketch grid's minor spacing while Snap is on and
 *  no modifier frees the drag, else none. */
export function anchorStep(minorGrid: number, snapOn: boolean, free: boolean): number {
  return snapOn && !free ? minorGrid / 10 : 0;
}

/** The sketch's lines as the preview shows them (anchor_on_line): a line whose points move is drawn where the move takes
 *  them; with Create Copy the originals stay and the copies of the picked lines are drawn moved as well. */
export function shownLines(d: SketchMoveDialogState, sk: SketchView, p: Pose): [Vec2, Vec2][] {
  const moving = entityPoints(sk, d.entities);
  const picked = new Set(d.entities);
  const out: [Vec2, Vec2][] = [];
  for (const c of sk.curves) {
    if (c.type !== "line") continue;
    const a = pos(sk, c.start), b = pos(sk, c.end);
    if (!a || !b) continue;
    if (d.copy) {
      out.push([a, b]);
      if (picked.has(c.id)) out.push([placed(p, a), placed(p, b)]);
    } else out.push([moving.has(c.start) ? placed(p, a) : a, moving.has(c.end) ? placed(p, b) : b]);
  }
  return out;
}

export function anchorOnLine(lines: readonly (readonly [Vec2, Vec2])[], px: Px, on: Vec2, screen: (q: Vec2) => Px | null, step: number): Vec2 | null {
  let best: { d: number; a: Vec2; b: Vec2 } | null = null;
  for (const [a, b] of lines) {
    const sa = screen(a), sb = screen(b);
    if (!sa || !sb) continue;
    const d = segmentDistance(sa, sb, px.x, px.y);
    if (d <= LINE_REACH_PX && (!best || d < best.d)) best = { d, a, b };
  }
  if (!best) return null;
  const { a, b } = best;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len <= 0) return a;
  const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const along = Math.min(len, Math.max(0, (on[0] - a[0]) * u[0] + (on[1] - a[1]) * u[1]));
  if (step <= 0) return [a[0] + u[0] * along, a[1] + u[1] * along];
  let near: { d: number; q: Vec2 } | null = null;
  for (const q of [a, b, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Vec2]) {
    const s = screen(q);
    const d = s ? Math.hypot(s.x - px.x, s.y - px.y) : Infinity;
    if (d < LINE_REACH_PX && (!near || d < near.d)) near = { d, q };
  }
  if (near) return near.q;
  const r = Math.min(len, Math.max(0, Math.round(along / step) * step));
  return [a[0] + u[0] * r, a[1] + u[1] * r];
}

/** The anchor on the sketch plane where no line is near (anchor_on_grid): rounded to `step` in sketch x and y. */
export function anchorOnGrid(on: Vec2, step: number): Vec2 {
  return step > 0 ? [Math.round(on[0] / step) * step + 0, Math.round(on[1] / step) * step + 0] : on;
}

/**
 * Where a drag of the handles puts the anchor (sketch_move_ui.rs drag, Change::Translate in anchor mode): an arrow moves
 * it along its axis from where it was at the press, by the drag snapped to `step` unless `free`; the square and the ball
 * put it on a line under the pointer (`onLine`, anchor_on_line) or else move it by the drag in the plane.
 */
export function anchorDragTarget(from: Vec2, axes: readonly [boolean, boolean], delta: Vec2, step: number, free: boolean, onLine: Vec2 | null): Vec2 {
  if (axes[0] && axes[1] && onLine) return onLine;
  return [from[0] + (axes[0] ? snapTo(delta[0], step, free) : 0), from[1] + (axes[1] ? snapTo(delta[1], step, free) : 0)];
}
