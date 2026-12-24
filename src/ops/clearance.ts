// How close two bodies come, and what they share (inspect.clearance, inspect.interference and the requirements of
// docs/plans/2026-12-16-clearance-requirements.md): one pair's measure on the exact faces, after upstream's measure_pair
// (crates/engine/src/cmd/clearance.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223; behaviour re-implemented from
// reading, see ATTRIBUTION.md), and the pairs a call names.
//
// Where NuoCAD differs: upstream rules pairs out by their display meshes before it measures anything exact; a design here
// holds tens of bodies, so every pair whose grown boxes meet is measured exactly, and a pair is "touching" (and its
// overlap worked out) when its exact distance is within the tolerance or one body lies inside the other. Each read of a
// pair is cached by the two bodies (Replayer.pairRead), as upstream's PairCache keys a pair by its bodies' geometry.

import { KernelFailure, MIN_LENGTH_MM, type Body, type BodyDistance, type Vec3 } from "../kernel/types.js";
import type { ReadContext } from "./registry.js";
import type { ReplayState, SharedVolume } from "./replay.js";
import type { PickedPlaces } from "./sources.js";

/** Why a pair with an open body is not checked (upstream interference.rs OPEN_BODY_NOT_CHECKED). */
export const OPEN_BODY_NOT_CHECKED = "open body: not checked (a surface or open shell encloses no volume, so an overlap cannot be measured)";

/** The reads a pair's measure takes from the replayer. */
export type PairReads = Pick<ReadContext["replayer"], "distanceBetween" | "overlapOf" | "measure">;

/** What one pair came to: the volume the two share (any above 0), their distance (0 for a contact, a sliver of shared
 *  volume included; null when they overlap by `minVolume` or more), or why it could not be worked out. */
export interface PairOutcome {
  readonly overlap: SharedVolume | null;
  readonly distance: BodyDistance | null;
  readonly unchecked: string | null;
}

/** Why a pair whose distance the kernel gave as NaN or infinite is not checked. */
const NOT_FINITE = "the kernel gave no finite distance";

/** Whether a measured distance and its points are numbers a verdict can rest on. */
function finiteDistance(d: BodyDistance): boolean {
  return Number.isFinite(d.distance) && [...d.from, ...d.to].every(Number.isFinite);
}

/** A distance below `tolerance` is contact: 0 (upstream). */
function clamped(d: BodyDistance, tolerance: number): BodyDistance {
  return d.distance < tolerance ? { ...d, distance: 0 } : d;
}

/**
 * One pair (upstream measure_pair): when the two touch or one holds the other, their shared volume; an overlap of
 * `minVolume` or more is an overlap, a smaller one is contact (distance 0 at its centre). Otherwise their distance on the
 * exact faces. A pair with an open body that touches is not checked (it encloses no volume), with its distance.
 */
export function measurePair(rp: PairReads, a: Body, b: Body, minVolume: number, tolerance: number): PairOutcome {
  let d: BodyDistance;
  try {
    d = rp.distanceBetween(a, b);
  } catch (e) {
    if (e instanceof KernelFailure) return { overlap: null, distance: null, unchecked: `the distance could not be measured: ${e.detail}` };
    throw e;
  }
  // A distance the kernel could not settle (NaN, infinite) is no measurement: it would pass every limit.
  if (!finiteDistance(d)) return { overlap: null, distance: null, unchecked: NOT_FINITE };
  const touching = d.inner || d.distance <= Math.max(tolerance, MIN_LENGTH_MM);
  if (!touching) return { overlap: null, distance: clamped(d, tolerance), unchecked: null };
  let shared: SharedVolume | null;
  try {
    if (!rp.measure(a).closed || !rp.measure(b).closed) return { overlap: null, distance: d.inner ? null : clamped(d, tolerance), unchecked: OPEN_BODY_NOT_CHECKED };
    shared = rp.overlapOf(a, b);
  } catch (e) {
    if (e instanceof KernelFailure) return { overlap: null, distance: d.inner ? null : clamped(d, tolerance), unchecked: `the overlap could not be worked out: ${e.detail}` };
    throw e;
  }
  if (shared && !Number.isFinite(shared.volume_mm3)) return { overlap: null, distance: d.inner ? null : clamped(d, tolerance), unchecked: "the kernel gave no finite volume for the overlap" };
  // One inside the other, yet nothing shared: the kernel's two answers disagree, so neither is evidence.
  if (!shared && d.inner) return { overlap: null, distance: null, unchecked: "one body lies inside the other, but their intersection came out empty" };
  if (shared && shared.volume_mm3 >= minVolume && shared.volume_mm3 > 0) return { overlap: shared, distance: null, unchecked: null };
  if (shared && shared.volume_mm3 > 0) return { overlap: shared, distance: { distance: 0, from: shared.center, to: shared.center, inner: false }, unchecked: null };
  return { overlap: null, distance: clamped(d, tolerance), unchecked: null };
}

