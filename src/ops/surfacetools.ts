// The params of the surface tools for imported shells (docs/plans/2026-12-07-surfaces.md, slices T1 and T2): stitch,
// unstitch, reverse normal, offset and patch; trim, untrim and extend. Upstream picks faces and edges by points on them; NuoCAD names them by reference
// (`{step, role}`), so a pick survives a rename and an amend of the step before it (owner decision 2026-12-10).
// Ported from solidcraft at b01cd951 (MIT): crates/engine/src/cmd/surface.rs.

import type { EntityRef, FoldedStep } from "../log/document.js";
import type { ExtendMode, PatchContinuity, Vec3 } from "../kernel/types.js";
import { MAX_FAIR_ITERATIONS } from "../kernel/fair.js";
import { isEdgeRef } from "./edgeRefs.js";
import { isFullRound } from "./fullRound.js";
import { parseFaceRef } from "./sketchplane.js";

/** The surface tools of slices T1, T2, T4 and T5, each a step that builds or changes bodies from faces and edges it names. */
export const SURFACE_TOOLS: ReadonlySet<string> = new Set(["surface.stitch", "surface.unstitch", "surface.reverse_normal", "surface.offset", "surface.patch", "surface.trim", "surface.untrim", "surface.extend", "surface.ruled", "surface.blend", "surface.boundary", "surface.fillet", "surface.chamfer", "surface.fair", "surface.match"]);

/** The tools that change the bodies they name in place or take them apart (stitch, unstitch, reverse normal, trim,
 *  extend, fair, match, and an untrim in place); offset and patch make a body of their own. */
export const SURFACE_MODIFIERS: ReadonlySet<string> = new Set(["surface.stitch", "surface.unstitch", "surface.reverse_normal", "surface.trim", "surface.extend", "surface.untrim", "surface.fair", "surface.match"]);

/** Whether a step names its faces and edges as a surface tool does (surfaceRefList), recorded by role: the surface tools,
 *  and the solid commands that take faces, a fillet only as a full round. */
export function namesFaces(command: string, params: unknown): boolean {
  return SURFACE_TOOLS.has(command) || command === "solid.thread" || command === "solid.shell" || command === "solid.pattern.rectangular" || command === "solid.pattern.circular" || isFullRound(command, params);
}

/** Upstream's limit on points to keep (keep_points). */
export const MAX_KEEP_POINTS = 10_000;
/** Upstream's limit on an extension's distance (mm). */
export const MAX_EXTENSION_MM = 1_000_000;
/** The modes an extension takes (upstream ExtendMode). */
export const EXTEND_MODES: readonly ExtendMode[] = ["natural", "tangent", "curvature", "law"];

/** What a patch on a loop of edges records: that it fills the loop as one opening, `loop_fill` (upstream #32372, #37997:
 *  a loop of fewer than three corners filled as a ring, a crown one smooth rise of the loop's shape). A step without it
 *  keeps its shape; a rim of one edge, which came out wrong, is filled the new way in every step. */
export function patchDecision(params: Record<string, unknown>): { loop_fill: true } | undefined {
  return Array.isArray(params["edges"]) ? { loop_fill: true } : undefined;
}

/** What a match records beside its bodies: that the side running along the target's edges moves and the face's holes and
 *  side cuts stay, `keeps_cuts` (upstream #35139, #34649). A step without it moves the side of least mean distance and
 *  loses them, as when it was recorded. */
export const MATCH_KEEPS_CUTS = { keeps_cuts: true } as const;

/** What a match records too: that the body's other faces stay unless the step's `keep_other_faces` is false,
 *  `keeps_faces` (upstream #36298). A step without it gives the rebuilt face alone, as when it was recorded, also once it
 *  is edited, until an edit gives `keep_other_faces: true`: what was made on that face later still fits. */
export const MATCH_KEEPS_FACES = { keeps_faces: true } as const;

