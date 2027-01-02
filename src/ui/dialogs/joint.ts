// The dialogs of the joints ("Joints in the app" of docs/plans/2027-01-01-agent-command-interfaces.md; upstream ui-egui
// dialogs_assembly.rs Kind::Joint, Kind::RigidGroup, Kind::DriveJoints and Kind::CapturePosition, at solidcraft ca999a7d):
// what each holds, what a pick becomes in it, and the calls it makes. A joint's own values come out at 0 where it is made,
// so values typed for it are a second step of the same change (joint.solve), and limits that leave 0 out a third.

import { VALUES, type JointKind } from "../../ops/joints/solve";
import { ROOT_COMPONENT } from "../../log/document";
import type { BatchStep } from "../../ops/cadops";
import type { OpCall, Snapshot } from "../../runtime/protocol";
import { occurrenceAt, placeLabel, placeOfBody } from "../../view/places";
import { KIND_NAMES, valueFields, type JointEnd, type JointRow } from "../joints";
import type { Sel } from "../store";

/** One side: the part, by its path from the design down ([]: the design itself), and what on it the joint stands on. */
export interface JointSidePick {
  readonly path: readonly string[];
  readonly on: Readonly<Record<string, unknown>> | null;
  readonly label: string;
}
type Limits = readonly (readonly [string, string])[];

export interface JointDialogState {
  readonly kind: "joint";
  readonly a: JointSidePick | null;
  readonly b: JointSidePick | null;
  /** The side a click in the view goes to; null: both stand, and the preview shows the joint. */
  readonly active: "a" | "b" | null;
  readonly type: JointKind;
  /** The part brought to the other; null: the one that can (moverOf); "none": both stay where they are. */
  readonly moves: "a" | "b" | "none" | null;
  readonly flip: boolean;
  /** As typed: degrees and mm. */
  readonly values: readonly string[];
  /** As typed, from and to; empty: open. */
  readonly limits: Limits;
  readonly name: string;
  /** The joint edited, and what it had when the dialog opened. */
  readonly editing?: string;
  readonly had?: { readonly a: JointSidePick; readonly b: JointSidePick; readonly type: JointKind; readonly values: readonly string[]; readonly limits: Limits; readonly name: string };
}
export interface RigidGroupState {
  readonly kind: "rigidGroup";
  readonly parts: readonly (readonly string[])[];
}
export interface DriveJointState {
  readonly kind: "driveJoint";
  readonly joint: string;
  readonly name: string;
  readonly type: JointKind;
  readonly values: readonly string[];
  readonly had: readonly string[];
  readonly limits: readonly (readonly [number | null, number | null] | null)[];
}
export interface CapturePositionState {
  readonly kind: "capturePosition";
  readonly name: string;
  readonly component: string;
}

/** The kinds as upstream's Type row lists them. */
export const JOINT_TYPES: readonly JointKind[] = ["rigid", "revolute", "slider", "cylindrical", "pin_slot", "planar", "ball"];
const zeros = (kind: JointKind): string[] => valueFields(kind).map(() => "0");
const open = (kind: JointKind): (readonly [string, string])[] => valueFields(kind).map(() => ["", ""] as const);

/** The first name "Revolute 1", "Revolute 2"… no joint has, as the command gives one. */
export function freeJointName(kind: JointKind, snap: Pick<Snapshot, "state">): string {
  const taken = new Set((snap.state.joints ?? []).map((j) => j.name)), title = kind === "pin_slot" ? "Pin slot" : KIND_NAMES[kind];
  let k = 1;
  while (taken.has(`${title} ${k}`)) k++;
  return `${title} ${k}`;
}

export const newJointDialog = (a: JointSidePick | null = null, b: JointSidePick | null = null): JointDialogState => ({ kind: "joint", a, b, active: a ? (b ? null : "b") : "a", type: "revolute", moves: null, flip: false, values: zeros("revolute"), limits: open("revolute"), name: "" });

const text = (v: number): string => `${Number(v.toFixed(6))}`;
const limitText = (l: readonly [number | null, number | null] | null): readonly [string, string] => [l?.[0] == null ? "" : text(l[0]), l?.[1] == null ? "" : text(l[1])];

