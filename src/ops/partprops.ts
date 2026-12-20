// Adapted from solidcraft crates/engine/src/cmd/bom.rs (`set`, `property`), crates/doc/src/metadata.rs (Owner::Component)
// and crates/doc/src/bom/quantity.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md).
//
// A component's part properties (step L5 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): its `metadata` object,
// read by component.metadata and changed by component.metadata.set, with NuoCAD's nine text keys (metadata.ts DESIGN_KEYS)
// and the three only a component holds (bom_type, bom_quantity, virtual); and its free properties, `{name: text}`, which a
// bill of materials lists beside them. cadops.ts checks a call here and appends it as a step; replay.ts runs the same
// change here on every replay (applyComponentMetadataStep), as the design's properties are (metadata.ts).
//
// Where NuoCAD differs from upstream (each also in the CHANGELOG and the port ledger's notes):
// - A call is one step of the log that records only what it changed, `{component, values?, properties?}`, the values as
//   saved (empty text and false as null); a call that changes nothing appends nothing, as upstream leaves the undo stack
//   alone. A component's part properties are not copied when its step is amended (component.rename's amend is the only
//   amend a component takes): a property step is undone, or followed by another.
// - `part_number_expression` (a part number built from the design's parameters) and `name_split` (drawing properties
//   derived from the name) are refused: nothing builds a part number from the parameters yet, and drawings are not
//   ported to NuoCAD.
// - A bom_quantity is evaluated without parameters (step P1 ported them; reading them here is in TODOS.md): a number of
//   pieces ("4") or a length ("2.5 m", "2 * 600 mm + 50 mm") of numbers, + - * / and parentheses; a name is refused as an
//   unknown parameter.
// - A linked component's properties are its linked design's in upstream (kept_component_refusal); NuoCAD has no links (A3).

import type { ErrorBase } from "./errors.js";
import { BOM_KEYS, BOM_QUANTITY, checkValue, DESCRIPTION, FINISH, KEY_LIST, MATERIAL, MAX_KEYS, MAX_TOTAL_BYTES, PART_NUMBER, PART_ONLY, REVISION, sorted, textError, VIRTUAL, withValues, type Metadata } from "./metadata.js";
import { canonical, isRecord } from "../util/json.js";

export const COMPONENT_METADATA_SET = "component.metadata.set";

/** The keys component.metadata.set takes (upstream's params). */
export const COMPONENT_METADATA_KEYS = ["component", ...BOM_KEYS, MATERIAL, FINISH, ...PART_ONLY, "values", "properties", "name_split", "part_number_expression"] as const;

/** Longest free property name, in bytes (upstream MAX_PROPERTY_NAME_BYTES). */
export const MAX_PROPERTY_NAME_BYTES = 128;

/** A component's free properties: `{name: text}`, kept sorted. */
export type Properties = Readonly<Record<string, string>>;

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const shown = (s: string) => [...s].slice(0, 64).join("");

function refused(pointer: string, reason: string, got?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${COMPONENT_METADATA_SET}: ${reason}`,
    fix: "change the request (component.metadata reads a component's part properties)",
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id: COMPONENT_METADATA_SET, pointer, reason, ...(got !== undefined ? { got: typeof got === "string" ? shown(got) : got } : {}) },
  };
}

/** Names a plain record answers to through its prototype: a property under one would never be stored as given. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** Why a free property's name can't be one (upstream check_property_name), or null. */
function propertyNameError(name: string): string | null {
  if (!name.trim() || bytes(name) > MAX_PROPERTY_NAME_BYTES || CONTROL.test(name)) return `property name \`${shown(name)}\` must be 1…${MAX_PROPERTY_NAME_BYTES} bytes of text without control characters`;
  // NuoCAD: names an object's prototype answers to would be compared and kept wrongly in a plain record.
  if (RESERVED_NAMES.has(name)) return `property name \`${shown(name)}\` is reserved`;
  return null;
}

/** A free property as it may be saved (null: remove it), or why not (upstream `property`): text, a number or true/false
 *  as text, under the design properties' text rule. */
function propertyValue(name: string, value: unknown): { readonly value: string | null } | { readonly error: string } {
  const bad = propertyNameError(name);
  if (bad) return { error: bad };
  let text: string;
  if (value === null || value === "") return { value: null };
  if (typeof value === "string") text = value;
  else if (typeof value === "number" && Number.isFinite(value)) text = String(value);
  else if (typeof value === "boolean") text = String(value);
  else return { error: `property \`${shown(name)}\` takes text` };
  const err = textError(`property \`${shown(name)}\``, text);
  return err ? { error: err } : { value: text };
}

