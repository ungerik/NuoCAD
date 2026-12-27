// What a pick in the view does, whatever picked it: a click, a box (boxSelect.ts), a row of Select Other's list
// (selectOther.ts) or a selection rule (../select.ts). An item goes into the open dialog's active input, which takes it
// or takes it out again as a click does, or into the selection. `takeItems` puts several in at once, as upstream's box
// does (ui-egui dialogs.rs take_box, at solidcraft 0b976da3): they replace what the input holds, or with `add` join it;
// an input for one item takes the first it accepts; nothing taken leaves the picks as they were.

import * as THREE from "three";
import type { SketchView } from "../../ops/cadops";
import { pickKey } from "../../sketch/profiles";
import { selKey } from "../../view/selectRules";
import { defaultRegions } from "../actions";
import { coilRegionPatch, sweepRegionPatch, togglePath } from "../dialogs/pathPicks";
import { pickIntoMove } from "../dialogs/sketchMove";
import { curveLabel, withTool } from "../dialogs/splitCalls";
import { sketchName } from "../shell/features";
import { patternDialogClick } from "../sketch/patterns";
import { activeSketch } from "../sketch/tools";
import { useStore, type Dialog, type PathPick, type Sel } from "../store";
import type { Pick } from "./pick";
import { choosesPiece } from "./splitPick";
import { curveSketches, emptied, listOf, profileSketches } from "./dialogPicks";
import { pickInput, takeModel, toggleIntersectItem } from "./Viewport";

type SketchSel = Extract<Sel, { kind: "skpoint" | "skcurve" | "skcons" | "skmid" }>;

/** Something under the pointer or in a box that a pick can take. */
export type Item =
  | { readonly kind: "model"; readonly pick: Pick }
  /** Of the open sketch. */
  | { readonly kind: "sketch"; readonly sel: SketchSel }
  /** A curve or 3D wire of a finished sketch the view shows, and a point of one. */
  | { readonly kind: "curve"; readonly sketch: string; readonly curve: string }
  | { readonly kind: "point"; readonly sketch: string; readonly point: string }
  | { readonly kind: "region"; readonly sketch: SketchView; readonly index: number };

/** What an item is as a selection. */
export function selOf(i: Item): Sel {
  switch (i.kind) {
    case "model": return i.pick.sel;
    case "sketch": return i.sel;
    case "curve": return { kind: "excurve", sketch: i.sketch, id: i.curve };
    case "point": return { kind: "expoint", sketch: i.sketch, id: i.point };
    case "region": return { kind: "region", sketch: i.sketch.stepId, index: i.index };
  }
}

/** `sel` as a pick of the model: a face at the middle of its first triangle, an edge at its middle, a construction axis
 *  at its origin. Null when the design
 *  shows no such item. */
export function pickOfSel(sel: Sel): Pick | null {
  const s = useStore.getState();
  if (sel.kind === "plane" || sel.kind === "cplane") return { sel, point: new THREE.Vector3() };
  if (sel.kind === "caxis" || sel.kind === "cpoint") {
    const at = sel.kind === "caxis" ? s.snapshot?.axes?.find((a) => a.id === sel.step)?.origin : s.snapshot?.points?.find((p) => p.id === sel.step)?.at;
    return at ? { sel, point: new THREE.Vector3(...at) } : null;
  }
  if (sel.kind !== "body" && sel.kind !== "face" && sel.kind !== "edge" && sel.kind !== "vertex") return null;
  const view = s.snapshot?.bodies.find((b) => b.name === sel.body && b.placement === undefined), mesh = view && s.meshes.get(view.meshId);
  if (!view || !mesh) return null;
  if (sel.kind === "body") return { sel, point: new THREE.Vector3() };
  if (sel.kind === "vertex") return view.vertices?.[sel.index] ? { sel, point: new THREE.Vector3(...view.vertices[sel.index]!.point) } : null;
  if (sel.kind === "edge") return mesh.edges[sel.index] ? { sel, point: new THREE.Vector3(...mesh.edges[sel.index]!.midpoint) } : null;
  const f = mesh.faces[sel.index];
  if (!f || f.count < 3) return null;
  const at = new THREE.Vector3();
  for (let k = 0; k < 3; k++) at.add(new THREE.Vector3().fromArray(mesh.positions, 3 * mesh.indices[f.start + k]!));
  return { sel, point: at.divideScalar(3) };
}

/** Region `index` of `sketch` into the open dialog's Profile input, or out of it. */
export function takeRegion(sketch: SketchView, index: number): void {
  const s = useStore.getState(), d = s.dialog;
  if (d?.kind === "sweep") return s.patchDialog(sweepRegionPatch(d, sketch, index, defaultRegions(s.snapshot!, sketch.stepId)));
  if (d?.kind === "coil") return s.patchDialog(coilRegionPatch(sketch, index, defaultRegions(s.snapshot!, sketch.stepId)));
  if (d?.kind !== "extrude" && d?.kind !== "emboss") return;
  const pick = sketch.profiles[index]!.pick, key = pickKey(pick);
  const has = d.profiles.some((c) => pickKey(c) === key);
  s.patchDialog({ profiles: has ? d.profiles.filter((c) => pickKey(c) !== key) : [...d.profiles, pick] });
}

