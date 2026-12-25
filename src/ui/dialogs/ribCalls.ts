// What the Rib and Web dialogs hold and send (upstream crates/ui-egui/src/dialogs.rs Kind::Rib and tool_definitions.rs
// Kind::Rib at 0b976da3bc2406ccde5b057f049805e1a13a8ab6), and an Edit Rib's dialog from the step's params. One dialog
// serves solid.rib and solid.web, by `command`, as upstream's does.

import { pullOf, type WallCommand } from "../../ops/rib";
import type { OpCall } from "../../runtime/protocol";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog, PathPick } from "../store";
import { fieldText, OR_EXPR } from "./calls";

export type RibDialogState = Extract<Dialog, { kind: "rib" }>;

/** A new Rib or Web: 2 mm thick, in the sketch's plane, to the next face, joined to the part. */
export function newRibDialog(command: WallCommand, over: Partial<Omit<RibDialogState, "kind" | "command">> = {}): RibDialogState {
  return { kind: "rib", command, path: [], normal: false, thickness: "2 mm", depth: "", newBody: false, draft: "", pull: "", flip: false, symmetric: false, extend: false, ...over };
}

/** A Pull direction as typed: X, Y or Z, or a vector such as [0, 0, -1]; null for anything else. */
function pullText(text: string): string | number[] | null {
  const t = text.trim();
  if (/^[xyz]$/i.test(t)) return t.toUpperCase();
  try {
    const v: unknown = JSON.parse(t);
    return Array.isArray(v) && pullOf(v) ? (v as number[]) : null;
  } catch {
    return null;
  }
}

/** The Rib dialog's call (upstream dialogs.rs:12831-12848): the curves, which must be of one sketch, and what differs
 *  from the command's defaults. Pull direction goes with a Draft angle only. Edit Rib amends every key the dialog shows,
 *  emptied ones as null; whole_curves, which it does not show, stays as the step has it. */
export function ribCall(d: RibDialogState): OpCall | string {
  if (!d.path.length) return "select the curves first: click open curves of a sketch";
  const sketch = d.path[0]!.sketch;
  if (d.path.some((x) => x.sketch !== sketch)) return "the curves must be in one sketch";
  const thickness = valueOrExpr(d.thickness, parseLength);
  if (thickness === null || (typeof thickness === "number" && thickness <= 0)) return `Thickness must be a positive length such as 2 or 2 mm${OR_EXPR}`;
  const depth = valueOrExpr(d.depth, parseLength);
  if (typeof depth === "number" && depth <= 0) return `Depth must be a positive length such as 10 or 10 mm${OR_EXPR}, or empty to run to the next face`;
  const draft = valueOrExpr(d.draft, parseAngle);
  if (typeof draft === "number" && Math.abs(draft) >= 90) return `Draft angle must be between -90 and 90 deg${OR_EXPR}, or empty for parallel sides`;
  const pull = draft !== null && d.pull.trim() ? pullText(d.pull) : undefined;
  if (pull === null) return "Pull direction must be X, Y, Z or a vector such as [0, 0, -1], or empty to pull back towards the sketch";
  const params: Record<string, unknown> = {
    sketch,
    curves: d.path.map((x) => x.curve),
    thickness,
    ...(depth !== null ? { depth } : {}),
    ...(d.normal ? { direction: "normal" } : {}),
    ...(d.newBody ? { operation: "new" } : {}),
    ...(draft !== null ? { draft } : {}),
    ...(pull !== undefined ? { pull } : {}),
    ...(d.flip ? { flip: true } : {}),
    ...(d.symmetric ? { symmetric: true } : {}),
    ...(d.extend ? { extend: true } : {}),
  };
  if (d.editing) return { op: "amend", stepId: d.editing, params: { depth: null, direction: null, operation: null, draft: null, pull: null, flip: null, symmetric: null, extend: null, ...params } };
  return { op: "execute", id: d.command, params };
}

/** Edit Rib's dialog (`step` null: the same fields for a call not made yet). `has`: whether the sketch still has a curve;
 *  one it no longer has is left out, to be picked again. */
export function ribDialogFromParams(command: WallCommand, step: string | null, p: Readonly<Record<string, unknown>>, has: (pick: PathPick) => boolean = () => true): RibDialogState {
  const blank = newRibDialog(command), sketch = String(p["sketch"] ?? "");
  const pull = p["pull"];
  return {
    ...blank,
    path: (Array.isArray(p["curves"]) ? p["curves"] : []).map((c) => ({ sketch, curve: String(c) })).filter(has),
    normal: p["direction"] === "normal",
    thickness: fieldText(p["thickness"], "mm", blank.thickness),
    depth: fieldText(p["depth"], "mm"),
    newBody: p["operation"] === "new",
    draft: fieldText(p["draft"], "deg"),
    pull: typeof pull === "string" ? pull : Array.isArray(pull) ? `[${pull.join(", ")}]` : "",
    flip: p["flip"] === true,
    symmetric: p["symmetric"] === true,
    extend: p["extend"] === true,
    ...(step ? { editing: step } : {}),
  };
}
