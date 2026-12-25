// The params of solid.rib and solid.web (no kernel calls): thin supporting walls along curves of a sketch, filled out to
// the part. solid.rib builds one wall along the open chain its curves make, solid.web one wall along each curve; every
// other option is the same for both, so what is here serves both (WALL_COMMANDS). ribWalls.ts builds the walls.
//
// Adapted from solidcraft crates/engine/src/cmd/features_more.rs (rib_like) and crates/engine/src/schema/features_more.rs
// (RibParams) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md).

import { unit3 } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";
import { MIN_LENGTH_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { MAX_CHAIN_CURVES } from "../sketch/sheets.js";
import type { RibSpec } from "./ribWalls.js";

/** The commands that build walls along curves. */
export const WALL_COMMANDS: ReadonlySet<string> = new Set(["solid.rib", "solid.web"]);
export type WallCommand = "solid.rib" | "solid.web";

/** solid.rib's and solid.web's params (upstream RibParams), without what is not ported yet (RIB_REFUSED_KEYS). */
export interface RibParams {
  /** The sketch the curves are in, by its step id or its name; the last one by default. */
  sketch?: string;
  curves: string[];
  thickness: number | string;
  /** Absent: to the next face. */
  depth?: number | string;
  direction?: "in_plane" | "normal";
  flip?: boolean;
  symmetric?: boolean;
  extend?: boolean;
  draft?: number | string;
  pull?: "X" | "Y" | "Z" | [number, number, number];
  operation?: "join" | "new";
  whole_curves?: boolean;
  name?: string;
}

/** The keys solid.rib and solid.web take. */
export const RIB_KEYS = ["sketch", "curves", "thickness", "depth", "direction", "flip", "symmetric", "extend", "draft", "pull", "operation", "whole_curves", "name"] as const;

/** Upstream's keys they do not take, and what to do instead. */
export const RIB_REFUSED_KEYS: Readonly<Record<string, string>> = {
  body_name: "absent: give the new body's name as name",
  touching: "absent: NuoCAD keeps a join's pieces in one body (upstream's touching separate, which makes each a body of its own, is not ported)",
  copies_keep_side: "absent: a pattern of features repeats the wall as it was built, so a copy always keeps the rib's side",
};

const AXES: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** A draft's pull direction as given: a world axis by its letter or a direction, or null. */
export function pullOf(v: unknown): Vec3 | null {
  if (typeof v === "string") return AXES[v.toUpperCase()] ?? null;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) return null;
  const d = unit3(v as unknown as Vec3);
  return Math.hypot(...d) > 0.5 ? d : null;
}

/** What is wrong with a rib's or a web's params, by the checks that need no document: [pointer, expected, got]. */
export function ribParamsError(command: string, p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const flag = (k: string): [string, string, unknown] | null => (p[k] === undefined || typeof p[k] === "boolean" ? null : [`/${k}`, "true or false", p[k]]);
  const number = (k: string): boolean => typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k]) <= MODEL_RANGE_MM;
  const curves = p["curves"];
  if (!Array.isArray(curves) || !curves.length || curves.length > MAX_CHAIN_CURVES || !curves.every((c) => typeof c === "string" && c.length > 0)) return ["/curves", `a list of 1…${MAX_CHAIN_CURVES} sketch curve ids`, curves];
  // A chain runs along a curve once; a web takes one listed twice as one wall, as upstream does.
  if (command !== "solid.web" && new Set(curves).size !== curves.length) return ["/curves", "each curve once", curves];
  if (!number("thickness") || (p["thickness"] as number) < MIN_LENGTH_MM) return ["/thickness", `the wall's thickness: a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm, or an expression (the rib thickness must be positive)`, p["thickness"]];
  if (p["depth"] !== undefined && (!number("depth") || (p["depth"] as number) < MIN_LENGTH_MM)) return ["/depth", `a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm, an expression, or absent to run to the next face (the rib depth must be positive)`, p["depth"]];
  if (p["direction"] !== undefined && p["direction"] !== "in_plane" && p["direction"] !== "normal") return ["/direction", "in_plane (across the sketch's plane) or normal (along the sketch's normal)", p["direction"]];
  if (p["draft"] !== undefined && !(number("draft") && Math.abs(p["draft"] as number) < 90)) return ["/draft", "an angle between −90° and 90°, or an expression", p["draft"]];
  if (p["pull"] !== undefined) {
    if (p["draft"] === undefined) return ["/pull", "absent without `draft`: a pull direction needs a draft angle", p["pull"]];
    if (!pullOf(p["pull"])) return ["/pull", "X, Y, Z or a non-zero [x, y, z]", p["pull"]];
  }
  if (p["operation"] !== undefined && p["operation"] !== "join" && p["operation"] !== "new") return ["/operation", "join or new", p["operation"]];
  return flag("flip") ?? flag("symmetric") ?? flag("extend") ?? flag("whole_curves");
}

/** The walls a step that passed ribParamsError asks for, along `curves` (its own list, or as later cuts left it). */
export function wallSpec(command: string, p: Readonly<Record<string, unknown>>, curves: readonly string[]): RibSpec {
  const pull = pullOf(p["pull"]);
  return {
    walls: command === "solid.web" ? [...new Set(curves)].map((c) => [c]) : [curves],
    direction: p["direction"] === "normal" ? "normal" : "in_plane",
    thickness: p["thickness"] as number,
    ...(p["depth"] !== undefined ? { depth: p["depth"] as number } : {}),
    flip: p["flip"] === true,
    symmetric: p["symmetric"] === true,
    extend: p["extend"] === true,
    wholeCurves: p["whole_curves"] !== false,
    draft: (p["draft"] as number | undefined) ?? 0,
    ...(pull ? { pull } : {}),
    byCurve: command === "solid.web",
    fitted: p["operation"] === "new",
  };
}
