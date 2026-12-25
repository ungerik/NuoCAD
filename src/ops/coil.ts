// The params of solid.coil and the section, axis and motion they ask for (no kernel calls): a spring or a worm's thread, a
// round, square or triangular section, or a sketch's profile, wound about an axis (GeometryKernel.screwSweep builds it).
//
// Adapted from solidcraft crates/doc/src/eval.rs (the Coil arm of the feature evaluator) and
// crates/engine/src/cmd/features_more.rs (coil_body, overall_height) at b01cd9515700fedc2f2bc2051b472dc93859d65e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).

import { add, cross, dot, normalize, scale } from "../geom/vec3.js";
import type { Frame, ProfileLoop, Vec2, Vec3 } from "../kernel/types.js";
import { MIN_LENGTH_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";

export type CoilSection = "circular" | "square" | "triangle";
export type CoilPosition = "inside" | "center" | "outside";
type Vec3Param = readonly [number, number, number] | { x: number; y: number; z: number };

/** solid.coil's params (upstream CoilParams, crates/engine/src/schema/features_more.rs at b01cd951), without what is not
 *  ported yet (COIL_REFUSED_KEYS). Two of `revolutions`, `height` and `pitch` give the third. The section is either
 *  `diameter` and `section_size` (with COIL_TYPED_KEYS) or `sketch`'s one closed profile, wound from where it lies. */
export interface CoilParams {
  base?: Vec3Param;
  axis?: "X" | "Y" | "Z" | Vec3Param;
  reversed?: boolean;
  sketch?: string;
  profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[];
  diameter?: number | string;
  section_size?: number | string;
  section?: CoilSection;
  section_position?: CoilPosition;
  revolutions?: number | string;
  height?: number | string;
  pitch?: number | string;
  height_measure?: "center_line" | "overall";
  start_angle?: number | string;
  clockwise?: boolean;
  end_cut?: "axial" | "square";
  operation?: "new" | "join" | "cut" | "intersect";
  targets?: string[];
  target_features?: string[];
  name?: string;
}

/** The keys solid.coil takes. */
export const COIL_KEYS = [
  "base", "axis", "reversed", "sketch", "profiles", "diameter", "section_size", "section", "section_position", "revolutions", "height", "pitch",
  "height_measure", "start_angle", "clockwise", "end_cut", "operation", "targets", "target_features", "name",
] as const;

/** What describes a section by numbers: a sketch's profile lies where it is drawn, so none of these goes with `sketch`. */
const COIL_TYPED_KEYS = ["diameter", "section_size", "section", "section_position", "start_angle", "end_cut"] as const;

/** Upstream's keys solid.coil does not take, and what to do instead. */
export const COIL_REFUSED_KEYS: Readonly<Record<string, string>> = {
  turns: "absent: give the number of turns as revolutions",
  keep_removed: "absent: a cut that also keeps the material it removes as bodies is not ported yet",
  new_component: "absent: operation new_component is not ported yet; make the component first (component.create)",
  component_name: "absent: operation new_component is not ported yet; make the component first (component.create)",
  body_name: "absent: give the new body's name as name",
  body_names: "absent: give the new body's name as name",
  participants: "absent: use targets to limit which bodies a join, cut or intersect applies to",
};

/** Most turns a coil winds as a body of its own. */
export const MAX_COIL_TURNS = 200;
/** Most turns of a coil that is joined to, cut from or intersected with a body, and of a modelled thread: OCCT's boolean
 *  takes 50 to 80 ms a turn, and the picture as much again, and it cannot be stopped once it runs. A thread's turns count
 *  once a start: 50 turns took 4 s with one start and 26 s with four (M10, 2026-12-22). */
export const MAX_CUT_TURNS = 100;
/** Most walls (the profile's curves times the turns) of a coil from a sketch: as many as a square section makes in the most
 *  turns allowed, since the kernel's time goes with the walls. */
const WALLS_PER_TURN = 4;

/** Why a profile of `pieces` curves cannot be wound `turns` turns, or null. */
export function coilWallsError(pieces: number, turns: number, operation: string): string | null {
  const most = WALLS_PER_TURN * (operation === "new" ? MAX_COIL_TURNS : MAX_CUT_TURNS), walls = pieces * Math.ceil(turns - 1e-6);
  return walls > most ? `a coil of a profile of ${pieces} curves over ${+turns.toFixed(2)} turns has ${walls} walls, more than the ${most} allowed${operation === "new" ? "" : " for one joined to, cut from or intersected with a body"}: use fewer turns or a simpler profile` : null;
}

const AXES: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** A point or a direction in numbers, given as [x, y, z] or as {x, y, z}, or null. */
export function pointOf(v: unknown): Vec3 | null {
  const xyz = Array.isArray(v) ? v : v !== null && typeof v === "object" && Object.keys(v).length === 3 ? ["x", "y", "z"].map((k) => (v as Record<string, unknown>)[k]) : [];
  return xyz.length === 3 && xyz.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM) ? (xyz as unknown as Vec3) : null;
}

