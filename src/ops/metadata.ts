// Adapted from solidcraft crates/doc/src/metadata.rs and crates/engine/src/cmd/metadata.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Design properties (upstream #1015): the design's `metadata` object, and a component's (step L5). NuoCAD reads a few well-known, unprefixed text keys
// from it (project, part number, revision, author, organization, description, material, finish, license), listed once in
// DESIGN_KEYS with their labels. Another tool keeps its data under one reverse-DNS key (`com.example.tool`), holding an
// object, which NuoCAD keeps as it is and never exports. document.metadata reads the object; document.metadata.set and
// document.metadata.remove change it. cadops.ts checks a call here and appends it as a step; replay.ts runs the same
// change here on every replay (applyMetadataStep), so the properties are whatever the steps on the path leave, saved with
// the log, undone and redone with it. A property step builds no geometry.
//
// Where NuoCAD differs from upstream (each also in the CHANGELOG and the port ledger's notes):
// - The properties are steps of the log, not a field of the document: one call is one entry (one undo step), as upstream's
//   one undo step; a call that changes nothing appends nothing, as upstream's leaves the undo stack alone. A step records
//   only the keys it changed, as the values they take (empty text as null): `{values}` for set, `{keys}` for remove.
// - A design refuses the part-only keys (bom_type, bom_quantity, virtual), naming component.metadata.set; both refuse
//   part_number_expression (it follows the design's parameters), and a design cache_level (how hard a save compresses),
//   with what NuoCAD lacks for them: parameters and a choice of compression are not ported. A component refuses the
//   design-only keys (cache_level, also_export). also_export (Also save as) is upstream's: a list of stl, 3mf and step,
//   saved lower case in that order; the saves that follow it are src/project/alsoExport.ts's. A component's part
//   properties (component.metadata.set, partprops.ts) are checked here too (checkValue's `owner`), as upstream's
//   Metadata::set is told whose they are.
// - The limits on the whole object (MAX_KEYS, MAX_TOTAL_BYTES) are checked when a call lands, not on replay: a step that a
//   retract of an earlier one leaves past them still applies. A property step has no row in the timeline, so a step
//   failing there would block every export with nothing the person could amend or delete; what it holds is in the log
//   already, so the size stays bounded by what the calls wrote.
// - A text property has no length limit of its own (upstream: 4096 bytes), so the license can hold a whole licence text;
//   the whole object's MAX_TOTAL_BYTES still bounds it (owner, 2026-12-17).
// - `values` given with `value` is refused (upstream ignores the `value`); an amend of a property step is refused (change
//   the properties with another call, or undo the step), and so is one in a file; the change report's `metadata` names
//   the keys that differ, where upstream's results carry `changed` and `removed`.
// - A call's result is checked against the limits once (withValues; upstream checks after each key). Another tool's value
//   must be plain JSON, compared whatever its objects' key order; a key to remove is at most MAX_KEY_BYTES.

import type { ErrorBase } from "./errors.js";
import { canonical, isRecord } from "../util/json.js";

export const PROJECT = "project";
export const PART_NUMBER = "part_number";
export const REVISION = "revision";
export const AUTHOR = "author";
export const ORGANIZATION = "organization";
export const DESCRIPTION = "description";
/** What the part is made of as it is ordered ("5052-H32, 0.090 in"): it names, it does not weigh. */
export const MATERIAL = "material";
/** The part's finish, free text: the coating or surface treatment with its colour, grade or gloss ("zinc plate, clear"). */
export const FINISH = "finish";
export const LICENSE = "license";

/** NuoCAD's own design properties, in the order the Design Properties window shows them, each with its label (upstream
 *  KEYS, `ui.design_properties.*` in English). A new key is one row here. */
export const DESIGN_KEYS: readonly { readonly name: string; readonly label: string }[] = [
  { name: PROJECT, label: "Project" },
  { name: PART_NUMBER, label: "Part number" },
  { name: REVISION, label: "Revision" },
  { name: AUTHOR, label: "Author" },
  { name: ORGANIZATION, label: "Organization" },
  { name: DESCRIPTION, label: "Description" },
  { name: MATERIAL, label: "Material" },
  { name: FINISH, label: "Finish" },
  { name: LICENSE, label: "License" },
];

/** A component's bill of materials type (one of BOM_TYPES): a part property of a component only (upstream BOM_TYPE). */
export const BOM_TYPE = "bom_type";
/** What one placement of a component means in a bill of materials: a number of pieces or a length (upstream BOM_QUANTITY;
 *  partprops.ts evaluates it). Without it a placement is one piece. */
