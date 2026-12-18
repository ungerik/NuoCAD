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
  const touching = d.inner || d.distance <= Math.max(tolerance, MIN_LENGTH_MM);
  if (!touching) return { overlap: null, distance: clamped(d, tolerance), unchecked: null };
  if (!rp.measure(a).closed || !rp.measure(b).closed) return { overlap: null, distance: d.inner ? null : clamped(d, tolerance), unchecked: OPEN_BODY_NOT_CHECKED };
  let shared: SharedVolume | null;
  try {
    shared = rp.overlapOf(a, b);
  } catch (e) {
    if (e instanceof KernelFailure) return { overlap: null, distance: d.inner ? null : clamped(d, tolerance), unchecked: `the overlap could not be worked out: ${e.detail}` };
    throw e;
  }
  if (shared && shared.volume_mm3 >= minVolume && shared.volume_mm3 > 0) return { overlap: shared, distance: null, unchecked: null };
  if (shared && shared.volume_mm3 > 0) return { overlap: shared, distance: { distance: 0, from: shared.center, to: shared.center, inner: false }, unchecked: null };
  return { overlap: null, distance: clamped(d, tolerance), unchecked: null };
}

/** Whether two boxes, each grown by `grow` mm on every side, meet. */
export function boxesMeet(a: { readonly min: Vec3; readonly max: Vec3 }, b: { readonly min: Vec3; readonly max: Vec3 }, grow: number): boolean {
  for (let k = 0; k < 3; k++) if (a.min[k]! - grow > b.max[k]! + grow || b.min[k]! - grow > a.max[k]! + grow) return false;
  return true;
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
