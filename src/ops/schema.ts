// The schema builder of the command registry (docs/plans/2026-11-21-agent-interface.md, "Param meanings"): a param
// says what it means (a length, a reference to a sketch or a body), not only its type. One schema gives three things:
// the TypeScript type of the value (Infer), the check of a value an agent sent (validate, refusing with the JSON
// pointer as badParams words it), and JSON Schema 2020-12 for the catalogue overlay and, later, the MCP tools
// (toJsonSchema; every schema carries an `x-kind` naming its meaning). NuoCAD's own code, no library: the browser
// bundle gets no validator that compiles code at run time, and the refusals keep the wording of errors.ts.

import { MIN_LENGTH_MM } from "../kernel/types.js";
import { MAX_ID_CHARS } from "../log/document.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { badParams, type ErrorBase } from "./errors.js";
import { isRecord } from "../util/json.js";

/** What is wrong with a value: where (a JSON pointer below the params), what was expected there and what came. */
export interface Failure {
  readonly pointer: string;
  readonly expected: string;
  readonly got: unknown;
  /** An unknown key: the keys its object takes. */
  readonly takes?: readonly string[];
}

/** A param's meaning, as `x-kind` in the emitted JSON Schema. Reference kinds are resolved against the document before a
 *  command runs (registry.ts). */
export type SchemaKind =
  | "text" | "flag" | "one-of" | "count" | "integer" | "number" | "real" | "length" | "coordinate" | "angle" | "formula"
  | "sketch-ref" | "body-ref" | "point2" | "point3" | "object" | "record" | "array" | "tuple" | "union" | "nullable" | "literal";

export interface Schema<T> {
  /** The type a value of this schema has; never set (Infer reads it). */
  readonly "~type"?: T;
  readonly kind: SchemaKind;
  /** An optional key of the object that holds it. */
  readonly optional: boolean;
  readonly description?: string;
  /** The failure of `value` at `at`, or null. */
  check(value: unknown, at: string): Failure | null;
  /** JSON Schema 2020-12 of the value. */
  json(): Record<string, unknown>;
  /** The schemas inside a list (`item`), a tuple (`items`), a nullable (`inner`) or a union (`alternatives`), so a walk
   *  over params can reach every value (exprFields.ts evaluates the expressions in them). */
  readonly item?: Schema<unknown>;
  readonly items?: readonly Schema<unknown>[];
  readonly inner?: Schema<unknown>;
  readonly alternatives?: readonly Schema<unknown>[];
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

type Optional<S> = S & { readonly optional: true };
type Shape = Readonly<Record<string, Schema<unknown>>>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type InferObject<P extends Shape> = Simplify<
  { -readonly [K in keyof P as P[K] extends { readonly optional: true } ? never : K]: Infer<P[K]> } & {
    -readonly [K in keyof P as P[K] extends { readonly optional: true } ? K : never]?: Infer<P[K]>;
  }
>;

export interface ObjectSchema<T> extends Schema<T> {
  readonly kind: "object";
  readonly properties: Shape;
}

/** A schema from its kind, its check and its JSON. */
function make<T>(kind: SchemaKind, check: Schema<T>["check"], json: () => Record<string, unknown>, description?: string): Schema<T> {
  return {
    kind,
    optional: false,
    ...(description !== undefined ? { description } : {}),
    check,
    json: () => ({ ...json(), "x-kind": kind, ...(description !== undefined ? { description } : {}) }),
  };
}

/** A schema with the schemas inside it recorded (Schema.item and its siblings). */
function withChildren<T>(children: Pick<Schema<unknown>, "item" | "items" | "alternatives">, s: Schema<T>): Schema<T> {
  return { ...s, ...children };
}

const fail = (pointer: string, expected: string, got: unknown): Failure => ({ pointer, expected, got });
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The same schema as an optional key of its object. */
export function optional<S extends Schema<unknown>>(s: S): Optional<S> {
  return { ...s, optional: true };
}

/** The same schema with a description (the overlay and describe show it). */
export function describe<S extends Schema<unknown>>(s: S, description: string): S {
  const json = s.json;
  return { ...s, description, json: () => ({ ...json(), description }) };
}

/** A string of 1 to `max` characters (default an id's bound). */
export function text(max = MAX_ID_CHARS, description?: string): Schema<string> {
  return make("text", (v, at) => (typeof v === "string" && v.length > 0 && v.length <= max ? null : fail(at, `a non-empty string of at most ${max} characters`, v)), () => ({ type: "string", minLength: 1, maxLength: max }), description);
}

/** A formula: a number or an expression's text, which stays text until the design's parameters are put in (equation.ts). */
export function formula(max: number, description?: string): Schema<number | string> {
  const bound = (v: unknown) => v !== null && typeof v === "object" && typeof (v as { formula?: unknown }).formula === "string" && typeof (v as { values?: unknown }).values === "object";
  return make("formula", (v, at) => (finite(v) || (typeof v === "string" && v.trim().length > 0 && v.length <= max) || bound(v) ? null : fail(at, `a number, or a formula of at most ${max} characters`, v)), () => ({ anyOf: [{ type: "number" }, { type: "string", minLength: 1, maxLength: max }] }), description);
}

/** What a text says, built from parameters (words.ts): an expression's text until the parameters are put in. */
export function wordsExpression(max: number, description?: string): Schema<string> {
  const bound = (v: unknown) => v !== null && typeof v === "object" && typeof (v as { words?: unknown }).words === "string";
  return make("text", (v, at) => ((typeof v === "string" && v.trim().length > 0 && v.length <= max) || bound(v) ? null : fail(at, `a text built from parameters, of at most ${max} characters`, v)), () => ({ type: "string", minLength: 1, maxLength: max }), description);
}

/** Any string (results: a file's text, an error). */
export function string(description?: string): Schema<string> {
  return make("text", (v, at) => (typeof v === "string" ? null : fail(at, "a string", v)), () => ({ type: "string" }), description);
}

export function flag(description?: string): Schema<boolean> {
  return make("flag", (v, at) => (typeof v === "boolean" ? null : fail(at, "true or false", v)), () => ({ type: "boolean" }), description);
}

/** One of a few strings. */
export function oneOf<const V extends readonly string[]>(values: V, description?: string): Schema<V[number]> {
  return make("one-of", (v, at) => (typeof v === "string" && values.includes(v) ? null : fail(at, `one of ${values.join(", ")}`, v)), () => ({ enum: [...values] }), description);
}

/** A whole number from `min` to `max`. */
export function count(min: number, max: number, description?: string): Schema<number> {
  return make("count", (v, at) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? null : fail(at, `a whole number from ${min} to ${max}`, v)), () => ({ type: "integer", minimum: min, maximum: max }), description);
}

