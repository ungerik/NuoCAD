// What a click in the view picks for Offset Plane and Plane at Angle (dialogs/planes.ts): the planes, faces, edges and
// corners pick.ts finds, and beside them a line of a finished sketch as an axis and a sketch's point to go through or turn
// about. A sketch entity under the pointer is ringed or traced by ReferenceOverlay, as Project's are.

import type { SketchView } from "../../ops/cadops";
import { curvePolyline, pickSketch } from "../../sketch/geom";
import { consumedSketches } from "../../ops/views";
import { planeDialogPatch } from "../dialogs/planePicks";
import { isPlaneDialog, putPick, type PlanePick } from "../dialogs/planes";
import { sketchName } from "../shell/features";
import { useReference, type ReferenceHover } from "../sketch/reference";
import { projector } from "../sketch/tools";
import { useStore } from "../store";
import type { Pick } from "./pick";
import { toWorld } from "./scene";
import { toScreen } from "./view";

/** The finished sketches the view shows (a sketch a feature used is hidden with it). */
export function shownSketches(): readonly SketchView[] {
  const snap = useStore.getState().snapshot;
  if (!snap) return [];
  const used = consumedSketches(snap.steps);
  return snap.sketches.filter((k) => k.finished && !used.has(k.stepId));
}

/** The sketch line (for an axis) or sketch point (for a point input) under (x, y), and how it is lit. */
function sketchPickAt(x: number, y: number): { pick: PlanePick; hover: ReferenceHover } | null {
  const s = useStore.getState();
  const d = s.dialog;
  if (!isPlaneDialog(d) || d.active === "base") return null;
  for (const k of shownSketches()) {
    const hit = pickSketch(k, projector(k), x, y, { points: d.active !== "axis", active: false });
    const name = (s.snapshot && sketchName(s.snapshot, k.stepId)) ?? "a sketch";
    if (d.active === "axis") {
      const line = hit?.kind === "curve" ? k.curves.find((c) => c.id === hit.id && c.type === "line") : undefined;
      if (!line) continue;
      const label = `line ${line.id} of ${name}`;
      const polyline = curvePolyline(k, line).flatMap((p) => toScreen(toWorld(k.frame, p).toArray() as [number, number, number]) ?? []);
      return { pick: { ref: { sketch: k.stepId, curve: line.id }, label }, hover: { x, y, label, polyline } };
    }
    const point = hit?.kind === "point" ? k.points.find((p) => p.id === hit.id) : undefined;
    const at = point && toScreen(toWorld(k.frame, point.pos).toArray() as [number, number, number]);
    if (point && at) {
      const label = `point ${point.id} of ${name}`;
      return { pick: { ref: { sketch: k.stepId, point: point.id }, label }, hover: { ...at, label } };
    }
  }
  return null;
}

/** The pointer over the view while a plane dialog is open; whether a sketch entity took it (nothing under it is lit). */
export function planeDialogHover(x: number, y: number): boolean {
  if (!isPlaneDialog(useStore.getState().dialog)) return false;
  const found = sketchPickAt(x, y);
  if (found || useReference.getState().hover) useReference.setState({ hover: found?.hover ?? null });
  return found !== null;
}

/** A click while a plane dialog is open: into its active input (`model`: what pick.ts finds there). Whether one is open. */
export function planeDialogClick(x: number, y: number, model: () => Pick | null): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (!isPlaneDialog(d)) return false;
  const own = sketchPickAt(x, y);
  const sel = own ? null : (model()?.sel ?? null);
  const patch = own ? putPick(d, own.pick) : sel && planeDialogPatch(d, sel);
  if (patch && "refused" in patch) s.say(patch.refused as string, true);
  else if (patch) s.patchDialog(patch);
  return true;
}
