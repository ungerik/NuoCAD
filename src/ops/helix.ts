// Where a helix wound on a cylinder or a cone lies: from the round surface, the face's extent along its axis and what is
// asked of the helix (where it starts and ends, its turns or its pitch, which way it winds) to its frame, height, radii and
// turns, and its curve as Bézier pieces.
//
// The placing is ported from solidcraft solidcore/crates/cad-geom/src/helix.rs (place_helix, angle_reference,
// turns_ending_at) at ca999a7d (Apache-2.0, rewritten here in TypeScript; see NOTICE and ATTRIBUTION.md). The pieces are
// NuoCAD's own.
//
// Angles are measured about the surface's axis from a direction square to it: the world axis X, Y or Z least aligned with
// the axis (the first of them on a tie), its part along the axis taken away (angleReference). A helix ends where its end
// condition says, so its turns can only be whole turns plus the part of a turn from the start angle to the end angle the
// way it winds: the turns asked for, or those a pitch would give, are a target, and the helix takes the nearest number of
// turns that ends at the end angle.

import type { Vec3 } from "../geom/types.js";
import { add, cross, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";

/** The most turns of one helix (upstream takes 10000): with four pieces a turn they fit into one 3D curve (MAX_PIECES). */
export const MAX_HELIX_TURNS = 1000;

/** A part of a turn closer than this to a whole turn is a whole turn. */
const WHOLE_TURN = 1e-9;

/** A cylinder or a cone: its radius `s` along the unit `axis` from `origin` is `radius + slope · s`. */
export interface RoundWall { readonly origin: Vec3; readonly axis: Vec3; readonly radius: number; readonly slope: number }

/** Where a helix starts or ends: at an angle about the axis, in degrees, or level with a point and at its angle. */
export type HelixEnd = { readonly angle: number } | { readonly point: Vec3 };

export interface HelixAsk {
  readonly wall: RoundWall;
  /** From where to where along the axis the face reaches, from the wall's origin. */
  readonly extent: readonly [number, number];
  readonly input: "turns" | "pitch" | "turns_and_pitch";
  readonly turns?: number;
  readonly pitch?: number;
  readonly start: HelixEnd;
  readonly end: HelixEnd;
  /** Clockwise as seen from the start looking along the axis toward the end: a right-hand helix. */
  readonly clockwise: boolean;
}

/** A helix placed: it starts `radiusStart` from `center` toward `x`, winds about `z` (from `x` to `y` when right-handed) and
 *  rises `height` over `turns` turns, its radius going evenly to `radiusEnd`. */
export interface Helix {
  readonly center: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
  readonly height: number;
  readonly radiusStart: number;
  readonly radiusEnd: number;
  readonly turns: number;
  readonly pitch: number;
  readonly rightHanded: boolean;
  readonly start: Vec3;
  readonly end: Vec3;
}

/** The direction angles about `axis` are measured from. */
export function angleReference(axis: Vec3): Vec3 {
  const k = unit3(axis);
  const world: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const least = world.reduce((best, e) => (Math.abs(dot(e, k)) < Math.abs(dot(best, k)) ? e : best));
  return unit3(sub(least, scale(k, dot(least, k))));
}

/** The turns nearest `target` (with `atMost`, the most not past it) that are whole turns plus `part`; never fewer than
 *  `part`, or than one turn when `part` is a whole one. */
function turnsEndingAt(target: number, part: number, atMost: boolean): number {
  const over = part < WHOLE_TURN || part > 1 - WHOLE_TURN ? 0 : part;
  const fewest = over === 0 ? 1 : over;
  const turns = (atMost ? Math.floor(target - over + WHOLE_TURN) : Math.round(target - over)) + over;
  return turns < fewest - WHOLE_TURN ? fewest : turns;
}

/**
 * Where the helix asked for lies. The start is at an angle on the face's end along the axis (the low end, or the end
 * farther from an end point), or at a point; it runs toward the end point, or toward the face's end farther from the start.
 * With `turns` it runs the face's height, or to the end point; with `pitch` to the end point, or the most turns of that
 * pitch that stay on the face; with both its height is their product. Throws a RangeError with the reason it has no place.
 */
export function placeHelix(ask: HelixAsk): Helix {
  const { wall, extent: [lo, hi], input } = ask;
  const radiusAt = (s: number) => wall.radius + wall.slope * s;
  const k = unit3(wall.axis), xRef = angleReference(k), yRef = cross(k, xRef);
  const size = Math.max(Math.abs(hi - lo), Math.abs(radiusAt(lo)), Math.abs(radiusAt(hi)), 1);
  const condition = (c: HelixEnd): { dir: Vec3; at?: number } => {
    if ("angle" in c) {
      const a = ((c.angle % 360) * Math.PI) / 180;
      return { dir: add(scale(xRef, Math.cos(a)), scale(yRef, Math.sin(a))) };
    }
    const v = sub(c.point, wall.origin), at = dot(v, k), out = sub(v, scale(k, at));
    if (len3(out) <= size * 1e-9) throw new RangeError("a start or end point lies on the face's axis, where it has no angle; give a point on the face");
    return { dir: unit3(out), at };
  };
  const start = condition(ask.start), end = condition(ask.end);
  const s0 = start.at ?? (end.at === undefined || Math.abs(end.at - lo) >= Math.abs(end.at - hi) ? lo : hi);
  const far = Math.abs(s0 - lo) >= Math.abs(s0 - hi) ? lo : hi;
  const faceHeight = Math.abs(far - s0);
  const up = (end.at ?? far) >= s0;
  const z = up ? k : scale(k, -1), x = start.dir, y = cross(z, x);
  const swept = Math.atan2(dot(end.dir, y), dot(end.dir, x)) * (ask.clockwise ? 1 : -1);
  const part = (swept / (2 * Math.PI) + 1) % 1;
  const toEnd = end.at === undefined ? faceHeight : Math.abs(end.at - s0);
  let turns: number, height: number;
  if (input === "turns") [turns, height] = [turnsEndingAt(ask.turns!, part, false), toEnd];
  else if (input === "turns_and_pitch") {
    turns = turnsEndingAt(ask.turns!, part, false);
    height = turns * ask.pitch!;
  } else if (end.at !== undefined) [turns, height] = [turnsEndingAt(toEnd / ask.pitch!, part, false), toEnd];
  else {
    turns = turnsEndingAt(faceHeight / ask.pitch!, part, true);
    height = turns * ask.pitch!;
    // What is let past is no real overrun: a billionth of the height, and the rounding of the extent's two ends.
    const reach = len3(wall.origin) + Math.max(Math.abs(lo), Math.abs(hi)) + size;
    if (height > faceHeight * (1 + WHOLE_TURN) + 16 * Number.EPSILON * reach) throw new RangeError("at this pitch the helix would run past the face's end before it reaches the end angle: give a shorter pitch, or end it at a point");
  }
  if (!(height > size * 1e-9)) throw new RangeError("the helix would have no height: its start and end are level along the face's axis");
  if (turns > MAX_HELIX_TURNS + 1e-9) throw new RangeError(`the helix would make ${Number(turns.toFixed(3))} turns: one curve holds at most ${MAX_HELIX_TURNS}; give a longer pitch, or wind it in parts`);
  const s1 = up ? s0 + height : s0 - height;
  const radiusStart = radiusAt(s0), radiusEnd = radiusAt(s1);
  if (!(radiusStart > size * 1e-9 && radiusEnd > size * 1e-9)) throw new RangeError("the helix would reach the cone's apex: start or end it farther from the apex");
  const center = add(wall.origin, scale(k, s0));
  return {
    center, x, y, z, height, radiusStart, radiusEnd, turns, pitch: height / turns, rightHanded: ask.clockwise,
    start: add(center, scale(x, radiusStart)),
    end: add(add(wall.origin, scale(k, s1)), scale(end.dir, radiusEnd)),
  };
}

/** The degree of a helix's pieces, and how many derivatives each shares with the helix at its ends. */
const DEGREE = 9, SHARED = (DEGREE - 1) / 2;
const factorial = (n: number): number => (n < 2 ? 1 : n * factorial(n - 1));
const choose = (n: number, k: number): number => factorial(n) / (factorial(k) * factorial(n - k));

/**
 * The helix as Bézier pieces of a quarter turn at most, each with the helix's own position and its first four derivatives
 * at both ends, so that the pieces run into each other as the helix does. Between its ends a piece of a quarter turn is
 * within 3e-8 of the radius of the helix.
 */
export function helixPieces(h: Helix): { readonly points: readonly Vec3[] }[] {
  const n = Math.max(1, Math.ceil(h.turns * 4 - 1e-9));
  const turn = ((h.rightHanded ? 1 : -1) * 2 * Math.PI * h.turns) / n;
  /** The `j`-th derivative at the joint `i`, by the parameter of one piece. */
  const jet = (i: number, j: number): Vec3 => {
    const a = turn * i, grow = (h.radiusEnd - h.radiusStart) / n, r = h.radiusStart + grow * i;
    const wave = (k: number, of: (x: number) => number) => of(a + (k * Math.PI) / 2) * turn ** k;
    const around = (of: (x: number) => number) => r * wave(j, of) + (j > 0 ? j * grow * wave(j - 1, of) : 0);
    const rise = j === 0 ? (h.height * i) / n : j === 1 ? h.height / n : 0;
    return add(add(scale(h.x, around(Math.cos)), scale(h.y, around(Math.sin))), add(scale(h.z, rise), j === 0 ? h.center : [0, 0, 0]));
  };
  const half = (jets: readonly Vec3[], sign: 1 | -1): Vec3[] => jets.map((_, k) => jets.slice(0, k + 1).reduce<Vec3>((sum, d, j) => add(sum, d, (sign ** j * choose(k, j) * factorial(DEGREE - j)) / factorial(DEGREE)), [0, 0, 0]));
  const joints = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: SHARED + 1 }, (_, j) => jet(i, j)));
  const pieces = Array.from({ length: n }, (_, i) => ({ points: [...half(joints[i]!, 1), ...half(joints[i + 1]!, -1).reverse()] }));
  pieces[0]!.points[0] = h.start;
  pieces[n - 1]!.points[DEGREE] = h.end;
  return pieces;
}
