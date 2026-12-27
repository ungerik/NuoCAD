// Construction geometry beside the two planes of constructplane.ts: the axes (construct.axis.*), the points
// (construct.point.*) and the planes made from picked geometry (construct.plane.midplane, .tangent and the rest).
// Here: the commands and their params, what each reference is as a point, a line or a plane, and the geometry each command
// comes to. Replay finds the faces, edges, corners and sketches (replay.ts datumSource) and calls the resolve functions;
// cadops.ts checks and records a call.
//
// Each is one step that keeps references and never what it came to: faces, edges and corners by `{step, role}`, sketches and
// other construction geometry by step id, so it follows them and a rename leaves it alone.
//
// Ported from solidcraft at 0b976da3 (MIT): crates/engine/src/cmd/construct.rs, crates/engine/src/schema/construct.rs,
// crates/doc/src/construct.rs (point, line, plane, centre, resolve_axis, resolve_point, resolve_geo_plane, tangent_at_point,
// along_path, edge_plane_points).

import type { EdgeCurve, FaceSurface, Frame, SpacePiece, Vec3 } from "../kernel/types.js";
import { AXIS_ROLE, PLANE_ROLE, POINT_ROLE, type EntityRef } from "../log/document.js";
import {
  centroid, DatumRefusal, facingPoint, footAndNormal, lineMeetsPlane, linesClosest, lineThroughPoints, midplane, pathDirections, planeAlongPath, planeFromNormal,
  planePerpendicular, planesMeet, planesParallel, planeThroughLineAndPoint, planeThroughLines, planeThroughPoints, reversedLine, reversedPlane, surfaceAxis, surfaceCentre, threePlanes,
  type DatumFailure, type Line3, type RoundSurface,
} from "../geom/datum.js";
import { composeFrame, frameDir, framePoint, toWorld } from "../geom/frame.js";
import { dist3, dot, scale, sub, unit } from "../geom/vec3.js";
import { lineEnds, pointById, resolvePoint, type SketchModel } from "../sketch/model.js";
import { isLineWire, wireById, wiresOf } from "../sketch/wire.js";
import { circleOf, endsOf, inCircleOrder, MeasuredPath, planeCrossings, reversePieces, tangentChain } from "./datumPath.js";
import { isEdgeRef } from "./edgeRefs.js";
import { NAMED_FRAMES, parseFaceRef } from "./sketchplane.js";
import { pathCurves } from "./spacePath.js";

export type DatumKind = "plane" | "axis" | "point";

/** What a reference param is read as: a plane or flat face, a line, a point, a face (or plane), a centre, or a path. */
export type Need = "plane" | "line" | "point" | "face" | "centre" | "path";

export interface Slot {
  readonly key: string;
  readonly need: Need;
  /** Absent: the command needs it. */
  readonly optional?: true;
  /** The param is a list of references. */
  readonly list?: true;
}

const slot = (key: string, need: Need): Slot => ({ key, need });
const maybe = (key: string, need: Need): Slot => ({ key, need, optional: true });

/** The commands, in upstream's order (which construct.plane, .axis and .point try them in), with their references and what
 *  else they take. `reverse` and `name` are left out here. */
const DATUMS = {
  "construct.axis.through_cylinder": { label: "Axis Through Cylinder/Cone/Torus", slots: [slot("face", "line")], rest: [] },
  "construct.axis.normal_to_face": { label: "Axis Perpendicular To Face or Plane", slots: [slot("face", "face"), slot("point", "point")], rest: [] },
  "construct.axis.two_planes": { label: "Axis Through Two Planes", slots: [slot("a", "plane"), slot("b", "plane")], rest: [] },
  "construct.axis.two_points": { label: "Axis Through Two Points", slots: [slot("a", "point"), slot("b", "point")], rest: [] },
  "construct.axis.edge": { label: "Axis Through Edge", slots: [slot("edge", "line")], rest: [] },
  "construct.point.vertex": { label: "Point At Vertex", slots: [slot("point", "point")], rest: [] },
  "construct.point.two_edges": { label: "Point Through Two Edges", slots: [slot("a", "line"), slot("b", "line")], rest: [] },
  "construct.point.three_planes": { label: "Point Through Three Planes", slots: [slot("a", "plane"), slot("b", "plane"), slot("c", "plane")], rest: [] },
  "construct.point.center": { label: "Point At Center Of Circle/Sphere/Torus", slots: [slot("of", "centre")], rest: [] },
  "construct.point.edge_plane": { label: "Point At Edge And Plane", slots: [slot("edge", "line"), slot("plane", "plane")], rest: ["other_side"] },
  "construct.point.along_path": { label: "Point Along Path", slots: [slot("path", "path")], rest: ["t", "chain"] },
  "construct.point.average": { label: "Point at Average of Points", slots: [{ key: "points", need: "point", list: true }], rest: [] },
  "construct.plane.midplane": { label: "Midplane", slots: [slot("a", "plane"), slot("b", "plane")], rest: [] },
  "construct.plane.two_edges": { label: "Plane Through Two Edges", slots: [slot("a", "line"), slot("b", "line")], rest: [] },
  "construct.plane.axis_point": { label: "Plane Through Axis And Point", slots: [slot("axis", "line"), slot("point", "point")], rest: [] },
  "construct.plane.three_points": { label: "Plane Through Three Points", slots: [slot("a", "point"), slot("b", "point"), slot("c", "point")], rest: [] },
  "construct.plane.tangent": { label: "Tangent Plane", slots: [slot("face", "face"), maybe("reference", "plane"), maybe("point", "point")], rest: ["at", "angle"] },
  "construct.plane.along_path": { label: "Plane Along Path", slots: [slot("path", "path")], rest: ["t", "chain", "orientation"] },
  "construct.plane.perpendicular": { label: "Perpendicular Plane", slots: [slot("plane", "plane"), slot("line", "line")], rest: [] },
  "construct.plane.square_to_line": { label: "Plane Through Point, Square To Line", slots: [slot("line", "line"), slot("point", "point")], rest: [] },
} as const satisfies Readonly<Record<string, { label: string; slots: readonly Slot[]; rest: readonly string[] }>>;

export type DatumCommand = keyof typeof DATUMS;
export const DATUM_COMMANDS = Object.keys(DATUMS) as readonly DatumCommand[];
export const isDatumCommand = (command: string): command is DatumCommand => Object.hasOwn(DATUMS, command);

/** What a construction command makes, or null for any other command: all of construct.plane.*, .axis.* and .point.*. */
export function datumKind(command: string): DatumKind | null {
  if (command === "construct.plane.offset" || command === "construct.plane.at_angle") return "plane";
  return isDatumCommand(command) ? (command.split(".")[1] as DatumKind) : null;
}

