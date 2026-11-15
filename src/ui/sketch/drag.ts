// Dragging sketch geometry with no tool out (upstream's sketch drag: live sketch.drag frames, then sketch.drag_end): press
// on a point or curve of the open sketch and move past the click threshold. Each pointer move previews sketch.drag from
// the committed sketch, never an entry (design.md "Widget drags": the preview is the same replay path, so it cannot drift
// from what lands), and the release commits that call as one step, which Undo takes back. Esc while dragging drops the
// drag, and so does a tool or dialog opening mid-drag (it takes the gesture over). A grabbed entity that is part of
// the selection takes the selection's other points and curves along (`with`). A drag the constraints do not let move
// at all commits nothing: sketch.drag refuses it, whether or not a preview answered before the release.

import type { OpCall } from "../../runtime/protocol";
import { ORIGIN } from "../../sketch/model";
import { sameSel, useStore } from "../store";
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

// A tool or dialog opening mid-drag takes the gesture over: the grab goes with its preview, so the release and Esc are
// the tool's. The tool sets its own preview after this.
useStore.subscribe((s, was) => {
  if (grab && ((s.tool && !was.tool) || (s.dialog && !was.dialog))) dragCancel();
});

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
  if (!sk || sk.stepId !== g.sketch) {
    dragCancel();
    return;
  }
  const to = toSketch(sk, x, y);
  if (!to) return;
  g.last = to;
  // Back where it was pressed: nothing is dragged, so the committed sketch shows.
  useStore.getState().requestPreview(atPress(g, to) ? null : dragCall(g, to));
}

/** Whether the pointer is back exactly where the press was: a drag there asks for no move. */
function atPress(g: Pick<Grab, "from">, to: P2): boolean {
  return to[0] === g.from[0] && to[1] === g.from[1];
}

/** The release of a drag that moved: commits it as one step (sketch.drag refuses one that moves nothing), then drops
 *  the preview, or renews it for a drag that started meanwhile. */
export async function dragRelease(): Promise<void> {
  const g = grab;
  grab = null;
  if (!g) return;
  const s = useStore.getState();
  if (!g.last || atPress(g, g.last)) return s.requestPreview(null);
  await s.mutate(dragCall(g, g.last), `drag ${g.entity}${g.with.length ? ` with ${g.with.length} more selected` : ""}`);
  // A drag that started moving while this one landed previews again on the sketch as it now stands; a dialog opened
  // meanwhile owns the preview (openDialog cleared it and the dialog sets its own), so it is left alone. Sketch tools
  // preview through dry runs, not the store's preview, so with a tool out the drag's preview still goes.
  const next = grab as Grab | null; // `grab` changes across the await
  const now = useStore.getState();
  if (now.dialog) return;
  now.requestPreview(next?.last && !atPress(next, next.last) ? dragCall(next, next.last) : null);
}

/** Esc, or the sketch going away: drop the drag and its preview without committing. Returns whether there was one. */
export function dragCancel(): boolean {
  if (!grab) return false;
  grab = null;
  useStore.getState().requestPreview(null);
  return true;
}