/** Any whole number (results). */
export function integer(description?: string): Schema<number> {
  return make("integer", (v, at) => (Number.isInteger(v) ? null : fail(at, "a whole number", v)), () => ({ type: "integer" }), description);
}

/** Any finite number (results: areas, volumes). */
export function number(description?: string): Schema<number> {
  return make("number", (v, at) => (finite(v) ? null : fail(at, "a finite number", v)), () => ({ type: "number" }), description);
}

/** A finite number that takes no expression where a builder's other numbers do (exprFields.ts walks past it): a
 *  placement's rotation entries, which upstream reads as numbers only. `expected` words its refusal. */
export function real(description?: string, expected = "a finite number"): Schema<number> {
  return make("real", (v, at) => (finite(v) ? null : fail(at, expected, v)), () => ({ type: "number" }), description);
}

/** A length in mm: finite, from MIN_LENGTH_MM to the modelling range. */
export function length(description?: string): Schema<number> {
  return make("length", (v, at) => (finite(v) && v >= MIN_LENGTH_MM && v <= MODEL_RANGE_MM ? null : fail(at, `a length in mm from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM}`, v)), () => ({ type: "number", minimum: MIN_LENGTH_MM, maximum: MODEL_RANGE_MM }), description);
}

/** A coordinate in mm: finite, within the modelling range. */
export function coordinate(description?: string): Schema<number> {
  return make("coordinate", (v, at) => (finite(v) && Math.abs(v) <= MODEL_RANGE_MM ? null : fail(at, `a coordinate in mm within ±${MODEL_RANGE_MM}`, v)), () => ({ type: "number", minimum: -MODEL_RANGE_MM, maximum: MODEL_RANGE_MM }), description);
}

/** An angle in degrees. */
export function angle(description?: string): Schema<number> {
  return make("angle", (v, at) => (finite(v) ? null : fail(at, "an angle in degrees", v)), () => ({ type: "number" }), description);
}

