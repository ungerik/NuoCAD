// What the Section Analysis dialog takes for its Plane: an origin plane, a construction plane or a flat face, picked in the
// view, in the browser or selected before the command (upstream's one plane input).

import type { Vec3 } from "../../kernel/types";
import { useStore, type Sel } from "../store";
import { flatFaceNormal } from "../viewport/pick";
import { baseOf, originBase, type SectionBase } from "./dialog";

/** Which of its component's places a selected face was clicked in: the selection names the face alone. */
const clickedIn = new WeakMap<Sel, number>();
export function rememberPlace(sel: Sel, placement: number | undefined): void {
  if (placement !== undefined) clickedIn.set(sel, placement);
}

/** The kinds a click in the view may pick for the plane. */
export const SECTION_PICKS = ["plane", "cplane", "face"] as const;

const NOT_FLAT = { refused: "Section Analysis: pick a plane or a planar face (this face is not flat)" };

/** The plane `sel` gives, a refusal for a face that is not flat, or null when it is no plane. `placement`: which of its
 *  component's places a face was clicked in. */
export function sectionBaseOf(sel: Sel, placement: number | undefined = clickedIn.get(sel)): SectionBase | { readonly refused: string } | null {
  const snap = useStore.getState().snapshot;
  if (sel.kind === "plane") return originBase(sel.name);
  if (sel.kind === "cplane") {
    const p = snap?.planes?.find((x) => x.id === sel.step);
    return p ? { origin: p.frame.origin as Vec3, x: p.frame.xDir as Vec3, y: p.frame.yDir as Vec3, label: p.name, construction: true } : null;
  }
  if (sel.kind !== "face") return null;
  const body = (snap?.bodies.find((b) => b.name === sel.body && b.placement === placement) ?? snap?.bodies.find((b) => b.name === sel.body)), f = body?.faces[sel.index];
  if (f?.flat) return baseOf(f.flat.origin, f.flat.normal, f.label);
  // A mesh body's face has only its triangles to say so.
  const mesh = body && useStore.getState().meshes.get(body.meshId), n = mesh && !f?.curved ? flatFaceNormal(mesh, sel.index) : null;
  if (!mesh || !n) return NOT_FLAT;
  const i = 3 * mesh.indices[mesh.faces[sel.index]!.start]!;
  return baseOf([mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!], n, f?.label ?? "a face");
}

/** A click on `sel` while the dialog is open: its plane from now on, the angles and the distance as typed. */
export function pickSectionBase(sel: Sel, placement?: number): void {
  const s = useStore.getState(), base = sectionBaseOf(sel, placement);
  if (!base || s.dialog?.kind !== "section") return;
  if ("refused" in base) return s.say(base.refused, true);
  s.patchDialog({ base, pivot: null });
}
