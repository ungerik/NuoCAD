// The checks of an engineering card (src/ops/materialCard.ts) against upstream's own cases and values:
// crates/doc/src/physical_material_tests.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under
// MIT). Pure functions, so no kernel is loaded.

import { describe, expect, it } from "vitest";
import { admitCard, checkElasticity, directionalModulus, neededVersion, propertyLabel, validateCard } from "../src/ops/materialCard.js";

type Json = Record<string, unknown>;
const DENSITY = { kind: "density", kg_m3: 600 };
const TENSILE = { kind: "tensile_strength", pa: 5e7 };
const SOURCE = { id: "test", title: "Analytic synthetic data, not a material specification", kind: "illustrative", license: "MIT OR Apache-2.0" };

const card = (...data: Json[]): Json => ({ schema_version: 1, designation: "Original synthetic fixture", family: "wood", sources: [SOURCE], properties: data.map((d) => ({ data: d, source_id: "test" })) });
const cardOf = (schema_version: number, properties: Json[]): Json => ({ ...card(DENSITY), schema_version, properties });
const property = (data: Json, direction?: string | null, basis?: string | null): Json => ({ data, source_id: "test", ...(direction ? { conditions: { direction } } : {}), ...(basis ? { basis } : {}) });
const isotropic = (young_modulus_pa: number, poisson_ratio: number): Json => ({ kind: "elasticity", model: { symmetry: "isotropic", young_modulus_pa, poisson_ratio } });
const orthotropic = (young_moduli_pa: number[], poisson_ratios: number[], shear_moduli_pa = [4e9, 4e9, 4e9]): Json => ({ kind: "elasticity", model: { symmetry: "orthotropic", axes: "wood_lrt", young_moduli_pa, shear_moduli_pa, poisson_ratios } });
const valid = (c: unknown) => validateCard(admitCard(c));
const takes = (c: unknown): boolean => {
  try {
    valid(c);
    return true;
  } catch {
    return false;
  }
};
const refusal = (c: unknown): string => {
  try {
    valid(c);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a refusal");
};
const labels = (version: number, properties: Json[]) => admitCard(cardOf(version, properties)).properties.map(propertyLabel);
const relative = (a: number, b: number) => expect(Math.abs(a / b - 1)).toBeLessThan(1e-13);

describe("stiffness", () => {
  it("gives the isotropic moduli in closed form and refuses unstable or unusable values", () => {
    expect(valid(card(isotropic(12e9, 0.25))).isotropic_moduli).toEqual({ shear_pa: 4.8e9, bulk_pa: 8e9 });
    expect(valid(card(isotropic(12e9, -0.5))).isotropic_moduli).toEqual({ shear_pa: 12e9, bulk_pa: 2e9 });
    for (const nu of [-2, -1, 0.5, 0.6]) expect(takes(card(isotropic(12e9, nu))), `ν ${nu}`).toBe(false);
    for (const e of [0, -1, 1e16]) expect(takes(card(isotropic(e, 0.25))), `E ${e}`).toBe(false);
    for (const e of [NaN, 1e-309]) expect(() => checkElasticity({ symmetry: "isotropic", young_modulus_pa: e, poisson_ratio: 0.25 })).toThrow();
  });

  it("holds an orthotropic stiffness to reciprocity and full positive definiteness", () => {
    const e3 = (e: number) => [e, e, e];
    const cases: [number[], number[], boolean][] = [
      [e3(12e9), e3(0.25), true],
      // A ratio may exceed 0.5: the reciprocal one is 0.08 here.
      [[10e9, 1e9, 1e9], [0.8, 0, 0], true],
      // Every 2×2 minor is positive, the determinant is not.
      [e3(12e9), e3(0.6), false],
      [[10e9, 1e9, 1e9], [4, 0, 0], false],
      [[0, 1e9, 1e9], e3(0), false],
      // The units of the moduli do not decide it.
      [e3(12), e3(0.25), true],
      [[1e-300, 1e15, 1], e3(0), true],
      [[1e-309, 1, 1], e3(0), false],
    ];
    for (const [e, nu, ok] of cases) expect(takes(card(orthotropic(e, nu))), `E ${e} ν ${nu}`).toBe(ok);
    expect(takes(card(orthotropic(e3(12e9), e3(0.25), [4e9, 0, 4e9])))).toBe(false);
  });

  it("works out Young's modulus along a direction: the same every way for an isotropic card, the axes' own for wood", () => {
    const iso = admitCard(card(isotropic(12e9, 0.25)));
    const same = admitCard(card(orthotropic([12e9, 12e9, 12e9], [0.25, 0.25, 0.25], [4.8e9, 4.8e9, 4.8e9])));
    for (const d of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 2, 3], [-1, 2, -3], [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE], [1e-320, 1e-320, 1e-320]] as [number, number, number][]) {
      const a = directionalModulus(iso, d), b = directionalModulus(same, d);
      expect(a.young_modulus_pa).toBe(12e9);
      relative(b.young_modulus_pa, 12e9);
      expect([a.axes, b.axes]).toEqual([null, "wood_lrt"]);
      relative(Math.hypot(...a.direction), 1);
    }
    const wood = admitCard(card(orthotropic([12e9, 3e9, 1e9], [0.2, 0.1, 0.02])));
    for (const [d, e] of [[[1, 0, 0], 12e9], [[0, 1, 0], 3e9], [[0, 0, 1], 1e9]] as [[number, number, number], number][]) relative(directionalModulus(wood, d).young_modulus_pa, e);
  });

  it("couples shear and the reciprocal ratios between the axes", () => {
    const m = admitCard(card(orthotropic([12e9, 3e9, 1e9], [0.2, 0.1, 0.02], [2e9, 1e9, 0.5e9])));
    // For n = (1, 1, 0)/√2: 1/E(n) = (S11 + S22 + 2·S12 + 1/G12)/4.
    const expected = 4 / (1 / 12e9 + 1 / 3e9 - (2 * 0.2) / 12e9 + 1 / 2e9);
    for (const d of [[1, 1, 0], [-2, 2, 0], [1e200, 1e200, 0]] as [number, number, number][]) {
      const r = directionalModulus(m, d);
      relative(r.young_modulus_pa, expected);
      expect(r.validation.source_review_required).toEqual(["test"]);
      expect(r.validation.analysis_solver_available).toBe(false);
    }
    // The tensor contracted by hand in a direction off every axis.
    const [x, y, z] = [2 / 3, -1 / 3, 2 / 3];
    const inverse = x ** 4 / 12e9 + y ** 4 / 3e9 + z ** 4 / 1e9 + x * x * y * y * (1 / 2e9 - (2 * 0.2) / 12e9) + y * y * z * z * (1 / 1e9 - (2 * 0.1) / 3e9) + z * z * x * x * (1 / 0.5e9 - (2 * 0.02) / 1e9);
    relative(directionalModulus(m, [2, -1, 2]).young_modulus_pa, 1 / inverse);
  });

  it("refuses a direction that is none, and a card without stiffness", () => {
    const m = admitCard(card(isotropic(12e9, 0.25)));
    for (const d of [[0, 0, 0], [NaN, 0, 1], [0, Infinity, 0]] as [number, number, number][]) expect(() => directionalModulus(m, d)).toThrow();
    expect(() => directionalModulus(admitCard(card(DENSITY)), [1, 0, 0])).toThrow();
  });
});

