// The Shell dialog's state, picks and call, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Shell) at b01cd951:
// Faces/Body, Thickness, Direction and Tangent Chain. Upstream names a face by a point on it; NuoCAD by its step and role.

import { MIN_LENGTH_MM } from "../../kernel/types.js";
import type { BodyView, OpCall, PickRef, Snapshot, StepParams } from "../../runtime/protocol";
import { picksEdge, type Dialog, type EdgePick, type Sel } from "../store";
import { parseLength, valueOrExpr } from "../sketch/snap";
import { fieldText, OR_EXPR } from "./calls";

export type ShellDialogState = Extract<Dialog, { kind: "shell" }>;

/** Direction's choices: where the walls grow from the body's faces. */
export const SHELL_DIRECTIONS: Readonly<Record<ShellDialogState["direction"], string>> = { inside: "Inside", outside: "Outside", both: "Both Sides" };

/** A fresh dialog, with upstream's defaults: 2 mm walls into the body, Tangent Chain on. */
export function newShellDialog(over: Partial<Omit<ShellDialogState, "kind">> = {}): ShellDialogState {
  return { kind: "shell", faces: [], body: null, thickness: "2 mm", direction: "inside", tangentChain: true, ...over };
}

/** A face as the command names it: by its step and its role, or by its number where it has none. */
const named = (ref: EdgePick["ref"]): EdgePick["ref"] => (ref.role !== undefined ? { step: ref.step, role: ref.role } : ref);

/** The selection a fresh dialog opens with: its faces, or without any the one body selected. */
export function shellPreselection(selection: readonly Sel[], bodies: readonly BodyView[]): Pick<ShellDialogState, "faces" | "body"> {
  const faces = selection.flatMap((x): EdgePick[] => {
    const view = x.kind === "face" ? bodies.find((b) => b.name === x.body)?.faces[x.index] : undefined;
    return x.kind === "face" && view?.ref ? [{ body: x.body, index: x.index, ref: named(view.ref), label: view.label }] : [];
  });
  const picked = [...new Set(selection.flatMap((x) => (x.kind === "body" ? [x.body] : [])))];
  return { faces, body: !faces.length && picked.length === 1 ? picked[0]! : null };
}

/** The dialog's call. */
export function shellCall(d: ShellDialogState): OpCall | string {
  if (!d.faces.length && d.body === null) return "select faces to open, or a body in the browser for a closed hollow";
  const thickness = valueOrExpr(d.thickness, parseLength);
  if (thickness === null || (typeof thickness === "number" && thickness < MIN_LENGTH_MM)) return `Thickness must be a positive length such as 2 or 2 mm${OR_EXPR}`;
  const target = d.faces.length ? { faces: d.faces.map((f) => f.ref) } : { faces: [], body: d.body! };
  // Without faces there is nothing to chain.
  const chain = d.tangentChain && d.faces.length > 0;
  if (d.editing) return { op: "amend", stepId: d.editing, params: { body: null, ...target, thickness, direction: d.direction === "inside" ? null : d.direction, tangent_chain: chain ? true : null } };
  return { op: "execute", id: "solid.shell", params: { ...target, thickness, ...(d.direction !== "inside" ? { direction: d.direction } : {}), ...(chain ? { tangent_chain: true } : {}) } };
}

/** Edit Shell's dialog for a stored step (null: the card a replay shows, which edits nothing). */
export function shellDialogFromParams(step: string | null, p: Readonly<Record<string, unknown>>, stored: Partial<Pick<StepParams, "picks" | "bodyNames" | "shelled">> = {}): ShellDialogState {
  const refs = Array.isArray(p["faces"]) ? (p["faces"] as EdgePick["ref"][]) : [];
  const faces = refs.map((ref, i): EdgePick => {
    // What the pick means now, where a rebind answers it.
    const m = stored.picks?.[i] as EdgePick["ref"] | undefined;
    const match = m && JSON.stringify(m) !== JSON.stringify(ref) ? m : undefined;
    return { body: stored.shelled?.body ?? "", index: -1, ref, label: match?.role ?? ref.role ?? `#${ref.index}`, ...(match ? { match } : {}) };
  });
  return newShellDialog({
    faces,
    body: !faces.length && typeof p["body"] === "string" ? (stored.bodyNames?.target ?? p["body"]) : null,
    thickness: fieldText(p["thickness"], "mm"),
    direction: p["direction"] === "outside" || p["direction"] === "both" ? p["direction"] : "inside",
    tangentChain: p["tangent_chain"] === true,
    ...(step !== null ? { editing: step } : {}),
  });
}

