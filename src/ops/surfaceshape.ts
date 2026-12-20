// The params of the surfaces that shape across or between bodies (docs/plans/2026-12-07-surfaces.md, slice T4): ruled,
// boundary, blend, and the surface fillet and chamfer. Upstream picks edges and faces by points on them; NuoCAD names
// them by reference (`{step, role}`), so a pick survives a rename and an amend of the step before it (owner decision
// 2026-12-10). A fillet's and a chamfer's points stay points: they pick the side of the other surface that is kept, as a
// trim's `keep` does.
// Ported from solidcraft at b01cd951 (MIT): crates/engine/src/cmd/surface.rs, crates/engine/src/cmd/surface_boundary.rs,
// crates/kernel-solidcore/src/surface_ruled.rs.

import type { PatchContinuity, RuledMode, Vec3 } from "../kernel/types.js";
import { parseFaceRef } from "./sketchplane.js";
import { MAX_SURFACE_REFS, parseEdgeRefs, sameRef } from "./surfacetools.js";

/** Upstream's limit on a ruled strip's width (mm). */
export const MAX_RULED_MM = 1_000_000;
/** The ways a ruled surface's rulings leave its edges (upstream RuledMode). */
export const RULED_MODES = ["normal", "tangent", "angle", "direction"] as const;

type Problem = [string, string, unknown];

/** A finite non-zero vector within ±range, or null. */
function direction(v: unknown, range: number): Vec3 | null {
  if (!(Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= range))) return null;
  const d: Vec3 = [v[0], v[1], v[2]];
  return Math.hypot(...d) > 1e-12 ? d : null;
}

/** A ruled surface's mode as the kernel takes it (angle in radians), or what is wrong. */
export function ruledMode(p: Record<string, unknown>, range = Infinity): RuledMode | string {
  const mode = p["mode"] ?? "normal";
  switch (mode) {
    case "normal":
    case "tangent":
      return { kind: mode as "normal" | "tangent" };
    case "angle": {
      const a = p["angle"];
      if (!(typeof a === "number" && Number.isFinite(a) && Math.abs(a) <= 360)) return "angle must be degrees, a full turn at most either way";
      const reference = p["direction"] === undefined ? null : direction(p["direction"], range);
      if (p["direction"] !== undefined && !reference) return "direction must be a non-zero [x, y, z]";
      return { kind: "angle", angle: (a * Math.PI) / 180, reference };
    }
    case "direction": {
      const d = direction(p["direction"], range);
      return d ? { kind: "direction", direction: d } : "direction must be a non-zero [x, y, z]";
    }
  }
  return "mode must be normal, tangent, angle or direction";
}

/** The orders a blend meets its two chains' faces to (OCCT's filling: g2 at most). */
const ORDERS: readonly string[] = ["g0", "g1", "g2"];

/** A blend's continuity at each end (default g1 both), or what is wrong. */
export function blendContinuity(v: unknown): [PatchContinuity, PatchContinuity] | string {
  if (v === undefined || v === null) return ["g1", "g1"];
  if (!(Array.isArray(v) && v.length === 2)) return "[g0|g1|g2, g0|g1|g2]: one order for each end";
  for (const g of v) {
    if (g === "g3") return "g0, g1 or g2 at each end: not supported yet: g3 (NuoCAD's blend meets the faces to g2 at most)";
    if (!ORDERS.includes(g as string)) return "[g0|g1|g2, g0|g1|g2]: one order for each end";
  }
  return [v[0], v[1]] as [PatchContinuity, PatchContinuity];
}

/** A blend's seam points ([from, to], each [x, y, z] or null), or null when malformed. */
export function blendSeams(v: unknown, range = Infinity): [Vec3 | null, Vec3 | null] | null {
  if (v === undefined || v === null) return [null, null];
  if (!(Array.isArray(v) && v.length === 2)) return null;
  const one = (q: unknown): Vec3 | null | undefined => (q === null ? null : Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= range) ? [q[0], q[1], q[2]] : undefined);
  const a = one(v[0]), b = one(v[1]);
  return a === undefined || b === undefined ? null : [a, b];
}