describe("what a card leaves open", () => {
  it("names the conditions each family needs and invents none", () => {
    for (const [family, extra] of [["wood", ["moisture_dry_basis_kg_kg"]], ["polymer", ["strain_rate_per_s"]], ["glass", []], ["metal", []], ["other", []]] as [string, string[]][]) {
      const c: Json = { ...card(DENSITY), family }, need = ["temperature_k", "state", ...extra];
      const r = valid(c);
      expect(r.missing_condition_fields).toEqual({ density: need });
      expect([r.unspecified_conditions, r.source_review_required, r.unspecified_basis]).toEqual([["density"], ["test"], ["density"]]);
      expect([r.isotropic_moduli, r.analysis_solver_available, r.rendering_properties_available]).toEqual([null, false, false]);
      const conditions: Json = { temperature_k: 293.15, state: "synthetic", moisture_dry_basis_kg_kg: 0, strain_rate_per_s: 1 };
      const full = (skip?: string) => ({ ...c, properties: [{ data: DENSITY, source_id: "test", conditions: Object.fromEntries(Object.entries(conditions).filter(([k]) => k !== skip)) }] });
      expect(valid(full()).missing_condition_fields).toEqual({});
      for (const field of need) expect(valid(full(field)).missing_condition_fields, `${family} without ${field}`).toEqual({ density: [field] });
      expect(valid({ ...c, properties: [] }).unspecified_conditions).toEqual([]);
    }
  });

  it("names each of a repeated kind's values", () => {
    const r = valid(cardOf(2, [property(TENSILE, "xy", "typical"), property(TENSILE, "z"), property({ kind: "heat_deflection", k: 328.15 }, null, "typical")]));
    const wood = ["temperature_k", "state", "moisture_dry_basis_kg_kg"];
    expect(r.missing_condition_fields).toEqual({ "heat_deflection:typical": [...wood, "load_pa"], "tensile_strength:xy:typical": wood, "tensile_strength:z": wood });
    expect(r.unspecified_conditions).toEqual(["tensile_strength:xy:typical", "tensile_strength:z", "heat_deflection:typical"]);
    expect(r.unspecified_basis).toEqual(["tensile_strength:z"]);
    expect(r.property_kinds).toEqual(["heat_deflection", "tensile_strength"]);
  });
});

