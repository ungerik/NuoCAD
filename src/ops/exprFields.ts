// The values of a step that may hold an expression (step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// decision 49): every number in a registry command's params, found by walking its schema, and the hand-written tools'
// main fields, listed in HAND_FIELDS. A value is a number or an expression's text (`Expr = number | string`,
// spec/cad-api.ts); the log keeps the text, and the step is checked, built and replayed with the numbers the expressions
// come to now (evaluateStep). A parameter rename rewrites the texts (renameInStep), and a definition typed as a value
// (`width = 80`) is found here (definitionsIn) for cadops.ts to make the parameter.
//
// Lengths come out in mm, angles in degrees (porting guide §5); a bare number is mm or degrees as the field takes it.

import { bindFormula, formulaFields, formulaReads, renameFormula, type BoundFormula } from "./equation.js";
import { definition, evaluate, evaluateAs, evaluateCount, kindOf, references, renameReferences, typedProblem, utf8Length, type Lookup } from "./expr.js";
import { MAX_EXPRESSION_BYTES } from "./parameters.js";
import type { ObjectSchema, Schema } from "./schema.js";
import { evaluateWords, renameWordsReferences, wordsReferences } from "./words.js";
import { isAngle, isDimension, type SketchConstraint } from "../sketch/model.js";

/** What a field holds: a length (mm), an angle (degrees), a plain number, a whole number, or a dimension's value, which
 *  is a length or an angle by the dimension it sets (`auto`: the expression's own kind decides, a bare number passes). A
 *  `formula` of an equation curve comes to its text with its parameters' values (equation.ts), not to a number. */
export type FieldKind = "length" | "angle" | "unitless" | "count" | "auto" | "formula" | "words";

type HandField = FieldKind | ((params: Record<string, unknown>) => FieldKind | null);

/** The hand-written commands' expression fields (decision 49); each number of a list field (a move's `translate`) and of a
 *  point given as {x, y, z} is one. A field whose kind is null for a call holds no expression in it (a cylinder's axis "X").
 *  Sketch coordinates, sketch patterns, emboss and engrave offsets and
 *  canvas values stay numbers. */
export const HAND_FIELDS: Readonly<Record<string, Readonly<Record<string, HandField>>>> = {
  "solid.extrude": { distance: "length", distance2: "length", to_offset: "length", taper: "angle", taper2: "angle" },
  "solid.fillet": { radius: "length" },
  "solid.chamfer": { distance: "length", distance2: "length", angle: "angle" },
  "solid.hole": { diameter: "length", head_gap: "length", depth: "length", tip_angle: "angle", cb_diameter: "length", cb_depth: "length", cs_diameter: "length", cs_angle: "angle", head_clearance: "length", thread_depth: "length" },
  "solid.move": { translate: "length", origin: "length", angle: "angle" },
  "solid.pattern.rectangular": { count1: "count", spacing1: "length", extent1: "length", spacing_list1: "length", count2: "count", spacing2: "length", extent2: "length", spacing_list2: "length" },
  "solid.pattern.circular": { count: "count", angle: "angle" },
  "solid.pattern.path": { count: "count", spacing: "length", distance: "length", start: "length", start_fraction: "unitless" },
  "solid.coil": { diameter: "length", section_size: "length", revolutions: "unitless", height: "length", pitch: "length", start_angle: "angle" },
  "solid.sweep": { twist: "angle" },
  "solid.thread": { length: "length", offset: "length" },
  "solid.box": { length: "length", width: "length", height: "length", corner: "length", center: "length" },
  "solid.cylinder": { radius: "length", diameter: "length", height: "length", base: "length", axis: (p) => (typeof p["axis"] === "string" ? null : "unitless") },
  "solid.cone": { radius: "length", diameter: "length", top_radius: "length", top_diameter: "length", height: "length", base: "length", axis: (p) => (typeof p["axis"] === "string" ? null : "unitless") },
  "solid.sphere": { radius: "length", diameter: "length", center: "length" },
  "solid.wedge": { length: "length", width: "length", height: "length", top_x_min: "length", top_x_max: "length", top_z_min: "length", top_z_max: "length", corner: "length" },
  "solid.torus": { major: "length", minor: "length", center: "length" },
  "solid.shell": { thickness: "length" },
  "solid.rib": { thickness: "length", depth: "length", draft: "angle" },
  "solid.web": { thickness: "length", depth: "length", draft: "angle" },
  "surface.thicken": { thickness: "length" },
  "surface.extrude": { distance: "length" },
  "construct.plane.offset": { offset: "length" },
  "construct.plane.at_angle": { angle: "angle" },
  "construct.plane.tangent": { angle: "angle" },
  "construct.plane.along_path": { t: "unitless" },
  "construct.point.along_path": { t: "unitless" },
  "sketch.dimension": { value: (p) => (p["type"] === "angle" ? "angle" : p["type"] === undefined || p["type"] === "auto" ? "auto" : "length") },
  "sketch.toggle_driven": { value: "auto" },
};

