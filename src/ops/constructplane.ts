// Construction planes (upstream FeatureKind::ConstructionPlane): construct.plane.offset, a plane at a distance from
// another plane, a flat face or a sketch, or through a point; and construct.plane.at_angle, a plane turned about an axis.
// Here: what the params may be, what they refer to, and the geometry. Replay finds what a plane refers to and calls
// buildPlane (replay.ts constructPlane); cadops.ts checks and records a call.
//
// A plane is one step that keeps references, never the frame it came to: the plane it is measured from (by step id, so a
// rename leaves it alone), the face or edge by `{step, role}`, the sketch by step id. Replay takes the frame afresh each
// time, and a sketch on the plane names the plane's step, so both follow what the plane is measured from. The other
// construct.plane.* commands build the same PlaneState and join PLANE_COMMANDS; an axis or a point (construct.axis.*,
// construct.point.*) is a step of its own that a `through` or an `axis` names by step id in the same way.
//
// Ported from solidcraft at b01cd951 (MIT): crates/engine/src/cmd/features.rs (plane_offset, plane_angle,
// plane_angle_from_line), crates/doc/src/document.rs (resolve_plane_in, angle_axis_plane), solidcore/crates/cad-geom/src/affine.rs (plane_onto_line),
// crates/doc/src/construct.rs (sketch_centre_plane, flat_face_at_edge).

import type { EdgeCurve, Frame, Vec3 } from "../kernel/types.js";
import { PLANE_ROLE, type EntityRef } from "../log/document.js";
import { frameDir, framePoint, toWorld } from "../geom/frame.js";
import { applyDir, applyPoint, placeFrame, type Mat34 } from "../geom/placement.js";
import { add, cross, dot, sub, unit } from "../geom/vec3.js";
import { ellipseCurve } from "../sketch/ellipse.js";
import { lineEnds, pointById, resolvePoint, type SketchCurve, type SketchModel } from "../sketch/model.js";
import { splineCurve } from "../sketch/spline.js";
import { isLineWire, wireById } from "../sketch/wire.js";
import { isEdgeRef } from "./edgeRefs.js";
import { NAMED_FRAMES, parseFaceRef } from "./sketchplane.js";

/** The commands that make a construction plane. */
export const PLANE_COMMANDS: ReadonlySet<string> = new Set(["construct.plane.offset", "construct.plane.at_angle"]);
export type PlaneCommand = "construct.plane.offset" | "construct.plane.at_angle";
export const isPlaneCommand = (command: string): command is PlaneCommand => PLANE_COMMANDS.has(command);

export { PLANE_ROLE };

export const PLANE_KEYS = {
  "construct.plane.offset": ["base", "offset", "through", "centred", "reverse", "name"],
  "construct.plane.at_angle": ["base", "axis", "angle", "direction_only", "pivot", "through_axis", "reverse", "name"],
} as const;

/** The plane a construction plane is measured from. */
export type PlaneBase =
  | { readonly kind: "origin"; readonly plane: "XY" | "XZ" | "YZ" }
  /** Another construction plane: its step id as recorded; a call may give its name. */
  | { readonly kind: "plane"; readonly plane: string }
  | { readonly kind: "face"; readonly ref: EntityRef }
  | { readonly kind: "sketch"; readonly sketch: string };

/** What a plane at an angle turns about. */
export type PlaneAxis =
  | { readonly kind: "world"; readonly axis: "X" | "Y" | "Z" }
  | { readonly kind: "line3"; readonly origin: Vec3; readonly dir: Vec3 }
  | { readonly kind: "sketch"; readonly sketch: string; readonly curve: string }
  | { readonly kind: "edge"; readonly ref: EntityRef }
  | { readonly kind: "face"; readonly ref: EntityRef };

/** A point a plane goes through, or turns about. */
export type PlanePoint = { readonly kind: "vertex"; readonly ref: EntityRef } | { readonly kind: "sketch"; readonly sketch: string; readonly point: string };

/** construct.plane.offset's params. `offset` and at_angle's `angle` take an expression too (exprFields.ts). */
export interface PlaneOffsetParams {
  readonly base: unknown;
  readonly offset?: number | string;
  readonly through?: unknown;
  readonly centred?: boolean;
  /** The plane faces the other way, in the same place (upstream Reverse normal, #32606). */
  readonly reverse?: boolean;
  readonly name?: string;
}

