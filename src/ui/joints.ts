// Joints in the app ("Joints in the app" of docs/plans/2027-01-01-agent-command-interfaces.md): what joint.list and
// component.positions say of the design as it stands, read after each change, for the browser's folders, the symbols in the
// view, the notice of open joints and the drag of a part; and the commands a row, a symbol or a key runs on them. Every
// change is a command of the registry.

import { create } from "zustand";
import type { Mat34 } from "../geom/placement";
import { ROOT_COMPONENT } from "../log/document";
import type { JointKind } from "../ops/joints/solve";
import { VALUES } from "../ops/joints/solve";
import type { Snapshot } from "../runtime/protocol";
import type { MenuItem } from "./shell/Menu";
import { useStore, type AppState } from "./store";

type V3 = readonly [number, number, number];
export interface JointEnd {
  /** The placement it joins; null: the component itself. */
  readonly occurrence: string | null;
  readonly name: string;
  readonly path: readonly string[];
  /** What it stands on, or null where it stands on the part by numbers alone. */
  readonly on: Readonly<Record<string, unknown>> | null;
}
/** A joint as joint.list answers it. */
export interface JointRow {
  readonly joint: string;
  readonly name: string;
  readonly kind: JointKind;
  readonly component: string;
  readonly a: JointEnd;
  readonly b: JointEnd;
  readonly state: "holds" | "open" | "broken";
  readonly why?: string;
  readonly values: readonly { readonly name: string; readonly value: number; readonly unit: "deg" | "mm"; readonly limits: readonly [number | null, number | null] | null; readonly at_limit: "from" | "to" | null }[];
  /** Of a broken joint, which has no values: the limits it will have again. */
  readonly limits?: readonly (readonly [number | null, number | null] | null)[];
  /** Its frame in its component's coordinates; absent when side a is lost. */
  readonly axis?: { readonly origin: V3; readonly z: V3; readonly x: V3 };
}
export interface JointPart {
  readonly component: string;
  readonly occurrence: string;
  readonly name: string;
  /** How many ways it can go: 0 none, -1 too many parts to say. */
  readonly free: number;
  readonly held: "grounded" | "mirrored" | "component" | null;
}
export interface PositionRow {
  readonly name: string;
  readonly component: string;
  readonly status: "valid" | "stale";
  readonly why: readonly string[];
  readonly stands: boolean;
}

export interface JointsState {
  readonly joints: readonly JointRow[];
  readonly parts: readonly JointPart[];
  readonly positions: readonly PositionRow[];
  /** The joints that held before the last change and do not since, until they hold again. */
  readonly opened: ReadonlySet<string>;
  /** The joints whose symbols are not drawn (view only, as a hidden plane). */
  readonly hidden: ReadonlySet<string>;
  /** The notice of open joints closed for these, as one text. */
  readonly dismissed: string;
  /** The joint whose row is a field for its name, and the pose ("component/name"). */
  readonly renaming: string | null;
}
const EMPTY: JointsState = { joints: [], parts: [], positions: [], opened: new Set(), hidden: new Set(), dismissed: "", renaming: null };
export const useJoints = create<JointsState>(() => EMPTY);

/** The joints that stopped holding between two readings, with those that had and still do not hold. */
export function openedSince(was: readonly JointRow[], now: readonly JointRow[], opened: ReadonlySet<string>): Set<string> {
  const held = new Set(was.filter((j) => j.state === "holds").map((j) => j.joint));
  return new Set(now.filter((j) => j.state !== "holds" && (held.has(j.joint) || opened.has(j.joint))).map((j) => j.joint));
}

let asked = 0;
/** Reads the joints and the poses of the design as it stands. An answer overtaken by a later one is dropped. */
export async function refreshJoints(): Promise<void> {
  const seq = ++asked, s = useStore.getState(), state = s.snapshot?.state, design = s.designs;
  if (!state?.joints?.length && !state?.positions?.length) {
    if (useJoints.getState().joints.length || useJoints.getState().positions.length) useJoints.setState({ ...EMPTY, hidden: useJoints.getState().hidden });
    return;
  }
  const [l, p] = await Promise.all([state.joints?.length ? s.read("joint.list", {}) : null, state.positions?.length ? s.read("component.positions", {}) : null]);
  if (seq !== asked || useStore.getState().designs !== design) return;
  const was = useJoints.getState(), list = l?.ok ? (l.value as { joints: JointRow[]; parts: JointPart[] }) : { joints: [], parts: [] };
  if (l && !l.ok) s.say(`Joints: ${l.error.what}`, true);
  useJoints.setState({ joints: list.joints, parts: list.parts, positions: p?.ok ? (p.value as { positions: PositionRow[] }).positions : [], opened: openedSince(was.joints, list.joints, was.opened) });
}

