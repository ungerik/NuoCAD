// Appearances (upstream crates/doc/src/appearance.rs, crates/doc/embedded/assets/appearances/library.rs,
// crates/engine/src/cmd/inspect.rs `appearance`, `appearance_look_kept` and `color_param`, and
// crates/engine/src/schema/appearance.rs, at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md: behaviour and the library's values, not the Rust). The extensions plan's
// "Appearances" (steps AP1 to AP3, decisions 58 to 60) is the design.
//
// A look is a name, an sRGB colour and an opacity; NuoCAD takes no PBR response (decision 60). A design's looks are kept
// by property steps (appearance.assign, .paste, .replace), which build no geometry and have no timeline row: a body's by
// the step that made it (its maker, so a rename keeps it), a face's by `{step, role}` with the point it was given at, a
// component's by its id. What a face shows is the first of its own look, its body's, its component's and its physical
// material's (materials.ts); a body never given one is drawn in the theme's colour. Pure: no kernel, no DOM.

import type { Vec3 } from "../kernel/types.js";

/** A look as upstream's commands report it (LookReply): `color` `#rrggbb` lower case, `opacity` 0 (clear) to 1. */
export interface Look {
  readonly name: string;
  readonly color: string;
  readonly opacity: number;
}

/** Upstream's CUSTOM: the name of a plain colour. */
export const CUSTOM = "Custom";
/** A label (`name`) is at most this many characters (upstream LookLabel). */
export const MAX_LOOK_NAME = 128;
/** Upstream's caps: faces in one call, and overrides a design keeps. */
export const MAX_FACE_SPOTS = 10_000;
export const MAX_OVERRIDES = 100_000;
/** Upstream's default body colour (crates/engine/src/view.rs:120), named `Default` by appearance.pick_up. */
export const DEFAULT_LOOK: Look = { name: "Default", color: "#b0bac6", opacity: 1 };

/** Upstream's threshold for the Glass class (a face drawn see-through) and its least alpha (viewport.rs:4443-4500). */
export const SEE_THROUGH = 0.999;
export const MIN_ALPHA = 0.05;

/** A look's opacity as drawn, in the browser and in agent pictures alike: 1 when opaque enough, else at least MIN_ALPHA. */
export function drawnOpacity(opacity: number): number {
  return opacity >= SEE_THROUGH ? 1 : Math.max(opacity, MIN_ALPHA);
}

/** Whether a material is drawn see-through, where a picture leaves `fade` of its opacity: it is less than opaque, or its
 *  image's alpha shows what is behind (`blend`). */
export function seeThrough(m: { readonly opacity: number; readonly blend?: true }, fade = 1): boolean {
  return m.blend === true || drawnOpacity(m.opacity) * fade < 1;
}

/** Upstream's built-in plain appearances (library.rs LIBRARY): names, sRGB colours and opacity. */
const LIBRARY_VALUES: readonly (readonly [string, readonly [number, number, number], number])[] = [
  ["Aluminum - Satin", [204, 208, 214], 1.0],
  ["Aluminum - Anodized Black", [44, 46, 50], 1.0],
  ["Aluminum - Anodized Blue", [52, 92, 160], 1.0],
  ["Steel - Satin", [158, 164, 172], 1.0],
  ["Stainless Steel - Brushed", [186, 191, 198], 1.0],
  ["Cast Iron", [104, 104, 110], 1.0],
  ["Brass - Polished", [208, 172, 88], 1.0],
  ["Copper", [204, 122, 80], 1.0],
  ["Titanium", [150, 148, 158], 1.0],
  ["ABS - White", [236, 236, 230], 1.0],
  ["ABS - Black", [36, 36, 38], 1.0],
  ["ABS - Red", [196, 40, 40], 1.0],
  ["ABS - Blue", [40, 90, 186], 1.0],
  ["ABS - Yellow", [236, 196, 40], 1.0],
  ["ABS - Green", [52, 150, 80], 1.0],
  ["Rubber - Black", [28, 28, 28], 1.0],
  ["Glass - Clear", [190, 220, 228], 0.25],
  ["Glass - Smoked", [90, 96, 104], 0.45],
  ["Wood - Oak", [190, 146, 92], 1.0],
  ["Paint - Gloss White", [246, 246, 244], 1.0],
];