export const BOM_QUANTITY = "bom_quantity";
/** A component with no geometry (grease, paint, a label), listed in a bill of materials with its quantity (upstream
 *  VIRTUAL): it holds `true`. */
export const VIRTUAL = "virtual";
/** Upstream's part properties only a component holds (PART_ONLY): component.metadata.set takes them, a design refuses
 *  them. */
export const PART_ONLY = [BOM_TYPE, BOM_QUANTITY, VIRTUAL] as const;
/** The keys a bill of materials lists for each part, in the order of its columns (upstream BOM_KEYS): component.metadata
 *  returns each, component.metadata.set takes each as a parameter of its own. */
export const BOM_KEYS = [PART_NUMBER, DESCRIPTION, REVISION] as const;
/** The bill of materials types (upstream BomType::ALL, by the words commands use). */
export const BOM_TYPES = ["normal", "phantom", "reference", "purchased", "inseparable"] as const;
export type BomType = (typeof BOM_TYPES)[number];
/** Whose metadata a change is to: the design's (document.metadata.set) or a component's (component.metadata.set). */
export type Owner = "design" | "component";
/** Upstream's design-only keys and the part number expression, with what NuoCAD lacks for them (refused, not kept: a key
 *  nothing reads would look like a setting that works). */
export const NOT_PORTED_KEYS: Readonly<Record<string, string>> = {
  part_number_expression: "a part number built from the design's parameters, which NuoCAD does not build part numbers from yet",
  cache_level: "how hard a save compresses the saved model; NuoCAD's saves have no compression level to choose",
};

/** The files every save of the design also writes beside it (Also save as STL, 3MF or STEP; upstream ALSO_EXPORT): a list
 *  of ALSO_EXPORT_FORMATS, each once, in that order. Without it (or with an empty list) a save writes only the design. A
 *  save that names its own `also_export` (the MCP server's file.save) wins. */
export const ALSO_EXPORT = "also_export";
/** The formats ALSO_EXPORT takes, in the order a save writes them (upstream ALSO_EXPORT_FORMATS). */
export const ALSO_EXPORT_FORMATS = ["stl", "3mf", "step"] as const;
export type AlsoExportFormat = (typeof ALSO_EXPORT_FORMATS)[number];

/** A list of also-export formats as upstream reads one: each a word of ALSO_EXPORT_FORMATS in any ASCII case, kept once,
 *  in ALSO_EXPORT_FORMATS' order; or null when the list is not one (`list` is not an array, or holds another word). */
export function alsoExportFormats(list: unknown): AlsoExportFormat[] | null {
  if (!Array.isArray(list)) return null;
  const asked: string[] = [];
  for (const item of list) {
    const word = typeof item === "string" ? item.toLowerCase() : null;
    if (word === null || !(ALSO_EXPORT_FORMATS as readonly string[]).includes(word)) return null;
    asked.push(word);
  }
  return ALSO_EXPORT_FORMATS.filter((f) => asked.includes(f));
}

/** The formats every save of the design also writes beside it (upstream Metadata::also_export): none when the key is
 *  missing or holds something else; a word this build does not know is skipped. */
export function alsoExportOf(m: Metadata): AlsoExportFormat[] {
  const list = m[ALSO_EXPORT];
  if (!Array.isArray(list)) return [];
  const asked = list.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase());
  return ALSO_EXPORT_FORMATS.filter((f) => asked.includes(f));
}

/** Upstream's common finishes (ui-egui finish_field.rs COMMON, English): the dialog offers them, nothing enforces them. */
export const COMMON_FINISHES: readonly string[] = ["Powder coat, matt", "Powder coat, gloss", "Zinc plate, clear", "Anodized, clear", "Anodized, black", "Passivated", "Brushed", "Mill finish"];

/** Longest key, in bytes. */
export const MAX_KEY_BYTES = 128;
/** Largest namespaced value, as compact JSON. */
export const MAX_VALUE_BYTES = 64 * 1024;
/** Deepest nesting of a namespaced value. */
export const MAX_VALUE_DEPTH = 32;
/** Most keys, and largest object as compact JSON, that a change may grow the metadata to. */
export const MAX_KEYS = 256;
export const MAX_TOTAL_BYTES = 256 * 1024;

/** A design's `metadata` object: its keys in sorted order (upstream's map is sorted), each value as saved. */
export type Metadata = Readonly<Record<string, unknown>>;

