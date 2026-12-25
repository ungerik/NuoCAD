// The faces a dialog has picked by their step and role (Shell's Faces/Body, a pattern's Faces): the ones selected when it
// opens, a click in the view, and the picks of a step being edited, whose faces its own step or a later one names now.

import type { BodyView, PickRef, Snapshot, StepParams } from "../../runtime/protocol";
import { picksEdge, type EdgePick, type Sel } from "../store";

/** What a dialog holds of its faces. */
export interface FacePicks {
  readonly faces: readonly EdgePick[];
  readonly editing?: string;
}

/** A face as the command names it: by its step and its role, or by its number where it has none. */
const named = (ref: EdgePick["ref"]): EdgePick["ref"] => (ref.role !== undefined ? { step: ref.step, role: ref.role } : ref);

/** The faces selected, as a fresh dialog picks them. */
export function selectedFaces(selection: readonly Sel[], bodies: readonly BodyView[]): EdgePick[] {
  return selection.flatMap((x): EdgePick[] => {
    const view = x.kind === "face" ? bodies.find((b) => b.name === x.body)?.faces[x.index] : undefined;
    return x.kind === "face" && view?.ref ? [{ body: x.body, index: x.index, ref: named(view.ref), label: view.label }] : [];
  });
}

/** The faces a stored step picked. */
export function storedFaces(p: Readonly<Record<string, unknown>>, stored: Partial<Pick<StepParams, "picks" | "shelled">> = {}): EdgePick[] {
  const refs = Array.isArray(p["faces"]) ? (p["faces"] as EdgePick["ref"][]) : [];
  return refs.map((ref, i): EdgePick => {
    // What the pick means now, where a rebind answers it.
    const m = stored.picks?.[i] as EdgePick["ref"] | undefined;
    const match = m && JSON.stringify(m) !== JSON.stringify(ref) ? m : undefined;
    return { body: stored.shelled?.body ?? "", index: -1, ref, label: match?.role ?? ref.role ?? `#${ref.index}`, ...(match ? { match } : {}) };
  });
}

/** A role without the id of the step that made its body, which a boolean or a hole puts before the roles that name no
 *  step (`<maker>:top`). */
const plainRole = (role: string, maker: string | undefined): string => (maker !== undefined && role.startsWith(`${maker}:`) ? role.slice(maker.length + 1) : role);

/** The body whose faces the step being edited picks, and how they were named before it. */
export function shelledBody(d: FacePicks, snap: Pick<Snapshot, "steps"> | null | undefined): StepParams["shelled"] {
  return d.editing ? snap?.steps.find((s) => s.stepId === d.editing)?.shelled : undefined;
}

/** Whether `pick` is the face `ref` of body `body`. A face keeps its role through a step that changes its body, and a role
 *  names one face of a body, so the rim a shell left of an opened face is that face still, though a later step names it
 *  now, with the id of the body's `maker` before the role after a hole or a boolean. */
export function picksFace(pick: EdgePick, body: string, ref: PickRef["ref"], maker?: string): boolean {
  if (!ref) return false;
  if (picksEdge(pick, ref)) return true;
  const r = pick.match ?? pick.ref;
  return pick.body === body && r.role !== undefined && ref.role !== undefined && plainRole(r.role, maker) === plainRole(ref.role, maker);
}

/** Whether a role was made up by the step `id`: it starts with the step's id, a pattern's copy with the id and its place
 *  (`<step>~3:…`). */
const madeBy = (role: string, id: string): boolean => role.startsWith(`${id}:`) || role.startsWith(`${id}~`);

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
  const made = snap.steps.slice(from).find((s) => madeBy(role, s.stepId)) ?? (at(view.maker) >= from ? snap.steps[at(view.maker)] : undefined);
  if (!made) return null;
  // A split's further pieces are steps of their own (`split`: the one that made them).
  return made.stepId === editing || made.params["split"] === editing ? "by" : "after";
}

/** The picked faces found again on the bodies drawn, lit as a selection. */
export function litFaces(d: FacePicks, snap: Pick<Snapshot, "steps"> | null | undefined, bodies: readonly BodyView[]): Sel[] {
  const maker = shelledBody(d, snap)?.maker;
  return bodies.flatMap((b) => b.faces.flatMap((x, k) => (d.faces.some((f) => picksFace(f, b.name, x.ref, maker)) ? [{ kind: "face" as const, body: b.name, index: k }] : [])));
}

/** A face clicked in the view: into the picks of `d`, or out again (the string: why it can't be). While a step is edited
 *  the body's faces are named by its last step, the edited one itself or a later one, which the edited step can't name: the
 *  face goes in under the same role as the step before had it. `tool`: what the dialog makes, as in "a shell". */
export function toggledFace(tool: string, d: FacePicks, snap: Pick<Snapshot, "steps">, view: BodyView, index: number): readonly EdgePick[] | string {
  const label = `${tool[0]!.toUpperCase()}${tool.slice(1)}`;
  const face = view.faces[index];
  if (!face?.ref) return `${label}: this face has no stable reference yet (its step does not name it by a role)`;
  const shelled = shelledBody(d, snap);
  const same = (f: EdgePick) => picksFace(f, view.name, face.ref, shelled?.maker);
  if (d.faces.some(same)) return d.faces.filter((f) => !same(f));
  let ref = named(face.ref);
  const at = (id: string) => snap.steps.findIndex((s) => s.stepId === id);
  if (d.editing && at(ref.step) >= at(d.editing)) {
    const role = ref.role === undefined ? undefined : plainRole(ref.role, shelled?.maker);
    const maker = snap.steps.slice(at(d.editing)).find((s) => role !== undefined && madeBy(role, s.stepId))?.stepId;
    if (maker === d.editing) return `${label}: this face was made by the ${tool} being edited`;
    if (maker !== undefined || shelled?.body !== view.name || ref.role === undefined || role === undefined) return `${label}: this face was made after the ${tool} being edited`;
    ref = { step: shelled.before, role: shelled.prefixed.includes(role) ? `${shelled.maker}:${role}` : role };
  }
  return [...d.faces, { body: view.name, index, ref, label: face.label }];
}
