// Dragging a part within its joints ("Joints in the app" of docs/plans/2027-01-01-agent-command-interfaces.md): a press on
// a part that its joints leave free, moved past the click threshold, leads the point that was pressed to where the
// pointer is: anywhere on the pointer's line of sight, as near as it can get. The runtime says where the joints let the parts go (occurrence.drag, tried: nothing is changed,
// built or meshed), one question at a time and each from where the last answer left them; the bodies drawn are carried
// there. The release makes that drag the one change; Escape or a cancelled pointer leaves the parts where they were.

import { useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { create } from "zustand";
import { invertRigid, mulMat, type Mat34 } from "../../geom/placement";
import type { DragReport } from "../../ops/joints/change";
import type { BodyView, Snapshot } from "../../runtime/protocol";
import { placeOfBody } from "../../view/places";
import { reloadOnHotUpdate } from "../hot";
import { placesOf, useJoints, type JointPart, type JointRow } from "../joints";
import { onDesignLeft, useStore } from "../store";
import { back } from "../../view/orbit";
import { camera } from "./camera";
import { pickAt } from "./pick";
import { onPlane, rayAt } from "./view";
import { pickInput } from "./Viewport";

type V3 = readonly [number, number, number];
type From = readonly { readonly occurrence: string; readonly transform: readonly number[] }[];

export interface Carry {
  /** The design the moves are of: drawn on no other. */
  readonly snap: Snapshot;
  /** How far each moved placement went, in the world, by its path ("a/b"). */
  readonly moves: ReadonlyMap<string, Mat34>;
  /** The joints that keep the part from going on. */
  readonly held: ReadonlySet<string>;
  /** What is said beside the pointer: the limit it stands at. */
  readonly note: string | null;
}
export const usePartDrag = create<{ readonly carry: Carry | null }>(() => ({ carry: null }));

/** A spot on the screen: a point of it in the world, and the line of sight through that. */
interface Target { readonly to: V3; readonly along: V3 }
interface Grab {
  readonly snap: Snapshot;
  readonly path: readonly string[];
  readonly name: string;
  readonly at: V3;
  /** The plane the point is led in. */
  readonly normal: V3;
  from: From;
  /** Where the point is to go next, and where the last answer was asked to lead it. */
  next: Target | null;
  reached: Target | null;
  asking: Promise<void> | null;
  error: string | null;
}
let grab: Grab | null = null;
/** Let go, with its last step still asked for: a new press or a click leaves it alone until it has landed. */
let landing = false;
/** How far a part may be led, in distances of the eye from the pivot. */
const FARTHEST = 5;
const along = (x: number, y: number): V3 => { const d = rayAt(x, y).direction; return [d.x, d.y, d.z]; };

/** Whether a part can be led somewhere: it is free to go, or something it is joined to is. A slide at the dead point of its
 *  crank has no way to go for itself, and yet starts when it is pulled. */
function goes(p: JointPart, parts: readonly JointPart[], joints: readonly JointRow[]): boolean {
  const by = new Map(parts.filter((x) => x.component === p.component && x.held === null).map((x) => [x.occurrence, x])), seen = new Set([p.occurrence]);
  for (const o of seen) {
    const x = by.get(o);
    if (!x) continue; // what stays ends the chain
    if (x.free !== 0) return true;
    for (const j of joints) if (j.component === p.component && (j.a.occurrence === o || j.b.occurrence === o)) for (const n of [j.a.occurrence, j.b.occurrence]) if (n !== null) seen.add(n);
  }
  return false;
}

/** The placement a drag of a body moves: the outermost one around it that its joints let go somewhere. */
export function draggedPart(path: readonly string[], parts: readonly JointPart[], joints: readonly JointRow[] = []): { readonly path: readonly string[]; readonly name: string } | null {
  for (let k = 1; k <= path.length; k++) {
    const p = parts.find((x) => x.occurrence === path[k - 1]);
    if (p && p.held === null && goes(p, parts, joints)) return { path: path.slice(0, k), name: p.name };
  }
  return null;
}

/** How far placements went in the world, in every place their component stands in. */
export function carriedBy(snap: Snapshot, moved: From): Map<string, Mat34> {
  const out = new Map<string, Mat34>();
  for (const m of moved) {
    const o = snap.state.occurrences?.find((x) => x.id === m.occurrence);
    if (!o) continue;
    const heads = o.parent === "root" ? [[]] : (snap.state.instances?.[o.parent] ?? []).map((i) => i.path), by = mulMat(m.transform as unknown as Mat34, invertRigid(o.transform as Mat34));
    placesOf(snap, o.parent).forEach((w, k) => out.set([...(heads[k] ?? []), o.id].join("/"), mulMat(w, mulMat(by, invertRigid(w)))));
  }
  return out;
}
/** The move of what stands at `path`: of the placement around it that went. */
export function moveOf(path: readonly string[], moves: ReadonlyMap<string, Mat34>): Mat34 | null {
  for (let k = path.length; k > 0; k--) { const m = moves.get(path.slice(0, k).join("/")); if (m) return m; }
  return null;
}

/** A press with no tool, dialog or sketch open on a part that joints leave free takes hold of it. */
export function partDragPress(x: number, y: number): boolean {
  if (landing) return false;
  grab = null;
  const s = useStore.getState(), snap = s.snapshot, { parts, joints } = useJoints.getState();
  if (!snap || !parts.length || s.tool || s.dialog || s.replay || s.busy || snap.state.activeSketch) return false;
  const input = pickInput(), hit = input && pickAt(x, y, { ...input, accept: new Set(["body"]) });
  if (!hit || hit.sel.kind !== "body") return false;
  const { body } = hit.sel, view = snap.bodies.find((b) => b.name === body && b.placement === hit.placement), part = view && draggedPart(placeOfBody(view, snap), parts, joints);
  if (!part) return false;
  grab = { snap, ...part, at: [hit.point.x, hit.point.y, hit.point.z], normal: back(camera.get()), from: [], next: null, reached: null, asking: null, error: null };
  return true;
}
export const partDragging = (): boolean => grab !== null && !landing;

const params = (g: Grab, { to, along }: Target): Record<string, unknown> => ({ occurrence: [...g.path], at: [...g.at], to: [...to], along: [...along], ...(g.from.length ? { from: g.from } : {}) });

function noteOf(r: DragReport): string | null {
  const l = r.reached ? undefined : r.held_by.find((h) => h.limit);
  return l?.limit ? `${l.name}: ${l.limit.value.startsWith("turn") ? "turned" : "moved"} to its limit, ${Number(l.limit.at.toFixed(2))}${l.limit.value.startsWith("turn") ? "°" : " mm"}` : null;
}

/** Asks for the step to where the pointer is, and again while it has gone on meanwhile. */
async function ask(g: Grab): Promise<void> {
  while (g.next && grab === g) {
    const to = g.next;
    g.next = null;
    const r = await useStore.getState().dragStep(params(g, to));
    if (grab !== g) return;
    if (!r.ok) {
      if (g.error !== r.error.what) useStore.getState().say(`Move ${g.name}: ${r.error.what.replace(/^occurrence\.drag: /u, "")}`, true);
      g.error = r.error.what;
      continue;
    }
    // A way that runs nearly toward the viewer leads out of sight for a step of the pointer: the parts stay where they are then.
    if (r.value.moved.some((m) => m.moved_mm > FARTHEST * camera.get().distance)) continue;
    g.from = r.value.moved.map((m) => ({ occurrence: m.occurrence, transform: m.transform }));
    g.reached = to;
    usePartDrag.setState({ carry: { snap: g.snap, moves: carriedBy(g.snap, g.from), held: new Set(r.value.reached ? [] : r.value.held_by.map((h) => h.joint)), note: noteOf(r.value) } });
  }
}

/** The pointer moved with a part held: the parts follow as their joints let them. */
export function partDragMove(x: number, y: number): boolean {
  const g = grab;
  if (!g || landing) return false;
  // The design changed under it (an agent's edit): what is held is not what is drawn any more.
  if (useStore.getState().snapshot !== g.snap) return partDragCancel();
  const to = onPlane(x, y, g.at, g.normal);
  if (!to) return true;
  g.next = { to, along: along(x, y) };
  g.asking ??= ask(g).finally(() => { g.asking = null; });
  return true;
}

/** The release: the way led so far as one change, undone at once. The parts stay drawn there until it has landed. */
export async function partDragRelease(x: number, y: number): Promise<boolean> {
  const g = grab;
  if (!g) return false;
  if (landing) return false;
  partDragMove(x, y);
  landing = true;
  while (grab === g && g.asking) await g.asking;
  landing = false;
  if (grab !== g) return true; // another design was opened
  grab = null;
  // An agent's edit came between: the way was worked out for another design.
  if (useStore.getState().snapshot !== g.snap) useStore.getState().say(`Move ${g.name}: the design changed meanwhile, so the part stays`, true);
  else if (g.reached && g.from.length) await useStore.getState().mutate({ op: "execute", id: "occurrence.drag", params: params(g, g.reached) }, `move ${g.name} within its joints`);
  if (!grab) usePartDrag.setState({ carry: null });
  return true;
}

/** Drops the drag: the parts stand where they did. Whether there was one. */
export function partDragCancel(): boolean {
  if (!grab || landing) return false;
  return drop();
}
function drop(): boolean {
  grab = null;
  usePartDrag.setState({ carry: null });
  return true;
}

/** What is drawn of a body, carried along with the part it belongs to while that is dragged. */
export function Carried({ view, children }: { view: BodyView; children: ReactNode }) {
  const ref = useRef<THREE.Group>(null), invalidate = useThree((t) => t.invalidate), snap = useStore((s) => s.snapshot);
  const put = () => {
    const g = ref.current, { carry } = usePartDrag.getState();
    if (!g) return;
    // A new design draws its bodies where they are: the carry was of the one before.
    const m = carry && snap && carry.snap === snap ? moveOf(placeOfBody(view, snap), carry.moves) : null;
    if (m) g.matrix.set(...(m as unknown as [number, number, number, number, number, number, number, number, number, number, number, number]), 0, 0, 0, 1);
    else g.matrix.identity();
    g.matrixWorldNeedsUpdate = true;
  };
  useLayoutEffect(put, [view, snap]);
  useEffect(() => usePartDrag.subscribe(() => (put(), invalidate())), [view, snap, invalidate]);
  return <group ref={ref} matrixAutoUpdate={false}>{children}</group>;
}

// A tool, a dialog or a replay that opens takes the gesture over; so does another design.
useStore.subscribe((s, prev) => {
  if (grab && ((s.tool && !prev.tool) || (s.dialog && !prev.dialog) || (s.replay && !prev.replay))) partDragCancel();
});
onDesignLeft(() => void drop());

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
