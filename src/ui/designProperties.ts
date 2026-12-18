// File › Design Properties… (upstream crates/ui-egui/src/design_properties.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223,
// MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the design's project, part number, revision,
// author, organization, description, material, finish (with common finishes to pick from) and licence, and a read-only
// list of the data other tools keep in the design. OK applies every changed field through one document.metadata.set (one
// step, one undo); Cancel changes nothing; a refusal stays in the error row until a field changes, and the window stays.
// As upstream's, it is a window of its own beside the command dialog: starting a command keeps what was typed in it.
// Not here: upstream's saved-model compression and Also save as rows (cache_level and also_export are not ported) and its
// "not text" caption (a NuoCAD design holds only text under its own keys: every step was checked when it landed).

import { DESIGN_KEYS, others, type Metadata } from "../ops/metadata";
import { useStore } from "./store";

/** The window's fields (store `properties`): each property's text when the dialog opened and as edited, in
 *  DESIGN_KEYS' order. The properties themselves live in the design. */
export interface DesignPropertiesState {
  readonly kind: "designProperties";
  readonly opened: readonly string[];
  readonly fields: readonly string[];
}

/** Longest preview of another tool's value in the list (upstream PREVIEW_CHARS). */
export const PREVIEW_CHARS = 80;

/** The dialog on the design's properties as they are now (upstream DesignProperties::new). */
export function newDesignPropertiesDialog(m: Metadata = useStore.getState().snapshot?.state.metadata ?? {}): DesignPropertiesState {
  const opened = DESIGN_KEYS.map((k) => (typeof m[k.name] === "string" ? (m[k.name] as string) : ""));
  return { kind: "designProperties", opened, fields: opened };
}

/** The fields that differ from what the dialog opened with, as document.metadata.set's `values` takes them (empty text
 *  removes the key; upstream changes()). */
export function propertyChanges(d: Pick<DesignPropertiesState, "opened" | "fields">): Record<string, string> {
  return Object.fromEntries(DESIGN_KEYS.flatMap((k, i) => (d.opened[i] !== d.fields[i] ? [[k.name, d.fields[i] ?? ""]] : [])));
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
export function staleFields(d: Pick<DesignPropertiesState, "opened" | "fields">, m: Metadata): string[] {
  const now = newDesignPropertiesDialog(m).opened;
  return DESIGN_KEYS.flatMap((k, i) => (d.opened[i] !== d.fields[i] && now[i] !== d.opened[i] && now[i] !== d.fields[i] ? [k.label] : []));
}

/** OK (upstream apply): every changed field through one document.metadata.set, then the window closes; nothing changed
 *  closes it at once. A refusal stays in the error row, with the window open, until a field changes. NuoCAD's addition:
 *  a changed field whose property changed in the design since the window opened is refused, not overwritten (upstream's
 *  window has one editor; NuoCAD's runtime may have others, and an undo can land while the window is open). */
export async function applyDesignProperties(d: DesignPropertiesState): Promise<void> {
  const s = useStore.getState();
  const values = propertyChanges(d);
  const gen = s.propertiesGen;
  if (!Object.keys(values).length) return s.openProperties(null);
  const stale = staleFields(d, s.snapshot?.state.metadata ?? {});
  if (stale.length) return s.setPropertiesError(`${stale.join(", ")} changed in the design since this window opened: Cancel and open Design Properties again to see the new text`);
  const r = await s.mutate({ op: "execute", id: "document.metadata.set", params: { values } }, `design properties: ${Object.keys(values).join(", ")}`);
  // Close this opening only: the window may have been closed and opened again while the change was in flight.
  if (useStore.getState().propertiesGen !== gen) return;
  // A call whose values the design already held lands no step (an empty feature): nothing was applied.
  if (r.ok) useStore.getState().openProperties(null, r.result.feature ? values : undefined);
  else useStore.getState().setPropertiesError(r.error.what.replace(/^document\.metadata\.set: /, ""));
}