/** Whether a command makes a construction plane, axis or point. */
export const isConstructCommand = (command: string): boolean => datumKind(command) !== null;

/** The references a command takes, in the order its dialog asks for them. */
export const slotsOf = (id: DatumCommand): readonly Slot[] => DATUMS[id].slots;

/** The keys each command takes. */
export const DATUM_KEYS = Object.fromEntries(
  DATUM_COMMANDS.map((id) => [id, [...slotsOf(id).map((s) => s.key), ...DATUMS[id].rest, ...(datumKind(id) === "point" ? [] : ["reverse"]), "name"]]),
) as unknown as Readonly<Record<DatumCommand, readonly string[]>>;

/** The most points an average takes. */
export const MAX_AVERAGE = 1000;

/** A reference of a construction command. A `plane`, `axis` or `point` names a construction step by its id as recorded; a
 *  call may give its name. */
export type GeoRef =
  | { readonly kind: "face" | "edge" | "vertex"; readonly ref: EntityRef }
  | { readonly kind: "fixed"; readonly at: Vec3 }
  | { readonly kind: "origin"; readonly plane: "XY" | "XZ" | "YZ" }
  | { readonly kind: "free"; readonly origin: Vec3; readonly normal: Vec3 }
  | { readonly kind: "world"; readonly axis: "X" | "Y" | "Z" }
  | { readonly kind: "plane" | "axis" | "point"; readonly step: string }
  | { readonly kind: "sketchPlane"; readonly sketch: string }
  | { readonly kind: "sketchPoint"; readonly sketch: string; readonly point: string }
  | { readonly kind: "sketchCurve"; readonly sketch: string; readonly curve: string };

export const GEO_WORDS =
  "{face: {step, role}}, {edge: {step, role}}, {vertex: {step, role}}, {point: [x, y, z]}, {plane: XY, XZ, YZ, a construction plane's step id or name, or {origin, normal}}, {axis: X, Y, Z or a construction axis's step id or name}, {construct_point: a construction point's step id or name}, {sketch, point} or {sketch, curve}";

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const keysOf = (o: Record<string, unknown>) => Object.keys(o).sort().join(",");

function parsePlaneName(v: unknown): GeoRef | null {
  if (v === "XY" || v === "XZ" || v === "YZ") return { kind: "origin", plane: v };
  if (isText(v)) return { kind: "plane", step: v };
  if (!isObject(v) || keysOf(v) !== "normal,origin" || !isVec3(v["origin"]) || !isVec3(v["normal"])) return null;
  const length = Math.hypot(...v["normal"]);
  return length > 1e-12 && Number.isFinite(length) ? { kind: "free", origin: [...v["origin"]], normal: [...v["normal"]] } : null;
}

/** A reference as a call or a step gives it; null when it is none. A bare name is a plane's. */
export function parseGeoRef(v: unknown): GeoRef | null {
  if (typeof v === "string") return parsePlaneName(v);
  if (!isObject(v)) return null;
  switch (keysOf(v)) {
    case "face": {
      const ref = parseFaceRef(v["face"]);
      return ref ? { kind: "face", ref } : null;
    }
    case "edge": return isEdgeRef(v["edge"]) ? { kind: "edge", ref: v["edge"] } : null;
    case "vertex": return isEdgeRef(v["vertex"]) ? { kind: "vertex", ref: v["vertex"] } : null;
    case "point": return isVec3(v["point"]) ? { kind: "fixed", at: [...v["point"]] } : null;
    case "plane": return parsePlaneName(v["plane"]);
    case "axis": return v["axis"] === "X" || v["axis"] === "Y" || v["axis"] === "Z" ? { kind: "world", axis: v["axis"] } : isText(v["axis"]) ? { kind: "axis", step: v["axis"] } : null;
    case "construct_point": return isText(v["construct_point"]) ? { kind: "point", step: v["construct_point"] } : null;
    case "sketch": return isText(v["sketch"]) ? { kind: "sketchPlane", sketch: v["sketch"] } : null;
    case "point,sketch": return isText(v["sketch"]) && isText(v["point"]) ? { kind: "sketchPoint", sketch: v["sketch"], point: v["point"] } : null;
    case "curve,sketch": return isText(v["sketch"]) && isText(v["curve"]) ? { kind: "sketchCurve", sketch: v["sketch"], curve: v["curve"] } : null;
    default: return null;
  }
}

/** A reference of construct.plane's `refs`: a face may say where on it the pick was (`at`), for the command that touches it
 *  there (Tangent Plane). */
export function pickedRef(v: unknown): { readonly ref: unknown; readonly at?: Vec3 } {
  if (!isObject(v) || keysOf(v) !== "at,face" || !isVec3(v["at"])) return { ref: v };
  return { ref: { face: v["face"] }, at: [...v["at"]] };
}

/** The params that hold references: of the commands above, and of construct.plane.offset and .at_angle, whose `axis` may be
 *  a bare name. */
const REF_KEYS: readonly string[] = [...new Set(["base", "axis", "through", "pivot", ...DATUM_COMMANDS.flatMap((id) => slotsOf(id).map((s) => s.key))])];

/** Every reference a construction step's params hold, with the pointer to the param's value (`/a`, `/points/3`). */
function geoRefs(p: Readonly<Record<string, unknown>>): { readonly at: string; readonly value: unknown; readonly geo: GeoRef }[] {
  const out: { at: string; value: unknown; geo: GeoRef }[] = [];
  const take = (at: string, value: unknown, bareAxis: boolean) => {
    const geo = parseGeoRef(bareAxis && typeof value === "string" ? { axis: value } : value);
    if (geo) out.push({ at, value, geo });
  };
  for (const key of REF_KEYS) {
    const v = p[key];
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x, i) => take(`/${key}/${i}`, x, false));
    else take(`/${key}`, v, key === "axis");
  }
  return out;
}

/** What a reference names; `construct_point` is a construction point (a sketch's points are links.ts's `point`). */
export type ConstructRefKind = "plane" | "axis" | "construct_point" | "face" | "edge" | "vertex";
/** The role each kind's step exposes. */
export const DATUM_ROLE = { plane: PLANE_ROLE, axis: AXIS_ROLE, point: POINT_ROLE } as const;
/** The key an object that names a construction step holds it under. */
const DATUM_KEY = { plane: "plane", axis: "axis", point: "construct_point" } as const;

/** The kind of construction geometry a role names, or null for a role of a body. */
export const datumOfRole = (role: string | undefined): DatumKind | null => (Object.keys(DATUM_ROLE) as DatumKind[]).find((k) => DATUM_ROLE[k] === role) ?? null;

/** The planes, axes, points, faces, edges and corners a construction step's params name: `at` points at the param's value,
 *  `path` at the reference in it, and `bare` says that value is a construction step's id alone. */