/** A coil's axis direction as given (a world axis by its letter, or a direction), or null. */
export function coilAxis(v: unknown): Vec3 | null {
  if (v === undefined) return AXES["Z"]!;
  if (typeof v === "string") return AXES[v.toUpperCase()] ?? null;
  const d = pointOf(v);
  return d && Math.hypot(...d) > 1e-12 ? normalize(d) : null;
}

/** How far a section of side or diameter `size` reaches across the coil's diameter: a triangle of side `size` is its
 *  height deep. */
const depthOf = (section: CoilSection, size: number) => (section === "triangle" ? (size * Math.sqrt(3)) / 2 : size);
const positionOf = (p: Readonly<Record<string, unknown>>) => (p["section_position"] === "inside" ? -1 : p["section_position"] === "outside" ? 1 : 0);

/** The fields of params that passed coilParamsError which say again what others say: a height beside the turns and the
 *  pitch. The step keeps the two, as upstream's does. */
export const coilSaidTwice = (p: Readonly<Record<string, unknown>>): string[] =>
  ["revolutions", "height", "pitch"].every((k) => p[k] !== undefined && p[k] !== null) ? ["height", ...(p["height_measure"] !== undefined ? ["height_measure"] : [])] : [];

/** The turns and the pitch of a coil from the two of `revolutions`, `height` and `pitch` it gives. */
function motionOf(p: Readonly<Record<string, unknown>>): { turns: number; pitch: number } | [string, string, unknown] {
  const { revolutions, height: typed, pitch } = p as { revolutions?: number; height?: number; pitch?: number };
  const given = [revolutions, typed, pitch].filter((v) => v !== undefined).length;
  if (given < 2) return ["/", "two of revolutions, height and pitch (they give the third)", undefined];
  if (given === 3) {
    // All three may be given when they agree: the turns and the pitch build the coil (upstream #34380).
    if (p["height_measure"] === "overall") return ["/height", "absent with revolutions, pitch and height_measure overall: the turns and the pitch give the height; give two of revolutions, height and pitch", typed];
    const climbs = revolutions! * pitch!;
    if (Math.abs(climbs - typed!) > 1e-6 * Math.max(Math.abs(typed!), Math.abs(climbs), 1e-9)) return ["/height", `${+climbs.toFixed(9)} mm, \`revolutions\` ${revolutions} times \`pitch\` ${pitch} mm, or absent (give two of \`revolutions\`, \`height\` and \`pitch\`)`, typed];
    return { turns: revolutions!, pitch: pitch! };
  }
  let height = typed;
  if (p["height_measure"] === "overall" && height !== undefined) {
    // End to end over the wire, less the wire itself: what the section's middle climbs.
    const size = p["section_size"] as number;
    let along = size;
    if (p["end_cut"] === "square") {
      if (pitch === undefined) return ["/height_measure", "center_line when end_cut is square and revolutions gives the pitch: how far a square end reaches along the axis depends on the pitch; give pitch instead of revolutions", "overall"];
      const mean = (p["diameter"] as number) + positionOf(p) * depthOf((p["section"] ?? "circular") as CoilSection, size);
      along = size / Math.sqrt(1 + (pitch / (Math.PI * mean)) ** 2);
    }
    // A circular section's ends lie in the plane through the axis (axial) too: its full diameter along it.
    height = Math.sign(height) * (Math.abs(height) - along);
    if (!(height * (typed as number) > 0)) return ["/height", "an overall height more than the section's own size", typed];
  }
  const turns = revolutions ?? height! / pitch!;
  return { turns, pitch: pitch ?? height! / turns };
}

