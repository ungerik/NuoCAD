// Adapted from solidcraft crates/doc/embedded/assets/materials/library.rs, crates/doc/src/document.rs (`material_name`,
// `body_material`, `resolved_body_material`, `material_density`, `PhysicalOverride`), crates/engine/src/cmd/materials.rs,
// `physical_material` and `material_list` of crates/engine/src/cmd/inspect.rs and `body_mass` and `physical_override` of
// crates/engine/src/cmd/component_properties.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6, and the mass a body is given
// (`MassChoice`, #39806) at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md).
//
// Physical materials: what a body is made of, with the density its mass is worked out from and the look it shows when
// nothing else gives it one. The built-in ones are upstream's table; a design defines its own (material.create). Which
// body has which material, which bodies are left out of the mass or given one (body.mass) and the mass a component is given for a
// robot's file (component.physical_override) are kept by property steps, as looks are (appearance.ts): they build no
// geometry and have no timeline row. A body is bound by the step that made it and a design material by its
// material.create, so a rename of either changes nothing else.
//
// The free text `material` of a design's or a component's title block (metadata.ts) is another thing: it weighs nothing.
// Pure: no kernel, no DOM.

import { colorParam, hex, libraryLook, sameLook, unknownAppearance, type Look, type LookRefusal } from "./appearance.js";
import { cardProperty, readCard, utf8Bytes, validateCard, type CardValidation, type MaterialCard } from "./materialCard.js";

/** Upstream's DEFAULT_MATERIAL: what a body weighs as when no material was given to it. It shows no look. */
export const DEFAULT_MATERIAL = "Default";
/** The most materials a design defines, the most bytes a name has, the greatest density (g/cm³). */
export const MAX_USER_MATERIALS = 1000;
export const MAX_MATERIAL_NAME_BYTES = 128;
export const MAX_DENSITY = 1000;
/** The most bodies one call names (as an appearance's). */
export const MAX_MATERIAL_BODIES = 10_000;

/** Upstream's built-in materials (library.rs MATERIALS): name, density in g/cm³, sRGB colour and opacity. Upstream's file
 *  gives no source for the densities. They are the usual handbook figures for the plain material (Titanium's is the
 *  common alloy Ti-6Al-4V's, not the pure metal's 4.51), good for an estimate; a part whose weight matters gets a
 *  material of its own with its supplier's density. */
const BUILT_IN_VALUES: readonly (readonly [string, number, readonly [number, number, number] | null, number])[] = [
  [DEFAULT_MATERIAL, 1.29, null, 1.0],
  ["Steel", 7.85, [158, 164, 172], 1.0],
  ["Stainless Steel", 8.0, [186, 191, 198], 1.0],
  ["Aluminum", 2.7, [204, 208, 214], 1.0],
  ["Brass", 8.5, [208, 172, 88], 1.0],
  ["Copper", 8.96, [204, 122, 80], 1.0],
  ["Titanium", 4.43, [150, 148, 158], 1.0],
  ["Cast Iron", 7.2, [104, 104, 110], 1.0],
  ["ABS Plastic", 1.06, [222, 222, 216], 1.0],
  ["PLA", 1.24, [110, 160, 222], 1.0],
  ["Nylon", 1.14, [236, 230, 214], 1.0],
  ["Polycarbonate", 1.2, [196, 216, 232], 1.0],
  ["Oak", 0.75, [190, 146, 92], 1.0],
  ["Glass", 2.5, [170, 208, 218], 0.25],
];

/** What every material has: its name, its density and the look its bodies show (null: none). */
export interface Material {
  readonly name: string;
  readonly density: number;
  readonly look: Look | null;
}

/** A material the design defines: `id` is its material.create step. */
export interface DesignMaterial extends Material {
  readonly id: string;
  readonly card: MaterialCard | null;
}

export const BUILT_IN: readonly Material[] = BUILT_IN_VALUES.map(([name, density, rgb, opacity]) => ({ name, density, look: rgb && { name, color: hex(rgb), opacity } }));

/** A material as a step records it: a built-in one by its name, a design's by the step that made it. */
export type MaterialRef = { readonly builtIn: string } | { readonly step: string };

/** What a component's own bodies weigh in a robot's file, given by hand (upstream PhysicalOverride): kg; the centre of
 *  mass in mm in the component's frame; the inertia about it in kg m², [xx, yy, zz, xy, xz, yz]. */