/** A boundary patch's stations per boundary (upstream MIN_SAMPLES, MAX_SAMPLES, BOUNDARY_SAMPLES). */
export const MIN_BOUNDARY_SAMPLES = 8;
export const MAX_BOUNDARY_SAMPLES = 512;
/** The most curves one direction of a network takes (upstream MAX_NETWORK_CURVES). */
export const MAX_NETWORK_CURVES = 50;

/** A boundary patch's continuity per curve (one word for all, or one per curve; default g1), or what is wrong. g3
 *  holds on the flat patch (the sketch's plane is every order's support); it is refused only with a crown. */
export function boundaryContinuity(v: unknown, n: number): ("g0" | "g1" | "g2" | "g3")[] | string {
  const word = (g: unknown) => typeof g === "string" && ["g0", "g1", "g2", "g3"].includes(g);
  if (v === undefined || v === null) return Array.from({ length: n }, () => "g1");
  if (word(v)) return Array.from({ length: n }, () => v as "g0");
  if (Array.isArray(v) && v.length === n && v.every(word)) return v as "g0"[];
  return `g0, g1, g2 or g3, or a list of ${n} (one per curve)`;
}

/** One curve of a boundary network as its params name it: curves of a sketch (`sketch` absent: the step's own), or a
 *  point. */
export type NetworkEntry = { readonly sketch?: string; readonly curves: readonly string[] } | { readonly point: Vec3 };

/** A network direction's entries, or what is wrong (a string; "not supported yet" for a body's edges). */
export function networkEntries(v: unknown, key: "u" | "v", range = Infinity): NetworkEntry[] | string {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_NETWORK_CURVES) return `a list of 2 to ${MAX_NETWORK_CURVES} curves`;
  const out: NetworkEntry[] = [];
  for (const [i, e] of v.entries()) {
    if (typeof e === "string" && e.length > 0) {
      out.push({ curves: [e] });
      continue;
    }
    if (e === null || typeof e !== "object" || Array.isArray(e)) return `entry ${i}: a curve id, {sketch?, curves: [ids]} or {point: [x, y, z]}`;
    const o = e as Record<string, unknown>;
    if ("body" in o || "edges" in o) return `entry ${i}: not supported yet: a body's edges in a network (project them into a sketch and name its curves)`;
    if ("continuity" in o || "strength" in o) return `entry ${i}: not supported yet: \`continuity\` and \`strength\` belong to a body's edges, which are not ported`;
    if ("point" in o) {
      const q = o["point"];
      if (Object.keys(o).length !== 1 || !(Array.isArray(q) && q.length === 3 && q.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= range))) return `entry ${i}: {point: [x, y, z]}`;
      out.push({ point: [q[0], q[1], q[2]] });
      continue;
    }
    if (Object.keys(o).some((k) => k !== "sketch" && k !== "curves")) return `entry ${i}: a curve id, {sketch?, curves: [ids]} or {point: [x, y, z]}`;
    if (o["sketch"] !== undefined && !(typeof o["sketch"] === "string" && o["sketch"].length > 0)) return `entry ${i}: sketch must be a sketch's step id or name`;
    const c = o["curves"];
    if (!(Array.isArray(c) && c.length > 0 && c.length <= 1000 && c.every((x) => typeof x === "string" && x.length > 0))) return `entry ${i}: curves must list 1 to 1000 curve ids meeting end to end`;
    out.push({ ...(o["sketch"] !== undefined ? { sketch: o["sketch"] as string } : {}), curves: c as string[] });
  }
  void key;
  return out;
}