export function constructRefList(p: Readonly<Record<string, unknown>>): { readonly at: string; readonly path: string; readonly kind: ConstructRefKind; readonly ref: EntityRef; readonly bare: boolean }[] {
  return geoRefs(p).flatMap(({ at, value, geo }): { at: string; path: string; kind: ConstructRefKind; ref: EntityRef; bare: boolean }[] => {
    if (geo.kind === "face" || geo.kind === "edge" || geo.kind === "vertex") return [{ at, path: `${at}/${geo.kind}`, kind: geo.kind, ref: geo.ref, bare: false }];
    if (geo.kind === "plane" || geo.kind === "axis" || geo.kind === "point") {
      const bare = typeof value === "string";
      return [{ at, path: bare ? at : `${at}/${DATUM_KEY[geo.kind]}`, kind: geo.kind === "point" ? "construct_point" : geo.kind, ref: { step: geo.step, role: DATUM_ROLE[geo.kind] }, bare }];
    }
    return [];
  });
}

/** The sketches a construction step's params name (step ids as recorded), with the point or curve of each. */
export function constructSketchList(p: Readonly<Record<string, unknown>>): { readonly at: string; readonly path: string; readonly sketch: string; readonly point?: string; readonly curve?: string }[] {
  return geoRefs(p).flatMap(({ at, geo }) =>
    geo.kind === "sketchPlane" || geo.kind === "sketchPoint" || geo.kind === "sketchCurve"
      ? [{ at, path: `${at}/sketch`, sketch: geo.sketch, ...(geo.kind === "sketchPoint" ? { point: geo.point } : geo.kind === "sketchCurve" ? { curve: geo.curve } : {}) }]
      : [],
  );
}

/** `p` with the value at `pointer` (as the lists above give it) set, copied where it changes. */
export function withRefAt(p: Readonly<Record<string, unknown>>, pointer: string, value: unknown): Record<string, unknown> {
  const set = (v: unknown, path: readonly string[]): unknown => {
    if (!path.length) return value;
    const [k, ...rest] = path as [string, ...string[]];
    if (Array.isArray(v)) return v.map((x, i) => (String(i) === k ? set(x, rest) : x));
    const o = v as Record<string, unknown>;
    return { ...o, [k]: set(o[k], rest) };
  };
  return set(p, pointer.split("/").slice(1)) as Record<string, unknown>;
}

/** The value a param holds to name `to`: construction geometry by its step id (`bare`: alone), or a flat face. */
export function refValue(to: EntityRef, bare: boolean): unknown {
  const kind = datumOfRole(to.role);
  return !kind ? { face: to } : bare ? to.step : { [DATUM_KEY[kind]]: to.step };
}

type Camel<S extends string> = S extends `${infer A}_${infer B}` ? `${A}${Capitalize<Camel<B>>}` : S;
/** The method of `ops.construct` a command is, as the catalogue names it: `construct.axis.two_points` is `axisTwoPoints`. */
type MethodOf<Id extends string> = Id extends `construct.${infer K}.${infer Way}` ? `${K}${Capitalize<Camel<Way>>}` : Id extends `construct.${infer K}` ? K : never;
/** The methods of `ops.construct` for the commands of this file, each `call` with its command. */
export type ConstructMethods<F> = { readonly [Id in DatumCommand | AutoCommand as MethodOf<Id>]: F };
export function constructMethods<F>(call: (id: DatumCommand | AutoCommand) => F): ConstructMethods<F> {
  const name = (id: string) => id.slice("construct.".length).replace(/[._](\w)/g, (_, c: string) => c.toUpperCase());
  return Object.fromEntries([...DATUM_COMMANDS, ...AUTO_COMMANDS].map((id) => [name(id), call(id)])) as unknown as ConstructMethods<F>;
}

/** What is wrong with a construction command's params, by the checks that need no document: [pointer, expected, got]. */
export function datumParamsError(id: DatumCommand, p: Readonly<Record<string, unknown>>, range: number): [string, string, unknown] | null {
  const name = p["name"] === undefined ? null : datumNameError(datumKind(id)!, p["name"]);
  if (name) return ["/name", name, p["name"]];
  const one = (at: string, v: unknown): [string, string, unknown] | null => {
    const geo = parseGeoRef(v);
    if (!geo) return [at, `a reference: ${GEO_WORDS}`, v];
    const place = geo.kind === "fixed" ? geo.at : geo.kind === "free" ? geo.origin : null;
    return place?.some((x) => Math.abs(x) > range) ? [at, `a reference whose coordinates are within ±${range} mm`, v] : null;
  };
  for (const s of slotsOf(id)) {
    const v = p[s.key];
    if (v === undefined && s.optional) continue;
    // A bare text names a plane, which is no line.
    if (s.need === "line" && typeof v === "string") return [`/${s.key}`, "an edge, line or axis: {axis: X, Y, Z, or a construction axis by its step id or name}, {edge: {step, role}}, {face: {step, role}} or {sketch, curve}", v];
    if (!s.list) {
      const bad = one(`/${s.key}`, v);
      if (bad) return bad;
      continue;
    }
    if (!Array.isArray(v) || v.length < 2) return [`/${s.key}`, "two or more points", v];
    if (v.length > MAX_AVERAGE) return [`/${s.key}`, `at most ${MAX_AVERAGE} points`, v.length];
    for (const [i, x] of v.entries()) {
      const bad = one(`/${s.key}/${i}`, x);
      if (bad) return bad;
    }
  }
  for (const key of ["reverse", "chain", "other_side"]) if (p[key] !== undefined && typeof p[key] !== "boolean") return [`/${key}`, "true or false", p[key]];
  if (p["t"] !== undefined && !(typeof p["t"] === "number" && Number.isFinite(p["t"]))) return ["/t", "how far along the path, 0 (its start) to 1 (its end), or an expression that comes to it", p["t"]];
  if (p["orientation"] !== undefined && p["orientation"] !== "across" && p["orientation"] !== "along") return ["/orientation", "across (square to the path) or along (the plane holds the path's direction)", p["orientation"]];
  if (id === "construct.plane.tangent") {
    if (p["at"] !== undefined && !(isVec3(p["at"]) && p["at"].every((x) => Math.abs(x) <= range))) return ["/at", "a point [x, y, z] in mm: where the plane touches the face", p["at"]];
    if (p["angle"] !== undefined && !(typeof p["angle"] === "number" && Number.isFinite(p["angle"]))) return ["/angle", "degrees about the face's axis, or an expression that comes to them", p["angle"]];
    if (p["reference"] !== undefined && p["point"] !== undefined) return ["/point", "absent with `reference`: `point` (At point) places the plane where it touches and `reference` (Reference plane) turns it: give one or the other", p["point"]];
    if (p["angle"] !== undefined && p["reference"] === undefined) return ["/angle", "absent without `reference`: `angle` turns the plane from a `reference`: give one", p["angle"]];
  }
  return null;
}