export function editJointDialog(j: JointRow, snap: Snapshot): JointDialogState {
  const head = j.component === ROOT_COMPONENT ? [] : (snap.state.instances?.[j.component]?.[0]?.path ?? []);
  const side = (e: JointEnd): JointSidePick => ({ path: [...head, ...e.path], on: e.on, label: e.name });
  const had = { a: side(j.a), b: side(j.b), type: j.kind, values: j.values.length ? j.values.map((v) => text(v.value)) : zeros(j.kind), limits: j.values.length ? j.values.map((v) => limitText(v.limits)) : valueFields(j.kind).map((_, k) => limitText(j.limits?.[k] ?? null)), name: j.name };
  return { kind: "joint", ...had, active: null, moves: null, flip: false, editing: j.joint, had };
}
export const newDriveJoint = (j: JointRow): DriveJointState => {
  const values = j.values.map((v) => text(v.value));
  return { kind: "driveJoint", joint: j.joint, name: j.name, type: j.kind, values, had: values, limits: j.values.map((v) => v.limits) };
};
export function newCapturePosition(component: string, snap: Pick<Snapshot, "state">): CapturePositionState {
  const taken = new Set((snap.state.positions ?? []).filter((p) => p.component === component).map((p) => p.name));
  let k = 1;
  while (taken.has(`Position ${k}`)) k++;
  return { kind: "capturePosition", name: `Position ${k}`, component };
}

/** Another Type: a value that it has too keeps its number and its limits, as the parts stay where they are; the others start at 0. */
export function withType(d: JointDialogState, type: JointKind): Partial<JointDialogState> {
  const at = VALUES[type].map((v) => VALUES[d.type].findIndex((w) => w.name === v.name));
  return { type, values: at.map((k) => d.values[k] ?? "0"), limits: at.map((k) => d.limits[k] ?? ["", ""]) };
}
/** Another part to move. Joined where they are, the parts stand at 0 by what the joint is made of then, whatever it had. */
export const withMoves = (d: JointDialogState, moves: "a" | "b" | "none"): Partial<JointDialogState> => (moves === "none" ? { moves, flip: false, values: zeros(d.type), limits: open(d.type) } : { moves });

/* ------------------------------------------------------------- picks ------------------------------------------------------------ */

/** What a pick in the view names as a joint's side: a face or an edge where it was clicked, construction geometry; or why not. */
export function jointSideOf(sel: Sel, placement: number | undefined, snap: Snapshot): JointSidePick | string | null {
  if (sel.kind === "face" || sel.kind === "edge") {
    const b = snap.bodies.find((x) => x.name === sel.body && x.placement === placement) ?? snap.bodies.find((x) => x.name === sel.body);
    if (!b) return null;
    const f = (sel.kind === "face" ? b.faces : b.edges)[sel.index], path = placeOfBody(b, snap), label = f?.label ?? sel.body;
    if (b.mesh) return `${b.name} is a mesh body, whose faces a joint can't follow: pick an exact body, or a construction plane, axis or point`;
    if (f?.ref?.role === undefined) return `this ${sel.kind} has no name that an edit keeps: pick another one, or a construction plane, axis or point`;
    return { path, on: { step: f.ref.step, role: f.ref.role }, label: path.length ? `${placeLabel(path, snap)} · ${label}` : label };
  }
  const key = ({ cplane: "plane", caxis: "axis", cpoint: "point" } as const)[sel.kind as "cplane" | "caxis" | "cpoint"];
  if (!key) return null;
  const all = { plane: snap.planes, axis: snap.axes, point: snap.points }[key], it = all?.find((x) => x.id === (sel as { step: string }).step);
  if (!it) return null;
  const path = it.component === undefined || it.component === ROOT_COMPONENT ? [] : (snap.state.instances?.[it.component]?.[0]?.path ?? []);
  return { path, on: { [key]: it.id }, label: path.length ? `${placeLabel(path, snap)} · ${it.name}` : it.name };
}

/** The two sides a selection names, for a dialog that starts from it: faces, edges or construction geometry on two parts. */
export function pickedSides(selection: readonly Sel[], snap: Snapshot): [JointSidePick | null, JointSidePick | null] {
  const all = selection.map((x) => jointSideOf(x, undefined, snap)).filter((x): x is JointSidePick => x !== null && typeof x === "object"), a = all[0] ?? null;
  return [a, all.find((x) => a && x.path.join("/") !== a.path.join("/")) ?? null];
}

