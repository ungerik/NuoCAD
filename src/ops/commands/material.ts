// The material reads (upstream `material_list` of crates/engine/src/cmd/inspect.rs, `inspect` of cmd/materials.rs and
// cmd/material_properties.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6, MIT OR Apache-2.0, taken under MIT; see NOTICE
// and ATTRIBUTION.md). What a design's materials are and which body has which is kept by material.create, .edit, .delete
// and .assign (src/ops/materials.ts, materialops.ts); these answer from them and change nothing.

import { attempt, admitCard, directionalModulus, MATERIAL_AXES, validateCard } from "../materialCard.js";
import { directionalParams, inspectParams, listParams, validateParams } from "../material-params.js";
import { BUILT_IN, materialNamed, materialOf, materialReply, type DesignMaterial } from "../materials.js";
import { materialRefused } from "../materialops.js";
import { fail, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, literal, nullable, number, object, oneOf, openObject, optional, string, tuple } from "../schema.js";

const lookReply = object({ name: string("the look's name"), color: string('"#rrggbb"'), opacity: number("0 (clear) to 1 (opaque)") });

const validation = object({
  schema_version: integer(),
  property_kinds: array(string()),
  isotropic_moduli: nullable(object({ shear_pa: number(), bulk_pa: number() }), "worked out from an isotropic elasticity; null without one"),
  unspecified_conditions: array(string(), {}, "the properties that leave a condition open, by label (kind, then what tells repeats apart)"),
  missing_condition_fields: openObject({}, "label → the conditions left open"),
  unspecified_basis: array(string(), {}, "the properties that do not say what their value promises (minimum, typical…)"),
  source_review_required: array(string(), {}, "the sources used, by id: nobody has checked them for you"),
  analysis_solver_available: flag("always false: nothing here analyses a part"),
  rendering_properties_available: flag("always false"),
}, "what the checks found: that the numbers agree with each other, not that a source is right");

const comparison = object({
  assigned_density_kg_m3: number("the material's density, which the mass is worked out with"),
  card_density_kg_m3: number("the card's, which changes no mass"),
  relative_difference: number(),
  matches_within_relative_tolerance: flag(),
  relative_tolerance: number(),
});

export const materialList = defineCommand({
  id: "material.list",
  effects: "read-only",
  summary: "The materials a body can be given: the built-in ones with their densities, and those the design defines.",
  params: listParams,
  result: object({
    materials: array(object({
      name: string(),
      density_g_cm3: number("g/cm³"),
      appearance: optional(nullable(lookReply)),
      user: optional(literal(true, "a material the design defines (material.edit, material.delete)")),
      physical_card: optional(openObject({}, "its engineering card")),
      physical_validation: optional(validation),
      density_comparison: optional(comparison),
    })),
  }),
  supported: ["upstream's thirteen built-in materials and Default (1.29 g/cm³), what a body without a material weighs as", "the design's own (material.create)"],
  rejected: ["material libraries (library.* is not ported)"],
  read: (_, doc) => ok({ materials: [...BUILT_IN.map((m) => ({ name: m.name, density_g_cm3: m.density })), ...[...doc.state.materials.own.values()].map((m) => structuredClone(materialReply(m)))] }),
});

export const materialInspect = defineCommand({
  id: "material.inspect",
  effects: "read-only",
  summary: "One material: its density, the look its bodies show, and its engineering card with what the card leaves open.",
  params: inspectParams,
  result: object({
    name: string(),
    density_g_cm3: number("g/cm³"),
    appearance: nullable(lookReply, "the look a body shows when nothing else gives it one"),
    user: flag("whether the design defines it"),
    physical_card: nullable(openObject({}), "null: no engineering data, which means unknown"),
    physical_validation: nullable(validation),
    density_comparison: nullable(comparison),
  }),
  supported: ["a built-in material or one of the design, whatever the case of its name"],
  read: (p, doc) => {
    const t = doc.state.materials;
    const ref = materialNamed(t, p.material);
    if (!ref) return fail(materialRefused("material.inspect", "/material", `unknown material \`${p.material}\` (see material.list)`, p.material));
    const m = materialOf(t, ref)!;
    const own = "step" in ref ? structuredClone(materialReply(m as DesignMaterial)) : null;
    return ok({
      name: m.name,
      density_g_cm3: m.density,
      appearance: m.look && { ...m.look },
      user: own !== null,
      physical_card: (own?.physical_card ?? null) as Record<string, unknown> | null,
      physical_validation: (own?.physical_validation ?? null) as never,
      density_comparison: own?.density_comparison ?? null,
    });
  },
});

export const materialValidate = defineCommand({
  id: "material.properties.validate",
  effects: "read-only",
  summary: "Checks an engineering card (densities, strengths, stiffness and thermal values with their sources) and says what it leaves open; saves nothing.",
  params: validateParams,
  result: object({ valid: literal(true), validation }),
  supported: ["card schemas 1, 2 and 3, values in SI units"],
  rejected: ["an analysis with the card's values (there is no solver)"],
  read: (p) => {
    const r = attempt(() => ({ validation: validateCard(admitCard(p.card)) }));
    return "error" in r ? fail(materialRefused("material.properties.validate", "/card", r.error)) : ok({ valid: true as const, validation: r.validation as never });
  },
});

export const materialDirectional = defineCommand({
  id: "material.properties.directional",
  effects: "read-only",
  summary: "Young's modulus of an engineering card along a direction in the card's own axes (along the grain of wood, across a printed part's layers).",
  params: directionalParams,
  result: object({
    direction: tuple([number(), number(), number()], "the direction as a unit vector"),
    axes: nullable(oneOf(MATERIAL_AXES), "which axes the card's are; null: the same in every direction"),
    young_modulus_pa: number(),
    validation,
  }),
  supported: ["isotropic and orthotropic elasticity"],
  rejected: ["a direction in a body's axes (a card is not laid on a body)", "a load on a part (there is no solver)"],
  read: (p) => {
    const r = attempt(() => directionalModulus(admitCard(p.card), p.direction));
    return "error" in r ? fail(materialRefused("material.properties.directional", r.error.startsWith("direction") ? "/direction" : "/card", r.error)) : ok(r as never);
  },
});