/** What a trim by a whole body records beside its bodies: that one point to keep means a side of a tool that closes, its
 *  inside or its outside, `keeps_side` (upstream #36279). A step without it keeps the piece its point lies on. */
export function trimDecision(params: Record<string, unknown>): { keeps_side?: true } {
  const tool = trimTool(params["tool"]);
  return tool && "body" in tool ? { keeps_side: true } : {};
}

/** Upstream MAX_FILL_POINTS: the points a patch passes through. */
export const MAX_PATCH_POINTS = 64;
/** Upstream crown_param's range. */
export const CROWN_MIN = -0.9;
export const CROWN_MAX = 3;
/** Upstream offset's default join tolerance (mm). */
export const OFFSET_TOLERANCE = 0.01;
/** The references a surface tool takes in one list, as a fillet's edges (MAX_FILLET_REFS). */
export const MAX_SURFACE_REFS = 1000;

/** A list of face references, or null when any entry is not one (an empty list is null too). */
export function parseFaceRefs(v: unknown): EntityRef[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out: EntityRef[] = [];
  for (const f of v) {
    const r = parseFaceRef(f);
    if (!r) return null;
    out.push(r);
  }
  return out;
}

/** A list of edge references, or null when any entry is not one (an empty list is null too). */
export function parseEdgeRefs(v: unknown): EntityRef[] | null {
  return Array.isArray(v) && v.length > 0 && v.every(isEdgeRef) ? (v as EntityRef[]).map((r) => ({ ...r })) : null;
}

/** Whether two references name the same entity of the same step, as written. */
export function sameRef(a: EntityRef, b: EntityRef): boolean {
  return a.step === b.step && a.role === b.role && a.index === b.index;
}

/** The orders a patch builds (upstream g0…g4; OCCT's filling meets its neighbours to G2 at most). */
const ORDERS: readonly PatchContinuity[] = ["g0", "g1", "g2"];
const UNBUILT = new Set(["g3", "g4"]);

/** What a patch's `continuity` asks of each of its `edges` (upstream patch_continuity): one word for every edge, a list
 *  of `{edge, g}` for some (the rest g0), or `{all, edges}`; an entry's `edge` names one of the patch's edges. A string
 *  says what is wrong: an order NuoCAD does not build starts "not supported yet". */
export function patchContinuity(v: unknown, edges: readonly EntityRef[]): PatchContinuity[] | string {
  const word = (g: unknown): PatchContinuity | string => {
    if (typeof g === "string" && (ORDERS as readonly string[]).includes(g)) return g as PatchContinuity;
    if (typeof g === "string" && UNBUILT.has(g)) return `not supported yet: continuity ${g} (NuoCAD's patch meets its neighbours to g2 at most)`;
    return "a continuity of g0, g1 or g2";
  };
  const listed = (list: unknown, all: PatchContinuity): PatchContinuity[] | string => {
    if (!Array.isArray(list)) return "`continuity` edges must be a list of {edge: {step, role}, g}";
    const out = edges.map(() => all);
    const seen = new Set<number>();
    for (const e of list) {
      if (e === null || typeof e !== "object" || Array.isArray(e) || Object.keys(e).some((k) => k !== "edge" && k !== "g")) return "each `continuity` entry {edge: {step, role}, g}";
      const o = e as Record<string, unknown>;
      if (!isEdgeRef(o["edge"])) return "a `continuity` entry's `edge` must be {step, role}";
      const k = edges.findIndex((x) => sameRef(x, o["edge"] as EntityRef));
      if (k < 0) return "a `continuity` entry's `edge` must be one of the patch's `edges`";
      if (seen.has(k)) return "each edge once in `continuity`";
      seen.add(k);
      const g = word(o["g"]);
      if (!ORDERS.includes(g as PatchContinuity)) return g;
      out[k] = g as PatchContinuity;
    }
    return out;
  };
  if (v === undefined || v === null) return edges.map(() => "g0");
  if (typeof v === "string") {
    const g = word(v);
    return ORDERS.includes(g as PatchContinuity) ? edges.map(() => g as PatchContinuity) : g;
  }
  if (Array.isArray(v)) return listed(v, "g0");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Object.keys(o).some((k) => k !== "all" && k !== "edges")) return "`continuity` as {all, edges}";
    const all = o["all"] === undefined ? "g0" : word(o["all"]);
    if (!ORDERS.includes(all as PatchContinuity)) return all;
    return o["edges"] === undefined ? edges.map(() => all as PatchContinuity) : listed(o["edges"], all as PatchContinuity);
  }
  return "`continuity` must be g0, g1 or g2, or a list of {edge, g}";
}