/** The largest volume two bodies may share and still only touch, as a requirement judges it (upstream interference's
 *  threshold, #32798): 1e-9 of the larger body's box diagonal cubed, a 1 mm diagonal at least. The boolean of two
 *  touching bodies (flush curved faces, cylinders along a line) leaves a sliver of numerical noise below it. */
export function sliverVolume(rp: Pick<PairReads, "measure">, a: Body, b: Body): number {
  const diagonal = (x: Body) => {
    const { min, max } = rp.measure(x).bbox;
    return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  };
  return 1e-9 * Math.max(diagonal(a), diagonal(b), 1) ** 3;
}

/** Whether two boxes, each grown by `grow` mm on every side, meet. */
export function boxesMeet(a: { readonly min: Vec3; readonly max: Vec3 }, b: { readonly min: Vec3; readonly max: Vec3 }, grow: number): boolean {
  for (let k = 0; k < 3; k++) if (a.min[k]! - grow > b.max[k]! + grow || b.min[k]! - grow > a.max[k]! + grow) return false;
  return true;
}

/** How far apart two boxes are: 0 when they meet. What they hold is at least as far apart. */
export function boxDistance(a: { readonly min: Vec3; readonly max: Vec3 }, b: { readonly min: Vec3; readonly max: Vec3 }): number {
  const gap = (k: 0 | 1 | 2) => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k]);
  return Math.hypot(gap(0), gap(1), gap(2));
}

/** One side of a pair, as a requirement names it: the body's maker step (its identity through renames), the faces at the
 *  point (by the step that last built the body and their roles: two or three at an edge or a corner) and the point. */
export interface PairSide {
  maker: string;
  faces: { step: string; role: string }[];
  at: Vec3;
}

/** Side `name` of a pair at `at`; `faces` false for a point inside the body (an overlap's centre), which no face holds. */
export function sideOf(state: ReplayState, rp: Pick<ReadContext["replayer"], "facesNamedAt">, name: string, at: Vec3, faces = true): PairSide {
  return { maker: state.bodies.get(name)!.maker, faces: faces ? rp.facesNamedAt(state, name, at) : [], at };
}

/** A direction as a requirement or inspect.gap gives it: a world axis, a vector, or a planar face's outward normal. */
export type Along = "x" | "y" | "z" | "-x" | "-y" | "-z" | readonly [number, number, number] | { readonly normal: GapFace };

const AXES: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], "-x": [-1, 0, 0], "-y": [0, -1, 0], "-z": [0, 0, -1] };

/** A world axis or a vector as a unit vector; null for a zero or non-finite vector. */
export function unitOf(along: Exclude<Along, { normal: unknown }>): Vec3 | null {
  if (typeof along === "string") return AXES[along] ?? null;
  const n = Math.hypot(along[0], along[1], along[2]);
  return Number.isFinite(n) && n > 1e-12 ? [along[0] / n, along[1] / n, along[2] / n] : null;
}

/** The most steps the directional gap takes before it gives up (unknown): each is one exact distance. */
export const GAP_STEPS = 1024;
/** A distance below this is contact, for the directional gap. */
export const GAP_CONTACT_MM = 1e-6;

/** The directional gap: how far `a` travels along `dir` before it touches `b`, the contact points (on `a` where it stood),
 *  or why it is not known. */
