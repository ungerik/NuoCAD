// What a sketch is called, in the app (src/ui/shell/features.ts) and in what an agent reads of a selection (selection.ts).

import type { SketchView } from "../ops/cadops.js";
import type { Snapshot } from "../runtime/protocol.js";

/** Each sketch's name by its sketch.create step id: the name the step was given, else Sketch<n> by its place among the
 *  sketches. */
export function sketchNames(snap: Pick<Snapshot, "steps" | "sketches">): Map<string, string> {
  const given = new Map<string, string>();
  for (const s of snap.steps) if (s.command === "sketch.create" && typeof s.params["name"] === "string") given.set(s.stepId, s.params["name"]);
  return new Map(snap.sketches.map((k, i) => [k.stepId, given.get(k.stepId) ?? `Sketch${i + 1}`]));
}

/** Whether a sketch has the curve or the point `id`; a 3D wire counts as either (one drawn at a point is a point). */
export const hasPart = (k: SketchView | undefined, kind: "curve" | "point", id: string): boolean =>
  k !== undefined && [...(kind === "curve" ? k.curves : k.points), ...(k.wires ?? [])].some((x) => x.id === id);
