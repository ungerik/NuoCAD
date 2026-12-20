// The frames a step reads another component's geometry through (step A2, "Frames, as upstream at `b01cd951`" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/doc/src/assembly.rs common_ancestor,
// component_transform_in, crates/doc/src/face_anchor.rs capture_face_anchor, crates/engine/src/cmd/features.rs
// cross_component_profile_frame_for, crates/doc/src/eval.rs ReadFrames). W(c) is a component's world transform through
// its first placement and its parents' first placements; the root and a component placed nowhere stand at the identity.
//
// The rules, by what a step reads and where its component stands, each with upstream's own condition:
// - Live: inv(W(reader)) · W(source), taken at every replay (replay.ts relativeFrame): every read no rule below records,
//   a projection of another component's body geometry among them (upstream LinkPlacement, read between the placements
//   at every rebuild), and every read of a step that records no frame (one written before frames were recorded).
// - Frozen at the pick (pickFrame): a step of any component but the root records inv(W(reader)) · W(source) when it is
//   made, for a sketch on another component's face (upstream capture_face_anchor: `author != 0 && author != source`) and
//   a projection of another component's sketch (capture_link_sketch_placements), a parent reading its child included,
//   so moving either part later leaves what it built where it was in its own part.
// - Pinned at the To pick (toPickFrame, upstream pin_picked_placements_in / PickedPlacement): an extrude To another
//   component's face or corner records the same transform for a reader in the root too.
// - The reader's frame captured (profileFrame): an extrude of another component's sketch made below the lowest component
//   holding both (upstream cross_component_profile_frame_for: not by that ancestor itself) records its own component's
//   transform in the ancestor; replay reads the sketch through inv(captured) · (the sketch's component in the ancestor,
//   live), so the body follows the sketch's component and not its own.

import { IDENTITY_MAT, invertRigid, MAX_PLACEMENT_DEPTH, mulMat, type Mat34 } from "../geom/placement.js";
import { ROOT_COMPONENT } from "../log/document.js";
import { componentInstances, type OccurrenceState } from "./occurrences.js";

type Occurrences = ReadonlyMap<string, Readonly<OccurrenceState>>;
type Components = ReadonlyMap<string, { readonly parent: string }>;

/** W(c): where component `c`'s first placement (through its parents' first placements) puts it in the world. */
export function worldOf(occurrences: Occurrences, c: string): Mat34 {
  if (c === ROOT_COMPONENT) return IDENTITY_MAT;
  return componentInstances(occurrences).get(c)?.[0]?.world ?? IDENTITY_MAT;
}

/** `c` and the components above it, up to the root (upstream component_ancestors), by each component's parent. */
function ancestors(components: Components, c: string): string[] {
  const chain = [c];
  for (let k = 0; k < MAX_PLACEMENT_DEPTH && c !== ROOT_COMPONENT; k++) {
    const parent = components.get(c)?.parent ?? ROOT_COMPONENT;
    if (chain.includes(parent)) break;
    chain.push(parent);
    c = parent;
  }
  if (!chain.includes(ROOT_COMPONENT)) chain.push(ROOT_COMPONENT);
  return chain;
}

/** The lowest component holding both `a` and `b` (upstream common_ancestor): the root when they share no closer one. */
export function commonAncestor(components: Components, a: string, b: string): string {
  if (a === ROOT_COMPONENT || b === ROOT_COMPONENT) return ROOT_COMPONENT;
  if (a === b) return a;
  const above = ancestors(components, a);
  return ancestors(components, b).find((c) => above.includes(c)) ?? ROOT_COMPONENT;
}

/** Component `c`'s transform in its ancestor `ancestor` (upstream component_transform_in): inv(W(ancestor)) · W(c). */
export function transformIn(occurrences: Occurrences, c: string, ancestor: string): Mat34 {
  if (c === ancestor) return IDENTITY_MAT;
  return mulMat(invertRigid(worldOf(occurrences, ancestor)), worldOf(occurrences, c));
}

/** Whether a read by `reader` of `source`'s geometry is made below their lowest common component: such a read records
 *  its frame when it is made. One within a component, or by the common ancestor itself, stays live. */
export function readsBelowAncestor(components: Components, reader: string, source: string): boolean {
  return reader !== source && reader !== commonAncestor(components, reader, source);
}

/** What a pick made now by a step of `reader` on `source`'s face or sketch records (frozen at the pick, upstream
 *  FaceAnchor.placement and Link.sketch_placements): the whole source-to-reader transform inv(W(reader)) · W(source), or
 *  null for a reader in the root or in the source's own component (upstream never captures for `author == 0`).
 *  Recorded even when it is the identity: the parts were where they stand when the step was made. */
export function pickFrame(state: { readonly occurrences: Occurrences }, reader: string, source: string): Mat34 | null {
  if (reader === ROOT_COMPONENT || reader === source) return null;
  return mulMat(invertRigid(worldOf(state.occurrences, reader)), worldOf(state.occurrences, source));
}

/** What an extrude's To pick made now by a step of `reader` on `source`'s face or corner records (upstream
 *  PickedPlacement, pin_picked_placements_in, which pins every other component, for a reader in the root too):
 *  inv(W(reader)) · W(source), or null for a pick in the reader's own component. */
export function toPickFrame(state: { readonly occurrences: Occurrences }, reader: string, source: string): Mat34 | null {
  if (reader === source) return null;
  return mulMat(invertRigid(worldOf(state.occurrences, reader)), worldOf(state.occurrences, source));
}

/** What an extrude of `owner`'s sketch made now by a step of `consumer` records (upstream Feature::profile_frame):
 *  `consumer`'s transform in the lowest component holding both, or null when it reads the sketch live. */
export function profileFrame(state: { readonly occurrences: Occurrences; readonly components: Components }, consumer: string, owner: string): Mat34 | null {
  if (!readsBelowAncestor(state.components, consumer, owner)) return null;
  return transformIn(state.occurrences, consumer, commonAncestor(state.components, consumer, owner));
}

/** The transform a recorded profile frame reads `owner`'s sketch through for a step of `consumer` (upstream
 *  ReadFrames::relative): inv(captured) · (owner in the common ancestor, live). */
export function capturedProfileRel(state: { readonly occurrences: Occurrences; readonly components: Components }, captured: Mat34, consumer: string, owner: string): Mat34 {
  return mulMat(invertRigid(captured), transformIn(state.occurrences, owner, commonAncestor(state.components, consumer, owner)));
}

/** A recorded frame read from a step's `decided`: twelve finite numbers, else null (a log written by hand). */
export function recordedFrame(v: unknown): Mat34 | null {
  return Array.isArray(v) && v.length === 12 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : null;
}