/** A patch's `points`: at most MAX_PATCH_POINTS finite [x, y, z]; a string says what is wrong. */
export function patchPoints(v: unknown): Vec3[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_PATCH_POINTS) return `\`points\` must list at most ${MAX_PATCH_POINTS} points [x, y, z]`;
  const out: Vec3[] = [];
  for (const q of v) {
    if (!Array.isArray(q) || q.length !== 3 || !q.every((x) => typeof x === "number" && Number.isFinite(x))) return "a patch point must be a finite [x, y, z]";
    out.push([q[0], q[1], q[2]] as Vec3);
  }
  return out;
}

/** One face or edge a surface tool names, with the key it sits under and its place there (an index in a list). */
export interface SurfaceRef {
  readonly key: string;
  readonly at: number | null;
  readonly kind: "face" | "edge";
  readonly ref: EntityRef;
}

/** Every face and edge a surface tool names: an unstitch's, reverse normal's or offset's `faces`, a patch's or an
 *  extend's `edges`, a trim's tool face, an untrim's face and holes, an extend's face to go up to. */
export function surfaceRefList(step: Pick<FoldedStep, "command" | "params">): SurfaceRef[] {
  const p = step.params;
  const list = (key: string, kind: "face" | "edge"): SurfaceRef[] => {
    const refs = kind === "face" ? parseFaceRefs(p[key]) : parseEdgeRefs(p[key]);
    return (refs ?? []).map((ref, at) => ({ key, at, kind, ref }));
  };
  const one = (key: string): SurfaceRef[] => {
    const ref = parseFaceRef(p[key]);
    return ref ? [{ key, at: null, kind: "face", ref }] : [];
  };
  switch (step.command) {
    case "surface.unstitch":
    case "surface.reverse_normal":
    case "surface.offset":
    case "surface.fair":
      return list("faces", "face");
    case "surface.patch":
      return list("edges", "edge");
    // No surface tools, but they name their faces as these do.
    case "solid.shell":
    case "solid.pattern.rectangular":
    case "solid.pattern.circular":
      return list("faces", "face");
    case "solid.fillet":
      return isFullRound(step.command, p) ? list("faces", "face") : [];
    case "solid.thread":
      return one("face");
    case "surface.trim":
      return one("tool");
    case "surface.untrim":
      return [...one("face"), ...list("holes", "edge")];
    case "surface.extend":
      return [...list("edges", "edge"), ...one("up_to")];
    case "surface.ruled":
      return [...list("edges", "edge"), ...one("face")];
    case "surface.blend":
      return [...list("from", "edge"), ...list("to", "edge")];
    case "surface.match":
      return [...list("faces", "face"), ...list("edges", "edge")];
  }
  return [];
}

/** The faces or edges a surface tool names: an unstitch's, reverse normal's, offset's or fair's `faces`, a patch's `edges`. */
export function surfaceToolRefs(step: Pick<FoldedStep, "command" | "params">): { kind: "face" | "edge"; refs: EntityRef[] } | null {
  if (step.command === "surface.patch") {
    const refs = parseEdgeRefs(step.params["edges"]);
    return refs ? { kind: "edge", refs } : null;
  }
  if (step.command === "surface.unstitch" || step.command === "surface.reverse_normal" || step.command === "surface.offset" || step.command === "surface.fair") {
    const refs = parseFaceRefs(step.params["faces"]);
    return refs ? { kind: "face", refs } : null;
  }
  return null;
}

