// The schema builder of the command registry (src/ops/schema.ts): each builder's check, the JSON pointer and wording of
// a refusal, unknown and missing keys, and the JSON Schema it emits, compiled by ajv and compared with validate on the
// same values (docs/plans/2026-11-21-agent-interface.md, stage 1, criteria 3 and 6).

import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { MIN_LENGTH_MM } from "../src/kernel/types.js";
import { MODEL_RANGE_MM } from "../src/sketch/model.js";
import { DEFINITIONS } from "../src/ops/commands/index.js";
import { array, bodyRef, count, describe as described, flag, length, literal, nullable, object, oneOf, optional, point2, point3, sketchRef, text, toJsonSchema, tuple, union, validate, type Infer } from "../src/ops/schema.js";

const ajv = new Ajv2020({ strict: false });

describe("schema builders", () => {
  // Value: protects=each builder accepts what its meaning allows and refuses the rest with the pointer of the bad value;
  // fails_when=a bound is off by one (MIN_LENGTH_MM, the modelling range, a count's max), a point takes a third
  // coordinate, or a nested pointer loses its path; why_new=the builder is new; seam=validate; no_claim=reference
  // resolution (tests/registry.test.ts).
  it("checks values by meaning and points at the bad one", () => {
    const s = object({ n: count(3, 200), d: length(), p: point2(), q: optional(point3()), m: oneOf(["a", "b"]), f: optional(flag()), list: optional(array(text(), { min: 1, max: 2 })) });
    const good = { n: 3, d: MIN_LENGTH_MM, p: [0, MODEL_RANGE_MM], m: "a" };
    expect(validate("x.y", s, good)).toBeNull();
    const at = (v: unknown) => validate("x.y", s, v)?.context["pointer"];
    expect(at({ ...good, n: 201 })).toBe("/n");
    expect(at({ ...good, n: 3.5 })).toBe("/n");
    expect(at({ ...good, d: MIN_LENGTH_MM / 2 })).toBe("/d");
    expect(at({ ...good, d: Number.NaN })).toBe("/d");
    expect(at({ ...good, p: [0, MODEL_RANGE_MM * 2] })).toBe("/p");
    expect(at({ ...good, p: [0, 0, 0] })).toBe("/p");
    expect(at({ ...good, q: [0, 0] })).toBe("/q");
    expect(at({ ...good, m: "c" })).toBe("/m");
    expect(at({ ...good, f: 1 })).toBe("/f");
    expect(at({ ...good, list: [] })).toBe("/list");
    expect(at({ ...good, list: ["ok", 7] })).toBe("/list/1");
  });

  // Value: protects=an unknown key is refused first, at its own pointer, naming the keys the command takes as cadops.ts's
  // shapeError does; a missing required key is refused at its pointer; a non-object is refused at "/"; fails_when=an
  // unknown key is dropped silently (it would change a design) or the wording drifts from badParams; why_new=the builder
  // is new; seam=validate; no_claim=keys of nested objects beyond one level (none of the four reads has one).
  it("refuses unknown keys, missing keys and non-objects as badParams words them", () => {
    const s = object({ sketch: optional(sketchRef()), body: bodyRef() });
    const unknown = validate("sketch.inspect", s, { skech: "x", body: "B" })!;
    expect(unknown).toMatchObject({ code: "BadParams", sideEffects: "none", context: { pointer: "/skech", expected: "absent: sketch.inspect takes sketch, body", got: "x" } });
    expect(validate("c", s, {})?.context).toMatchObject({ pointer: "/body", expected: "a body's name" });
    expect(validate("c", s, [])?.context).toMatchObject({ pointer: "/", expected: "an object of named parameters" });
    expect(validate("c", s, null)?.context["pointer"]).toBe("/");
    expect(validate("c", object({}), { a: 1 })?.context["expected"]).toBe("absent: c takes no params");
    // An optional key sent as undefined is absent, as JSON would carry it.
    expect(validate("c", s, { body: "B", sketch: undefined })).toBeNull();
  });

  // Value: protects=unions, tuples, nullables and literals accept exactly their alternatives; fails_when=a union accepts
  // a value no alternative takes, a tuple takes extra items, or null slips through a non-nullable; why_new=the result
  // schemas of sketch.inspect use all four; seam=validate; no_claim=none.
  it("checks unions, tuples, nullables and literals", () => {
    const s = object({ u: union([object({ curves: array(text()) }), object({ point: point2() })], "{curves} or {point}"), t: tuple([text(), count(0, 9)]), n: nullable(text()), l: literal("line") });
    const good = { u: { point: [1, 2] }, t: ["a", 3], n: null, l: "line" };
    expect(validate("c", s, good)).toBeNull();
    expect(validate("c", s, { ...good, u: { curves: ["l1"] }, n: "x" })).toBeNull();
    expect(validate("c", s, { ...good, u: { curves: ["l1"], point: [0, 0] } })?.context).toMatchObject({ pointer: "/u", expected: "{curves} or {point}" });
    expect(validate("c", s, { ...good, t: ["a", 3, 4] })?.context["pointer"]).toBe("/t");
    expect(validate("c", s, { ...good, t: ["a", 10] })?.context["pointer"]).toBe("/t/1");
    expect(validate("c", s, { ...good, n: 3 })?.context["pointer"]).toBe("/n");
    expect(validate("c", s, { ...good, l: "arc" })?.context["pointer"]).toBe("/l");
  });

  // Value: protects=Infer gives the TypeScript type a schema checks: optional keys optional, required keys required;
  // fails_when=Infer makes every key optional (a read would then have to check its own params) or drops one;
  // why_new=the builder is new; seam=the type checker (tsc runs on tests/); no_claim=runtime behaviour.
  it("infers the type of a schema", () => {
    const s = object({ a: text(), b: optional(count(0, 1)), c: nullable(text()) });
    const v: Infer<typeof s> = { a: "x", c: null };
    // @ts-expect-error a is required
    const missing: Infer<typeof s> = { c: null };
    expect([v, missing].length).toBe(2);
  });
});

