// What the Pipe and Sweep dialogs pick in the view (upstream ui-egui selection.rs:306-333, dialogs.rs:2932-2974 and
// :4015-4042 at b01cd951): path curves (a drawn planar curve or a 3D wire, toggled in the order clicked) and the sweep's
// profile regions (one sketch's; a region of another sketch starts over there).

import { pickSketch, profileAt } from "../../sketch/geom";
import { pickKey, type ProfilePick } from "../../sketch/profiles";
import type { SketchView } from "../../ops/cadops";
import { pickWire } from "../sketch/wires";
import { projector, toSketch } from "../sketch/tools";
import { toScreen } from "../viewport/view";
import type { Dialog, PathPick } from "../store";

type PathDialog = Extract<Dialog, { kind: "pipe" | "sweep" }>;

/** The steps whose sketch a feature has used up: hidden from the view and not offered by default. */
const CONSUMING = new Set(["solid.extrude", "solid.emboss", "solid.engrave", "solid.sweep"]);

export function consumedSketches(steps: readonly { readonly command: string; readonly retracted?: boolean; readonly params: Readonly<Record<string, unknown>> }[]): Set<string> {
  return new Set(steps.filter((s) => CONSUMING.has(s.command) && !s.retracted).map((s) => String(s.params["sketch"])));
}

/** The sketches a Pipe or a Sweep dialog picks from, as the view shows them: its own first (the sweep's profile sketch,
 *  the path's sketches), then every finished sketch no feature has used up. */
export function pathDialogSketches(d: PathDialog, sketches: readonly SketchView[], used: ReadonlySet<string>): SketchView[] {
  const own = [...new Set([...(d.kind === "sweep" && d.sketch ? [d.sketch] : []), ...d.path.map((p) => p.sketch)])];
  const all = sketches.filter((k) => k.finished && (own.includes(k.stepId) || !used.has(k.stepId)));
  // In `own`'s order, not the design's: a click inside the profile's region is the profile sketch's even where an
  // earlier path sketch's region lies under it (sweepRegionAt takes the first sketch with a region there).
  const mine = own.flatMap((id) => all.filter((k) => k.stepId === id));
  return [...mine, ...all.filter((k) => !own.includes(k.stepId))];
}

/** The path curve under (x, y): a drawn planar curve or a 3D wire of one of `sketches`, not of the sweep's profile
 *  sketch (upstream skips those, so the click goes to what lies under it). */
export function pathCurveAt(d: PathDialog, sketches: readonly SketchView[], x: number, y: number): PathPick | null {
  const skip = d.kind === "sweep" ? d.sketch : null;
  for (const k of sketches) {
    if (k.stepId === skip) continue;
    const flat = pickSketch(k, projector(k), x, y, { points: false, active: false });
    if (flat?.kind === "curve" && !k.curves.find((c) => c.id === flat.id)?.construction) return { sketch: k.stepId, curve: flat.id };
    const wire = pickWire(k, toScreen, x, y, { active: false });
    if (wire?.kind === "curve") return { sketch: k.stepId, curve: wire.id };
  }
  return null;
}

/** The region under (x, y) for the Sweep's Profile: the profile sketch's first, then any shown sketch's. */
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