/** The commands that change the metadata, with the keys each call takes. */
export const METADATA_KEYS = {
  "document.metadata.set": ["key", "value", "values"],
  "document.metadata.remove": ["key", "keys"],
} as const;
export type MetadataCommand = keyof typeof METADATA_KEYS;

export function isMetadataCommand(id: string): id is MetadataCommand {
  return Object.hasOwn(METADATA_KEYS, id);
}

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
const jsonBytes = (v: unknown) => bytes(JSON.stringify(v));
/** The bytes `"key":value` takes in the object's compact JSON. */
const entryBytes = (k: string, v: unknown) => jsonBytes(k) + 1 + jsonBytes(v);
/** A JSON Pointer token for `key` (RFC 6901: `~` as `~0`, `/` as `~1`). */
const pointerToken = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
/** A plain object (a JSON object), not a Map, a Date or a class instance, which JSON would turn into something else. */
const isPlain = (v: unknown): v is Record<string, unknown> => isRecord(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** A key NuoCAD reads as a design property. */
export function isWellKnown(name: string): boolean {
  return DESIGN_KEYS.some((k) => k.name === name) || name === ALSO_EXPORT || (PART_ONLY as readonly string[]).includes(name) || Object.hasOwn(NOT_PORTED_KEYS, name);
}

/** A reverse-DNS key another tool keeps its data under: two or more dot-separated labels of ASCII letters, digits, `-`
 *  and `_` (`com.example.tool`, `org.printfarm`). */
export function isNamespaced(key: string): boolean {
  const labels = key.split(".");
  return bytes(key) <= MAX_KEY_BYTES && labels.length >= 2 && labels.every((l) => /^[A-Za-z0-9_-]+$/.test(l));
}

/** A control character as Rust's char::is_control reads it (Unicode Cc), but line breaks and tabs. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** Why `text` can't be a property (`what` names it), or null: no control characters but line breaks and tabs. Any
 *  length (NuoCAD: upstream's MAX_TEXT_BYTES, 4096, is dropped), within the whole object's MAX_TOTAL_BYTES. */
export function textError(what: string, text: string): string | null {
  if (CONTROL.test(text)) return `${what} has a control character`;
  return null;
}

/** How deep a JSON value nests (an object or a list counts one level, as upstream's depth), stopping past the limit; -1
 *  when it holds something JSON would change or drop (a Map, a Date, undefined, a number that is not finite). */
function depth(v: unknown): number {
  let deepest = 0;
  const stack: [unknown, number][] = [[v, 1]];
  while (stack.length) {
    const [x, d] = stack.pop()!;
    deepest = Math.max(deepest, d);
    if (d > MAX_VALUE_DEPTH) break;
    if (Array.isArray(x)) for (const y of x) stack.push([y, d + 1]);
    else if (isPlain(x)) for (const y of Object.values(x)) stack.push([y, d + 1]);
    else if (!(x === null || typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)))) return -1;
  }
  return deepest;
}

/** The names of NuoCAD's design properties, as refusals list them. */
export const KEY_LIST = DESIGN_KEYS.map((k) => k.name).join(", ");

/** The design-only keys (upstream DESIGN_ONLY): a component refuses them. */
const DESIGN_ONLY = ["cache_level", "also_export"];

/** Text a key takes (empty as null), or why not. */
function textValue(key: string, value: unknown): { readonly value: unknown } | { readonly error: string } {
  if (value === null || value === "") return { value: null };
  if (typeof value !== "string") return { error: `\`${key}\` takes text` };
  const bad = textError(`\`${key}\``, value);
  return bad ? { error: bad } : { value };
}

/** `value` as `key` may hold it in `owner`'s metadata (null: remove the key), or why it can't (upstream check). A
 *  component's bom_quantity is checked as text here; partprops.ts evaluates it. */
