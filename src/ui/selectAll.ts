// Select All, Ctrl/Cmd+A, ported from crates/engine/src/cmd/edit.rs select_all (ui-egui select.all, upstream #18329): in
// an open sketch every curve of its own, construction curves included, and every point of its own on none of those
// curves, the origin left out; outside a sketch every shown body. A curve or point with a link (projected, intersected or
// included reference geometry) is never taken, so Delete or X after Select All leaves the projection alone. It replaces
// the selection and is not an undo step. A focused text field keeps its own Ctrl+A (keys.ts skips text fields).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import type { Snapshot } from "../runtime/protocol";
import { curvePoints, ORIGIN } from "../sketch/model";
import { useStore, type Sel } from "./store";

/** What Select All selects in `snap`, with `hidden` the bodies hidden in the browser. */
export function selectAllItems(snap: Snapshot, hidden: ReadonlySet<string>): Sel[] {
  const sk = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  if (sk) {
    const own = sk.curves.filter((c) => c.link === undefined);
    const onCurve = new Set(own.flatMap(curvePoints));
    const lone = sk.points.filter((p) => p.link === undefined && p.id !== ORIGIN && !onCurve.has(p.id));
    return [...own.map((c): Sel => ({ kind: "skcurve", id: c.id })), ...lone.map((p): Sel => ({ kind: "skpoint", id: p.id }))];
  }
  return snap.bodies.filter((b) => b.placement === undefined && !hidden.has(b.name)).map((b): Sel => ({ kind: "body", body: b.name }));
}

export function selectAll(): void {
  const s = useStore.getState();
  if (s.snapshot) useStore.setState({ selection: selectAllItems(s.snapshot, s.hiddenBodies) });
}
