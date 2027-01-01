// Project, Intersect and Include 3D Geometry: what a reference of `sketch.project`, `sketch.intersect` and
// `sketch.include_3d` names, or a model edge, vertex or origin axis a constraint or dimension takes as an operand, read
// against the design as replay has built it so far, and laid onto the sketch plane as link geometry (sketch/link.ts).
// Ported from solidcraft's crates/engine/src/cmd/sketch_project.rs (ref_form, source, run_links, project_operands,
// project_entities, model_ref) and crates/doc/src/project.rs (resolve_uncached, plane_trace, section_of_polyline, AXIS_HALF), with NuoCAD's
// reference rule (porting guide §6): model geometry is named by a step and a role, never found again by where a point
// was, and a role that is gone is a conflict on replay (§7), answered by a resolution entry. The kernel reads edges, faces,
// sections and outlines (kernel/types.ts); the projection onto the plane is plain geometry here.

import type { AnswerOf, Kernel, RequestOf } from "../kernel/kernel.js";
import type { Body, EdgeCurve, Frame, Topology, Vec2, Vec3 } from "../kernel/types.js";
import { conflictKey, isRefPath, MAX_REF_PATH, type EntityRef } from "../log/document.js";
import { bodyDatum } from "./bodyMotion.js";
import { constructRefList, isConstructCommand } from "./construct.js";
import { PLANE_ROLE, planeRefOf } from "./constructplane.js";
import type { Helix } from "./helix.js";
import type { PierceRead } from "./pierce.js";
import type { SectionSource } from "./sectionCut.js";
import type { SectionContour } from "../sketch/sectionFit.js";
import { isSpaceCommand, spaceRefs } from "./spaceRefs.js";
import { standingEdges } from "./standingEdge.js";
import { addLink, breakLink, geometryPresent, linksShowing, markReference, type LinkGeom, type LinkKind } from "../sketch/link.js";
import { curveById, pointById, resolvePoint, type SketchModel } from "../sketch/model.js";
import { errorText } from "../util/error.js";
import { cross, dot, sub } from "../geom/vec3.js";
import { heightAbove, toLocal, toWorld } from "../geom/frame.js";
import { applyDir, applyPoint, type Mat34 } from "../geom/placement.js";

/** Half length of the line an axis or a plane's trace projects to (upstream AXIS_HALF). */
export const AXIS_HALF = 100;
/** Most references one call may name (upstream run_links takes 1000). */
export const MAX_REFS = 1000;

/** The commands that bring reference geometry into a sketch, and the link kind each makes. */
export const LINK_KINDS = { "sketch.project": "project", "sketch.intersect": "intersect", "sketch.include_3d": "include" } as const satisfies Record<string, LinkKind>;
export type LinkCommand = keyof typeof LINK_KINDS;

export function isLinkCommand(c: string): c is LinkCommand {
  return Object.hasOwn(LINK_KINDS, c);
}

/** A reference as a step's `refs` names it (upstream RefForm, with NuoCAD's step references for model geometry). `path`
 *  (upstream's `path` beside a model or sketch reference, LinkPlacement.source): the occurrence ids from the design down
 *  to the placement of the source's component it is read at; absent, its first placement. */
export type LinkRef =
  | { readonly kind: "origin" }
  | { readonly kind: "axis"; readonly axis: "X" | "Y" | "Z" }
  | { readonly kind: "plane"; readonly plane: "XY" | "XZ" | "YZ" }
  | { readonly kind: "edge" | "face" | "vertex"; readonly ref: EntityRef; readonly path?: readonly string[] }
  | { readonly kind: "body"; readonly ref: EntityRef; readonly path?: readonly string[] }
  /** A construction plane, by its step: what a 3D point is held on (spaceRefs.ts). No projection takes one. */
  | { readonly kind: "construct"; readonly ref: EntityRef }
  | { readonly kind: "sketch"; readonly sketch: string; readonly curve?: string; readonly point?: string; readonly path?: readonly string[] };

const PATH_FORM = `\`path\`: 1 to ${MAX_REF_PATH} occurrence ids from the design down to the placement to read`;

const AXES = ["X", "Y", "Z"] as const;
const PLANES = ["XY", "XZ", "YZ"] as const;

function isStepRef(v: unknown, wholeBody = false): v is EntityRef {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (typeof o["step"] !== "string" || !o["step"]) return false;
  if (wholeBody) return Object.keys(o).length === 1;
  if (Object.keys(o).some((k) => k !== "step" && k !== "role" && k !== "index")) return false;
  if (o["role"] !== undefined) return typeof o["role"] === "string" && o["role"].length > 0 && o["index"] === undefined;
  return Number.isInteger(o["index"]) && (o["index"] as number) >= 0;
}

/** One reference, or what is wrong with it (the expected form). The forms are upstream's keys: `"origin"`, `"X"`… or
 *  `{axis}`, `{plane}`, `{edge}`, `{face}`, `{vertex}`, `{body}`, `{sketch, curve}`, `{sketch, point}`. */
