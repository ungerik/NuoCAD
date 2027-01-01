// Lining things up: what one side of an Align says, and the motion that brings the first side onto the second. Ported from
// solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/engine/src/cmd/features_more.rs (align, side_point, mate_ways, frame_axes_match, axes_param) and
// crates/doc/src/eval_more.rs (align_motion). solid.align moves bodies by it and keeps it; occurrence.align moves placed
// parts by it once.
//
// Upstream's picks are points near a corner, an edge or a face; here a side names the corner, edge, face, plane or sketch
// itself, and is found again at every rebuild. The source of the turn that matches whole frames (cad_geom match_frames) is
// not published: matchFrames is written from upstream's description of `match_axes` and the values of its tests.

import { applyDir, applyPoint, IDENTITY_MAT, mulMat, rotationMat, translationMat, type Mat34 } from "../geom/placement.js";
import { add, cross, dot, scale, sub, unit } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";
import { faceFrame } from "./sketchplane.js";

export const SIDE_WORDS =
  "[x, y, z], \"origin\", {vertex}, {edge} (the middle of a straight one, the centre of a round one), {face} (a flat one; `middle: true` for its middle point), {plane}, {sketch, point} or {sketch, curve} (the centre of a round curve), {frame: {origin, z, x}}";
export const FLIP_NEEDS = "`flip` needs a side that faces a way: a flat face, a round edge, a plane, a sketch or a frame";
export const COAXIAL_NEEDS = "`coaxial` lines up two round sides: give each as a round edge, a cylinder's or cone's face, a round curve of a sketch, or a frame";
const MATCH_NEEDS = "`match_axes` matches whole frames: give both sides as a flat face, a round edge, a plane, a sketch or a frame, without `axes` and `coaxial`";

/** One side of an Align where it is now, in the coordinates of what moves. */
export interface AlignSide {
  readonly at: Vec3;
  /** The way it faces; none for a bare point, a corner or the middle of a straight edge. */
  readonly way: Vec3 | null;
  /** A plane or a flat face as a whole: what moves comes onto it along its normal and keeps its place across it. */
  readonly flat?: boolean;
  /** A round edge, face or curve, or a frame: it has an axis. */
  readonly round?: boolean;
  /** The frame's first direction, which `match_axes` matches. */
  readonly x?: Vec3;
}

export interface AlignHow {
  readonly flip?: boolean;
  /** Degrees about the target's way, once what moves is there. */
  readonly angle?: number;
  readonly coaxial?: boolean;
  /** Of two bare points: which of x, y and z the move keeps. */
  readonly axes?: readonly boolean[];
  /** Moves along and turns about the from frame's own x, y and z. */
  readonly match_axes?: readonly boolean[];
}

/** What is wrong with how two sides go together, as the params say it alone: [pointer, expected, got]. */
export function alignHowError(p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  const some = (k: string) => Array.isArray(p[k]) && (p[k] as unknown[]).includes(true);
  if (p["axes"] !== undefined && !some("axes")) return ["/axes", "at least one of x, y and z to move along", p["axes"]];
  if (p["match_axes"] !== undefined) {
    if (!some("match_axes")) return ["/match_axes", "at least one local move or turn", p["match_axes"]];
    for (const k of ["axes", "coaxial"]) if (p[k] !== undefined && p[k] !== false) return [`/${k}`, `absent with match_axes: ${MATCH_NEEDS}`, p[k]];
  }
  return null;
}

/** The turn that brings one direction onto another by the least way, about `at`: a half turn, for opposite ones, about an
 *  axis square to them (world Y for the way of Z, as upstream's). */
function turnOnto(a: Vec3, b: Vec3, at: Vec3): Mat34 {
  const c = dot(a, b), n = cross(a, b), s = Math.hypot(...n);
  if (s > 1e-12) return rotationMat(n, Math.atan2(s, c), at)!;
  if (c > 0) return IDENTITY_MAT;
  const least = [0, 1, 2].reduce((k, i) => (Math.abs(a[i]!) < Math.abs(a[k]!) - 1e-9 ? i : k), 0);
  return rotationMat(cross(a, [0, 1, 2].map((i) => (i === least ? 1 : 0)) as unknown as Vec3), Math.PI, at)!;
}

const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** The motion that brings side `from` onto side `to` (upstream align_motion): the turn that lets two sides that face a way
 *  meet, about the from point, then the move. Or why there is none. */
