// Select All, Ctrl/Cmd+A (ui-egui select.all, upstream #18329): in an open sketch every curve of it, construction
// curves included, and every point on no curve, the origin left out; outside a sketch every shown body. It replaces the
// selection and is not an undo step. A focused text field keeps its own Ctrl+A (keys.ts skips text fields).

import type { Snapshot } from "../runtime/protocol";
import { standalonePoints } from "./sketch/geom";
import { useStore, type Sel } from "./store";

/** What Select All selects in `snap`, with `hidden` the bodies hidden in the browser. */
export function selectAllItems(snap: Snapshot, hidden: ReadonlySet<string>): Sel[] {
  const sk = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  if (sk) return [...sk.curves.map((c): Sel => ({ kind: "skcurve", id: c.id })), ...standalonePoints(sk).map((p): Sel => ({ kind: "skpoint", id: p.id }))];
  return snap.bodies.filter((b) => !hidden.has(b.name)).map((b): Sel => ({ kind: "body", body: b.name }));
}

export function selectAll(): void {
  const s = useStore.getState();
  if (s.snapshot) useStore.setState({ selection: selectAllItems(s.snapshot, s.hiddenBodies) });
}