export function checkValue(key: string, value: unknown, owner: Owner = "design"): { readonly value: unknown } | { readonly error: string } {
  if (owner === "component") {
    if (key === BOM_TYPE) {
      const t = textValue(key, value);
      if ("error" in t || t.value === null) return t;
      if (!(BOM_TYPES as readonly string[]).includes(t.value as string)) return { error: `\`${BOM_TYPE}\` is one of ${BOM_TYPES.join(", ")}, not \`${[...(t.value as string)].slice(0, 64).join("")}\`` };
      return t;
    }
    if (key === VIRTUAL) {
      if (value === true) return { value: true };
      if (value === false || value === null) return { value: null };
      return { error: `\`${VIRTUAL}\` is true or false` };
    }
    if (key === BOM_QUANTITY) return textValue(key, value);
    if (DESIGN_ONLY.includes(key)) return { error: `\`${key}\` is a property of the design only (document.metadata.set)` };
  } else if ((PART_ONLY as readonly string[]).includes(key)) {
    return { error: `\`${key}\` is a component's part property: set it with component.metadata.set on the component` };
  }
  if (Object.hasOwn(NOT_PORTED_KEYS, key)) return { error: `\`${key}\` is ${NOT_PORTED_KEYS[key]}` };
  if (key === ALSO_EXPORT) {
    // Upstream's check: null or an empty list removes it, so saves write only the design again.
    if (value === null) return { value: null };
    const formats = alsoExportFormats(value);
    if (!formats) return { error: `\`${ALSO_EXPORT}\` is a list of formats: ${ALSO_EXPORT_FORMATS.join(", ")}` };
    return { value: formats.length ? formats : null };
  }
  if (DESIGN_KEYS.some((k) => k.name === key)) return textValue(key, value);
  if (isNamespaced(key)) {
    if (value === null) return { value: null };
    if (!isPlain(value)) return { error: `\`${key}\` must hold an object (a tool keeps its own data as an object under its reverse-DNS key)` };
    const deep = depth(value);
    if (deep < 0) return { error: `\`${key}\` must hold JSON: objects, lists, text, finite numbers, true, false and null` };
    if (deep > MAX_VALUE_DEPTH) return { error: `\`${key}\` is nested more than ${MAX_VALUE_DEPTH} levels deep` };
    if (jsonBytes(value) > MAX_VALUE_BYTES) return { error: `\`${key}\` is larger than ${MAX_VALUE_BYTES / 1024} KiB` };
    return { value };
  }
  const shown = [...key].slice(0, 64).join("");
  const what = owner === "design" ? `a design property: NuoCAD's are ${KEY_LIST}` : `a part property: NuoCAD's are ${KEY_LIST}, ${PART_ONLY.join(", ")}`;
  return { error: `\`${shown}\` is not ${what}; another tool's data goes under a reverse-DNS key such as \`com.example.tool\`` };
}

