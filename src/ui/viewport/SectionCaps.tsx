// The faces that close the section's cuts, and the lines round them, in the viewport and in the agent's pictures of it
// (sectionCap.ts has their material). They are drawn beside the bodies, not in them: a see-through or faded body's cut
// stays solid, as upstream's.

import { paintColor, usePaints } from "../paints";
import { memo, useEffect, useMemo } from "react";
import * as THREE from "three";
import type { BodyView } from "../../runtime/protocol";
import type { CutBody } from "../../view/section";
import { useStore } from "../store";
import { activeCadTokens, FIXED, THEMES } from "../theme";
import { useCadTokens } from "../theme/hooks";
import { disposeLine, lineSegments } from "./lines";
import { lifted, srgb } from "./materials";
import type { BodyTint } from "./previewLook";
import type { DrawnOn } from "./scene";
import { capMesh } from "./sectionCap";
import { styleDraws, type VisualStyle } from "./viewSettings";

/** Names the body a cut face belongs to, where it stands, in the face's `userData.capOf`. */
export const capKey = (body: string, placement: number): string => `${placement} ${body}`;

const LINE_PX = 1.6;

interface CapLook {
  /** The body's colour, sRGB 0 to 1. */
  readonly base: THREE.Vector3;
  /** Its part's hatch, null for plain faces. */
  readonly hatch: number | null;
  /** Faces are drawn (Wireframe draws the lines alone), and edges. */
  readonly faces: boolean;
  readonly edges: boolean;
  readonly line: string;
}

/** The cut faces of one body and the lines round them. `free` it when it goes. A picture cut otherwise has its own
 *  (agentCanvas.ts, capsForPicture). */
export function capObject(view: BodyView, cut: Pick<CutBody, "caps" | "lines">, look: CapLook): { readonly object: THREE.Object3D; readonly free: () => void } {
  const object = new THREE.Group(), placement = view.placement ?? 0;
  object.userData = { on: [{ body: view.name, placement }], cut: () => null } satisfies DrawnOn;
  const caps = look.faces ? cut.caps.map((c) => capMesh(c, [look.base.x, look.base.y, look.base.z], look.hatch)) : [];
  for (const { mesh } of caps) {
    mesh.userData = { capOf: capKey(view.name, placement) };
    object.add(mesh);
  }
  const lines = look.edges && cut.lines.length ? lineSegments(cut.lines, { color: look.line, width: LINE_PX }) : null;
  if (lines) object.add(lines);
  return { object, free: () => (caps.forEach((c) => c.free()), void (lines && disposeLine(lines))) };
}

/** A body's cut faces as one picture of the agent's shows them (agentCanvas.ts): in its own look, nothing selected. */
export function capsForPicture(view: BodyView, cut: CutBody, hatch: number | null, style: VisualStyle): ReturnType<typeof capObject> {
  const { theme, themeId } = useStore.getState(), t = activeCadTokens(theme, themeId), draws = styleDraws(style);
  return capObject(view, cut, { base: srgb(paintColor(view, useStore.getState().meshes.get(view.meshId)) ?? view.looks?.body?.color ?? t.body), hatch, faces: draws.faces, edges: draws.edges, line: draws.faces ? t.body_edge : THEMES[theme].text });
}

/** One body's cut faces in the viewport, in the colour the body shows: its own or, selected, hovered or previewed, that. */
export const SectionCaps = memo(function SectionCaps({ view, cut, hatch, tint, lit, style }: { view: BodyView; cut: CutBody; hatch: number | null; tint: BodyTint; lit: "selected" | "hover" | null; style: VisualStyle }) {
  const t = useCadTokens(), ink = THEMES[useStore((s) => s.theme)].text;
  const mesh = useStore((s) => s.meshes.get(view.meshId)), painted = usePaints(() => paintColor(view, mesh));
  const css = tint === "preview_new" ? t.preview_new : tint === "preview_add" ? t.preview_add : (painted ?? view.looks?.body?.color ?? t.body);
  const caps = useMemo(() => {
    const draws = styleDraws(style);
    const base = lit === "selected" ? srgb(FIXED.body_selected) : lit === "hover" ? lifted(css, FIXED.hover_face_lift) : srgb(css);
    return capObject(view, cut, { base, hatch, faces: draws.faces || lit !== null, edges: draws.edges, line: draws.faces ? t.body_edge : ink });
  }, [view, cut, hatch, css, lit, style, t, ink]);
  useEffect(() => caps.free, [caps]);
  return <primitive object={caps.object} />;
});