/** What is wrong with a coil's params, by the checks that need no document: [pointer, expected, got]. */
export function coilParamsError(p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const one = (k: string, words: readonly string[]): [string, string, unknown] | null => (p[k] === undefined || words.includes(p[k] as string) ? null : [`/${k}`, words.join(", ").replace(/, ([^,]*)$/, " or $1"), p[k]]);
  const flag = (k: string): [string, string, unknown] | null => (p[k] === undefined || typeof p[k] === "boolean" ? null : [`/${k}`, "true or false", p[k]]);
  const finite = (k: string, what: string): [string, string, unknown] | null => (p[k] === undefined || (typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k]) <= MODEL_RANGE_MM) ? null : [`/${k}`, `${what}: a number or an expression`, p[k]]);
  const length = (k: string, what: string): [string, string, unknown] | null => (typeof p[k] === "number" && p[k] >= MIN_LENGTH_MM && p[k] <= MODEL_RANGE_MM ? null : [`/${k}`, `${what}: a length from ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm, or an expression`, p[k]]);
  const drawn = p["sketch"] !== undefined;
  if (!drawn && p["profiles"] !== undefined) return ["/profiles", "absent without `sketch`, the sketch they are picked from", p["profiles"]];
  if (drawn) {
    const typed = COIL_TYPED_KEYS.find((k) => p[k] !== undefined);
    if (typed) return [`/${typed}`, "absent with `sketch`: the sketch's profile is the section, and where it lies sets the radius and the start", p[typed]];
    if (p["height_measure"] === "overall") return ["/height_measure", "center_line with `sketch`: height is how far the profile climbs", "overall"];
  }
  const bad =
    (p["base"] === undefined || pointOf(p["base"]) ? null : (["/base", "a point [x, y, z] in mm (the coil starts there, on its axis)", p["base"]] as [string, string, unknown])) ??
    (coilAxis(p["axis"]) ? null : (["/axis", "X, Y, Z or a direction [x, y, z] (an axis taken from an edge or a face is not ported yet; give base and axis)", p["axis"]] as [string, string, unknown])) ??
    (drawn ? null : (length("diameter", "the coil's diameter") ?? length("section_size", "the section's diameter or side"))) ??
    one("section", ["circular", "square", "triangle"]) ??
    one("section_position", ["inside", "center", "outside"]) ??
    one("height_measure", ["center_line", "overall"]) ??
    one("end_cut", ["axial", "square"]) ??
    finite("revolutions", "the number of turns") ??
    finite("height", "the height in mm") ??
    finite("pitch", "the rise a turn in mm (a negative pitch winds down)") ??
    finite("start_angle", "the angle in degrees the coil starts at") ??
    flag("clockwise") ??
    flag("reversed");
  if (bad) return bad;
  if (p["height_measure"] !== undefined && p["height"] === undefined) return ["/height_measure", "absent without height", p["height_measure"]];
  const m = motionOf(p);
  if (Array.isArray(m)) return m;
  if (!(m.turns > 0 && Number.isFinite(m.turns) && Number.isFinite(m.pitch))) return [p["revolutions"] !== undefined ? "/revolutions" : "/height", "a coil of more than 0 revolutions (height and pitch wind the same way)", p["revolutions"] ?? p["height"]];
  const most = (p["operation"] ?? "new") === "new" ? MAX_COIL_TURNS : MAX_CUT_TURNS;
  if (m.turns > most) return [p["revolutions"] !== undefined ? "/revolutions" : "/height", `at most ${most} turns for a coil ${most === MAX_COIL_TURNS ? "of its own" : "joined to, cut from or intersected with a body"} (this one makes ${+m.turns.toFixed(2)})`, p["revolutions"] ?? p["height"]];
  if (drawn) return null;
  const depth = depthOf((p["section"] ?? "circular") as CoilSection, p["section_size"] as number);
  if ((p["diameter"] as number) / 2 + (positionOf(p) * depth) / 2 <= depth / 2) return ["/section_size", "a smaller section or a larger diameter: the section reaches the coil's axis", p["section_size"]];
  return null;
}

/** Where a coil about the unit axis `k` starts at angle 0: the direction of X seen along the axis (upstream). */
export const startOf = (k: Vec3): Vec3 => (Math.hypot(...cross(k, [1, 0, 0])) > 1e-6 ? normalize(add([1, 0, 0], k, -k[0])) : [0, 1, 0]);

