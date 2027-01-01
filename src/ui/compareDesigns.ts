// The Compare Designs dialog's logic (NuoCAD's own: upstream compares two saved designs in its engine and has no dialog
// for it): two states of a design, each the open one now, as last saved, after an entry of its history, or a file; Compute
// runs inspect.compare_designs and lists the bodies that were added, removed or changed and the steps that differ. The view
// shows what differs through the bodies, red where only the first design has the surface and green where only the second
// has, and a body picked in the list alone. Kept apart from the React dialog so the rows and calls are tested without a
// DOM.

import type { CompareDesignsResult } from "../ops/commands/inspect.compare_designs";
import type { HistoryLine } from "../ops/cadops";
import { REVERT_COMMAND } from "../log/document";
import { errorText } from "../util/error";
import { pickFile, type FileAccept } from "./file";
import { parseMm } from "./interference";
import { BY_ID } from "./commands";
import { useStore, type CompareDesignsState, type DesignChoice, type DocFile, type Overlay } from "./store";

const DESIGN_FILES: FileAccept = { description: "NuoCAD design", mime: "application/zip", extensions: [".nuocad", ".jsonl"] };

/** A fresh dialog: what changed since the last save, or in a design never saved since a step to be chosen. */
export function newCompareDesignsDialog(doc: Pick<DocFile, "savedRevision">, revision: number): CompareDesignsState {
  const saved = doc.savedRevision > 0 && doc.savedRevision !== revision;
  return { kind: "compareDesigns", a: saved ? { from: "saved" } : { from: "revision", revision: Math.max(0, revision - 1) }, b: { from: "now" }, tolerance: "0.01", body: null };
}

/** The command's params for a choice. */
function sideParams(c: DesignChoice, savedRevision: number): Record<string, unknown> {
  return c.from === "now" ? {} : c.from === "saved" ? { revision: savedRevision } : c.from === "revision" ? { revision: c.revision } : { file: c.asset };
}

/** inspect.compare_designs's params for the dialog's fields, or what is wrong with them. */
export function compareDesignsParams(d: CompareDesignsState, savedRevision: number): Record<string, unknown> | string {
  const tolerance = parseMm(d.tolerance);
  if (tolerance === null || tolerance < 0.001 || tolerance > 10) return "the tolerance must be a length from 0.001 to 10 mm";
  const [a, b] = [sideParams(d.a, savedRevision), sideParams(d.b, savedRevision)];
  if (JSON.stringify(a) === JSON.stringify(b)) return "both are the same design: choose another state or file for one of them";
  return { a, b, tolerance, evidence: true };
}

/** What a choice is called in the list of results. */
export function choiceLabel(c: DesignChoice): string {
  return c.from === "now" ? "the design now" : c.from === "saved" ? "the design as last saved" : c.from === "revision" ? (c.revision ? `the design at revision ${c.revision}` : "the empty design") : c.name;
}

/** Asks for a design file and puts it in for the comparison: the choice it makes, or null when none was picked. The
 *  dialog lets the asset go again (dropChoice). */
export async function pickDesign(): Promise<DesignChoice | null> {
  const s = useStore.getState(), design = s.designs, gen = s.dialogGen;
  // The dialog may be closed, or another one opened, while the picker is open: that one gets no message of this file.
  const say = (error: string) => void (useStore.getState().dialogGen === gen && s.setDialogError(error));
  try {
    const picked = await pickFile(DESIGN_FILES);
    if (!picked) return null;
    const r = await s.addAsset(picked.bytes, design);
    if (r.ok && r.value.format === "nuocad") return { from: "file", name: picked.name, asset: r.value.asset };
    if (r.ok) await s.dropAsset(r.value.asset);
    say(r.ok ? `${picked.name} is not a NuoCAD design` : `${picked.name}: ${r.error.what.replace(/^asset\.add: /, "")}`);
  } catch (e) {
    say(`the file could not be read: ${errorText(e)}`);
  }
  return null;
}

/** Lets a file go that was put in for the comparison. */
export function dropChoice(c: DesignChoice): void {
  if (c.from === "file") void useStore.getState().dropAsset(c.asset);
}

/** The history's entries as the dialog offers them, the latest first: the design as it was after each. */
export function historyOptions(entries: readonly HistoryLine[]): (readonly [string, string])[] {
  const made = new Map(entries.flatMap((e) => (e.kind === "op" ? [[e.stepId, commandLabel(e.command)] as const] : [])));
  const label = (e: HistoryLine) => {
    switch (e.kind) {
      case "op": return commandLabel(e.command);
      case "amend": return `Edit ${made.get(e.stepId) ?? "a step"}`;
      case "retract": return `Delete ${made.get(e.stepId) ?? "a step"}`;
      case "resolution": return "Resolve a conflict";
      case "head": return e.from !== undefined ? commandLabel(REVERT_COMMAND) : "Undo or redo";
      case "requirement": return "Requirement";
    }
  };
  return [...[...entries].reverse().map((e) => [String(e.revision), `${e.revision} · ${label(e)}: ${e.intent}`.slice(0, 80)] as const), ["0", "0 · The empty design"] as const];
}

export interface DesignRow {
  readonly label: string;
  readonly value: string;
  readonly help: string;
  /** The row of the result it lists (rowKey), to be shown alone. */
  readonly body?: string;
}
export interface DesignGroup {
  readonly label: string;
  readonly severity: "normal" | "error" | "success" | "warning";
  readonly rows: readonly DesignRow[];
}