describe("JSON Schema emission", () => {
  // Value: protects=every schema the builder emits compiles as JSON Schema 2020-12, objects say additionalProperties false
  // and list their required keys, each schema names its meaning in x-kind, and a description travels; fails_when=the
  // overlay gets a schema an MCP client or the API would reject, or an object lets unknown keys through;
  // why_new=toJsonSchema is new; seam=ajv (strict: false for x-kind, as scripts/count-tool-tokens.ts); no_claim=that a
  // client renders the descriptions.
  it("emits schemas ajv compiles, for every definition", () => {
    for (const d of DEFINITIONS) {
      for (const s of [d.params, d.result]) {
        const json = toJsonSchema(s);
        expect(ajv.validateSchema(json), `${d.id}: ${ajv.errorsText(ajv.errors)}`).toBe(true);
        expect(() => ajv.compile(json)).not.toThrow();
      }
      expect(toJsonSchema(d.params)).toMatchObject({ type: "object", additionalProperties: false, "x-kind": "object" });
    }
    const s = object({ a: described(text(), "the a"), b: optional(sketchRef()) });
    expect(toJsonSchema(s)).toMatchObject({ required: ["a"], properties: { a: { type: "string", description: "the a", "x-kind": "text" }, b: { "x-kind": "sketch-ref" } } });
    expect(toJsonSchema(object({ b: optional(flag()) }))).not.toHaveProperty("required");
  });

  // Value: protects=validate and ajv on the emitted schema agree on what sketch.inspect and sketch.solve take (3 valid and
  // 5 invalid param objects each), so the schema an agent reads is the rule the runtime applies; fails_when=the emitted
  // schema says more or less than the check (a bound only one of them has, additionalProperties missing);
  // why_new=criterion 6 of the plan; seam=ajv; no_claim=inspect.measure and sketch.export_dxf, whose own checks accept
  // what their schema does not say (null, any case of units).
  it("agrees with ajv on the params of sketch.inspect and sketch.solve", () => {
    const valid = [{}, { sketch: "Bracket" }, { sketch: "01M7Z4JP14HKEJ39MSDJA1BER9" }];
    const invalid: unknown[] = [{ sketch: 7 }, { sketch: "" }, { skech: "x" }, { sketch: "x".repeat(201) }, [], { sketch: null }];
    for (const id of ["sketch.inspect", "sketch.solve"]) {
      const d = DEFINITIONS.find((x) => x.id === id)!;
      const check = ajv.compile(toJsonSchema(d.params));
      for (const v of valid) expect([validate(id, d.params, v), check(v)], JSON.stringify(v)).toEqual([null, true]);
      for (const v of invalid) {
        expect(validate(id, d.params, v), JSON.stringify(v)).not.toBeNull();
        expect(check(v), JSON.stringify(v)).toBe(false);
      }
    }
  });
});
