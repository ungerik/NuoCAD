// Canvases under the pointer (docs/plans/2026-12-13-plan-scans.md, P4): which canvas a click picks, dragging a selected
// canvas on its plane (a live ghost while it moves, canvas.edit `center` on release, Esc or a cancelled pointer drops
// it; with its Edit card open the drag moves the card's Center fields instead, which land with the card's other
// changes), and the Calibrate and Straighten dialogs' point picks (browser_canvas.rs:1366-1424: the click ray on the
// canvas's plane, within 5% of the image, as a point on that plane in mm; NuoCAD snaps it to a sketch point within
// 8 px). A canvas never takes a click from the sketch's own geometry or from a body face in front of it: the Viewport
// asks here only after those.

import type { Vec2 } from "../../kernel/types";
import type { CanvasView } from "../../ops/canvas";
import { canvasById, canvasList } from "../canvasActions";
import { ANCHORED_TIP, canvasHit, canvasUnder, draggedCenter, LOCKED_TIP, PICK_MARGIN, placedCorners, placementRefusal, pointsOnPlane, rayOnPlane, roundTo, snapNear, stateOf, useCanvasGhost, useCanvasPointer, type CanvasHit, type Ray3 } from "../canvases";
import { dropTracePicks, traceRegionPick } from "../canvasTracePreview";
import { editCardCenter, editCardMoved, editPreview, placementOpen, replaceTraceRegion, takePoint, type EditCanvasState } from "../dialogs/canvas";
import { onDesignLeft, useStore } from "../store";
import { cutDesign } from "../section/shown";
import { cutAway } from "../../view/section";
import { camera } from "./camera";
import { pixelSize, rayAt, toScreen } from "./view";
import { reloadOnHotUpdate } from "../hot";
import { toLocal } from "../../geom/frame";

function rayOf(x: number, y: number): Ray3 {
  const r = rayAt(x, y);
  return { origin: [r.origin.x, r.origin.y, r.origin.z], direction: [r.direction.x, r.direction.y, r.direction.z] };
}

/** The visible canvas under a viewport pixel (the front one), or null. A canvas a dialog or a drag stands in for is
 *  picked where it is drawn now. */
export function canvasAt(x: number, y: number): CanvasHit | null {
  const ghost = useCanvasGhost.getState().ghost;
  const list = canvasList().map((v) => (ghost?.id === v.id ? { ...v, corners: ghost.corners } : v));
  // A decal goes with the face the section on show cuts away.
  const cut = cutDesign(useStore.getState());
  return canvasUnder(list, rayOf(x, y), (v, at) => v.face !== undefined && ghost?.id !== v.id && cutAway(cut, at));
}

/** Whether a canvas hit at pixel (x, y) is in front of what a model pick found there (its point), or there is none. */
export function canvasInFront(x: number, y: number, hit: CanvasHit, at: { x: number; y: number; z: number } | null): boolean {
  if (!at) return true;
  const r = rayOf(x, y);
  const t = (at.x - r.origin[0]) * r.direction[0] + (at.y - r.origin[1]) * r.direction[1] + (at.z - r.origin[2]) * r.direction[2];
  return hit.t < t;
}

// ---- dragging a selected canvas -------------------------------------------------------------------------------------

interface Grab {
  readonly id: string;
  /** Where the press was, on the canvas's plane. */
  readonly from: Vec2;
  /** Why the canvas may not move (locked, anchored), said once it is dragged; null when it may. */
  readonly refused: string | null;
  said: boolean;
  /** The centre the pointer has moved it to, once it moved. */
  last: Vec2 | null;
  /** The Edit card open on it: the drag starts from the card's centre and moves the card's fields. */
  readonly card: boolean;
}

/** The Edit card when it is open on canvas `id`, else null. */
function cardOn(id: string): EditCanvasState | null {
  const d = useStore.getState().dialog;
  return d?.kind === "editCanvas" && d.canvas === id ? d : null;
}

let grab: Grab | null = null;

/** A press with no tool or dialog out on a selected canvas grabs it, as does a press on the canvas whose Edit card is
 *  open: moving past the click threshold drags it. */
