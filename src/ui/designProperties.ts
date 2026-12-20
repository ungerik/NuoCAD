// File › Design Properties… (upstream crates/ui-egui/src/design_properties.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223,
// MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the design's project, part number, revision,
// author, organization, description, material, finish (with common finishes to pick from) and licence, and a read-only
// list of the data other tools keep in the design. OK applies every changed field through one document.metadata.set (one
// step, one undo); Cancel changes nothing; a refusal stays in the error row until a field changes, and the window stays.
// As upstream's, it is a window of its own beside the command dialog: starting a command keeps what was typed in it.
// Also save as STL, 3MF and STEP (upstream also_save_rows, b01cd9515700): one checkbox each, for this design only, off
// until ticked; OK saves them in the design (`also_export`) with the other properties, and every later Save also writes
// those formats beside the design file (src/ui/alsoExport.ts). Not here: upstream's saved-model compression row
// (cache_level is not ported) and its "not text" caption (a NuoCAD design holds only text under its own keys: every step
// was checked when it landed).

import { ALSO_EXPORT, ALSO_EXPORT_FORMATS, alsoExportOf, DESIGN_KEYS, others, type AlsoExportFormat, type Metadata } from "../ops/metadata";
import { useStore } from "./store";
import { askFolderAgain } from "./alsoExport";

/** The window's fields (store `properties`): each property's text when the dialog opened and as edited, in
 *  DESIGN_KEYS' order. The properties themselves live in the design. */
export interface DesignPropertiesState {
  readonly kind: "designProperties";
  readonly opened: readonly string[];
  readonly fields: readonly string[];
  /** Also save as: the formats ticked when the dialog opened and as ticked now, in ALSO_EXPORT_FORMATS' order. */
  readonly alsoOpened: readonly AlsoExportFormat[];
  readonly also: readonly AlsoExportFormat[];
}

/** The Also save as row's label: what the applied record and the replay card call it. */
export const ALSO_SAVE_LABEL = "Also save as";
/** Each checkbox's label and tip (upstream ui.design_properties.also_save_*). */
export const ALSO_SAVE_LABELS: Readonly<Record<AlsoExportFormat, string>> = { stl: "Also save as STL", "3mf": "Also save as 3MF", step: "Also save as STEP" };
export const ALSO_SAVE_TIP =
  "For this design only: every time you save it to its file, also export the whole design in this format to the same folder with the same name (Bracket.nuocad also writes Bracket.stl, Bracket.3mf or Bracket.step). A file already there with that name is replaced. In the browser, the first Save asks for the design's folder; nothing is written while the design has no file.";

/** Longest preview of another tool's value in the list (upstream PREVIEW_CHARS). */
export const PREVIEW_CHARS = 80;

/** The dialog on the design's properties as they are now (upstream DesignProperties::new). */
export function newDesignPropertiesDialog(m: Metadata = useStore.getState().snapshot?.state.metadata ?? {}): DesignPropertiesState {
  const opened = DESIGN_KEYS.map((k) => (typeof m[k.name] === "string" ? (m[k.name] as string) : ""));
  const also = alsoExportOf(m);
  return { kind: "designProperties", opened, fields: opened, alsoOpened: also, also };
}

/** The fields that differ from what the dialog opened with, as document.metadata.set's `values` takes them (empty text
 *  removes the key; upstream changes()). */
export function propertyChanges(d: Pick<DesignPropertiesState, "opened" | "fields">): Record<string, string> {
  return Object.fromEntries(DESIGN_KEYS.flatMap((k, i) => (d.opened[i] !== d.fields[i] ? [[k.name, d.fields[i] ?? ""]] : [])));
}

/** The Also save as formats OK sets, or null when they are as the dialog opened with ([]: none, which removes the key). */
export function alsoExportChange(d: Pick<DesignPropertiesState, "alsoOpened" | "also">): AlsoExportFormat[] | null {
  const now = ALSO_EXPORT_FORMATS.filter((f) => d.also.includes(f));
  return now.join() === ALSO_EXPORT_FORMATS.filter((f) => d.alsoOpened.includes(f)).join() ? null : now;
}