/** A patch's `continuity` with each entry's edge as the patch records it (`recorded[k]` for `sent[k]`: an index pick by
 *  its role). */
export function recordedContinuity(v: unknown, sent: readonly EntityRef[], recorded: readonly EntityRef[]): unknown {
  const swap = (e: unknown): unknown => {
    if (e === null || typeof e !== "object" || !isEdgeRef((e as { edge?: unknown }).edge)) return e;
    const k = sent.findIndex((x) => sameRef(x, (e as { edge: EntityRef }).edge));
    return k < 0 ? e : { ...(e as object), edge: recorded[k] };
  };
  if (Array.isArray(v)) return v.map(swap);
  if (v !== null && typeof v === "object" && Array.isArray((v as { edges?: unknown }).edges)) return { ...(v as object), edges: (v as { edges: unknown[] }).edges.map(swap) };
  return v;
}

/** What is wrong with a surface tool's params, by the checks that need no document (cadops paramsError). Each answer
 *  is [pointer, expected, got]. */
export function surfaceToolParamsError(id: string, p: Record<string, unknown>, limits: { maxBodies: number; maxId: number; range: number }): [string, string, unknown] | null {
  const name = (k: string): [string, string, unknown] | null => (p[k] === undefined || (typeof p[k] === "string" && p[k].length > 0 && p[k].length <= limits.maxId) ? null : [`/${k}`, "a non-empty name", p[k]]);
  const bool = (k: string): [string, string, unknown] | null => (p[k] === undefined || typeof p[k] === "boolean" ? null : [`/${k}`, "true or false", p[k]]);
  const length = (k: string, min: number, open: boolean): [string, string, unknown] | null => {
    const v = p[k];
    if (v === undefined) return null;
    return typeof v === "number" && Number.isFinite(v) && (open ? v > min : v >= min) && v <= limits.range ? null : [`/${k}`, `a number in mm, ${open ? "above" : "at least"} ${min} and at most ${limits.range} (expressions are not ported yet)`, v];
  };
  const faces = (required: boolean): [string, string, unknown] | null => {
    if (p["faces"] === undefined) return required ? ["/faces", "a non-empty list of faces {step, role}", undefined] : null;
    const refs = parseFaceRefs(p["faces"]);
    if (!refs || refs.length > MAX_SURFACE_REFS) return ["/faces", `a list of 1 to ${MAX_SURFACE_REFS} faces {step, role} or {step, index} (upstream's points on the faces are picks, which NuoCAD names by reference)`, p["faces"]];
    return null;
  };
  switch (id) {
    case "surface.stitch": {
      // The steps whose bodies it takes (featureBodies.ts) may stand in for their names.
      const b = p["bodies"] ?? (p["body_features"] !== undefined ? [] : undefined);
      if (!(Array.isArray(b) && (b.length >= 1 || p["bodies"] === undefined) && b.length <= limits.maxBodies && b.every((x) => typeof x === "string" && x.length > 0 && x.length <= limits.maxId))) return ["/bodies", `a list of 2 to ${limits.maxBodies} surface body names (or one closed surface body, to make a solid of it)`, b];
      const twice = b.find((x, i) => b.indexOf(x) !== i);
      if (twice !== undefined) return ["/bodies", `each body once (body \`${String(twice)}\` was listed more than once)`, b];
      return length("tolerance", 0, false) ?? bool("allow_open") ?? bool("stays_surface") ?? name("name");
    }
    case "surface.unstitch":
    case "surface.reverse_normal":
      if (!(typeof p["body"] === "string" && p["body"].length > 0 && p["body"].length <= limits.maxId)) return ["/body", "a body's name", p["body"]];
      return faces(false) ?? name("name");
    case "surface.fair": {
      if (!(typeof p["body"] === "string" && p["body"].length > 0 && p["body"].length <= limits.maxId)) return ["/body", "a body's name", p["body"]];
      const strength = p["strength"];
      if (strength !== undefined && !(typeof strength === "number" && Number.isFinite(strength) && strength > 0 && strength <= 1)) return ["/strength", "a number greater than 0 and at most 1 (the whole fairing step)", strength];
      const steps = p["iterations"];
      if (steps !== undefined && !(typeof steps === "number" && Number.isInteger(steps) && steps >= 1 && steps <= MAX_FAIR_ITERATIONS)) return ["/iterations", `a whole number from 1 to ${MAX_FAIR_ITERATIONS}`, steps];
      return faces(false) ?? bool("keep_edges") ?? length("tolerance", 0, true);
    }
    case "surface.match": {
      for (const k of ["body", "target"]) if (!(typeof p[k] === "string" && (p[k] as string).length > 0 && (p[k] as string).length <= limits.maxId)) return [`/${k}`, "a body's name", p[k]];
      if (p["target"] === p["body"]) return ["/target", "another body than `body`: the body a match meets", p["target"]];
      const order = p["order"];
      if (order === "g2" || order === "g3") return ["/order", "g1: not supported yet: g2 and g3 (this OCCT build's filling holds the target's tangent plane along its edge, not its curvature)", order];
      if (order !== undefined && order !== "g1") return ["/order", "g1 (the seam keeps the target's tangent plane)", order];
      const edges = parseEdgeRefs(p["edges"]);
      if (!edges || edges.length > MAX_SURFACE_REFS) return ["/edges", `a list of 1 to ${MAX_SURFACE_REFS} edges {step, role} or {step, index} of the target, one chain (upstream's points on the edges are picks, which NuoCAD names by reference)`, p["edges"]];
      const twice = edges.findIndex((e, i) => edges.findIndex((x) => sameRef(x, e)) !== i);
      if (twice >= 0) return [`/edges/${twice}`, "each edge once", p["edges"]];
      return faces(false) ?? bool("keep_other_faces");
    }
    case "surface.offset": {
      const d = p["distance"];
      if (!(typeof d === "number" && Number.isFinite(d) && Math.abs(d) <= limits.range)) return ["/distance", `a number in mm within ±${limits.range} (negative: against the faces' normals; 0 copies them; expressions are not ported yet)`, d];
      return faces(true) ?? bool("chain") ?? length("tolerance", 0, true) ?? bool("stays_surface") ?? name("name");
    }
    case "surface.patch": {
      if (p["profiles_3d"] !== undefined) return ["/profiles_3d", "absent: not supported yet: 3D sketches are not ported (patch a sketch's regions or a loop of edges)", p["profiles_3d"]];
      const crown = p["crown"];
      if (crown !== undefined && !(typeof crown === "number" && Number.isFinite(crown) && crown >= CROWN_MIN && crown <= CROWN_MAX)) return ["/crown", `a number from ${CROWN_MIN} to ${CROWN_MAX}`, crown];
      if (p["edges"] === undefined) {
        if (p["continuity"] !== undefined) return ["/continuity", "absent: `continuity` and `points` are for a patch on a loop of edges", p["continuity"]];
        if (p["points"] !== undefined) return ["/points", "absent: `continuity` and `points` are for a patch on a loop of edges", p["points"]];
        if (p["sketch"] !== undefined && !(typeof p["sketch"] === "string" && p["sketch"].length > 0 && p["sketch"].length <= limits.maxId)) return ["/sketch", "a sketch: its sketch.create step id or its name", p["sketch"]];
        return name("name");
      }
      if (p["sketch"] !== undefined || p["profiles"] !== undefined) return [p["sketch"] !== undefined ? "/sketch" : "/profiles", "absent with edges: `sketch` and `profiles` are for a patch of a sketch's regions", p["sketch"] ?? p["profiles"]];
      const edges = parseEdgeRefs(p["edges"]);
      if (!edges || edges.length > MAX_SURFACE_REFS) return ["/edges", `a list of 1 to ${MAX_SURFACE_REFS} edges {step, role} or {step, index}, a closed loop (upstream's points on the edges are picks, which NuoCAD names by reference)`, p["edges"]];
      const twice = edges.findIndex((e, i) => edges.findIndex((x) => sameRef(x, e)) !== i);
      if (twice >= 0) return [`/edges/${twice}`, "each edge once", p["edges"]];
      const continuity = patchContinuity(p["continuity"], edges);
      if (typeof continuity === "string") return ["/continuity", continuity, p["continuity"]];
      const points = patchPoints(p["points"]);
      if (typeof points === "string") return ["/points", points, p["points"]];
      if (points.length && typeof crown === "number" && crown !== 0 && continuity.every((g) => g === "g0")) return ["/crown", "0 with points and every edge g0: with points, crown needs a g1 or higher edge", crown];
      return name("name");
    }
  }
  return null;
}

