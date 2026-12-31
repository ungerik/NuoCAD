// The params of the basic solids (solid.box, solid.cylinder, solid.sphere, solid.torus) and the solid and place they ask
// for (no kernel calls; GeometryKernel.primitive builds it). Another basic solid (upstream's cone and wedge) joins by its
// keys in PRIMITIVE_KEYS, its sizes in primitiveParamsError and its case in primitiveSolid.
//
// Adapted from solidcraft crates/engine/src/cmd/features.rs (box, cylinder, sphere, torus), crates/doc/src/eval.rs (their
// FeatureKind arms) and crates/doc/src/lineage.rs (the face names) at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).

import { add, cross, dot, len3, scale, sub } from "../geom/vec3.js";
import type { Frame, PrimitiveSolid, Vec3 } from "../kernel/types.js";
import { clearsAxis, MIN_SOLID_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { coilAxis, pointOf, startOf } from "./coil.js";

type Length = number | string;
type PointParam = readonly [Length, Length, Length] | { x: Length; y: Length; z: Length };

/** What every basic solid takes beside its sizes and its place, as solid.extrude does. */
interface PrimitiveOperation {
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  touching?: "one_body";
  name?: string;
}

/** solid.box: `length` along X, `width` along Y, `height` along Z, from `corner` (default the origin) or about `center`. */
export interface BoxParams extends PrimitiveOperation {
  length: Length;
  width: Length;
  height: Length;
  corner?: PointParam;
  center?: PointParam;
}
/** solid.cylinder: `radius` or `diameter`, and `height` along `axis` (default Z) from `base` (default the origin). */
export interface CylinderParams extends PrimitiveOperation {
  radius?: Length;
  diameter?: Length;
  height: Length;
  base?: PointParam;
  axis?: string | PointParam;
}
/** solid.sphere: `radius` or `diameter`, about `center` (default the origin). */
export interface SphereParams extends PrimitiveOperation {
  radius?: Length;
  diameter?: Length;
  center?: PointParam;
}
/** solid.torus: a tube of radius `minor` whose middle runs on a circle of radius `major` about Z through `center`. */
export interface TorusParams extends PrimitiveOperation {
  major: Length;
  minor: Length;
  center?: PointParam;
}

export type PrimitiveCommand = "solid.box" | "solid.cylinder" | "solid.sphere" | "solid.torus";

const OPERATION_KEYS = ["operation", "targets", "touching", "name"] as const;

/** The keys each basic solid takes. */
export const PRIMITIVE_KEYS: Readonly<Record<PrimitiveCommand, readonly string[]>> = {
  "solid.box": ["length", "width", "height", "corner", "center", ...OPERATION_KEYS],
  "solid.cylinder": ["radius", "diameter", "height", "base", "axis", ...OPERATION_KEYS],
  "solid.sphere": ["radius", "diameter", "center", ...OPERATION_KEYS],
  "solid.torus": ["major", "minor", "center", ...OPERATION_KEYS],
};

export const PRIMITIVES: ReadonlySet<string> = new Set(Object.keys(PRIMITIVE_KEYS));
export const isPrimitive = (command: string): command is PrimitiveCommand => PRIMITIVES.has(command);

/** Upstream's keys no command takes yet that makes a body or applies it to others (a basic solid, a pipe, a sweep), and
 *  what to do instead. */
export const TOOL_REFUSED_KEYS: Readonly<Record<string, string>> = {
  keep_removed: "absent: a cut that also keeps the material it removes as bodies is not ported yet",
  new_component: "absent: operation new_component is not ported yet; make the component first (component.create)",
  component_name: "absent: operation new_component is not ported yet; make the component first (component.create)",
  all_bodies_touched: "absent: a join, cut or intersect applies to targets, or with none to every body before it",
  body_name: "absent: give the new body's name as name",
  body_names: "absent: give the new body's name as name",
  participants: "absent: use targets to limit which bodies a join, cut or intersect applies to",
};

/** Upstream's keys the basic solids do not take, and what to do instead. */
export const PRIMITIVE_REFUSED_KEYS: Readonly<Record<PrimitiveCommand, Readonly<Record<string, string>>>> = {
  "solid.box": { ...TOOL_REFUSED_KEYS, turn: "absent: a box lies along X, Y and Z; turn it with solid.move" },
  "solid.cylinder": { ...TOOL_REFUSED_KEYS, references: "absent: a cylinder placed on a face, an edge or a corner it follows is not ported yet; give base and axis" },
  "solid.sphere": TOOL_REFUSED_KEYS,
  "solid.torus": { ...TOOL_REFUSED_KEYS, axis: "absent: a torus runs about Z; turn it with solid.move" },
};

/** Pairs of fields that say one thing two ways: a call that gives both must mean one solid, and the step keeps the first
 *  (sayPrimitiveOnce); an amend that sends one drops the other. */
const EITHER: Readonly<Record<PrimitiveCommand, readonly (readonly [string, string])[]>> = {
  "solid.box": [["corner", "center"]],
  "solid.cylinder": [["radius", "diameter"]],
  "solid.sphere": [["radius", "diameter"]],
  "solid.torus": [],
};

/** An amend's params with `null` for the field a sent one takes the place of (`radius` for a step that holds
 *  `diameter`). */
export function primitiveAmend(command: PrimitiveCommand, held: Readonly<Record<string, unknown>>, sent: Record<string, unknown>): Record<string, unknown> {
  const dropped: Record<string, null> = {};
  for (const [a, b] of EITHER[command]) {
    for (const [given, other] of [[a, b], [b, a]] as const) if (sent[given] !== undefined && sent[given] !== null && !(other in sent) && held[other] !== undefined) dropped[other] = null;
  }
  return Object.keys(dropped).length ? { ...sent, ...dropped } : sent;
}

/** How far two sizes or places that say one thing may lie apart, as a part of the size (upstream): a value rounded to four
 *  or five figures still agrees. */
const AGREE = 1e-4;

/** Why the two fields of a pair a call gives both of mean different solids, or null (upstream #34478, #34507). The fields
 *  are checked each for itself already. */
function disagreement(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  if (command === "solid.box") {
    const corner = pointOf(p["corner"]), center = pointOf(p["center"]);
    if (!corner || !center) return null;
    const size = [p["length"], p["width"], p["height"]] as number[], middle = corner.map((c, i) => +(c + size[i]! / 2).toFixed(9));
    if (middle.every((m, i) => Math.abs(m - center[i]!) <= AGREE * size[i]!)) return null;
    return ["/center", `[${middle.join(", ")}], the middle of the box at \`corner\` [${corner.join(", ")}], or absent (the two place different boxes: give \`corner\` or \`center\`)`, p["center"]];
  }
  const radius = p["radius"] as number | undefined, diameter = p["diameter"] as number | undefined;
  if (radius === undefined || diameter === undefined || Math.abs(2 * radius - diameter) <= AGREE * Math.max(2 * radius, diameter)) return null;
  return ["/diameter", `${+(2 * radius).toFixed(9)} mm, twice the \`radius\` ${radius} mm, or absent (give \`radius\` or \`diameter\`, not two sizes that differ)`, diameter];
}

/** The fields of params that passed primitiveParamsError which say again what another says: a step keeps one of each pair,
 *  as upstream's does, so a later edit or a parameter has one value to change. */
export function primitiveSaidTwice(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>): string[] {
  const given = (k: string) => p[k] !== undefined && p[k] !== null;
  return EITHER[command].flatMap(([a, b]) => (given(a) && given(b) ? [b] : []));
}

/** The field that places a solid, for a point picked in a view or a move to another frame. */
export function placeKey(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>): "corner" | "center" | "base" {
  return command === "solid.cylinder" ? "base" : command === "solid.box" && p["center"] === undefined ? "corner" : "center";
}

const POINT_KEYS: Readonly<Record<PrimitiveCommand, readonly string[]>> = { "solid.box": ["corner", "center"], "solid.cylinder": ["base"], "solid.sphere": ["center"], "solid.torus": ["center"] };

/** Whether a cylinder's `axis` names a world axis (X, Y or Z in either case), which is no expression. */
export const isAxisWord = (v: unknown): v is string => typeof v === "string" && /^\s*[xyz]\s*$/i.test(v);

/** A cylinder's axis direction (a world axis by its letter, or a direction; default Z), or null. */
export const primitiveAxis = (v: unknown): Vec3 | null => coilAxis(typeof v === "string" ? v.trim() : v);

/** What is wrong with a basic solid's params, by the checks that need no document: [pointer, expected, got]. */
export function primitiveParamsError(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const size = (k: string, what: string, least = MIN_SOLID_MM): [string, string, unknown] | null =>
    typeof p[k] === "number" && p[k] >= least && p[k] <= MODEL_RANGE_MM ? null : [`/${k}`, `${what}: a length from ${least} to ${MODEL_RANGE_MM} mm, or an expression`, p[k]];
  const round = (): [string, string, unknown] | null =>
    p["radius"] === undefined && p["diameter"] === undefined ? ["/diameter", "the diameter (or the radius): a length in mm, or an expression", undefined]
    : (p["diameter"] !== undefined ? size("diameter", "the diameter", 2 * MIN_SOLID_MM) : null) ?? (p["radius"] !== undefined ? size("radius", "the radius") : null) ?? disagreement(command, p);
  for (const k of POINT_KEYS[command]) if (p[k] !== undefined && !pointOf(p[k])) return [`/${k}`, "a point [x, y, z] in mm, each a number or an expression", p[k]];
  switch (command) {
    case "solid.box":
      return size("length", "the length along X") ?? size("width", "the width along Y") ?? size("height", "the height along Z") ?? disagreement(command, p);
    case "solid.cylinder":
      return round() ?? size("height", "the height along the axis") ?? (primitiveAxis(p["axis"]) ? null : ["/axis", "X, Y, Z or a direction [x, y, z] that is not zero, its numbers without a unit (`n / 1 mm` for a length parameter)", p["axis"]]);
    case "solid.sphere":
      return round();
    case "solid.torus":
      return (
        size("major", "the radius of the circle the tube's middle runs on") ??
        size("minor", "the tube's radius") ??
        (clearsAxis(p["major"] as number, p["minor"] as number) ? null : ["/minor", `less than major (${p["major"] as number} mm) by at least ${MIN_SOLID_MM} mm: a tube that reaches the axis crosses itself`, p["minor"]])
      );
  }
}

/** The turn a box or a torus keeps when Paste New brings it into a component placed turned to its own (upstream's `turn`
 *  on a Box): the directions its X and Y run along. */
export interface PrimitiveTurn {
  readonly x_dir: Vec3;
  readonly y_dir: Vec3;
}

/** A step's recorded turn, or none. */
export function turnOf(decided: Readonly<Record<string, unknown>> | undefined): PrimitiveTurn | undefined {
  const t = decided?.["turn"] as { x_dir?: unknown; y_dir?: unknown } | undefined;
  const x = pointOf(t?.x_dir), y = pointOf(t?.y_dir);
  return x && y ? { x_dir: x, y_dir: y } : undefined;
}

/** Why a step's recorded turn is none: Paste New writes two unit directions at right angles, and any others (a damaged
 *  file) would put the solid elsewhere and leave its faces without names. */
export function turnError(decided: Readonly<Record<string, unknown>> | undefined): string | null {
  if (decided?.["turn"] === undefined) return null;
  const t = turnOf(decided);
  if (t && [dot(t.x_dir, t.x_dir) - 1, dot(t.y_dir, t.y_dir) - 1, dot(t.x_dir, t.y_dir)].every((e) => Math.abs(e) < 1e-6)) return null;
  return `the way the step is turned (decided.turn) is damaged: x_dir and y_dir must be unit directions at right angles, got ${JSON.stringify(decided["turn"])}`;
}

/** The solid and the frame it stands on, for params that passed primitiveParamsError: a box runs from the frame's origin
 *  along its three axes, a cylinder along its normal, a sphere and a torus lie about its origin (a torus about its
 *  normal). */
export function primitiveSolid(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>, turn?: PrimitiveTurn): { solid: PrimitiveSolid; frame: Frame } {
  const n = (k: string) => p[k] as number;
  const at = pointOf(p[placeKey(command, p)]) ?? ([0, 0, 0] as Vec3);
  const x = turn?.x_dir ?? ([1, 0, 0] as Vec3), y = turn?.y_dir ?? ([0, 1, 0] as Vec3);
  const frame: Frame = { origin: at, xDir: x, yDir: y, normal: cross(x, y) };
  const radius = p["diameter"] !== undefined ? n("diameter") / 2 : n("radius");
  switch (command) {
    case "solid.box": {
      const size: Vec3 = [n("length"), n("width"), n("height")];
      const origin = p["center"] === undefined ? at : add(add(add(at, x, -size[0] / 2), y, -size[1] / 2), frame.normal, -size[2] / 2);
      return { solid: { kind: "box", size }, frame: { ...frame, origin } };
    }
    case "solid.cylinder": {
      const normal = primitiveAxis(p["axis"])!, xDir = startOf(normal);
      return { solid: { kind: "cylinder", radius, height: n("height") }, frame: { origin: at, xDir, yDir: cross(normal, xDir), normal } };
    }
    case "solid.sphere":
      return { solid: { kind: "sphere", radius }, frame };
    case "solid.torus":
      return { solid: { kind: "torus", major: n("major"), minor: n("minor") }, frame };
  }
}

/** A basic solid's place in a frame its own is moved to by `point` and `dir`: the params that change, and the turn a box
 *  or a torus takes on (a cylinder's is in its axis, a sphere has none). */
export function movedPrimitive(command: PrimitiveCommand, p: Readonly<Record<string, unknown>>, was: PrimitiveTurn | undefined, point: (v: Vec3) => Vec3, dir: (v: Vec3) => Vec3): { params: Record<string, unknown>; turn?: PrimitiveTurn } {
  const key = placeKey(command, p);
  const at = point(pointOf(p[key]) ?? [0, 0, 0]);
  if (command === "solid.sphere") return { params: { [key]: at } };
  if (command === "solid.cylinder") return { params: { [key]: at, axis: dir(primitiveAxis(p["axis"]) ?? [0, 0, 1]) } };
  const x0 = was?.x_dir ?? ([1, 0, 0] as Vec3), y0 = was?.y_dir ?? ([0, 1, 0] as Vec3);
  let x = dir(x0);
  const y = dir(y0);
  let from = at;
  if (dot(cross(x, y), dir(cross(x0, y0))) < 0) {
    // A reflection: the box runs the other way along its own X, from the corner its length away (upstream).
    if (key === "corner") from = add(at, x, p["length"] as number);
    x = scale(x, -1);
  }
  const plain = len3(sub(x, [1, 0, 0])) < 1e-9 && len3(sub(y, [0, 1, 0])) < 1e-9;
  return { params: { [key]: from }, ...(plain ? {} : { turn: { x_dir: x, y_dir: y } }) };
}
