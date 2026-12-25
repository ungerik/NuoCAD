// What a click in the view picks for Offset Plane and Plane at Angle (dialogs/planes.ts) and for the direction or axis of a
// pattern of bodies (dialogs/solidPattern.ts): the planes, faces, edges and
// corners pick.ts finds, and beside them a line of a finished sketch as an axis and a sketch's point to go through or turn
// about. A sketch entity under the pointer is ringed or traced by ReferenceOverlay, as Project's are.

import type { SketchView } from "../../ops/cadops";
import { curvePolyline, pickSketch } from "../../sketch/geom";
import { consumedSketches } from "../../ops/views";
import { planeDialogPatch } from "../dialogs/planePicks";
import { isPlaneDialog, putPick, type PlanePick } from "../dialogs/planes";
import { linePick, picksLine, sketchLinePick } from "../dialogs/solidPattern";
import { sketchName } from "../shell/features";
import { useReference, type ReferenceHover } from "../sketch/reference";
import { projector } from "../sketch/tools";
import { useStore, type Dialog } from "../store";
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

type Point = [number, number, number];

/** The sketch line (for an axis or a direction) or sketch point (for a point input) under (x, y), and how it is lit. */
function sketchPickAt(x: number, y: number): { pick: PlanePick; hover: ReferenceHover; line?: { sketch: string; curve: string; a: Point; b: Point } } | null {
  const s = useStore.getState();
  const d = s.dialog;
  if (!(isPlaneDialog(d) && d.active !== "base") && !picksLine(d)) return null;
  const lines = picksLine(d) || d.active === "axis";
  for (const k of shownSketches()) {
    const hit = pickSketch(k, projector(k), x, y, { points: !lines, active: false });
    const name = (s.snapshot && sketchName(s.snapshot, k.stepId)) ?? "a sketch";
    if (lines) {
      const line = hit?.kind === "curve" ? k.curves.find((c) => c.id === hit.id && c.type === "line") : undefined;
      if (!line) continue;
      const label = `line ${line.id} of ${name}`;
      const world = curvePolyline(k, line).map((p) => toWorld(k.frame, p).toArray() as Point);
      return { pick: { ref: { sketch: k.stepId, curve: line.id }, label }, hover: { x, y, label, polyline: world.flatMap((p) => toScreen(p) ?? []) }, line: { sketch: k.stepId, curve: line.id, a: world[0]!, b: world.at(-1)! } };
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

/** The pointer over the view while a plane dialog or a pattern's direction takes clicks; whether a sketch entity took it (nothing under it is lit). */
export function planeDialogHover(x: number, y: number): boolean {
  const d = useStore.getState().dialog;
  if (!isPlaneDialog(d) && !picksLine(d)) return false;
  const found = sketchPickAt(x, y);
  if (found || useReference.getState().hover) useReference.setState({ hover: found?.hover ?? null });
  return found !== null;
}

/** A click while a plane dialog is open or a pattern takes a direction or its axis: into the active input (`model`: what pick.ts finds there). Whether one took it. */
export function planeDialogClick(x: number, y: number, model: () => Pick | null): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (picksLine(d)) {
    const line = sketchPickAt(x, y), at = line ? null : model()?.sel;
    const patch = line?.line ? sketchLinePick(d, { ...line.line, label: line.pick.label }, line.line.a, line.line.b) : at && s.snapshot ? linePick(d, at, s.snapshot, s.meshes) : null;
    if (patch && "refused" in patch) s.say(patch.refused, true);
    else if (patch) s.patchDialog(patch as Partial<Dialog>);
    return true;
  }
  if (!isPlaneDialog(d)) return false;
  const own = sketchPickAt(x, y);
  const sel = own ? null : (model()?.sel ?? null);
  const patch = own ? putPick(d, own.pick) : sel && planeDialogPatch(d, sel);
  if (patch && "refused" in patch) s.say(patch.refused as string, true);
  else if (patch) s.patchDialog(patch);
  return true;
}