/** A side picked: the next click goes to the other while that is empty. */
export function withSide(d: JointDialogState, side: JointSidePick): Partial<JointDialogState> | string {
  const at = d.active ?? (d.a ? "b" : "a"), other = at === "a" ? d.b : d.a;
  if (other && other.path.join("/") === side.path.join("/")) return `${side.label.split(" · ")[0]} is on the other side already: pick a place on another part`;
  return { [at]: side, active: other ? null : at === "a" ? "b" : "a" };
}

/** How many occurrences two paths share from the design down: what stands below is what the joint joins. */
const shared = (a: readonly string[], b: readonly string[]): number => { let k = 0; while (k < a.length && a[k] === b[k]) k++; return k; };
/** Whether the side's part can be brought to the other's: it is a placement, and not grounded. */
function canMove(d: JointDialogState, side: "a" | "b", snap: Snapshot): boolean {
  const own = d[side]!.path, k = shared(d.a!.path, d.b!.path);
  const o = own[k] === undefined ? undefined : occurrenceAt(own.slice(0, k + 1), snap);
  return o !== undefined && !o.grounded;
}
/** The side whose part goes to the other: as chosen, else the first picked that can. */
export function moverOf(d: JointDialogState, snap: Snapshot): "a" | "b" | null {
  if (!d.a || !d.b || d.moves === "none") return null;
  return d.moves ?? (canMove(d, "a", snap) ? "a" : canMove(d, "b", snap) ? "b" : null);
}

/* ------------------------------------------------------------- calls ------------------------------------------------------------ */

const UNITS = { deg: /\s*(deg|°)$/iu, mm: /\s*mm$/iu } as const;
function number(t: string, unit: "deg" | "mm", what: string): number | string {
  const s = t.trim().replace(UNITS[unit], "").replace(",", "."), v = Number(s);
  return s !== "" && Number.isFinite(v) ? v : `${what} must be a number${unit === "deg" ? " of degrees" : " of mm"}`;
}
function limitsOf(d: JointDialogState): ([number | null, number | null] | null)[] | string {
  const out: ([number | null, number | null] | null)[] = [];
  for (const [k, f] of valueFields(d.type).entries()) {
    const ends = (d.limits[k] ?? ["", ""]).map((t, i) => (t.trim() === "" ? null : number(t, f.unit, `${f.label} ${i ? "To" : "From"}`)));
    const bad = ends.find((e) => typeof e === "string");
    if (typeof bad === "string") return bad;
    const [from, to] = ends as [number | null, number | null];
    if (from !== null && to !== null && from > to) return `${f.label}: From must not be above To`;
    out.push(from === null && to === null ? null : [from, to]);
  }
  return out;
}

/** What goes into the call's `a` and `b`. `bare`: the part alone, for a joint made where the parts are. */
const given = (s: JointSidePick, bare = false): Record<string, unknown> => ({ occurrence: s.path.length ? [...s.path] : ROOT_COMPONENT, ...(s.on && !bare ? { on: { ...s.on } } : {}) });

