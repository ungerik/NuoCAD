// The Section Analysis dialog. Adapted from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Section and its section_*
// functions) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): what it holds, the plane its fields give, the section it would leave (the live preview, worked out
// here by the functions the command itself runs), the call its Save sends, and what a drag of its handles writes. Pure:
// no DOM, no store.

import type { Vec3 } from "../../kernel/types";
import type { OpCall, Snapshot } from "../../runtime/protocol";
import { add, cross, dot, scale, sub, unit } from "../../geom/vec3";
import { changeSection, isSavedPlane, NO_SECTION, sameCut, savedPlaneOf, sectionPlaneFrame, shownSaved, SLICE_MIN_MM, type KeptSection, type SavedSection, type SectionPlane, type SectionState } from "../../ops/section";
import { planeInView } from "../../ops/sectionCalls";
import { NAMED_FRAMES } from "../../ops/sketchplane";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog } from "../store";

/** The plane picked, where it is: X Angle turns it about `x`, Y Angle about `y`. */
export interface SectionBase {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  /** How the dialog names it. */
  readonly label: string;
  /** An origin plane, which the command takes by its name while it is not turned. */
  readonly name?: "XY" | "XZ" | "YZ";
  /** A construction plane: the section keeps where it lies now. */
  readonly construction?: true;
}

/** This side: what lies on the side the normal points to is hidden. Other side: the rest. Slice: all but a slab. */
export type SectionKeep = "this" | "other" | "slice";

/** The fields a plane keeps when it is opened again. */
interface Fields {
  readonly base: SectionBase | null;
  readonly distance: string;
  readonly xAngle: string;
  readonly yAngle: string;
  readonly keep: SectionKeep;
  readonly thickness: string;
}

export interface SectionDialogState extends Fields {
  readonly kind: "section";
  readonly hatch: boolean;
  /** Draws the plane it places as a see-through square. */
  readonly showPlanes: boolean;
  /** The plane of the section being moved, by its id; else a plane joins those on show. */
  readonly editing: number | null;
  /** The saved section Save keeps it as, by the step that made it (KeptSection), which it keeps under any name; else the
   *  next free "Section N". */
  readonly saved: string | null;
  /** The point the plane turns about, once the rings were dragged. */
  readonly pivot: Vec3 | null;
  /** What the expressions typed come to, by workedKey: the runtime knows the design's parameters (SectionDialog.tsx useWorked asks it). Null:
   *  it does not read. */
  readonly worked: Readonly<Record<string, number | null>>;
}

export const isSectionDialog = (d: Dialog | null | undefined): d is SectionDialogState => d?.kind === "section";

const FRESH: Fields = { base: null, distance: "0 mm", xAngle: "0 deg", yAngle: "0 deg", keep: "this", thickness: "0 mm" };

/** A new plane, beside any on show, with their hatch. */
export function newSectionDialog(section: SectionState | undefined, base: SectionBase | null = null): SectionDialogState {
  return { kind: "section", ...FRESH, base, hatch: section?.planes.length ? section.hatch : true, showPlanes: true, editing: null, saved: null, pivot: null, worked: {} };
}

/** The dialog an `inspect.section` call that places a plane is made in, for a replay's card; null for one that moves none,
 *  or gives its place otherwise than the dialog does. `snap`: the design it is made in, whose construction planes it can name. */
export function sectionDialogFromParams(p: Readonly<Record<string, unknown>>, snap?: Snapshot | null): SectionDialogState | null {
  const on = p["plane"], named = typeof on === "string" && snap ? planeInView(snap, on) : null;
  const made = named !== null && typeof named === "object" && "plane" in named ? named.plane : undefined;
  const base: SectionBase | null =
    on === "XY" || on === "XZ" || on === "YZ" ? originBase(on)
    : made ? { origin: made.frame.origin as Vec3, x: made.frame.xDir as Vec3, y: made.frame.yDir as Vec3, label: made.name, construction: true }
    : null;
  if (!base || p["at"] !== undefined) return null;
  const text = (v: unknown) => (typeof v === "number" ? mm(v) : typeof v === "string" ? v : "0 mm");
  return { ...newSectionDialog(undefined, base), distance: text(p["offset"]), hatch: p["hatch"] !== false, keep: p["slice"] !== undefined ? "slice" : p["flip"] === true ? "other" : "this", thickness: text(p["slice"]) };
}