/** The names that mean an origin plane or axis (upstream origin_plane_alias), in capitals. */
const RESERVED: Readonly<Record<DatumKind, Readonly<Record<string, string>>>> = {
  plane: { XY: "origin plane (XY)", XZ: "origin plane (XZ)", YZ: "origin plane (YZ)", TOP: "origin plane (XY)", FRONT: "origin plane (XZ)", RIGHT: "origin plane (YZ)" },
  axis: { X: "axis of the origin (X)", Y: "axis of the origin (Y)", Z: "axis of the origin (Z)" },
  point: {},
};

/** Why `name` is no name for a construction plane, axis or point, or null. Upstream lets an axis be called X; here an axis
 *  can be named by its name, so X, Y and Z are kept for the origin's. */
export function datumNameError(kind: DatumKind, name: unknown): string | null {
  if (typeof name !== "string" || !name.trim() || name.length > 200) return "a non-empty string of at most 200 characters";
  if (name !== name.trim()) return "a name without spaces around it";
  const taken = Object.hasOwn(RESERVED[kind], name.toUpperCase()) ? RESERVED[kind][name.toUpperCase()] : undefined;
  return taken ? `another name: ${name} is reserved for an ${taken}` : null;
}

/** What a tool's default names start with: Plane1, Axis1, Point1. */
export const DATUM_LABEL: Readonly<Record<DatumKind, string>> = { plane: "Plane", axis: "Axis", point: "Point" };

/** A construction axis as replay leaves it, in its component's own coordinates. */
export interface AxisState {
  readonly stepId: string;
  readonly name: string;
  /** Owning component (`"root"` or a component's stepId); component.move_features changes it. */
  component: string;
  readonly origin: Vec3;
  /** Unit length. */
  readonly dir: Vec3;
}

/** A construction point as replay leaves it, in its component's own coordinates. */
export interface PointState {
  readonly stepId: string;
  readonly name: string;
  component: string;
  readonly at: Vec3;
}

/** A plane a reference gives, with points round the flat face it is or was measured from (PlaneState.outline). */
export interface FoundPlane {
  readonly frame: Frame;
  readonly outline: readonly Vec3[] | null;
}

/** A face as the commands read it, in the coordinates of the step's component. */
export interface FoundFace {
  /** The face's plane with its origin at the face's middle; null for a curved face. */
  readonly plane: FoundPlane | null;
  readonly surface: RoundSurface | null;
  /** A point inside the face. */
  readonly inside: Vec3;
  /** How far off the face a point still counts as on it. */
  readonly reach: number;
  /** The face's own nearest point to `p`, and which way it faces there, out of the body. */
  readonly nearest: (p: Vec3) => { readonly at: Vec3; readonly normal: Vec3 } | null;
  /** `nearest` of each other face joined smoothly to it; null when the body has too many faces to walk. */
  readonly joined: () => readonly ((p: Vec3) => { readonly at: Vec3; readonly normal: Vec3 } | null)[] | null;
}

/** An edge as the commands read it, in the coordinates of the step's component. */
export interface FoundEdge {
  readonly curve: EdgeCurve;
  readonly pieces: () => readonly SpacePiece[];
  /** Every edge of the smooth chain it is in, in order and each the way the chain runs. */
  readonly chain: () => readonly (readonly SpacePiece[])[] | "branches";
  /** Which way the two faces beside the edge (or the edge of its chain) that passes `p` face there. */
  readonly walls: (p: Vec3, chain: boolean) => readonly Vec3[];
}

/** A sketch as replay left it, its frame seen from the step's component; `place` is where its component puts its 3D curves
 *  (null when they are in the same coordinates already). */
export interface FoundSketch {
  readonly frame: Frame;
  readonly model: SketchModel;
  readonly place: Frame | null;
}

/** What replay finds for the references of a step. Each stops the step (throws) when the reference gives nothing. */
export interface DatumSource {
  /** The component's own frame: where its origin planes, its axes and fixed points are. */
  readonly own: Frame;
  face(ref: EntityRef): FoundFace;
  edge(ref: EntityRef): FoundEdge;
  vertex(ref: EntityRef): Vec3;
  plane(ref: EntityRef): FoundPlane;
  axis(ref: EntityRef): Line3;
  point(ref: EntityRef): Vec3;
  sketch(id: string): FoundSketch;
}

/** Why a construction step makes nothing, in upstream's words. */
export class DatumError extends Error {}
const bad = (why: string): never => {
  throw new DatumError(why);
};

/** `f`, whose refusal of a given kind reads in the words of what was asked. */
function asked<T>(words: Partial<Record<DatumFailure, string>>, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof DatumRefusal) return bad(words[e.why] ?? e.message);
    throw e;
  }
}

/** The exact surface of a face, where it is one of the kinds a plane touches by a closed form; null for any other. */
export function roundSurface(s: FaceSurface | undefined): RoundSurface | null {
  if (!s) return null;
  if (s.kind === "plane") return { kind: "plane", origin: s.origin, normal: unit(s.normal) };
  if (s.kind === "cylinder") return { kind: "cylinder", origin: s.origin, axis: unit(s.axis), radius: s.radius };
  const [a, b] = s.marks, [r, q] = s.sizes;
  if (/sphere/i.test(s.type) && a && r! > 0) return { kind: "sphere", center: a, radius: r! };
  if (!a || !b || r === undefined || q === undefined) return null;
  const run = sub(b, a), h = Math.hypot(...run);
  if (!(h > 0)) return null;
  if (/cone/i.test(s.type)) {
    // Two of its circles, the second one's radius negative where it lies past the apex: the axis runs from the apex to where
    // the cone opens.
    const wider = q - r;
    if (!(Math.abs(wider) > 0)) return null;
    return { kind: "cone", apex: sub(a, scale(run, r / wider)), axis: scale(run, Math.sign(wider) / h), halfAngle: Math.atan(Math.abs(wider) / h) };
  }
  if (/torus/i.test(s.type)) {
    // Its circles where the tube is at 0 and at 1 radian.
    const minor = h / Math.sin(1), major = r - minor;
    // A tube wider than its ring (a turned barrel's side) is read as no torus (upstream is_lemon).
    return major > minor ? { kind: "torus", center: a, axis: scale(run, 1 / h), major, minor } : null;
  }
  return null;
}

/** The axis of a cylinder, cone or torus face; null for any other. */
export function roundAxis(s: FaceSurface | undefined): Line3 | null {
  const round = roundSurface(s);
  return round && round.kind !== "plane" && round.kind !== "sphere" ? surfaceAxis(round) : null;
}

