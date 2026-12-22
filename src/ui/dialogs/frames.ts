// The frame a dialog's call is read in: a pick gives world coordinates, where a command reads a point or a direction in
// the own coordinates of its step's component (docs/plans/2026-11-18-extensions-mesh-assemblies.md, steps A1 and A2).

import { IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../../geom/placement";
import { ROOT_COMPONENT } from "../../log/document";
import type { BodyView, Snapshot } from "../../runtime/protocol";

/** What carries a point picked on `body`, at the place it was picked at, into component `into`'s own coordinates: through
 *  the body's own, and from there as replay reads across components, by the first placement of each (relativeFrame in
 *  src/ops/replay.ts). */
export function worldInto(snap: Pick<Snapshot, "placements">, body: Pick<BodyView, "component" | "placement">, into: string): Mat34 {
  const worlds = (c: string) => snap.placements?.[c] ?? [];
  const from = body.component ?? ROOT_COMPONENT;
  const own = invertRigid(worlds(from)[body.placement ?? 0] ?? IDENTITY_MAT);
  if (from === into) return own;
  return mulMat(mulMat(invertRigid(worlds(into)[0] ?? IDENTITY_MAT), worlds(from)[0] ?? IDENTITY_MAT), own);
}

/** The component a dialog's call is read in: the edited step's, or the active one for a new step. */
export function dialogComponent(snap: Pick<Snapshot, "steps" | "state">, editing: string | undefined): string {
  return (editing !== undefined ? snap.steps.find((s) => s.stepId === editing)?.component : snap.state.activeComponent) ?? ROOT_COMPONENT;
}