/** After Save of a new plane: the dialog stays open for the next one. */
export const nextPlane: Partial<SectionDialogState> = { ...FRESH, pivot: null, saved: null };

// ---- the plane its fields give ---------------------------------------------------------------------------------------

export const originBase = (name: "XY" | "XZ" | "YZ"): SectionBase => ({ origin: [0, 0, 0], x: NAMED_FRAMES[name]!.xDir, y: NAMED_FRAMES[name]!.yDir, label: `${name} plane`, name });

/** The base of a plane known by a point and its normal (a face, a plane of the section): its axes are the plane's own. */
export function baseOf(origin: Vec3, normal: Vec3, label: string): SectionBase {
  const { right, up } = sectionPlaneFrame(normal);
  return { origin, x: right, y: up, label };
}

/** `v` turned by `deg` about the unit `axis`, right-handed. */
export function turned(v: Vec3, axis: Vec3, deg: number): Vec3 {
  if (deg === 0) return v;
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}

/** The frame of the base turned by X Angle about its x, then by Y Angle about its y as X Angle left it. */
export function turnedFrame(b: SectionBase, xDeg: number, yDeg: number): { readonly x: Vec3; readonly y: Vec3; readonly normal: Vec3 } {
  const y = turned(b.y, b.x, xDeg), x = turned(b.x, y, yDeg);
  return { x, y, normal: unit(cross(x, y)) };
}

export type FieldKind = "length" | "angle";
export const workedKey = (text: string, kind: FieldKind): string => `${kind} ${text.trim()}`;

/** A field's text as a plain number, or null. */
export const plainField = (text: string, kind: FieldKind): number | null => (kind === "length" ? parseLength : parseAngle)(text);

/** What a field's text comes to in mm or degrees: null when it does not read, undefined while an expression is worked out. */
function valueOf(d: Pick<SectionDialogState, "worked">, text: string, kind: FieldKind): number | null | undefined {
  return plainField(text, kind) ?? (text.trim() ? d.worked[workedKey(text, kind)] : null);
}

/** The dialog's number fields: Thickness counts for a slice alone. */
export const sectionFields = (d: SectionDialogState): readonly (readonly [key: "distance" | "xAngle" | "yAngle" | "thickness", kind: FieldKind, label: string])[] =>
  [["distance", "length", "Distance"], ["xAngle", "angle", "X Angle"], ["yAngle", "angle", "Y Angle"], ...(d.keep === "slice" ? [["thickness", "length", "Thickness"] as const] : [])];

/** The fields as numbers. */
interface Numbers {
  readonly distance: number;
  readonly x: number;
  readonly y: number;
  readonly thickness: number | null;
}

/** The fields as numbers, or why they give none ("" while an expression is worked out). */
export function sectionNumbers(d: SectionDialogState): Numbers | string {
  const out = { distance: 0, xAngle: 0, yAngle: 0, thickness: 0 };
  for (const [key, kind, label] of sectionFields(d)) {
    const v = valueOf(d, d[key], kind);
    if (v === undefined) return "";
    if (v === null) return `${label} must be ${kind === "length" ? "a length such as 10 or 10 mm" : "an angle such as 45 or 45 deg"}, or an expression such as ${kind === "length" ? "width" : "tilt"} / 2`;
    out[key] = v;
  }
  if (d.keep === "slice" && out.thickness < 0) return "Thickness must be 0 or more";
  return { distance: out.distance, x: out.xAngle, y: out.yAngle, thickness: d.keep === "slice" ? out.thickness : null };
}

/** The plane as the command takes it, before the distance. */
function planeParam(b: SectionBase, n: Numbers): { readonly plane: unknown; readonly frame: ReturnType<typeof turnedFrame> } {
  const frame = turnedFrame(b, n.x, n.y);
  return { plane: b.name && n.x === 0 && n.y === 0 ? b.name : { origin: b.origin, normal: frame.normal }, frame };
}