/** Keeps them current while the app is shown: after every change, undo and opened design. Answers what stops it. */
export function watchJoints(): () => void {
  const key = (s: AppState) => `${s.designs}/${s.snapshot?.document}/${s.snapshot?.state.revision}/${s.replay ? s.snapshot?.state.head : ""}`;
  let last = key(useStore.getState()), design = useStore.getState().designs;
  void refreshJoints();
  return useStore.subscribe((s) => {
    const k = key(s);
    if (k === last) return;
    last = k;
    if (s.designs !== design) { design = s.designs; asked++; useJoints.setState(EMPTY); }
    void refreshJoints();
  });
}

export const jointRow = (id: string): JointRow | undefined => useJoints.getState().joints.find((j) => j.joint === id);
export const selectedJoints = (): string[] => useStore.getState().selection.flatMap((x) => (x.kind === "joint" ? [x.id] : []));

export function toggleJoints(ids: readonly string[]): void {
  const { hidden } = useJoints.getState(), hide = ids.some((id) => !hidden.has(id)), next = new Set(hidden);
  for (const id of ids) if (hide) next.add(id); else next.delete(id);
  useJoints.setState({ hidden: next });
}

/* ------------------------------------------------------------- words ------------------------------------------------------------ */

export const KIND_NAMES: Readonly<Record<JointKind, string>> = { rigid: "Rigid", revolute: "Revolute", slider: "Slider", cylindrical: "Cylindrical", pin_slot: "Pin-slot", planar: "Planar", ball: "Ball" };
/** What each kind lets the parts do. */
export const KIND_TIPS: Readonly<Record<JointKind, string>> = {
  rigid: "nothing moves", revolute: "turns about the axis", slider: "slides along the axis", cylindrical: "turns about the axis and slides along it",
  pin_slot: "turns about the axis and slides across it", planar: "slides on a plane and turns on it", ball: "turns every way about a point",
};
const VALUE_NAMES: Readonly<Record<string, string>> = { turn: "Angle", slide: "Distance", slide_x: "Distance X", slide_y: "Distance Y" };
/** A kind's values as the dialogs label them. */
export const valueFields = (kind: JointKind): readonly { readonly label: string; readonly unit: "deg" | "mm" }[] => VALUES[kind].map((v) => ({ label: VALUE_NAMES[v.name] ?? v.name, unit: v.kind === "angle" ? "deg" : "mm" }));
const short = (v: number): string => `${Number(v.toFixed(2))}`;
export const valueText = (v: JointRow["values"][number]): string => `${short(v.value)}${v.unit === "deg" ? "°" : " mm"}`;

/** A joint's row tooltip: what it joins, what it lets them do, where it stands. */
export function jointTitle(j: JointRow): string {
  const at = j.values.map((v) => `${VALUE_NAMES[v.name] ?? v.name} ${valueText(v)}${v.at_limit ? " (at its limit)" : ""}`).join(", ");
  return [`${KIND_NAMES[j.kind]}: ${j.a.name} and ${j.b.name}, ${KIND_TIPS[j.kind]}`, ...(j.state === "holds" ? (at ? [at] : []) : [`${j.state}: ${j.why ?? ""}`]), "double-click to edit"].join("\n");
}

/** What the notice says of the joints that do not hold, or null when all do. */
export function openNotice(s: Pick<JointsState, "joints" | "opened">): string | null {
  const off = s.joints.filter((j) => j.state !== "holds");
  if (!off.length) return null;
  const say = (all: readonly JointRow[]) => `${all.slice(0, 3).map((j) => `${j.name} (${j.why ?? j.state})`).join("; ")}${all.length > 3 ? ` and ${all.length - 3} more` : ""}`;
  const fresh = off.filter((j) => s.opened.has(j.joint)), many = (n: number) => `${n} joint${n === 1 ? "" : "s"}`;
  return fresh.length ? `An edit left ${many(fresh.length)} not holding: ${say(fresh)}` : `${many(off.length)} ${off.length === 1 ? "does" : "do"} not hold: ${say(off)}`;
}

/** The rigid matrix of a component's `k`th place in the world. */
export const placesOf = (snap: Snapshot, component: string): readonly Mat34[] =>
  component === ROOT_COMPONENT ? [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]] : (snap.state.instances?.[component] ?? []).map((i) => i.world as Mat34);

/* ------------------------------------------------------------ changes ----------------------------------------------------------- */

const run = (id: string, params: Record<string, unknown>, intent: string) => useStore.getState().mutate({ op: "execute", id, params }, intent);

/** Solve Joints: the parts go where their joints hold again. */
export async function solveJoints(component?: string): Promise<void> {
  const s = useStore.getState(), r = await run("joint.solve", component === undefined ? {} : { component }, "solve the joints");
  if (!r.ok) return;
  const { moved = [], unsolved = [] } = r.result as unknown as { moved?: readonly { name: string }[]; unsolved?: readonly { name: string; why: string }[] };
  const left = unsolved.length ? `; still broken: ${unsolved.map((u) => `${u.name} (${u.why})`).join("; ")}` : "";
  s.say(moved.length ? `Solve Joints moved ${moved.map((m) => m.name).join(", ")}${left}` : `Solve Joints: ${unsolved.length ? "nothing moved" : "every joint holds already"}${left}`, unsolved.length > 0);
}

