// Where the viewport lights what is under the pointer while a dialog's preview draws other bodies than the committed
// ones that hover and clicks are picked against.

import type { BodyView } from "../../runtime/protocol";
import type { Sel } from "../store";

/** How the hover is lit: `body`, the hover each drawn body lights on its own mesh (Body's own highlight); `over`, a
 *  committed body's face or edge lit over what is drawn, from that body's mesh. */
export interface HoverLit {
  readonly body: Sel | null;
  readonly over: { readonly kind: "face" | "edge"; readonly body: string; readonly meshId: string; readonly index: number } | null;
}

/**
 * Hover and clicks are picked against the committed bodies (Viewport.tsx pickInput; upstream view_pick picks in the
 * session's world, with the preview a layer over it), so a hover's index numbers a committed body's mesh. A drawn body
 * that is that committed body (the same mesh) lights it itself. One a preview stands in for (a fillet's result, its edges
 * numbered anew) does not: the committed face or edge is lit over it from the committed mesh, as upstream's
 * build_highlight draws a hovered item from the session's body on top of the preview, so what is lit is what a click
 * picks (Redefine Sketch Plane takes faces, Intersect faces and bodies, both with a preview drawn). A whole body (a
 * Browser row hovered) names no index, so the drawn body of its name lights it.
 */
export function hoverLit(hover: Sel | null, committed: readonly BodyView[], drawn: readonly BodyView[]): HoverLit {
  if (!hover || hover.kind === "body" || !("body" in hover)) return { body: hover, over: null };
  const was = committed.find((b) => b.name === hover.body);
  const now = drawn.find((b) => b.name === hover.body);
  if (!was || now?.meshId === was.meshId) return { body: hover, over: null };
  return { body: null, over: hover.kind === "edge" || hover.kind === "face" ? { kind: hover.kind, body: hover.body, meshId: was.meshId, index: hover.index } : null };
}