describe("a card's version", () => {
  it("writes a version 1 card with upstream's exact fields and order", () => {
    const c = card(DENSITY, isotropic(12e9, 0.25));
    (c["properties"] as Json[])[1]!["conditions"] = { temperature_k: 293.15, state: "synthetic" };
    // Upstream's bytes, but for its `.0` on whole numbers, which JSON.stringify does not write.
    expect(JSON.stringify(admitCard(c))).toBe(
      `{"schema_version":1,"designation":"Original synthetic fixture","family":"wood","sources":[{"id":"test",` +
        `"title":"Analytic synthetic data, not a material specification","kind":"illustrative","license":"MIT OR Apache-2.0",` +
        `"reference":null}],"properties":[{"data":{"kind":"density","kg_m3":600},"source_id":"test","conditions":` +
        `{"temperature_k":null,"moisture_dry_basis_kg_kg":null,"strain_rate_per_s":null,"state":null}},{"data":{"kind":"elasticity",` +
        `"model":{"symmetry":"isotropic","young_modulus_pa":12000000000,"poisson_ratio":0.25}},"source_id":"test","conditions":` +
        `{"temperature_k":293.15,"moisture_dry_basis_kg_kg":null,"strain_rate_per_s":null,"state":"synthetic"}}]}`,
    );
  });

  it("is the lowest that holds what the card says", () => {
    const plain = cardOf(1, [property(TENSILE)]);
    const second: [Json, string][] = [
      [cardOf(1, [property(TENSILE, null, "typical")]), "a basis"],
      [cardOf(1, [property(TENSILE, "z")]), "a direction"],
      [cardOf(1, [{ ...property(TENSILE), conditions: { method: "ISO 527-2, 1A" } }]), "a test method"],
      [cardOf(1, [property({ kind: "elongation_break", ratio: 0.58 })]), "elongation_break"],
      [cardOf(1, [property({ kind: "tensile_modulus", pa: 3e9 })]), "tensile_modulus"],
      [{ ...plain, description: "A plain\nparagraph." }, "a description"],
      [{ ...plain, designations: ["1.4401", "AISI 316"] }, "other designations"],
      [{ ...plain, similar_to: ["SUS316"] }, "similar designations"],
    ];
    for (const [v1, what] of second) {
      expect(refusal(v1)).toContain(what);
      expect(refusal(v1)).toContain("schema_version 2");
      const read = admitCard({ ...v1, schema_version: 2 });
      expect([validateCard(read).schema_version, neededVersion(read)], what).toEqual([2, 2]);
      expect(admitCard(JSON.parse(JSON.stringify(read))), what).toEqual(read);
    }
    expect([valid(plain).schema_version, neededVersion(admitCard(plain))]).toEqual([1, 1]);
    expect(refusal({ ...plain, schema_version: 2 })).toContain("fits schema_version 1");
    expect(refusal({ ...plain, schema_version: 0 })).toContain("expected 1, 2 or 3");
  });

  it("3 holds the design values of wrought metal", () => {
    const bearing = (kind: string, edge_distance_ratio: number) => ({ kind, pa: 4.6e8, edge_distance_ratio });
    const fcy = { kind: "compressive_yield_strength", pa: 2.4e8 };
    const third: [Json, string][] = [
      [property(fcy), "compressive_yield_strength"],
      [property(bearing("bearing_ultimate_strength", 1.5)), "bearing_ultimate_strength"],
      [property(bearing("bearing_yield_strength", 2)), "bearing_yield_strength"],
      [property({ kind: "compression_modulus", pa: 7e10 }), "compression_modulus"],
      [property({ kind: "shear_modulus", pa: 2.7e10 }), "shear_modulus"],
      [property(TENSILE, "long_transverse"), "a grain direction"],
      [property(TENSILE, "short_transverse"), "a grain direction"],
      [{ ...property(TENSILE), conditions: { product_form: "sheet" } }, "a product form"],
      [{ ...property(TENSILE), conditions: { thickness_max_m: 0.0063 } }, "a thickness range"],
    ];
    for (const [p, what] of third) {
      for (const older of [1, 2]) {
        expect(refusal(cardOf(older, [p])), `${what} in ${older}`).toContain(what);
        expect(refusal(cardOf(older, [p]))).toContain("schema_version 3");
      }
      const read = admitCard(cardOf(3, [p]));
      expect([validateCard(read).schema_version, neededVersion(read)], what).toEqual([3, 3]);
      expect(admitCard(JSON.parse(JSON.stringify(read))), what).toEqual(read);
    }
    expect(refusal(cardOf(3, [property(TENSILE, "longitudinal", "a_basis")]))).toContain("fits schema_version 2");
    expect(refusal(cardOf(4, [property(fcy)]))).toContain("expected 1, 2 or 3");
    const bru = [property(bearing("bearing_ultimate_strength", 1.5), null, "a_basis"), property(bearing("bearing_ultimate_strength", 2), null, "a_basis"), property(bearing("bearing_ultimate_strength", 2), null, "b_basis")];
    expect(takes(cardOf(3, bru))).toBe(true);
    expect(labels(3, bru)).toEqual(["bearing_ultimate_strength:e_d_1.5:a_basis", "bearing_ultimate_strength:e_d_2:a_basis", "bearing_ultimate_strength:e_d_2:b_basis"]);
    expect(refusal(cardOf(3, [property(bearing("bearing_yield_strength", 1.5)), property(bearing("bearing_yield_strength", 1.5))]))).toContain("edge distance");
    for (const [ratio, ok] of [[0, false], [1.5, true], [100, true], [101, false]] as [number, boolean][]) expect(takes(cardOf(3, [property(bearing("bearing_yield_strength", ratio))])), `e/D ${ratio}`).toBe(ok);
    const range = (thickness_min_m: number | null, thickness_max_m: number) => cardOf(3, [{ ...property(TENSILE), conditions: { product_form: "plate", thickness_min_m, thickness_max_m } }]);
    expect(takes(range(0.00025, 0.0063)) && takes(range(0.0063, 0.0063))).toBe(true);
    expect(refusal(range(0.0063, 0.00025))).toContain("thickness_min_m is above thickness_max_m");
    for (const [a, b] of [[0, 0.001], [-0.001, 0.001], [0.001, 10.5], [null, 0]] as [number | null, number][]) expect(takes(range(a, b)), `${a} to ${b}`).toBe(false);
    expect(refusal(cardOf(3, [{ ...property(TENSILE), conditions: { product_form: "foam" } }]))).toContain("unknown variant");
  });

  it("3 holds more than 32 values, and 64 are the most", () => {
    const directions = ["axis1", "axis2", "axis3", "longitudinal", "radial", "tangential", "xy", "xz", "z"];
    const bases = ["minimum", "typical", "nominal", "characteristic", "a_basis", "b_basis", "maximum"];
    const all = [...directions.flatMap((d) => bases.map((b) => property(TENSILE, d, b))), property(TENSILE), property(TENSILE, null, "typical")];
    expect(valid(cardOf(2, all.slice(0, 32))).schema_version).toBe(2);
    expect(refusal(cardOf(3, all.slice(0, 32)))).toContain("fits schema_version 2");
    for (const n of [33, 64]) {
      expect(refusal(cardOf(2, all.slice(0, n)))).toMatch(/more than 32 properties.*schema_version 3/);
      expect(valid(cardOf(3, all.slice(0, n))).schema_version).toBe(3);
    }
    expect(all).toHaveLength(65);
    expect(takes(cardOf(3, all))).toBe(false);
  });
});