/** One expression in a step's params: where (a JSON Pointer), its text and what it holds. */
export interface ExprField {
  readonly pointer: string;
  readonly text: string;
  readonly kind: FieldKind;
  /** A formula's own variable, which is no parameter; null for one without. */
  readonly variable?: string | null;
}

/** The parameter names a field reads. */
export const fieldReads = (f: Pick<ExprField, "text" | "kind" | "variable">): string[] => (f.kind === "formula" ? formulaReads(f.text, f.variable ?? null) : f.kind === "words" ? wordsReferences(f.text) : references(definition(f.text)?.expression ?? f.text));

/** A command's params schema, for a registry command (absent for a hand-written one). */
export type SchemaOf = (command: string) => ObjectSchema<unknown> | undefined;

const NUMERIC: Readonly<Record<string, FieldKind>> = { length: "length", coordinate: "length", angle: "angle", number: "auto", count: "count", integer: "count" };

const token = (k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1");

const STEP_SCHEMAS = new Map<string, ObjectSchema<unknown>>();

/** The values of `id`'s steps hold expressions where their schema has a number: the registry says so for each command it
 *  lands a step of itself (registry.ts CommandDef.runs). */
export function textsBySchema(id: string, params: ObjectSchema<unknown>): void {
  STEP_SCHEMAS.set(id, params);
}

/** Whether a step of `command` may hold expressions the core works out (not a builder's, which its rebuild does). */
export const takesTexts = (command: string): boolean => Object.hasOwn(HAND_FIELDS, command) || STEP_SCHEMAS.has(command);

/** The expressions (string values in number fields) of a step's params. A number needs no evaluation and is left out. */
export function exprFields(command: string, params: Readonly<Record<string, unknown>>, schemaOf?: SchemaOf): ExprField[] {
  const out: ExprField[] = [];
  const hand = HAND_FIELDS[command];
  if (hand) {
    for (const [key, k] of Object.entries(hand)) {
      const v = params[key];
      const kind = typeof k === "function" ? k(params) : k;
      if (kind === null) continue;
      if (typeof v === "string") out.push({ pointer: `/${token(key)}`, text: v, kind });
      // A point or a direction has three: a longer list is refused for its shape, before anything it defines lands. A
      // pattern's list of spacings has any number.
      else if (Array.isArray(v)) (v.length <= 3 || key.startsWith("spacing_list")) && v.forEach((x, i) => typeof x === "string" && out.push({ pointer: `/${token(key)}/${i}`, text: x, kind }));
      else if (v !== null && typeof v === "object") for (const [i, x] of Object.entries(v)) if (typeof x === "string" && /^[xyz]$/.test(i)) out.push({ pointer: `/${token(key)}/${i}`, text: x, kind });
    }
    return out;
  }
  const schema = schemaOf?.(command) ?? STEP_SCHEMAS.get(command);
  if (schema) walk(schema, params, "", out);
  // The edits within a group hold expressions where a step of their own would.
  if (command === "sketch.group.open" && Array.isArray(params["edits"])) {
    params["edits"].forEach((e: unknown, i) => {
      const { command: inner, params: own } = (e ?? {}) as { command?: unknown; params?: unknown };
      if (typeof inner === "string" && inner !== command && own !== null && typeof own === "object" && !Array.isArray(own)) for (const f of exprFields(inner, own as Record<string, unknown>, schemaOf)) out.push({ ...f, pointer: `/edits/${i}/params${f.pointer}` });
    });
  }
  if (command === "sketch.equation_curve") for (const { key, variable } of formulaFields(params)) if (typeof params[key] === "string") out.push({ pointer: `/${key}`, text: params[key], kind: "formula", variable });
  if (command === "sketch.text" && typeof params["text_expression"] === "string") out.push({ pointer: "/text_expression", text: params["text_expression"], kind: "words" });
  return out;
}

function walk(s: Schema<unknown>, v: unknown, at: string, out: ExprField[]): void {
  if (v === undefined || v === null && s.kind !== "nullable") return;
  const numeric = NUMERIC[s.kind];
  if (numeric !== undefined) {
    if (typeof v === "string") out.push({ pointer: at, text: v, kind: numeric });
    return;
  }
  switch (s.kind) {
    case "object": {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return;
      // An object of any shape (anyObject) has no properties to follow.
      const props = (s as Partial<ObjectSchema<unknown>>).properties ?? {};
      for (const [k, child] of Object.entries(props)) walk(child, (v as Record<string, unknown>)[k], `${at}/${token(k)}`, out);
      return;
    }
    case "array":
      if (Array.isArray(v) && s.item) v.forEach((x, i) => walk(s.item!, x, `${at}/${i}`, out));
      return;
    case "record":
      if (typeof v === "object" && !Array.isArray(v) && s.item) for (const [k, x] of Object.entries(v as object)) walk(s.item, x, `${at}/${token(k)}`, out);
      return;
    case "tuple":
      if (Array.isArray(v) && s.items) v.forEach((x, i) => s.items![i] && walk(s.items![i]!, x, `${at}/${i}`, out));
      return;
    case "nullable":
      if (v !== null && s.inner) walk(s.inner, v, at, out);
      return;
    case "union": {
      const alts = s.alternatives ?? [];
      // A value one alternative takes as it is (a text a text field holds) is no expression.
      if (alts.some((a) => NUMERIC[a.kind] === undefined && a.check(v, at) === null)) {
        const shaped = alts.find((a) => NUMERIC[a.kind] === undefined && a.check(v, at) === null && (a.kind === "object" || a.kind === "array" || a.kind === "tuple" || a.kind === "nullable"));
        if (shaped) walk(shaped, v, at, out);
        return;
      }
      if (typeof v === "string") {
        const n = alts.find((a) => NUMERIC[a.kind] !== undefined);
        if (n) out.push({ pointer: at, text: v, kind: NUMERIC[n.kind]! });
        return;
      }
      // Of several list shapes (a placement flat or as rows, of 12 or 16 numbers), the one the value has, so each entry is
      // read as that shape's (its translation entries take an expression, its rotation entries do not).
      const fits = (a: Schema<unknown>): boolean =>
        a.kind === "tuple" && Array.isArray(v) && a.items!.length === v.length && a.items!.every((s, i) => Array.isArray(v[i]) === (s.kind === "tuple" || s.kind === "array"));
      const shaped = (Array.isArray(v) ? alts.find(fits) : undefined) ?? alts.find((a) => (Array.isArray(v) ? a.kind === "array" || a.kind === "tuple" : a.kind === "object"));
      if (shaped) walk(shaped, v, at, out);
      return;
    }
    default:
      return;
  }
}

/** What a text's words expression comes to, set apart from a text so that nothing reads it as an expression again. */
export interface BoundWords {
  readonly words: string;
}

function boundWords(text: string, lookup: Lookup): { ok: true; value: BoundWords } | { ok: false; error: string } {
  // A name that is no parameter gives the same error either way, so it may be asked as a number first.
  const r = evaluateWords(text, (n) => {
    const v = lookup(n);
    return "error" in v ? v.text ?? (v.error.startsWith("unknown parameter") ? undefined : { error: v.error }) : undefined;
  }, (n) => {
    const v = lookup(n);
    return "error" in v ? undefined : v;
  });
  return r.ok ? { ok: true, value: { words: r.text } } : r;
}

/** What renames the parameters an expression names, and the name each one gets (null: it keeps its own). */
export type Renamer = ((text: string) => string) & { readonly to: (name: string) => string | null };

/** The number `text` comes to as a field of `kind` holds it, or why it can't. A definition (`w = 3`) evaluates as its
 *  expression until cadops.ts stores the parameter (upstream #2916). */
export function evaluateField(text: string, kind: FieldKind, lookup: Lookup, variable: string | null = null): { ok: true; value: number | BoundFormula | BoundWords } | { ok: false; error: string } {
  if (kind === "formula") return bindFormula(text, variable, lookup);
  if (kind === "words") return boundWords(text, lookup);
  const def = definition(text);
  const e = def ? def.expression : text;
  switch (kind) {
    case "length":
      return evaluateAs(e, "length", lookup);
    case "angle":
      return evaluateAs(e, "angle", lookup);
    case "unitless":
      return evaluateAs(e, "unitless", lookup);
    case "count":
      // A fraction is refused, not rounded to another number of copies (upstream evaluate_count).
      return evaluateCount(e, lookup);
    case "auto": {
      const r = evaluate(e, lookup);
      if (!r.ok) return r;
      const k = kindOf(r.value);
      if (k === "length" || k === "angle" || k === "unitless") return { ok: true, value: r.value.value };
      return { ok: false, error: `expected a length or an angle, got ${k ?? "a mixed unit"}` };
    }
  }
}

/** Why a sketch dimension's value expression is of the other kind than the dimension, or null: an angle parameter on a
 *  length dimension, a length on an angle one. A bare number or a unit-less expression fits either. A dimension of type
 *  `auto` (and a toggle_driven value) learns its kind only from the sketch, so its field evaluates as `auto` and this
 *  check runs once the kind is decided (upstream evaluates a dimension's expression in the dimension's own unit). */
export function dimensionKindProblem(text: string, angle: boolean, lookup: Lookup): string | null {
  const def = definition(text);
  const r = evaluate(def ? def.expression : text, lookup);
  if (!r.ok) return null;
  const k = kindOf(r.value);
  if (angle && k === "length") return "expected an angle, got a length";
  if (!angle && k === "angle") return "expected a length, got an angle";
  return null;
}

/** Whether the dimension a sketch.dimension step decided measures an angle, or undefined when the decision names none. */
export function decidedDimensionIsAngle(decided: unknown): boolean | undefined {
  const d = (decided as { sketch?: { primary?: string; constraints?: readonly SketchConstraint[] } } | undefined)?.sketch;
  const c = d?.primary && Array.isArray(d.constraints) ? d.constraints.find((x) => x.id === d.primary) : undefined;
  return c && isDimension(c.kind) ? isAngle(c.kind) : undefined;
}

function setAt(root: Record<string, unknown>, pointer: string, value: unknown): void {
  const parts = pointer.split("/").slice(1).map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < parts.length - 1; i++) cur = (cur as Record<string, unknown>)[parts[i]!] as Record<string, unknown>;
  (cur as Record<string, unknown>)[parts.at(-1)!] = value;
}