type Place = (v: Vec3) => Vec3;
/** A surface, or an edge's curve, where a rigid placement puts it. */
export function placedSurface(s: RoundSurface, point: Place, dir: Place): RoundSurface {
  switch (s.kind) {
    case "plane": return { ...s, origin: point(s.origin), normal: dir(s.normal) };
    case "cylinder": return { ...s, origin: point(s.origin), axis: dir(s.axis) };
    case "cone": return { ...s, apex: point(s.apex), axis: dir(s.axis) };
    case "sphere": return { ...s, center: point(s.center) };
    case "torus": return { ...s, center: point(s.center), axis: dir(s.axis) };
  }
}
export function placedCurve(c: EdgeCurve, point: Place, dir: Place): EdgeCurve {
  switch (c.kind) {
    case "line": return { ...c, a: point(c.a), b: point(c.b) };
    case "circle": return { ...c, center: point(c.center), normal: dir(c.normal) };
    case "arc": return { ...c, center: point(c.center), normal: dir(c.normal), a: point(c.a), b: point(c.b), mid: point(c.mid) };
    case "other": return { ...c, points: c.points.map(point) };
  }
}

const WORLD: Readonly<Record<"X" | "Y" | "Z", Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const parsed = (v: unknown): GeoRef => parseGeoRef(v) ?? bad(`a reference must be ${GEO_WORDS}`);

/** A reference as a plane, with the outline of the flat face it is. */
function planeOf(src: DatumSource, g: GeoRef): FoundPlane {
  if (g.kind === "origin") return { frame: composeFrame(src.own, NAMED_FRAMES[g.plane]!), outline: null };
  if (g.kind === "free") return { frame: composeFrame(src.own, planeFromNormal(g.origin, g.normal)), outline: null };
  if (g.kind === "plane") return src.plane({ step: g.step, role: PLANE_ROLE });
  if (g.kind === "face") return src.face(g.ref).plane ?? bad("the face is not planar");
  if (g.kind === "sketchPlane") return { frame: src.sketch(g.sketch).frame, outline: null };
  return bad("pick a plane or planar face");
}

/** The pieces of a sketch's curve, 2D or 3D, in the step's coordinates. */
function curvePiecesOf(s: FoundSketch, curve: string): readonly SpacePiece[] {
  const curves = pathCurves(s.model, s.frame, s.place, [curve]);
  return typeof curves === "string" ? bad(curves) : curves[0]!.pieces;
}

function sketchLine(s: FoundSketch, curve: string): Line3 {
  const wire = wireById(s.model, curve);
  const c = s.model.curves.find((x) => x.id === curve);
  if (!wire && !c) return bad(`unknown sketch line \`${curve}\``);
  if (wire ? !isLineWire(wire) : c!.type !== "line") return bad(`\`${curve}\` is not a line`);
  let ends: readonly [Vec3, Vec3];
  if (c?.type === "line") ends = lineEnds(s.model, c).map((p) => toWorld(s.frame, p)) as unknown as readonly [Vec3, Vec3];
  else {
    const line = curvePiecesOf(s, curve)[0];
    ends = line?.kind === "line" ? [line.from, line.to] : bad(`\`${curve}\` has no length`);
  }
  return dist3(...ends) > 1e-9 ? { origin: ends[0], dir: unit(sub(ends[1], ends[0])) } : bad(`\`${curve}\` has no length`);
}

/** A reference as a line, the way it runs: an edge, a round face's axis, a sketch line or an axis. */
function lineOf(src: DatumSource, g: GeoRef): Line3 {
  if (g.kind === "world") return { origin: src.own.origin, dir: unit(frameDir(src.own, WORLD[g.axis])) };
  if (g.kind === "axis") return src.axis({ step: g.step, role: AXIS_ROLE });
  if (g.kind === "edge") {
    const c = src.edge(g.ref).curve;
    if (c.kind === "line") return { origin: c.a, dir: unit(sub(c.b, c.a)) };
    return c.kind === "other" ? bad("the edge is neither straight nor circular") : { origin: c.center, dir: unit(c.normal) };
  }
  if (g.kind === "face") {
    const s = src.face(g.ref).surface;
    return s ? asked({ "no axis": "the face is not a cylinder, cone or torus" }, () => surfaceAxis(s)) : bad("the face is not a cylinder, cone or torus");
  }
  if (g.kind === "sketchCurve") return sketchLine(src.sketch(g.sketch), g.curve);
  return bad("pick an edge, line or axis");
}

/** The centre of a round edge, sketch curve or face. */
function centreOf(src: DatumSource, g: GeoRef): Vec3 {
  if (g.kind === "edge") {
    const c = src.edge(g.ref).curve;
    return c.kind === "circle" || c.kind === "arc" ? c.center : bad("the edge is not circular");
  }
  if (g.kind === "face") {
    const s = src.face(g.ref).surface;
    return s ? asked({ "no centre": "the face is not a sphere or torus" }, () => surfaceCentre(s)) : bad("the face is not a sphere or torus");
  }
  if (g.kind === "sketchCurve") return circleOf(curvePiecesOf(src.sketch(g.sketch), g.curve))?.origin ?? bad(`sketch curve \`${g.curve}\` is not a circle or arc`);
  return bad("pick a circular edge, a sphere or a torus");
}

/** A reference as a point: a corner, a point of a sketch, a construction point, a fixed point, or a round thing's centre. */
export function pointOf(src: DatumSource, g: GeoRef): Vec3 {
  if (g.kind === "fixed") return framePoint(src.own, g.at);
  if (g.kind === "vertex") return src.vertex(g.ref);
  if (g.kind === "point") return src.point({ step: g.step, role: POINT_ROLE });
  if (g.kind === "sketchPoint") {
    const s = src.sketch(g.sketch), id = resolvePoint(s.model, g.point);
    return id === null ? bad(`unknown sketch point \`${g.point}\``) : toWorld(s.frame, pointById(s.model, id).pos);
  }
  if (g.kind === "edge" || g.kind === "face" || g.kind === "sketchCurve") return centreOf(src, g);
  return bad("pick a point, vertex or sketch point");
}

/** The curves a tangent chain from `curve` may take: the sketch's of the same line type (drawn or construction), and with
 *  drawn ones its 3D curves (upstream sketch_chain_ids). */
function chainCandidates(m: SketchModel, curve: string): string[] {
  const picked = m.curves.find((c) => c.id === curve);
  const construction = picked?.construction ?? false;
  return [...m.curves.filter((c) => c.construction === construction).map((c) => c.id), ...(construction ? [] : wiresOf(m).map((w) => w.id))];
}