const nameOf = (id: string): string => useStore.getState().snapshot?.state.joints?.find((j) => j.id === id)?.name ?? id;
export async function deleteJoints(ids: readonly string[]): Promise<void> {
  if (ids.length) await run("joint.delete", { joints: [...ids] }, `delete ${ids.map(nameOf).join(", ")}`);
}
export async function renameJoint(id: string, name: string): Promise<void> {
  const next = name.trim();
  if (next && next !== nameOf(id)) await run("joint.create", { joint: id, name: next }, `rename ${nameOf(id)} to ${next}`);
}
/** Releases rigid joints: some of a component's, those at placements of it, or all. */
export async function unlock(component: string, which: { readonly joints?: readonly string[]; readonly occurrences?: readonly string[] } = {}): Promise<void> {
  await run("component.unlock", { component, ...which }, "release the rigid joints");
}
/** Whether a component has rigid joints to release; at a placement of it when given. */
export const hasRigid = (component: string, occurrence?: string): boolean =>
  useJoints.getState().joints.some((j) => j.component === component && j.kind === "rigid" && (occurrence === undefined || j.a.occurrence === occurrence || j.b.occurrence === occurrence));

const inComponent = (component: string) => (component === ROOT_COMPONENT ? {} : { component });
export async function applyPosition(p: Pick<PositionRow, "name" | "component">): Promise<void> {
  await run("component.apply_position", { name: p.name, ...inComponent(p.component) }, `apply the position ${p.name}`);
}
export async function recapturePosition(p: Pick<PositionRow, "name" | "component">): Promise<void> {
  await run("component.capture_position", { name: p.name, ...inComponent(p.component), replace: true }, `capture ${p.name} anew`);
}
export async function deletePosition(p: Pick<PositionRow, "name" | "component">): Promise<void> {
  await run("component.delete_position", { name: p.name, ...inComponent(p.component) }, `delete the position ${p.name}`);
}

const dialogs = () => import("./dialogs/joint");
/** An open sketch is finished first, as for the other commands on placed parts. */
function inSketch(): boolean {
  const s = useStore.getState(), open = s.snapshot?.state.activeSketch != null;
  if (open) s.say("Joints: finish the open sketch first", true);
  return open;
}
export async function editJoint(id: string): Promise<void> {
  if (inSketch()) return;
  const j = jointRow(id), d = await dialogs();
  if (j) useStore.getState().openDialog(d.editJointDialog(j, useStore.getState().snapshot!));
}
export async function driveJoint(id: string): Promise<void> {
  if (inSketch()) return;
  const j = jointRow(id), d = await dialogs();
  if (j?.values.length) useStore.getState().openDialog(d.newDriveJoint(j));
}

/** The menu of a joint, from its row and its symbol. */
export function jointMenuItems(j: JointRow): MenuItem[] {
  const chosen = selectedJoints(), all = chosen.includes(j.joint) ? chosen : [j.joint], { hidden } = useJoints.getState();
  return [
    { label: "Edit Joint", icon: "edit", run: () => void editJoint(j.joint) },
    ...(j.values.length ? [{ label: "Drive Joint…", icon: "drive", tip: "move the parts by the joint's value", disabled: j.state === "broken" ? "the joint is broken: edit it first" : null, run: () => void driveJoint(j.joint) } as MenuItem] : []),
    ...(j.kind === "rigid" ? [{ label: "Release", icon: "rigid_group", tip: "its two parts go free of each other", run: () => void unlock(j.component, { joints: [j.joint] }) } as MenuItem] : []),
    ...(j.state === "open" ? [{ label: "Solve Joints", icon: "compute", run: () => void solveJoints(j.component) } as MenuItem] : []),
    { label: "Rename", icon: "rename", key: "F2", run: () => useJoints.setState({ renaming: j.joint }) },
    { label: hidden.has(j.joint) ? "Show" : "Hide", icon: "eye", key: "V", run: () => toggleJoints(all) },
    "sep",
    { label: "Delete", icon: "delete", key: "Del", run: () => void deleteJoints(all) },
  ];
}
export function positionMenuItems(p: PositionRow): MenuItem[] {
  return [
    { label: "Apply Position", icon: "revert", disabled: p.status === "stale" ? `it no longer fits: ${p.why.join("; ")}` : null, run: () => void applyPosition(p) },
    { label: "Capture Again", icon: "capture", tip: "keep the parts as they stand now under this name", run: () => void recapturePosition(p) },
    "sep",
    { label: "Delete", icon: "delete", run: () => void deletePosition(p) },
  ];
}