export function canvasDragPress(x: number, y: number): boolean {
  grab = null;
  const s = useStore.getState();
  if (s.tool || s.replay || (s.dialog && s.dialog.kind !== "editCanvas")) return false;
  const hit = canvasAt(x, y);
  if (!hit) return false;
  const card = cardOn(hit.id);
  if (s.dialog ? !card : !s.selection.some((q) => q.kind === "canvas" && q.id === hit.id)) return false;
  const v = canvasById(hit.id);
  if (!v) return false;
  // The card's own Locked and Follow decide while it is open (its changes have not landed yet).
  const refused = card ? (placementOpen(card) ? null : card.locked ? LOCKED_TIP : ANCHORED_TIP) : placementRefusal(v);
  grab = { id: v.id, from: hit.local, refused, said: false, last: null, card: card !== null };
  return true;
}

export function canvasDragging(): boolean {
  return grab !== null;
}

/** The pointer moved with a canvas grabbed: its ghost follows on its plane (or the refusal is said, once). */
export function canvasDragMove(x: number, y: number): boolean {
  const g = grab;
  if (!g) return false;
  const v = canvasById(g.id);
  if (!v) return canvasDragCancel();
  if (g.refused) {
    if (!g.said) useStore.getState().say(`Move ${v.name}: ${g.refused}`, true);
    g.said = true;
    return true;
  }
  const on = rayOnPlane(rayOf(x, y), v.plane);
  if (!on) return true;
  const card = g.card ? cardOn(v.id) : null;
  if (g.card && !card) return canvasDragCancel();
  const from = card ? editCardCenter(card) : v.center;
  if (!from) return true;
  const center = dragTarget({ center: from }, g.from, toLocal(v.plane, on.at));
  g.last = center;
  // With the card open the image is drawn as the card's fields would leave it, at the dragged centre.
  const ghost = card ? editPreview({ ...card, ...editCardMoved(center) }, v).ghost : { id: v.id, corners: placedCorners({ ...stateOf(v), center }), opacity: v.opacity };
  if (ghost) useCanvasGhost.setState({ ghost });
  return true;
}

/** Where a drag from `from` to `to` (on the plane) puts a canvas's centre, rounded to what a pixel is worth at this zoom. */
export function dragTarget(v: Pick<CanvasView, "center">, from: Vec2, to: Vec2): Vec2 {
  const c = draggedCenter(v.center, from, to);
  const px = pixelSize(camera.get());
  const step = 10 ** Math.floor(Math.log10(Math.max(px, 1e-6)));
  return [roundTo(c[0], step), roundTo(c[1], step)];
}

/** The release: canvas.edit `center` as one step; the ghost stays until the step has landed, so nothing jumps back. */
export async function canvasDragRelease(): Promise<boolean> {
  const g = grab;
  grab = null;
  if (!g) return false;
  const v = canvasById(g.id);
  if (!v || !g.last || g.refused) {
    if (!g.card) useCanvasGhost.setState({ ghost: null });
    return true;
  }
  if (g.card) {
    // The card takes the centre; its preview draws the canvas there from now on.
    if (cardOn(v.id)) useStore.getState().patchDialog(editCardMoved(g.last));
    return true;
  }
  const [x, y] = g.last;
  await useStore.getState().mutate({ op: "execute", id: "canvas.edit", params: { canvas: v.id, center: [x, y] } }, `move ${v.name} to (${x}, ${y})`);
  if (useCanvasGhost.getState().ghost?.id === v.id) useCanvasGhost.setState({ ghost: null });
  return true;
}

/** Drops the drag (Esc, a cancelled pointer): the canvas stays where it was. Whether there was one. */
export function canvasDragCancel(): boolean {
  if (!grab) return false;
  const { id, card } = grab;
  grab = null;
  // With the card open its own preview comes back (the fields are as they were before the drag).
  const d = card ? cardOn(id) : null;
  const v = d ? canvasById(id) : null;
  if (d && v) useCanvasGhost.setState({ ghost: editPreview(d, v).ghost });
  else if (useCanvasGhost.getState().ghost?.id === id) useCanvasGhost.setState({ ghost: null });
  return true;
}

// ---- Calibrate and Straighten picks ---------------------------------------------------------------------------------

/** The canvas the open Calibrate or Straighten dialog picks on, or null. */
function pointsDialogCanvas(): CanvasView | null {
  const d = useStore.getState().dialog;
  return d?.kind === "calibrateCanvas" || d?.kind === "straightenCanvas" ? canvasById(d.canvas) : null;
}