/** A curve of a shown sketch into the open dialog's curve input: at the end of a path, or out of it. */
export function takeCurve({ sketch, curve }: PathPick): void {
  const s = useStore.getState(), d = s.dialog;
  if (d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "rib") return s.patchDialog({ path: togglePath(d.path, { sketch, curve }) });
  if (d?.kind === "engrave") return s.patchDialog({ curves: d.curves.includes(curve) ? d.curves.filter((c) => c !== curve) : [...d.curves, curve] });
  if (d?.kind === "intersect") return toggleIntersectItem({ ref: { sketch, curve }, label: `curve ${curve} of ${(s.snapshot && sketchName(s.snapshot, sketch)) ?? "a sketch"}` });
  if (d?.kind !== "splitBody") return;
  const patch = withTool(d, { kind: "curve", sketch, curve, label: curveLabel(sketch, curve, s.snapshot) }, false);
  if (typeof patch === "string") s.say(patch, true);
  else s.patchDialog(patch);
}

/** An item of the open sketch into a sketch dialog's active input, or into the selection. */
export function takeSketch(sk: SketchView, hit: Sel | null, toggle: boolean): void {
  const s = useStore.getState(), d = s.dialog;
  if (!hit) return;
  if (!d) return s.select(hit, toggle ? "toggle" : "replace");
  if (d.kind === "sketchPattern") return patternDialogClick(sk, hit);
  if (d.kind === "offset" && hit.kind === "skcurve") return s.patchDialog({ curves: d.curves.includes(hit.id) ? d.curves.filter((c) => c !== hit.id) : [...d.curves, hit.id] });
  if (d.kind !== "sketchMove" || (hit.kind !== "skcurve" && hit.kind !== "skpoint")) return;
  const r = pickIntoMove(d, sk, { kind: hit.kind, id: hit.id });
  if (typeof r === "string") s.say(r, true);
  else s.patchDialog(r as Partial<Dialog>);
}

/** One item, as a click on it. */
export function take(item: Item, toggle: boolean): void {
  if (item.kind === "model") return takeModel(item.pick, toggle);
  const s = useStore.getState();
  if (item.kind !== "sketch" && !s.dialog) return s.select(selOf(item), toggle ? "toggle" : "replace");
  if (item.kind === "point") return; // no input takes one from here
  if (item.kind === "region") return takeRegion(item.sketch, item.index);
  if (item.kind === "curve") return takeCurve(item);
  const sk = activeSketch();
  if (sk) takeSketch(sk, item.sel, toggle);
}

/** The dialogs a box or a rule puts nothing into: Create Sketch would open a sketch on whichever face came first, a canvas
 *  is placed by a click, and so is the piece a split keeps. */
const byClickOnly = (d: Dialog): boolean => d.kind === "createSketch" || d.kind === "insertCanvas" || choosesPiece(d);

const held = (list: string | null): number => (list === null ? 0 : ((useStore.getState().dialog as unknown as Record<string, readonly unknown[] | undefined>)[list]?.length ?? 0));

/** Empties the open dialog's active input; false when it holds no list. */
export function clearInput(): boolean {
  const s = useStore.getState(), list = s.dialog && !s.busy && !byClickOnly(s.dialog) ? listOf(s.dialog) : null;
  if (s.dialog && list !== null) s.patchDialog(emptied(s.dialog, list));
  return list !== null;
}

/** Whether a click on `item` could go into the dialog's active input now. */
function fits(item: Item, d: Dialog, accept: ReadonlySet<Sel["kind"]> | undefined): boolean {
  if (item.kind === "model") return accept?.has(item.pick.sel.kind) ?? false;
  if (item.kind === "region") return profileSketches(d).some((k) => k.stepId === item.sketch.stepId);
  if (item.kind === "curve") return curveSketches(d).some((k) => k.stepId === item.sketch);
  return item.kind === "sketch";
}

/** Puts `items` into the open dialog's active input, or makes them the selection; returns how many it took. */
export function takeItems(items: readonly Item[], add: boolean): number {
  const s = useStore.getState(), before = s.dialog;
  if (!before) {
    const sels = new Map((add ? s.selection : []).map((x) => [selKey(x), x]));
    const had = sels.size;
    for (const x of items.map(selOf)) if (!sels.has(selKey(x))) sels.set(selKey(x), x);
    useStore.setState({ selection: [...sels.values()] });
    return sels.size - had;
  }
  // While OK computes, the dialog's inputs hold.
  if (s.busy || !items.length || byClickOnly(before)) return 0;
  const list = listOf(before), pair = before.kind === "compareBodies";
  // An input for one item takes the first; Compare Bodies' two take one each, and Measure's list holds two.
  const most = before.kind === "measure" || pair ? 2 : list === null ? 1 : Infinity;
  if (list !== null && !add) s.patchDialog(emptied(before, list));
  else if (pair && !add && items.filter((i) => fits(i, before, BODY)).length > 1) s.patchDialog({ a: null, b: null, active: "a" });
  let taken = 0, accept = pickInput()?.accept;
  for (const item of items) {
    const d = useStore.getState().dialog, n = held(list);
    if (!d || (list === null ? taken : n) >= most) break;
    // What a split's further input takes hangs on the tool picked before.
    if (d.kind === "splitBody") accept = pickInput()?.accept;
    if (!fits(item, d, accept)) continue;
    take(item, true);
    const now = useStore.getState().dialog;
    // An item the input held already came out: it stays in.
    if (list !== null && held(list) < n) useStore.setState({ dialog: d });
    else if (now !== d) taken++;
  }
  if (!taken) useStore.setState({ dialog: before });
  return taken;
}

const BODY: ReadonlySet<Sel["kind"]> = new Set(["body"]);