/** The metadata with its keys in sorted order, as upstream's map keeps them (and as replies and the log list them). */
export function sorted(m: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** `m` with each of `values` set (null removes the key), or why the result is past the limits: growing past them is
 *  refused, a metadata object already past them may still shrink (upstream Metadata::set). The call's result is checked
 *  once against what it started from (upstream checks after each key, so a call at the cap that adds a key sorting
 *  before the one it removes is refused there): the order of the keys does not matter, and a call costs one pass. */
export function withValues(m: Metadata, values: Readonly<Record<string, unknown>>, owner: Owner = "design"): { readonly next: Metadata } | { readonly error: string } {
  const next: Record<string, unknown> = { ...m };
  // The size changes by the entries the call touches (and a comma for each key it adds or removes): only a call that grows
  // the object reads the size it starts from.
  let grow = 0;
  for (const [k, v] of Object.entries(values)) {
    const had = Object.hasOwn(next, k);
    if (had) grow -= entryBytes(k, next[k]) + 1;
    if (v === null) delete next[k];
    else {
      next[k] = v;
      grow += entryBytes(k, v) + 1;
    }
  }
  const keys = { before: Object.keys(m).length, after: Object.keys(next).length };
  // Compact JSON of n ≥ 1 keys is its entries, n - 1 commas and the braces: counted here as an entry and a comma each, plus 1.
  const after = grow > 0 ? (keys.after ? (keys.before ? jsonBytes(m) - 1 : 0) + grow + 1 : 2) : 0;
  if ((keys.after > MAX_KEYS && keys.after > keys.before) || after > MAX_TOTAL_BYTES) {
    return { error: `${owner === "design" ? "design" : "part"} properties are limited to ${MAX_KEYS} keys and ${MAX_TOTAL_BYTES / 1024} KiB` };
  }
  return { next: sorted(next) };
}

/** A metadata refusal of `id`: BadParams at `pointer`, with upstream's reason. */
export function metadataRefused(id: string, pointer: string, reason: string, got?: unknown): ErrorBase {
  return { code: "BadParams", what: `${id}: ${reason}`, fix: "change the request (document.metadata lists the design's properties)", recovery: "fix the arguments and retry; nothing was changed", sideEffects: "none", context: { id, pointer, reason, ...(got !== undefined ? { got: typeof got === "string" ? [...got].slice(0, 64).join("") : got } : {}) } };
}

const given = (v: unknown) => v !== undefined;

/** The entries a document.metadata.set call names, each checked (key and value, or values: all or nothing), with their
 *  values as saved (empty text as null). What needs no document: the loader holds a step's params to it too. */
function setEntries(id: string, p: Readonly<Record<string, unknown>>): [string, unknown][] | ErrorBase {
  let entries: [string, unknown][];
  if (given(p["values"]) && !given(p["key"]) && !given(p["value"])) {
    const values = p["values"];
    if (!isRecord(values)) return metadataRefused(id, "/values", "give `key` and `value`, or `values`: {key: value, …}");
    if (Object.keys(values).length > MAX_KEYS) return metadataRefused(id, "/values", `\`values\` can hold at most ${MAX_KEYS} keys`);
    entries = Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  } else if (given(p["key"]) && !given(p["values"])) {
    if (typeof p["key"] !== "string") return metadataRefused(id, "/key", "`key` must be text", p["key"]);
    if (!given(p["value"])) return metadataRefused(id, "/value", "`value` is required (null removes the key)");
    entries = [[p["key"], p["value"]]];
  } else return metadataRefused(id, "/", "give `key` and `value`, or `values`: {key: value, …}");
  const out: [string, unknown][] = [];
  for (const [k, v] of entries) {
    const r = checkValue(k, v);
    if ("error" in r) return metadataRefused(id, given(p["values"]) ? `/values/${pointerToken(k)}` : "/value", r.error, k);
    out.push([k, r.value]);
  }
  return out;
}

/** The keys a document.metadata.remove call names (key, or keys: a list of at most MAX_KEYS), each once. */
function removeKeys(id: string, p: Readonly<Record<string, unknown>>): string[] | ErrorBase {
  if (given(p["keys"]) && !given(p["key"])) {
    const keys = p["keys"];
    if (!Array.isArray(keys) || keys.length > MAX_KEYS) return metadataRefused(id, "/keys", `give \`key\`, or \`keys\`: a list of at most ${MAX_KEYS} keys`);
    if (!keys.every((k) => typeof k === "string")) return metadataRefused(id, "/keys", "`keys` must be a list of keys");
    // No key the metadata can hold is longer (isNamespaced): a longer one would only be carried around to remove nothing.
    if (keys.some((k) => bytes(k as string) > MAX_KEY_BYTES)) return metadataRefused(id, "/keys", `a key is at most ${MAX_KEY_BYTES} bytes`);
    return [...new Set(keys as string[])];
  }
  if (given(p["key"]) && !given(p["keys"])) {
    if (typeof p["key"] !== "string") return metadataRefused(id, "/key", "`key` must be text", p["key"]);
    if (bytes(p["key"]) > MAX_KEY_BYTES) return metadataRefused(id, "/key", `a key is at most ${MAX_KEY_BYTES} bytes`, p["key"]);
    return [p["key"]];
  }
  return metadataRefused(id, "/", `give \`key\`, or \`keys\`: a list of at most ${MAX_KEYS} keys`);
}

/** What is wrong with a metadata call's params beyond their keys (cadops.ts paramsError, the loader's check of a step), or
 *  null. */
export function metadataParamsError(id: MetadataCommand, p: Readonly<Record<string, unknown>>): ErrorBase | null {
  const r = id === "document.metadata.set" ? setEntries(id, p) : removeKeys(id, p);
  return Array.isArray(r) ? null : r;
}

/** A call against the metadata `m` as it stands: the params its step records (only the keys that change: `{values}`, each
 *  as saved, or `{keys}`), the metadata after it and the keys it changed; or the refusal. `recorded` is null when nothing
 *  changes (no step). */
export function metadataCall(id: MetadataCommand, m: Metadata, p: Readonly<Record<string, unknown>>): { readonly recorded: Record<string, unknown> | null; readonly next: Metadata; readonly changed: readonly string[] } | ErrorBase {
  if (id === "document.metadata.remove") {
    const keys = removeKeys(id, p);
    if (!Array.isArray(keys)) return keys;
    const removed = keys.filter((k) => Object.hasOwn(m, k));
    if (!removed.length) return { recorded: null, next: m, changed: [] };
    const next = { ...m };
    for (const k of removed) delete next[k];
    return { recorded: { keys: removed }, next: sorted(next), changed: removed };
  }
  const entries = setEntries(id, p);
  if (!Array.isArray(entries)) return entries;
  const changes = entries.filter(([k, v]) => (v === null ? Object.hasOwn(m, k) : !Object.hasOwn(m, k) || canonical(m[k]) !== canonical(v)));
  if (!changes.length) return { recorded: null, next: m, changed: [] };
  const values = Object.fromEntries(changes);
  const r = withValues(m, values);
  if ("error" in r) return metadataRefused(id, "/", r.error);
  return { recorded: { values }, next: r.next, changed: changes.map(([k]) => k) };
}

/** A metadata step's change on replay: `metadata` changed in place as the step records it, or why the step's params
 *  can't be read (a file the loader let through). The whole object's limits are a call's (metadataCall), not replay's: a
 *  step that a retract of an earlier one leaves past them still applies (see the header). */
export function applyMetadataStep(id: MetadataCommand, p: Readonly<Record<string, unknown>>, metadata: Record<string, unknown>): string | null {
  const reason = (e: ErrorBase) => e.what.replace(`${id}: `, "");
  let added = false;
  if (id === "document.metadata.remove") {
    const keys = removeKeys(id, p);
    if (!Array.isArray(keys)) return reason(keys);
    for (const k of keys) delete metadata[k];
  } else {
    const entries = setEntries(id, p);
    if (!Array.isArray(entries)) return reason(entries);
    for (const [k, v] of entries) {
      if (v === null) delete metadata[k];
      else {
        added ||= !Object.hasOwn(metadata, k);
        metadata[k] = v;
      }
    }
  }
  // A new key goes in sorted order, as upstream's map keeps them.
  if (added) {
    const all = sorted(metadata);
    for (const k of Object.keys(metadata)) delete metadata[k];
    Object.assign(metadata, all);
  }
  return null;
}

/** A well-known text property: null when the key is missing, empty or holds something other than text. */
export function textOf(m: Metadata, key: string): string | null {
  const v = m[key];
  return typeof v === "string" && v !== "" ? v : null;
}

/** NuoCAD's design properties in `m`, each its text or null, in DESIGN_KEYS' order (document.metadata's `properties`). */
export function properties(m: Metadata): Record<string, string | null> {
  return Object.fromEntries(DESIGN_KEYS.map((k) => [k.name, textOf(m, k.name)]));
}

/** The keys NuoCAD does not read (other tools' data), kept as they are, in sorted order. */
export function others(m: Metadata): [string, unknown][] {
  return Object.entries(m).filter(([k]) => !isWellKnown(k));
}

/** The keys whose values differ between two metadata objects, sorted (an entry's change report). */
export function changedKeys(before: Metadata, after: Metadata): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  // A value replay copied from the same step is the same object: only a key whose value was set again is serialised.
  return [...keys].filter((k) => before[k] !== after[k] && canonical(before[k]) !== canonical(after[k])).sort();
}