export type DirectionalGap =
  | { readonly gap: number; readonly from: Vec3; readonly to: Vec3 }
  | { readonly unknown: string };

/**
 * How far `a` (or its faces `aFaces`) moves along the unit vector `dir` before it touches `b` (or its faces `bFaces`):
 * conservative advancement on the exact faces. Each step moves `a` by its distance to `b`, which no point of `a` can
 * cross, so a step never jumps past the first contact; the walk stops when the distance falls below GAP_CONTACT_MM.
 * Nothing of `b` ahead of `a` along `dir` (the walk passes the far side of `b`'s box without contact) is unknown, never a
 * gap; so is a walk that has not settled within GAP_STEPS steps (a long slide past `b` at a hair's distance).
 */
export function directionalGap(
  distance: (shift: Vec3) => BodyDistance,
  boxes: { readonly a: { readonly min: Vec3; readonly max: Vec3 }; readonly b: { readonly min: Vec3; readonly max: Vec3 } },
  dir: Vec3,
): DirectionalGap {
  const along = (box: { readonly min: Vec3; readonly max: Vec3 }) => {
    const p: number[] = [];
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) p.push(x * dir[0] + y * dir[1] + z * dir[2]);
    return { lo: Math.min(...p), hi: Math.max(...p) };
  };
  // a's back face reaches b's far side after this much travel: past it, a has left b behind.
  const reach = along(boxes.b).hi - along(boxes.a).lo;
  const notAhead = { unknown: "nothing of b lies ahead of a along the direction: a moves past it without touching" };
  if (!(reach > 0)) return notAhead;
  // Seen along the direction, a's box sweeps a prism: a b whose box lies outside it is never met. Two bodies side by side
  // a hair apart would otherwise walk by that hair up to GAP_STEPS exact distances, on every replay.
  if (!shadowsMeet(boxes.a, boxes.b, dir)) return notAhead;
  let t = 0;
  for (let k = 0; k < GAP_STEPS; k++) {
    const d = distance([dir[0] * t, dir[1] * t, dir[2] * t]);
    if (!finiteDistance(d)) return { unknown: NOT_FINITE };
    if (d.inner || d.distance <= GAP_CONTACT_MM) {
      // Contact bounds the separation, not the travel: a hair d apart across faces met at a shallow angle, a still moves
      // about d / cos to touch. That rest is added, or the gap is unknown when it is more than the travel tolerance.
      const rest = d.inner || d.distance === 0 ? 0 : restOfTravel(d, dir);
      if (rest === null) return { unknown: `a meets b at too shallow an angle along the direction: the gap is not known to ${GAP_TRAVEL_MM} mm` };
      return { gap: t + rest, from: [d.from[0] - dir[0] * t, d.from[1] - dir[1] * t, d.from[2] - dir[2] * t], to: d.to };
    }
    t += d.distance;
    if (t > reach + GAP_CONTACT_MM) return notAhead;
  }
  return { unknown: `the gap along the direction did not settle within ${GAP_STEPS} steps (a slides past b at a very small distance)` };
}

/** The most the directional gap may be off by: a contact whose remaining travel is more is unknown. */
export const GAP_TRAVEL_MM = 1e-4;

/** How much further `a` travels along `dir` to close a contact `d` apart (its separation over the cosine between the
 *  direction and the separation, exact for flat faces); null when that is more than GAP_TRAVEL_MM. */
function restOfTravel(d: BodyDistance, dir: Vec3): number | null {
  const n: Vec3 = [d.to[0] - d.from[0], d.to[1] - d.from[1], d.to[2] - d.from[2]];
  const len = Math.hypot(n[0], n[1], n[2]);
  if (!(len > 0)) return 0;
  const cos = (n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2]) / len;
  const rest = cos > 0 ? d.distance / cos : Infinity;
  return rest <= GAP_TRAVEL_MM ? rest : null;
}

/** Whether the shadows of two boxes on the plane normal to the unit vector `dir` meet (each shadow taken as the 2D box
 *  around its corners' projections, so a miss is certain; a meet may be a near miss). */