export interface PhysicalOverride {
  readonly mass: number;
  readonly com?: readonly [number, number, number];
  readonly inertia?: readonly [number, number, number, number, number, number];
}
/** The largest mass an override holds (kg), and the largest number of its centre and inertia (upstream MAX_REAL). */
export const MAX_OVERRIDE_MASS = 1e9;
export const MAX_OVERRIDE_REAL = 1e9;

/** The largest mass a body can be given (kg; upstream MAX_BODY_MASS). */
export const MAX_BODY_MASS = 1e9;

/** What the material steps on the path leave. `bodies`, `leftOut` and `given` (kg, what a body weighs in place of its
 *  volume times its density) are by maker, the first two with the body's name then; a body is in one of the last two at
 *  most. `seeds` are the bodies a copy was made of (a pattern's, a mirror's, a move's copy), whose material it has until it is given one. */
export interface MaterialTable {
  readonly own: Map<string, DesignMaterial>;
  readonly bodies: Map<string, { readonly material: MaterialRef; readonly body: string }>;
  readonly leftOut: Map<string, string>;
  readonly given: Map<string, number>;
  readonly overrides: Map<string, PhysicalOverride>;
  readonly seeds: Map<string, readonly string[]>;
}

export function emptyMaterials(): MaterialTable {
  return { own: new Map(), bodies: new Map(), leftOut: new Map(), given: new Map(), overrides: new Map(), seeds: new Map() };
}

export function cloneMaterials(t: Readonly<MaterialTable>): MaterialTable {
  return { own: new Map(t.own), bodies: new Map(t.bodies), leftOut: new Map(t.leftOut), given: new Map(t.given), overrides: new Map(t.overrides), seeds: new Map(t.seeds) };
}

/** Copy `copy` is made of body `seed` (both by maker): several for one body several copies were joined to. */
export function addSeed(t: MaterialTable, copy: string, seed: string): void {
  const now = t.seeds.get(copy) ?? [];
  if (copy !== seed && !now.includes(seed)) t.seeds.set(copy, [...now, seed]);
}

// --- Looking materials up ---

/** ASCII case and the spaces around a name do not count, as upstream compares names. */
const fold = (s: string) => s.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
const sameName = (a: string, b: string) => fold(a) === fold(b);

/** The material called `name`, built-in ones first, or null. */
export function materialNamed(t: Readonly<MaterialTable>, name: string): MaterialRef | null {
  const b = BUILT_IN.find((m) => sameName(m.name, name));
  if (b) return { builtIn: b.name };
  const own = [...t.own.values()].find((m) => sameName(m.name, name));
  return own ? { step: own.id } : null;
}

/** The material a reference means now, or null when the design has it no more. */
export function materialOf(t: Readonly<MaterialTable>, ref: MaterialRef): Material | DesignMaterial | null {
  return "step" in ref ? (t.own.get(ref.step) ?? null) : (BUILT_IN.find((m) => m.name === ref.builtIn) ?? null);
}

const DEFAULT = BUILT_IN[0]!;
const isDefault = (ref: MaterialRef) => "builtIn" in ref && ref.builtIn === DEFAULT_MATERIAL;
const sameRef = (a: MaterialRef, b: MaterialRef) => ("step" in a ? "step" in b && a.step === b.step : "builtIn" in b && a.builtIn === b.builtIn);

/** The material given to a body, or, of a copy without one of its own, to the body it was made of (all of them alike,
 *  where it is made of several). Null: none was given. */
export function assignedMaterial(t: Readonly<MaterialTable>, maker: string, seen: ReadonlySet<string> = new Set()): MaterialRef | null {
  const own = t.bodies.get(maker);
  if (own) return own.material;
  const seeds = t.seeds.get(maker);
  if (!seeds?.length || seen.has(maker)) return null;
  const on = new Set([...seen, maker]);
  const first = assignedMaterial(t, seeds[0]!, on);
  return first && seeds.slice(1).every((s) => {
    const other = assignedMaterial(t, s, on);
    return other !== null && sameRef(other, first);
  }) ? first : null;
}

/** What a body's mass is worked out with: its material, else Default. `assigned` is false when it has none: nobody gave it
 *  one, or a copy was set back to Default. */
export function bodyMaterial(t: Readonly<MaterialTable>, maker: string): Material & { readonly assigned: boolean } {
  const ref = assignedMaterial(t, maker);
  const m = ref && materialOf(t, ref);
  return m ? { name: m.name, density: m.density, look: m.look, assigned: !isDefault(ref) } : { ...DEFAULT, assigned: false };
}

