// How a preview's bodies are drawn (ui-egui preview.rs build_as, at upstream 0bec5dbbc6): a body the preview makes in the
// New Body colour; a body it changes as itself, with only the faces the feature adds tinted in the added colour
// (`tint_new`): an extrude's Join keeps its target's own colour, so the sketch being extruded is not hidden under a body
// painted whole. A Combine's target is still drawn whole in the added colour, as upstream draws it selected until OK.

import type { BodyView } from "../../runtime/protocol";

export type BodyTint = "normal" | "preview_new" | "preview_add";

/** A drawn body, its tint, and the faces of it drawn in the added colour. */
export interface BodyLook {
  readonly view: BodyView;
  readonly tint: BodyTint;
  readonly added?: readonly number[];
}

/** The bodies drawn: the committed ones, or while a dialog previews, the preview's. `feature`: the step the preview
 *  builds, whose faces in a changed body are what it adds; `combine`: the preview is a Combine's. */
export function previewLooks(committed: readonly BodyView[], preview: { readonly bodies: readonly BodyView[]; readonly feature: string } | null, combine = false): BodyLook[] {
  if (!preview) return committed.map((v) => ({ view: v, tint: "normal" }));
  const byName = new Map(committed.map((b) => [b.name, b]));
  return preview.bodies.map((v): BodyLook => {
    const old = byName.get(v.name);
    if (!old) return { view: v, tint: "preview_new" };
    if (old.meshId === v.meshId) return { view: v, tint: "normal" };
    if (combine) return { view: v, tint: "preview_add" };
    // The faces whose role names the previewed step are the material it adds: a join's or a cut's tool faces are
    // `<body maker>:<step>:<role>` and a fillet's rounds `<step>:blend(<edge>)`, while the faces the body had keep their
    // names (replay.ts applyTool, the fillet's evaluator). Upstream asks the geometry and the kernel's history instead.
    const added = v.faces.flatMap((f, k) => (f.ref?.role?.split(/[:()]/).includes(preview.feature) ? [k] : []));
    // A change whose new faces carry no such name (an edit of the extrude that made the body) is tinted whole, as before.
    return added.length ? { view: v, tint: "normal", added } : { view: v, tint: "preview_add" };
  });
}