/** construct.plane.at_angle's params. */
export interface PlaneAtAngleParams {
  readonly base?: unknown;
  readonly axis: unknown;
  readonly angle: number | string;
  readonly direction_only?: boolean;
  readonly pivot?: unknown;
  readonly through_axis?: boolean;
  /** The plane faces the other way, in the same place (upstream Reverse normal, #32606). */
  readonly reverse?: boolean;
  readonly name?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
/** A direction's length it can be brought to 1 by: not zero, and not past what a number holds. */
const isLength = (l: number) => l > 1e-12 && Number.isFinite(l);
const keysOf = (o: Record<string, unknown>) => Object.keys(o).sort().join(",");

export function parsePlaneBase(v: unknown): PlaneBase | null {
  if (v === "XY" || v === "XZ" || v === "YZ") return { kind: "origin", plane: v };
  if (isText(v)) return { kind: "plane", plane: v };
  if (!isObject(v)) return null;
  if (keysOf(v) === "sketch" && isText(v["sketch"])) return { kind: "sketch", sketch: v["sketch"] };
  if (keysOf(v) !== "face") return null;
  const ref = parseFaceRef(v["face"]);
  return ref ? { kind: "face", ref } : null;
}

export function parsePlaneAxis(v: unknown): PlaneAxis | null {
  if (v === "X" || v === "Y" || v === "Z") return { kind: "world", axis: v };
  if (!isObject(v)) return null;
  const keys = keysOf(v);
  if (keys === "dir,origin" && isVec3(v["origin"]) && isVec3(v["dir"]) && isLength(Math.hypot(...v["dir"]))) return { kind: "line3", origin: [...v["origin"]], dir: [...v["dir"]] };
  if (keys === "curve,sketch" && isText(v["sketch"]) && isText(v["curve"])) return { kind: "sketch", sketch: v["sketch"], curve: v["curve"] };
  if (keys === "edge" && isEdgeRef(v["edge"])) return { kind: "edge", ref: v["edge"] };
  if (keys === "face") {
    const ref = parseFaceRef(v["face"]);
    return ref ? { kind: "face", ref } : null;
  }
  return null;
}

export function parsePlanePoint(v: unknown): PlanePoint | null {
  if (!isObject(v)) return null;
  // A corner is named as an edge is: {step, role} or {step, index}.
  if (keysOf(v) === "vertex" && isEdgeRef(v["vertex"])) return { kind: "vertex", ref: v["vertex"] };
  if (keysOf(v) === "point,sketch" && isText(v["sketch"]) && isText(v["point"])) return { kind: "sketch", sketch: v["sketch"], point: v["point"] };
  return null;
}

/** The reference a sketch keeps to the construction plane it is on (a `plane` that is no origin plane's name), as a
 *  conflict names it; null for every other plane. */
export function planeRefOf(plane: unknown): EntityRef | null {
  return isText(plane) && !Object.hasOwn(NAMED_FRAMES, plane) ? { step: plane, role: PLANE_ROLE } : null;
}

export type PlaneRefKind = "plane" | "face" | "edge" | "vertex";

/** The planes, faces, edges and corners a construction plane's params name, each with the pointer to it. */
export function planeRefList(p: Readonly<Record<string, unknown>>): { readonly path: string; readonly kind: PlaneRefKind; readonly ref: EntityRef }[] {
  const out: { path: string; kind: PlaneRefKind; ref: EntityRef }[] = [];
  const base = parsePlaneBase(p["base"]);
  if (base?.kind === "plane") out.push({ path: "/base", kind: "plane", ref: { step: base.plane, role: PLANE_ROLE } });
  if (base?.kind === "face") out.push({ path: "/base/face", kind: "face", ref: base.ref });
  const axis = parsePlaneAxis(p["axis"]);
  if (axis?.kind === "edge" || axis?.kind === "face") out.push({ path: `/axis/${axis.kind}`, kind: axis.kind, ref: axis.ref });
  for (const key of ["through", "pivot"]) {
    const point = parsePlanePoint(p[key]);
    if (point?.kind === "vertex") out.push({ path: `/${key}/vertex`, kind: "vertex", ref: point.ref });
  }
  return out;
}

/** The sketches a construction plane's params name (step ids as recorded), each with the pointer to it. */
export function planeSketchList(p: Readonly<Record<string, unknown>>): { readonly path: string; readonly sketch: string }[] {
  const out: { path: string; sketch: string }[] = [];
  const base = parsePlaneBase(p["base"]);
  if (base?.kind === "sketch") out.push({ path: "/base/sketch", sketch: base.sketch });
  const axis = parsePlaneAxis(p["axis"]);
  if (axis?.kind === "sketch") out.push({ path: "/axis/sketch", sketch: axis.sketch });
  for (const key of ["through", "pivot"]) {
    const point = parsePlanePoint(p[key]);
    if (point?.kind === "sketch") out.push({ path: `/${key}/sketch`, sketch: point.sketch });
  }
  return out;
}

const BASE_WORDS = "XY, XZ, YZ, a construction plane by its step id or name, {face: {step, role}} (a flat face)";
const AXIS_WORDS = "X, Y or Z, {origin: [x, y, z], dir: [x, y, z]}, {edge: {step, role}} (a straight or circular edge), {face: {step, role}} (a cylindrical face) or {sketch, curve} (a line of a sketch)";
const POINT_WORDS = "{vertex: {step, role}} (a corner of a body) or {sketch, point} (a point of a sketch)";

/** What is wrong with a plane command's params, by the checks that need no document: [pointer, expected, got]. `range` is
 *  the most a length or coordinate may be, in mm. */
export function planeParamsError(id: PlaneCommand, p: Readonly<Record<string, unknown>>, range: number): [string, string, unknown] | null {
  const flag = (key: string): [string, string, unknown] | null => (p[key] === undefined || typeof p[key] === "boolean" ? null : [`/${key}`, "true or false", p[key]]);
  const point = (key: string): [string, string, unknown] | null => (p[key] === undefined || parsePlanePoint(p[key]) ? null : [`/${key}`, `${POINT_WORDS}; construction points are not ported yet`, p[key]]);
  const base = p["base"] === undefined ? null : parsePlaneBase(p["base"]);
  const name = p["name"] === undefined ? null : planeNameError(p["name"]);
  if (name) return ["/name", name, p["name"]];
  if (id === "construct.plane.offset") {
    if (!base) return ["/base", `${BASE_WORDS} or {sketch: id or name} (the plane a sketch is on)`, p["base"]];
    const bad = point("through") ?? flag("centred") ?? flag("reverse");
    if (bad) return bad;
    if (p["offset"] !== undefined && p["through"] !== undefined) return ["/through", "absent with `offset`: give `offset` or `through`, not both", p["through"]];
    if (p["through"] === undefined && !(typeof p["offset"] === "number" && Number.isFinite(p["offset"]) && Math.abs(p["offset"]) <= range)) {
      return ["/offset", `a distance in mm within ±${range} along the base's normal, or an expression that comes to one (or \`through\`: a point the plane goes through)`, p["offset"]];
    }
    if (p["centred"] !== undefined && base.kind !== "face") return ["/centred", "absent: only a plane from a face has an origin to centre", p["centred"]];
    return null;
  }
  if (p["base"] !== undefined && (!base || base.kind === "sketch")) return ["/base", `${BASE_WORDS}, or absent: the plane goes through the axis`, p["base"]];
  const axis = parsePlaneAxis(p["axis"]);
  if (!axis) return ["/axis", `${AXIS_WORDS}; construction axes are not ported yet`, p["axis"]];
  if (axis.kind === "line3" && axis.origin.some((x) => Math.abs(x) > range)) return ["/axis/origin", `[x, y, z] in mm within ±${range}`, axis.origin];
  if (!(typeof p["angle"] === "number" && Number.isFinite(p["angle"]))) return ["/angle", "degrees about the axis by the right-hand rule, or an expression that comes to them", p["angle"]];
  const bad = flag("direction_only") ?? flag("through_axis") ?? flag("reverse") ?? point("pivot");
  if (bad) return bad;
  const only = p["direction_only"] === true;
  if (!base && axis.kind === "face") return ["/base", `given for this pick, the plane the angle is measured from: ${BASE_WORDS}`, p["base"]];
  if (!base && only) return ["/direction_only", "absent without `base`: give the plane to project the axis onto (without one the plane turns about the axis itself)", true];
  if (p["pivot"] !== undefined && !only) return ["/pivot", "absent: `pivot` needs `direction_only`: true", p["pivot"]];
  if (p["through_axis"] === true && only) return ["/through_axis", "absent with `direction_only`: pick one", true];
  return null;
}

/** The names a construction plane may not take, which mean an origin plane (upstream origin_plane_alias), in capitals. */
const ORIGIN_NAMES: Readonly<Record<string, string>> = { XY: "XY", XZ: "XZ", YZ: "YZ", TOP: "XY", FRONT: "XZ", RIGHT: "YZ" };

/** Why `name` is no name for a construction plane, or null. */
export function planeNameError(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim() || name.length > 200) return "a non-empty string of at most 200 characters";
  if (name !== name.trim()) return "a name without spaces around it";
  const origin = ORIGIN_NAMES[name.toUpperCase()];
  return origin ? `another name: ${name} is reserved for an origin plane (${origin})` : null;
}