/** Upstream's opaque PBR finishes (opaque_finishes.rs): refused by name, as NuoCAD's looks take no PBR response (decision 60). */
const PBR_FINISHES: readonly string[] = ["Steel - Satin PBR", "Aluminum - Satin PBR", "Copper - Clean PBR", "ABS - Molded PBR", "PLA - Smooth PBR", "Wood - Oak Uniform PBR Preview"];

/** The twenty plain looks `appearance.assign` takes by name, in upstream's order. */
export const LIBRARY: readonly Look[] = LIBRARY_VALUES.map(([name, rgb, opacity]) => ({ name, color: hex(rgb), opacity }));

/** A library look by its exact name. */
export function libraryLook(name: string): Look | null {
  return LIBRARY.find((l) => l.name === name) ?? null;
}

/** The part of a library name before ` - ` (`Aluminum`), as appearance.library lists it. */
export function category(name: string): string {
  const at = name.indexOf(" - ");
  return at < 0 ? name : name.slice(0, at);
}

/** `#rrggbb`, lower case (upstream solidcraft_color::hex::format). */
export function hex(rgb: readonly [number, number, number] | readonly number[]): string {
  return `#${[0, 1, 2].map((i) => Math.round(rgb[i]!).toString(16).padStart(2, "0")).join("")}`;
}