/** The dialog with format `f` ticked or not. */
export function withAlso(d: DesignPropertiesState, f: AlsoExportFormat, on: boolean): Pick<DesignPropertiesState, "also"> {
  return { also: ALSO_EXPORT_FORMATS.filter((x) => (x === f ? on : d.also.includes(x))) };
}

/** What OK applies, as the session track's record of it (each changed property's text; Also save as as its formats, "stl,
 *  step", empty when none). */
export function appliedRecord(d: DesignPropertiesState): Record<string, string> {
  const also = alsoExportChange(d);
  return { ...propertyChanges(d), ...(also ? { [ALSO_EXPORT]: also.join(", ") } : {}) };
}

/** The dialog's fields with field `i` set to `text`. */
export function withField(d: DesignPropertiesState, i: number, text: string): Pick<DesignPropertiesState, "fields"> {
  return { fields: d.fields.map((f, k) => (k === i ? text : f)) };
}

/** A short one-line view of a value another tool keeps (upstream preview). */
export function preview(v: unknown): string {
  const text = JSON.stringify(v) ?? "";
  const chars = [...text];
  return chars.length <= PREVIEW_CHARS ? text : `${chars.slice(0, PREVIEW_CHARS).join("")}…`;
}

/** Other tools' data in the design, each key with its preview, in the design's (sorted) order. */
export function otherTools(m: Metadata): [string, string][] {
  return others(m).map(([k, v]) => [k, preview(v)]);
}

/** The changed properties whose text in the design is no longer what the window opened with (an undo, or another client
 *  of the runtime, changed them since), by label: OK would overwrite that newer text. A field typed to the design's new
 *  text overwrites nothing. */
export function staleFields(d: Pick<DesignPropertiesState, "opened" | "fields"> & Partial<Pick<DesignPropertiesState, "alsoOpened" | "also">>, m: Metadata): string[] {
  const fresh = newDesignPropertiesDialog(m);
  const now = fresh.opened;
  const stale = DESIGN_KEYS.flatMap((k, i) => (d.opened[i] !== d.fields[i] && now[i] !== d.opened[i] && now[i] !== d.fields[i] ? [k.label] : []));
  // Also save as, the same way: changed here, changed in the design, and not to what was ticked here.
  if (d.alsoOpened && d.also) {
    const key = (x: readonly string[]) => [...x].sort().join();
    if (key(d.also) !== key(d.alsoOpened) && key(fresh.also) !== key(d.alsoOpened) && key(fresh.also) !== key(d.also)) stale.push(ALSO_SAVE_LABEL);
  }
  return stale;
}

/** OK (upstream apply): every changed field through one document.metadata.set, then the window closes; nothing changed
 *  closes it at once. A refusal stays in the error row, with the window open, until a field changes. NuoCAD's addition:
 *  a changed field whose property changed in the design since the window opened is refused, not overwritten (upstream's
 *  window has one editor; NuoCAD's runtime may have others, and an undo can land while the window is open). */
export async function applyDesignProperties(d: DesignPropertiesState): Promise<void> {
  const s = useStore.getState();
  const also = alsoExportChange(d);
  const values: Record<string, unknown> = { ...propertyChanges(d), ...(also ? { [ALSO_EXPORT]: also.length ? also : null } : {}) };
  const gen = s.propertiesGen;
  if (!Object.keys(values).length) return s.openProperties(null);
  const stale = staleFields(d, s.snapshot?.state.metadata ?? {});
  if (stale.length) return s.setPropertiesError(`${stale.join(", ")} changed in the design since this window opened: Cancel and open Design Properties again to see the new text`);
  const r = await s.mutate({ op: "execute", id: "document.metadata.set", params: { values } }, `design properties: ${Object.keys(values).join(", ")}`);
  // Close this opening only: the window may have been closed and opened again while the change was in flight.
  if (useStore.getState().propertiesGen !== gen) return;
  // A call whose values the design already held lands no step (an empty feature): nothing was applied.
  // Ticking a format asks for the design's folder again at the next Save, if it was declined before.
  if (r.ok && also?.length) askFolderAgain();
  if (r.ok) useStore.getState().openProperties(null, r.result.feature ? appliedRecord(d) : undefined);
  else useStore.getState().setPropertiesError(r.error.what.replace(/^document\.metadata\.set: /, ""));
}