describe("what a card may hold", () => {
  it("one value of a kind, unless direction, basis, load or scale tell them apart", () => {
    const layers = [property(TENSILE, "xy", "typical"), property(TENSILE, "z", "typical")];
    expect(takes(cardOf(2, layers))).toBe(true);
    expect(labels(2, layers)).toEqual(["tensile_strength:xy:typical", "tensile_strength:z:typical"]);
    expect(refusal(cardOf(2, [property(TENSILE, "z"), property(TENSILE, "z")]))).toContain("two tensile_strength:z values");
    expect(refusal(cardOf(2, [property(TENSILE, "z"), { ...property(TENSILE), conditions: { direction: "z", temperature_k: 373.15 } }]))).toContain("temperature tables come later");
    expect(refusal(cardOf(2, [property(DENSITY, "z")]))).toContain("takes no direction");
    expect(refusal(cardOf(2, [property(DENSITY, null, "minimum"), property(DENSITY, null, "typical")]))).toContain("holds one");
    const hdt = (load_pa: number | null) => property({ kind: "heat_deflection", k: 328.15, load_pa }, null, "typical");
    expect(takes(cardOf(2, [hdt(0.45e6), hdt(1.8e6)]))).toBe(true);
    expect(labels(2, [hdt(1.8e6)])).toEqual(["heat_deflection:1800000_pa:typical"]);
    expect(refusal(cardOf(2, [hdt(null), hdt(null)]))).toContain("two heat_deflection:typical values");
    const shore = (scale: string) => property({ kind: "hardness", scale, value: 60 });
    expect(takes(cardOf(2, [shore("shore_a"), shore("shore_d")]))).toBe(true);
    expect(labels(2, [shore("shore_a")])).toEqual(["hardness:shore_a"]);
  });

  it("values within their bounds", () => {
    const one = (data: Json, version = 2) => takes(cardOf(version, [property(data)]));
    for (const [ratio, ok] of [[0, false], [0.58, true], [100, true], [101, false]] as [number, boolean][]) expect(one({ kind: "elongation_break", ratio }), `elongation ${ratio}`).toBe(ok);
    for (const [scale, value, ok] of [["shore_a", 0, true], ["shore_a", 101, false], ["shore_d", 100, true], ["rockwell_c", 101, false], ["rockwell_b", 130, true], ["rockwell_b", 131, false], ["brinell", 0, false], ["vickers", 1e5, true], ["vickers", 1.1e5, false]] as [string, number, boolean][])
      expect(one({ kind: "hardness", scale, value }), `${scale} ${value}`).toBe(ok);
    expect(refusal(cardOf(2, [property({ kind: "hardness", scale: "janka", value: 4000 })]))).toContain("unknown variant");
    expect([one({ kind: "heat_deflection", k: 0 }), one({ kind: "heat_deflection", k: 328.15, load_pa: 0 }), one({ kind: "heat_deflection", k: 328.15, load_pa: 8e6 })]).toEqual([false, false, true]);
    for (const kind of ["proof_stress", "flexural_strength", "flexural_modulus", "tensile_modulus"]) expect([one({ kind, pa: 5.8e8 }), one({ kind, pa: -1 }), one({ kind, pa: 1e16 })], kind).toEqual([true, false, false]);
    for (const kind of ["tensile_strength", "compressive_strength", "yield_strength", "shear_strength"]) expect([one({ kind, pa: 1e8 }, 1), one({ kind, pa: -1 }, 1)], kind).toEqual([true, false]);
    // A material may shrink as it warms; none conducts heat backwards.
    expect(one({ kind: "thermal_expansion", per_k: [-1e-6, 0, 2e-6], axes: "material123" }, 1)).toBe(true);
    expect(one({ kind: "thermal_conductivity", w_m_k: [1, 0, 1], axes: "material123" }, 1)).toBe(false);
    expect(one({ kind: "specific_heat", j_kg_k: 500 }, 1)).toBe(true);
  });

  it("texts within their lengths, without control characters", () => {
    const base = cardOf(2, [property(TENSILE, null, "typical")]);
    expect(takes({ ...base, description: "Line one.\r\n\tLine two." })).toBe(true);
    for (const description of ["A\u0000B", "\u001b[31m", " \n ", "x".repeat(4097)]) expect(takes({ ...base, description })).toBe(false);
    expect(takes({ ...base, designations: ["x".repeat(128)] })).toBe(true);
    expect(takes({ ...base, designations: ["x".repeat(129)] })).toBe(false);
    expect(takes({ ...base, similar_to: Array(33).fill("SUS316") })).toBe(false);
    expect(takes({ ...base, similar_to: ["new\nline"] })).toBe(false);
    const method = (n: number) => cardOf(2, [{ ...property(TENSILE, null, "typical"), conditions: { method: "m".repeat(n) } }]);
    expect([takes(method(256)), takes(method(257))]).toEqual([true, false]);
  });

  it("no unknown field, unknown or repeated source, or oversized value", () => {
    const good = card(isotropic(12e9, 0.25)), p = (good["properties"] as Json[])[0]!;
    expect(takes(good)).toBe(true);
    const bad: unknown[] = [
      card({ kind: "elasticity", model: { ...(isotropic(12e9, 0.25)["model"] as Json), young_modulus_mpa: 12 } }),
      { ...good, properties: [{ ...p, source_id: "unknown" }] },
      { ...good, properties: [p, p] },
      { ...good, sources: [SOURCE, SOURCE] },
      { ...good, schema_version: 3 },
      { ...good, designation: "x".repeat(257) },
      { ...good, properties: [{ ...p, conditions: { moisture_dry_basis_kg_kg: -1 } }] },
      Array(33).fill(null),
      "x".repeat(256 * 1024 + 1),
      Array.from({ length: 14 }).reduce<unknown>((v) => [v], null),
    ];
    bad.forEach((b, i) => expect(takes(b), `case ${i}`).toBe(false));
  });
});