/** The sRGB bytes of a `#rrggbb` look colour. */
export function rgbOf(color: string): [number, number, number] {
  const h = color.replace(/^#/, "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/**
 * A colour as upstream's color_param reads it: text, trimmed, any number of leading `#`, then six hex digits (a byte may
 * be a `+` and one digit, as Rust's from_str_radix takes it); or three numbers 0–255, rounded. Null: not a colour.
 */
export function colorParam(v: unknown): [number, number, number] | null {
  if (typeof v === "string") {
    const h = v.trim().replace(/^#*/, "");
    if (h.length !== 6 || /[^\p{ASCII}]/u.test(h)) return null;
    const bytes: number[] = [];
    for (let i = 0; i < 6; i += 2) {
      const b = h.slice(i, i + 2);
      if (!/^(?:[0-9A-Fa-f]{2}|\+[0-9A-Fa-f])$/.test(b)) return null;
      bytes.push(parseInt(b.replace("+", ""), 16));
    }
    return [bytes[0]!, bytes[1]!, bytes[2]!];
  }
  if (!Array.isArray(v) || v.length !== 3) return null;
  const c = v.map((x) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 255 ? Math.round(x) : null));
  return c.every((x) => x !== null) ? (c as [number, number, number]) : null;
}

/** Whether `s` is a label upstream's LookLabel takes: 1 to 128 characters, none a control character. */
export function isLabel(s: unknown): s is string {
  return typeof s === "string" && s.length > 0 && [...s].length <= MAX_LOOK_NAME && !/\p{Cc}/u.test(s);
}

/** Whether two looks are the same in every part (appearance.replace matches the full look). */
export function sameLook(a: Look | null | undefined, b: Look | null | undefined): boolean {
  return !!a && !!b && a.name === b.name && a.color === b.color && a.opacity === b.opacity;
}

/** A refusal of a look parameter: the JSON pointer, what was expected (upstream's words), and what came. */
export interface LookRefusal {
  readonly pointer: string;
  readonly expected: string;
  readonly got: unknown;
}

const COLOR_EXPECTED = '`color` must be "#rrggbb" or [r, g, b] with values 0–255';

/** Why an `appearance` name is no look NuoCAD has: a PBR finish or starter recipe (decision 60), or no such name. */
export function unknownAppearance(name: string): LookRefusal {
  if (name.startsWith("starter.") || PBR_FINISHES.includes(name)) {
    return { pointer: "/appearance", expected: `a plain look from appearance.library: \`${name}\` is a PBR finish or starter recipe, which NuoCAD's looks do not take (only an imported model keeps the metalness, roughness and images of its own materials); give its colour instead`, got: name };
  }
  return { pointer: "/appearance", expected: `no appearance \`${name}\` in the library (appearance.library)`, got: name };
}

/**
 * The look `appearance.assign`'s params give (upstream appearance_look_kept without the starter recipes, the PBR
 * response and the kept local library): `appearance` a library name (with `color`, that colour under this name);
 * `color` alone a Custom look, `opacity` within 0–1 (default 1); with `appearance`, `opacity` clamped; `name` a label for a
 * copied look, which needs `color` and not `appearance`. Null: neither given (or `color: null`), a clear.
 */
export function lookParam(p: Readonly<Record<string, unknown>>): { readonly look: Look | null } | { readonly refused: LookRefusal } {
  const name = p["name"];
  if (name !== undefined && name !== null && !isLabel(name)) return { refused: { pointer: "/name", expected: "`name` must be a nonempty label of at most 128 characters without controls", got: name } };
  const color = p["color"], appearance = p["appearance"];
  const hasColor = color !== undefined && color !== null, hasAppearance = appearance !== undefined && appearance !== null;
  if (name !== undefined && name !== null && (!hasColor || hasAppearance)) return { refused: { pointer: "/name", expected: "`name` requires an explicit color and cannot be combined with `appearance`", got: name } };
  if (hasAppearance && typeof appearance !== "string") return { refused: { pointer: "/appearance", expected: "a library appearance's name (appearance.library)", got: appearance } };
  // `opacity: null` is no opacity, as the schema's nullable says.
  const o = p["opacity"] === null ? undefined : p["opacity"];
  if (o !== undefined && (typeof o !== "number" || !Number.isFinite(o))) return { refused: { pointer: "/opacity", expected: "`opacity` must be 0…1", got: o } };
  let look: Look | null;
  if (hasAppearance && hasColor) {
    // A colour with a name: that colour, called that (a name not in the library is fine).
    const c = colorParam(color);
    if (!c) return { refused: { pointer: "/color", expected: COLOR_EXPECTED, got: color } };
    const called = [...(appearance as string)].slice(0, MAX_LOOK_NAME).join("");
    // The name is kept as a look's name, so it is a label as `name` is (appearance.replace takes back what list gives).
    if (!isLabel(called)) return { refused: { pointer: "/appearance", expected: "with `color`, a nonempty name without controls", got: appearance } };
    look = { name: called, color: hex(c), opacity: clamp01(typeof o === "number" ? o : 1) };
  } else if (hasAppearance) {
    const lib = libraryLook(appearance as string);
    if (!lib) return { refused: unknownAppearance(appearance as string) };
    look = typeof o === "number" ? { ...lib, opacity: clamp01(o) } : lib;
  } else if (hasColor) {
    const c = colorParam(color);
    if (!c) return { refused: { pointer: "/color", expected: COLOR_EXPECTED, got: color } };
    if (typeof o === "number" && (o < 0 || o > 1)) return { refused: { pointer: "/opacity", expected: "`opacity` must be 0…1", got: o } };
    look = { name: CUSTOM, color: hex(c), opacity: typeof o === "number" ? o : 1 };
  } else look = null;
  if (look && typeof name === "string") look = { ...look, name };
  return { look };
}

/** A saved look as appearance.replace's `from` and `to` take it: a library name, or `{name, color, opacity}`. */
export function lookValue(v: unknown, pointer: string): { readonly look: Look } | { readonly refused: LookRefusal } {
  if (typeof v === "string") {
    const lib = libraryLook(v);
    return lib ? { look: lib } : { refused: { ...unknownAppearance(v), pointer } };
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return { refused: { pointer, expected: "a library name or a look {name, color, opacity}", got: v } };
  const o = v as Record<string, unknown>;
  if (o["pbr"] !== undefined && o["pbr"] !== null) return { refused: { pointer: `${pointer}/pbr`, expected: "absent: NuoCAD's looks carry no PBR response", got: o["pbr"] } };
  const extra = Object.keys(o).find((k) => !["name", "color", "opacity", "appearance", "pbr"].includes(k));
  if (extra) return { refused: { pointer: `${pointer}/${extra}`, expected: "absent: a look is {name, color, opacity} or {appearance}", got: o[extra] } };
  const r = lookParam(o["appearance"] !== undefined ? o : { color: o["color"], opacity: o["opacity"], ...(o["name"] !== undefined ? { name: o["name"] } : {}) });
  if ("refused" in r) return { refused: { ...r.refused, pointer: `${pointer}${r.refused.pointer}` } };
  if (!r.look) return { refused: { pointer, expected: "a look: a library name or {name, color, opacity} (a clear is no look)", got: v } };
  return { look: r.look };
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** A face's own look: the body by its maker, the face by `{step, role}` (null where the pick named no role: the point
 *  alone then), the point it was given at, and the body's name then (for a list while the body is gone). */
export interface FaceLook {
  readonly maker: string;
  readonly body: string;
  readonly ref: { readonly step: string; readonly role: string } | null;
  readonly point: Vec3;
  readonly look: Look;
}

/** The looks a design gives (upstream Appearances): bodies by maker, faces, components by id. */
export interface Appearances {
  readonly bodies: Map<string, { readonly look: Look; readonly body: string }>;
  readonly faces: FaceLook[];
  readonly components: Map<string, Look>;
}

export function emptyAppearances(): Appearances {
  return { bodies: new Map(), faces: [], components: new Map() };
}

export function overrideCount(a: Appearances): number {
  return a.bodies.size + a.faces.length + a.components.size;
}

/** A face target as an assignment step records it (`decided.faces`). */
export interface FaceTarget {
  readonly maker: string;
  readonly body: string;
  readonly ref: { readonly step: string; readonly role: string } | null;
  readonly point: Vec3;
}

/** What an appearance.assign or .paste step decided when it landed: the look (null: a clear) and its targets bound. A
 *  clear's `faces` also lists every entry that was on a cleared face, so replay drops each. */
export interface AssignDecided {
  readonly look: Look | null;
  readonly bodies: readonly { readonly maker: string; readonly body: string }[];
  readonly faces: readonly FaceTarget[];
  readonly components: readonly string[];
}

/** What an appearance.replace step decided: the exact look matched, its replacement, and the scope bound (null: all). */
export interface ReplaceDecided {
  readonly from: Look;
  readonly to: Look;
  readonly scope: { readonly makers: readonly string[]; readonly components: readonly string[] } | null;
}

export const APPEARANCE_STEPS = ["appearance.assign", "appearance.paste", "appearance.replace"] as const;
export type AppearanceStep = (typeof APPEARANCE_STEPS)[number];
export const isAppearanceStep = (id: string): id is AppearanceStep => (APPEARANCE_STEPS as readonly string[]).includes(id);

const samePoint = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9;
const sameRef = (a: FaceTarget["ref"], b: FaceTarget["ref"]) => !!a && !!b && a.step === b.step && a.role === b.role;

/** Whether face entry `f` is the face `t` names: the same body and the same role, or the same spot. */
export function onFace(f: Pick<FaceLook, "maker" | "ref" | "point">, t: Pick<FaceTarget, "maker" | "ref" | "point">): boolean {
  return f.maker === t.maker && (sameRef(f.ref, t.ref) || samePoint(f.point, t.point));
}

/**
 * An appearance step applied to the table, as upstream's handlers change it: an assignment sets or clears each body's,
 * face's and component's own look (a face gets one entry: a new one replaces any on that face, and goes to the end,
 * where it wins); a replacement rewrites every override whose look is exactly `from`, within the scope. Returns how many
 * overrides it rewrote (a replacement's count).
 */
/** Why a look step's `decided`, as a file holds it, is not what the step records (a file edited by hand, cut short or
 *  written by another version), or null. Replay fails such a step alone rather than reading past its shape. */
export function appearanceDecidedError(command: AppearanceStep, decided: unknown): string | null {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const isLook = (v: unknown) => isObj(v) && typeof v["name"] === "string" && typeof v["color"] === "string" && /^#[0-9a-f]{6}$/i.test(v["color"]) && typeof v["opacity"] === "number" && Number.isFinite(v["opacity"]);
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
  const isPoint = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
  const isRef = (v: unknown) => v === null || (isObj(v) && typeof v["step"] === "string" && typeof v["role"] === "string");
  if (!isObj(decided)) return `${command} records no decided targets`;
  if (command === "appearance.replace") {
    const scope = decided["scope"];
    if (!isLook(decided["from"]) || !isLook(decided["to"])) return `${command}'s decided from and to are not looks`;
    if (scope !== null && !(isObj(scope) && strings(scope["makers"]) && strings(scope["components"]))) return `${command}'s decided scope is not makers and components`;
    return null;
  }
  if (decided["look"] !== null && !isLook(decided["look"])) return `${command}'s decided look is not a look`;
  const bodies = decided["bodies"], faces = decided["faces"];
  if (!Array.isArray(bodies) || !bodies.every((b) => isObj(b) && typeof b["maker"] === "string" && typeof b["body"] === "string")) return `${command}'s decided bodies are not bodies`;
  if (!Array.isArray(faces) || !faces.every((f) => isObj(f) && typeof f["maker"] === "string" && typeof f["body"] === "string" && isRef(f["ref"]) && isPoint(f["point"]))) return `${command}'s decided faces are not faces`;
  if (!strings(decided["components"])) return `${command}'s decided components are not component ids`;
  return null;
}

export function applyAppearanceStep(command: AppearanceStep, decided: Readonly<Record<string, unknown>> | undefined, a: Appearances): number {
  if (!decided) return 0;
  if (command === "appearance.replace") {
    const d = decided as unknown as ReplaceDecided;
    const inScope = (maker: string) => !d.scope || d.scope.makers.includes(maker);
    let count = 0;
    for (const [maker, b] of a.bodies) if (inScope(maker) && sameLook(b.look, d.from)) a.bodies.set(maker, { ...b, look: d.to }), count++;
    for (let i = 0; i < a.faces.length; i++) {
      const f = a.faces[i]!;
      if (inScope(f.maker) && sameLook(f.look, d.from)) a.faces[i] = { ...f, look: d.to }, count++;
    }
    for (const [id, l] of a.components) if ((!d.scope || d.scope.components.includes(id)) && sameLook(l, d.from)) a.components.set(id, d.to), count++;
    return count;
  }
  const d = decided as unknown as AssignDecided;
  for (const b of d.bodies) {
    if (d.look) a.bodies.set(b.maker, { look: d.look, body: b.body });
    else a.bodies.delete(b.maker);
  }
  for (const t of d.faces) {
    for (let i = a.faces.length - 1; i >= 0; i--) if (onFace(a.faces[i]!, t)) a.faces.splice(i, 1);
    if (d.look) a.faces.push({ maker: t.maker, body: t.body, ref: t.ref, point: t.point, look: d.look });
  }
  for (const c of d.components) {
    if (d.look) a.components.set(c, d.look);
    else a.components.delete(c);
  }
  return 0;
}

export function cloneAppearances(a: Appearances): Appearances {
  return { bodies: new Map(a.bodies), faces: [...a.faces], components: new Map(a.components) };
}

/** Whether two tables hold the same overrides in the same order (a call that changes nothing adds no step). */
export function sameAppearances(a: Appearances, b: Appearances): boolean {
  if (a.bodies.size !== b.bodies.size || a.faces.length !== b.faces.length || a.components.size !== b.components.size) return false;
  for (const [k, v] of a.bodies) if (!sameLook(b.bodies.get(k)?.look, v.look)) return false;
  for (const [k, v] of a.components) if (!sameLook(b.components.get(k), v)) return false;
  return a.faces.every((f, i) => {
    const g = b.faces[i]!;
    return f.maker === g.maker && ((f.ref === null && g.ref === null) || sameRef(f.ref, g.ref)) && samePoint(f.point, g.point) && sameLook(f.look, g.look);
  });
}

/** What a body shows: its own look, its component's or its material's, else the colour the file it was imported from gives it (`body`,
 *  null: the theme's colour), each face's own look by face index, and where the body look came from. */
export interface BodyLooks {
  readonly body: Look | null;
  readonly source: "body" | "component" | "material" | "imported" | null;
  /** Face index → that face's own look (sparse). */
  readonly faces: ReadonlyMap<number, Look>;
  /** The faces whose look is the file's colour, not one the design gives (none listed: every face look is the design's). */
  readonly importedFaces?: ReadonlySet<number>;
  /** The design's entry each face shows (absent: none of the design's, or the file's colour): a clear on any piece of
   *  a face a later step split takes the entry away. */
  readonly faceEntries?: ReadonlyMap<number, FaceLook>;
}

/** Whether the design gives the body its look, so that it covers what an imported mesh's file painted it with. */
export function designGivesLook(looks: BodyLooks | undefined): boolean {
  return Boolean(looks?.body) && looks!.source !== "imported";
}

/** The name of a colour a file gave without one (upstream unnamed_colour): `Custom(R,G,B)` when it is opaque, else
 *  `Custom(R,G,B,opacity)`, the opacity to two decimals with at least one shown (`Custom(210,226,240,0.35)`). */
export function unnamedColour(color: string, opacity: number): string {
  const [r, g, b] = rgbOf(color);
  const hundredths = Math.round((Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1) * 100);
  if (hundredths === 100) return `${CUSTOM}(${r},${g},${b})`;
  let fraction = String(hundredths % 100).padStart(2, "0");
  if (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  return `${CUSTOM}(${r},${g},${b},${Math.floor(hundredths / 100)}.${fraction})`;
}

/** A colour read from a file as a look (upstream Look::imported): called what the file calls it, else unnamedColour. */
export function importedLook(c: { readonly color: string; readonly opacity: number; readonly name: string | null }): Look {
  const opacity = Math.min(1, Math.max(0, c.opacity));
  return { name: c.name ?? unnamedColour(c.color, opacity), color: c.color, opacity };
}

/** What a STEP file paints the body one import step made (stepPaints): its look, and each face's by the role the step gave
 *  it (`f1`, `f2`…) and where it was. Carried through later steps by the face's role, as upstream carries imported paint
 *  by face name. */
export interface ImportedPaint {
  readonly body: Look | null;
  /** The body's look was given to it where it comes from (a linked design), so it shows before its material's. */
  readonly own?: true;
  readonly faces: readonly { readonly role: string; readonly point: Vec3; readonly look: Look }[];
}

/** The look a body shows as a whole: its own, else its component's, else its physical material's (`material`; Default has
 *  none). */
export function bodyLookOf(a: Appearances, maker: string, component: string, material: Look | null): { look: Look | null; source: BodyLooks["source"] } {
  const own = a.bodies.get(maker)?.look;
  if (own) return { look: own, source: "body" };
  const comp = a.components.get(component);
  if (comp) return { look: comp, source: "component" };
  return material ? { look: material, source: "material" } : { look: null, source: null };
}

/** A component's name now, by id. */
export function componentNameOf(state: { readonly components: ReadonlyMap<string, { readonly name: string }>; readonly rootName: string }, id: string): string {
  return id === "root" ? state.rootName : (state.components.get(id)?.name ?? id);
}
