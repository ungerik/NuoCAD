// Where the viewport lights what is under the pointer while a dialog's preview draws other bodies than the committed
// ones that hover and clicks are picked against.

import type { BodyView } from "../../runtime/protocol";
import type { Sel } from "../store";

/** How the hover is lit: `body`, the hover each drawn body lights on its own mesh (Body's own highlight); `over`, a
 *  committed body's edge lit over what is drawn, from that body's mesh. */
export interface HoverLit {
  readonly body: Sel | null;
  readonly over: { readonly meshId: string; readonly index: number } | null;
}

/**
 * Hover and clicks are picked against the committed bodies (Viewport.tsx pickInput; upstream view_pick picks in the
 * session's world, with the preview a layer over it), so a hover's index numbers a committed body's mesh. A drawn body
 * that is that committed body (the same mesh) lights it itself. One a preview stands in for (a fillet's result, its edges
 * numbered anew) does not: the committed edge is lit over it from the committed mesh, as upstream's build_highlight draws
 * a hovered edge from the session's body on top of the preview, so the edge lit is the edge a click picks. A face or a
 * body hovered under a preview is not lit (no dialog that previews takes one).
 */
export function hoverLit(hover: Sel | null, committed: readonly BodyView[], drawn: readonly BodyView[]): HoverLit {
  if (!hover || !("body" in hover)) return { body: hover, over: null };
  const was = committed.find((b) => b.name === hover.body);
  const now = drawn.find((b) => b.name === hover.body);
  if (!was || now?.meshId === was.meshId) return { body: hover, over: null };
  return { body: null, over: hover.kind === "edge" ? { meshId: was.meshId, index: hover.index } : null };
}