/** Whether a body counts in the mass (upstream adds_mass): unless body.mass left it out. */
export function addsMass(t: Readonly<MaterialTable>, maker: string): boolean {
  return !t.leftOut.has(maker);
}

/** What the body step `maker` brings of a linked design is made of and weighs there (linkedDesign.ts). A material that
 *  design defines is one of this design's too, under its name, or the next free one where another has it. */
export function giveLinked(t: MaterialTable, maker: string, body: string, w: { readonly material: (Material & { readonly own: string | null; readonly card: MaterialCard | null }) | null; readonly leftOut: boolean; readonly mass: number | null }): void {
  const m = w.material;
  if (m && m.own === null) t.bodies.set(maker, { material: { builtIn: m.name }, body });
  else if (m) {
    const { own: _own, ...given } = m;
    const alike = (x: DesignMaterial) => x.density === m.density && JSON.stringify([x.look, x.card]) === JSON.stringify([m.look, m.card]);
    let name = m.name;
    for (let n = 2; ; n++) {
      const ref = materialNamed(t, name);
      const there = ref && "step" in ref ? t.own.get(ref.step)! : null;
      if (ref && !(there && alike(there))) {
        name = `${m.name} (${n})`;
        continue;
      }
      const id = there?.id ?? `${maker}:material`;
      if (!there) t.own.set(id, { ...given, name, id });
      t.bodies.set(maker, { material: { step: id }, body });
      break;
    }
  }
  if (w.leftOut) t.leftOut.set(maker, body);
  if (w.mass !== null) t.given.set(maker, w.mass);
}

/** Whether `kg` is a mass a body can be given. */
export function isBodyMass(kg: unknown): kg is number {
  return typeof kg === "number" && Number.isFinite(kg) && kg > 0 && kg <= MAX_BODY_MASS;
}

/** Copy `copy` of body `source` weighs what body.mass says of the source as the copy is made (upstream
 *  copy_keeps_appearance_for and mirror: the copies of a pattern of bodies, of a move and of a mirror; those of a pattern of
 *  features, copies of several bodies joined with each other and a split's further pieces weigh what their material says).
 *  It stays out of the mass where the source is left out (upstream #39806). */
export function copyMass(t: MaterialTable, copy: { readonly maker: string; readonly name: string }, source: string): void {
  if (t.leftOut.has(source)) t.leftOut.set(copy.maker, copy.name);
  const kg = t.given.get(source);
  if (kg !== undefined) t.given.set(copy.maker, kg);
}

/** What a body of `volume` mm³ that counts weighs, in grams: the mass it is given, else what its material's density says.
 *  `density`: the g/cm³ that makes of it. */
export function weightOfBody(t: Readonly<MaterialTable>, maker: string, volume: number): { readonly grams: number; readonly density: number; readonly given: boolean } {
  const kg = t.given.get(maker), { density } = bodyMaterial(t, maker);
  if (kg === undefined) return { grams: gramsOf(volume, density), density, given: false };
  return { grams: kg * 1000, density: volume > 0 ? (kg * 1e6) / volume : density, given: true };
}

/** What `volume` mm³ weigh at `density` g/cm³, in grams. */
export function gramsOf(volume: number, density: number): number {
  return (volume * density) / 1000;
}

/** The bodies a design material was given to, by the names they had then. */
export function givenTo(t: Readonly<MaterialTable>, id: string): { readonly maker: string; readonly body: string }[] {
  return [...t.bodies].flatMap(([maker, b]) => ("step" in b.material && b.material.step === id ? [{ maker, body: b.body }] : []));
}

// --- The rules of a new or changed material ---

export interface MaterialRefusal {
  readonly pointer: string;
  readonly expected: string;
  readonly got: unknown;
}

/** A name for a design material, trimmed, or why it can't be one (upstream new_name). `except`: the one being renamed. */
export function newMaterialName(t: Readonly<MaterialTable>, value: unknown, except?: string): { readonly name: string } | { readonly refused: MaterialRefusal } {
  const no = (expected: string) => ({ refused: { pointer: "/name", expected, got: value } });
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || utf8Bytes(name) > MAX_MATERIAL_NAME_BYTES || /\p{Cc}/u.test(name)) return no("`name` must have 1–128 bytes and no control characters");
  if (BUILT_IN.some((m) => sameName(m.name, name))) return no(`\`${name}\` is a built-in material (material.list)`);
  if ([...t.own.values()].some((m) => m.id !== except && sameName(m.name, name))) return no(`the design already has a material \`${name}\``);
  return { name };
}