export function parseLinkRef(v: unknown): LinkRef | string {
  if (typeof v === "string") {
    const up = v.toUpperCase();
    if (v.toLowerCase() === "origin") return { kind: "origin" };
    if ((AXES as readonly string[]).includes(up)) return { kind: "axis", axis: up as "X" };
    return `"origin", "X", "Y" or "Z" (a body is {body: {step}}), not ${JSON.stringify(v)}`;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "a reference: \"origin\", {axis}, {plane}, {edge}, {face}, {vertex}, {body}, {sketch, curve} or {sketch, point}";
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  const only = (...ks: string[]) => keys.every((k) => ks.includes(k));
  if ("path" in o && !isRefPath(o["path"])) return PATH_FORM;
  const path = isRefPath(o["path"]) ? { path: [...o["path"]] } : {};
  for (const kind of ["edge", "face", "vertex"] as const) {
    if (kind in o) {
      if (!only(kind, "path")) return `{${kind}: {step, role}, path?} and nothing else`;
      return isStepRef(o[kind]) ? { kind, ref: o[kind] as EntityRef, ...path } : `{${kind}: {step, role}}: the step that built the body and the ${kind}'s role (or index)`;
    }
  }
  if ("sketch" in o) {
    if (!only("sketch", "curve", "point", "path")) return "{sketch, curve, path?} or {sketch, point, path?}";
    if (typeof o["sketch"] !== "string" || !o["sketch"]) return "`sketch`: a sketch's sketch.create step id or its name";
    const curve = o["curve"], point = o["point"];
    if ((curve === undefined) === (point === undefined)) return "a sketch reference needs `curve` or `point`";
    if (curve !== undefined && (typeof curve !== "string" || !curve)) return "`curve`: a curve id of that sketch";
    if (point !== undefined && (typeof point !== "string" || !point)) return "`point`: a point id of that sketch";
    return { kind: "sketch", sketch: o["sketch"], ...(curve !== undefined ? { curve: curve as string } : { point: point as string }), ...path };
  }
  if ("body" in o) {
    if (!only("body", "path")) return "{body: {step}, path?} and nothing else";
    return isStepRef(o["body"], true) ? { kind: "body", ref: o["body"] as EntityRef, ...path } : "{body: {step}}: a step that built the body";
  }
  if ("axis" in o) {
    const a = typeof o["axis"] === "string" ? o["axis"].toUpperCase() : "";
    if (!only("axis") || !(AXES as readonly string[]).includes(a)) return "{axis: \"X\" | \"Y\" | \"Z\"} (a construction axis cannot be projected yet)";
    return { kind: "axis", axis: a as "X" };
  }
  if ("plane" in o) {
    const p = typeof o["plane"] === "string" ? o["plane"].toUpperCase() : "";
    if (!only("plane") || !(PLANES as readonly string[]).includes(p)) return "{plane: \"XY\" | \"XZ\" | \"YZ\"} (a construction plane cannot be projected yet)";
    return { kind: "plane", plane: p as "XY" };
  }
  if ("origin" in o && only("origin")) return { kind: "origin" };
  const datum = planeRefOf(o["construction_plane"]);
  if (datum && only("construction_plane")) return { kind: "construct", ref: datum };
  return `cannot project ${JSON.stringify(v).slice(0, 80)}`;
}

/**
 * The keys of the constraint and dimension commands whose operands may name model geometry (upstream project_operands'
 * keys, #6348; `entities` for sketch.dimension, project_entities, #7912): an `{edge}`, a `{vertex}` or an origin axis
 * `{axis: "X" | "Y" | "Z"}` there is projected into the sketch first, in the same step, and stands for the projected
 * curve (a point when an edge is seen end on) or point. Coincident also takes an edge's middle, `{midpoint: {edge}}`
 * (#17920).
 */
export const OPERAND_KEYS: Readonly<Record<string, readonly string[]>> = {
  "sketch.constraint.coincident": ["a", "b"],
  "sketch.constraint.tangent": ["a", "b"],
  "sketch.constraint.equal": ["a", "b"],
  "sketch.constraint.parallel": ["a", "b"],
  "sketch.constraint.perpendicular": ["a", "b"],
  "sketch.constraint.concentric": ["a", "b"],
  "sketch.constraint.collinear": ["a", "b"],
  "sketch.constraint.midpoint": ["a", "b", "point", "line"],
  "sketch.constraint.symmetry": ["a", "b", "line", "point"],
  "sketch.dimension": ["entities"],
};

/** Most model operands one call may project (upstream MAX_PROJECTED_ENTITIES). */
export const MAX_OPERAND_REFS = MAX_REFS;

/** A model operand where it sits in a command's params: its key (and index in `entities`), the reference, and whether it
 *  names the edge's middle. */
export interface ModelOperand {
  readonly key: string;
  readonly index?: number;
  readonly ref: LinkRef;
  /** The operand as the params give it, without a `{midpoint}` around it. */
  readonly raw: unknown;
  readonly midpoint: boolean;
}

/** Whether `v` is an object that names model geometry as an operand: `{edge}`, `{vertex}`, `{axis}`, or `{midpoint}`
 *  around an `{edge}` (upstream model_ref). */
export function isModelOperand(v: unknown): boolean {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if ("midpoint" in o) return isModelOperand(o["midpoint"]) && o["midpoint"] !== null && typeof o["midpoint"] === "object" && "edge" in (o["midpoint"] as object);
  return "edge" in o || "vertex" in o || "axis" in o;
}

/** One model operand, or why it is not one: upstream's `{axis}` here is exactly "X", "Y" or "Z" (lowercase x / y name the
 *  sketch's own axes, as plain strings). */
function parseOperand(v: unknown): LinkRef | string {
  const o = v as Record<string, unknown>;
  if ("axis" in o && !(o["axis"] === "X" || o["axis"] === "Y" || o["axis"] === "Z")) return `{axis: "X" | "Y" | "Z"} (an origin axis; "x" and "y" name the sketch's own axes as plain strings)`;
  const r = parseLinkRef(v);
  if (typeof r === "string") return r;
  if (r.kind !== "edge" && r.kind !== "vertex" && r.kind !== "axis") return "{edge: {step, role}}, {vertex: {step, role}} or {axis: \"X\" | \"Y\" | \"Z\"}";
  // A placement (`path`) is a Project's, Intersect's and Include 3D's: a constraint's operand reads its first.
  if ("path" in r && r.path) return "{edge: {step, role}} or {vertex: {step, role}} without a `path` (a constraint's model operand reads the first placement; project it to read another)";
  return r;
}

/** The model operands of a constraint or dimension call, in the order a step's links number them (`ref`), or why one is
 *  malformed (with its params path). None for any other command. */
export function modelOperands(command: string, p: Record<string, unknown>): ModelOperand[] | { readonly path: string; readonly expected: string; readonly got: unknown } {
  const keys = OPERAND_KEYS[command];
  if (!keys) return [];
  const out: ModelOperand[] = [];
  const take = (key: string, v: unknown, index?: number): string | null => {
    if (!isModelOperand(v)) return null;
    const midpoint = "midpoint" in (v as object);
    if (midpoint && command !== "sketch.constraint.coincident") return "a sketch entity id: only Coincident takes an edge's middle, {midpoint: {edge}}";
    const raw = midpoint ? (v as { midpoint: unknown }).midpoint : v;
    const r = parseOperand(raw);
    if (typeof r === "string") return r;
    out.push({ key, ...(index !== undefined ? { index } : {}), ref: r, raw, midpoint });
    return null;
  };
  for (const key of keys) {
    const v = p[key];
    if (key === "entities") {
      if (!Array.isArray(v)) continue;
      if (v.length > MAX_OPERAND_REFS) return { path: "/entities", expected: `at most ${MAX_OPERAND_REFS} entities`, got: v.length };
      for (const [i, x] of v.entries()) {
        const bad = take(key, x, i);
        if (bad) return { path: `/entities/${i}`, expected: bad, got: x };
      }
    } else {
      const bad = take(key, v);
      if (bad) return { path: `/${key}`, expected: bad, got: v };
    }
  }
  return out;
}

/** The references a sketch step reads from the design: a Project, Intersect or Include 3D step's `refs`, a constraint's
 *  or dimension's model operands (each as its link records it); null when it reads none. */
export function stepRefs(command: string, p: Record<string, unknown>): unknown[] | null {
  if (isLinkCommand(command)) return Array.isArray(p["refs"]) ? p["refs"] : [];
  if (isSpaceCommand(command)) return spaceRefs(command, p);
  const ops = modelOperands(command, p);
  return Array.isArray(ops) && ops.length ? ops.map((o) => o.raw) : null;
}

/** The link kind a step that reads references makes: Project for a constraint's or dimension's model operands. */
export function stepLinkKind(command: string): LinkKind {
  return isLinkCommand(command) ? LINK_KINDS[command] : "project";
}

/**
 * Upstream project_operands and project_entities: each model operand of a constraint or dimension linked into the sketch
 * as Project links it (its link's `ref` the operand's place in modelOperands), and the params with each operand replaced
 * by what it stands for: an edge or axis by its projected curve (a point when it is seen end on), a vertex by its point,
 * `{midpoint: {edge}}` by `{midpoint: <curve>}`. `read`: the operands as replay read them, after resolutions.
 */
export function projectOperands(command: string, p: Record<string, unknown>, m: SketchModel, read: ReadRefs | undefined): Record<string, unknown> {
  const ops = modelOperands(command, p);
  if (!Array.isArray(ops)) throw new RangeError(`${ops.path.slice(1)}: ${ops.expected}`);
  if (!ops.length) return p;
  if (!read) throw new RangeError("model geometry as an operand is read by the step itself (not inside a drag's snap)");
  const out: Record<string, unknown> = { ...p };
  if (Array.isArray(p["entities"])) out["entities"] = [...p["entities"]];
  ops.forEach((o, i) => {
    const g = read.geom[i];
    const r = read.refs[i] ?? o.ref;
    if (g instanceof Error) throw g;
    if (!g) throw new RangeError(`${describeRef(r)} cannot be read`);
    let made;
    try {
      made = addLink(m, "project", refJson(r), g, i);
      markReference(m, [made.link], true);
    } catch (e) {
      throw new RangeError(`${describeRef(r)}: ${errorText(e)}`);
    }
    const id = (r.kind === "vertex" ? undefined : made.curves[0]) ?? made.points[0];
    if (id === undefined) throw new RangeError(`${describeRef(r)} projects to nothing on this sketch`);
    const v = o.midpoint ? { midpoint: id } : id;
    if (o.index !== undefined) (out["entities"] as unknown[])[o.index] = v;
    else out[o.key] = v;
  });
  return farAsEntities(command, p, out);
}

/** Whether two params values are the same JSON (object keys in any order). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => k in b && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * sketch.dimension's `far` with each model edge in it written as `entities` writes it replaced by what that entity of
 * `out` became, by its place in the `entities` asked (upstream dimension_result, 03376f9a2a): the projected curve, or its
 * named reference. A model edge in `far` that is none of the entities is left for the dimension to refuse.
 */
export function farAsEntities(command: string, asked: Record<string, unknown>, out: Record<string, unknown>): Record<string, unknown> {
  const far = asked["far"], ents = asked["entities"];
  if (command !== "sketch.dimension" || !Array.isArray(far) || !Array.isArray(ents) || !far.some(isModelOperand)) return out;
  const mapped = far.map((f) => {
    if (!isModelOperand(f)) return f;
    const i = ents.findIndex((e) => sameJson(e, f));
    return i < 0 ? f : (out["entities"] as unknown[])[i];
  });
  return { ...out, far: mapped };
}

/** The step reference a resolution answers for `r`, when it names a step at all (a sketch's curve or point counts as
 *  role `curve` or `point` of its sketch.create step). */
export function refEntity(r: LinkRef): EntityRef | null {
  switch (r.kind) {
    case "edge":
    case "face":
    case "vertex":
    case "construct":
    case "body": return r.ref;
    case "sketch": return { step: r.sketch, role: r.curve ?? r.point! };
    default: return null;
  }
}

/** `r` with its step reference replaced (a rebind answering a conflict). */
export function rebound(r: LinkRef, to: EntityRef): LinkRef {
  switch (r.kind) {
    case "edge":
    case "face":
    case "vertex": return { kind: r.kind, ref: to, ...pathOf(r) };
    case "body": return { kind: "body", ref: { step: to.step }, ...pathOf(r) };
    // A flat face may stand in for a construction plane, as for a sketch's.
    case "construct": return to.role === PLANE_ROLE ? { kind: "construct", ref: to } : { kind: "face", ref: to };
    case "sketch": return r.curve !== undefined ? { kind: "sketch", sketch: to.step, curve: to.role ?? r.curve, ...pathOf(r) } : { kind: "sketch", sketch: to.step, point: to.role ?? r.point!, ...pathOf(r) };
    default: return r;
  }
}

/** A reference as the params and the link record store it. */
export function refJson(r: LinkRef): unknown {
  switch (r.kind) {
    case "origin": return "origin";
    case "axis": return { axis: r.axis };
    case "plane": return { plane: r.plane };
    case "edge": return { edge: { ...r.ref }, ...pathOf(r) };
    case "face": return { face: { ...r.ref }, ...pathOf(r) };
    case "vertex": return { vertex: { ...r.ref }, ...pathOf(r) };
    case "body": return { body: { step: r.ref.step }, ...pathOf(r) };
    case "construct": return { construction_plane: r.ref.step };
    case "sketch": return r.curve !== undefined ? { sketch: r.sketch, curve: r.curve, ...pathOf(r) } : { sketch: r.sketch, point: r.point, ...pathOf(r) };
  }
}

/** `{path}` of a reference that names a placement, else nothing: what a copy of the reference carries. */
function pathOf(r: LinkRef): { path?: string[] } {
  return "path" in r && r.path ? { path: [...r.path] } : {};
}

/** Short description for messages (upstream LinkSource::describe). */
export function describeRef(r: LinkRef): string {
  const named = (ref: EntityRef) => `${ref.role ?? `#${ref.index}`} of step ${ref.step}`;
  switch (r.kind) {
    case "origin": return "origin";
    case "axis": return `${r.axis} axis`;
    case "plane": return `${r.plane} plane`;
    case "edge": return `edge ${named(r.ref)}`;
    case "face": return `face ${named(r.ref)}`;
    case "vertex": return `vertex ${named(r.ref)}`;
    case "body": return `body of step ${r.ref.step}`;
    case "construct": return `construction plane ${r.ref.step}`;
    case "sketch": return r.curve !== undefined ? `sketch curve ${r.curve}` : `sketch point ${r.point}`;
  }
}

/** A reference whose source is gone on replay: the step becomes a conflict (guide §7), answered by a resolution. */
export class LinkConflict extends Error {
  constructor(
    readonly ref: EntityRef,
    readonly candidates: readonly string[],
    message: string,
  ) {
    super(message);
  }
}

/** A reference whose producer is on the path but did not build: the step is skipped until it does. */
export class LinkSkipped extends Error {}

/** A source the sketch cannot hold yet: an ellipse, a spline, a 3D curve. The step is refused with cause `not_ported`. */
export class NotPorted extends RangeError {}

/** What a reference reads from the design as replay has built it up to the step. */
export interface LinkWorld {
  readonly kernel: Kernel;
  /** The plane of the sketch the geometry goes into. */
  readonly frame: Frame;
  /** The sketch.create step of that sketch. */
  readonly sketch: string;
  /** Whether a step is on the path (and not retracted). */
  onPath(step: string): boolean;
  /** The body a step built, its part of the step's topology and the name it is under, when it built one: of a step that
   *  changed several bodies, the one holding the face, edge or corner `ref` names (replay.ts partOf). `faceOffset` takes
   *  a face's number in the step back to the body's own. */
  built(step: string, kind?: "faces" | "edges" | "vertices", ref?: EntityRef): { readonly body: Body; readonly topology: Topology; readonly name: string; readonly maker: string; readonly faceOffset: number } | undefined;
  /** A body as it stands now (later steps on it, a fillet, included), by name. */
  current(name: string): Body | undefined;
  /** The step that removed body `name` (made by step `maker`) before this one (a combine that took it as a tool, a cut
   *  that cut it away), or undefined while it stands. */
  removedBy(name: string, maker: string): string | undefined;
  /** A sketch by its sketch.create step id or its name, on the path. */
  sketchOf(key: string): { readonly stepId: string; readonly name: string; readonly frame: Frame; readonly model: SketchModel } | null;
  /** The position of a step on the path (its order in the log). */
  order(step: string): number;
  /** A construction plane's frame, in its component's coordinates; undefined when its step did not build. */
  planeOf(step: string): Frame | undefined;
  /** How the component a reference is read in lies in the sketch's own, where that is another one. */
  readonly rel?: Mat34;
}

/** How near a curve's normal must be to the sketch normal (or square to it) to count as parallel (or seen edge-on). */
const ALIGNED = 1e-9;

/**
 * A 3D curve along the sketch normal onto the plane (upstream edge_geom and fit_world, exact for what a sketch holds): a
 * line as its ends (a point when it stands square to the plane), a circle or arc in a plane parallel to the sketch's as
 * itself, one seen edge-on as the line it covers. A circle or arc at any other angle is an ellipse, and any other curve
 * a spline, which the sketch cannot hold yet.
 */
export function projectCurve(f: Frame, c: EdgeCurve, what: string): LinkGeom[] {
  switch (c.kind) {
    case "line": {
      const a = toLocal(f, c.a), b = toLocal(f, c.b);
      return Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-7 ? [{ kind: "line", a, b }] : [{ kind: "point", p: a }];
    }
    case "circle":
    case "arc": {
      const cos = dot(c.normal, f.normal);
      if (Math.abs(cos) >= 1 - ALIGNED) {
        const center = toLocal(f, c.center);
        if (c.kind === "circle") return [{ kind: "circle", c: center, r: c.r }];
        // Counter-clockwise about the sketch normal: about a normal facing the other way the arc runs back.
        const a = toLocal(f, c.a), b = toLocal(f, c.b);
        return [cos > 0 ? { kind: "arc", c: center, a, b } : { kind: "arc", c: center, a: b, b: a }];
      }
      if (Math.abs(cos) <= ALIGNED) {
        // Seen edge-on: the line the circle's plane cuts out of the sketch's, as far as the curve reaches along it.
        const along = cross(f.normal, c.normal);
        const u2 = toLocal({ ...f, origin: [0, 0, 0] }, along);
        const len = Math.hypot(u2[0], u2[1]);
        const u: Vec2 = [u2[0] / len, u2[1] / len];
        const center = toLocal(f, c.center);
        const r = c.kind === "circle" ? c.r : Math.hypot(...sub(c.a, c.center));
        let lo = -r, hi = r;
        if (c.kind === "arc") {
          const t = (p: Vec3) => { const q = toLocal(f, p); return (q[0] - center[0]) * u[0] + (q[1] - center[1]) * u[1]; };
          // The arc reaches an end of the diameter only when it passes through it.
          const samples = Array.from({ length: 65 }, (_, i) => i / 64).map((s) => arcPoint(c, s)).map(t);
          lo = Math.min(...samples), hi = Math.max(...samples);
          const ends = [t(c.a), t(c.b)];
          if (Math.abs(r - hi) < 1e-3 * r) hi = r;
          if (Math.abs(r + lo) < 1e-3 * r) lo = -r;
          lo = Math.min(lo, ...ends), hi = Math.max(hi, ...ends);
        }
        return [{ kind: "line", a: [center[0] + u[0] * lo, center[1] + u[1] * lo], b: [center[0] + u[0] * hi, center[1] + u[1] * hi] }];
      }
      throw new NotPorted(`the ${what} projects to an ellipse on this sketch plane: linked ellipses are not ported yet (a projection holds lines, circles and arcs)`);
    }
    case "other":
      throw new NotPorted(`the ${what} is a ${c.type.toLowerCase().replace(/_/g, " ")}, which projects to a spline: linked splines are not ported yet (a projection holds lines, circles and arcs)`);
  }
}

/** A point of an arc at fraction `s` of its sweep. */
function arcPoint(c: Extract<EdgeCurve, { kind: "arc" }>, s: number): Vec3 {
  const x = sub(c.a, c.center), r = Math.hypot(...x);
  const ux: Vec3 = [x[0] / r, x[1] / r, x[2] / r];
  const uy = cross(c.normal, ux);
  const toB = sub(c.b, c.center);
  let sweep = Math.atan2(dot(toB, uy), dot(toB, ux));
  if (sweep <= 1e-12) sweep += 2 * Math.PI;
  const t = s * sweep;
  return [c.center[0] + r * (Math.cos(t) * ux[0] + Math.sin(t) * uy[0]), c.center[1] + r * (Math.cos(t) * ux[1] + Math.sin(t) * uy[1]), c.center[2] + r * (Math.cos(t) * ux[2] + Math.sin(t) * uy[2])];
}

/** Whether a curve lies in the sketch plane (upstream off_plane, negated). */
function inPlane(f: Frame, c: EdgeCurve): boolean {
  const pts = c.kind === "line" ? [c.a, c.b] : c.kind === "circle" ? [c.center] : c.kind === "arc" ? [c.a, c.b, c.mid] : c.points;
  const size = pts.reduce((m, p) => Math.max(m, Math.hypot(...p)), 1);
  const flat = pts.every((p) => Math.abs(heightAbove(f, p)) <= size * 1e-7);
  return flat && (c.kind === "line" || c.kind === "other" || Math.abs(dot(c.normal, f.normal)) >= 1 - ALIGNED);
}

/** Include 3D's refusal of an edge or sketch curve that leaves the sketch plane (upstream keeps it as a 3D wire, not
 *  ported). Faces, vertices, bodies and sketch points are projected, as upstream's Include does. */
function refuseOffPlane(what: string): never {
  throw new NotPorted(`the ${what} leaves the sketch plane: 3D curves in a sketch are not ported yet (project it onto the plane instead)`);
}

/** Where a curve crosses the sketch plane, as points (upstream plane_crossings and section_of_polyline). */
function crossings(f: Frame, c: EdgeCurve): LinkGeom[] {
  const out: Vec2[] = [];
  const add = (p: Vec3) => {
    const q = toLocal(f, p);
    if (!out.some((o) => Math.hypot(o[0] - q[0], o[1] - q[1]) < 1e-7)) out.push(q);
  };
  const polyline = (pts: readonly Vec3[]) => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!, b = pts[i + 1]!;
      const ha = heightAbove(f, a), hb = heightAbove(f, b);
      if (ha > 0 !== hb > 0 || ha === 0) {
        const t = Math.abs(ha - hb) < 1e-15 ? 0 : ha / (ha - hb);
        add([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      }
    }
    const last = pts.at(-1);
    if (last && heightAbove(f, last) === 0) add(last);
  };
  switch (c.kind) {
    case "line": polyline([c.a, c.b]); break;
    case "other": polyline(c.points); break;
    case "circle":
    case "arc": {
      // The circle's points at height 0: on the line where the two planes meet, at distance r from the centre.
      const cos = dot(c.normal, f.normal);
      if (Math.abs(cos) >= 1 - ALIGNED) {
        if (Math.abs(heightAbove(f, c.center)) < 1e-9) throw new RangeError("the curve lies in the sketch plane: it has no crossings to intersect (project it instead)");
        break;
      }
      const r = c.kind === "circle" ? c.r : Math.hypot(...sub(c.a, c.center));
      // Parametrise the circle: centre + r(cos t · e1 + sin t · e2); its height is h0 + r(cos t · a + sin t · b).
      const e1 = c.kind === "arc" ? unitv(sub(c.a, c.center)) : unitv(perpendicular(c.normal));
      const e2 = cross(c.normal, e1);
      const h0 = heightAbove(f, c.center), A = r * dot(e1, f.normal), B = r * dot(e2, f.normal);
      const R = Math.hypot(A, B);
      if (R < Math.abs(h0) - 1e-12) break;
      const phi = Math.atan2(B, A), acos = Math.acos(Math.max(-1, Math.min(1, -h0 / R)));
      const sweep = c.kind === "circle" ? 2 * Math.PI : (() => { const toB = sub(c.b, c.center); let s = Math.atan2(dot(toB, e2), dot(toB, e1)); if (s <= 1e-12) s += 2 * Math.PI; return s; })();
      for (const t0 of [phi + acos, phi - acos]) {
        const t = ((t0 % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (t > sweep + 1e-12) continue;
        add([c.center[0] + r * (Math.cos(t) * e1[0] + Math.sin(t) * e2[0]), c.center[1] + r * (Math.cos(t) * e1[1] + Math.sin(t) * e2[1]), c.center[2] + r * (Math.cos(t) * e1[2] + Math.sin(t) * e2[2])]);
      }
      break;
    }
  }
  return out.map((p) => ({ kind: "point", p }));
}

function unitv(a: Vec3): Vec3 {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Any unit vector square to `n`. */
function perpendicular(n: Vec3): Vec3 {
  const t: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unitv(cross(n, t));
}

/** Upstream plane_trace (#17765): the line where another plane meets the sketch plane, AXIS_HALF either way of the point
 *  of it nearest the sketch origin; none when the planes are parallel. */
export function planeTrace(sk: Frame, other: Frame): LinkGeom[] {
  const m = other.normal;
  const a = dot(sk.xDir, m), b = dot(sk.yDir, m);
  const n2 = a * a + b * b;
  if (n2 < 1e-12) return [];
  const c = dot(sub(other.origin, sk.origin), m);
  const p0: Vec2 = [(a * c) / n2, (b * c) / n2];
  const l = Math.hypot(a, b);
  const u: Vec2 = [-b / l, a / l];
  return [{ kind: "line", a: [p0[0] - u[0] * AXIS_HALF, p0[1] - u[1] * AXIS_HALF], b: [p0[0] + u[0] * AXIS_HALF, p0[1] + u[1] * AXIS_HALF] }];
}

const ORIGIN_FRAMES: Record<"XY" | "XZ" | "YZ", Frame> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};

/** A sketch curve in world coordinates, as an EdgeCurve. */
function sketchCurveWorld(model: SketchModel, frame: Frame, id: string): EdgeCurve {
  const c = curveById(model, id);
  const at = (p: string) => toWorld(frame, pointById(model, p).pos);
  switch (c.type) {
    case "line": return { kind: "line", a: at(c.start), b: at(c.end) };
    case "circle": return { kind: "circle", center: at(c.center), normal: frame.normal, r: c.r };
    case "arc": {
      const center = pointById(model, c.center).pos, s = pointById(model, c.start).pos, e = pointById(model, c.end).pos;
      const r = Math.hypot(s[0] - center[0], s[1] - center[1]);
      const a0 = Math.atan2(s[1] - center[1], s[0] - center[0]);
      let a1 = Math.atan2(e[1] - center[1], e[0] - center[0]);
      while (a1 <= a0 + 1e-12) a1 += 2 * Math.PI;
      const m = (a0 + a1) / 2;
      return { kind: "arc", center: at(c.center), normal: frame.normal, a: at(c.start), b: at(c.end), mid: toWorld(frame, [center[0] + r * Math.cos(m), center[1] + r * Math.sin(m)]) };
    }
    case "spline":
    case "ellipse":
      throw new NotPorted(`curve ${id} is ${c.type === "spline" ? "a spline" : "an ellipse"}: linked ${c.type}s are not ported yet (a projection holds lines, circles and arcs)`);
  }
}

/** The producer step's body and what it names, or the conflict or skip of a reference to it. */
export function producer(w: LinkWorld, ref: EntityRef, what: "vertex" | "edge" | "face" | "body"): { body: Body; topology: Topology; name: string; maker: string; faceOffset: number } {
  if (!w.onPath(ref.step)) throw new LinkConflict(ref, [], `the ${what} of step ${ref.step} is not on the path`);
  if (w.order(ref.step) > w.order(w.sketch)) throw new RangeError(`step ${ref.step} comes after this sketch in the timeline, so its geometry cannot be used here: use a sketch after it`);
  const b = what === "body" ? w.built(ref.step) : w.built(ref.step, what === "vertex" ? "vertices" : what === "edge" ? "edges" : "faces", ref);
  if (!b) throw new LinkSkipped(`step ${ref.step} did not build`);
  // A body a boolean took away before this sketch is gone with all it had, as a face a fillet removed is: a conflict, not
  // geometry read from the shape it had before.
  const by = w.removedBy(b.name, b.maker);
  if (by) throw new LinkConflict(ref, [], `the ${what} of step ${ref.step} is on ${b.name}, which step ${by} removed: name the ${what} of that step's result`);
  return b;
}

/** A role (or index) among a topology's items, or the conflict that it is gone. */
function role<T extends { readonly index: number; readonly role: string }>(items: readonly T[], ref: EntityRef, what: string): T {
  const hit = items.find((x) => (ref.role !== undefined ? x.role === ref.role : x.index === ref.index));
  if (!hit) throw new LinkConflict(ref, items.map((x) => x.role), `${what} ${ref.role ?? `#${ref.index}`} does not exist on step ${ref.step}`);
  return hit;
}

/** The conflict of a corner, edge or face the producer built that a later step took off its body (a fillet): a rebind
 *  to one of `still` (the producer's items still on the body) or a retract answers it, as for a sketch on such a face. */
function gone(ref: EntityRef, what: string, role: string, body: string, still: () => readonly { readonly role: string }[]): LinkConflict {
  return new LinkConflict(ref, still().map((x) => x.role), `${what} ${role} of step ${ref.step} is no longer on ${body}: a later step changed it`);
}

/** A face a reference names, on its body as that stands: for a projection and an intersection with the sketch's plane, and
 *  for a 3D curve or a 3D point read off it. A face a later step removed is gone, not a face that misses. */
export function standingFace(w: LinkWorld, ref: EntityRef): { readonly body: Body; readonly inside: Vec3; readonly geometry: NonNullable<AnswerOf<RequestOf<"faceGeometry">>> } {
  const b = producer(w, ref, "face");
  const face = role(b.topology.faces, ref, "face");
  const now = w.current(b.name) ?? b.body;
  const inside = w.kernel.take({ op: "faceInside", body: b.body, face: face.index - b.faceOffset }) ?? face.center;
  const geometry = w.kernel.take({ op: "faceGeometry", body: now, at: inside });
  if (!geometry) throw gone(ref, "face", face.role, b.name, () => b.topology.faces.filter((x) => x !== face && w.kernel.take({ op: "faceGeometry", body: now, at: w.kernel.take({ op: "faceInside", body: b.body, face: x.index - b.faceOffset }) ?? x.center })));
  return { body: now, inside, geometry };
}

/** The curve of an edge a reference names, on its body as that stands: an edge a later step removed (a fillet) is gone, not
 *  read from the body it was on. */
export function edgeStanding(w: LinkWorld, ref: EntityRef): EdgeCurve {
  const b = producer(w, ref, "edge");
  const e = role(b.topology.edges, ref, "edge");
  const now = w.current(b.name) ?? b.body;
  const curve = standingEdges(w.kernel, b.body, now, e.midpoint)[0]?.curve;
  if (!curve) throw gone(ref, "edge", e.role, b.name, () => b.topology.edges.filter((x) => x !== e && w.kernel.take({ op: "edgeCurve", body: now, at: x.midpoint })));
  return curve;
}

/** The sketch a reference names, made before the one that reads it. */
export function sketchSource(w: LinkWorld, r: Extract<LinkRef, { kind: "sketch" }>): NonNullable<ReturnType<LinkWorld["sketchOf"]>> {
  const src = w.sketchOf(r.sketch);
  if (!src) throw new LinkConflict({ step: r.sketch, role: r.curve ?? r.point! }, [], `no sketch \`${r.sketch}\` on the path`);
  if (src.stepId === w.sketch) throw new RangeError("a sketch cannot project its own geometry");
  // Upstream #17933: why a later sketch's geometry is unavailable.
  if (w.order(src.stepId) > w.order(w.sketch)) {
    throw new RangeError(`sketch \`${src.name}\` comes after this sketch in the timeline, so its geometry cannot be used here. Use a sketch after it, or project into this one from a sketch made before it.`);
  }
  return src;
}

/** The plane a 3D point is held on, in the sketch's component's coordinates: a construction plane's, or a flat face's. */
export function readHeldPlane(w: LinkWorld, r: LinkRef): LinkGeom[] {
  const place = ({ origin, normal }: Pick<Frame, "origin" | "normal">): LinkGeom[] => [{ kind: "plane", origin: w.rel ? applyPoint(w.rel, origin) : origin, normal: w.rel ? applyDir(w.rel, normal) : normal }];
  if (r.kind === "construct") {
    if (!w.onPath(r.ref.step)) throw new LinkConflict(r.ref, [], `the construction plane's step ${r.ref.step} is not on the path`);
    if (w.order(r.ref.step) > w.order(w.sketch)) throw new RangeError(`construction plane ${r.ref.step} comes after this sketch in the timeline, so it cannot be used here`);
    const frame = w.planeOf(r.ref.step);
    if (!frame) throw new LinkSkipped(`construction plane ${r.ref.step} did not build`);
    return place(frame);
  }
  if (r.kind !== "face") throw new RangeError(`${describeRef(r)} is no plane: give xy, yz, xz, a construction plane or a flat face`);
  const { plane } = standingFace(w, r.ref).geometry;
  if (!plane) throw new RangeError(`${describeRef(r)} is curved: a 3D point is held on a flat face or a plane`);
  return place(plane);
}

/**
 * What reference `r` gives the sketch as link geometry of `kind` (upstream resolve_uncached), read against the design as
 * replay has built it up to the step. Throws LinkConflict for a source that is gone (its step off the path, its role
 * gone, or the corner, edge or face taken off the body by a later step), LinkSkipped for a producer that did not build, NotPorted for a curve the sketch cannot hold yet, and RangeError
 * for anything else the step is refused for.
 */
export function readLink(w: LinkWorld, r: LinkRef, kind: LinkKind): LinkGeom[] {
  const f = w.frame;
  const what = describeRef(r);
  const geom = ((): LinkGeom[] => {
    switch (r.kind) {
      case "origin": return [{ kind: "point", p: toLocal(f, [0, 0, 0]) }];
      case "axis": {
        const d: Vec3 = r.axis === "X" ? [1, 0, 0] : r.axis === "Y" ? [0, 1, 0] : [0, 0, 1];
        const o = toLocal(f, [0, 0, 0]);
        const d2: Vec2 = [dot(d, f.xDir), dot(d, f.yDir)];
        const l = Math.hypot(d2[0], d2[1]);
        if (kind === "intersect") return l < 1 - 1e-9 ? crossings(f, { kind: "line", a: [-d[0] * 1e6, -d[1] * 1e6, -d[2] * 1e6], b: [d[0] * 1e6, d[1] * 1e6, d[2] * 1e6] }) : [];
        if (l <= 1e-9) return [{ kind: "point", p: o }];
        const u: Vec2 = [d2[0] / l, d2[1] / l];
        return [{ kind: "line", a: [o[0] - u[0] * AXIS_HALF, o[1] - u[1] * AXIS_HALF], b: [o[0] + u[0] * AXIS_HALF, o[1] + u[1] * AXIS_HALF] }];
      }
      case "plane": return planeTrace(f, ORIGIN_FRAMES[r.plane]);
      case "construct": throw new RangeError("a construction plane cannot be projected yet");
      case "vertex": {
        const b = producer(w, r.ref, "vertex");
        const v = role(b.topology.vertices ?? [], r.ref, "vertex");
        // Read from the body as it stands, as an edge or a face is: a corner a later step removed (a fillet) has no edge
        // through it any more.
        const now = w.current(b.name) ?? b.body;
        if (now !== b.body && !w.kernel.take({ op: "edgeCurve", body: now, at: v.point })) throw gone(r.ref, "vertex", v.role, b.name, () => (b.topology.vertices ?? []).filter((x) => x !== v && w.kernel.take({ op: "edgeCurve", body: now, at: x.point })));
        return [{ kind: "point", p: toLocal(f, v.point) }];
      }
      case "edge": {
        const curve = edgeStanding(w, r.ref);
        if (kind === "intersect") return crossings(f, curve);
        if (kind === "include" && !inPlane(f, curve)) refuseOffPlane(what);
        return projectCurve(f, curve, what);
      }
      case "face": {
        const { body: now, inside, geometry: g } = standingFace(w, r.ref);
        if (kind === "intersect") return w.kernel.take({ op: "section", body: now, frame: f, faceAt: inside }).flatMap((c) => projectCurve(f, c, what));
        return g.loops.flat().flatMap((c) => projectCurve(f, c, what));
      }
      case "body": {
        const b = producer(w, r.ref, "body");
        const now = w.current(b.name) ?? b.body;
        const curves = kind === "intersect" ? w.kernel.take({ op: "section", body: now, frame: f }) : w.kernel.take({ op: "silhouette", body: now, frame: f });
        return curves.flatMap((c) => projectCurve(f, c, `outline of ${b.name}`));
      }
      case "sketch": {
        const src = sketchSource(w, r);
        if (r.point !== undefined) {
          const id = resolvePoint(src.model, r.point);
          if (!id) throw new LinkConflict({ step: src.stepId, role: r.point }, src.model.points.map((p) => p.id), `sketch point ${r.point} does not exist in sketch ${src.stepId}`);
          const p = toWorld(src.frame, pointById(src.model, id).pos);
          return kind === "intersect" ? (Math.abs(heightAbove(f, p)) < 1e-9 ? [{ kind: "point", p: toLocal(f, p) }] : []) : [{ kind: "point", p: toLocal(f, p) }];
        }
        if (!src.model.curves.some((c) => c.id === r.curve)) throw new LinkConflict({ step: src.stepId, role: r.curve! }, src.model.curves.map((c) => c.id), `sketch curve ${r.curve} does not exist in sketch ${src.stepId}`);
        const curve = sketchCurveWorld(src.model, src.frame, r.curve!);
        if (kind === "intersect") return crossings(f, curve);
        if (kind === "include" && !inPlane(f, curve)) refuseOffPlane(what);
        return projectCurve(f, curve, what);
      }
    }
  })();
  if (!geom.length) throw new RangeError(`the ${what} ${kind === "intersect" ? "does not meet" : "projects to nothing on"} this sketch plane`);
  return geom;
}

/** The references a step reads, with resolutions applied: each index's effective reference, or a retract of the step. */
export interface ReadRefs {
  readonly refs: readonly LinkRef[];
  /** Per reference, its geometry or why it cannot be read (thrown when the edit reaches it); null when it cannot be read
   *  but nothing the step recorded follows it any more (its links unmade or broken later): the record's geometry stands. */
  readonly geom: readonly (readonly LinkGeom[] | Error | null)[];
  /** Of a command that makes 3D curves (spaceCurves.ts), whose geometry stands per link: what it answers besides them. */
  readonly notes?: SpaceNotes;
  /** Of sketch.constraint.pierce: where its curve crosses the sketch's plane, and which crossing it holds its point on. */
  readonly pierced?: Pick<PierceRead, "all" | "record">;
  /** Of sketch.fit_curves_to_section, when it is to choose its curves: the body it reads and the contours it cuts there. */
  readonly section?: { readonly source: SectionSource; readonly contours: readonly SectionContour[] };
}

/** What a helix, an intersection curve or a projection onto a surface answers besides its curves. */
export interface SpaceNotes {
  readonly helix?: Helix;
  /** The links, by their place, whose projection stops at the face's edge short of its curve's end. */
  readonly cut?: readonly number[];
}

/**
 * Upstream run_links: each reference's geometry linked into the sketch, in order. A reference whose geometry the sketch
 * already shows (the border of the face it is on, an edge projected before) is skipped for Project and Intersect; when
 * nothing is new the call is refused, saying which links show it. A plane parallel to the sketch has no line on it: it is
 * left out of a selection with others (upstream #34453) and refused alone. `construction` makes the new curves construction geometry; `projection_link:
 * false` keeps them as normal geometry (the link broken at once).
 */
export function linkEdit(command: LinkCommand, p: Record<string, unknown>, m: SketchModel, read: ReadRefs): LinkedRefs {
  const kind = LINK_KINDS[command];
  const present: string[] = [], shown: string[] = [], noTrace: string[] = [];
  let untraced: Error | undefined;
  let added = 0;
  read.refs.forEach((r, i) => {
    const g = read.geom[i]!;
    // The one thing a plane cannot give is its line on the sketch plane (planeTrace).
    if (g instanceof RangeError && r.kind === "plane" && (kind === "project" || kind === "intersect")) {
      noTrace.push(describeRef(r));
      untraced ??= g;
      return;
    }
    if (g instanceof Error) throw g;
    if (g === null) throw new RangeError(`${describeRef(r)} cannot be read`);
    if ((kind === "project" || kind === "intersect") && geometryPresent(m, g, kind, kind === "intersect")) {
      present.push(describeRef(r));
      shown.push(shownAs(m, describeRef(r), linksShowing(m, g, kind)));
      return;
    }
    let made;
    try {
      made = addLink(m, kind, refJson(r), g, i);
    } catch (e) {
      throw new RangeError(`${describeRef(r)}: ${errorText(e)}`);
    }
    added++;
    if (p["construction"] === true) for (const id of made.curves) curveById(m, id).construction = true;
    if (command === "sketch.project" && p["outline"] === true) markReference(m, [made.link], true);
    if (p["projection_link"] === false) breakLink(m, made.link);
  });
  if (!added && !present.length && untraced) throw untraced;
  if (!added) throw new RangeError(`already ${kind === "intersect" ? "intersected" : "projected"} into this sketch: ${shown.join(", ")}`);
  return { present, noTrace };
}

/** What a Project or Intersect left out of its references, by name (upstream ProjectResult): those the sketch shows
 *  already, and the planes with no line on the sketch plane. */
export interface LinkedRefs {
  readonly present: readonly string[];
  readonly noTrace: readonly string[];
}

/** `what`, a reference refused as already in the sketch, with the links that show it there (upstream shown_as, #34661):
 *  "edge e3 of step s1 (in this sketch as projected reference j1 from face top of step s1)". */
function shownAs(m: SketchModel, what: string, links: readonly string[]): string {
  const verb = { project: "projected", include: "included", intersect: "intersected", text: "written" } as const;
  const named = links.flatMap((id) => {
    const l = m.links?.find((x) => x.id === id);
    if (!l) return [];
    const from = parseLinkRef(l.source);
    return [`${verb[l.kind]} reference ${l.id}${typeof from === "string" ? "" : ` from ${describeRef(from)}`}`];
  });
  return named.length ? `${what} (in this sketch as ${named.join(" and ")})` : what;
}

/** What a conflict's reference names, by the step that owns it: a sketch on a face names a face; a projection, or a
 *  constraint or dimension on model geometry, names what its reference at that key is (refEntity); a fillet names edges. */
export type ReferenceKind = "edge" | "face" | "vertex" | "body" | "curve" | "point" | "plane" | "axis" | "construct_point";
export function referenceKind(owner: { readonly stepId: string; readonly command: string; readonly params: Record<string, unknown> }, ref: EntityRef): ReferenceKind {
  // A sketch's and a canvas's one reference is the face it lies on (a canvas: since A3a, so a linked file's update rebinds it).
  // A sketch on a construction plane names the plane.
  if (owner.command === "sketch.create" && planeRefOf(owner.params["plane"])) return "plane";
  if (isConstructCommand(owner.command)) return constructRefList(owner.params).find((x) => conflictKey(owner.stepId, x.ref) === conflictKey(owner.stepId, ref))?.kind ?? "face";
  const datum = bodyDatum(owner.command, owner.params);
  if (datum && conflictKey(owner.stepId, datum.ref) === conflictKey(owner.stepId, ref)) return datum.key;
  if (owner.command === "sketch.create" || owner.command === "canvas.insert" || owner.command === "canvas.decal") return "face";
  const refs = stepRefs(owner.command, owner.params);
  if (!refs) return "edge";
  for (const v of refs) {
    const r = parseLinkRef(v);
    if (typeof r === "string") continue;
    const named = refEntity(r);
    if (!named || conflictKey(owner.stepId, named) !== conflictKey(owner.stepId, ref)) continue;
    if (r.kind === "sketch") return r.curve !== undefined ? "curve" : "point";
    if (r.kind === "construct") return "plane";
    return r.kind === "edge" || r.kind === "face" || r.kind === "vertex" || r.kind === "body" ? r.kind : "edge";
  }
  return "edge";
}