export function alignMotion(from: AlignSide, to: AlignSide, how: AlignHow): Mat34 | string {
  if (how.match_axes) return matchFrames(from, to, how);
  const facing = from.way !== null || to.way !== null;
  if (how.flip && !facing) return FLIP_NEEDS;
  if (how.coaxial && !(from.round && to.round && from.way && to.way)) return COAXIAL_NEEDS;
  if (how.axes && facing) return "`axes` applies to two bare points: leave it out with a face, a round edge, a plane, a sketch or a frame";
  if (how.angle !== undefined && to.way === null) return "`angle` turns about the way the target faces: give `to` as a flat face, a round edge, a plane, a sketch or a frame";
  // A side that faces no way faces against the other one, where that is to be turned over.
  const a = from.way ?? (how.flip ? scale(to.way!, -1) : null), b = to.way ?? (how.flip ? scale(from.way!, -1) : null);
  let m = IDENTITY_MAT;
  if (a && b) {
    const meet = how.coaxial && dot(a, b) >= 0 ? b : scale(b, -1);
    m = turnOnto(unit(a), unit(how.flip ? scale(meet, -1) : meet), from.at);
  }
  let d = sub(to.at, from.at);
  const n = to.way && unit(to.way);
  if (how.coaxial) d = sub(d, scale(n!, dot(d, n!)));
  else if (to.flat) d = scale(n!, dot(d, n!));
  if (how.axes) d = d.map((x, i) => (how.axes![i] ? x : 0)) as unknown as Vec3;
  m = mulMat(translationMat(d), m);
  return how.angle && n ? mulMat(rotationMat(n, rad(how.angle), add(from.at, d))!, m) : m;
}

/** A side's frame as the columns x, y, z. */
function axesOf(s: AlignSide): readonly [Vec3, Vec3, Vec3] | null {
  if (!s.way) return null;
  const z = unit(s.way), given = s.x ?? faceFrame(s.at, z).xDir, flat = sub(given, scale(z, dot(given, z)));
  if (!(Math.hypot(...flat) > 1e-9 * Math.hypot(...given))) return null;
  const x = unit(flat);
  return [x, cross(z, x), z];
}

/**
 * The motion that matches the from frame to the target's along and about the from frame's own directions alone that
 * `match_axes` names (three moves, three turns). The frames face each other, their x directions alike, unless `flip` lets
 * them point the same way; `angle` turns the target frame about its z. With one turn allowed it is the one about that
 * direction that comes nearest; with two, the least that brings the third direction onto its counterpart.
 */
function matchFrames(from: AlignSide, to: AlignSide, how: AlignHow): Mat34 | string {
  const a = axesOf(from), on = axesOf(to), [tx, ty, tz, ...turns] = how.match_axes!;
  if (!a || !on) return from.x || to.x ? "the frame's x direction runs along its z: give another `x`" : MATCH_NEEDS;
  const [x, y, z] = on, t = rad(how.angle ?? 0);
  const u = add(scale(x, Math.cos(t)), scale(y, Math.sin(t))), w = how.flip ? z : scale(z, -1), b = [u, cross(w, u), w] as const;
  // The target's directions as the from frame sees them: r[i][j], how much of its own i is in the target's j.
  const r = a.map((p) => b.map((q) => dot(p, q)));
  const none = "no one turn about the directions allowed matches the two frames: allow another, or give other sides";
  let m = IDENTITY_MAT;
  const free = [0, 1, 2].filter((k) => turns[k]);
  if (free.length === 3) {
    // Column by column: what the from frame's i goes to is b[i].
    const row = (k: 0 | 1 | 2) => [0, 1, 2].map((c) => a.reduce((s, p, i) => s + b[i]![k]! * p[c]!, 0));
    const [r0, r1, r2] = [row(0), row(1), row(2)];
    const turn: Mat34 = [r0[0]!, r0[1]!, r0[2]!, 0, r1[0]!, r1[1]!, r1[2]!, 0, r2[0]!, r2[1]!, r2[2]!, 0];
    m = mulMat(translationMat(from.at), mulMat(turn, translationMat(scale(from.at, -1))));
  } else if (free.length === 1) {
    const k = free[0]!, i = (k + 1) % 3, j = (k + 2) % 3, sin = r[j]![i]! - r[i]![j]!, cos = r[i]![i]! + r[j]![j]!;
    if (Math.hypot(sin, cos) < 1e-9) return none;
    m = rotationMat(a[k]!, Math.atan2(sin, cos), from.at)!;
  } else if (free.length === 2) {
    const k = [0, 1, 2].find((x) => !turns[x])!;
    if (dot(a[k]!, b[k]!) < -1 + 1e-12) return none;
    m = turnOnto(a[k]!, b[k]!, from.at);
  }
  const d = sub(to.at, from.at);
  const along = [tx, ty, tz].reduce<Vec3>((sum, yes, k) => (yes ? add(sum, scale(a[k]!, dot(d, a[k]!))) : sum), [0, 0, 0]);
  return mulMat(translationMat(along), m);
}

/** A side seen from other coordinates. */
export const placedSide = (m: Mat34 | null, s: AlignSide): AlignSide =>
  m ? { ...s, at: applyPoint(m, s.at), way: s.way && applyDir(m, s.way), ...(s.x ? { x: applyDir(m, s.x) } : {}) } : s;
