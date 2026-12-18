// The open sketch's clicks and hover while Move/Copy is open (dialogs/sketchMove.ts has the rules): a curve or point
// under the pointer, as the sketch is drawn (the preview's, with the staged move), goes into the active input. A copy
// the preview draws is not in the design yet and takes no pick.

import type { SketchView } from "../../ops/cadops";
import { pickIntoMove } from "../dialogs/sketchMove";
import { useStore, type Sel } from "../store";
import { sketchSelAt } from "./SketchOverlay";

/** The open sketch as it is drawn: the preview's copy while one is shown. */
function drawn(sk: SketchView): SketchView {
  return useStore.getState().preview?.snapshot.sketches.find((k) => k.stepId === sk.stepId) ?? sk;
}

/** The curve or point under (x, y) that the dialog's active input can take, as the sketch is drawn. */
function hitAt(sk: SketchView, x: number, y: number): { kind: "skpoint" | "skcurve"; id: string } | null {
  const hit = sketchSelAt(drawn(sk), x, y, { midpoints: false });
  if (!hit || (hit.kind !== "skpoint" && hit.kind !== "skcurve")) return null;
  const known = hit.kind === "skpoint" ? sk.points.some((q) => q.id === hit.id) : sk.curves.some((c) => c.id === hit.id);
  return known ? { kind: hit.kind, id: hit.id } : null;
}

/** What the pointer lights while Move/Copy is open: what a click there would pick. */
export function sketchMoveHover(sk: SketchView, x: number, y: number): Sel | null {
  return hitAt(sk, x, y);
}

/** A click in the open sketch while Move/Copy is open: into its active input. */
export function sketchMoveClick(sk: SketchView, x: number, y: number): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "sketchMove") return;
  const hit = hitAt(sk, x, y);
  if (!hit) return;
  const r = pickIntoMove(d, sk, hit);
  if (typeof r === "string") return s.say(r, true);
  s.patchDialog(r as never);
}