/** A finite point within ±range. */
function isPoint(v: unknown, range: number): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= range);
}

/** Points to keep (upstream keep_points): one [x, y, z], or a list of 1 to MAX_KEEP_POINTS. Null when malformed. */
export function keepPoints(v: unknown, range = Infinity): Vec3[] | null {
  if (isPoint(v, range)) return [[v[0], v[1], v[2]]];
  if (!Array.isArray(v) || !v.length || v.length > MAX_KEEP_POINTS || !v.every((q) => isPoint(q, range))) return null;
  return (v as [number, number, number][]).map((q) => [q[0], q[1], q[2]]);
}

/** A cutting plane as a trim or an extension takes it: XY, XZ or YZ, or {origin, normal}. Null when it is neither. */
export function cuttingPlane(v: unknown, range = Infinity): { origin: Vec3; normal: Vec3 } | null {
  if (v === "XY") return { origin: [0, 0, 0], normal: [0, 0, 1] };
  if (v === "XZ") return { origin: [0, 0, 0], normal: [0, 1, 0] };
  if (v === "YZ") return { origin: [0, 0, 0], normal: [1, 0, 0] };
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "origin" && k !== "normal")) return null;
  if (!isPoint(o["origin"], range) || !isPoint(o["normal"], range)) return null;
  const n = o["normal"] as number[];
  if (!(Math.hypot(n[0]!, n[1]!, n[2]!) > 1e-12)) return null;
  return { origin: [...(o["origin"] as number[])] as unknown as Vec3, normal: [n[0]!, n[1]!, n[2]!] };
}