/** The part property entries and free properties a call names, each checked, or the refusal: what needs no design (the
 *  loader holds a step's params to it too). Direct keys (part_number, …) come after `values`, so they win. */
function callEntries(p: Readonly<Record<string, unknown>>): { readonly values: [string, unknown][]; readonly properties: [string, string | null][] } | ErrorBase {
  if (p["name_split"] !== undefined) return refused("/name_split", "`name_split` derives drawing properties from a component's name; drawings are not ported to NuoCAD", p["name_split"]);
  if (p["part_number_expression"] !== undefined) return refused("/part_number_expression", "`part_number_expression` is a part number built from the design's parameters, which NuoCAD does not build part numbers from yet", p["part_number_expression"]);
  const entries: [string, unknown, string][] = [];
  if (p["values"] !== undefined) {
    const v = p["values"];
    if (!isRecord(v) || Array.isArray(v)) return refused("/values", "`values` must be an object: {key: value, …}");
    if (Object.keys(v).length > MAX_KEYS) return refused("/values", `\`values\` can hold at most ${MAX_KEYS} keys`);
    for (const [k, x] of Object.entries(v)) {
      if (k === "part_number_expression") return refused(`/values/${k}`, "`part_number_expression` is a part number built from the design's parameters, which are not ported to NuoCAD");
      entries.push([k, x, `/values/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`]);
    }
  }
  for (const k of [...BOM_KEYS, MATERIAL, FINISH, ...PART_ONLY]) if (p[k] !== undefined) entries.push([k, p[k], `/${k}`]);
  let props: [string, unknown][] = [];
  if (p["properties"] !== undefined) {
    const v = p["properties"];
    if (!isRecord(v) || Array.isArray(v)) return refused("/properties", "`properties` must be an object: {name: text, …}");
    if (Object.keys(v).length > MAX_KEYS) return refused("/properties", `\`properties\` can hold at most ${MAX_KEYS} names`);
    props = Object.entries(v);
  }
  if (!entries.length && !props.length) return refused("/", `give ${BOM_KEYS.join(", ")}, ${MATERIAL}, ${FINISH}, ${PART_ONLY.join(", ")}, values or properties (${KEY_LIST}, ${PART_ONLY.join(", ")})`);
  const values = new Map<string, unknown>();
  for (const [k, x, at] of entries) {
    const r = checkValue(k, x, "component");
    if ("error" in r) return refused(at, r.error, k);
    if (k === BOM_QUANTITY && typeof r.value === "string") {
      const a = amount(r.value);
      if ("error" in a) return refused(at, `\`${BOM_QUANTITY}\`: ${a.error}`, r.value);
    }
    values.delete(k);
    values.set(k, r.value);
  }
  const properties: [string, string | null][] = [];
  for (const [name, x] of props) {
    const r = propertyValue(name, x);
    if ("error" in r) return refused(`/properties/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`, r.error, name);
    properties.push([name, r.value]);
  }
  return { values: [...values], properties };
}

/** What is wrong with a component.metadata.set call's params beyond their keys, or null (cadops.ts paramsError, the loader's
 *  check of a step: a recorded step holds `component`, `values` and `properties` alone). */
export function componentMetadataParamsError(p: Readonly<Record<string, unknown>>): ErrorBase | null {
  if (typeof p["component"] !== "string" && !(typeof p["component"] === "number" && p["component"] === 0)) return refused("/component", "`component` must be a component id or name", p["component"]);
  const r = callEntries(p);
  return "values" in r ? null : r;
}

/** A component's part properties and free properties as they stand. */
export interface PartState {
  readonly metadata: Metadata;
  readonly properties: Properties;
}

/** A call against a component's part properties `now`: the params its step records (only what changes), the state after
 *  it and the keys it changed (`properties.<name>` for a free one, as upstream's `changed`); `recorded` is null when
 *  nothing changes (no step). `component` is the resolved id the step records. */