export function isDensity(d: unknown): d is number {
  return typeof d === "number" && Number.isFinite(d) && d > 0 && d <= MAX_DENSITY;
}

/** The look `appearance`, `color` and `opacity` give material `name` (upstream look, without the PBR response NuoCAD does
 *  not draw): undefined when none is given, null to clear it (`color: null`). `opacity` alone changes `current`. A look
 *  made of a colour is called what the material is called. */
export function materialLookParam(p: Readonly<Record<string, unknown>>, name: string, current: Look | null): { readonly look: Look | null | undefined } | { readonly refused: LookRefusal } {
  const no = (pointer: string, expected: string) => ({ refused: { pointer, expected, got: p[pointer.slice(1)] } });
  const o = p["opacity"] ?? undefined, color = p["color"], appearance = p["appearance"] ?? undefined;
  if (o !== undefined && !(typeof o === "number" && o >= 0 && o <= 1)) return no("/opacity", "`opacity` must be 0…1");
  let look: Look;
  if (appearance !== undefined) {
    if (color !== undefined && color !== null) return no("/color", "give `appearance` or `color`, not both");
    const lib = typeof appearance === "string" ? libraryLook(appearance) : null;
    if (!lib) return typeof appearance === "string" ? { refused: unknownAppearance(appearance) } : no("/appearance", "a library appearance's name (appearance.library)");
    look = lib;
  } else if (color === null) return { look: null };
  else if (color !== undefined) {
    const rgb = colorParam(color);
    if (!rgb) return no("/color", '`color` must be "#rrggbb" or [r, g, b] with values 0–255');
    look = { name, color: hex(rgb), opacity: 1 };
  } else if (o === undefined) return { look: undefined };
  else if (!current) return no("/opacity", `\`opacity\` alone changes the current look, and \`${name}\` has none yet: give \`color\` too, e.g. color: "#b0bac6"`);
  else look = current;
  return { look: o === undefined ? look : { ...look, opacity: o as number } };
}

/** Whether an override's numbers are ones a command takes (upstream is_sane). */
export function isOverride(o: PhysicalOverride): boolean {
  const held = (x: number) => Number.isFinite(x) && Math.abs(x) <= MAX_OVERRIDE_REAL;
  return Number.isFinite(o.mass) && o.mass > 0 && o.mass <= MAX_OVERRIDE_MASS && (!o.com || o.com.every(held)) && (!o.inertia || (o.inertia.every(held) && o.inertia.slice(0, 3).every((x) => x > 0)));
}

// --- The property steps ---

export const MATERIAL_STEPS = ["material.create", "material.edit", "material.delete", "material.assign", "body.mass", "component.physical_override"] as const;
export type MaterialStep = (typeof MATERIAL_STEPS)[number];
export const isMaterialStep = (id: string): id is MaterialStep => (MATERIAL_STEPS as readonly string[]).includes(id);

interface BoundBody {
  readonly maker: string;
  readonly body: string;
}

/** What each step decided when it landed: replay applies this and reads the call's params no more. */
export interface MaterialDecided {
  readonly "material.create": Material & { readonly card: MaterialCard | null };
  /** Only what the edit changed, so taking back an earlier edit keeps a later one of something else. */
  readonly "material.edit": { readonly material: string; readonly set: Partial<Material & { readonly card: MaterialCard | null }> };
  readonly "material.delete": { readonly material: string; readonly replace: MaterialRef | null };
  /** `each`: every body gets it as its own, a copy named beside its original too (component.paste_new, which carries over
   *  what the bodies had). */
  readonly "material.assign": { readonly material: MaterialRef; readonly bodies: readonly BoundBody[]; readonly each?: true };
  /** `include`: whether the bodies count, missing where only their mass is set. `mass`: kg each weighs, null: what its
   *  material says; missing: as before. */
  readonly "body.mass": { readonly include?: boolean; readonly mass?: number | null; readonly bodies: readonly BoundBody[] };
  readonly "component.physical_override": { readonly component: string; readonly override: PhysicalOverride | null };
}

/** Gives the bodies the material (upstream's material.assign): a copy given one together with all it was made of keeps
 *  following them, and Default takes an assignment away, except from a copy, which would show its original's then. */
