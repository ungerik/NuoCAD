// The frames a step reads another component's geometry through (step A2, "Frames, as upstream at `b01cd951`" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/doc/src/assembly.rs common_ancestor,
// component_transform_in, crates/doc/src/face_anchor.rs capture_face_anchor, crates/engine/src/cmd/features.rs
// cross_component_profile_frame_for, crates/doc/src/eval.rs ReadFrames). W(c) is a component's world transform through
// its first placement and its parents' first placements (occurrences.ts componentWorld: upstream occurrence_of, the
// first occurrence in the design's order); the root and a component placed nowhere stand at the identity. A reference's
// `path` names another placement of its source instead (sourceWorld, upstream EmbossFace::component_frame).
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
import { conflictKey, ROOT_COMPONENT, type EntityRef, type Folded, type FoldedStep } from "../log/document.js";
import { motionRefs } from "./bodyMotion.js";
import { planeRefOf } from "./constructplane.js";
import { parseToObject } from "./extent.js";
import { componentWorld, firstOccurrence, pathWorld, type OccurrenceState } from "./occurrences.js";
import { parseFacePlane } from "./sketchplane.js";

type Occurrences = ReadonlyMap<string, Readonly<OccurrenceState>>;

/** W(c): where component `c` stands in the world through its first placement and its parents' first placements
 *  (occurrences.ts componentWorld, upstream component_transform). */
export function worldOf(occurrences: Occurrences, c: string): Mat34 {
  return componentWorld(occurrences, c);
}

/** Where the geometry a reference reads stands in the world: the placement its `path` names (pathWorld, upstream
 *  EmbossFace::component_frame), else its component's first placement (W). Throws a RangeError with upstream's reason
 *  for a path that names no placement of `c`. */
export function sourceWorld(occurrences: Occurrences, c: string, path?: readonly string[]): Mat34 {
  if (!path) return componentWorld(occurrences, c);
  const at = pathWorld(occurrences, c, path);
  if ("error" in at) throw new RangeError(at.error);
  return at.world;
}

/** `c` and the components above it, up to the root (upstream component_ancestors): each through its first occurrence's
 *  parent. */
export function ancestors(occurrences: Occurrences, c: string): string[] {
  const chain = [c];
  for (let k = 0; k < MAX_PLACEMENT_DEPTH && c !== ROOT_COMPONENT; k++) {
    const o = firstOccurrence(occurrences, c);
    if (!o || chain.includes(o.parent)) break;
    chain.push(o.parent);
    c = o.parent;
  }
  return chain;
}

/** The lowest component holding both `a` and `b` (upstream common_ancestor): the root when they share no closer one. */
export function commonAncestor(occurrences: Occurrences, a: string, b: string): string {
  if (a === ROOT_COMPONENT || b === ROOT_COMPONENT) return ROOT_COMPONENT;
  if (a === b) return a;
  const above = ancestors(occurrences, a);
  return ancestors(occurrences, b).find((c) => above.includes(c)) ?? ROOT_COMPONENT;
}

/** Whether a body of component `from` that becomes part of a body of `into` goes from places the result does not reach:
 *  `from`, or a component that holds it below their lowest common component, is placed more than once, and the result
 *  stands where the first of those placements is. */
export function losesPlacements(occurrences: Occurrences, from: string, into: string): boolean {
  if (from === into) return false;
  const top = commonAncestor(occurrences, into, from);
  const chain = ancestors(occurrences, from);
  const below = chain.slice(0, Math.max(0, chain.indexOf(top)));
  return below.some((c) => [...occurrences.values()].filter((o) => o.component === c).length > 1);
}

/** What losesPlacements reads of `components`: each one's chain up to the root, with the components placed more than once
 *  marked. Null when it holds for no two of them, as none, nor any that holds one, is placed twice. */
export function placementChains(occurrences: Occurrences, components: Iterable<string>): Map<string, [string, boolean][]> | null {
  const placed = new Map<string, number>();
  for (const o of occurrences.values()) placed.set(o.component, (placed.get(o.component) ?? 0) + 1);
  const chains = new Map([...new Set(components)].map((c) => [c, ancestors(occurrences, c).map((a): [string, boolean] => [a, (placed.get(a) ?? 0) > 1])]));
  return chains.size > 1 && [...chains.values()].some((chain) => chain.some(([, twice]) => twice)) ? chains : null;
}

/** Why a step of `command` may not use up body `name` there (losesPlacements): solid.combine in upstream's words (eval.rs
 *  Combine), any other join in NuoCAD's own, as upstream lets those through. */
export function losesPlacementsText(command: string, name: string): string {
  const what = `\`${name}\` is placed more than once, and`;
  if (command === "solid.combine") return `${what} combining it would remove all of its placements: keep the tools`;
  return `${what} this join would remove all of its placements: name the target bodies without it${command === "solid.emboss" ? "" : ", or make a new body"}`;
}

