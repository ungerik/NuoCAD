// Change Parameters (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 50; upstream
// crates/ui-egui/src/params_dialog.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): a window over the core's parameters.* commands. It lists parameters.list's rows (name,
// expression, unit, value, comment, favourite), and each change goes to the design as it is made, as upstream's default
// "Apply each change as you leave its field": Enter or leaving a field applies it (one parameters.change: an expression,
// a rename as new_name, a comment), the star favours a row, Delete deletes one, and the add row adds one
// (parameters.add). A refusal (a name in use, an expression that does not evaluate, a parameter something still uses)
// stays in the window's error row, with the field as typed, until a field changes, as Design Properties does. Import
// reads pasted CSV or JSON (parameters.import, all or none); Export writes CSV or JSON into the same text box.
//
// Not here (kept modest; upstream's window is far larger): the Named / Dimensions / Key parameters views, groups (the
// rows list in their order; parameters.group.* stay calls), sorting and filtering, the held changes waiting for Apply,
// Cancel putting back what was applied live (each change here is a step of its own, which Undo takes back), sliders, the
// graph, and completion under the expression boxes.

import type { ParameterRow } from "../ops/parameters";
import { useStore } from "./store";

/** A user parameter's unit as the add row offers it: from its expression (the core infers it: a length in mm, an angle in
 *  degrees, unitless when it reads parameters), or one NuoCAD keeps a parameter in. */
export const UNIT_CHOICES: readonly { readonly unit: string | null; readonly label: string }[] = [
  { unit: null, label: "from the expression" },
  { unit: "mm", label: "mm" },
  { unit: "deg", label: "deg" },
  { unit: "", label: "no unit" },
  { unit: "text", label: "text" },
];

/** Upstream's hint (en.json manage.parameters_hint). */
export const PARAMETERS_HINT = "Edit expressions and units. Changes apply on Enter or when leaving a field.";

/** What a row's editable fields hold while they are being typed in (only the fields typed in). */
export interface RowEdit {
  readonly name?: string;
  readonly expression?: string;
  readonly comment?: string;
}

/** What is typed in row `name`: an own key only, so a parameter named `constructor` doesn't read Object.prototype's. */
export function editOf(edits: Readonly<Record<string, RowEdit>>, name: string): RowEdit | undefined {
  return Object.hasOwn(edits, name) ? edits[name] : undefined;
}

/** The add row's fields. */
export interface NewParameter {
  readonly name: string;
  readonly expression: string;
  /** null: from the expression (the call names no unit). */
  readonly unit: string | null;
  readonly comment: string;
}

/** The window's state (store `parameters`): the rows as parameters.list last answered, and what is being typed. */
export interface ParametersState {
  readonly kind: "parameters";
  readonly rows: readonly ParameterRow[];
  readonly cycles: readonly string[];
  /** The revision the rows were read at (an older answer never replaces a newer one). */
  readonly revision: number;
  /** Fields being typed in, by the row's parameter name. */
  readonly edits: Readonly<Record<string, RowEdit>>;
  readonly add: NewParameter;
  /** Import's pasted text, or what Export wrote. */
  readonly transfer: string;
}

export const NO_NEW_PARAMETER: NewParameter = { name: "", expression: "", unit: null, comment: "" };

export function newParametersWindow(): ParametersState {
  return { kind: "parameters", rows: [], cycles: [], revision: -1, edits: {}, add: NO_NEW_PARAMETER, transfer: "" };
}

/** Opens the window (Change Parameters) and reads the parameters; chosen again while it is open, it stays as it is. */
export async function openParameters(): Promise<void> {
  const s = useStore.getState();
  if (!s.parameters) s.openParameters(newParametersWindow());
  await refreshParameters();
}

/** Reads parameters.list again into the open window. Typing in progress stays. */
export async function refreshParameters(): Promise<void> {
  const s = useStore.getState();
  if (!s.parameters) return;
  const gen = s.parametersGen;
  const r = await s.read("parameters.list", {});
  const now = useStore.getState();
  if (!now.parameters || now.parametersGen !== gen) return;
  if (!r.ok) return now.setParametersError(r.error.what);
  const revision = r.revision ?? now.snapshot?.state.revision ?? 0;
  if (revision < now.parameters.revision) return;
  const v = r.value as { parameters: ParameterRow[]; cycles: string[] };
  // Edits of a row that is gone (deleted, renamed, undone) go with it.
  const names = new Set(v.parameters.map((p) => p.name));
  const edits = Object.fromEntries(Object.entries(now.parameters.edits).filter(([n]) => names.has(n)));
  now.patchParameters({ rows: v.parameters, cycles: v.cycles, revision, edits }, true);
}

// The design changing under the open window (an undo, a feature's definition, another client) lists it again.
useStore.subscribe((s, prev) => {
  if (s.parameters && s.snapshot?.state.revision !== prev.snapshot?.state.revision) void refreshParameters();
});

/** The open window (asserted). */
function windowState(): ParametersState {
  const d = useStore.getState().parameters;
  if (!d) throw new Error("the Parameters window is not open");
  return d;
}

/** A refusal's reason without the command's name in front (`parameters.delete: …`). */
export function reason(what: string): string {
  return what.replace(/^parameters(\.[a-z_]+)+: /, "");
}

/** Runs one parameters.* command as a step; a refusal goes to the window's error row. True when it landed. */
async function run(id: string, params: Record<string, unknown>, intent: string): Promise<boolean> {
  const s = useStore.getState();
  const gen = s.parametersGen;
  const r = await s.mutate({ op: "execute", id, params }, intent);
  const now = useStore.getState();
  if (now.parametersGen !== gen) return r.ok;
  if (!r.ok) {
    now.setParametersError(reason(r.error.what));
    return false;
  }
  await refreshParameters();
  return true;
}