/** A point of a sketch, [x, y] in mm. */
export function point2(description?: string): Schema<readonly [number, number]> {
  return coordinates("point2", 2, description) as Schema<readonly [number, number]>;
}

/** A point in space, [x, y, z] in mm. */
export function point3(description?: string): Schema<readonly [number, number, number]> {
  return coordinates("point3", 3, description) as Schema<readonly [number, number, number]>;
}

function coordinates(kind: "point2" | "point3", n: number, description?: string): Schema<unknown> {
  const names = n === 2 ? "[x, y]" : "[x, y, z]";
  return make(
    kind,
    (v, at) => (Array.isArray(v) && v.length === n && v.every((x) => finite(x) && Math.abs(x) <= MODEL_RANGE_MM) ? null : fail(at, `${names} in mm within ±${MODEL_RANGE_MM}`, v)),
    () => ({ type: "array", prefixItems: Array.from({ length: n }, () => ({ type: "number" })), minItems: n, maxItems: n, items: false }),
    description,
  );
}

/** A sketch: its sketch.create step id or its name. Absent means the open sketch (registry.ts resolves it). */
export function sketchRef(description = "a sketch: its sketch.create step id or its name; default the open sketch"): Schema<string> {
  return make("sketch-ref", (v, at) => (typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS ? null : fail(at, "a sketch's sketch.create step id or its name", v)), () => ({ type: "string", minLength: 1, maxLength: MAX_ID_CHARS }), description);
}

/** A body by its name. */
export function bodyRef(description = "a body's name"): Schema<string> {
  return make("body-ref", (v, at) => (typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS ? null : fail(at, "a body's name", v)), () => ({ type: "string", minLength: 1, maxLength: MAX_ID_CHARS }), description);
}

/** Exactly this value (a result's tag). */
export function literal<const V extends string | number | boolean | null>(value: V, description?: string): Schema<V> {
  return make("literal", (v, at) => (v === value ? null : fail(at, JSON.stringify(value), v)), () => ({ const: value }), description);
}

/** The value, or null. */
export function nullable<T>(s: Schema<T>, description?: string): Schema<T | null> {
  return { ...make<T | null>("nullable", (v, at) => (v === null ? null : s.check(v, at)), () => ({ anyOf: [s.json(), { type: "null" }] }), description), inner: s };
}

/** A JSON object of any keys, only described (`object` names its keys): a design's metadata as saved, a row of a reply. */
export function anyObject(description: string): Schema<Record<string, unknown>> {
  return make("object", (v, at) => (isRecord(v) ? null : fail(at, "an object", v)), () => ({ type: "object" }), description);
}