export function componentMetadataCall(component: string, now: PartState, p: Readonly<Record<string, unknown>>): { readonly recorded: Record<string, unknown> | null; readonly next: PartState; readonly changed: readonly string[] } | ErrorBase {
  const r = callEntries(p);
  if (!("values" in r)) return r;
  const m = now.metadata;
  const changes = r.values.filter(([k, v]) => (v === null ? Object.hasOwn(m, k) : !Object.hasOwn(m, k) || canonical(m[k]) !== canonical(v)));
  const propChanges = r.properties.filter(([k, v]) => (v === null ? Object.hasOwn(now.properties, k) : now.properties[k] !== v));
  let metadata = m;
  if (changes.length) {
    const w = withValues(m, Object.fromEntries(changes), "component");
    if ("error" in w) return refused("/", w.error);
    metadata = w.next;
  }
  let properties = now.properties;
  if (propChanges.length) {
    const next: Record<string, string> = { ...now.properties };
    for (const [k, v] of propChanges) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    // Growing past the limits is refused; properties already past them (a retract can leave them there) may still shrink,
    // as metadata.ts withValues lets the part properties.
    const count = { before: Object.keys(now.properties).length, after: Object.keys(next).length };
    const size = { before: bytes(JSON.stringify(now.properties)), after: bytes(JSON.stringify(next)) };
    if ((count.after > MAX_KEYS && count.after > count.before) || (size.after > MAX_TOTAL_BYTES && size.after > size.before)) {
      return refused("/properties", `a component's properties are limited to ${MAX_KEYS} names and ${MAX_TOTAL_BYTES / 1024} KiB`);
    }
    properties = sorted(next) as Properties;
  }
  const changed = [...changes.map(([k]) => k), ...propChanges.map(([k]) => `properties.${k}`)];
  if (!changed.length) return { recorded: null, next: now, changed };
  return {
    recorded: { component, ...(changes.length ? { values: Object.fromEntries(changes) } : {}), ...(propChanges.length ? { properties: Object.fromEntries(propChanges) } : {}) },
    next: { metadata, properties },
    changed,
  };
}

/** A component.metadata.set step's change on replay: `part` changed in place as the step records it, or why its params
 *  can't be read. The whole object's limits are a call's, not replay's (metadata.ts header). */
export function applyComponentMetadataStep(p: Readonly<Record<string, unknown>>, part: { metadata: Record<string, unknown>; properties: Record<string, string> }): string | null {
  const r = callEntries(p);
  if (!("values" in r)) return r.what.replace(`${COMPONENT_METADATA_SET}: `, "");
  if (r.values.length) {
    for (const [k, v] of r.values) {
      if (v === null) delete part.metadata[k];
      else part.metadata[k] = v;
    }
    const all = sorted(part.metadata);
    for (const k of Object.keys(part.metadata)) delete part.metadata[k];
    Object.assign(part.metadata, all);
  }
  if (r.properties.length) {
    for (const [k, v] of r.properties) {
      if (v === null) delete part.properties[k];
      else part.properties[k] = v;
    }
    const all = sorted(part.properties) as Record<string, string>;
    for (const k of Object.keys(part.properties)) delete part.properties[k];
    Object.assign(part.properties, all);
  }
  return null;
}

/** The component is virtual: anything but `true` reads as not (upstream is_virtual). */
export function isVirtual(m: Metadata | undefined): boolean {
  return m?.[VIRTUAL] === true;
}

/** The text of `key` in `m`, or null (missing, empty or not text). */
export function partText(m: Metadata | undefined, key: string): string | null {
  const v = m?.[key];
  return typeof v === "string" && v !== "" ? v : null;
}

/** The part number, description and revision of `m` (BOM_KEYS), each its text or null. */
export function bomTexts(m: Metadata | undefined): { part_number: string | null; description: string | null; revision: string | null } {
  return { part_number: partText(m, PART_NUMBER), description: partText(m, DESCRIPTION), revision: partText(m, REVISION) };
}

// ---- bom_quantity (upstream bom/quantity.rs, evaluated without parameters) -----------------------------------------

/** What one placement of a component counts: pieces, or a length in mm (upstream Amount). */
export type Amount = { readonly pieces: number } | { readonly length: number };

/** The largest quantity (upstream MAX_AMOUNT). */
export const MAX_AMOUNT = 1e9;

/** Length units to mm. */
const LENGTH: Readonly<Record<string, number>> = { um: 0.001, "µm": 0.001, mm: 1, cm: 10, dm: 100, m: 1000, km: 1e6, in: 25.4, ft: 304.8, yd: 914.4, mi: 1609344 };
/** Mass and volume units, which a quantity does not take yet (upstream MASS_AND_VOLUME). */
const MASS_AND_VOLUME = new Set(["g", "kg", "lb", "ml", "l", "mm³", "cm³", "m³", "mm3", "cm3", "m3"]);
/** Angle units: a quantity is never an angle. */
const ANGLE = new Set(["deg", "rad", "°"]);
const MASS_AND_VOLUME_ERROR = "not supported yet: mass and volume quantities";

