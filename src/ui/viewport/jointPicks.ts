// Clicks in the view and the browser that go into the joints' dialogs (dialogs/joint.ts): a side of a joint, a part of a
// rigid group.

import { bodiesIn, placeOfBody } from "../../view/places";
import { jointSideOf, partOf, togglePart, withSide, type JointSidePick } from "../dialogs/joint";
import { useStore, type Dialog, type Sel } from "../store";
import { resolveRef } from "../../view/refs";
import type { AppState } from "../store";

/** What the open joint dialog's input takes, or null when none of them is open. */
export function jointAccepts(d: Dialog | null): readonly Sel["kind"][] | null {
  if (d?.kind === "joint") return d.active || !d.a || !d.b ? ["face", "edge", "cplane", "caxis", "cpoint"] : [];
  return d?.kind === "rigidGroup" ? ["body"] : d?.kind === "driveJoint" || d?.kind === "capturePosition" ? [] : null;
}

/** A pick into the open joint dialog; whether one of them is open. `placement`: the place of its component it was picked at. */
export function takeJointPick(sel: Sel | null, placement?: number): boolean {
  const s = useStore.getState(), d = s.dialog, snap = s.snapshot;
  if (!snap || jointAccepts(d) === null) return false;
  if (d!.kind === "joint") {
    if (!sel || !jointAccepts(d)!.includes(sel.kind)) return true;
    const side = jointSideOf(sel, placement, snap);
    const patch = side && typeof side === "object" ? withSide(d as Extract<Dialog, { kind: "joint" }>, side) : side;
    if (typeof patch === "string") s.say(`Joint: ${patch}`, true);
    else if (patch) s.patchDialog(patch as Partial<Dialog>);
  } else if (d!.kind === "rigidGroup" && sel) {
    const body = sel.kind === "body" ? (snap.bodies.find((b) => b.name === sel.body && b.placement === placement) ?? snap.bodies.find((b) => b.name === sel.body)) : undefined;
    const path = sel.kind === "occurrence" ? sel.path : body ? partOf(placeOfBody(body, snap), snap.state.activePath ?? []) : null;
    if (path) s.patchDialog(togglePart(d as Extract<Dialog, { kind: "rigidGroup" }>, path) as Partial<Dialog>);
    else if (body) s.say(`Rigid Group: ${body.name} belongs to the design itself: a group holds placed components (right-click the body, Create Component from Body)`, true);
  }
  return true;
}

/** What a joint dialog holds, as it is lit in the view. */
export function jointPicked(d: Dialog, scene: Pick<AppState, "snapshot" | "meshes" | "hiddenBodies">): Sel[] {
  if (d.kind === "rigidGroup") return scene.snapshot ? d.parts.flatMap((p) => bodiesIn(p, scene.snapshot!).map((body): Sel => ({ kind: "body", body }))) : [];
  if (d.kind !== "joint") return [];
  const lit = (p: JointSidePick | null): Sel[] => (p?.on ? resolveRef(p.on, scene).flatMap((f) => (f.kind === "sketch" ? [] : [f as Sel])) : []);
  return [...lit(d.a), ...lit(d.b)];
}