/** A rectangle in a plane's own coordinates, `[x0, y0, x1, y1]`. */
export type PlaneExtent = readonly [number, number, number, number];

/** A construction plane as replay leaves it. */
export interface PlaneState {
  readonly stepId: string;
  readonly name: string;
  /** Owning component (`"root"` or a component's stepId); component.move_features changes it. */
  component: string;
  /** In the component's own coordinates. */
  readonly frame: Frame;
  /** Points round the flat face its definition reaches, through the planes it is measured from, in the component's
   *  coordinates: a view draws the plane over that face. Null when it reaches none. */
  readonly outline: readonly Vec3[] | null;
}

export interface PlaneLine {
  readonly origin: Vec3;
  /** Unit length. */
  readonly dir: Vec3;
}

const tidy = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-15 ? 0 : x)) as unknown as Vec3;
const frameOf = (origin: Vec3, x: Vec3, y: Vec3): Frame => {
  // The turns below keep the axes square to rounding: made exact, so a chain of planes does not drift.
  const xDir = unit(x), yDir = unit(sub(y, xDir.map((c) => c * dot(y, xDir)) as unknown as Vec3));
  return { origin: tidy(origin), xDir: tidy(xDir), yDir: tidy(yDir), normal: tidy(cross(xDir, yDir)) };
};