/** 3MF model metadata from the design properties, by the names the 3MF core specification gives them (upstream
 *  threemf_metadata): the project as the title, the author as the designer, the description, the licence. Empty ones are
 *  not written; other tools' keys never are. */
export function threemfMetadata(m: Metadata, dates: LogDates = { created: null, modified: null }): [string, string][] {
  const rows: [string, string | null][] = [
    ["Title", textOf(m, PROJECT)],
    ["Designer", textOf(m, AUTHOR)],
    ["Description", textOf(m, DESCRIPTION)],
    ["LicenseTerms", textOf(m, LICENSE)],
    // NuoCAD's (owner, 2026-12-20; upstream writes no dates): from the log, not the clock, so a revision gives the same bytes.
    ["CreationDate", utcDate(dates.created)],
    ["ModificationDate", utcDate(dates.modified)],
  ];
  return rows.filter((r): r is [string, string] => r[1] !== null);
}

/** When the design was made and last changed: the `at` times of the log's first entry and of the entry the head is on
 *  (an undo moves it back), as logged; null for an empty log. */
export interface LogDates {
  readonly created: string | null;
  readonly modified: string | null;
}

/** A log entry's `at` time as UTC, or null when it is not a time a Date reads. */
function utc(at: string | null): string | null {
  if (at === null) return null;
  const t = Date.parse(at);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** The UTC date of a log time, `YYYY-MM-DD` (the 3MF core specification's example form), or null. */
export function utcDate(at: string | null): string | null {
  return utc(at)?.slice(0, 10) ?? null;
}

/** The UTC time of a log time to the second, `2026-12-20T09:48:18Z` (a STEP header's time stamp), or null. */
export function utcTime(at: string | null): string | null {
  const u = utc(at);
  return u === null ? null : `${u.slice(0, 19)}Z`;
}