/** The change the joint dialog makes, or what it still needs. */
export function jointCall(d: JointDialogState, snap: Snapshot): OpCall | string {
  if (!d.a || !d.b) return d.a || d.b ? "pick a face, an edge or construction geometry on the other part" : "pick a face, an edge or construction geometry on each of two parts";
  if (d.active) return "pick the place anew, or click its field again to keep it";
  const fields = valueFields(d.type), values: number[] = [], limits = limitsOf(d);
  if (typeof limits === "string") return limits;
  for (const [k, f] of fields.entries()) {
    const v = number(d.values[k] ?? "0", f.unit, f.label);
    if (typeof v === "string") return v;
    const [from, to] = limits[k] ?? [null, null];
    if ((from !== null && v < from) || (to !== null && v > to)) return `${f.label} must lie within its limits`;
    values.push(v);
  }
  const { had } = d, name = d.name.trim() || (had ? had.name : freeJointName(d.type, snap)), sides = !had || d.a !== had.a || d.b !== had.b || d.moves !== null || d.flip;
  const mover = moverOf(d, snap), params: Record<string, unknown> = {};
  if (d.editing !== undefined) params["joint"] = d.editing;
  if (!had || d.type !== had.type) params["kind"] = d.type;
  if (sides) {
    Object.assign(params, { a: given(d.a), b: given(d.b, mover === null) }, mover ? { bring: mover, ...(d.flip ? { flip: true } : {}) } : {});
  }
  if (!had || name !== had.name) params["name"] = name;
  // What the values start from: 0 where a joint is made, what it has where it is only changed.
  // A ball says nothing of how far its parts are turned: what is shown is then set, also 0.
  const names = had && VALUES[had.type].map((v) => v.name), from = sides || !had ? fields.map(() => 0) : VALUES[d.type].map((v) => (had.type === "ball" && d.type !== "ball" ? NaN : Number(had.values[names!.indexOf(v.name)] ?? 0)));
  const drives = values.map((v, k) => (Math.abs(v - from[k]!) <= 1e-9 ? null : v));
  const bounded = limits.some((l) => l !== null), limitsChange = !had || had.type !== d.type ? bounded : JSON.stringify(d.limits) !== JSON.stringify(had.limits);
  const key = d.editing ?? name, steps: BatchStep[] = [];
  const execute = (id: string, p: Record<string, unknown>): BatchStep => ({ command: id, params: p });
  if (!drives.some((v) => v !== null)) {
    if (limitsChange) params["limits"] = limits;
    return Object.keys(params).length > (d.editing === undefined ? 0 : 1) ? { op: "execute", id: "joint.create", params } : "change something first";
  }
  // Its own limits must not stand in the way of the value, nor the value of the limits: they are set last.
  const freed = had !== undefined && had.limits.some((l) => l[0] !== "" || l[1] !== "") && (limitsChange || sides);
  if (freed) params["limits"] = fields.map(() => null);
  if (Object.keys(params).length > (d.editing === undefined ? 0 : 1)) steps.push(execute("joint.create", params));
  steps.push(execute("joint.solve", { values: [{ joint: key, values: drives }] }));
  if (limitsChange || freed) steps.push(execute("joint.create", { joint: key, limits }));
  return steps.length === 1 ? { op: "execute", id: steps[0]!.command, params: steps[0]!.params! } : { op: "batch", steps };
}

export function rigidGroupCall(d: RigidGroupState): OpCall | string {
  if (d.parts.length < 2) return "pick two parts or more to hold together";
  return { op: "execute", id: "joint.rigid_group", params: { occurrences: d.parts.map((p) => [...p]) } };
}
/** The placement a click on a part means for a group: the one in the active component, else the outermost. */
export function partOf(path: readonly string[], active: readonly string[]): readonly string[] | null {
  const inside = active.length < path.length && active.every((id, k) => path[k] === id);
  return path.length ? path.slice(0, inside ? active.length + 1 : 1) : null;
}
export const togglePart = (d: RigidGroupState, path: readonly string[]): Partial<RigidGroupState> => {
  const key = path.join("/"), has = d.parts.some((p) => p.join("/") === key);
  return { parts: has ? d.parts.filter((p) => p.join("/") !== key) : [...d.parts, path] };
};

export function driveCall(d: DriveJointState): OpCall | string {
  const values: (number | null)[] = [];
  for (const [k, f] of valueFields(d.type).entries()) {
    const v = number(d.values[k] ?? "", f.unit, f.label), [from, to] = d.limits[k] ?? [null, null];
    if (typeof v === "string") return v;
    if ((from !== null && v < from) || (to !== null && v > to)) return `${f.label} must lie within ${from ?? "…"} to ${to ?? "…"}`;
    values.push(d.values[k] === d.had[k] ? null : v);
  }
  return values.every((v) => v === null) ? "change a value first" : { op: "execute", id: "joint.solve", params: { values: [{ joint: d.joint, values }] } };
}

export function captureCall(d: CapturePositionState, snap: Pick<Snapshot, "state">): OpCall | string {
  const name = d.name.trim(), there = (snap.state.positions ?? []).some((p) => p.component === d.component && p.name === name);
  if (!name) return "type a name";
  return { op: "execute", id: "component.capture_position", params: { name, ...(d.component === ROOT_COMPONENT ? {} : { component: d.component }), ...(there ? { replace: true } : {}) } };
}
