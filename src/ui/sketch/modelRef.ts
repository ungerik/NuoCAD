// What a selection of the model is called in a command's params. Apart from reference.ts, so that the dialogs' field code,
// which the demo recorder runs without a window (runtime/demo-track.ts), does not load the 3D view.

import type { Snapshot } from "../../runtime/protocol";
import { sketchName } from "../shell/features";
import type { Sel } from "../store";

export interface ModelRef {
  readonly ref: unknown;
  readonly label: string;
  readonly sel: Sel;
}

/** A model selection as a reference: an edge, face or corner by its step and role, an origin plane, axis or the origin,
 *  a body by the step that built it. */
export function modelRefIn(sel: Sel, snap: Snapshot | null): ModelRef | { readonly refused: string } | null {
  const body = (name: string) => snap?.bodies.find((b) => b.name === name);
  switch (sel.kind) {
    case "plane": return { ref: { plane: sel.name }, label: `${sel.name} plane`, sel };
    case "axis": return { ref: { axis: sel.name }, label: `${sel.name} axis`, sel };
    case "origin": return { ref: "origin", label: "origin", sel };
    case "body": {
      const b = body(sel.body);
      return b ? { ref: { body: { step: b.step } }, label: b.name, sel } : null;
    }
    case "edge":
    case "face":
    case "vertex": {
      const b = body(sel.body);
      const item = sel.kind === "edge" ? b?.edges[sel.index] : sel.kind === "face" ? b?.faces[sel.index] : b?.vertices?.[sel.index];
      if (!b || !item) return null;
      if (!item.ref) return { refused: b.mesh ? `\`${item.label}\` is a ${sel.kind} of mesh body \`${b.name}\` (a mesh, not a solid): use Convert Mesh to make it a solid first` : `${item.label}: this ${sel.kind} has no stable reference yet (it was not made by an extrude)` };
      // A face's pick carries its index beside its role: the role is what the core keeps (guide §6).
      const named = item.ref.role !== undefined ? { step: item.ref.step, role: item.ref.role } : { step: item.ref.step, index: item.ref.index };
      return { ref: { [sel.kind]: named }, label: item.label, sel };
    }
    // A finished sketch's curve or point, which Project, Include 3D Geometry and Intersect take.
    case "excurve": return { ref: { sketch: sel.sketch, curve: sel.id }, label: `curve ${sel.id} of ${(snap && sketchName(snap, sel.sketch)) ?? "a sketch"}`, sel };
    case "expoint": return { ref: { sketch: sel.sketch, point: sel.id }, label: `point ${sel.id} of ${(snap && sketchName(snap, sel.sketch)) ?? "a sketch"}`, sel };
    default:
      return null;
  }
}
