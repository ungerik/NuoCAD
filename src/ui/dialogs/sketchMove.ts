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
// turn `a`. Upstream's 3D form pivots on the middle of the box round the entities' points until a Center is picked
// (default_center), and NuoCAD's does too; upstream's plane form turns about the sketch origin when no Center is picked,
// which its handles do not show. A Center picked keeps the staged geometry where it is (Pose::with_anchor): with no
// turn the pivot changes nothing.
//
// Not ported: the 3D manipulator (`spatial`: moves about world X, Y and Z, which make 3D curves of the geometry; NuoCAD
// has no 3D sketches, overlay rejectedModes) and expressions in the fields. From and To write the distances once, when
// the second of them is picked: upstream writes them on every frame while both are picked, so a typed distance does
// not hold; NuoCAD's does.

import type { SketchView } from "../../ops/cadops";
import type { OpCall } from "../../runtime/protocol";
import { curvePoints, ORIGIN } from "../../sketch/model";
import { parseAngle, parseLength } from "../sketch/snap";

type Vec2 = readonly [number, number];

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
}

/** The dialog as Move opens it (sketch_modify_ui.rs start): the selection becomes its entities; with some, a click
 *  fills Center next. */
export function newMoveDialog(entities: readonly string[]): SketchMoveDialogState {
  return { kind: "sketchMove", entities: [...entities], center: null, from: null, to: null, input: entities.length ? 1 : 0, x: "0 mm", y: "0 mm", angle: "0 deg", copy: false };
}

/** The pivot, the move and the turn (degrees) the dialog stages (sketch_move_ui.rs Pose). */
export interface Pose {
  readonly c: Vec2;
  readonly t: Vec2;
  readonly a: number;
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
  return { c, t: [target[0] - c[0], target[1] - c[1]], a: p.a };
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

/** The middle of the box round the entities' points (sketch_move_ui.rs default_center); null with none. */
export function defaultCenter(sk: SketchView, entities: readonly string[]): Vec2 | null {
  let lo: [number, number] | null = null, hi: [number, number] | null = null;
  for (const id of entityPoints(sk, entities)) {
    const p = pos(sk, id);
    if (!p) continue;
    lo = lo ? [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])] : [p[0], p[1]];
    hi = hi ? [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])] : [p[0], p[1]];
  }
  return lo && hi ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] : null;
}

/** The pivot: the Center point, the place given or the entities' middle. */
export function pivot(d: Pick<SketchMoveDialogState, "center" | "entities">, sk: SketchView): Vec2 | null {
  if (d.center && "point" in d.center) return pos(sk, d.center.point);
  if (d.center) return d.center.at;
  return defaultCenter(sk, d.entities);
}

/** The pose the dialog stages, or why its fields do not make one. */
export function poseOf(d: SketchMoveDialogState, sk: SketchView): Pose | string {
  if (!d.entities.length) return "Select the sketch curves or points to move first";
  const c = pivot(d, sk);
  if (!c) return "Select the sketch curves or points to move first";
  const x = read(d.x, parseLength), y = read(d.y, parseLength), a = read(d.angle, parseAngle);
  if (x === null) return "X Distance must be a length such as 5 or 5 mm (parameter expressions are not ported yet)";
  if (y === null) return "Y Distance must be a length such as 5 or 5 mm (parameter expressions are not ported yet)";
  if (a === null) return "Angle must be a number of degrees such as 30 or 30 deg (parameter expressions are not ported yet)";
  return { c, t: [x, y], a };
}

/** The call the dialog makes, or why it cannot yet (sketch_modify_ui.rs commands, Mod::Move): sketch.move with the
 *  entities, the move, and with a turn the turn and its pivot (the Center point by its id); Create Copy adds `copy`. */
export function moveCall(d: SketchMoveDialogState, sk: SketchView): OpCall | string {
  const p = poseOf(d, sk);
  if (typeof p === "string") return p;
  if (Math.abs(p.t[0]) < 1e-9 && Math.abs(p.t[1]) < 1e-9 && Math.abs(p.a) < 1e-9) return "Type a distance or an angle to move by";
  const params: { entities: string[]; translate: [number, number]; angle?: number; center?: [number, number] | string; copy?: boolean } = { entities: [...d.entities], translate: [p.t[0], p.t[1]] };
  if (Math.abs(p.a) >= 1e-9) {
    params.angle = p.a;
    params.center = d.center && "point" in d.center ? d.center.point : [p.c[0], p.c[1]];
  }
  if (d.copy) params.copy = true;
  return { op: "sketch.edit", command: "sketch.move", params };
}

/** A length a pose writes into a field: exact to a nanometre, so the staged geometry stays where it was. */
export function exactLength(mm: number): string {
  return `${Number(mm.toFixed(9)) + 0} mm`;
}

/** The fields for a new pivot `c` and move `t` (the turn unchanged). */
function poseFields(p: Pose): Pick<SketchMoveDialogState, "x" | "y"> {
  return { x: exactLength(p.t[0]), y: exactLength(p.t[1]) };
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
    if (d.center && "point" in d.center && d.center.point === hit.id) return { center: null };
    const at = pos(sk, hit.id);
    const p = poseOf(d, sk);
    if (!at || typeof p === "string") return { center: { point: hit.id } };
    return { center: { point: hit.id }, ...poseFields(withAnchor(p, at)) };
  }
  const key = d.input === 2 ? "from" : "to";
  const value = d[key] === hit.id ? null : hit.id;
  const next = { ...d, [key]: value };
  const a = next.from ? pos(sk, next.from) : null, b = next.to ? pos(sk, next.to) : null;
  return {
    [key]: value,
    ...(key === "from" && value !== null && next.to === null ? { input: 3 as const } : {}),
    ...(a && b ? { x: exactLength(b[0] - a[0]), y: exactLength(b[1] - a[1]) } : {}),
  };
}

/** The entities the dialog lights in the sketch: its picks. */
export function moveDialogPicks(d: { kind: string } | null): string[] {
  if (d?.kind !== "sketchMove") return [];
  const m = d as SketchMoveDialogState;
  return [...m.entities, ...[m.center && "point" in m.center ? m.center.point : null, m.from, m.to].filter((x): x is string => x !== null)];
}
