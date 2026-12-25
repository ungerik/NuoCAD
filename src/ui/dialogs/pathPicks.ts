// What the Pipe, Sweep, Coil and Rib dialogs pick in the view (upstream ui-egui selection.rs:306-333, dialogs.rs:2932-2974 and
// :4015-4042 at b01cd951): path curves (a drawn planar curve or a 3D wire, toggled in the order clicked) and the sweep's
// profile regions (one sketch's; a region of another sketch starts over there); a coil's one profile region.

import { pickSketch, profileAt } from "../../sketch/geom";
import { pickKey, type ProfilePick } from "../../sketch/profiles";
import type { SketchView } from "../../ops/cadops";
import type { StepParams } from "../../runtime/protocol";
import { WALL_COMMANDS } from "../../ops/rib";
import { consumedSketches } from "../../ops/views";
export { consumedSketches };
import { pickWire } from "../sketch/wires";
import { projector, toSketch } from "../sketch/tools";
import { toScreen } from "../viewport/view";
import type { Dialog, PathPick } from "../store";

type PathDialog = Extract<Dialog, { kind: "pipe" | "sweep" }>;
type CoilDialog = Extract<Dialog, { kind: "coil" }>;
type RibDialog = Extract<Dialog, { kind: "rib" }>;

/** The sketches a Pipe, a Sweep, a Coil or a Rib dialog picks from, as the view shows them: its own first (the sweep's or the
 *  coil's profile sketch, the path's sketches), then every finished sketch no feature has used up. */
export function pathDialogSketches(d: PathDialog | CoilDialog | RibDialog, sketches: readonly SketchView[], used: ReadonlySet<string>): SketchView[] {
  const own = [...new Set([...((d.kind === "sweep" || d.kind === "coil") && d.sketch ? [d.sketch] : []), ...(d.kind !== "coil" ? d.path.map((p) => p.sketch) : [])])];
  const all = sketches.filter((k) => k.finished && (own.includes(k.stepId) || !used.has(k.stepId)));
  // In `own`'s order, not the design's: a click inside the profile's region is the profile sketch's even where an
  // earlier path sketch's region lies under it (sweepRegionAt takes the first sketch with a region there).
  const mine = own.flatMap((id) => all.filter((k) => k.stepId === id));
  return [...mine, ...all.filter((k) => !own.includes(k.stepId))];
}

/** The sketches features have used up, as the view and the picks take them. Beside the Rib dialog `rib` a sketch that only
 *  ribs and webs use still shows, so its other curves can carry the next one (upstream's consumed_sketches counts neither),
 *  and so does the one the step it edits stands on, whatever else uses it: its curves have to stay in the view to be picked
 *  again once Curves is cleared. */
export function usedUpSketches(steps: readonly StepParams[], rib?: { readonly editing?: string | undefined }): Set<string> {
  if (!rib) return consumedSketches(steps);
  const used = consumedSketches(steps.filter((s) => !WALL_COMMANDS.has(s.command)));
  const own = rib.editing === undefined ? undefined : steps.find((s) => s.stepId === rib.editing)?.params["sketch"];
  if (typeof own === "string") used.delete(own);
  return used;
}

/** The path curve under (x, y): a drawn planar curve or a 3D wire of one of `sketches`, not of the sweep's profile
 *  sketch (upstream skips those, so the click goes to what lies under it). A rib's and a web's walls stand along planar
 *  curves, construction ones too. */
export function pathCurveAt(d: PathDialog | RibDialog, sketches: readonly SketchView[], x: number, y: number): PathPick | null {
  const skip = d.kind === "sweep" ? d.sketch : null;
  for (const k of sketches) {
    if (k.stepId === skip) continue;
    const flat = pickSketch(k, projector(k), x, y, { points: false, active: false });
    if (flat?.kind === "curve" && (d.kind === "rib" || !k.curves.find((c) => c.id === flat.id)?.construction)) return { sketch: k.stepId, curve: flat.id };
    if (d.kind === "rib") continue;
    const wire = pickWire(k, toScreen, x, y, { active: false });
    if (wire?.kind === "curve") return { sketch: k.stepId, curve: wire.id };
  }
  return null;
}

/** The region under (x, y) for the Sweep's or the Coil's Profile: the profile sketch's first, then any shown sketch's. */
export function sweepRegionAt(sketches: readonly SketchView[], x: number, y: number): { sketch: SketchView; index: number } | null {
  for (const k of sketches) {
    const p = toSketch(k, x, y);
    const index = p ? profileAt(k, p) : null;
    if (index !== null) return { sketch: k, index };
  }
  return null;
}

/** The path with `p` added at the end, or taken out when it is on it. */
export function togglePath(path: readonly PathPick[], p: PathPick): PathPick[] {
  const same = (q: PathPick) => q.sketch === p.sketch && q.curve === p.curve;
  return path.some(same) ? path.filter((q) => !same(q)) : [...path, p];
}

/** The Sweep dialog's change for a click on region `index` of `sketch`: toggled in its sketch, or the start of a new
 *  selection in another sketch, whose curves leave the path (`defaults`: the regions the command takes by default). */
export function sweepRegionPatch(d: Extract<Dialog, { kind: "sweep" }>, sketch: SketchView, index: number, defaults: readonly ProfilePick[]): Partial<Dialog> {
  const pick = sketch.profiles[index]!.pick;
  if (sketch.stepId !== d.sketch) return { sketch: sketch.stepId, profiles: [pick], defaults, path: d.path.filter((p) => p.sketch !== sketch.stepId) };
  const key = pickKey(pick);
  const has = d.profiles.some((c) => pickKey(c) === key);
  return { profiles: has ? d.profiles.filter((c) => pickKey(c) !== key) : [...d.profiles, pick] };
}

/** The Coil dialog's change for a click on region `index` of `sketch`: a coil winds one profile, so it takes the place of
 *  the one picked before. */
export function coilRegionPatch(sketch: SketchView, index: number, defaults: readonly ProfilePick[]): Partial<Dialog> {
  return { sketch: sketch.stepId, profiles: [sketch.profiles[index]!.pick], defaults };
}