/** `v` turned about the unit direction `k` by the angle of sine `sin` and cosine `cos` (Rodrigues). */
function turned(v: Vec3, k: Vec3, sin: number, cos: number): Vec3 {
  const c = cross(k, v), d = dot(k, v) * (1 - cos);
  return [v[0] * cos + c[0] * sin + k[0] * d, v[1] * cos + c[1] * sin + k[1] * d, v[2] * cos + c[2] * sin + k[2] * d];
}

/** `d` or `-d`, whichever has its largest component (the first of equal ones) positive (upstream
 *  canonical_axis_direction): a model edge or sketch line gives the same axis whichever way it runs. */
export function canonicalDirection(d: Vec3): Vec3 {
  const most = Math.max(...d.map(Math.abs));
  const k = d.findIndex((x) => Math.abs(x) >= most - 1e-9);
  return d[k]! < 0 ? [-d[0] || 0, -d[1] || 0, -d[2] || 0] : d;
}

/** The base plane moved `distance` along its normal. */
export function offsetPlane(base: Frame, distance: number): Frame {
  return { ...base, origin: tidy(add(base.origin, base.normal, distance)) };
}

/** The plane through `p` parallel to `base`, its origin over the base's. */
export function planeThrough(base: Frame, p: Vec3): Frame {
  return offsetPlane(base, dot(sub(p, base.origin), base.normal));
}

/** The base plane turned about a line by `degrees`, by the right-hand rule. */
export function turnPlane(base: Frame, line: PlaneLine, degrees: number): Frame {
  // Whole turns come off first: sin and cos of a large angle in radians lose the digits a remainder keeps.
  const a = ((degrees % 360) * Math.PI) / 180;
  const sin = Math.sin(a), cos = Math.cos(a);
  return frameOf(add(line.origin, turned(sub(base.origin, line.origin), line.dir, sin, cos)), turned(base.xDir, line.dir, sin, cos), turned(base.yDir, line.dir, sin, cos));
}