/** Component `c`'s transform in its ancestor `ancestor` (upstream component_transform_in): inv(W(ancestor)) · W(c). */
export function transformIn(occurrences: Occurrences, c: string, ancestor: string): Mat34 {
  if (c === ancestor) return IDENTITY_MAT;
  return mulMat(invertRigid(worldOf(occurrences, ancestor)), worldOf(occurrences, c));
}

/** Whether a read by `reader` of `source`'s geometry is made below their lowest common component: such a read records
 *  its frame when it is made. One within a component, or by the common ancestor itself, stays live. */
export function readsBelowAncestor(occurrences: Occurrences, reader: string, source: string): boolean {
  return reader !== source && reader !== commonAncestor(occurrences, reader, source);
}

/** What a pick made now by a step of `reader` on `source`'s face or sketch records (frozen at the pick, upstream
 *  FaceAnchor.placement and Link.sketch_placements): the whole source-to-reader transform inv(W(reader)) · (the
 *  source's placement: the one `path` names, else its first), or null for a reader in the root or in the source's own
 *  component (upstream never captures for `author == 0`). Recorded even when it is the identity: the parts were where
 *  they stand when the step was made. */
export function pickFrame(state: { readonly occurrences: Occurrences }, reader: string, source: string, path?: readonly string[]): Mat34 | null {
  if (reader === ROOT_COMPONENT || reader === source) return null;
  return mulMat(invertRigid(worldOf(state.occurrences, reader)), sourceWorld(state.occurrences, source, path));
}

/** What an extrude's To pick made now by a step of `reader` on `source`'s face or corner records (upstream
 *  PickedPlacement, pin_picked_placements_in, which pins every other component, for a reader in the root too):
 *  inv(W(reader)) · W(source), or null for a pick in the reader's own component. */
export function toPickFrame(state: { readonly occurrences: Occurrences }, reader: string, source: string): Mat34 | null {
  if (reader === source) return null;
  return mulMat(invertRigid(worldOf(state.occurrences, reader)), worldOf(state.occurrences, source));
}

/** The one reference of a step whose placement it records when it is picked in another component, and the `decided` key
 *  it stands under: the face or plane a sketch lies on, a mirror's face, an extrude's To face or corner. */
export function placedPick(step: Pick<FoldedStep, "command" | "params">): { readonly ref: EntityRef; readonly key: "placement" | "to_placement" } | null {
  const p = step.params;
  if (step.command === "sketch.create" || step.command === "solid.mirror") {
    const ref = step.command === "solid.mirror" ? motionRefs(step.command, p)[0]?.ref : (planeRefOf(p["plane"]) ?? parseFacePlane(p["plane"]));
    return ref ? { ref, key: "placement" } : null;
  }
  const to = step.command === "solid.extrude" ? parseToObject(p["to"]) : null;
  return !to || "point" in to ? null : { ref: "face" in to ? to.face : to.vertex, key: "to_placement" };
}

/** The placement recorded for `ref`, the face, plane or corner a step reads in another component: the step's own
 *  (`decided[key]`) or, when a rebind answered the reference, the one of that pick, which may be a third component's. A
 *  sketch's answer that recorded none (null is one: read live) leaves the sketch the placement it was made with. */
export function pickedPlacement(folded: Pick<Folded, "resolutions">, step: FoldedStep, ref: EntityRef, key: "placement" | "to_placement"): readonly number[] | null | undefined {
  const answer = folded.resolutions.get(conflictKey(step.stepId, ref));
  const own = step.decided?.[key] as readonly number[] | undefined;
  if (!answer || !("rebind" in answer)) return own;
  return answer.placement === undefined && step.command === "sketch.create" ? own : answer.placement;
}

/** What an extrude of `owner`'s sketch made now by a step of `consumer` records (upstream Feature::profile_frame):
 *  `consumer`'s transform in the lowest component holding both, or null when it reads the sketch live. */
export function profileFrame(state: { readonly occurrences: Occurrences }, consumer: string, owner: string): Mat34 | null {
  if (!readsBelowAncestor(state.occurrences, consumer, owner)) return null;
  return transformIn(state.occurrences, consumer, commonAncestor(state.occurrences, consumer, owner));
}

/** The transform a recorded profile frame reads `owner`'s sketch through for a step of `consumer` (upstream
 *  ReadFrames::relative): inv(captured) · (owner in the common ancestor, live). */
export function capturedProfileRel(state: { readonly occurrences: Occurrences }, captured: Mat34, consumer: string, owner: string): Mat34 {
  return mulMat(invertRigid(captured), transformIn(state.occurrences, owner, commonAncestor(state.occurrences, consumer, owner)));
}

/** A recorded frame read from a step's `decided`: twelve finite numbers, else null (a log written by hand). */
export function recordedFrame(v: unknown): Mat34 | null {
  return Array.isArray(v) && v.length === 12 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : null;
}
