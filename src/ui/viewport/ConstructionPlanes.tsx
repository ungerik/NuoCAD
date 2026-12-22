// The construction planes in the view (ui-egui viewport.rs :10497-10535 at b01cd951): a see-through rectangle each, in the
// construction colour with the origin planes' edge, lit under the pointer and when selected, the plane a dialog previews
// drawn as selected. A body in front hides a plane, and a click there takes the body's face (pick.ts), so what is seen is
// what is picked; upstream draws and picks its planes through the bodies while a dialog waits for a plane, with a way to
// choose what lies behind that NuoCAD does not have.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { PlaneView } from "../../ops/cadops";
import { planeQuad, shownPlanes } from "../../view/planes";
import { isPlaneDialog } from "../dialogs/planes";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { cssColor, disposeLine, lineSegments } from "./lines";

export function ConstructionPlanes() {
  const planes = useStore((s) => s.preview?.snapshot.planes ?? s.snapshot?.planes);
  const drafted = useStore((s) => (isPlaneDialog(s.dialog) ? (s.dialog.editing ?? s.preview?.snapshot.result.feature) : undefined));
  const base = useStore((s) => (isPlaneDialog(s.dialog) ? s.dialog.base?.ref : s.dialog?.kind === "redefine" ? s.dialog.plane : undefined));
  const hidden = useStore((s) => s.hiddenPlanes);
  const selection = useStore((s) => s.selection);
  const hover = useStore((s) => s.hover);
  // A plane being edited shows even when its eye is off, and so does one whose browser row is under the pointer.
  const named = (id: string) => id === drafted || (hover?.kind === "cplane" && hover.step === id);
  const shown = [...shownPlanes(planes, hidden), ...(planes ?? []).filter((p) => hidden.has(p.id) && named(p.id))];
  return (
    <>
      {shown.map((p) => {
        const selected = p.id === drafted || p.id === base || selection.some((x) => (x.kind === "cplane" || x.kind === "feature") && x.step === p.id);
        return <PlaneSquare key={p.id} plane={p} look={hover?.kind === "cplane" && hover.step === p.id ? "hover" : selected ? "selected" : "plain"} />;
      })}
    </>
  );
}

/** Upstream's fill of a selected plane: the selected face's colour at 150 of 255. */
const SELECTED_ALPHA = 150 / 255;

function PlaneSquare({ plane, look }: { plane: PlaneView; look: "plain" | "hover" | "selected" }) {
  const at = JSON.stringify([plane.frame, plane.extent]);
  const quad = useMemo(() => planeQuad(plane), [at]);
  const fill = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(quad.flat(), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  }, [quad]);
  useEffect(() => () => (fill.geometry.dispose(), (fill.material as THREE.Material).dispose()), [fill]);
  useMemo(() => {
    const c = cssColor(look === "hover" ? FIXED.origin_plane_hover : look === "selected" ? FIXED.sel_face : FIXED.construction_plane);
    const m = fill.material as THREE.MeshBasicMaterial;
    m.color.copy(c.color);
    m.opacity = look === "selected" ? SELECTED_ALPHA : c.alpha;
  }, [fill, look]);
  const edge = useMemo(() => {
    const [a, b, c, d] = quad;
    return lineSegments([a, b, b, c, c, d, d, a].flat(), { color: look === "selected" ? FIXED.sel_edge : FIXED.origin_plane_edge, width: look === "selected" ? 2 : 1.2 });
  }, [quad, look]);
  useEffect(() => () => disposeLine(edge), [edge]);
  return (
    <>
      <primitive object={fill} />
      <primitive object={edge} />
    </>
  );
}