function assign(t: MaterialTable, bodies: readonly BoundBody[], material: MaterialRef, each = false): void {
  const all = new Set(bodies.map((b) => b.maker));
  const following: BoundBody[] = [];
  for (const b of bodies) {
    const seeds = t.seeds.get(b.maker);
    if (!each && seeds?.length && seeds.every((s) => all.has(s))) {
      t.bodies.delete(b.maker);
      following.push(b);
    } else if (isDefault(material) && !seeds?.length) t.bodies.delete(b.maker);
    else t.bodies.set(b.maker, { material, body: b.body });
  }
  for (const b of following) {
    const now = assignedMaterial(t, b.maker) ?? { builtIn: DEFAULT_MATERIAL };
    if (!sameRef(now, material)) t.bodies.set(b.maker, { material, body: b.body });
  }
}

/** `name`, or with a number behind it (and as much of it as leaves the number room) when another material has it: a
 *  design's names are checked when a call lands, but taking back a rename or a delete later can bring a name back that was
 *  given again since. */
function freeName(t: MaterialTable, id: string, name: string): string {
  const taken = (n: string) => BUILT_IN.some((m) => sameName(m.name, n)) || [...t.own.values()].some((m) => m.id !== id && sameName(m.name, n));
  let free = name;
  for (let k = 2; taken(free); k++) {
    const chars = [...name], number = ` (${k})`;
    while (utf8Bytes(chars.join("") + number) > MAX_MATERIAL_NAME_BYTES) chars.pop();
    free = chars.join("") + number;
  }
  return free;
}

/** Applies a material step to the table. What it names and the design has no more (the step that made it was taken back)
 *  is left alone: a property step has no timeline row to fail in. */
export function applyMaterialStep(command: MaterialStep, stepId: string, decided: Readonly<Record<string, unknown>>, t: MaterialTable): void {
  const as = <C extends MaterialStep>(_: C) => decided as unknown as MaterialDecided[C];
  switch (command) {
    case "material.create": {
      const { name, density, look, card } = as(command);
      t.own.set(stepId, { id: stepId, name: freeName(t, stepId, name), density, look, card });
      return;
    }
    case "material.edit": {
      const { material, set } = as(command);
      const m = t.own.get(material);
      if (m) t.own.set(material, { ...m, ...set, ...(set.name === undefined ? {} : { name: freeName(t, material, set.name) }) });
      return;
    }
    case "material.delete": {
      const { material, replace } = as(command);
      if (replace) {
        for (const { maker, body } of givenTo(t, material)) {
          if (isDefault(replace) && !t.seeds.get(maker)?.length) t.bodies.delete(maker);
          else t.bodies.set(maker, { material: replace, body });
        }
      }
      t.own.delete(material);
      return;
    }
    case "material.assign":
      return assign(t, as(command).bodies, as(command).material, as(command).each === true);
    case "body.mass":
      for (const b of as(command).bodies) {
        const { include, mass } = as(command);
        if (include === true) t.leftOut.delete(b.maker);
        else if (include === false) {
          t.leftOut.set(b.maker, b.body);
          t.given.delete(b.maker);
        }
        if (mass === null) t.given.delete(b.maker);
        else if (mass !== undefined) {
          // A body given a mass weighs it, so it counts.
          t.leftOut.delete(b.maker);
          t.given.set(b.maker, mass);
        }
      }
      return;
    case "component.physical_override": {
      const { component, override } = as(command);
      if (override) t.overrides.set(component, override);
      else t.overrides.delete(component);
    }
  }
}

/** Whether two tables hold the same (a call that changes nothing adds no step). Copies' seeds come from geometry steps. */
export function sameMaterials(a: Readonly<MaterialTable>, b: Readonly<MaterialTable>): boolean {
  const alike = <V>(x: ReadonlyMap<string, V>, y: ReadonlyMap<string, V>, same: (v: V, w: V) => boolean) => x.size === y.size && [...x].every(([k, v]) => y.has(k) && same(v, y.get(k)!));
  const json = (v: unknown, w: unknown) => JSON.stringify(v) === JSON.stringify(w);
  return (
    alike(a.own, b.own, (m, n) => m === n || (m.name === n.name && m.density === n.density && (m.look === n.look || sameLook(m.look, n.look)) && json(m.card, n.card))) &&
    alike(a.bodies, b.bodies, (m, n) => sameRef(m.material, n.material)) &&
    alike(a.leftOut, b.leftOut, () => true) &&
    alike(a.given, b.given, (m, n) => m === n) &&
    alike(a.overrides, b.overrides, json)
  );
}

/** Why a material step's `decided`, as a file holds it, is not what the step records (a file edited by hand, cut short or
 *  written by another version), or null. Replay fails such a step alone. */