/** The params with every expression replaced by its number, or the first that does not evaluate (its pointer and the
 *  evaluator's words). Params without expressions come back as they are (the same object). */
export function evaluateStep(command: string, params: Record<string, unknown>, lookup: Lookup, schemaOf?: SchemaOf): { ok: true; params: Record<string, unknown> } | { ok: false; pointer: string; text: string; error: string } {
  const fields = exprFields(command, params, schemaOf);
  if (!fields.length) return { ok: true, params };
  const copy = structuredClone(params);
  for (const f of fields) {
    const r = evaluateField(f.text, f.kind, lookup, f.variable);
    if (!r.ok) return { ok: false, pointer: f.pointer, text: f.text, error: r.error };
    setAt(copy, f.pointer, r.value);
  }
  return { ok: true, params: copy };
}

/** The parameter names a step's values read. */
export function stepReads(command: string, params: Readonly<Record<string, unknown>>, schemaOf?: SchemaOf): string[] {
  const names = new Set<string>();
  for (const f of exprFields(command, params, schemaOf)) {
    for (const r of fieldReads(f)) names.add(r);
  }
  return [...names];
}

/** The fields of a step that read `name`, as their labels (the field's key path, `distance`, `points/0`). */
export function fieldsReading(command: string, params: Readonly<Record<string, unknown>>, name: string, schemaOf?: SchemaOf): string[] {
  return exprFields(command, params, schemaOf)
    .filter((f) => (f.kind === "formula" || f.kind === "words" ? fieldReads(f) : references(f.text)).includes(name))
    .map((f) => f.pointer.slice(1));
}