/** The base plane brought onto a line by the smallest turn that makes it hold the line's direction, then moved along its
 *  new normal (upstream plane_onto_line); null when the line is square to the plane, so no turn is the smallest. */
export function planeOntoLine(base: Frame, line: PlaneLine): Frame | null {
  const n = base.normal;
  const along = add(n, line.dir, -dot(line.dir, n));
  if (!(Math.hypot(...along) > 1e-6)) return null;
  const to = unit(along);
  const k = cross(n, to);
  const sin = Math.hypot(...k);
  const [x, y] = sin > 1e-12 ? [turned(base.xDir, unit(k), sin, dot(n, to)), turned(base.yDir, unit(k), sin, dot(n, to))] : [base.xDir, base.yDir];
  return frameOf(add(base.origin, to, -dot(to, sub(base.origin, line.origin))), x, y);
}

/** What a plane about an axis alone is at 0 degrees (upstream angle_axis_plane): XY brought onto the axis, or XZ where the
 *  axis is upright. */
export function planeOfAxis(line: PlaneLine): Frame {
  // Upstream's XZ here has x along X and y along -Z, the frame NAMED_FRAMES holds.
  return planeOntoLine(NAMED_FRAMES["XY"]!, line) ?? planeOntoLine(NAMED_FRAMES["XZ"]!, line)!;
}

/** The plane through a sketch's line square to the sketch: what a plane about that line alone is at 0 degrees. */
export function planeOfSketchLine(sketch: Frame, line: PlaneLine): Frame {
  return frameOf(line.origin, line.dir, cross(unit(cross(line.dir, sketch.normal)), line.dir));
}

/** The line in `base` a `direction_only` turn is about: the axis's direction laid into the plane, through `pivot` laid
 *  into it (default the plane's origin); null when the axis is square to the plane. */
export function lineInPlane(base: Frame, dir: Vec3, pivot: Vec3 | null): PlaneLine | null {
  const d = add(dir, base.normal, -dot(base.normal, dir));
  if (!(Math.hypot(...d) > 1e-9)) return null;
  return { origin: pivot ? add(pivot, base.normal, -dot(sub(pivot, base.origin), base.normal)) : base.origin, dir: unit(d) };
}

/** Degrees past which a turn in radians is no longer held to a millionth of a millimetre a metre from the axis (upstream
 *  AT_ANGLE_EXACT_LIMIT): the plane still builds, with a warning. */
export const EXACT_ANGLE_DEG = ((1e-6 / 1000 / (1.5 * Number.EPSILON)) * 180) / Math.PI;

/** Points that bound a curve of a sketch, exact for lines, circles and arcs. */
function boundPoints(m: SketchModel, c: SketchCurve): readonly (readonly [number, number])[] {
  if (c.type === "spline") return splineCurve(m, c);
  if (c.type === "ellipse") return ellipseCurve(m, c);
  if (c.type === "line") return lineEnds(m, c);
  const o = pointById(m, c.center).pos;
  if (c.type === "circle") return [[o[0] - c.r, o[1] - c.r], [o[0] + c.r, o[1] + c.r]];
  // The ends, and the quarter points the arc sweeps through, counter-clockwise from its start.
  const s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
  const r = Math.hypot(s[0] - o[0], s[1] - o[1]);
  const turn = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const from = Math.atan2(s[1] - o[1], s[0] - o[0]);
  const sweep = turn(Math.atan2(e[1] - o[1], e[0] - o[0]) - from);
  const quarters = [0, 1, 2, 3].map((k) => (k * Math.PI) / 2).filter((at) => turn(at - from) <= sweep);
  return [s, e, ...quarters.map((at): [number, number] => [o[0] + r * Math.cos(at), o[1] + r * Math.sin(at)])];
}

/** The bounds of a sketch's curves in its own coordinates (upstream Sketch::bounds); null when it has none. */
function sketchExtent(m: SketchModel): PlaneExtent | null {
  const at = m.curves.flatMap((c) => boundPoints(m, c));
  return at.length ? [Math.min(...at.map((p) => p[0])), Math.min(...at.map((p) => p[1])), Math.max(...at.map((p) => p[0])), Math.max(...at.map((p) => p[1]))] : null;
}