interface Dim { readonly v: number; readonly len: number }

/** A bom_quantity's amount: a number of pieces or a length in mm, above 0 and at most MAX_AMOUNT (upstream amount), or why
 *  it is none. */
export function amount(text: string): Amount | { readonly error: string } {
  let value: Dim;
  try {
    value = evaluate(text);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (value.len === 2) return { error: "not supported yet: area quantities" };
  if (value.len === 3) return { error: MASS_AND_VOLUME_ERROR };
  if (value.len !== 0 && value.len !== 1) return { error: `a quantity is a number of pieces or a length, not a length to the power ${value.len}` };
  if (!(value.v > 0 && value.v <= MAX_AMOUNT)) return { error: `a quantity is above 0 and at most ${MAX_AMOUNT.toExponential().replace("+", "")}` };
  return value.len === 0 ? { pieces: value.v } : { length: value.v };
}

/** Arithmetic with lengths: numbers, a length unit after a number, + - * /, parentheses and unary minus. */
function evaluate(text: string): Dim {
  const src = text.trim();
  if (!src) throw new Error("an empty quantity");
  if (src.length > 1000) throw new Error("a quantity is at most 1000 characters");
  let i = 0;
  const ws = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  const word = (): string => {
    const m = /^(?:°|[A-Za-z_µ][A-Za-z_0-9µ³]*)/.exec(src.slice(i));
    if (!m) return "";
    i += m[0].length;
    return m[0];
  };
  const unitOf = (name: string): number => {
    if (MASS_AND_VOLUME.has(name)) throw new Error(MASS_AND_VOLUME_ERROR);
    if (ANGLE.has(name)) throw new Error("a quantity is a number of pieces or a length, not an angle");
    const f = LENGTH[name];
    if (f === undefined) throw new Error(`unknown parameter \`${shown(name)}\` (NuoCAD has no parameters yet: a quantity is a number or a length)`);
    return f;
  };
  let depth = 0;
  const primary = (): Dim => {
    ws();
    if (src[i] === "(") {
      i++;
      if (++depth > 64) throw new Error("a quantity nests too deep");
      const v = sum();
      ws();
      if (src[i] !== ")") throw new Error("a `)` is missing");
      i++;
      depth--;
      return v;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      i += num[0].length;
      const v = Number(num[0]);
      const at = i;
      ws();
      const name = word();
      if (!name) {
        i = at;
        return { v, len: 0 };
      }
      return { v: v * unitOf(name), len: 1 };
    }
    const name = word();
    if (name) return { v: unitOf(name), len: 1 };
    throw new Error(i < src.length ? `can't read \`${shown(src.slice(i))}\`` : "the quantity ends too early");
  };
  const unary = (): Dim => {
    ws();
    if (src[i] === "-" || src[i] === "+") {
      const neg = src[i++] === "-";
      const v = unary();
      return neg ? { v: -v.v, len: v.len } : v;
    }
    return primary();
  };
  const product = (): Dim => {
    let a = unary();
    for (;;) {
      ws();
      const op = src[i];
      if (op !== "*" && op !== "/") return a;
      i++;
      const b = unary();
      if (op === "/" && b.v === 0) throw new Error("a division by zero");
      a = op === "*" ? { v: a.v * b.v, len: a.len + b.len } : { v: a.v / b.v, len: a.len - b.len };
    }
  };
  const sum = (): Dim => {
    let a = product();
    for (;;) {
      ws();
      const op = src[i];
      if (op !== "+" && op !== "-") return a;
      i++;
      let b = product();
      // A bare number beside a length is mm (upstream: "2 * span + 50" is 250 mm).
      if (a.len === 0 && b.len === 1) a = { v: a.v, len: 1 };
      else if (a.len === 1 && b.len === 0) b = { v: b.v, len: 1 };
      if (a.len !== b.len) throw new Error(`can't ${op === "+" ? "add" : "subtract"} a ${dimName(b.len)} ${op === "+" ? "to" : "from"} a ${dimName(a.len)}`);
      a = { v: op === "+" ? a.v + b.v : a.v - b.v, len: a.len };
    }
  };
  const v = sum();
  ws();
  if (i < src.length) throw new Error(`can't read \`${shown(src.slice(i))}\``);
  if (!Number.isFinite(v.v)) throw new Error("the quantity is not a finite number");
  return v;
}

function dimName(len: number): string {
  return len === 0 ? "number" : len === 1 ? "length" : len === 2 ? "area" : len === 3 ? "volume" : `length^${len}`;
}
