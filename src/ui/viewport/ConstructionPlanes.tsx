// The construction planes in the view (ui-egui viewport.rs :10497-10535 at b01cd951): a see-through rectangle each, in the
// construction colour with the origin planes' edge, lit under the pointer and when selected, the plane a dialog previews
// drawn as selected. A body in front hides a plane, except while a dialog waits for a plane: then planes are drawn over
// the bodies, as they are picked (pick.ts). The camera sizes them (view/planes.ts), so zooming redraws them.

import { useEffect, useMemo, useSyncExternalStore } from "react";
import * as THREE from "three";
import { drawnPlanes, planeQuad, shownPlanes, type DrawnPlane } from "../../view/planes";
import { pickedDatums } from "../dialogs/datums";
import { isPlaneDialog } from "../dialogs/planes";
import { useStore } from "../store";
import { FIXED } from "../theme";
import { camera, originSize } from "./camera";
import { cssColor, disposeLine, lineSegments } from "./lines";

const followCamera = (f: () => void) => camera.subscribe(f);

/** The side of the origin squares, which sizes the construction planes: a component using it draws again on a zoom. */
export const useOriginSize = (): number => useSyncExternalStore(followCamera, () => originSize(camera.get()));

export function ConstructionPlanes({ xray }: { xray: boolean }) {
  const planes = useStore((s) => s.preview?.snapshot.planes ?? s.snapshot?.planes);
  const bodies = useStore((s) => s.preview?.snapshot.bodies ?? s.snapshot?.bodies);
  const drafts = useStore((s) => s.preview?.meshes);
  const meshes = useStore((s) => s.meshes);
  const size = useOriginSize();
  const drafted = useStore((s) => (isPlaneDialog(s.dialog) ? (s.dialog.editing ?? s.preview?.snapshot.result.feature) : undefined));
  const dialog = useStore((s) => s.dialog);
  const picked: readonly unknown[] = isPlaneDialog(dialog) ? pickedDatums(dialog) : dialog?.kind === "redefine" ? [dialog.plane] : dialog?.kind === "mirrorBodies" ? [dialog.plane?.value] : [];
  const cuts = useStore((s) => (s.dialog?.kind === "splitBody" ? s.dialog.tools : undefined));
  const hidden = useStore((s) => s.hiddenPlanes);
  const selection = useStore((s) => s.selection);
  const hover = useStore((s) => s.hover);
  // A plane being edited shows even when its eye is off, and so does one whose browser row is under the pointer.
  const named = (id: string) => id === drafted || (hover?.kind === "cplane" && hover.step === id);
  const shown = [...shownPlanes(planes, hidden), ...(planes ?? []).filter((p) => hidden.has(p.id) && named(p.id))];
  return (
    <>
      {drawnPlanes(shown, size, bodies ?? [], (id) => drafts?.get(id) ?? meshes.get(id)).map((p) => {
        const selected = p.id === drafted || picked.includes(p.id) || cuts?.some((t) => t.kind === "plane" && t.value === p.id) || selection.some((x) => (x.kind === "cplane" || x.kind === "feature") && x.step === p.id);
        return <PlaneSquare key={p.id} plane={p} xray={xray} look={hover?.kind === "cplane" && hover.step === p.id ? "hover" : selected ? "selected" : "plain"} />;
      })}
    </>
  );
}

/** Upstream's fill of a selected plane: the selected face's colour at 150 of 255. */
const SELECTED_ALPHA = 150 / 255;

function PlaneSquare({ plane, xray, look }: { plane: DrawnPlane; xray: boolean; look: "plain" | "hover" | "selected" }) {
  const at = JSON.stringify([plane.frame, plane.extent]);
  const quad = useMemo(() => planeQuad(plane), [at]);
  const fill = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(quad.flat(), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false }));
  }, [quad]);
  useEffect(() => () => (fill.geometry.dispose(), (fill.material as THREE.Material).dispose()), [fill]);
  useMemo(() => {
    const c = cssColor(look === "hover" ? FIXED.origin_plane_hover : look === "selected" ? FIXED.sel_face : FIXED.construction_plane);
    const m = fill.material as THREE.MeshBasicMaterial;
    m.color.copy(c.color);
    m.opacity = look === "selected" ? SELECTED_ALPHA : c.alpha;
    m.depthTest = !xray;
  }, [fill, look, xray]);
  const edge = useMemo(() => {
    const [a, b, c, d] = quad;
    return lineSegments([a, b, b, c, c, d, d, a].flat(), { color: look === "selected" ? FIXED.sel_edge : FIXED.origin_plane_edge, width: look === "selected" ? 2 : 1.2, depthTest: !xray });
  }, [quad, look, xray]);
  useEffect(() => () => disposeLine(edge), [edge]);
  return (
    <>
      <primitive object={fill} renderOrder={xray ? 5 : 0} />
      <primitive object={edge} renderOrder={xray ? 6 : 0} />
    </>
  );
}