const PLANE_WORDS = "XY, XZ, YZ or {origin: [x, y, z], normal: [x, y, z]} (a construction plane is not taken here yet)";

/** A trim's tool: `{body}` (a whole cutting sheet or solid) or a face `{step, role}` (its surface extended). */
export function trimTool(v: unknown): { body: string } | { face: EntityRef } | null {
  if (v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { body?: unknown }).body === "string" && (v as { body: string }).body.length > 0) return { body: (v as { body: string }).body };
  const face = parseFaceRef(v);
  return face ? { face } : null;
}

/** What an extension goes up to: a plane, a whole body `{body}`, a face `{step, role}`, or "bounds". */
export type UpTo = { plane: { origin: Vec3; normal: Vec3 } } | { body: string } | { face: EntityRef } | { bounds: true };

export function extendUpTo(v: unknown, range = Infinity): UpTo | null {
  if (v === "bounds") return { bounds: true };
  const plane = cuttingPlane(v, range);
  if (plane) return { plane };
  const tool = trimTool(v);
  return tool;
}

/** What is wrong with a trim's, untrim's or extend's params, by the checks that need no document. Each answer is
 *  [pointer, expected, got]. */
export function surfaceEditParamsError(id: string, p: Record<string, unknown>, limits: { maxId: number; range: number }): [string, string, unknown] | null {
  const name = (k: string): [string, string, unknown] | null => (p[k] === undefined || (typeof p[k] === "string" && p[k].length > 0 && p[k].length <= limits.maxId) ? null : [`/${k}`, "a non-empty name", p[k]]);
  const bool = (k: string): [string, string, unknown] | null => (p[k] === undefined || typeof p[k] === "boolean" ? null : [`/${k}`, "true or false", p[k]]);
  const bodyName = (k: string, what: string): [string, string, unknown] | null => (typeof p[k] === "string" && p[k].length > 0 && p[k].length <= limits.maxId ? null : [`/${k}`, what, p[k]]);
  const given = (k: string) => p[k] !== undefined && p[k] !== null;
  switch (id) {
    case "surface.trim": {
      const body = bodyName("body", "a surface body's name");
      if (body) return body;
      if (keepPoints(p["keep"], limits.range) === null) return ["/keep", `[x, y, z] on the side to keep, or a list of 1 to ${MAX_KEEP_POINTS} points on the regions to keep`, p["keep"]];
      if (given("with")) {
        const w = bodyName("with", "another surface body's name");
        if (w) return w;
        if (p["with"] === p["body"]) return ["/with", "another surface body (a mutual trim cuts two)", p["with"]];
        for (const k of ["plane", "tool", "curves"]) if (given(k)) return [`/${k}`, "absent: a mutual trim cuts each surface with the other", p[k]];
        if (keepPoints(p["keep_with"], limits.range) === null) return ["/keep_with", "[x, y, z] on the side of the other surface to keep, or a list of points", p["keep_with"]];
        if (p["extend"] === true) return ["/extend", "absent or false: not supported yet: extending a surface that stops short of the other (Surface › Extend it up to the other first)", p["extend"]];
        return bool("stitch") ?? bool("extend");
      }
      for (const k of ["keep_with", "stitch", "extend"]) if (given(k)) return [`/${k}`, "absent: `keep_with`, `stitch` and `extend` belong to a mutual trim (`with`)", p[k]];
      const tools = ["plane", "tool", "curves"].filter(given);
      if (tools.length !== 1) return [tools.length ? `/${tools[1]}` : "/plane", "one of `plane`, `tool`, `curves` or `with`", tools.length ? p[tools[1]!] : undefined];
      if (given("plane") && !cuttingPlane(p["plane"], limits.range)) return ["/plane", PLANE_WORDS, p["plane"]];
      if (given("tool") && !trimTool(p["tool"])) return ["/tool", "{body: name} (a whole cutting sheet or solid) or a face {step, role} (its surface extended)", p["tool"]];
      if (given("curves")) {
        const c = p["curves"];
        if (c === null || typeof c !== "object" || Array.isArray(c)) return ["/curves", "{sketch, curves?, direction?}", c];
        const o = c as Record<string, unknown>;
        for (const k of Object.keys(o)) if (!["sketch", "curves", "direction"].includes(k)) return [`/curves/${k}`, "absent: curves take sketch, curves and direction", o[k]];
        if (!(typeof o["sketch"] === "string" && o["sketch"].length > 0 && o["sketch"].length <= limits.maxId)) return ["/curves/sketch", "a sketch: its sketch.create step id or its name", o["sketch"]];
        if (o["curves"] !== undefined && !(Array.isArray(o["curves"]) && o["curves"].length > 0 && o["curves"].length <= 1000 && o["curves"].every((x) => typeof x === "string" && x.length > 0))) return ["/curves/curves", "a list of 1 to 1000 curve ids", o["curves"]];
        const d = o["direction"];
        if (d === "face_normal") return ["/curves/direction", "normal or [x, y, z]: not supported yet: face_normal (projecting along the surface's own normal needs OCCT's normal projection, which NuoCAD's build leaves out)", d];
        if (d !== undefined && d !== "normal" && !(isPoint(d, limits.range) && Math.hypot(...(d as number[])) > 1e-12)) return ["/curves/direction", "normal, face_normal or [x, y, z] (not zero)", d];
      }
      return null;
    }
    case "surface.untrim": {
      if (!parseFaceRef(p["face"])) return ["/face", "a face {step, role} (upstream's point on the face is a pick, which NuoCAD names by reference)", p["face"]];
      const h = p["holes"];
      if (h !== undefined && h !== "all") {
        const refs = parseEdgeRefs(h);
        if (!refs || refs.length > MAX_KEEP_POINTS) return ["/holes", "\"all\", or a list of edges {step, role}, one on each inner loop to remove", h];
      }
      const bad = bool("outer") ?? bool("in_place");
      if (bad) return bad;
      if (p["in_place"] === true && p["name"] !== undefined) return ["/name", "absent in place: the face stays in its body", p["name"]];
      return name("name");
    }
    case "surface.extend": {
      const edges = parseEdgeRefs(p["edges"]);
      if (!edges || edges.length > MAX_SURFACE_REFS) return ["/edges", `a list of 1 to ${MAX_SURFACE_REFS} open edges {step, role} of one surface body (upstream's points on the edges are picks, which NuoCAD names by reference)`, p["edges"]];
      const twice = edges.findIndex((e, i) => edges.findIndex((x) => sameRef(x, e)) !== i);
      if (twice >= 0) return [`/edges/${twice}`, "each edge once", p["edges"]];
      const mode = p["mode"] ?? "natural";
      if (!(EXTEND_MODES as readonly unknown[]).includes(mode)) return ["/mode", "natural, tangent, curvature or law", p["mode"]];
      const angle = p["angle"];
      if (angle !== undefined) {
        if (mode !== "law") return ["/angle", "absent: `angle` belongs to a law extension (mode law)", angle];
        if (!(typeof angle === "number" && Number.isFinite(angle) && Math.abs(angle) <= 90)) return ["/angle", "degrees from -90 to 90 (0: tangent to the surface; 90 and -90: square to it, on its normal's side or the other)", angle];
      }
      const upTo = p["up_to"];
      if (upTo === "each_other") return ["/up_to", "a plane, {body}, a face {step, role} or \"bounds\": not supported yet: \"each_other\" (two faces extended at each other at their corner)", upTo];
      const target = upTo === undefined ? null : extendUpTo(upTo, limits.range);
      if (upTo !== undefined && !target) return ["/up_to", `${PLANE_WORDS}, {body: name}, a face {step, role}, or "bounds"`, upTo];
      if (target && "body" in target && mode !== "natural" && mode !== "law") return ["/mode", "natural or law: only a natural or law extension goes up to a whole body (name a face of it instead)", p["mode"]];
      if (target && "bounds" in target && mode !== "natural") return ["/mode", "natural: only a natural extension goes back to the surface's bounds", p["mode"]];
      const d = p["distance"];
      if (d === undefined) {
        if (!target) return ["/distance", "`distance` is required (or `up_to`)", d];
      } else if (target) return ["/distance", "absent with `up_to`: the extension goes as far as `up_to` says", d];
      else if (!(typeof d === "number" && Number.isFinite(d) && d > 0 && d <= MAX_EXTENSION_MM)) return ["/distance", `a number in mm above 0 and at most ${MAX_EXTENSION_MM} (expressions are not ported yet)`, d];
      if (p["extend_target"] !== undefined) {
        if (typeof p["extend_target"] !== "boolean") return ["/extend_target", "true or false", p["extend_target"]];
        if (p["extend_target"] && !(target && "body" in target)) return ["/extend_target", "absent or false: `extend_target` belongs to an extension up to a whole body (`up_to: {body}`)", p["extend_target"]];
        if (p["extend_target"]) return ["/extend_target", "absent or false: not supported yet: growing the body the extension stops on", p["extend_target"]];
      }
      return bool("neighbours") ?? bool("stays_surface");
    }
  }
  return null;
}
