// The open sketch's clicks and hover while Move/Copy is open (dialogs/sketchMove.ts has the rules): a curve or point
// under the pointer, as the sketch is drawn (the preview's, with the staged move), goes into the active input; a 3D
// curve or point too (upstream's entity_ids take wires). A copy the preview draws is not in the design yet and takes no
// pick. With Move Anchor on, a click places the handles: in the 3D Manipulator on a line as the sketch shows it, in
// space, or on the sketch's grid (sketch_move_ui.rs anchor_click; the rules in dialogs/sketchMove3d.ts).

import type { SketchView } from "../../ops/cadops";
import type { Vec3 } from "../../geom/types";
import { anchorOnGrid, anchorOnLine, anchorStep, pickIntoMove, placeAnchor, poseOf, shownLines } from "../dialogs/sketchMove";
import { anchorOnLine3, placeAnchor3, pose3Of, shownSegments3, sketchWorld } from "../dialogs/sketchMove3d";
import { useStore, type Sel } from "../store";
import { camera, gridStep, halfHeight } from "../viewport/camera";
import { rayAt, toScreen } from "../viewport/view";
import { sketchSelAt } from "./SketchOverlay";
import { projector, toSketch } from "./tools";

/** The open sketch as it is drawn: the preview's copy while one is shown. */
function drawn(sk: SketchView): SketchView {
  return useStore.getState().preview?.snapshot.sketches.find((k) => k.stepId === sk.stepId) ?? sk;
}

/** The curve or point under (x, y) that the dialog's active input can take, as the sketch is drawn. */
function hitAt(sk: SketchView, x: number, y: number): { kind: "skpoint" | "skcurve"; id: string } | null {
  const hit = sketchSelAt(drawn(sk), x, y, { midpoints: false });
  if (!hit || (hit.kind !== "skpoint" && hit.kind !== "skcurve")) return null;
  const known = (sk.wires ?? []).some((w) => w.id === hit.id) || (hit.kind === "skpoint" ? sk.points.some((q) => q.id === hit.id) : sk.curves.some((c) => c.id === hit.id));
  return known ? { kind: hit.kind, id: hit.id } : null;
}

/** What the pointer lights while Move/Copy is open: what a click there would pick; with Move Anchor on, nothing. */
export function sketchMoveHover(sk: SketchView, x: number, y: number): Sel | null {
  const d = useStore.getState().dialog;
  return d?.kind === "sketchMove" && d.anchor ? null : hitAt(sk, x, y);
}

/** The anchor's step at this zoom: a tenth of the sketch grid with Snap on and no modifier held (`free`). */
export function anchorStepNow(free: boolean): number {
  return anchorStep(gridStep(halfHeight(camera.get())).minor, useStore.getState().snap, free);
}

/** Where a press at (x, y) puts the anchor on a line the sketch shows (sketch_move_ui.rs anchor_on_line), or else on
 *  the grid when `grid` (anchor_click); null with neither. */
export function anchorUnder(sk: SketchView, x: number, y: number, free: boolean, grid = true): readonly [number, number] | null {
  const d = useStore.getState().dialog;
  const on = toSketch(sk, x, y);
  if (d?.kind !== "sketchMove" || !on) return null;
  const pose = poseOf(d, sk);
  if (typeof pose === "string") return null;
  const step = anchorStepNow(free);
  const screen = projector(sk);
  return anchorOnLine(shownLines(d, sk, pose), { x, y }, on, (q) => screen(q), step) ?? (grid ? anchorOnGrid(on, step) : null);
}

/** The view ray through (x, y), as arrays. */
export function viewRay(x: number, y: number): { origin: Vec3; direction: Vec3 } {
  const r = rayAt(x, y);
  return { origin: [r.origin.x, r.origin.y, r.origin.z], direction: [r.direction.x, r.direction.y, r.direction.z] };
}

/** Where a press at (x, y) puts the 3D Manipulator's anchor on a line the sketch shows (anchor_on_line), or else on the
 *  sketch's grid when `grid` (anchor_on_grid); null with neither. */
export function anchorUnder3(sk: SketchView, x: number, y: number, free: boolean, grid = true): Vec3 | null {
  const d = useStore.getState().dialog;
  if (d?.kind !== "sketchMove") return null;
  const pose = pose3Of(d, sk);
  if (typeof pose === "string") return null;
  const step = anchorStepNow(free);
  const onLine = anchorOnLine3(shownSegments3(d, sk, pose), { x, y }, viewRay(x, y), toScreen, step);
  if (onLine || !grid) return onLine;
  const on = toSketch(sk, x, y);
  return on ? sketchWorld(sk, anchorOnGrid(on, step)) : null;
}

/** A click in the open sketch while Move/Copy is open: into its active input, or with Move Anchor on the anchor's
 *  new place (the click changes no pick). `free`: Alt or Ctrl/Cmd held, which frees the anchor from its step. */
export function sketchMoveClick(sk: SketchView, x: number, y: number, free = false): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "sketchMove") return;
  if (d.anchor && d.spatial) {
    const at = anchorUnder3(sk, x, y, free);
    const patch = at ? placeAnchor3(d, sk, at) : null;
    if (patch) s.patchDialog(patch as never);
    return;
  }
  if (d.anchor) {
    const at = anchorUnder(sk, x, y, free);
    const patch = at ? placeAnchor(d, sk, at) : null;
    if (patch) s.patchDialog(patch as never);
    return;
  }
  const hit = hitAt(sk, x, y);
  if (!hit) return;
  const r = pickIntoMove(d, sk, hit);
  if (typeof r === "string") return s.say(r, true);
  s.patchDialog(r as never);
}