/** The top-level values of a step whose expressions `rename` changes, rewritten (an amend's partial params), or null
 *  when none reads a renamed name. */
export function renameInStep(command: string, params: Readonly<Record<string, unknown>>, rename: Renamer, schemaOf?: SchemaOf): Record<string, unknown> | null {
  const fields = exprFields(command, params, schemaOf);
  const copy = structuredClone(params) as Record<string, unknown>;
  const touched = new Set<string>();
  for (const f of fields) {
    const next = f.kind === "formula" ? renameFormula(f.text, f.variable ?? null, rename) : f.kind === "words" ? renameWordsReferences(f.text, rename.to) : rename(f.text);
    if (next === f.text) continue;
    setAt(copy, f.pointer, next);
    touched.add(f.pointer.split("/")[1]!.replace(/~1/g, "/").replace(/~0/g, "~"));
  }
  if (!touched.size) return null;
  return Object.fromEntries([...touched].map((k) => [k, copy[k]]));
}

/** The first of the texts that is longer than an expression may be: a design that held it would not open again. */
export function overlong<F extends { readonly text: string }>(fields: readonly F[]): F | undefined {
  return fields.find((f) => utf8Length(f.text) > MAX_EXPRESSION_BYTES);
}

/** The first of a call's values that `typedProblem` refuses. `saved`: the step's values before an amend, each accepted
 *  again at its own place (upstream #38676), since a dialog sends every value of the step, also those nobody touched. */
