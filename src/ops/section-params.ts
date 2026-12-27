// The params of the Section Analysis commands (upstream crates/engine/src/schema/section.rs at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6; section.ts has the rules the schemas cannot say). A light module (schemas
// only), so the UI's command list and describe_command read them without the kernel.

import { array, bodyRef, coordinate, flag, integer, literal, number, object, optional, point3, string, text, tuple, union, type Infer, type Schema } from "./schema.js";
import { MAX_SAVED_SECTION_NAME_CHARS, MAX_SECTION_PLANES, type SectionParams } from "./section.js";

/** The plane to cut on. */
const planeSchema = union(
  [text(200, "XY, XZ or YZ, or a construction plane by its name or step id"), object({ origin: optional(point3("a point on the plane, mm (default the world origin)")), normal: tuple([number(), number(), number()], "its direction, of any length but zero") })],
  "XY, XZ, YZ, a construction plane's name or step id, or {origin: [x, y, z], normal: [x, y, z]} of numbers",
  "the plane: XY (its normal +Z), XZ (+Y), YZ (+X), a construction plane by its name or step id, or {origin, normal} in the world",
);
const offset = coordinate("how far the cut moves against the plane's normal as given, before any flip: positive cuts more away, into the part from a face's outward plane (XY: -Z, XZ: -Y, YZ: -X)");
const at = coordinate("the cut's world coordinate on the named plane's axis (XY: Z, XZ: Y, YZ: X), instead of offset");

/** A slab's thickness: 0 keeps just the cut. */
const thickness = (description: string): Schema<number> => {
  const base = coordinate(description);
  const expected = "`slice` must be a thickness of 0 or more";
  return { ...base, check: (v, p) => base.check(v, p) ?? ((v as number) >= 0 ? null : { pointer: p, expected, got: v }), json: () => ({ ...base.json(), minimum: 0 }) };
};
const flagOf = (key: string, description: string): Schema<boolean> => {
  const base = flag(description);
  return { ...base, check: (v, p) => (typeof v === "boolean" ? null : { pointer: p, expected: `\`${key}\` must be true or false`, got: v }) };
};
const planeId = (description: string) => integer(description);
const planeIds = (description: string) => union([integer(), array(integer(), { max: MAX_SECTION_PLANES * 4 })], "a plane's id or a list of them", description);
const savedName = `1 to ${MAX_SAVED_SECTION_NAME_CHARS} characters once the spaces around it are cut`;

export const sectionParams = object({
  plane: optional(planeSchema),
  offset: optional(offset),
  at: optional(at),
  flip: optional(flagOf("flip", "hide the other side; the plane stays where it is")),
  slice: optional(thickness("hide both sides, keeping only a slab this thick (mm) about the plane; 0: just the cut. It counts as two planes. Without it, a plane made or moved hides one side")),
  hatch: optional(flagOf("hatch", "hatch the cut faces, for the whole section (default true, or as it was with add or replace)")),
  clear: optional(flagOf("clear", "true: turn the section off, all its planes")),
  add: optional(flagOf("add", `add the plane to the section, starting one if there is none, instead of replacing it: the section keeps only what every plane keeps (at most ${MAX_SECTION_PLANES} planes, hidden ones included)`)),
  replace: optional(planeId("a plane's id: move that plane to `plane`, keeping its id and the others; a hidden one is shown")),
  remove: optional(planeId("a plane's id: take it out (the last turns the section off)")),
  hide: optional(planeIds("a plane's id or a list of them: they stay in the section and cut nothing until shown")),
  show: optional(planeIds("a plane's id or a list of them: show hidden planes again")),
  folder: optional(flagOf("folder", "the Analysis folder's eye: false hides the planes on show, true brings them back")),
  save: optional(string(`a name (${savedName}): keep the plane made or moved as a saved section too, replacing one of that name, in the same undo step; with replace, a saved section that has the plane moved keeps its other planes`)),
});

export const sectionSaveParams = object({
  name: string(`what to call it, ${savedName}; a saved section of that name is replaced`),
  plane: optional(planeId("keep only this plane of the section (by id), as one on show, instead of the whole section")),
});
export const sectionShowParams = object({
  section: string("the saved section, by name"),
  add: optional(flagOf("add", "add its planes to the section on show instead of replacing it (a plane already there is shown, not added twice)")),
});
export const sectionRenameParams = object({
  section: string("the saved section, by name"),
  name: string(`the new name, ${savedName}; no other saved section may have it`),
});
export const sectionDeleteParams = object({ section: string("the saved section, by name: its planes leave the section on show with it") });
export const sectionListParams = object({});
export const sectionMeasureParams = object({
  plane: planeSchema,
  offset: optional(offset),
  at: optional(at),
  bodies: optional(array(bodyRef(), { max: 10_000 }, "the bodies to measure, by name; each is listed, with area 0 when the plane misses it (default: every body the plane cuts)")),
});

/** The section of one picture (`section` of `screenshot`, src/view/pictureSection.ts). */
const picturePlane = object({ plane: planeSchema, offset: optional(offset), at: optional(at), flip: sectionParams.properties["flip"]!, slice: sectionParams.properties["slice"]!, hatch: sectionParams.properties["hatch"]! });
export const pictureSectionSchema = union(
  [literal(false), string(), picturePlane, array(picturePlane, { min: 1, max: MAX_SECTION_PLANES })],
  "false, a saved section's name, a plane or a list of planes",
);
export type PictureSection = false | string | SectionParams | readonly SectionParams[];

/** The commands that change the section on show or the saved ones (the reads are src/ops/commands/inspect.section.ts). */
export const SECTION_PARAMS = {
  "inspect.section": sectionParams,
  "inspect.section.save": sectionSaveParams,
  "inspect.section.show": sectionShowParams,
  "inspect.section.rename": sectionRenameParams,
  "inspect.section.delete": sectionDeleteParams,
} as const;
export type SectionCommand = keyof typeof SECTION_PARAMS;
export const isSectionCommand = (id: string): id is SectionCommand => Object.hasOwn(SECTION_PARAMS, id);

/** The keys each takes (cadops.ts KEYS). */
export const SECTION_KEYS = Object.fromEntries(Object.entries(SECTION_PARAMS).map(([id, s]) => [id, Object.keys(s.properties)])) as Record<SectionCommand, string[]>;

export type SectionMeasureParams = Infer<typeof sectionMeasureParams>;
