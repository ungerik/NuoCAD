// The params of solid.revolve and surface.revolve (docs/plans/2026-12-07-surfaces.md, slice T3): the axis, the angles
// and To Object. Upstream picks a model edge or face for the axis by a point on it; NuoCAD names it by reference
// (`{step, role}`), so the axis survives a rename (owner decision 2026-12-10).
// Ported from solidcraft at b01cd951 (MIT): crates/engine/src/cmd/features.rs (revolve, axis_param),
// crates/engine/src/cmd/surface.rs (surface_revolve), crates/doc/src/eval.rs (revolve_extent_for_handle).

import { AXIS_ROLE, type EntityRef } from "../log/document.js";
import type { Vec3 } from "../kernel/types.js";
import { isEdgeRef } from "./edgeRefs.js";
import { parseFaceRef } from "./sketchplane.js";

/** The two revolves: a solid of sketch profiles and a surface of sketch curves. */
export const REVOLVES: ReadonlySet<string> = new Set(["solid.revolve", "surface.revolve"]);

/** What a revolve turns about, as its params name it. */
export type RevolveAxis =
  /** A line of the profile's sketch, by curve id. */
  | { readonly kind: "line"; readonly curve: string }
  /** The sketch's own x or y axis (through its origin). */
  | { readonly kind: "sketch"; readonly axis: "x" | "y" }
  /** A world axis through the origin. */
  | { readonly kind: "world"; readonly axis: "X" | "Y" | "Z" }
  /** A line in space, `origin` and `dir` in mm. */
  | { readonly kind: "line3"; readonly origin: Vec3; readonly dir: Vec3 }
  /** A line of another sketch (its sketch.create step id), followed in that sketch. */
  | { readonly kind: "other"; readonly sketch: string; readonly curve: string }
  /** A straight or circular edge of the model. */
  | { readonly kind: "edge"; readonly ref: EntityRef }
  /** A cylindrical face of the model: about its axis. */
  | { readonly kind: "face"; readonly ref: EntityRef }
  /** A construction axis, by its step (`{axis: <step id>}`; a call may give its name). */
  | { readonly kind: "axis"; readonly ref: EntityRef };

const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** A revolve's axis param, or null when it is none of upstream's forms NuoCAD takes. */
export function parseRevolveAxis(v: unknown): RevolveAxis | null {
  if (v === "x" || v === "y") return { kind: "sketch", axis: v };
  if (v === "X" || v === "Y" || v === "Z") return { kind: "world", axis: v };
  if (typeof v === "string") return v.length > 0 && v.length <= 200 ? { kind: "line", curve: v } : null;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  // As upstream saves them (timeline.inspect): {type: world, axis}, {type: sketch_axis, axis}.
  if (keys === "axis,type" && o["type"] === "world" && (o["axis"] === "X" || o["axis"] === "Y" || o["axis"] === "Z")) return { kind: "world", axis: o["axis"] };
  if (keys === "axis,type" && o["type"] === "sketch_axis" && (o["axis"] === "x" || o["axis"] === "y")) return { kind: "sketch", axis: o["axis"] };
  if (keys === "dir,origin" && isVec3(o["origin"]) && isVec3(o["dir"]) && Math.hypot(...o["dir"]) > 1e-12) return { kind: "line3", origin: [...o["origin"]], dir: [...o["dir"]] };
  if (keys === "curve,sketch" && typeof o["sketch"] === "string" && o["sketch"].length > 0 && typeof o["curve"] === "string" && o["curve"].length > 0) return { kind: "other", sketch: o["sketch"], curve: o["curve"] };
  if (keys === "edge" && isEdgeRef(o["edge"])) return { kind: "edge", ref: o["edge"] };
  if (keys === "axis" && typeof o["axis"] === "string" && o["axis"].trim() !== "" && o["axis"].length <= 200) {
    return o["axis"] === "X" || o["axis"] === "Y" || o["axis"] === "Z" ? { kind: "world", axis: o["axis"] } : { kind: "axis", ref: { step: o["axis"], role: AXIS_ROLE } };
  }
  if (keys === "face") {
    const f = parseFaceRef(o["face"]);
    return f ? { kind: "face", ref: f } : null;
  }
  return null;
}

/** The model reference a revolve's axis names, if any. */
export function revolveAxisRef(v: unknown): EntityRef | null {
  const a = parseRevolveAxis(v);
  return a && (a.kind === "edge" || a.kind === "face") ? a.ref : null;
}

/** The faces and edges of the model a revolve names: its axis's edge or face, and its To face. `key` is the param, `path`
 *  the pointer to the reference in it. */
export function revolveRefList(p: Record<string, unknown>): { key: "axis" | "to"; path: string; kind: "face" | "edge"; ref: EntityRef }[] {
  const out: { key: "axis" | "to"; path: string; kind: "face" | "edge"; ref: EntityRef }[] = [];
  const axis = parseRevolveAxis(p["axis"]);
  if (axis?.kind === "edge") out.push({ key: "axis", path: "/axis/edge", kind: "edge", ref: axis.ref });
  if (axis?.kind === "face") out.push({ key: "axis", path: "/axis/face", kind: "face", ref: axis.ref });
  const to = parseRevolveTo(p["to"]);
  if (to && "face" in to) out.push({ key: "to", path: "/to/face", kind: "face", ref: to.face });
  return out;
}

