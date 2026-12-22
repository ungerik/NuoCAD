// The frame a dialog's call is read in: a pick gives world coordinates, where a command reads a point or a direction in
// the own coordinates of its step's component (docs/plans/2026-11-18-extensions-mesh-assemblies.md, steps A1 and A2).

import { IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../../geom/placement";
import { ROOT_COMPONENT } from "../../log/document";
import type { BodyView, Snapshot } from "../../runtime/protocol";

type Picked = Pick<BodyView, "component" | "placement">;
type Placed = Pick<Snapshot, "placements">;

/** What carries a point picked on `body`, at the place it was picked at, into the body's own coordinates. */
export function intoBody(snap: Placed, body: Picked): Mat34 {
  return invertRigid(snap.placements?.[body.component ?? ROOT_COMPONENT]?.at[body.placement ?? 0] ?? IDENTITY_MAT);
}

/** What carries a point picked on `body` into component `into`'s own coordinates, for a step that makes something there
 *  (`seen`: it stands where it was picked) and for one that reads or changes the body from there (`read`: through the
 *  body's own coordinates, and on as replay reads across components, by the first placement of each: relativeFrame in
 *  src/ops/replay.ts). They differ for a body of another component that stands in several places. */
export function pickFrames(snap: Placed, body: Picked, into: string): { readonly seen: Mat34; readonly read: Mat34 } {
  const from = body.component ?? ROOT_COMPONENT, own = intoBody(snap, body);
  if (from === into) return { seen: own, read: own };
  const [a, b] = [snap.placements?.[from], snap.placements?.[into]];
  return { seen: invertRigid(b?.drawn ?? IDENTITY_MAT), read: mulMat(mulMat(invertRigid(b?.first ?? IDENTITY_MAT), a?.first ?? IDENTITY_MAT), own) };
}

/** The component a dialog's call is read in: the edited step's, or the active one for a new step. */
export function dialogComponent(snap: Pick<Snapshot, "steps" | "state">, editing: string | undefined): string {
  return (editing !== undefined ? snap.steps.find((s) => s.stepId === editing)?.component : snap.state.activeComponent) ?? ROOT_COMPONENT;
}