export const PICK_A_PLANE = "pick a plane or a planar face";

/** The call Save sends, or why it can't be sent ("" while an expression is worked out). */
export function sectionDialogCall(d: SectionDialogState, saved: readonly KeptSection[], onShow?: SectionState): OpCall | string {
  if (!d.base) return PICK_A_PLANE;
  const n = sectionNumbers(d);
  if (typeof n === "string") return n;
  const x = d.saved === null ? undefined : saved.find((o) => o.step === d.saved);
  // The plane is no longer one of the saved section's on show (an agent, Undo or a deletion changed that): saved now, it
  // would take the place of all of them.
  if (x && x.planes.length > 1 && !savedPlaneOf(x, onShow?.planes.find((c) => c.id === d.editing))) return `\`${x.name}\` is not on show as it was: click it under Saved sections to go on with it`;
  return {
    op: "execute",
    id: "inspect.section",
    params: {
      plane: planeParam(d.base, n).plane,
      offset: valueOrExpr(d.distance, parseLength)!,
      flip: d.keep === "other",
      hatch: d.hatch,
      ...(d.keep === "slice" ? { slice: valueOrExpr(d.thickness, parseLength)! } : {}),
      ...(d.editing === null ? { add: true } : { replace: d.editing }),
      save: x?.name ?? nextSectionName(saved),
    },
  };
}

/** The first "Section N" no saved section is called. */
export function nextSectionName(saved: readonly SavedSection[]): string {
  for (let n = 1; ; n++) if (!saved.some((x) => x.name === `Section ${n}`)) return `Section ${n}`;
}

/** The section the dialog would leave if Save were pressed now, and the plane it places; the section on show, and why,
 *  while it places none. */
export function sectionPreview(d: SectionDialogState, onShow: SectionState | undefined): { readonly state: SectionState; readonly plane: SectionPlane | null; readonly why?: string } {
  const now = onShow ?? NO_SECTION;
  if (!d.base) return { state: { ...now, hatch: now.planes.length ? d.hatch : now.hatch }, plane: null };
  const n = sectionNumbers(d);
  if (typeof n === "string") return { state: now, plane: null, ...(n ? { why: n } : {}) };
  const { frame } = planeParam(d.base, n);
  const r = changeSection(now, { offset: n.distance, flip: d.keep === "other", hatch: d.hatch, ...(n.thickness !== null ? { slice: n.thickness } : {}), ...(d.editing === null ? { add: true } : { replace: d.editing }) }, () => ({ origin: d.base!.origin, normal: frame.normal }));
  if ("refused" in r) return { state: now, plane: null, why: r.refused.why };
  return { state: r.state, plane: r.state.planes.find((c) => c.id === r.made?.id) ?? null };
}

// ---- opened again -------------------------------------------------------------------------------------------------------

/** What the dialog that made a plane left, so Edit goes on from there while the plane still stands there. */
export interface SectionDraft extends Fields {
  readonly id: number;
  readonly cut: Pick<SectionPlane, "origin" | "normal">;
}
/** Enough for Undo and Redo to find the dialog each plane was left at. */
const DRAFTS = 64;

/** `drafts` with what `d` made of `plane`. */
export function withDraft(drafts: readonly SectionDraft[], d: SectionDialogState, plane: Pick<SectionPlane, "id" | "origin" | "normal">): SectionDraft[] {
  const { base, distance, xAngle, yAngle, keep, thickness } = d;
  return [...drafts.filter((o) => !(o.id === plane.id && sameCut(plane, o.cut))), { id: plane.id, cut: { origin: plane.origin, normal: plane.normal }, base, distance, xAngle, yAngle, keep, thickness }].slice(-DRAFTS);
}

/** A cut's normal so that turning the cut round gives the same (the first component that counts is positive), and the
 *  distance of its plane from the origin along it; on an origin plane, that plane's axis (upstream section_coordinates). */