function sketchChain(s: FoundSketch, curve: string): readonly (readonly SpacePiece[])[] {
  const read = chainCandidates(s.model, curve).flatMap((id) => {
    // The picked curve's own error is the path's; another curve that cannot be read is no part of the chain.
    if (id === curve) return [{ id, pieces: curvePiecesOf(s, id) }];
    const c = pathCurves(s.model, s.frame, s.place, [id]);
    return typeof c === "string" || !c[0]!.pieces.length ? [] : [{ id, pieces: c[0]!.pieces }];
  });
  const at = read.findIndex((r) => r.id === curve);
  if (at < 0) return [curvePiecesOf(s, curve)];
  const order = tangentChain(read.map((r) => endsOf(r.pieces)), at);
  if (order === "branches") return bad("the tangent chain branches at a point, so it has no one way round: turn Tangent chain off or pick a curve of a chain that doesn't branch");
  return order.map(({ k, reversed }) => (reversed ? reversePieces(read[k]!.pieces) : read[k]!.pieces));
}

/** A path a point or plane is placed along, and which way the faces beside it face. */
function pathOf(src: DatumSource, g: GeoRef, chain: boolean): { readonly path: MeasuredPath; readonly walls: (p: Vec3) => readonly Vec3[] } {
  const measured = (parts: readonly (readonly SpacePiece[])[]) => {
    const path = new MeasuredPath(parts.flat());
    return path.length > 0 ? path : bad("the path has no length");
  };
  if (g.kind === "edge") {
    const edge = src.edge(g.ref);
    const parts = chain ? edge.chain() : [edge.pieces()];
    if (parts === "branches") return bad("the tangent chain branches at a vertex, so it has no one way round: turn Tangent chain off or pick an edge of a chain that doesn't branch");
    return { path: measured(parts), walls: (p) => edge.walls(p, chain) };
  }
  if (g.kind === "sketchCurve") {
    const s = src.sketch(g.sketch);
    return { path: measured(chain ? sketchChain(s, g.curve) : [curvePiecesOf(s, g.curve)]), walls: () => [] };
  }
  return bad("pick an edge or sketch curve as the path");
}

/** `t` of a step on a path: 0 to 1, a half unless it is given. */
function positionOf(p: Readonly<Record<string, unknown>>): number {
  const t = p["t"] === undefined ? 0.5 : Number(p["t"]);
  return t >= 0 && t <= 1 ? t : bad(`t is ${t}: a point along a path is 0 (its start) to 1 (its end) of the way along it`);
}

/** The axis a construct.axis.* step comes to. */
export function resolveAxis(id: DatumCommand, p: Readonly<Record<string, unknown>>, src: DatumSource): Line3 {
  const at = (key: string) => parsed(p[key]);
  const made = ((): Line3 => {
    switch (id) {
      case "construct.axis.through_cylinder": return lineOf(src, at("face"));
      case "construct.axis.edge": {
        const g = at("edge");
        if (g.kind === "edge" && src.edge(g.ref).curve.kind !== "line") return bad("the edge is not straight");
        return lineOf(src, g);
      }
      case "construct.axis.normal_to_face": {
        const g = at("face");
        let s: RoundSurface | null;
        if (g.kind === "face") s = src.face(g.ref).surface ?? bad("the face's surface is not a plane, cylinder, cone, sphere or torus");
        else if (g.kind === "plane" || g.kind === "origin" || g.kind === "free") {
          const { origin, normal } = planeOf(src, g).frame;
          s = { kind: "plane", origin, normal };
        } else s = bad("pick a face");
        const q = pointOf(src, at("point"));
        const foot = asked({ "point on axis": "the point is on the face's axis" }, () => footAndNormal(s!, q));
        return { origin: foot.at, dir: foot.normal };
      }
      case "construct.axis.two_planes": {
        const [a, b] = [planeOf(src, at("a")).frame, planeOf(src, at("b")).frame];
        return asked({ "parallel planes": "the planes are parallel" }, () => planesMeet(a, b));
      }
      case "construct.axis.two_points": {
        const [a, b] = [pointOf(src, at("a")), pointOf(src, at("b"))];
        return asked({ "coincident points": "the two points coincide" }, () => lineThroughPoints(a, b));
      }
      default: return bad(`${id} makes no axis`);
    }
  })();
  return p["reverse"] === true ? reversedLine(made) : made;
}

/** Where an edge or curve crosses or touches a plane. A line, or a round edge whose axis meets the plane, gives the one
 *  point where the line or axis does; any other curve, and a round edge whose axis is parallel to the plane, its own. */
function edgePlanePoints(src: DatumSource, g: GeoRef, frame: Frame): readonly Vec3[] {
  let line: Line3 | null = null;
  let refused: unknown;
  try {
    line = lineOf(src, g);
  } catch (e) {
    if (!(e instanceof DatumError)) throw e;
    refused = e;
  }
  const edge = g.kind === "edge" ? src.edge(g.ref) : null;
  const round = edge?.curve.kind === "circle" || edge?.curve.kind === "arc";
  if (line) {
    try {
      return [lineMeetsPlane(line, frame)];
    } catch (e) {
      if (!(e instanceof DatumRefusal)) throw e;
      if (!(round && e.why === "line parallel to plane")) return bad(e.why === "line parallel to plane" ? "the edge is parallel to the plane" : e.message);
    }
  }
  if (!edge && g.kind !== "sketchCurve") throw refused;
  const pieces = edge ? edge.pieces() : curvePiecesOf(src.sketch((g as { sketch: string }).sketch), (g as { curve: string }).curve);
  const points = planeCrossings(pieces, frame);
  if (!points) return bad("the curve lies in the plane, or part of it does");
  const axis = line ?? circleOf(pieces);
  return axis ? inCircleOrder(points, axis, frame) : points;
}

/** The point a construct.point.* step comes to, and whether the other of two crossings was there to take. */
export function resolvePointAt(id: DatumCommand, p: Readonly<Record<string, unknown>>, src: DatumSource): { readonly at: Vec3; readonly otherSide?: true } {
  const at = (key: string) => parsed(p[key]);
  switch (id) {
    case "construct.point.vertex": return { at: pointOf(src, at("point")) };
    case "construct.point.center": return { at: centreOf(src, at("of")) };
    case "construct.point.two_edges": {
      const [a, b] = [lineOf(src, at("a")), lineOf(src, at("b"))];
      return { at: asked({ "parallel lines": "the edges are parallel" }, () => linesClosest(a, b).at) };
    }
    case "construct.point.three_planes": {
      const [a, b, c] = [planeOf(src, at("a")).frame, planeOf(src, at("b")).frame, planeOf(src, at("c")).frame];
      return { at: asked({ "parallel planes": "two of the planes are parallel", "parallel lines": "the planes don't meet in a point" }, () => threePlanes(a, b, c)) };
    }
    case "construct.point.edge_plane": {
      const found = edgePlanePoints(src, at("edge"), planeOf(src, at("plane")).frame);
      if (!found.length) return bad("the curve does not cross the plane");
      if (found.length > 2) return bad("the curve crosses the plane more than twice");
      return found.length === 2 ? { at: found[p["other_side"] === true ? 1 : 0]!, otherSide: true } : { at: found[0]! };
    }
    case "construct.point.along_path": {
      const t = positionOf(p);
      return { at: pathOf(src, at("path"), p["chain"] === true).path.at(t).at };
    }
    case "construct.point.average": return { at: centroid((p["points"] as unknown[]).map((v) => pointOf(src, parsed(v)))) };
    default: return bad(`${id} makes no point`);
  }
}

