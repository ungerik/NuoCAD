// What a click in the view picks for the dialogs of construction planes, axes and points (dialogs/planes.ts, datums.ts) and
// for the direction or axis of a pattern of bodies (dialogs/solidPattern.ts): what pick.ts finds, and beside it the lines,
// curves and points of finished sketches where the input takes them. A sketch entity under the pointer is ringed or traced by ReferenceOverlay, as Project's are.

import type { SketchView } from "../../ops/cadops";
import { curvePolyline, pickSketch } from "../../sketch/geom";
import { consumedSketches } from "../../ops/views";
import { dialogSketchTakes, planeDialogPatch, sketchPatch } from "../dialogs/planePicks";
import { isPlaneDialog, type PlanePick } from "../dialogs/planes";
import { planeTool } from "../dialogs/splitCalls";
import { linePick, picksLine, sketchLinePick } from "../dialogs/solidPattern";
import { sketchName } from "../shell/features";
import { useReference, type ReferenceHover } from "../sketch/reference";
import { projector } from "../sketch/tools";
import { useStore, type Dialog, type Sel } from "../store";
import type { Pick } from "./pick";
import { pickWire } from "../sketch/wires";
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

interface SketchPick {
  readonly pick: PlanePick;
  readonly hover: ReferenceHover;
  /** A straight line's ends, which give a pattern its direction. */
  readonly line?: { readonly sketch: string; readonly curve: string; readonly a: Point; readonly b: Point };
}

/** The sketch curve or point under (x, y) that the dialog's active input takes, and how it is lit. */
function sketchPickAt(x: number, y: number): SketchPick | null {
  const s = useStore.getState();
  const d = s.dialog;
  const takes = picksLine(d) ? ["line"] : isPlaneDialog(d) ? dialogSketchTakes(d) : [];
  if (!takes.length) return null;
  const points = takes.includes("point"), curves = takes.some((t) => t !== "point");
  for (const k of shownSketches()) {
    const flat = pickSketch(k, projector(k), x, y, { points, curves, active: false });
    const wire = flat || !curves ? null : pickWire(k, toScreen, x, y, { active: false });
    const hit = flat ?? (wire?.kind === "curve" ? wire : null);
    if (!hit) continue;
    const name = (s.snapshot && sketchName(s.snapshot, k.stepId)) ?? "a sketch";
    if (hit.kind === "point") {
      const point = k.points.find((p) => p.id === hit.id)!;
      const at = toScreen(toWorld(k.frame, point.pos).toArray() as Point), label = `point ${point.id} of ${name}`;
      if (at) return { pick: { ref: { sketch: k.stepId, point: point.id }, label }, hover: { ...at, label } };
      continue;
    }
    const curve = wire ? null : k.curves.find((c) => c.id === hit.id)!;
    const world = curve ? curvePolyline(k, curve).map((p) => toWorld(k.frame, p).toArray() as Point) : k.wires!.find((w) => w.id === hit.id)!.pts.map((p) => [...p] as Point);
    const type = curve ? (curve.type === "arc" ? "circle" : curve.type) : world.length === 2 ? "line" : "wire";
    if (!takes.some((t) => t === "curve" || t === type)) continue;
    const label = `${type === "line" ? "line" : "curve"} ${hit.id} of ${name}`;
    return {
      pick: { ref: { sketch: k.stepId, curve: hit.id }, label },
      hover: { x, y, label, polyline: world.flatMap((p) => toScreen(p) ?? []) },
      ...(type === "line" ? { line: { sketch: k.stepId, curve: hit.id, a: world[0]!, b: world.at(-1)! } } : {}),
    };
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
  const own = sketchPickAt(x, y);
  return takeForPlane(own, own ? null : model);
}

/** An item of the model picked into the active input of a plane dialog, or a pattern's direction or axis. Whether one took it. */
export const takePlanePick = (p: Pick | null): boolean => takeForPlane(null, () => p);

function takeForPlane(own: ReturnType<typeof sketchPickAt>, model: (() => Pick | null) | null): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (picksLine(d)) {
    const at = model?.()?.sel;
    const patch = own?.line ? sketchLinePick(d, { ...own.line, label: own.pick.label }, own.line.a, own.line.b) : at && s.snapshot ? linePick(d, at, s.snapshot, s.meshes) : null;
    if (patch && "refused" in patch) s.say(patch.refused, true);
    else if (patch) s.patchDialog(patch as Partial<Dialog>);
    return true;
  }
  if (!isPlaneDialog(d)) return false;
  const on = model?.() ?? null;
  const patch = own ? sketchPatch(d, own.pick) : on && planeDialogPatch(d, on.sel, { point: on.point.toArray() as Point, placement: on.placement });
  if (patch && "refused" in patch) s.say(patch.refused as string, true);
  else if (patch) s.patchDialog(patch);
  return true;
}

/** An origin plane or a construction plane picked, in the view, the browser or the timeline, while Mirror takes its
 *  plane; whether it was one. */
export function mirrorPlanePick(sel: Sel): boolean {
  const s = useStore.getState();
  const plane = s.dialog?.kind === "mirrorBodies" && s.dialog.active === "plane" ? planeTool(sel, s.snapshot) : null;
  if (plane?.kind !== "plane") return false;
  s.patchDialog({ plane: { value: plane.value, label: sel.kind === "plane" ? sel.name : plane.label } });
  return true;
}
