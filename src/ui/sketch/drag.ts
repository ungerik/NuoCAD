// Dragging sketch geometry with no tool out (upstream's sketch drag: live sketch.drag frames, then sketch.drag_end): press
// on a point or curve of the open sketch and move past the click threshold. Each pointer move previews sketch.drag from
// the committed sketch, never an entry (design.md "Widget drags": the preview is the same replay path, so it cannot drift
// from what lands), and the release commits that call as one step, which Undo takes back. Esc while dragging drops the
// drag. A grabbed entity that is part of the selection takes the selection's other points and curves along (`with`).
// A drag the constraints do not let move at all (the last preview reached none of the way) commits nothing.

import type { OpCall } from "../../runtime/protocol";
import { ORIGIN } from "../../sketch/model";
import { previewKey, sameSel, useStore } from "../store";
import { sketchSelAt } from "./SketchOverlay";
import { activeSketch, toSketch } from "./tools";
import type { P2 } from "./geom";

interface Grab {
  readonly entity: string;
  /** Where the press was, on the sketch plane (sketch.drag `from`). */
  readonly from: P2;
  readonly with: readonly string[];
  readonly sketch: string;
  /** The pointer's last position on the sketch plane, once it moved. */
  last: P2 | null;
}

let grab: Grab | null = null;

/** Whether a press grabbed sketch geometry that a move will drag. */
export function dragging(): boolean {
  return grab !== null;
}

/** A press with no tool out on a point or curve of the open sketch grabs it; a press on a dimension or constraint glyph,
 *  on the fixed origin or on nothing does not. Returns whether it grabbed. */
export function dragPress(x: number, y: number): boolean {
  grab = null;
  const s = useStore.getState();
  if (s.tool || s.dialog) return false;
  const sk = activeSketch();
  if (!sk) return false;
  const hit = sketchSelAt(sk, x, y);
  if (!hit || (hit.kind !== "skpoint" && hit.kind !== "skcurve") || hit.id === ORIGIN) return false;
  const from = toSketch(sk, x, y);
  if (!from) return false;
  const selected = s.selection.some((q) => sameSel(q, hit));
  const others = selected ? s.selection.flatMap((q) => ((q.kind === "skpoint" || q.kind === "skcurve") && q.id !== hit.id && q.id !== ORIGIN ? [q.id] : [])) : [];
  grab = { entity: hit.id, from, with: others, sketch: sk.stepId, last: null };
  return true;
}

/** The sketch.drag call for the grab with the pointer at `to`. */
export function dragCall(g: Pick<Grab, "entity" | "from" | "with" | "sketch">, to: P2): OpCall {
  return { op: "sketch.edit", command: "sketch.drag", params: { entity: g.entity, from: [g.from[0], g.from[1]], to: [to[0], to[1]], ...(g.with.length ? { with: [...g.with] } : {}), sketch: g.sketch } };
}

/** A pointer move past the click threshold: preview the drag to the pointer. */
export function dragMove(x: number, y: number): void {
  const g = grab;
  if (!g) return;
  const sk = activeSketch();
  if (!sk || sk.stepId !== g.sketch) return dragCancel();
  const to = toSketch(sk, x, y);
  if (!to) return;
  g.last = to;
  useStore.getState().requestPreview(dragCall(g, to));
}

/** The release of a drag that moved: commits it as one step, then drops the preview. */
export async function dragRelease(): Promise<void> {
  const g = grab;
  grab = null;
  if (!g) return;
  const s = useStore.getState();
  if (!g.last) return s.requestPreview(null);
  const call = dragCall(g, g.last);
  const seen = s.previewFor === previewKey(call, s.snapshot?.state.revision) ? s.preview?.snapshot.result.dragged : undefined;
  if (seen && seen.reached <= 1e-9) {
    s.requestPreview(null);
    return s.say(`${g.entity} cannot move: its constraints hold it where it is`);
  }
  await s.mutate(call, `drag ${g.entity}${g.with.length ? ` with ${g.with.length} more selected` : ""}`);
  useStore.getState().requestPreview(null);
}

/** Esc, or the sketch going away: drop the drag and its preview without committing. */
export function dragCancel(): void {
  if (!grab) return;
  grab = null;
  useStore.getState().requestPreview(null);
}
