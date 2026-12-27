// What the selection stands for to a command that starts from it: the component of a placement, the sketch of a region or
// curve, the bodies in a placed component. Menus, keys and the ribbon read it the same way.

import { ROOT_COMPONENT } from "../log/document";
import type { SketchView } from "../ops/cadops";
import type { OccurrenceView } from "../ops/occurrences";
import type { Snapshot } from "../runtime/protocol";
import type { ProfilePick } from "../sketch/profiles";
import { bodiesIn, occurrenceAt } from "../view/places";
import type { PathPick, Sel } from "./store";

/** The finished sketch an item is part of. */
export const sketchOfSel = (x: Sel): string | null => (x.kind === "region" || x.kind === "excurve" || x.kind === "expoint" ? x.sketch : null);

/** The component selected first, by its row or as one of its placements. */
export function pickedComponent(selection: readonly Sel[], snap: Snapshot): string | null {
  for (const x of selection) {
    const id = x.kind === "component" ? x.id : x.kind === "occurrence" ? occurrenceAt(x.path, snap)?.component : undefined;
    if (id !== undefined && id !== ROOT_COMPONENT) return id;
  }
  return null;
}

/** The placements selected, one that stands at several of them once. */
export function pickedPlaces(selection: readonly Sel[], snap: Snapshot | null): { readonly occurrence: OccurrenceView; readonly path: readonly string[] }[] {
  const out = new Map<string, { occurrence: OccurrenceView; path: readonly string[] }>();
  for (const x of selection) {
    const occurrence = x.kind === "occurrence" && snap ? occurrenceAt(x.path, snap) : undefined;
    if (x.kind === "occurrence" && occurrence && !out.has(occurrence.id)) out.set(occurrence.id, { occurrence, path: x.path });
  }
  return [...out.values()];
}

/** The placement selected first. */
export const pickedPlace = (selection: readonly Sel[], snap: Snapshot): ReturnType<typeof pickedPlaces>[number] | null => pickedPlaces(selection, snap)[0] ?? null;

/** The selection with the bodies of a placed component in its place, for a command that takes bodies. */
export function withBodies(selection: readonly Sel[], snap: Snapshot | null): Sel[] {
  return selection.flatMap((x): Sel[] => (x.kind === "occurrence" && snap ? bodiesIn(x.path, snap).map((body) => ({ kind: "body", body })) : [x]));
}

/** The bodies selected, whole or by a face or an edge. */
export function pickedBodies(selection: readonly Sel[]): string[] {
  return [...new Set(selection.flatMap((x) => (x.kind === "body" || x.kind === "face" || x.kind === "edge" ? [x.body] : [])))];
}

/** The regions selected, as a dialog's Profile input takes them: those of the first one's sketch; null without any. */
export function pickedRegions(selection: readonly Sel[], snap: Snapshot): { readonly sketch: SketchView; readonly profiles: ProfilePick[] } | null {
  const first = selection.find((x) => x.kind === "region");
  const sketch = first && snap.sketches.find((k) => k.stepId === first.sketch);
  if (!sketch) return null;
  const profiles = selection.flatMap((x) => (x.kind === "region" && x.sketch === sketch.stepId ? (sketch.profiles[x.index]?.pick ?? []) : []));
  return profiles.length ? { sketch, profiles } : null;
}

/** The curves of finished sketches selected, as a dialog's path takes them; `planar`: without 3D curves. */
export function pickedCurves(selection: readonly Sel[], snap: Snapshot, planar = false): PathPick[] {
  const flat = (x: { readonly sketch: string; readonly id: string }) => snap.sketches.some((k) => k.stepId === x.sketch && k.curves.some((c) => c.id === x.id));
  return selection.flatMap((x) => (x.kind === "excurve" && (!planar || flat(x)) ? [{ sketch: x.sketch, curve: x.id }] : []));
}
