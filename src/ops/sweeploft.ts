// The params of solid.sweep, surface.sweep, solid.loft and surface.loft (docs/plans/2026-12-07-surfaces.md, slice T3):
// a sweep's path and how the profile rides it, a loft's sections. Ported from solidcraft at b01cd951 (MIT):
// crates/engine/src/cmd/features.rs (sweep, sweep_path, loft, loft_sections), crates/engine/src/cmd/surface.rs
// (surface_sweep, surface_loft), crates/doc/src/eval.rs (path_segments_at, the path from its end nearest the profile).

import type { Vec3 } from "../kernel/types.js";
import { boundarySketches } from "./surfaceshape.js";

/** The sweep this file checks: a surface of sketch curves carried along a path (solid.sweep is the 3D sketches port's, on main
 *  since #82; sweepParamsError still reads its params for the checks they share). */
export const SWEEPS: ReadonlySet<string> = new Set(["surface.sweep"]);

/** The two lofts: a solid through sketch profiles and a surface through chains of sketch curves. */
export const LOFTS: ReadonlySet<string> = new Set(["solid.loft", "surface.loft"]);

/** At most this many loft sections (upstream MAX_LOFT_SECTIONS). */
export const MAX_LOFT_SECTIONS = 50;

/** At most this many path curves (upstream path_segments_at). */
export const MAX_PATH_CURVES = 1000;

/** How a sweep carries its profile (upstream SweepOrientation). */
export type SweepOrientation = "perpendicular" | "parallel" | Vec3;

/** A loft's section as its params name it: a sketch's profile (solid), its curves or profile (surface), or a point of
 *  a sketch the loft closes at (solid, first or last). */
export type LoftSectionParam =
  | { readonly sketch: string; readonly profiles?: unknown; readonly curves?: readonly string[] }
  | { readonly sketch: string; readonly point: string };

const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** A sweep's orientation (default perpendicular), or null when it is none of upstream's forms. */
export function parseSweepOrientation(v: unknown): SweepOrientation | null {
  if (v === undefined || v === "perpendicular") return "perpendicular";
  if (v === "parallel") return "parallel";
  if (isVec3(v) && Math.hypot(...v) > 1e-12) return [...v];
  return null;
}

/** The sketches a sweep, loft or boundary reads besides its own `sketch`: a sweep's path sketch, a loft's section
 *  sketches, a boundary network's sketches. */
export function extraSketches(command: string, p: Record<string, unknown>): string[] {
  if (command === "surface.boundary") return boundarySketches(p);
  if (SWEEPS.has(command)) return isId(p["path_sketch"]) ? [p["path_sketch"]] : [];
  if (LOFTS.has(command) && Array.isArray(p["sections"])) {
    return [...new Set(p["sections"].flatMap((s) => (s !== null && typeof s === "object" && isId((s as { sketch?: unknown }).sketch) ? [(s as { sketch: string }).sketch] : [])))];
  }
  return [];
}

/** A loft's sections, read: null when the list is not well formed (loftParamsError says why). */
export function loftSections(p: Record<string, unknown>): LoftSectionParam[] | null {
  const v = p["sections"];
  if (!Array.isArray(v)) return null;
  const out: LoftSectionParam[] = [];
  for (const s of v) {
    if (s === null || typeof s !== "object" || Array.isArray(s) || !isId((s as { sketch?: unknown }).sketch)) return null;
    out.push(s as LoftSectionParam);
  }
  return out;
}

const PICKS = "\"all\", or a non-empty list of profile indices, {curves: [ids]} or {point: [x, y]} picks";