export function mistyped<F extends { readonly pointer: string; readonly text: string }>(fields: readonly F[], saved?: Readonly<Record<string, unknown>>): { readonly field: F; readonly error: string } | null {
  for (const field of fields) {
    // The words of a text are checked as they are worked out: quotes and signs are theirs.
    if ((field as { readonly kind?: FieldKind }).kind === "words") continue;
    const error = typedProblem(field.text, saved && valueAt(saved, field.pointer));
    if (error !== null) return { field, error };
  }
  return null;
}

/** `renameReferences` over a map of names (old → new), all at once. */
export function renamer(map: ReadonlyMap<string, string>): Renamer {
  const to = (name: string) => map.get(name) ?? null;
  return Object.assign((text: string) => renameReferences(text, to), { to });
}

/** The definitions typed as values (`width = 80`, `#width = 80`): where, the name, its expression and the field's kind. */
export function definitionsIn(command: string, params: Readonly<Record<string, unknown>>, schemaOf?: SchemaOf): { pointer: string; name: string; expression: string; kind: FieldKind }[] {
  const out: { pointer: string; name: string; expression: string; kind: FieldKind }[] = [];
  for (const f of exprFields(command, params, schemaOf)) {
    const def = f.kind === "formula" || f.kind === "words" ? null : definition(f.text);
    if (def) out.push({ pointer: f.pointer, name: def.name, expression: def.expression, kind: f.kind });
  }
  return out;
}

/** The params with the value at each pointer replaced (a definition's field reading its name). */
export function replaceAt(params: Readonly<Record<string, unknown>>, values: readonly { pointer: string; value: unknown }[]): Record<string, unknown> {
  const copy = structuredClone(params) as Record<string, unknown>;
  for (const { pointer, value } of values) setAt(copy, pointer, value);
  return copy;
}

/** Whether a registry command's numbers take an expression (decision 49): a builder step's (an extension step's,
 *  file.insert_step's) and a read's. The parameters' own reads, expr.evaluate and the reads that try parameter values
 *  (inspect.parameter_sweep, inspect.parameter_variants) take their expressions as text. */