const outlineOf = (...planes: readonly FoundPlane[]): readonly Vec3[] | null => {
  const all = planes.flatMap((x) => x.outline ?? []);
  return all.length ? all : null;
};

function tangentPlane(p: Readonly<Record<string, unknown>>, src: DatumSource): FoundPlane {
  const g = parsed(p["face"]);
  if (g.kind !== "face" && g.kind !== "plane" && g.kind !== "origin" && g.kind !== "free") return bad("pick a face");
  if (p["point"] !== undefined) {
    if (g.kind !== "face") return bad("the plane touches a body's face where the point is: pick a face");
    return { frame: tangentAtPoint(src.face(g.ref), pointOf(src, parsed(p["point"]))), outline: null };
  }
  // A plane has no place of its own to touch it at, as a face has.
  if (g.kind !== "face" && p["at"] === undefined) return bad("`at` is required: where the plane touches the face");
  const face = g.kind === "face" ? src.face(g.ref) : null;
  const flat = face ? null : planeOf(src, g);
  const at = isVec3(p["at"]) ? framePoint(src.own, p["at"]) : (face?.inside ?? flat!.frame.origin);
  const s = face ? face.surface : ({ kind: "plane", origin: flat!.frame.origin, normal: flat!.frame.normal } as const);
  const outline = face?.plane?.outline ?? flat?.outline ?? null;
  if (!s) {
    if (p["reference"] !== undefined) {
      return bad("a reference lines the plane up only on a cylinder, cone, sphere or torus: this face has no axis or centre to turn the plane about; leave the reference out and pick where the plane touches");
    }
    const on = face!.nearest(at) ?? bad("the face has no normal at the point nearest the pick");
    return { frame: planeFromNormal(on.at, on.normal), outline };
  }
  const words = {
    "reference along axis": "the reference is square to the face's axis: every plane tangent to the face meets it at a right angle",
    "no axis": "a sphere has no axis to turn the plane about: leave the angle out",
    "point on axis": "the point is on the face's axis",
  };
  const touches = p["reference"] === undefined ? at : asked(words, () => facingPoint(s, at, planeOf(src, parsed(p["reference"])).frame.normal, (Number(p["angle"] ?? 0) * Math.PI) / 180));
  const foot = asked(words, () => footAndNormal(s, touches));
  return { frame: planeFromNormal(foot.at, foot.normal), outline };
}

/** The plane that touches the picked face, or a face joined smoothly to it, where the point `p` is. A point on the picked
 *  face keeps that face; off it, the nearest of the others wins. */
function tangentAtPoint(face: FoundFace, p: Vec3): Frame {
  const on = face.nearest(p) ?? bad("the face has no exact surface to touch");
  // A round face is faced away from its axis or centre, in a hole too, any other out of the material; the faces joined to it
  // keep that side, so the plane does not turn over where a hole's wall meets the round on its rim.
  let inward = false;
  if (face.surface) {
    try {
      inward = dot(footAndNormal(face.surface, on.at).normal, on.normal) < 0.5;
    } catch (e) {
      if (!(e instanceof DatumRefusal)) throw e;
    }
  }
  const touch = (q: { readonly at: Vec3; readonly normal: Vec3 }): Frame => planeFromNormal(q.at, inward ? scale(q.normal, -1) : q.normal);
  if (dist3(on.at, p) <= face.reach) return touch(on);
  const joined = face.joined();
  let best: { away: number; q: { readonly at: Vec3; readonly normal: Vec3 } } | null = null;
  for (const nearest of joined ?? []) {
    const q = nearest(p);
    const away = q ? dist3(q.at, p) : Infinity;
    if (q && away <= face.reach && (!best || away < best.away)) best = { away, q };
  }
  if (best) return touch(best.q);
  return bad(
    joined
      ? "the point is not on the picked face or a face joined smoothly to it, so the plane has no face to touch there: pick the face the point is on, or move the point back onto it"
      : "the point is not on the picked face, and this body has too many faces to read the ones joined to it: pick the face the point is on, or move the point back onto it",
  );
}

/** Two planes' midplane. Parallel planes that are parallel to an origin plane give one in that plane's axes, its origin over
 *  the origin, so a sketch on it keeps its place in the world. */
function midplaneOf(src: DatumSource, a: FoundPlane, b: FoundPlane): FoundPlane {
  const outline = outlineOf(a, b);
  const m = midplane(a.frame, b.frame);
  if (!planesParallel(a.frame, b.frame)) return { frame: m, outline };
  for (const name of ["XY", "YZ", "XZ"]) {
    const world = composeFrame(src.own, NAMED_FRAMES[name]!);
    if (!planesParallel(m, world)) continue;
    const h = dot(sub(m.origin, world.origin), world.normal);
    return { frame: { ...world, origin: [world.origin[0] + world.normal[0] * h, world.origin[1] + world.normal[1] * h, world.origin[2] + world.normal[2] * h] }, outline };
  }
  return { frame: m, outline };
}