function shadowsMeet(a: { readonly min: Vec3; readonly max: Vec3 }, b: { readonly min: Vec3; readonly max: Vec3 }, dir: Vec3): boolean {
  // Two unit vectors normal to dir and to each other: u from the world axis least along dir.
  const k = Math.abs(dir[0]) <= Math.abs(dir[1]) && Math.abs(dir[0]) <= Math.abs(dir[2]) ? 0 : Math.abs(dir[1]) <= Math.abs(dir[2]) ? 1 : 2;
  const e: Vec3 = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0];
  const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const u0 = cross(dir, e), n = Math.hypot(u0[0], u0[1], u0[2]);
  const u: Vec3 = [u0[0] / n, u0[1] / n, u0[2] / n], v = cross(dir, u);
  const shadow = (box: { readonly min: Vec3; readonly max: Vec3 }) => {
    const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
      const pu = x * u[0] + y * u[1] + z * u[2], pv = x * v[0] + y * v[1] + z * v[2];
      lo[0] = Math.min(lo[0]!, pu), hi[0] = Math.max(hi[0]!, pu), lo[1] = Math.min(lo[1]!, pv), hi[1] = Math.max(hi[1]!, pv);
    }
    return { lo, hi };
  };
  const sa = shadow(a), sb = shadow(b);
  for (let i = 0; i < 2; i++) if (sa.lo[i]! > sb.hi[i]! + GAP_CONTACT_MM || sb.lo[i]! > sa.hi[i]! + GAP_CONTACT_MM) return false;
  return true;
}

/** One side of a gap: a body by name, narrowed to some of its faces by `{step, role}`. */
export interface GapOperand {
  readonly name: string;
  readonly faces?: readonly GapFace[];
}

/** A face a gap names; a requirement also gives which of several of that name it `picked` (sources.ts PickedFace), null when
 *  it was saved without. */
export interface GapFace {
  readonly step: string;
  readonly role: string;
  readonly picked?: PickedPlaces | null;
}

/** A face a gap names that the design no longer has: which one, why, and the roles its step exposes now. */
export interface LostFace {
  readonly side: "a" | "b" | "along";
  readonly ref: { readonly step: string; readonly role: string };
  readonly error: string;
  readonly candidates: readonly string[];
}

/** What a gap measure came to (inspect.gap, a clearance requirement). `nominal_mm` is the gap: the shortest 3D distance,
 *  or with a direction how far `a` travels along it before it touches `b`; null when the bodies overlap (`overlap_mm3`),
 *  when it is not known (`unknown`) or when a face is lost (`lost`). */
export interface GapMeasure {
  measured: "shortest_3d" | "along";
  along: Vec3 | null;
  nominal_mm: number | null;
  shortest_mm: number | null;
  overlap_mm3: number | null;
  from: Vec3 | null;
  to: Vec3 | null;
  a_side: PairSide | null;
  b_side: PairSide | null;
  unknown: string | null;
  lost: LostFace | null;
}

/** The reads a gap measure takes from the replayer. */
export type GapReads = Pick<ReadContext["replayer"], "distanceBetween" | "overlapOf" | "measure" | "facesNamedAt" | "gapAlong" | "faceIndexOn" | "faceNormal">;

/**
 * The gap between `a` and `b` in `state` (docs/plans/2026-12-16-clearance-requirements.md, "What is measured"): bodies
 * that overlap have none (the whole bodies are checked, whatever faces are named); otherwise the shortest 3D distance
 * between the operands, or with `along` the directional gap, with the shortest distance beside it. Faces named by
 * `{step, role}` narrow an operand to them.
 */