export function materialDecidedError(command: MaterialStep, decided: unknown): string | null {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const isLook = (v: unknown) => v === null || (isObj(v) && typeof v["name"] === "string" && typeof v["color"] === "string" && /^#[0-9a-f]{6}$/i.test(v["color"]) && typeof v["opacity"] === "number" && v["opacity"] >= 0 && v["opacity"] <= 1);
  const isName = (v: unknown) => typeof v === "string" && v.trim().length > 0 && utf8Bytes(v) <= MAX_MATERIAL_NAME_BYTES;
  const isCard = (v: unknown) => v === null || !("error" in readCard(v));
  const isRef = (v: unknown) => isObj(v) && (typeof v["step"] === "string" || typeof v["builtIn"] === "string");
  const isBodies = (v: unknown) => Array.isArray(v) && v.every((b) => isObj(b) && typeof b["maker"] === "string" && typeof b["body"] === "string");
  const reals = (v: unknown, n: number) => v === undefined || (Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number"));
  if (!isObj(decided)) return `${command} records no decision`;
  const fails = (what: string) => `${command}'s decided ${what}`;
  switch (command) {
    case "material.create":
      if (!isName(decided["name"]) || !isDensity(decided["density"])) return fails("name and density are not a material's");
      return isLook(decided["look"]) && isCard(decided["card"]) ? null : fails("look or card is not a material's");
    case "material.edit": {
      const s = decided["set"];
      if (typeof decided["material"] !== "string" || !isObj(s)) return fails("material and set are not an edit");
      const ok = Object.keys(s).every((k) => ["name", "density", "look", "card"].includes(k)) && (!("name" in s) || isName(s["name"])) && (!("density" in s) || isDensity(s["density"])) && (!("look" in s) || isLook(s["look"])) && (!("card" in s) || isCard(s["card"]));
      return ok ? null : fails("set is not a change of a material");
    }
    case "material.delete":
      return typeof decided["material"] === "string" && (decided["replace"] === null || isRef(decided["replace"])) ? null : fails("material and replace are not materials");
    case "material.assign":
      return isRef(decided["material"]) && isBodies(decided["bodies"]) && (decided["each"] === undefined || decided["each"] === true) ? null : fails("material and bodies are not a material and bodies");
    case "body.mass": {
      const { include, mass } = decided;
      if ((include !== undefined && typeof include !== "boolean") || !isBodies(decided["bodies"])) return fails("include and bodies are not true or false and bodies");
      if (mass !== undefined && mass !== null && !isBodyMass(mass)) return fails("mass is not a mass in kg");
      return include === undefined && mass === undefined ? fails("include and mass are both missing") : null;
    }
    case "component.physical_override": {
      const o = decided["override"];
      const ok = o === null || (isObj(o) && typeof o["mass"] === "number" && reals(o["com"], 3) && reals(o["inertia"], 6) && isOverride(o as unknown as PhysicalOverride));
      return typeof decided["component"] === "string" && ok ? null : fails("override is not a mass override");
    }
  }
}

// --- What the commands answer ---

/** How a card's measured density compares with the one the mass is worked out from. */
export interface DensityComparison {
  readonly assigned_density_kg_m3: number;
  readonly card_density_kg_m3: number;
  readonly relative_difference: number;
  readonly matches_within_relative_tolerance: boolean;
  readonly relative_tolerance: number;
}

/** A design material as material.create, .edit, .list and .inspect give it (upstream MaterialReply). */
export interface MaterialReply {
  readonly name: string;
  readonly density_g_cm3: number;
  readonly appearance: Look | null;
  readonly user: true;
  readonly physical_card?: MaterialCard;
  readonly physical_validation?: CardValidation;
  readonly density_comparison?: DensityComparison;
}

export function materialReply(m: Material & { readonly card: MaterialCard | null }): MaterialReply {
  const base = { name: m.name, density_g_cm3: m.density, appearance: m.look, user: true } as const;
  if (!m.card) return base;
  const measured = cardProperty(m.card, "density")?.kg_m3;
  const assigned = m.density * 1000;
  const difference = measured === undefined ? 0 : Math.abs(assigned - measured) / Math.max(assigned, measured);
  return {
    ...base,
    physical_card: m.card,
    physical_validation: validateCard(m.card),
    ...(measured === undefined ? {} : { density_comparison: { assigned_density_kg_m3: assigned, card_density_kg_m3: measured, relative_difference: difference, matches_within_relative_tolerance: difference <= 1e-9, relative_tolerance: 1e-9 } }),
  };
}