export function sectionCoordinates(c: Pick<SectionPlane, "origin" | "normal">): { readonly normal: Vec3; readonly distance: number; readonly axis: "X" | "Y" | "Z" | null } {
  const first = c.normal.find((v) => Math.abs(v) > 1e-8) ?? 1;
  const normal = scale(c.normal, first < 0 ? -1 : 1);
  for (const [i, axis] of (["X", "Y", "Z"] as const).entries())
    if (normal.every((v, k) => Math.abs(v - (k === i ? 1 : 0)) < 1e-8)) return { normal: [0, 1, 2].map((k) => (k === i ? 1 : 0)) as unknown as Vec3, distance: c.origin[i]!, axis };
  return { normal, distance: dot(c.origin, normal), axis: null };
}

/** The fields that give the plane `c` from its geometry alone: its distance from the parallel plane through the origin. */
function fieldsOf(c: Pick<SectionPlane, "origin" | "normal" | "slice">): Fields {
  const { normal, distance, axis } = sectionCoordinates(c);
  // The parallel plane keeps the point the cut was given by, so Save without a change leaves the cut as it is.
  const through = sub(c.origin, scale(normal, distance)), named = axis && ({ X: "YZ", Y: "XZ", Z: "XY" } as const)[axis];
  const base = named && through.every((v) => Math.abs(v) < 1e-9) ? originBase(named) : baseOf(through, normal, named ? `parallel to ${named}` : "Section plane");
  const keep: SectionKeep = c.slice !== undefined ? "slice" : dot(c.normal, normal) < 0 ? "other" : "this";
  // A positive distance moves the cut against the normal.
  return { ...FRESH, base, distance: exact(-distance), keep, ...(c.slice !== undefined ? { thickness: exact(c.slice) } : {}) };
}

/** The saved section the plane `c` is, if any. Of several that have it, the one that is on `section`, the section on show,
 *  exactly as saved, else the one with the most planes that shows whole, else the first. */
export function savedOf<S extends SavedSection>(saved: readonly S[], c: SectionPlane, section?: SectionState): S | undefined {
  const having = saved.filter((x) => x.planes.some((p) => isSavedPlane(c, p)));
  if (having.length < 2 || !section) return having[0];
  const exact = shownSaved(section, having), whole = having.filter((x) => x.planes.every((p) => p.hidden || section.planes.some((q) => !q.hidden && isSavedPlane(q, p))));
  return having.find((x) => x.name === exact) ?? whole.reduce<S | undefined>((a, x) => (a && a.planes.length >= x.planes.length ? a : x), undefined) ?? having[0];
}
/** The planes of the section on show, hidden ones too, a saved section is. */
export const planesOf = (section: SectionState | undefined, x: SavedSection): SectionPlane[] => (section?.planes ?? []).filter((c) => x.planes.some((p) => isSavedPlane(c, p)));

/** Edit Section Analysis on the plane `id` of the section on show (default: its last), or null when there is none. */
export function editPlane(section: SectionState | undefined, saved: readonly KeptSection[], drafts: readonly SectionDraft[], id?: number): SectionDialogState | null {
  const c = id === undefined ? section?.planes.at(-1) : section?.planes.find((x) => x.id === id);
  if (!c) return null;
  const draft = drafts.find((x) => x.id === c.id && sameCut(c, x.cut) && (x.keep === "slice") === (c.slice !== undefined));
  const { id: _id, cut: _cut, ...left } = draft ?? { id: 0, cut: c, ...fieldsOf(c) };
  void _id, void _cut;
  return { ...newSectionDialog(section), ...left, ...(c.slice !== undefined ? { thickness: exact(c.slice) } : {}), editing: c.id, saved: savedOf(saved, c, section)?.step ?? null };
}

/** Edit Section Analysis on a saved section: on its plane where the section on show has it, else on the plane it keeps,
 *  which Save then shows again. One of several planes none of which is on show would be left with that one alone, so Save
 *  makes a section of its own from it. */