/** A role without the id of the step that made its body, which a boolean or a hole puts before the roles that name no
 *  step (`<maker>:top`). */
const plainRole = (role: string, maker: string | undefined): string => (maker !== undefined && role.startsWith(`${maker}:`) ? role.slice(maker.length + 1) : role);

/** The body the shell being edited hollows, and how its faces were named before it. */
export function shelledBody(d: ShellDialogState, snap: Pick<Snapshot, "steps"> | null | undefined): StepParams["shelled"] {
  return d.editing ? snap?.steps.find((s) => s.stepId === d.editing)?.shelled : undefined;
}

/** Whether `pick` is the face `ref` of body `body`. A face keeps its role through a shell, and a role names one face of a
 *  body, so the rim a shell left of an opened face is that face still, though a later step names it now, with the id of
 *  the body's `maker` before the role after a hole or a boolean. */
export function picksFace(pick: EdgePick, body: string, ref: PickRef["ref"], maker?: string): boolean {
  if (!ref) return false;
  if (picksEdge(pick, ref)) return true;
  const r = pick.match ?? pick.ref;
  return pick.body === body && r.role !== undefined && ref.role !== undefined && plainRole(r.role, maker) === plainRole(ref.role, maker);
}

/** The body the face `ref` a step names is on now: the body that has it, or whose maker or last step it names, for a face a
 *  later step names now. */
export function faceOwner(snap: Pick<Snapshot, "bodies"> | null | undefined, ref: EdgePick["ref"]): BodyView | undefined {
  const bodies = snap?.bodies ?? [];
  return bodies.find((b) => b.faces.some((f) => f.ref?.step === ref.step && (ref.role !== undefined ? f.ref.role === ref.role : f.ref.index === ref.index)))
    ?? bodies.find((b) => b.maker === ref.step || b.step === ref.step || ref.role?.startsWith(`${b.maker}:`));
}

/** Why the step `editing` cannot take the face `ref` of `view`: it or a later step made the face. Null when it can: a face
 *  the body had before is named by the last step that changed the body, and an amend finds it as it was called before. */
export function faceMadeSince(editing: string, snap: Pick<Snapshot, "steps">, view: Pick<BodyView, "maker">, ref: EdgePick["ref"]): "by" | "after" | null {
  const at = (id: string) => snap.steps.findIndex((s) => s.stepId === id);
  const from = at(editing);
  if (at(ref.step) < from) return null;
  // A face without a role says nothing of what it was before.
  if (ref.role === undefined) return ref.step === editing ? "by" : "after";
  // A role a step made up starts with the step's id; a body made since has no face from before.
  const role = plainRole(ref.role, view.maker);
  const made = snap.steps.slice(from).find((s) => role.startsWith(`${s.stepId}:`)) ?? (at(view.maker) >= from ? snap.steps[at(view.maker)] : undefined);
  if (!made) return null;
  // A split's further pieces are steps of their own (`split`: the one that made them).
  return made.stepId === editing || made.params["split"] === editing ? "by" : "after";
}

/** A face clicked in the view: into Faces, or out again (the string: why it can't be). In Edit Shell the body's faces are
 *  named by its last step, the shell itself or a later one, which the shell can't name: the face goes in under the same
 *  role as the step before the shell had it. */
export function shellFacePick(d: ShellDialogState, snap: Pick<Snapshot, "steps">, view: BodyView, index: number): Partial<ShellDialogState> | string {
  const face = view.faces[index];
  if (!face?.ref) return "Shell: this face has no stable reference yet (its step does not name it by a role)";
  const shelled = shelledBody(d, snap);
  const same = (f: EdgePick) => picksFace(f, view.name, face.ref, shelled?.maker);
  if (d.faces.some(same)) return { faces: d.faces.filter((f) => !same(f)) };
  let ref = named(face.ref);
  const at = (id: string) => snap.steps.findIndex((s) => s.stepId === id);
  if (d.editing && at(ref.step) >= at(d.editing)) {
    // A role a step made up starts with the step's id.
    const role = ref.role === undefined ? undefined : plainRole(ref.role, shelled?.maker);
    const maker = snap.steps.slice(at(d.editing)).find((s) => role?.startsWith(`${s.stepId}:`))?.stepId;
    if (maker === d.editing) return "Shell: this face was made by the shell being edited";
    if (maker !== undefined || shelled?.body !== view.name || ref.role === undefined || role === undefined) return "Shell: this face was made after the shell being edited";
    ref = { step: shelled.before, role: shelled.prefixed.includes(role) ? `${shelled.maker}:${role}` : role };
  }
  return { faces: [...d.faces, { body: view.name, index, ref, label: face.label }], body: null };
}
