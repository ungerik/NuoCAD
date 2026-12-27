// Adapted from solidcraft crates/doc/src/physical_material.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// An engineering card: candidate data about a material (its density, stiffness, strengths, thermal values), each value in
// SI units with the source it is from, what it promises and the conditions it was measured in. The checks say that the
// numbers agree with each other. They do not say that a source is right, that a value fits a part, or that NuoCAD can
// analyse anything with it: `analysis_solver_available` is always false. A card never changes what a body weighs; the
// material's own density does. docs/design.md: a supplier's recommendation is not a physical law, so a value keeps its
// source beside it.

/** The most properties a card holds, and the most a schema 1 or 2 card does. */
const MAX_PROPERTIES = 64;
const MAX_PROPERTIES_BEFORE_VERSION_3 = 32;

export const FAMILIES = ["wood", "polymer", "glass", "metal", "other"] as const;
export type Family = (typeof FAMILIES)[number];
export const SOURCE_KINDS = ["user_supplied", "measurement", "public_reference", "illustrative"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const PRODUCT_FORMS = ["sheet", "plate", "bar", "wire", "tube", "extrusion", "forging", "hand_forging", "casting"] as const;
export type ProductForm = (typeof PRODUCT_FORMS)[number];
/** What a value promises. A and B basis are the 95 % lower confidence bounds on the 1st and 10th percentile. */
export const BASES = ["minimum", "typical", "nominal", "characteristic", "a_basis", "b_basis", "maximum"] as const;
export type Basis = (typeof BASES)[number];
export const DIRECTIONS = ["axis1", "axis2", "axis3", "longitudinal", "radial", "tangential", "xy", "xz", "z", "long_transverse", "short_transverse"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const HARDNESS_SCALES = ["brinell", "vickers", "rockwell_b", "rockwell_c", "shore_a", "shore_d"] as const;
export type HardnessScale = (typeof HARDNESS_SCALES)[number];
export const MATERIAL_AXES = ["material123", "wood_lrt"] as const;
export type MaterialAxes = (typeof MATERIAL_AXES)[number];

type Three = readonly [number, number, number];

export interface CardSource {
  readonly id: string;
  readonly title: string;
  readonly kind: SourceKind;
  /** What the caller says, never an approval to pass the data on. */
  readonly license: string | null;
  readonly reference: string | null;
}

export interface CardConditions {
  readonly temperature_k: number | null;
  /** kg water per kg dry material: may exceed one. */
  readonly moisture_dry_basis_kg_kg: number | null;
  readonly strain_rate_per_s: number | null;
  readonly state: string | null;
  readonly direction?: Direction;
  readonly method?: string;
  readonly product_form?: ProductForm;
  readonly thickness_min_m?: number;
  readonly thickness_max_m?: number;
}

/** E1, E2, E3; G12, G23, G31; nu12, nu23, nu31, with nu_ij = -eps_j / eps_i under uniaxial stress in i. */
export type Elasticity =
  | { readonly symmetry: "isotropic"; readonly young_modulus_pa: number; readonly poisson_ratio: number }
  | { readonly symmetry: "orthotropic"; readonly axes: MaterialAxes; readonly young_moduli_pa: Three; readonly shear_moduli_pa: Three; readonly poisson_ratios: Three };

/** The kinds whose value is one stress or modulus in Pa. */
const PA_KINDS = ["tensile_strength", "compressive_strength", "yield_strength", "shear_strength", "proof_stress", "flexural_strength", "flexural_modulus", "tensile_modulus", "compressive_yield_strength", "compression_modulus", "shear_modulus"] as const;
type PaKind = (typeof PA_KINDS)[number];

export type PropertyData =
  | { readonly kind: "density"; readonly kg_m3: number }
  | { readonly kind: "elasticity"; readonly model: Elasticity }
  | { readonly kind: PaKind; readonly pa: number }
  | { readonly kind: "thermal_conductivity"; readonly w_m_k: Three; readonly axes: MaterialAxes }
  | { readonly kind: "thermal_expansion"; readonly per_k: Three; readonly axes: MaterialAxes }
  | { readonly kind: "specific_heat"; readonly j_kg_k: number }
  | { readonly kind: "elongation_break"; readonly ratio: number }
  | { readonly kind: "hardness"; readonly scale: HardnessScale; readonly value: number }
  | { readonly kind: "heat_deflection"; readonly k: number; readonly load_pa: number | null }
  | { readonly kind: "bearing_ultimate_strength" | "bearing_yield_strength"; readonly pa: number; readonly edge_distance_ratio: number };

/** Every property kind, in upstream's order. */
export const PROPERTY_KINDS = [
  "density", "elasticity", "tensile_strength", "compressive_strength", "yield_strength", "shear_strength", "thermal_conductivity", "thermal_expansion", "specific_heat",
  "elongation_break", "proof_stress", "hardness", "heat_deflection", "flexural_strength", "flexural_modulus", "tensile_modulus",
  "compressive_yield_strength", "bearing_ultimate_strength", "bearing_yield_strength", "compression_modulus", "shear_modulus",
] as const satisfies readonly PropertyData["kind"][];
/** The kinds schema 1 and schema 2 do not have. */
const SINCE_2: ReadonlySet<string> = new Set(PROPERTY_KINDS.slice(9, 16));
const SINCE_3: ReadonlySet<string> = new Set(PROPERTY_KINDS.slice(16));
/** The kinds a card holds once: they carry their own axes, and one density keeps the density comparison clear. */
const SINGLE: ReadonlySet<string> = new Set(["density", "elasticity", "thermal_conductivity", "thermal_expansion", "specific_heat"]);

export interface CardProperty {
  readonly data: PropertyData;
  readonly source_id: string;
  readonly conditions: CardConditions;
  readonly basis?: Basis;
}

export interface MaterialCard {
  readonly schema_version: number;
  readonly designation: string;
  readonly family: Family;
  readonly description?: string;
  /** The same grade under other names. */
  readonly designations?: readonly string[];
  /** Near equivalents, which are not the same grade. */
  readonly similar_to?: readonly string[];
  readonly sources: readonly CardSource[];
  readonly properties: readonly CardProperty[];
}

export interface IsotropicModuli {
  readonly shear_pa: number;
  readonly bulk_pa: number;
}

/** What the checks of a card found (upstream Validation). */
export interface CardValidation {
  readonly schema_version: number;
  readonly property_kinds: readonly string[];
  readonly isotropic_moduli: IsotropicModuli | null;
  readonly unspecified_conditions: readonly string[];
  readonly missing_condition_fields: Readonly<Record<string, readonly string[]>>;
  readonly unspecified_basis: readonly string[];
  readonly source_review_required: readonly string[];
  readonly analysis_solver_available: false;
  readonly rendering_properties_available: false;
}

/** Why a card is refused, in upstream's words. */
export class CardError extends Error {}

function invalid(message: string): never {
  throw new CardError(message);
}

const encoder = new TextEncoder();
/** How many bytes a text has in UTF-8, which upstream's limits count. */
export function utf8Bytes(s: string): number {
  return encoder.encode(s).length;
}

function text(value: string, limit: number, field: string): void {
  if (!value.trim() || utf8Bytes(value) > limit || /\p{Cc}/u.test(value)) invalid(`${field}: expected nonempty text of at most ${limit} UTF-8 bytes without controls`);
}

/** Like `text`, but line breaks and tabs are allowed: a description is written in paragraphs. */
function prose(value: string, limit: number, field: string): void {
  if (!value.trim() || utf8Bytes(value) > limit || /\p{Cc}/u.test(value.replace(/[\n\r\t]/g, ""))) invalid(`${field}: expected nonempty text of at most ${limit} UTF-8 bytes without controls other than line breaks and tabs`);
}

function inRange(value: number, low: number, high: number, field: string): void {
  if (!Number.isFinite(value) || value < low || value > high) invalid(`${field}: expected a finite value in [${low}, ${high}]`);
}

function positive(value: number, high: number, field: string): void {
  inRange(value, 0, high, field);
  if (value === 0) invalid(`${field}: must be positive`);
}

// --- Reading a card: its shape, every field known and of its type (upstream admit_card) ---

type Obj = Record<string, unknown>;

/** The fields of an object: each known, those `needed` there; `null` counts as left out where a field may be. */
function fields(v: unknown, at: string, needed: readonly string[], optional: readonly string[] = []): Obj {
  if (v === null || typeof v !== "object" || Array.isArray(v)) invalid(`material card: ${at}: expected an object`);
  const o = v as Obj;
  for (const k of Object.keys(o)) if (!needed.includes(k) && !optional.includes(k)) invalid(`material card: ${at}: unknown field \`${k}\`, expected one of ${[...needed, ...optional].map((x) => `\`${x}\``).join(", ")}`);
  for (const k of needed) if (!Object.hasOwn(o, k)) invalid(`material card: ${at}: missing field \`${k}\``);
  return o;
}
function str(v: unknown, at: string): string {
  return typeof v === "string" ? v : invalid(`material card: ${at}: expected a string`);
}
function num(v: unknown, at: string): number {
  return typeof v === "number" ? v : invalid(`material card: ${at}: expected a number`);
}
function list(v: unknown, at: string): readonly unknown[] {
  return Array.isArray(v) ? v : invalid(`material card: ${at}: expected an array`);
}
function variant<T extends string>(v: unknown, of: readonly T[], at: string): T {
  const s = str(v, at);
  return (of as readonly string[]).includes(s) ? (s as T) : invalid(`material card: ${at}: unknown variant \`${s}\`, expected one of ${of.map((x) => `\`${x}\``).join(", ")}`);
}
function three(v: unknown, at: string): Three {
  const a = list(v, at);
  if (a.length !== 3) invalid(`material card: ${at}: expected an array of 3 numbers`);
  return [num(a[0], at), num(a[1], at), num(a[2], at)];
}
const orNull = <T>(v: unknown, read: (v: unknown) => T): T | null => (v === undefined || v === null ? null : read(v));

function readElasticity(v: unknown, at: string): Elasticity {
  const symmetry = variant((v as Obj | null)?.["symmetry"], ["isotropic", "orthotropic"] as const, `${at}.symmetry`);
  if (symmetry === "isotropic") {
    const o = fields(v, at, ["symmetry", "young_modulus_pa", "poisson_ratio"]);
    return { symmetry, young_modulus_pa: num(o["young_modulus_pa"], `${at}.young_modulus_pa`), poisson_ratio: num(o["poisson_ratio"], `${at}.poisson_ratio`) };
  }
  const o = fields(v, at, ["symmetry", "axes", "young_moduli_pa", "shear_moduli_pa", "poisson_ratios"]);
  return { symmetry, axes: variant(o["axes"], MATERIAL_AXES, `${at}.axes`), young_moduli_pa: three(o["young_moduli_pa"], `${at}.young_moduli_pa`), shear_moduli_pa: three(o["shear_moduli_pa"], `${at}.shear_moduli_pa`), poisson_ratios: three(o["poisson_ratios"], `${at}.poisson_ratios`) };
}

function readData(v: unknown, at: string): PropertyData {
  if (v === null || typeof v !== "object" || Array.isArray(v)) invalid(`material card: ${at}: expected an object`);
  const kind = variant((v as Obj)["kind"], PROPERTY_KINDS, `${at}.kind`);
  const get = (needed: readonly string[], optional: readonly string[] = []) => fields(v, at, ["kind", ...needed], optional);
  switch (kind) {
    case "density":
      return { kind, kg_m3: num(get(["kg_m3"])["kg_m3"], `${at}.kg_m3`) };
    case "elasticity":
      return { kind, model: readElasticity(get(["model"])["model"], `${at}.model`) };
    case "thermal_conductivity": {
      const o = get(["w_m_k", "axes"]);
      return { kind, w_m_k: three(o["w_m_k"], `${at}.w_m_k`), axes: variant(o["axes"], MATERIAL_AXES, `${at}.axes`) };
    }
    case "thermal_expansion": {
      const o = get(["per_k", "axes"]);
      return { kind, per_k: three(o["per_k"], `${at}.per_k`), axes: variant(o["axes"], MATERIAL_AXES, `${at}.axes`) };
    }
    case "specific_heat":
      return { kind, j_kg_k: num(get(["j_kg_k"])["j_kg_k"], `${at}.j_kg_k`) };
    case "elongation_break":
      return { kind, ratio: num(get(["ratio"])["ratio"], `${at}.ratio`) };
    case "hardness": {
      const o = get(["scale", "value"]);
      return { kind, scale: variant(o["scale"], HARDNESS_SCALES, `${at}.scale`), value: num(o["value"], `${at}.value`) };
    }
    case "heat_deflection": {
      const o = get(["k"], ["load_pa"]);
      return { kind, k: num(o["k"], `${at}.k`), load_pa: orNull(o["load_pa"], (x) => num(x, `${at}.load_pa`)) };
    }
    case "bearing_ultimate_strength":
    case "bearing_yield_strength": {
      const o = get(["pa", "edge_distance_ratio"]);
      return { kind, pa: num(o["pa"], `${at}.pa`), edge_distance_ratio: num(o["edge_distance_ratio"], `${at}.edge_distance_ratio`) };
    }
    default:
      return { kind, pa: num(get(["pa"])["pa"], `${at}.pa`) };
  }
}

function readConditions(v: unknown, at: string): CardConditions {
  // `conditions` left out is a value without conditions; schema 1's four fields are kept as null then.
  const o = v === undefined ? {} : fields(v, at, [], ["temperature_k", "moisture_dry_basis_kg_kg", "strain_rate_per_s", "state", "direction", "method", "product_form", "thickness_min_m", "thickness_max_m"]);
  const number = (k: string) => orNull(o[k], (x) => num(x, `${at}.${k}`));
  const direction = orNull(o["direction"], (x) => variant(x, DIRECTIONS, `${at}.direction`));
  const method = orNull(o["method"], (x) => str(x, `${at}.method`));
  const form = orNull(o["product_form"], (x) => variant(x, PRODUCT_FORMS, `${at}.product_form`));
  const min = number("thickness_min_m"), max = number("thickness_max_m");
  return {
    temperature_k: number("temperature_k"),
    moisture_dry_basis_kg_kg: number("moisture_dry_basis_kg_kg"),
    strain_rate_per_s: number("strain_rate_per_s"),
    state: orNull(o["state"], (x) => str(x, `${at}.state`)),
    ...(direction !== null ? { direction } : {}),
    ...(method !== null ? { method } : {}),
    ...(form !== null ? { product_form: form } : {}),
    ...(min !== null ? { thickness_min_m: min } : {}),
    ...(max !== null ? { thickness_max_m: max } : {}),
  };
}

/** Refuses a value too big to be a card before it is read (upstream's admission budget). */
function checkBudget(value: unknown): void {
  const pending: [unknown, number][] = [[value, 0]];
  let nodes = 0, bytes = 0;
  while (pending.length) {
    const [v, depth] = pending.pop()!;
    nodes++;
    bytes += 32;
    if (nodes > 2048 || depth > 12) invalid("material card exceeds JSON node/depth budget");
    if (typeof v === "string") {
      if (v.length > 256 * 1024) invalid("material card string exceeds admission budget");
      bytes += utf8Bytes(v);
    } else if (Array.isArray(v)) {
      if (v.length > MAX_PROPERTIES) invalid(`material card array exceeds ${MAX_PROPERTIES} entries`);
      for (const x of v) pending.push([x, depth + 1]);
    } else if (v !== null && typeof v === "object") {
      const entries = Object.entries(v);
      if (entries.length > 32) invalid("material card object exceeds 32 fields");
      for (const [k, x] of entries) {
        if (k.length > 256 * 1024) invalid("material card key exceeds admission budget");
        bytes += utf8Bytes(k);
        pending.push([x, depth + 1]);
      }
    }
    if (bytes > 256 * 1024) invalid("material card exceeds 256 KiB admission budget");
  }
}

/** A value read as a card: its shape only, and its fields in upstream's order. validateCard checks the numbers. */
export function admitCard(value: unknown): MaterialCard {
  checkBudget(value);
  const o = fields(value, "card", ["schema_version", "designation", "family", "sources", "properties"], ["description", "designations", "similar_to"]);
  const version = num(o["schema_version"], "schema_version");
  if (!Number.isInteger(version) || version < 0) invalid("material card: schema_version: expected a whole number");
  const description = orNull(o["description"], (x) => str(x, "description"));
  const strings = (k: string) => (o[k] === undefined ? [] : list(o[k], k).map((x, i) => str(x, `${k}[${i}]`)));
  const designations = strings("designations"), similar = strings("similar_to");
  return {
    schema_version: version,
    designation: str(o["designation"], "designation"),
    family: variant(o["family"], FAMILIES, "family"),
    ...(description !== null ? { description } : {}),
    ...(designations.length ? { designations } : {}),
    ...(similar.length ? { similar_to: similar } : {}),
    sources: list(o["sources"], "sources").map((v, i) => {
      const at = `sources[${i}]`;
      const s = fields(v, at, ["id", "title", "kind"], ["license", "reference"]);
      return { id: str(s["id"], `${at}.id`), title: str(s["title"], `${at}.title`), kind: variant(s["kind"], SOURCE_KINDS, `${at}.kind`), license: orNull(s["license"], (x) => str(x, `${at}.license`)), reference: orNull(s["reference"], (x) => str(x, `${at}.reference`)) };
    }),
    properties: list(o["properties"], "properties").map((v, i) => {
      const at = `properties[${i}]`;
      const p = fields(v, at, ["data", "source_id"], ["conditions", "basis"]);
      const basis = orNull(p["basis"], (x) => variant(x, BASES, `${at}.basis`));
      return { data: readData(p["data"], `${at}.data`), source_id: str(p["source_id"], `${at}.source_id`), conditions: readConditions(p["conditions"], `${at}.conditions`), ...(basis !== null ? { basis } : {}) };
    }),
  };
}

// --- Checking a card's numbers (upstream MaterialCard::validate) ---

/** The off-diagonal entries and the determinant of an orthotropic material's normal compliance, scaled to a unit diagonal. */
function scaledCompliance(m: Extract<Elasticity, { symmetry: "orthotropic" }>): { a: number; b: number; c: number; determinant: number } {
  const [e1, e2, e3] = m.young_moduli_pa;
  const [n12, n23, n31] = m.poisson_ratios;
  const a = -n12 * (Math.sqrt(e2) / Math.sqrt(e1)), b = -n23 * (Math.sqrt(e3) / Math.sqrt(e2)), c = -n31 * (Math.sqrt(e1) / Math.sqrt(e3));
  return { a, b, c, determinant: 1 + 2 * a * b * c - a * a - b * b - c * c };
}

/** Whether an elastic model is stable; the shear and bulk modulus of an isotropic one. */
export function checkElasticity(m: Elasticity): IsotropicModuli | null {
  if (m.symmetry === "isotropic") {
    const { young_modulus_pa: e, poisson_ratio: nu } = m;
    positive(e, 1e15, "young_modulus_pa");
    if (!Number.isFinite(1 / e)) invalid("young_modulus_pa produces unrepresentable compliance");
    if (!Number.isFinite(nu) || nu <= -1 || nu >= 0.5) invalid("poisson_ratio: isotropic stability requires -1 < nu < 0.5");
    const shear = e / (2 * (1 + nu)), bulk = e / (3 * (1 - 2 * nu));
    if (![shear, bulk].every((v) => Number.isFinite(v) && v > 0 && Number.isFinite(1 / v))) invalid("elastic moduli exceed numeric limits");
    return { shear_pa: shear, bulk_pa: bulk };
  }
  for (const v of [...m.young_moduli_pa, ...m.shear_moduli_pa]) {
    positive(v, 1e15, "orthotropic modulus_pa");
    if (!Number.isFinite(1 / v)) invalid("orthotropic modulus produces unrepresentable compliance");
  }
  for (const v of m.poisson_ratios) inRange(v, -1e6, 1e6, "orthotropic poisson_ratio");
  // Sylvester's criterion on the scaled compliance: positive definite whatever the size of the moduli.
  const { a, b, c, determinant } = scaledCompliance(m);
  if (![a, b, c, determinant].every(Number.isFinite) || 1 - a * a <= 0 || determinant <= 0) invalid("orthotropic compliance must be finite and positive definite");
  return null;
}

function checkData(d: PropertyData): IsotropicModuli | null {
  switch (d.kind) {
    case "density":
      positive(d.kg_m3, 1e6, "density.kg_m3");
      return null;
    case "elasticity":
      return checkElasticity(d.model);
    case "bearing_ultimate_strength":
    case "bearing_yield_strength":
      positive(d.pa, 1e15, d.kind);
      positive(d.edge_distance_ratio, 100, "edge_distance_ratio");
      return null;
    case "elongation_break":
      positive(d.ratio, 100, "elongation_break.ratio");
      return null;
    case "hardness":
      // Brinell and Vickers numbers start above zero; Rockwell B runs to 130 by its definition.
      if (d.scale === "brinell" || d.scale === "vickers") positive(d.value, 1e5, "hardness.value");
      else inRange(d.value, 0, d.scale === "rockwell_b" ? 130 : 100, "hardness.value");
      return null;
    case "heat_deflection":
      positive(d.k, 20000, "heat_deflection.k");
      if (d.load_pa !== null) positive(d.load_pa, 1e9, "heat_deflection.load_pa");
      return null;
    case "thermal_conductivity":
      for (const k of d.w_m_k) positive(k, 1e9, "thermal_conductivity.w_m_k");
      return null;
    case "thermal_expansion":
      for (const a of d.per_k) inRange(a, -1, 1, "thermal_expansion.per_k");
      return null;
    case "specific_heat":
      positive(d.j_kg_k, 1e9, "specific_heat.j_kg_k");
      return null;
    default:
      positive(d.pa, 1e15, d.kind);
      return null;
  }
}

/** A property's name in reports: its kind, then what tells its repeats apart (`tensile_strength:z`, `hardness:shore_a`,
 *  `bearing_yield_strength:e_d_1.5`). No two properties of a valid card share one. */
export function propertyLabel(p: CardProperty): string {
  const parts: string[] = [p.data.kind];
  if (p.data.kind === "hardness") parts.push(p.data.scale);
  else if (p.data.kind === "heat_deflection" && p.data.load_pa !== null) parts.push(`${p.data.load_pa}_pa`);
  else if (p.data.kind === "bearing_ultimate_strength" || p.data.kind === "bearing_yield_strength") parts.push(`e_d_${p.data.edge_distance_ratio}`);
  if (p.conditions.direction) parts.push(p.conditions.direction);
  if (p.basis) parts.push(p.basis);
  return parts.join(":");
}

/** The first thing a card holds that schema 2 can't. */
function version3Use(c: MaterialCard): string | null {
  if (c.properties.length > MAX_PROPERTIES_BEFORE_VERSION_3) return "more than 32 properties";
  for (const { data, conditions } of c.properties) {
    if (SINCE_3.has(data.kind)) return data.kind;
    if (conditions.direction === "long_transverse" || conditions.direction === "short_transverse") return "a grain direction across the rolling direction";
    if (conditions.product_form) return "a product form";
    if (conditions.thickness_min_m !== undefined || conditions.thickness_max_m !== undefined) return "a thickness range";
  }
  return null;
}

/** The first thing a card holds that schema 1 can't. */
function version2Use(c: MaterialCard): string | null {
  for (const p of c.properties) {
    if (SINCE_2.has(p.data.kind)) return p.data.kind;
    if (p.basis) return "a basis";
    if (p.conditions.direction) return "a direction";
    if (p.conditions.method !== undefined) return "a test method";
  }
  if (c.description !== undefined) return "a description";
  if (c.designations?.length) return "other designations";
  return c.similar_to?.length ? "similar designations" : null;
}

/** The oldest card schema that holds this card. */
export function neededVersion(c: MaterialCard): 1 | 2 | 3 {
  return version3Use(c) !== null ? 3 : version2Use(c) !== null ? 2 : 1;
}

/** Checks a card's numbers against each other and says what it leaves open. Throws CardError with upstream's reason. */
export function validateCard(card: MaterialCard): CardValidation {
  const version = card.schema_version, needed = neededVersion(card);
  if (![1, 2, 3].includes(version)) invalid("unsupported material card schema_version (expected 1, 2 or 3)");
  if (version < needed) invalid(`material card uses ${(needed === 3 ? version3Use(card) : version2Use(card)) ?? "newer data"}: use schema_version ${needed}`);
  if (version > needed) invalid(`material card fits schema_version ${needed}: use schema_version ${needed}`);
  text(card.designation, 256, "designation");
  if (card.sources.length > 32 || card.properties.length > MAX_PROPERTIES) invalid(`material card exceeds 32 sources or ${MAX_PROPERTIES} properties`);
  if (card.description !== undefined) prose(card.description, 4096, "description");
  for (const [names, field] of [[card.designations ?? [], "designations"], [card.similar_to ?? [], "similar_to"]] as const) {
    if (names.length > 32) invalid(`${field}: at most 32 designations`);
    for (const d of names) text(d, 128, field);
  }
  const sources = new Set<string>();
  for (const s of card.sources) {
    text(s.id, 128, "source.id");
    text(s.title, 256, "source.title");
    if (s.license !== null) text(s.license, 512, "source.license");
    if (s.reference !== null) text(s.reference, 2048, "source.reference");
    if (sources.has(s.id)) invalid("duplicate source id");
    sources.add(s.id);
  }
  const kinds = new Set<string>(), used = new Set<string>();
  /** Each label with the temperature its value holds at. */
  const labels = new Map<string, number | null>();
  const unspecified: string[] = [], unspecifiedBasis: string[] = [];
  const missingFields: Record<string, string[]> = {};
  let moduli: IsotropicModuli | null = null;
  for (const p of card.properties) {
    const { data, conditions: c } = p;
    const label = propertyLabel(p);
    if (kinds.has(data.kind) && SINGLE.has(data.kind)) invalid(`duplicate property kind: ${data.kind} (a card holds one)`);
    kinds.add(data.kind);
    if (labels.has(label)) invalid(labels.get(label) === c.temperature_k ? `two ${label} values: repeats need another direction, basis, hardness scale, test load or edge distance` : `two ${label} values at other temperatures: temperature tables come later`);
    labels.set(label, c.temperature_k);
    if (c.direction && (SINGLE.has(data.kind) || data.kind === "heat_deflection")) invalid(`${label}: ${data.kind} takes no direction`);
    if (!sources.has(p.source_id)) invalid(`${label}: unknown source_id`);
    used.add(p.source_id);
    if (c.method !== undefined) text(c.method, 256, "conditions.method");
    if (!p.basis) unspecifiedBasis.push(label);
    if (c.temperature_k !== null) positive(c.temperature_k, 20000, "temperature_k");
    if (c.moisture_dry_basis_kg_kg !== null) inRange(c.moisture_dry_basis_kg_kg, 0, 1e6, "moisture_dry_basis_kg_kg");
    if (c.strain_rate_per_s !== null) positive(c.strain_rate_per_s, 1e12, "strain_rate_per_s");
    if (c.state !== null) text(c.state, 1024, "conditions.state");
    if (c.thickness_min_m !== undefined) positive(c.thickness_min_m, 10, "thickness_min_m");
    if (c.thickness_max_m !== undefined) positive(c.thickness_max_m, 10, "thickness_max_m");
    if (c.thickness_min_m !== undefined && c.thickness_max_m !== undefined && c.thickness_min_m > c.thickness_max_m) invalid(`${label}: thickness_min_m is above thickness_max_m`);
    const missing = [
      ...(c.temperature_k === null ? ["temperature_k"] : []),
      ...(c.state === null ? ["state"] : []),
      ...(card.family === "wood" && c.moisture_dry_basis_kg_kg === null ? ["moisture_dry_basis_kg_kg"] : []),
      ...(card.family === "polymer" && c.strain_rate_per_s === null ? ["strain_rate_per_s"] : []),
      ...(data.kind === "heat_deflection" && data.load_pa === null ? ["load_pa"] : []),
    ];
    if (missing.length) {
      unspecified.push(label);
      missingFields[label] = missing;
    }
    moduli = checkData(data) ?? moduli;
  }
  return {
    schema_version: version,
    property_kinds: [...kinds].sort(),
    isotropic_moduli: moduli,
    unspecified_conditions: unspecified,
    missing_condition_fields: Object.fromEntries(Object.entries(missingFields).sort(([a], [b]) => (a < b ? -1 : 1))),
    unspecified_basis: unspecifiedBasis,
    source_review_required: [...used].sort(),
    analysis_solver_available: false,
    rendering_properties_available: false,
  };
}

/** The first property of a kind, or undefined. */
export function cardProperty<K extends PropertyData["kind"]>(card: MaterialCard, kind: K): Extract<PropertyData, { kind: K }> | undefined {
  return card.properties.find((p) => p.data.kind === kind)?.data as Extract<PropertyData, { kind: K }> | undefined;
}

/** Young's modulus along a direction given in the card's own axes, and the direction as a unit vector. A question to the
 *  card's stiffness, not a load case on a body. Throws CardError when the card is refused or gives no stiffness. */
export function directionalModulus(card: MaterialCard, direction: Three): { direction: [number, number, number]; axes: MaterialAxes | null; young_modulus_pa: number; validation: CardValidation } {
  const validation = validateCard(card);
  if (!direction.every(Number.isFinite)) invalid("direction: expected three finite components");
  const scale = Math.max(...direction.map(Math.abs));
  if (scale === 0) invalid("direction: must be nonzero");
  const scaled = direction.map((x) => x / scale);
  const length = Math.sqrt(scaled.reduce((s, x) => s + x * x, 0));
  const unit = scaled.map((x) => x / length) as [number, number, number];
  const model = cardProperty(card, "elasticity")?.model ?? invalid("elasticity is unspecified");
  if (model.symmetry === "isotropic") return { direction: unit, axes: null, young_modulus_pa: model.young_modulus_pa, validation };
  const [x, y, z] = unit;
  const [e1, e2, e3] = model.young_moduli_pa;
  const [g12, g23, g31] = model.shear_moduli_pa;
  const { a, b, c, determinant } = scaledCompliance(model);
  // The energy as a sum of squares (Cholesky of the scaled compliance), so no terms of opposite sign cancel.
  const minor = 1 - a * a;
  const l22 = Math.sqrt(minor), l32 = (b - a * c) / l22, l33 = Math.sqrt(determinant / minor);
  const u = (x * x) / Math.sqrt(e1), v = (y * y) / Math.sqrt(e2), w = (z * z) / Math.sqrt(e3);
  const terms = [u + a * v + c * w, l22 * v + l32 * w, l33 * w];
  const compliance = terms.reduce((s, t) => s + t * t, 0) + (x * y) ** 2 / g12 + (y * z) ** 2 / g23 + (z * x) ** 2 / g31;
  if (!Number.isFinite(compliance) || compliance <= 0) invalid("directional compliance is unrepresentable");
  const modulus = 1 / compliance;
  if (!Number.isFinite(modulus) || modulus <= 0) invalid("directional modulus is unrepresentable");
  return { direction: unit, axes: model.axes, young_modulus_pa: modulus, validation };
}

/** A card read and checked, or upstream's reason why not. */
export function readCard(value: unknown): { readonly card: MaterialCard; readonly validation: CardValidation } | { readonly error: string } {
  return attempt(() => {
    const card = admitCard(value);
    return { card, validation: validateCard(card) };
  });
}

/** Runs a card function; a CardError comes back as `{error}`. */
export function attempt<T extends object>(f: () => T): T | { readonly error: string } {
  try {
    return f();
  } catch (e) {
    if (e instanceof CardError) return { error: e.message };
    throw e;
  }
}