type Body = CompareDesignsResult["bodies"][number];
type Steps = NonNullable<CompareDesignsResult["steps"]>;

/** Which row of the result a body is: a removed body and an added one may have the same name. */
const rowKey = (x: Body) => `${x.change} ${x.body}`;
const mm3 = (v: number | null) => (v === null ? "no volume" : `${Number(v.toFixed(1))} mm³`);
const commandLabel = (id: string) => BY_ID.get(id)?.label ?? id;

function bodyRow(x: Body, steps: Steps | null): DesignRow {
  const by = new Map([...(steps?.added ?? []), ...(steps?.removed ?? []), ...(steps?.changed ?? [])].map((s) => [s.step, s]));
  const why = x.steps.flatMap((s) => (by.has(s) ? [`${commandLabel(by.get(s)!.command)}: ${by.get(s)!.intent}`] : []));
  const notes = [
    ...(x.matched_by === "shape" ? ["taken for one body by its shape"] : x.matched_by === "name" ? ["taken for one body by its name"] : []),
    ...(x.moved ? ["its component moved"] : []),
    ...(x.from.length ? [`made from ${x.from.join(", ")}`] : []),
    ...(x.removed_by ? [`used up by ${commandLabel(x.removed_by.command)}${x.into.length ? `, now in ${x.into.join(", ")}` : ""}`] : x.into.length ? [`part of ${x.into.join(", ")}, which is not split`] : []),
    ...(x.deviation_mm !== null && x.change === "changed" ? [`surfaces up to ${Number(x.deviation_mm.toPrecision(4))} mm apart`] : []),
    ...(why.length ? ["", ...why.slice(0, 8), ...(why.length > 8 ? [`and ${why.length - 8} more steps`] : [])] : []),
  ];
  const value = x.change === "added" ? mm3(x.volume_b) : x.change === "removed" ? mm3(x.volume_a) : `${mm3(x.volume_a)} → ${mm3(x.volume_b)}`;
  return { label: x.body, value, help: [...notes, "", "click to show it alone in the view"].join("\n").trim(), body: rowKey(x) };
}

const paramText = (v: string | null) => (v === null ? "not set" : v.length > 40 ? `${v.slice(0, 40)}…` : v);
const stepRow = (s: Steps["added"][number]): DesignRow => ({ label: `${commandLabel(s.command)}${s.name ? ` ${s.name}` : ""}`, value: "", help: s.intent });

/** The result as the dialog lists it: the bodies by what became of them, the steps that differ, then the notes. */
export function designGroups(r: CompareDesignsResult): DesignGroup[] {
  const of = (change: Body["change"]) => r.bodies.filter((b) => b.change === change).map((b) => bodyRow(b, r.steps));
  const groups: DesignGroup[] = [
    { label: "Added", severity: "success", rows: of("added") },
    { label: "Removed", severity: "error", rows: of("removed") },
    { label: "Changed", severity: "normal", rows: of("changed") },
    { label: "Not compared", severity: "warning", rows: of("not_compared") },
  ];
  if (r.steps) {
    groups.push(
      { label: "Steps added", severity: "normal", rows: r.steps.added.map(stepRow) },
      { label: "Steps removed", severity: "normal", rows: r.steps.removed.map(stepRow) },
      {
        label: "Steps changed",
        severity: "normal",
        rows: r.steps.changed.map((s) => ({
          ...stepRow(s),
          value: s.params.length === 1 ? `${s.params[0]!.key} ${paramText(s.params[0]!.a)} → ${paramText(s.params[0]!.b)}` : s.params.length ? `${s.params.length} values` : "reference",
          help: [s.intent, ...s.params.map((p) => `${p.key}: ${paramText(p.a)} → ${paramText(p.b)}`)].join("\n"),
        })),
      },
    );
    if (r.steps.unlisted) groups.push({ label: `${r.steps.unlisted} more steps not listed`, severity: "warning", rows: [{ label: "", value: "", help: "" }] });
  }
  groups.push({ label: "Notes", severity: "warning", rows: r.warnings.map((w) => ({ label: w, value: "", help: w })) });
  return groups.filter((g) => g.rows.length);
}

/** What the view draws for a result: each surface that only one design has, or those of one row of it alone (DesignRow.body). */
export function designsOverlay(r: CompareDesignsResult, revision: number, body: string | null): Overlay {
  const row = body === null ? undefined : r.bodies.find((b) => rowKey(b) === body);
  const shown = (r.pieces ?? []).filter((p) => !row || (p.side === "a" ? row.name_a : row.name_b) === p.body);
  return { revision, meshes: shown.map((p) => ({ ...p.mesh, tone: p.side === "a" ? ("error" as const) : ("success" as const) })), gaps: [] };
}

/** Runs the dialog's comparison; answers the result, or why there is none. */
export async function runCompareDesigns(d: CompareDesignsState): Promise<{ result: CompareDesignsResult; revision: number } | { error: string }> {
  const s = useStore.getState(), params = compareDesignsParams(d, s.doc.savedRevision);
  if (typeof params === "string") return { error: params };
  const r = await s.read("inspect.compare_designs", params);
  if (!r.ok) return { error: r.error.what.replace(/^inspect\.compare_designs: /, "") };
  return { result: r.value as CompareDesignsResult, revision: r.revision ?? s.snapshot?.state.revision ?? 0 };
}