export function registryTakesExpressions(def: { readonly id: string; readonly effects: string; readonly build?: unknown; readonly runs?: string; readonly expressions?: boolean }): boolean {
  if (def.build || def.runs === "step" || def.expressions) return true;
  return def.effects === "read-only" && !def.id.startsWith("parameters.") && !def.id.startsWith("inspect.parameter_") && def.id !== "expr.evaluate";
}

const numericJson = (x: Record<string, unknown>) => typeof x["x-kind"] === "string" && NUMERIC[x["x-kind"]] !== undefined;
const isTextJson = (x: unknown) => x !== null && typeof x === "object" && (x as Record<string, unknown>)["type"] === "string" && !numericJson(x as Record<string, unknown>);

/** A params JSON Schema whose number values also take an expression's text (the catalogue and MCP tools say so). */
export function withExpressionsJson(json: Record<string, unknown>): Record<string, unknown> {
  const kind = json["x-kind"];
  if (typeof kind === "string" && NUMERIC[kind] !== undefined) {
    const { description, ...rest } = json as { description?: string };
    return { anyOf: [rest, { type: "string", minLength: 1, maxLength: 4096, "x-kind": "expression", description: "an expression over the design's parameters (`width / 2 + 3`, `1 in`)" }], ...(description !== undefined ? { description } : {}) };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(json)) {
    if (k === "properties" && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v as Record<string, Record<string, unknown>>).map(([pk, pv]) => [pk, withExpressionsJson(pv)]));
    else if ((k === "items" || k === "additionalProperties") && v && typeof v === "object" && !Array.isArray(v)) out[k] = withExpressionsJson(v as Record<string, unknown>);
    else if (k === "anyOf" && Array.isArray(v) && v.some(isTextJson)) {
      // A string a text alternative takes is that text, never an expression (walk's union rule): its number siblings stay
      // numbers, so a component given by name or index doesn't advertise an expression no call can reach.
      out[k] = v.map((x) => (x && typeof x === "object" && !numericJson(x as Record<string, unknown>) ? withExpressionsJson(x as Record<string, unknown>) : x));
    } else if ((k === "prefixItems" || k === "anyOf") && Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === "object" ? withExpressionsJson(x as Record<string, unknown>) : x));
    else out[k] = v;
  }
  return out;
}

/** The value at a JSON Pointer of `params`, or undefined. */
export function valueAt(params: Readonly<Record<string, unknown>>, pointer: string): unknown {
  let cur: unknown = params;
  for (const part of pointer.split("/").slice(1).map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"))) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** The `ExpressionEvaluator` seam of spec/cad-api.ts (docs/cad-api.md §7): an expression over a map of parameter values,
 *  each a length in mm (a value given without a unit is a length, as a bare number in a length field is), answering mm,
 *  degrees or a plain number; and the names it reads. The design's own evaluation goes through its parameter table
 *  (parameters.ts evaluateTable), whose values carry their units. */
export const expressionEvaluator = {
  evaluate(expr: number | string, parameters: Readonly<Record<string, number>>): { ok: true; value: { value: number; unit: "mm" | "deg" | "" } } | { ok: false; error: { code: "BadParams"; what: string; recovery: string; sideEffects: "none"; context: Record<string, unknown> } } {
    const r = evaluate(expr, (n) => (Object.hasOwn(parameters, n) ? { value: parameters[n]!, dims: [1, 0, 0] } : { error: `unknown parameter \`${n}\`` }));
    const k = r.ok ? kindOf(r.value) : null;
    if (r.ok && (k === "length" || k === "angle" || k === "unitless")) return { ok: true, value: { value: r.value.value, unit: k === "length" ? "mm" : k === "angle" ? "deg" : "" } };
    const why = r.ok ? `the result is a ${k ?? "mixed unit"}, not a length, an angle or a number` : r.error;
    return { ok: false, error: { code: "BadParams", what: `expression \`${String(expr)}\`: ${why}`, recovery: "fix the expression", sideEffects: "none", context: { expression: String(expr) } } };
  },
  references(expr: number | string): readonly string[] {
    return typeof expr === "number" ? [] : references(expr);
  },
};
