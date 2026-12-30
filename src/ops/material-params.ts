// The params of the material commands (upstream crates/engine/src/schema/materials.rs, material_properties.rs and
// component.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6; materials.ts and materialCard.ts have the rules the schemas
// cannot say). A light module (schemas only), so describe_command and the UI read them without the kernel.

import { colorSchema } from "./appearance-params.js";
import { MAX_LOOK_NAME } from "./appearance.js";
import { FAMILIES, PROPERTY_KINDS } from "./materialCard.js";
import { MAX_BODY_MASS, MAX_DENSITY, MAX_MATERIAL_BODIES, MAX_MATERIAL_NAME_BYTES, MAX_OVERRIDE_MASS } from "./materials.js";
import { array, bodyRef, flag, integer, nullable, number, object, openObject, optional, point3, text, tuple, union } from "./schema.js";

const materialName = (what: string) => text(MAX_MATERIAL_NAME_BYTES * 4, what);
const componentRef = (what: string) => union([text(200), integer()], "a component id or name", what);

/** A card: its fields and values are checked by materialCard.ts, which says what is wrong in upstream's words. */
export const cardSchema = openObject(
  {},
  `an engineering card, values in SI units with the source of each: {schema_version: 1, 2 or 3 (the lowest that holds the card), designation, family: ${FAMILIES.join("|")}, sources: [{id, title, kind: user_supplied|measurement|public_reference|illustrative, license?, reference?}], properties: [{data: {kind, …}, source_id, conditions?, basis?}]}. Kinds: ${PROPERTY_KINDS.join(", ")}. E.g. {kind: "density", kg_m3: 2700}, {kind: "yield_strength", pa: 2.75e8}, {kind: "elasticity", model: {symmetry: "isotropic", young_modulus_pa: 6.9e10, poisson_ratio: 0.33}}`,
);

const look = {
  appearance: optional(nullable(text(MAX_LOOK_NAME * 4, "the look its bodies show when nothing else gives them one: a library appearance's name (appearance.library)"))),
  color: optional(nullable(colorSchema, "or a colour, \"#rrggbb\" or [r, g, b] with values 0–255; null: no look")),
  opacity: optional(nullable(number("0 (clear) to 1 (opaque); alone it changes the look the material has"))),
};
const DENSITY = `the density in g/cm³ its bodies' mass is worked out with, above 0 and at most ${MAX_DENSITY}`;

export const createParams = object({
  name: materialName(`the new material's name: 1–${MAX_MATERIAL_NAME_BYTES} bytes, not a built-in material's or another one of the design`),
  density_g_cm3: number(DENSITY),
  ...look,
  physical_card: optional(nullable(cardSchema)),
});

export const editParams = object({
  material: materialName("a material this design defines, by name"),
  name: optional(nullable(materialName("a new name; its bodies keep it"))),
  density_g_cm3: optional(number(DENSITY)),
  ...look,
  physical_card: optional(nullable(cardSchema, "a new engineering card; null takes it away")),
});

export const deleteParams = object({
  material: materialName("a material this design defines, by name"),
  replace: optional(nullable(materialName("the material its bodies get instead (needed when bodies use it)"))),
});

export const assignParams = object({
  material: materialName("a material's name (material.list); Default takes the material away"),
  bodies: optional(nullable(array(bodyRef("a body by name (bound to the step that made it: a rename keeps the material)"), { max: MAX_MATERIAL_BODIES }))),
  component: optional(nullable(componentRef("instead of bodies: a component, whose own bodies all get it (not those of the components inside it)"))),
});

export const massParams = object({
  include: optional(nullable(flag("false leaves the bodies out of the mass (a cable drawn only to be seen), true counts them"))),
  mass: optional(nullable(number(`with one body: what it weighs, in kg, above 0 and at most ${MAX_BODY_MASS}, in place of its volume times its material's density (a bought part drawn as a block); it keeps its material and look, and its centre of mass is its shape's. null (any bodies) takes the given mass away`))),
  body: optional(nullable(bodyRef("one body"))),
  bodies: optional(nullable(array(bodyRef(), { max: MAX_MATERIAL_BODIES }))),
  component: optional(nullable(componentRef("or a component: its own bodies"))),
});

export const overrideParams = object({
  component: componentRef("the component whose own bodies it is for (not the design)"),
  mass: optional(nullable(number(`the mass in kg, above 0 and at most ${MAX_OVERRIDE_MASS}; without it the override is taken away`))),
  com: optional(nullable(point3("the centre of mass in mm, in the component's own coordinates (needs mass)"))),
  inertia: optional(nullable(tuple([number(), number(), number(), number(), number(), number()], "the inertia about the centre of mass in kg m²: [xx, yy, zz, xy, xz, yz] (needs mass)"))),
});

export const MATERIAL_PARAMS = {
  "material.create": createParams,
  "material.edit": editParams,
  "material.delete": deleteParams,
  "material.assign": assignParams,
  "body.mass": massParams,
  "component.physical_override": overrideParams,
} as const;

/** The keys each takes (cadops.ts KEYS). */
export const MATERIAL_KEYS = Object.fromEntries(Object.entries(MATERIAL_PARAMS).map(([id, s]) => [id, Object.keys(s.properties)])) as Record<keyof typeof MATERIAL_PARAMS, string[]>;

const PBR = "absent: NuoCAD's looks are a colour, an opacity and a name, without a PBR response (only an imported model keeps the metalness, roughness and images of its own materials)";
/** Upstream keys they do not take (cadops.ts NOT_PORTED_KEYS). */
export const MATERIAL_LEFT_OUT = {
  "material.create": { pbr: PBR },
  "material.edit": { pbr: PBR },
  "material.assign": { entry: "absent: material libraries (library.*) are not ported; give a built-in material or one of the design (material.list)" },
} as const;

export const listParams = object({});
export const inspectParams = object({ material: materialName("a built-in material or one of the design, by name") });
export const validateParams = object({ card: cardSchema });
export const directionalParams = object({ card: cardSchema, direction: point3("the direction in the card's own axes: three numbers, not all 0; its length does not matter") });