/** The sketches a boundary reads besides its own `sketch`: those its network's entries name. */
export function boundarySketches(p: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ["u", "v"] as const) {
    if (!Array.isArray(p[k])) continue;
    for (const e of p[k] as unknown[]) {
      const sk = e !== null && typeof e === "object" ? (e as { sketch?: unknown }).sketch : undefined;
      if (typeof sk === "string" && !out.includes(sk)) out.push(sk);
    }
  }
  return out;
}

/** Upstream's limit on a surface fillet's radius and a chamfer's distances (mm). */
export const MAX_CORNER_MM = 1_000_000;
/** What a surface fillet or chamfer keeps (upstream FilletTrim). */
export const CORNER_TRIMS = ["both", "first", "none"] as const;

/** A surface fillet's or chamfer's side as the step holds it: a body by name, and a point on it. */
export function cornerSide(v: unknown): { body: string; point: Vec3 } | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const { body, point } = v as { body?: unknown; point?: unknown };
  if (typeof body !== "string" || !(Array.isArray(point) && point.length === 3 && point.every((x) => typeof x === "number" && Number.isFinite(x)))) return null;
  return { body, point: [point[0], point[1], point[2]] };
}

/** What is wrong with a T4 surface's params, by the checks that need no document (cadops paramsError). Each answer is
 *  [pointer, expected, got]. */