export function editSaved(section: SectionState | undefined, saved: readonly KeptSection[], drafts: readonly SectionDraft[], name: string): SectionDialogState | null {
  const x = saved.find((s) => s.name === name), shown = x && planesOf(section, x)[0];
  if (!x) return null;
  if (shown) return { ...editPlane(section, saved, drafts, shown.id)!, saved: x.step };
  const p = x.planes.find((c) => !c.hidden) ?? x.planes[0];
  return p ? { ...newSectionDialog(section), ...fieldsOf(p), hatch: x.hatch, saved: x.planes.length > 1 ? null : x.step } : null;
}

// ---- the handles -------------------------------------------------------------------------------------------------------

/** `v` to four places, without trailing zeros. */
export const short = (v: number) => `${Number(v.toFixed(4)) + 0}`;
export const mm = (v: number) => `${short(v)} mm`;
/** `v` as a field that Save sends back: with more places where four would move the cut. */
const exact = (v: number) => (Math.abs(Number(short(v)) - v) < 1e-9 ? mm(v) : `${Number(v.toFixed(9)) + 0} mm`);

/** Where the dialog's plane cuts now, nearest `about` (the view's centre until the rings were dragged): the rings' centre. */
export function sectionCentre(d: SectionDialogState, plane: SectionPlane | null, about: Vec3): Vec3 | null {
  if (!plane) return null;
  const p = d.pivot ?? about;
  return sub(p, scale(plane.normal, dot(plane.normal, sub(p, plane.origin))));
}

/** The distance arrow: from the plane at no distance to the rings' centre, the way the distance grows. */
export function sectionArrow(d: SectionDialogState, centre: Vec3): { readonly base: Vec3; readonly n: Vec3; readonly length: number } | null {
  const n = sectionNumbers(d);
  if (!d.base || typeof n === "string") return null;
  const { normal } = turnedFrame(d.base, n.x, n.y);
  return { base: sub(centre, scale(normal, dot(normal, sub(centre, d.base.origin)))), n: scale(normal, -1), length: n.distance };
}

/** The rings' frame: about the plane's x (X Angle) and about its y as X Angle turned it (Y Angle). `xDeg`: the X Angle a
 *  drag began at, so a ring does not turn with its own angle. */
export function sectionRings(d: SectionDialogState, xDeg: number): readonly [Vec3, Vec3, Vec3] {
  const { y, normal } = turnedFrame(d.base!, xDeg, 0);
  return [d.base!.x, y, normal];
}

/** An angle held at a multiple of 5 degrees within a degree of it (upstream gizmo.rs sticky_angle). */
export function stickyAngle(deg: number): number {
  const near = Math.round(deg / 5) * 5;
  return Math.abs(deg - near) <= 1 ? near : deg;
}

/** A ring dragged by `angle` degrees since the press, from the angles `at` then: the angle, and the distance that keeps the
 *  rings' centre on the turned plane. */
export function ringDrag(d: SectionDialogState, at: readonly [number, number], axis: 0 | 1, angle: number, free: boolean, centre: Vec3): Partial<SectionDialogState> {
  const to = free ? at[axis] + angle : stickyAngle(at[axis] + angle);
  const now: [number, number] = axis === 0 ? [to, at[1]] : [at[0], to];
  const { normal } = turnedFrame(d.base!, ...now);
  return { [axis === 0 ? "xAngle" : "yAngle"]: `${short(to)} deg`, distance: mm(dot(normal, sub(d.base!.origin, centre))), pivot: centre };
}

/** A slice's thickness from half of it: the drag of one end of its arrow. */
export const thicknessOf = (half: number, step: number, free: boolean): string => mm(free ? 2 * Math.abs(half) : Math.round((2 * Math.abs(half)) / step) * step);

/** The see-through squares that show the plane the dialog places: one, or a slice's two walls (`side`: half their side). */
export function sectionSquares(plane: SectionPlane, centre: Vec3, side: number): Vec3[][] {
  const { right, up } = sectionPlaneFrame(plane.normal), half = plane.slice === undefined ? null : Math.max(plane.slice, SLICE_MIN_MM) / 2;
  return (half === null ? [0] : [half, -half]).map((w) => {
    const c = add(centre, scale(plane.normal, w));
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => add(add(c, scale(right, u! * side)), scale(up, v! * side)));
  });
}