/** A sketch as replay left it, in the coordinates of its component. */
interface SketchAt {
  readonly frame: Frame;
  readonly model: SketchModel;
}

/** The axis a line of a sketch gives, or why it gives none: `along` the way it is drawn (true) or against it, and absent
 *  whichever of the two canonicalDirection picks now. The plane made from it records that way (`decided.along_line`), so it
 *  keeps its tilt as the line turns (upstream turning_axis_in, #38500); a step from before reads it from the line on each
 *  replay, and tilts to the other side as the line passes 135°. A 3D line lies in no sketch plane, so it gives none for a
 *  plane about the axis alone (`sketch` absent). */
export function sketchAxis(sketch: SketchAt, curve: string, along?: boolean): (PlaneLine & { readonly sketch?: Frame; readonly along: boolean }) | string {
  const way = (d: Vec3): { dir: Vec3; along: boolean } => {
    const drawn = unit(d), taken = along ?? dot(canonicalDirection(drawn), drawn) > 0;
    return { dir: taken ? drawn : [-drawn[0] || 0, -drawn[1] || 0, -drawn[2] || 0], along: taken };
  };
  const wire = wireById(sketch.model, curve);
  if (wire) {
    if (!isLineWire(wire)) return `\`${curve}\` is not a line`;
    const d = sub(wire.fit[1]!, wire.fit[0]!);
    return Math.hypot(...d) > 1e-9 ? { origin: wire.fit[0]!, ...way(d) } : `\`${curve}\` has no length`;
  }
  const c = sketch.model.curves.find((x) => x.id === curve);
  if (!c) return `unknown sketch line \`${curve}\``;
  if (c.type !== "line") return `\`${curve}\` is not a line`;
  const [a, b] = lineEnds(sketch.model, c).map((p) => toWorld(sketch.frame, p)) as [Vec3, Vec3];
  const d = sub(b, a);
  return Math.hypot(...d) > 1e-9 ? { origin: a, ...way(d), sketch: sketch.frame } : `\`${curve}\` has no length`;
}

/** Where a point of a sketch is (a point id, or `<curve>.start`, `.end`, `.center`), or why there is none. */
export function sketchPointAt(sketch: SketchAt, point: string): Vec3 | string {
  const id = resolvePoint(sketch.model, point);
  return id === null ? `unknown sketch point \`${point}\`` : toWorld(sketch.frame, pointById(sketch.model, id).pos);
}

/** The axis an edge gives: a straight edge's line, a circular one's through its centre along its normal; null for any
 *  other edge. */
export function edgeAxis(c: EdgeCurve): PlaneLine | null {
  if (c.kind === "other") return null;
  return c.kind === "line" ? { origin: c.a, dir: canonicalDirection(unit(sub(c.b, c.a))) } : { origin: c.center, dir: canonicalDirection(unit(c.normal)) };
}

/** Points along a flat face's outline, whose bounds in any plane are the face's to 2% of a round edge's radius (exact
 *  for a circle along the axes of `frame`, the face's own). */
export function outlinePoints(frame: Frame, loop: readonly EdgeCurve[]): Vec3[] {
  const STEP = Math.PI / 8;
  return loop.flatMap((c): readonly Vec3[] => {
    if (c.kind === "line") return [c.a, c.b];
    if (c.kind === "other") return c.points;
    if (c.kind === "circle") return Array.from({ length: 16 }, (_, k) => add(add(c.center, frame.xDir, c.r * Math.cos(k * STEP)), frame.yDir, c.r * Math.sin(k * STEP)));
    const from = sub(c.a, c.center), side = cross(c.normal, from), to = sub(c.b, c.center);
    const sweep = (Math.atan2(dot(to, side), dot(to, from)) + 2 * Math.PI) % (2 * Math.PI);
    return [c.a, ...Array.from({ length: Math.floor(sweep / STEP) }, (_, k) => add(add(c.center, from, Math.cos((k + 1) * STEP)), side, Math.sin((k + 1) * STEP))), c.b];
  });
}

/** A line, point or frame of another component where the placement `m` puts it. */
export const placeLine = <L extends PlaneLine>(m: Mat34 | null, l: L): L => (m ? { ...l, origin: applyPoint(m, l.origin), dir: applyDir(m, l.dir) } : l);

