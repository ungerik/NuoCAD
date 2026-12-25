// The Shell dialog's state, picks and call, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Shell) at b01cd951:
// Faces/Body, Thickness, Direction and Tangent Chain. Upstream names a face by a point on it; NuoCAD by its step and role.

import { MIN_LENGTH_MM } from "../../kernel/types.js";
import type { BodyView, OpCall, Snapshot, StepParams } from "../../runtime/protocol";
import type { Dialog, Sel } from "../store";
import { parseLength, valueOrExpr } from "../sketch/snap";
import { fieldText, OR_EXPR } from "./calls";
import { selectedFaces, storedFaces, toggledFace } from "./facePicks";

export type ShellDialogState = Extract<Dialog, { kind: "shell" }>;

/** Direction's choices: where the walls grow from the body's faces. */
export const SHELL_DIRECTIONS: Readonly<Record<ShellDialogState["direction"], string>> = { inside: "Inside", outside: "Outside", both: "Both Sides" };

/** A fresh dialog, with upstream's defaults: 2 mm walls into the body, Tangent Chain on. */
export function newShellDialog(over: Partial<Omit<ShellDialogState, "kind">> = {}): ShellDialogState {
  return { kind: "shell", faces: [], body: null, thickness: "2 mm", direction: "inside", tangentChain: true, ...over };
}

/** The selection a fresh dialog opens with: its faces, or without any the one body selected. */
export function shellPreselection(selection: readonly Sel[], bodies: readonly BodyView[]): Pick<ShellDialogState, "faces" | "body"> {
  const faces = selectedFaces(selection, bodies);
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
  const faces = storedFaces(p, stored);
  return newShellDialog({
    faces,
    body: !faces.length && typeof p["body"] === "string" ? (stored.bodyNames?.target ?? p["body"]) : null,
    thickness: fieldText(p["thickness"], "mm"),
    direction: p["direction"] === "outside" || p["direction"] === "both" ? p["direction"] : "inside",
    tangentChain: p["tangent_chain"] === true,
    ...(step !== null ? { editing: step } : {}),
  });
}

/** A face clicked in the view: into Faces, or out again (the string: why it can't be); a face takes a body's place. */
export function shellFacePick(d: ShellDialogState, snap: Pick<Snapshot, "steps">, view: BodyView, index: number): Partial<ShellDialogState> | string {
  const faces = toggledFace("shell", d, snap, view, index);
  return typeof faces === "string" ? faces : faces.length < d.faces.length ? { faces } : { faces, body: null };
}