/** Where a revolve turns to (upstream To Object): a point, a plane (XY, XZ, YZ or {origin, normal}) or a planar face. */
export type RevolveTo = { readonly point: Vec3 } | { readonly plane: { readonly origin: Vec3; readonly normal: Vec3 } } | { readonly face: EntityRef };

/** A revolve's `to`, or null when it is none of the forms NuoCAD takes. */
export function parseRevolveTo(v: unknown): RevolveTo | null {
  if (isVec3(v)) return { point: [...v] };
  const word = (w: unknown) => (w === "XY" ? { origin: [0, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 } : w === "XZ" ? { origin: [0, 0, 0] as Vec3, normal: [0, 1, 0] as Vec3 } : w === "YZ" ? { origin: [0, 0, 0] as Vec3, normal: [1, 0, 0] as Vec3 } : null);
  const w = word(v);
  if (w) return { plane: w };
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (keys === "plane") {
    const p = word(o["plane"]);
    return p ? { plane: p } : null;
  }
  if (keys === "normal,origin" && isVec3(o["origin"]) && isVec3(o["normal"]) && Math.hypot(...o["normal"]) > 1e-12) return { plane: { origin: [...o["origin"]], normal: [...o["normal"]] } };
  if (keys === "face") {
    const f = parseFaceRef(o["face"]);
    return f ? { face: f } : null;
  }
  return null;
}

const AXIS_WORDS =
  "a line of the sketch by its id, x or y (the sketch's axes), X, Y or Z (world), {type: world, axis}, {origin, dir}, {sketch, curve} (a line of another sketch, by its sketch.create step id), {edge: {step, role}} (a straight or circular edge), {face: {step, role}} (a cylinder, cone or torus) or a construction axis by its step id or name ({axis: id})";
const TO_WORDS = "[x, y, z] (turn until that point), XY, XZ, YZ, {plane: XY|XZ|YZ}, {origin, normal} (a plane through the axis) or {face: {step, role}} (a planar face through the axis); a construction plane or point is not taken here yet";

/** What is wrong with a revolve's params, by the checks that need no document: [pointer, expected, got]. */
export function revolveParamsError(id: "solid.revolve" | "surface.revolve", p: Record<string, unknown>): [string, string, unknown] | null {
  if (p["axis"] === undefined || !parseRevolveAxis(p["axis"])) return ["/axis", AXIS_WORDS, p["axis"]];
  const to = p["to"];
  if (to !== undefined) {
    if (id === "surface.revolve") return ["/to", "absent: a surface revolve turns by its angle (To Object is solid.revolve's)", to];
    if (!parseRevolveTo(to)) return ["/to", TO_WORDS, to];
    for (const k of ["angle", "angle2", "direction"]) if (p[k] !== undefined) return [`/${k}`, "absent with `to`: the target gives the angle", p[k]];
  }
  const angle = p["angle"];
  if (angle !== undefined && !(typeof angle === "number" && Number.isFinite(angle) && Math.abs(angle) > 1e-9 && Math.abs(angle) <= 360)) {
    return ["/angle", "degrees, more than 0 and at most 360 either way (a negative angle turns the other way; expressions are not ported yet)", angle];
  }
  const angle2 = p["angle2"];
  if (angle2 !== undefined && !(typeof angle2 === "number" && Number.isFinite(angle2) && Math.abs(angle2) <= 360)) return ["/angle2", "degrees, at most 360 either way: the other side's angle", angle2];
  const direction = p["direction"];
  if (direction !== undefined && !(typeof direction === "string" && /^(symmetric|positive)$/i.test(direction))) return ["/direction", "symmetric (the angle split either side of the sketch plane) or positive (one way, as without it)", direction];
  for (const k of ["symmetric", "faced", "stays_surface", "whole_curves"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return [`/${k}`, "true or false", p[k]];
  if (p["whole_curves"] === false) return ["/whole_curves", "absent or true: each run of spans of one curve turns one face (a face per span, as designs saved before it keep, is not ported)", p["whole_curves"]];
  const operation = p["operation"];
  if (operation !== undefined && !(id === "solid.revolve" && (operation === "new" || operation === "join" || operation === "cut" || operation === "intersect"))) {
    return ["/operation", "new, join, cut or intersect (new_component, which puts the body in a new component, is not ported)", operation];
  }
  const convention = p["convention"];
  if (convention !== undefined && convention !== "sketch_normal") return ["/convention", "sketch_normal (legacy_axis_start keeps older designs' starts; NuoCAD has none)", convention];
  return null;
}

/** The start and sweep (degrees) a revolve's angles give (upstream revolve_extent_for_handle): `angle2` turns the other
 *  side first, `symmetric` splits the angle either side of the sketch plane. */
export function revolveSpan(p: Record<string, unknown>): { start: number; sweep: number } {
  const angle = typeof p["angle"] === "number" ? p["angle"] : 360;
  const angle2 = typeof p["angle2"] === "number" ? p["angle2"] : undefined;
  const symmetric = p["symmetric"] === true || (typeof p["direction"] === "string" && p["direction"].toLowerCase() === "symmetric");
  if (angle2 !== undefined) return { start: -angle2, sweep: angle + angle2 };
  if (symmetric) return { start: -angle / 2, sweep: angle };
  return { start: 0, sweep: angle };
}