/** The plane a construct.plane.* step of the commands above comes to. */
export function resolvePlane(id: DatumCommand, p: Readonly<Record<string, unknown>>, src: DatumSource): FoundPlane {
  const at = (key: string) => parsed(p[key]);
  const made = ((): FoundPlane => {
    switch (id) {
      case "construct.plane.midplane": return midplaneOf(src, planeOf(src, at("a")), planeOf(src, at("b")));
      case "construct.plane.two_edges": {
        const [a, b] = [lineOf(src, at("a")), lineOf(src, at("b"))];
        return { frame: asked({ "not coplanar": "the edges are not in one plane", "collinear points": "the edges are on one line" }, () => planeThroughLines(a, b)), outline: null };
      }
      case "construct.plane.axis_point": {
        const line = lineOf(src, at("axis")), g = at("point");
        const onAxis = "the point is on the axis: pick a point off the axis to define a unique plane. For a plane square to the axis through this point, use Plane Through Point, Square To Line";
        try {
          return { frame: planeThroughLineAndPoint(line, pointOf(src, g)), outline: null };
        } catch (e) {
          // A round edge's centre on the axis: the plane goes through the edge itself, where it starts.
          if (!(e instanceof DatumRefusal) || e.why !== "point on axis") throw e;
          const rim = g.kind === "edge" ? new MeasuredPath(src.edge(g.ref).pieces()).at(0).at : bad(onAxis);
          return { frame: asked({ "point on axis": onAxis }, () => planeThroughLineAndPoint(line, rim)), outline: null };
        }
      }
      case "construct.plane.three_points": {
        const [a, b, c] = [pointOf(src, at("a")), pointOf(src, at("b")), pointOf(src, at("c"))];
        const why = "the three points are on one line";
        return { frame: asked({ "collinear points": why, "coincident points": why }, () => planeThroughPoints(a, b, c)), outline: null };
      }
      case "construct.plane.tangent": return tangentPlane(p, src);
      case "construct.plane.along_path": {
        const t = positionOf(p);
        const { path, walls } = pathOf(src, at("path"), p["chain"] === true);
        const { at: origin, along } = path.at(t);
        if (p["orientation"] !== "along") return { frame: planeFromNormal(origin, along), outline: null };
        return {
          frame: asked({
            "no direction": "a straight path spans no plane for the plane to lie in: pick a curved edge or sketch curve, or a chain of edges",
            "line square to plane": "the path runs square to its own plane here, so no plane lies along it here: pick another position, or Across",
          }, () => planeAlongPath(origin, along, walls(origin), pathDirections((s) => path.at(s).along))),
          outline: null,
        };
      }
      case "construct.plane.perpendicular": {
        const base = planeOf(src, at("plane")), line = lineOf(src, at("line"));
        return { frame: asked({ "line square to plane": "the line is square to the plane: every plane through it is perpendicular; pick a line in or along the plane" }, () => planePerpendicular(base.frame, line)), outline: null };
      }
      case "construct.plane.square_to_line": {
        const line = lineOf(src, at("line"));
        return { frame: planeFromNormal(pointOf(src, at("point")), line.dir), outline: null };
      }
      default: return bad(`${id} makes no plane`);
    }
  })();
  return p["reverse"] === true ? { ...made, frame: reversedPlane(made.frame) } : made;
}

// ---- construct.plane, construct.axis and construct.point: the first command of a family that takes what is given.

export const AUTO_COMMANDS = ["construct.plane", "construct.axis", "construct.point"] as const;
export type AutoCommand = (typeof AUTO_COMMANDS)[number];
export const isAutoCommand = (id: string): id is AutoCommand => (AUTO_COMMANDS as readonly string[]).includes(id);

/** The references a call of these commands gives, in the order its dialog asks for them. */
export function constructionRefs(id: DatumCommand | AutoCommand, p: Readonly<Record<string, unknown>>): readonly unknown[] {
  return (isAutoCommand(id) ? [p["refs"]] : slotsOf(id).map((s) => p[s.key])).flatMap((v) => (v === undefined ? [] : Array.isArray(v) ? (v as unknown[]) : [v]));
}

/** The two plane commands of constructplane.ts as the search places references in them: their params take a plane or an axis
 *  bare. */
const MEASURED: Readonly<Record<string, { label: string; slots: readonly (Slot & { bare?: "plane" | "axis" })[]; keys: readonly string[] }>> = {
  "construct.plane.offset": { label: "Offset Plane", slots: [{ key: "base", need: "plane", bare: "plane" }, { key: "through", need: "point", optional: true }], keys: ["offset", "centred", "reverse", "name"] },
  "construct.plane.at_angle": {
    label: "Plane at Angle",
    slots: [{ key: "base", need: "plane", optional: true, bare: "plane" }, { key: "axis", need: "line", bare: "axis" }, { key: "pivot", need: "point", optional: true }],
    keys: ["angle", "direction_only", "through_axis", "reverse", "name"],
  },
};

/** The commands of a family, in the order they are tried. */
export const methodsOf = (tool: AutoCommand): string[] => [...(tool === "construct.plane" ? Object.keys(MEASURED) : []), ...DATUM_COMMANDS.filter((id) => id.startsWith(`${tool}.`))];
/** The params of a construction command that hold its references. */
export const constructRefKeys = (id: string): readonly string[] => (MEASURED[id]?.slots ?? slotsOf(id as DatumCommand)).map((s) => s.key);
export const methodLabel = (id: string): string => MEASURED[id]?.label ?? DATUMS[id as DatumCommand].label;
export const methodLabels = (tool: AutoCommand): string => methodsOf(tool).map(methodLabel).join(", ");

/** Every way `refs` fill the reference params of a family's commands, each with `other` added: the calls to try, in order. A
 *  command is left out where `other` holds a param it does not take. */
export function methodCalls(tool: AutoCommand, refs: readonly unknown[], other: Readonly<Record<string, unknown>>): { readonly id: string; readonly params: Record<string, unknown> }[] {
  const out: { id: string; params: Record<string, unknown> }[] = [];
  for (const id of methodsOf(tool)) {
    const slots: readonly (Slot & { bare?: "plane" | "axis" })[] = MEASURED[id]?.slots ?? slotsOf(id as DatumCommand);
    const keys = MEASURED[id]?.keys ?? DATUM_KEYS[id as DatumCommand];
    // A list param takes a list, never one reference (upstream's search reads single references only).
    if (slots.some((s) => s.list) || Object.keys(other).some((k) => !keys.includes(k) && !slots.some((s) => s.key === k))) continue;
    const place = (at: readonly number[]): void => {
      if (at.length === refs.length) {
        if (!slots.every((s, i) => s.optional || at.includes(i))) return;
        const params: Record<string, unknown> = { ...other };
        refs.forEach((r, k) => {
          const { key, bare } = slots[at[k]!]!, picked = pickedRef(r), ref = picked.ref;
          params[key] = bare && isObject(ref) && keysOf(ref) === bare ? ref[bare] : ref;
          if (picked.at && id === "construct.plane.tangent" && key === "face") params["at"] ??= picked.at;
        });
        out.push({ id, params });
        return;
      }
      slots.forEach((_, i) => {
        if (!at.includes(i)) place([...at, i]);
      });
    };
    if (refs.length <= slots.length) place([]);
  }
  return out;
}

/** What is wrong with a call of construct.plane, .axis or .point, or null. */
export function autoParamsError(id: AutoCommand, p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const refs = p["refs"];
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 3) return ["/refs", "one to three references, in any order", refs];
  for (const [i, r] of refs.entries()) if (!parseGeoRef(id === "construct.plane" ? pickedRef(r).ref : r)) return [`/refs/${i}`, `a reference: ${GEO_WORDS}`, r];
  if (p["with"] !== undefined && !isObject(p["with"])) return ["/with", "an object of the command's other params: offset, angle, t, name…", p["with"]];
  return null;
}