export function surfaceShapeParamsError(id: string, p: Record<string, unknown>, limits: { maxId: number; range: number }): Problem | null {
  const name = (k: string): Problem | null => (p[k] === undefined || (typeof p[k] === "string" && p[k].length > 0 && p[k].length <= limits.maxId) ? null : [`/${k}`, "a non-empty name", p[k]]);
  const bool = (k: string): Problem | null => (p[k] === undefined || typeof p[k] === "boolean" ? null : [`/${k}`, "true or false", p[k]]);
  const edgeList = (k: string, what: string): Problem | null => {
    const edges = parseEdgeRefs(p[k]);
    if (!edges || edges.length > MAX_SURFACE_REFS) return [`/${k}`, `a list of 1 to ${MAX_SURFACE_REFS} edges {step, role} or {step, index}, ${what} (upstream's points on the edges are picks, which NuoCAD names by reference)`, p[k]];
    const twice = edges.findIndex((e, i) => edges.findIndex((x) => sameRef(x, e)) !== i);
    return twice >= 0 ? [`/${k}/${twice}`, "each edge once", p[k]] : null;
  };
  switch (id) {
    case "surface.ruled": {
      const bad = edgeList("edges", "a chain of one body's edges, open or closed");
      if (bad) return bad;
      const d = p["distance"];
      if (!(typeof d === "number" && Number.isFinite(d) && d > 0 && d < MAX_RULED_MM)) return ["/distance", `a number in mm above 0 and below ${MAX_RULED_MM} (expressions are not ported yet)`, d];
      const mode = p["mode"] ?? "normal";
      if (!(RULED_MODES as readonly unknown[]).includes(mode)) return ["/mode", "normal, tangent, angle or direction", p["mode"]];
      if (p["angle"] !== undefined && mode !== "angle") return ["/angle", "absent: `angle` belongs to mode angle", p["angle"]];
      if (p["direction"] !== undefined && mode !== "angle" && mode !== "direction") return ["/direction", "absent: `direction` belongs to modes angle (the reference) and direction (the rulings)", p["direction"]];
      if (mode === "angle" && p["angle"] === undefined) return ["/angle", "degrees from the reference (`direction`, else the face's normal), turned away from the face", undefined];
      const parsed = ruledMode(p, limits.range);
      if (typeof parsed === "string") return [parsed.startsWith("angle") ? "/angle" : "/direction", parsed.replace(/^\w+ must be /, ""), parsed.startsWith("angle") ? p["angle"] : p["direction"]];
      if (p["face"] !== undefined && !parseFaceRef(p["face"])) return ["/face", "a face {step, role} beside the edges, the directions' face (upstream's point on the face is a pick, which NuoCAD names by reference)", p["face"]];
      const corners = p["corners"];
      if (corners === "round") return ["/corners", "mitre: not supported yet: round corners (the conical sector between two strips at a sharp corner); mitred corners are built", corners];
      if (corners !== undefined && corners !== "mitre") return ["/corners", "mitre or round", corners];
      const far = p["far"];
      if (far !== undefined && !(Array.isArray(far) && far.every((x) => x === null))) return ["/far", "absent: not supported yet: a free strip's far-curve handles (each free strip takes the curve fitted through its rulings' ends)", far];
      return bool("flip") ?? bool("stays_surface") ?? name("name");
    }
    case "surface.blend": {
      for (const k of ["from", "to"]) {
        const v = p[k];
        if (v !== null && typeof v === "object" && !Array.isArray(v)) return [`/${k}`, "a list of edges {step, role}, one chain of one body (upstream's {body, edges: points} picks the edges by points, which NuoCAD names by reference)", v];
        const bad = edgeList(k, "one chain of one body");
        if (bad) return bad;
      }
      const c = blendContinuity(p["continuity"]);
      if (typeof c === "string") return ["/continuity", c, p["continuity"]];
      const bulge = p["bulge"];
      if (bulge !== undefined) {
        if (!(Array.isArray(bulge) && bulge.length === 2 && bulge.every((x) => typeof x === "number" && Number.isFinite(x) && x >= -0.9 && x <= 3))) return ["/bulge", "[number, number], each from -0.9 to 3", bulge];
        if (bulge.some((x) => x !== 0)) return ["/bulge", "[0, 0]: not supported yet: how full each end leaves (OCCT's filling sets its own tangent lengths)", bulge];
      }
      if (p["align"] !== undefined) return ["/align", "absent: not supported yet: a point each end leaves towards (the blend leaves along the faces beside the edges)", p["align"]];
      if (blendSeams(p["seam"], limits.range) === null) return ["/seam", "[[x, y, z] | null, [x, y, z] | null]: a point on each chain its stations start from", p["seam"]];
      return bool("stitch") ?? name("name");
    }
    case "surface.fillet":
    case "surface.chamfer": {
      for (const k of ["a", "b"] as const) {
        const v = p[k];
        if (v === null || typeof v !== "object" || Array.isArray(v)) return [`/${k}`, "{body, point}: a body by name, and a point [x, y, z] on it that picks the side kept", v];
        for (const key of Object.keys(v)) if (key !== "body" && key !== "point") return [`/${k}/${key}`, "absent: a side takes body and point", (v as Record<string, unknown>)[key]];
        const { body, point } = v as { body?: unknown; point?: unknown };
        if (!(typeof body === "string" && body.length > 0 && body.length <= limits.maxId)) return [`/${k}/body`, "a body's name", body];
        if (!(Array.isArray(point) && point.length === 3 && point.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= limits.range))) return [`/${k}/point`, `[x, y, z] in mm within ±${limits.range}`, point];
      }
      if ((p["a"] as { body: string }).body === (p["b"] as { body: string }).body) return ["/b/body", "another body: a and b are the two bodies that meet", (p["b"] as { body: string }).body];
      const length = (k: string, required: boolean): Problem | null => {
        const v = p[k];
        if (v === undefined && !required) return null;
        return typeof v === "number" && Number.isFinite(v) && v > 0 && v < MAX_CORNER_MM ? null : [`/${k}`, `a length in mm above 0 and below ${MAX_CORNER_MM} (expressions are not ported yet)`, v];
      };
      if (id === "surface.fillet") {
        const bad = length("radius", true);
        if (bad) return bad;
      } else {
        const bad = length("distance", true) ?? length("distance2", false);
        if (bad) return bad;
        const angle = p["angle"];
        if (angle !== undefined && !(typeof angle === "number" && Number.isFinite(angle) && angle > 0 && angle < 180)) return ["/angle", "degrees strictly between 0 and 180: the angle the bevel makes with the reference surface", angle];
        if (angle !== undefined && p["distance2"] !== undefined) return ["/angle", "absent with distance2: give the second side by one of them", angle];
        const flip = bool("flip");
        if (flip) return flip;
      }
      const trim = p["trim"];
      if (trim !== undefined && !(CORNER_TRIMS as readonly unknown[]).includes(trim)) return ["/trim", "both, first or none", trim];
      const extend = p["extend"];
      if (extend === true) return ["/extend", "false: not supported yet: extending a surface that stops short of the other (extend it with surface.extend first)", extend];
      if (extend !== undefined && extend !== false) return ["/extend", "true or false", extend];
      if (p["name"] !== undefined && trim !== "none") return ["/name", "absent: only trim none makes a body to name (both and first keep the bodies' names)", p["name"]];
      return name("name");
    }
    case "surface.boundary": {
      if (p["sketch"] !== undefined && !(typeof p["sketch"] === "string" && p["sketch"].length > 0 && p["sketch"].length <= limits.maxId)) return ["/sketch", "a sketch: its sketch.create step id", p["sketch"]];
      if (p["u"] !== undefined) {
        for (const k of ["curves", "continuity", "crown", "samples"]) if (p[k] !== undefined) return [`/${k}`, "absent: `curves`, `continuity`, `crown` and `samples` belong to a loop patch (a network takes `u` and `v`)", p[k]];
        for (const k of ["u", "v"] as const) {
          if (k === "v" && p["v"] === undefined) continue;
          const e = networkEntries(p[k], k, limits.range);
          if (typeof e === "string") return [`/${k}`, e, p[k]];
        }
        const op = p["operation"];
        if (op === "join") return ["/operation", "new: not supported yet: join (it sews the surface into the body of its first edge curve, and a body's edges are not ported in a network)", op];
        if (op !== undefined && op !== "new") return ["/operation", "new or join", op];
        return name("name");
      }
      if (p["v"] !== undefined || p["operation"] !== undefined) return [p["v"] !== undefined ? "/v" : "/operation", "absent: `v` and `operation` belong to a curve network: give its curves as `u` and `v`", p["v"] ?? p["operation"]];
      const curves = p["curves"];
      if (!(Array.isArray(curves) && curves.length >= 2 && curves.length <= 4 && curves.every((x) => typeof x === "string" && x.length > 0))) return ["/curves", "2 to 4 sketch curve ids in loop order (or give a network as `u` and `v`)", curves];
      if (new Set(curves).size !== curves.length) return ["/curves", "each curve once", curves];
      const c = boundaryContinuity(p["continuity"], curves.length);
      if (typeof c === "string") return ["/continuity", c, p["continuity"]];
      const crown = p["crown"];
      if (crown !== undefined && !(typeof crown === "number" && Number.isFinite(crown) && crown >= -0.9 && crown <= 3)) return ["/crown", "a number between -0.9 and 3", crown];
      if (typeof crown === "number" && crown !== 0 && curves.length >= 3) return ["/crown", "0: not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)", crown];
      if (typeof crown === "number" && crown !== 0 && c.includes("g3")) return ["/continuity", "g0, g1 or g2 with a crown: not supported yet: g3 (OCCT's filling meets the plane to g2 at most)", p["continuity"]];
      const samples = p["samples"];
      if (samples !== undefined && !(typeof samples === "number" && Number.isInteger(samples) && samples >= MIN_BOUNDARY_SAMPLES && samples <= MAX_BOUNDARY_SAMPLES)) return ["/samples", `a whole number of stations between ${MIN_BOUNDARY_SAMPLES} and ${MAX_BOUNDARY_SAMPLES}`, samples];
      return name("name");
    }
  }
  return null;
}