/** A coil's `base`, `axis` and `start_angle` in a frame its own is moved to by `point` and `dir`: angle 0 is taken from
 *  the frame's X, so the start angle makes up for a turn. A coil of a sketch's profile starts where the profile lies, so
 *  it has none. */
export function movedCoil(p: Readonly<Record<string, unknown>>, point: (v: Vec3) => Vec3, dir: (v: Vec3) => Vec3): { base: Vec3; axis: Vec3; start_angle?: number } {
  const k = scale(coilAxis(p["axis"]) ?? AXES["Z"]!, p["reversed"] === true ? -1 : 1), to = dir(k);
  const x = dir(startOf(k)), x0 = startOf(to);
  const turn = (Math.atan2(dot(cross(to, x0), x), dot(x0, x)) * 180) / Math.PI;
  const start = ((p["start_angle"] as number | undefined) ?? 0) + turn;
  return { base: point(p["base"] === undefined ? [0, 0, 0] : (pointOf(p["base"]) ?? [0, 0, 0])), axis: scale(to, p["reversed"] === true ? -1 : 1), ...(Math.abs(turn) > 1e-9 && p["sketch"] === undefined ? { start_angle: +start.toFixed(9) } : {}) };
}

/** The axis and the motion of a coil whose params passed coilParamsError: a left-handed one turns about −axis and climbs
 *  along +axis. */
export function coilMotion(p: Readonly<Record<string, unknown>>): { axis: { origin: Vec3; direction: Vec3 }; pitch: number; turns: number } {
  const { turns, pitch: rise } = motionOf(p) as { turns: number; pitch: number };
  const origin = p["base"] === undefined ? ([0, 0, 0] as Vec3) : pointOf(p["base"])!;
  // Reversed turns about the reversed axis as well as climbing along it, so the coil keeps its hand.
  const left = p["clockwise"] === true, along = p["reversed"] === true ? -1 : 1;
  return { axis: { origin, direction: scale(coilAxis(p["axis"])!, left ? -along : along) }, pitch: left ? -rise : rise, turns };
}

/** What GeometryKernel.screwSweep takes for a coil of a section given by numbers, whose params passed coilParamsError. */
export function coilSweep(p: Readonly<Record<string, unknown>>): { section: ProfileLoop; frame: Frame; axis: { origin: Vec3; direction: Vec3 }; pitch: number; turns: number } {
  const section = (p["section"] ?? "circular") as CoilSection, size = p["section_size"] as number;
  const depth = depthOf(section, size), r = (p["diameter"] as number) / 2 + (positionOf(p) * depth) / 2;
  const { axis, pitch, turns } = coilMotion(p);
  const { origin, direction } = axis;
  const k = scale(coilAxis(p["axis"])!, p["reversed"] === true ? -1 : 1);
  const x0 = startOf(k);
  const a = ((p["start_angle"] as number | undefined) ?? 0) * (Math.PI / 180);
  const x = add(scale(x0, Math.cos(a)), cross(k, x0), Math.sin(a));
  let y = k;
  if (p["end_cut"] === "square") {
    // Across the wire where it starts; the screw motion keeps it so to the other end.
    const t = normalize(add(scale(cross(direction, x), 2 * Math.PI * r), direction, pitch));
    y = normalize(add(k, t, -dot(k, t)));
  }
  const frame: Frame = { origin, xDir: x, yDir: y, normal: cross(x, y) };
  const outline = (pts: readonly Vec2[], names: readonly string[]): ProfileLoop => ({ segments: pts.map((from, i) => ({ kind: "line" as const, from, to: pts[(i + 1) % pts.length]!, curveId: names[i]! })) });
  const h = depth / 2, half = size / 2;
  const loop: ProfileLoop =
    section === "circular" ? { segments: [{ kind: "circle", center: [r, 0], r: half, curveId: "wire" }] }
    : section === "square" ? outline([[r - h, -h], [r + h, -h], [r + h, h], [r - h, h]], ["bottom", "outer", "top", "inner"])
    : outline([[r - h, 0], [r + h, -half], [r + h, half]], ["bottom", "outer", "top"]);
  return { section: loop, frame, axis, pitch, turns };
}