/** Typing in row `name`'s field. */
export function editRow(name: string, field: keyof RowEdit, text: string): void {
  const d = windowState();
  useStore.getState().patchParameters({ edits: { ...d.edits, [name]: { ...editOf(d.edits, name), [field]: text } } });
}

/** The fields of row `name` that differ from the design, as parameters.change takes them (a rename as new_name). */
export function rowChanges(row: ParameterRow, edit: RowEdit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!edit) return out;
  // A text parameter's text goes as typed (its spaces are its own); an expression goes trimmed.
  const expression = edit.expression === undefined ? undefined : row.unit === "text" ? edit.expression : edit.expression.trim();
  if (expression !== undefined && expression !== row.expression) out["expression"] = expression;
  if (edit.name !== undefined && edit.name.trim() !== row.name) out["new_name"] = edit.name.trim();
  if (edit.comment !== undefined && edit.comment !== row.comment) out["comment"] = edit.comment;
  return out;
}

/** Enter in, or leaving, a field of row `name`: what was typed in it goes to the design as one parameters.change (one
 *  step); nothing typed, nothing goes. A refusal keeps the text and says why. */
export async function applyRow(name: string): Promise<boolean> {
  const d = windowState();
  const row = d.rows.find((r) => r.name === name);
  if (!row) return false;
  const changes = rowChanges(row, editOf(d.edits, name));
  if (!Object.keys(changes).length) {
    // Nothing differs: the typing is done.
    if (editOf(d.edits, name)) useStore.getState().patchParameters({ edits: withoutRow(d.edits, name) }, true);
    return true;
  }
  if (changes["expression"] === "" && row.unit !== "text") return (useStore.getState().setParametersError(`${name} needs an expression`), false);
  const landed = await run("parameters.change", { name, ...changes }, changes["new_name"] ? `rename parameter ${name} to ${changes["new_name"]}` : `change parameter ${name}`);
  if (landed) {
    const now = useStore.getState().parameters;
    if (now) useStore.getState().patchParameters({ edits: withoutRow(now.edits, name) }, true);
  }
  return landed;
}

function withoutRow(edits: Readonly<Record<string, RowEdit>>, name: string): Record<string, RowEdit> {
  const { [name]: _, ...rest } = edits;
  return rest;
}

/** Esc in a row's field: its typing is dropped (the window stays). */
export function dropRowEdit(name: string): void {
  const d = windowState();
  useStore.getState().patchParameters({ edits: withoutRow(d.edits, name) });
}

/** The add row's fields. */
export function editNew(patch: Partial<NewParameter>): void {
  const d = windowState();
  useStore.getState().patchParameters({ add: { ...d.add, ...patch } });
}

/** Add: the add row's parameter as parameters.add (one step); the row clears once it lands. */
export async function addParameter(): Promise<boolean> {
  const { add } = windowState();
  const name = add.name.trim();
  // Upstream's words (en.json parameters.grid_name_required, parameters.grid_new_needs).
  if (!name) return (useStore.getState().setParametersError("A parameter needs a name"), false);
  if (!add.expression.trim() && add.unit !== "text") return (useStore.getState().setParametersError("A new parameter needs a name and an expression"), false);
  const params: Record<string, unknown> = { name, expression: add.unit === "text" ? add.expression : add.expression.trim() };
  if (add.unit !== null) params["unit"] = add.unit;
  if (add.comment) params["comment"] = add.comment;
  const landed = await run("parameters.add", params, `add parameter ${name}`);
  if (landed) useStore.getState().patchParameters({ add: NO_NEW_PARAMETER }, true);
  return landed;
}

/** Delete: parameters.delete; one something still uses is refused, the reason naming its users. */
export function deleteParameter(name: string): Promise<boolean> {
  return run("parameters.delete", { name }, `delete parameter ${name}`);
}

/** The star: parameters.favorite, on or off. */
export function toggleFavorite(name: string): Promise<boolean> {
  const row = windowState().rows.find((r) => r.name === name);
  return run("parameters.favorite", { name, favorite: !row?.favorite }, `${row?.favorite ? "unfavourite" : "favourite"} parameter ${name}`);
}

/** The import/export box's text. */
export function editTransfer(text: string): void {
  useStore.getState().patchParameters({ transfer: text });
}

/** Import: the pasted CSV or JSON as parameters.import (all or none, one step). */
export async function importParameters(): Promise<boolean> {
  const text = windowState().transfer;
  if (!text.trim()) return (useStore.getState().setParametersError("Paste CSV or JSON to import: updates existing parameters, adds new ones"), false);
  const landed = await run("parameters.import", { text }, "import parameters");
  if (landed) useStore.getState().patchParameters({ transfer: "" }, true);
  return landed;
}

/** Export: the user parameters as CSV or JSON (parameters.export) into the text box, to copy. */
export async function exportParameters(format: "csv" | "json"): Promise<void> {
  const s = useStore.getState();
  const r = await s.read("parameters.export", { format });
  if (!useStore.getState().parameters) return;
  if (!r.ok) return useStore.getState().setParametersError(reason(r.error.what));
  useStore.getState().patchParameters({ transfer: (r.value as { text: string }).text });
}

/** A row's value as the window shows it: a text's words, a number in its own unit, or its error. */
export function shownValue(row: ParameterRow): string {
  if (row.error) return row.error;
  if (row.text !== undefined) return row.text;
  const v = row.display_value ?? row.value;
  if (v === null) return "";
  const n = Number(v.toFixed(6));
  return row.unit && row.unit !== "text" ? `${n} ${row.unit}` : String(n);
}