/** What is wrong with a sweep's params, by the checks that need no document: [pointer, expected, got]. */
export function sweepParamsError(id: "solid.sweep" | "surface.sweep", p: Record<string, unknown>): [string, string, unknown] | null {
  if (!isId(p["path_sketch"])) return ["/path_sketch", "the sketch.create step id of the sketch the path is drawn in", p["path_sketch"]];
  const path = p["path"];
  if (!Array.isArray(path) || path.length === 0 || path.length > MAX_PATH_CURVES) return ["/path", `a list of 1 to ${MAX_PATH_CURVES} curve ids of path_sketch, in order`, path];
  const i = path.findIndex((c) => !isId(c));
  if (i >= 0) {
    const other = path[i] !== null && typeof path[i] === "object";
    return [`/path/${i}`, other ? "a curve id of path_sketch ({sketch, curve} entries, joining curves of several sketches, are not ported)" : "a curve id of path_sketch", path[i]];
  }
  const twice = path.findIndex((c, k) => path.indexOf(c) !== k);
  if (twice >= 0) return [`/path/${twice}`, "each path curve once", path[twice]];
  if (parseSweepOrientation(p["orientation"]) === null) return ["/orientation", "perpendicular (square to the path, turning with it), parallel (as drawn, moving without turning) or [x, y, z] (square to the path, its turn fixed by this direction)", p["orientation"]];
  const scale = p["scale"];
  if (scale !== undefined && !(typeof scale === "number" && Number.isFinite(scale) && scale >= 0.01 && scale <= 100)) return ["/scale", "the profile's scale at the path's end, 0.01…100 (expressions are not ported yet)", scale];
  for (const k of ["stays_surface", "whole_curves"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return [`/${k}`, "true or false", p[k]];
  if (p["whole_curves"] === false) return ["/whole_curves", "absent or true: each run of spans of one curve sweeps one wall (a wall per span, as designs saved before it keep, is not ported)", p["whole_curves"]];
  const operation = p["operation"];
  if (operation !== undefined && !(id === "solid.sweep" && (operation === "new" || operation === "join" || operation === "cut" || operation === "intersect"))) {
    return ["/operation", "new, join, cut or intersect (new_component, which puts the body in a new component, is not ported)", operation];
  }
  return null;
}

/** What is wrong with a loft's params, by the checks that need no document: [pointer, expected, got]. */
export function loftParamsError(id: "solid.loft" | "surface.loft", p: Record<string, unknown>): [string, string, unknown] | null {
  const v = p["sections"];
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_LOFT_SECTIONS) return ["/sections", `a list of 2 to ${MAX_LOFT_SECTIONS} sections, in order`, v];
  const solid = id === "solid.loft";
  const words = solid ? "{sketch, profiles?} (one profile of the sketch) or {sketch, point, tip?: pointed} (first or last: the loft closes at that sketch point); a body's face as a section is not ported" : "{sketch, curves?, profiles?} (one chain of the sketch's curves, or one profile without holes); a body's edges as a section are not ported";
  for (let i = 0; i < v.length; i++) {
    const s = v[i] as unknown;
    const at = `/sections/${i}`;
    if (s === null || typeof s !== "object" || Array.isArray(s)) return [at, words, s];
    const o = s as Record<string, unknown>;
    if (!isId(o["sketch"])) return [at, words, s];
    const allowed = solid ? ["sketch", "profiles", "point", "tip"] : ["sketch", "curves", "profiles"];
    const extra = Object.keys(o).find((k) => !allowed.includes(k));
    if (extra !== undefined) return [`${at}/${extra}`, `absent: a section is ${words}`, o[extra]];
    if (o["point"] !== undefined) {
      if (!isId(o["point"])) return [`${at}/point`, "a point id of the section's sketch", o["point"]];
      if (o["profiles"] !== undefined) return [`${at}/profiles`, "absent with `point`: a point section has no profile", o["profiles"]];
      if (i !== 0 && i !== v.length - 1) return [`${at}/point`, "absent: only the first or last section may be a point (the loft closes there)", o["point"]];
      if (o["tip"] !== undefined && o["tip"] !== "pointed") return [`${at}/tip`, "pointed (an apex; tangent, a dome to the point, is not ported)", o["tip"]];
    } else if (o["tip"] !== undefined) return [`${at}/tip`, "absent without `point`", o["tip"]];
    const profiles = o["profiles"];
    if (profiles !== undefined && !(profiles === "all" || (Array.isArray(profiles) && profiles.length === 1))) return [`${at}/profiles`, `${PICKS}: one pick, a section is one profile`, profiles];
    const curves = o["curves"];
    if (curves !== undefined && !(Array.isArray(curves) && curves.length > 0 && curves.length <= MAX_PATH_CURVES && curves.every(isId) && new Set(curves).size === curves.length)) return [`${at}/curves`, `a non-empty list of at most ${MAX_PATH_CURVES} curve ids, each once`, curves];
    if (curves !== undefined && profiles !== undefined) return [`${at}/profiles`, "absent with `curves`: a section is one chain", profiles];
  }
  if (v.every((s) => (s as Record<string, unknown>)["point"] !== undefined)) return ["/sections", "at least one section with a profile", v];
  for (const k of ["faced", "stays_surface"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return [`/${k}`, "true or false", p[k]];
  const operation = p["operation"];
  if (operation !== undefined && !(solid && (operation === "new" || operation === "join" || operation === "cut" || operation === "intersect"))) {
    return ["/operation", "new, join, cut or intersect (new_component, which puts the body in a new component, is not ported)", operation];
  }
  return null;
}
