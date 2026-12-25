// What the view picks for Split Body (dialogs/splitCalls.ts) beside the planes, faces and bodies pick.ts finds: a finished
// sketch's curve as the splitting tool, traced by ReferenceOverlay while under the pointer, and the piece to keep, clicked
// in the preview (upstream viewport.rs preview_row_hover, dialogs_split_trim.rs pick_piece).

import { curvePolyline, pickSketch } from "../../sketch/geom";
import { choosePiece, chosenPiece, curveLabel, knownPieces, moreInput, planeTool, splitBodyCall, splitFace, withBody, withFace, withTool, type SplitBodyState, type SplitTool } from "../dialogs/splitCalls";
import { projector } from "../sketch/tools";
import { useReference, type ReferenceHover } from "../sketch/reference";
import { designNow, previewKey, useStore, type AppState, type Dialog, type Sel } from "../store";
import { flatFaceNormal, type Pick as Picked } from "./pick";
import { shownSketches } from "./planePick";
import { toWorld } from "./scene";
import { toScreen } from "./view";

const isSplit = (d: Dialog | null): d is SplitBodyState => d?.kind === "splitBody";

/** Whether a click on a piece of the preview keeps it: every piece is shown and none is chosen yet. Not while the preview
 *  of another cut, or of the piece kept before, is still drawn: its bodies have the same names. */
export function choosesPiece(d: Dialog | null): boolean {
  if (!isSplit(d) || knownPieces(d) === null || chosenPiece(d) !== null || d.active === "body") return false;
  const s = useStore.getState(), every = splitBodyCall(d, false);
  return typeof every !== "string" && s.preview !== null && s.previewFor === previewKey(every, designNow(s.snapshot?.state));
}

/** What a click in the view may pick for the dialog's active input. */
export function splitAccepts(d: SplitBodyState): readonly Sel["kind"][] {
  if (d.active === "body") return ["body"];
  if (d.active === "more") return moreInput(d) === "faces" ? ["face"] : ["body"];
  if (d.keepOne) return choosesPiece(d) ? ["plane", "cplane", "body"] : ["plane", "cplane"];
  return ["plane", "cplane", "face"];
}

/** The sketch curve under (x, y), as a splitting tool, and how it is lit. */
function curveAt(d: SplitBodyState, x: number, y: number): { tool: SplitTool; hover: ReferenceHover } | null {
  if (d.active !== "tool" || d.keepOne) return null;
  // An edited split's sketch is drawn though another feature used it, so its other curves can be picked too.
  const shown = shownSketches(), cut = d.tools[0], own = cut?.kind === "curve" && !shown.some((k) => k.stepId === cut.sketch) ? useStore.getState().snapshot?.sketches.find((k) => k.stepId === cut.sketch) : undefined;
  for (const k of own ? [own, ...shown] : shown) {
    const hit = pickSketch(k, projector(k), x, y, { points: false, active: false });
    const curve = hit?.kind === "curve" ? k.curves.find((c) => c.id === hit.id) : undefined;
    if (!curve) continue;
    const label = curveLabel(k.stepId, curve.id, useStore.getState().snapshot);
    const polyline = curvePolyline(k, curve).flatMap((p) => toScreen(toWorld(k.frame, p).toArray() as [number, number, number]) ?? []);
    return { tool: { kind: "curve", sketch: k.stepId, curve: curve.id, label }, hover: { x, y, label, polyline } };
  }
  return null;
}

/** The pointer over the view while the dialog is open; whether a sketch curve took it (nothing under it is lit). */
export function splitDialogHover(x: number, y: number): boolean {
  const d = useStore.getState().dialog;
  if (!isSplit(d)) return false;
  const found = curveAt(d, x, y);
  if (found || useReference.getState().hover) useReference.setState({ hover: found?.hover ?? null });
  return found !== null;
}

/** A click while the dialog is open: into its active input (`model`: what pick.ts finds there; `add`: Ctrl/Cmd or Shift is
 *  held, which adds a plane). Whether the dialog is open. */
export function splitDialogClick(x: number, y: number, add: boolean, model: () => Picked | null): boolean {
  const d = useStore.getState().dialog;
  if (!isSplit(d)) return false;
  const own = curveAt(d, x, y);
  if (own) put(withTool(d, own.tool, add));
  else {
    const p = model();
    if (p) splitPick(d, p.sel, add);
  }
  return true;
}

/** `sel` picked into the dialog, in the view or on a browser row; whether its active input takes such a thing. */
export function splitPick(d: SplitBodyState, sel: Sel, add: boolean): boolean {
  const s = useStore.getState();
  if (sel.kind === "body") {
    const i = choosesPiece(d) ? (knownPieces(d)?.findIndex((p) => p.name === sel.body) ?? -1) : -1;
    return put(i >= 0 ? choosePiece(d, i) : withBody(d, sel.body));
  }
  if (sel.kind === "face") {
    const view = s.snapshot?.bodies.find((b) => b.name === sel.body);
    if (!view || !s.snapshot) return false;
    if (view.mesh) return put(`Split Body: \`${view.name}\` is a mesh body, not a solid: use Convert Mesh to make it a solid first`);
    const face = splitFace(d, s.snapshot, view, sel.index);
    return put(typeof face === "string" ? face : withFace(d, view, face, flatFace(s, view.meshId, sel.index), add));
  }
  const tool = d.active === "tool" ? planeTool(sel, s.snapshot) : null;
  return put(tool && withTool(d, tool, add));
}

/** Whether face `index` of the mesh drawn for a body is flat: it cuts with its plane. */
export function flatFace(s: Pick<AppState, "meshes">, meshId: string, index: number): boolean {
  const mesh = s.meshes.get(meshId);
  return mesh !== undefined && flatFaceNormal(mesh, index) !== null;
}

function put(patch: Partial<SplitBodyState> | string | null): boolean {
  const s = useStore.getState();
  if (typeof patch === "string") s.say(patch, true);
  else if (patch) s.patchDialog(patch);
  return patch !== null;
}