export function measureGap(state: ReplayState, rp: GapReads, a: GapOperand, b: GapOperand, along?: Along): GapMeasure {
  const out: GapMeasure = { measured: along === undefined ? "shortest_3d" : "along", along: null, nominal_mm: null, shortest_mm: null, overlap_mm3: null, from: null, to: null, a_side: null, b_side: null, unknown: null, lost: null };
  const A = state.bodies.get(a.name)!.body, B = state.bodies.get(b.name)!.body;
  const indices = (op: GapOperand, side: "a" | "b"): number[] | undefined | LostFace => {
    if (!op.faces) return undefined;
    const got: number[] = [];
    for (const ref of op.faces) {
      const r = rp.faceIndexOn(state, op.name, ref);
      if ("error" in r) return { side, ref: { step: ref.step, role: ref.role }, error: r.error, candidates: r.candidates };
      // Every piece later steps left of the face: the nearest one counts.
      for (const k of r.pieces) if (!got.includes(k)) got.push(k);
    }
    return got;
  };
  const aFaces = indices(a, "a"), bFaces = indices(b, "b");
  if (aFaces && !Array.isArray(aFaces)) return { ...out, lost: aFaces };
  if (bFaces && !Array.isArray(bFaces)) return { ...out, lost: bFaces };
  // The whole bodies overlap: no gap, whichever faces were named. A sliver below sliverVolume is contact (a gap of 0).
  let pair: PairOutcome;
  try {
    pair = measurePair(rp, A, B, sliverVolume(rp, A, B), GAP_CONTACT_MM);
  } catch (e) {
    if (e instanceof KernelFailure) return { ...out, unknown: `the bodies could not be measured: ${e.detail}` };
    throw e;
  }
  if (pair.unchecked) return { ...out, unknown: pair.unchecked };
  if (pair.overlap && pair.distance === null) return { ...out, overlap_mm3: pair.overlap.volume_mm3, shortest_mm: 0 };
  let shortest: BodyDistance;
  try {
    shortest = rp.distanceBetween(A, B, aFaces, bFaces);
  } catch (e) {
    if (e instanceof KernelFailure) return { ...out, unknown: `the distance could not be measured: ${e.detail}` };
    throw e;
  }
  if (!finiteDistance(shortest)) return { ...out, unknown: NOT_FINITE };
  const shortestMm = shortest.distance < GAP_CONTACT_MM ? 0 : shortest.distance;
  const sides = (from: Vec3, to: Vec3) => ({ from, to, a_side: sideOf(state, rp, a.name, from), b_side: sideOf(state, rp, b.name, to) });
  if (along === undefined) return { ...out, nominal_mm: shortestMm, shortest_mm: shortestMm, ...sides(shortest.from, shortest.to) };
  let dir: Vec3 | null;
  if (typeof along === "object" && "normal" in along) {
    const ref = along.normal;
    // The face may be on either body: its outward normal is the direction.
    const on = [a.name, b.name].map((n) => ({ n, r: rp.faceIndexOn(state, n, ref) })).find((x) => "index" in x.r);
    if (!on) {
      const r = rp.faceIndexOn(state, a.name, ref) as { error: string; candidates: readonly string[] };
      return { ...out, shortest_mm: shortestMm, lost: { side: "along", ref: { step: ref.step, role: ref.role }, error: r.error, candidates: r.candidates } };
    }
    try {
      dir = rp.faceNormal(state.bodies.get(on.n)!.body, (on.r as { index: number }).index);
    } catch (e) {
      if (e instanceof KernelFailure) return { ...out, shortest_mm: shortestMm, unknown: `the direction could not be read: ${e.detail}` };
      throw e;
    }
    if (!dir) return { ...out, shortest_mm: shortestMm, unknown: `face ${ref.role} of step ${ref.step} is curved: a direction is the normal of a flat face` };
  } else dir = unitOf(along);
  if (!dir) return { ...out, shortest_mm: shortestMm, unknown: "the direction is a zero vector" };
  let gap: DirectionalGap;
  try {
    gap = rp.gapAlong(A, B, dir, aFaces, bFaces);
  } catch (e) {
    if (e instanceof KernelFailure) return { ...out, along: dir, shortest_mm: shortestMm, unknown: `the gap along the direction could not be measured: ${e.detail}` };
    throw e;
  }
  if ("unknown" in gap) return { ...out, along: dir, shortest_mm: shortestMm, unknown: gap.unknown };
  return { ...out, along: dir, nominal_mm: gap.gap, shortest_mm: shortestMm, ...sides(gap.from, gap.to) };
}