/** Where a click at (x, y) lands for the points dialog: a sketch point on the canvas's plane within 8 px, else the
 *  image (within 5% of its edges); null when it misses both. */
export function pointsPick(v: CanvasView, x: number, y: number): { local: Vec2; world: readonly [number, number, number]; snapped: string | null } | null {
  const s = useStore.getState();
  const candidates = pointsOnPlane(s.snapshot?.sketches ?? [], v.plane, (w) => toScreen(w));
  const near = snapNear(candidates, x, y);
  if (near) return { local: toLocal(v.plane, near.world), world: near.world, snapped: near.label };
  const hit = canvasHit(v, rayOf(x, y), PICK_MARGIN);
  return hit ? { local: hit.local, world: hit.world, snapped: null } : null;
}

/** The pointer over the viewport while the points dialog is open (the markers and Straighten's rubber line). */
export function canvasPointsMove(x: number, y: number): boolean {
  const v = pointsDialogCanvas();
  if (!v) return false;
  const at = pointsPick(v, x, y);
  useCanvasPointer.setState({ at: at ? { local: at.local, world: [...at.world], snapped: at.snapped } : null });
  return true;
}

/** The Trace Region row whose marker is under (x, y), within half a pixel (upstream click: "an exact marker hit
 *  disambiguates overlapping masks without stealing nearby picks"), or null. */
function traceMarkerAt(v: CanvasView, points: readonly (readonly [number, number])[], x: number, y: number): number | null {
  const f = v.frame;
  for (let i = 0; i < points.length; i++) {
    const [u, w] = points[i]!;
    const s = toScreen([f.origin[0] + u * f.xDir[0] + w * f.yDir[0], f.origin[1] + u * f.xDir[1] + w * f.yDir[1], f.origin[2] + u * f.xDir[2] + w * f.yDir[2]]);
    if (s && (s.x - x) ** 2 + (s.y - y) ** 2 < 0.25) return i;
  }
  return null;
}

/** A click while the points dialog is open: the point it takes next; while Trace Region is, the region there alone, or
 *  with `add` (Ctrl/Cmd or Shift held) one more region, or one fewer when it is picked already (resolved against the
 *  image: canvasTracePreview.ts traceRegionPick). Whether the dialog took the click. */
export function canvasPointsClick(x: number, y: number, add = false): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind === "traceCanvas") {
    const v = canvasById(d.canvas);
    if (!v) return true;
    // On the image itself, read on the plane it is traced into (its anchor sketch's while a frame places it), as
    // canvas.to_sketch reads `at` (upstream browser_canvas.rs click).
    const hit = canvasHit(v, rayOf(x, y));
    if (!hit) {
      s.say(`Click on ${v.name}'s image to pick the shape to trace`);
      return true;
    }
    const at = toLocal(v.frame, hit.world);
    if (add) {
      const marker = traceMarkerAt(v, d.points, x, y);
      void traceRegionPick(v, marker === null ? at : [d.points[marker]![0], d.points[marker]![1]], marker);
    } else {
      dropTracePicks();
      s.patchDialog(replaceTraceRegion(at));
    }
    return true;
  }
  if (d?.kind !== "calibrateCanvas" && d?.kind !== "straightenCanvas") return false;
  const v = canvasById(d.canvas);
  if (!v) return true;
  const at = pointsPick(v, x, y);
  if (!at) {
    s.say(`Click on ${v.name}'s image (or within 5% of its edges), or on a sketch point on its plane`);
    return true;
  }
  s.patchDialog(takePoint(d, at.local));
  return true;
}

// The pointer marker goes when the dialog closes.
useStore.subscribe((s, prev) => {
  const was = prev.dialog?.kind === "calibrateCanvas" || prev.dialog?.kind === "straightenCanvas";
  const is = s.dialog?.kind === "calibrateCanvas" || s.dialog?.kind === "straightenCanvas";
  if (was && !is) useCanvasPointer.setState({ at: null });
  // A tool or dialog opening mid-drag takes the gesture over, as does the Edit card closing on a card drag.
  if (grab && ((s.tool && !prev.tool) || (s.dialog && !prev.dialog) || (grab.card && s.dialog?.kind !== "editCanvas"))) canvasDragCancel();
});

onDesignLeft(() => void canvasDragCancel());

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