/** An object of any keys, at most `max`, whose values are each `value` (a link's parameters, by name). */
export function record<T>(value: Schema<T>, max: number, description?: string): Schema<Record<string, T>> {
  return withChildren({ item: value }, make(
    "record",
    (v, at) => {
      if (!isRecord(v)) return fail(at, "an object", v);
      const keys = Object.keys(v);
      if (keys.length > max) return fail(at, `an object of at most ${max} names`, `${keys.length} names`);
      for (const k of keys) {
        const f = value.check(v[k], `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
        if (f) return f;
      }
      return null;
    },
    () => ({ type: "object", additionalProperties: value.json(), maxProperties: max }),
    description,
  ));
}

/** A list of `item`, `min` to `max` long. */
export function array<T>(item: Schema<T>, bounds: { min?: number; max?: number } = {}, description?: string): Schema<T[]> {
  const { min = 0, max } = bounds;
  return withChildren({ item }, make(
    "array",
    (v, at) => {
      if (!Array.isArray(v) || v.length < min || (max !== undefined && v.length > max)) return fail(at, `a list of ${min}${max !== undefined ? ` to ${max}` : " or more"} items`, Array.isArray(v) ? `${v.length} items` : v);
      for (let i = 0; i < v.length; i++) {
        const f = item.check(v[i], `${at}/${i}`);
        if (f) return f;
      }
      return null;
    },
    () => ({ type: "array", items: item.json(), ...(min ? { minItems: min } : {}), ...(max !== undefined ? { maxItems: max } : {}) }),
    description,
  ));
}

/** A list of fixed length whose items have their own schemas. */
export function tuple<const S extends readonly Schema<unknown>[]>(items: S, description?: string): Schema<{ -readonly [K in keyof S]: Infer<S[K]> }> {
  return withChildren({ items }, make(
    "tuple",
    (v, at) => {
      if (!Array.isArray(v) || v.length !== items.length) return fail(at, `a list of ${items.length} items`, v);
      for (let i = 0; i < items.length; i++) {
        const f = items[i]!.check(v[i], `${at}/${i}`);
        if (f) return f;
      }
      return null;
    },
    () => ({ type: "array", prefixItems: items.map((s) => s.json()), minItems: items.length, maxItems: items.length, items: false }),
    description,
  ));
}

/** One of several shapes; the first that accepts the value wins, and a refusal names the alternatives. */
export function union<const S extends readonly Schema<unknown>[]>(alternatives: S, expected: string, description?: string): Schema<Infer<S[number]>> {
  return withChildren({ alternatives }, make("union", (v, at) => (alternatives.some((s) => s.check(v, at) === null) ? null : fail(at, expected, v)), () => ({ anyOf: alternatives.map((s) => s.json()) }), description));
}

/** An object with these keys and no others (an unknown key is refused: a dropped key would change a design silently).
 *  Unknown keys are checked first, then the missing required ones, then each key in the order given. */
export function object<const P extends Shape>(properties: P, description?: string): ObjectSchema<InferObject<P>> {
  const keys = Object.keys(properties);
  const s = make<InferObject<P>>(
    "object",
    (v, at) => {
      if (!isRecord(v)) return fail(at || "/", "an object of named parameters", v);
      for (const [k, x] of Object.entries(v)) if (!Object.hasOwn(properties, k)) return { ...fail(`${at}/${k}`, `absent: ${at} takes ${keys.join(", ") || "no keys"}`, x), takes: keys };
      for (const k of keys) {
        const p = properties[k]!;
        if (!Object.hasOwn(v, k) || v[k] === undefined) {
          if (p.optional) continue;
          const missing = p.check(undefined, `${at}/${k}`); // a missing key fails as its schema words it
          if (missing) return missing;
          continue;
        }
        const f = p.check(v[k], `${at}/${k}`);
        if (f) return f;
      }
      return null;
    },
    () => {
      const required = keys.filter((k) => !properties[k]!.optional);
      return { type: "object", additionalProperties: false, properties: Object.fromEntries(keys.map((k) => [k, properties[k]!.json()])), ...(required.length ? { required } : {}) };
    },
    description,
  );
  return { ...s, kind: "object", properties };
}

/** An object whose listed keys are checked and which may hold others (`additionalProperties: true`): a reply that
 *  states the keys a caller relies on and may grow, as a mutation's OpResult does. */
export function openObject<const P extends Shape>(properties: P, description?: string): ObjectSchema<InferObject<P> & Record<string, unknown>> {
  const keys = Object.keys(properties);
  const s = make<InferObject<P> & Record<string, unknown>>(
    "object",
    (v, at) => {
      if (!isRecord(v)) return fail(at || "/", "an object", v);
      for (const k of keys) {
        const p = properties[k]!;
        if (!Object.hasOwn(v, k) || v[k] === undefined) {
          if (p.optional) continue;
          const missing = p.check(undefined, `${at}/${k}`);
          if (missing) return missing;
          continue;
        }
        const f = p.check(v[k], `${at}/${k}`);
        if (f) return f;
      }
      return null;
    },
    () => {
      const required = keys.filter((k) => !properties[k]!.optional);
      return { type: "object", additionalProperties: true, properties: Object.fromEntries(keys.map((k) => [k, properties[k]!.json()])), ...(required.length ? { required } : {}) };
    },
    description,
  );
  return { ...s, kind: "object", properties };
}

/** The first failure of `value` as a BadParams refusal of command `id`, or null. An unknown key names the keys the
 *  command takes, as cadops.ts's shapeError words it. */
export function validate(id: string, schema: Schema<unknown>, value: unknown): ErrorBase | null {
  const f = schema.check(value, "");
  if (!f) return null;
  const top = f.takes && f.pointer.lastIndexOf("/") === 0;
  return badParams(id, f.pointer, top ? `absent: ${id} takes ${f.takes!.join(", ") || "no params"}` : f.expected, f.got);
}

/** JSON Schema 2020-12 of a schema. */
export function toJsonSchema(schema: Schema<unknown>): Record<string, unknown> {
  return schema.json();
}