/** A base or axis given in a component's own coordinates, where the component's frame puts it. */
export const lineInFrame = (f: Frame, l: PlaneLine): PlaneLine => ({ origin: framePoint(f, l.origin), dir: unit(frameDir(f, l.dir)) });

/** A plane with its origin moved to `at`, a point of it in its own coordinates. */
export function originAt(frame: Frame, at: readonly [number, number]): Frame {
  return { ...frame, origin: tidy(toWorld(frame, at)) };
}

/** A sketch's plane with its origin at the middle of what is drawn on it (upstream sketch_centre_plane). */
export function sketchCentrePlane(sketch: SketchAt): Frame {
  const e = sketchExtent(sketch.model);
  return e ? originAt(sketch.frame, [(e[0] + e[2]) / 2, (e[1] + e[3]) / 2]) : sketch.frame;
}

/** The plane a construction plane is measured from, with the outline of the flat face it is or reaches (PlaneState). */
export interface MeasuredPlane {
  readonly frame: Frame;
  readonly outline: readonly Vec3[] | null;
}

/** A base of another component where the placement `m` puts it. */
export const placeBase = (m: Mat34 | null, b: MeasuredPlane): MeasuredPlane => (m ? { frame: placeFrame(m, b.frame), outline: b.outline && b.outline.map((p) => applyPoint(m, p)) } : { frame: b.frame, outline: b.outline });

/** What covers `points` in a plane's own coordinates. */
export function extentOf(frame: Frame, points: readonly Vec3[]): PlaneExtent | null {
  if (!points.length) return null;
  const xs = points.map((p) => dot(sub(p, frame.origin), frame.xDir)), ys = points.map((p) => dot(sub(p, frame.origin), frame.yDir));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** What a plane's params refer to, found by replay in the coordinates of the plane's component. */
export interface PlaneInputs {
  readonly base: MeasuredPlane | null;
  /** `sketch`: the plane of the sketch the axis is a line of. */
  readonly axis?: PlaneLine & { readonly sketch?: Frame };
  readonly point?: Vec3 | null;
}

/** A plane seen from its other side, in the same place (upstream PlaneRef::reversed): its x axis stays. */
const reversed = (f: Frame): Frame => {
  const back = (v: Vec3): Vec3 => [-v[0] || 0, -v[1] || 0, -v[2] || 0];
  return { ...f, yDir: back(f.yDir), normal: back(f.normal) };
};

/** The plane a step's params and the references they name come to, or why there is none. */
export function buildPlane(command: PlaneCommand, p: Readonly<Record<string, unknown>>, found: PlaneInputs): (MeasuredPlane & { readonly warning?: string }) | { error: string } {
  const made = planeFrom(command, p, found);
  return "error" in made || p["reverse"] !== true ? made : { ...made, frame: reversed(made.frame) };
}

function planeFrom(command: PlaneCommand, p: Readonly<Record<string, unknown>>, found: PlaneInputs): (MeasuredPlane & { readonly warning?: string }) | { error: string } {
  if (command === "construct.plane.offset") {
    const { frame, outline } = found.base!;
    return { frame: found.point ? planeThrough(frame, found.point) : offsetPlane(frame, Number(p["offset"])), outline };
  }
  const axis = found.axis!;
  const angle = Number(p["angle"]);
  let start: Frame | null;
  let line: PlaneLine = axis;
  if (!found.base) start = axis.sketch ? planeOfSketchLine(axis.sketch, axis) : planeOfAxis(axis);
  else if (p["direction_only"] === true) {
    start = found.base.frame;
    const inside = lineInPlane(start, axis.dir, found.point ?? null);
    if (!inside) return { error: "the axis is square to the plane, so it has no direction in the plane" };
    line = inside;
  } else start = p["through_axis"] === true ? planeOntoLine(found.base.frame, axis) : found.base.frame;
  if (!start) return { error: "the axis is square to the plane, so no plane at an angle from it goes through the axis" };
  const warning = Math.abs(angle) > EXACT_ANGLE_DEG ? `the angle ${angle}° is too large to be held exactly: give ${angle % 360}° for the same plane` : undefined;
  return { frame: turnPlane(start, line, angle), outline: found.base?.outline ?? null, ...(warning ? { warning } : {}) };
}
