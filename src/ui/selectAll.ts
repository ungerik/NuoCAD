// Select All, Ctrl/Cmd+A, ported from crates/engine/src/cmd/edit.rs select_all (ui-egui select.all, upstream #18329): in
// an open sketch every curve of its own, construction curves included, and every point of its own on none of those
// curves, the origin left out; outside a sketch every shown body (selectAllItems, src/view/selectRules.ts). It replaces
// the selection and is not an undo step; with a dialog open it fills the active input, as a click there would. A focused
// text field keeps its own Ctrl+A (keys.ts skips text fields). Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { selectAllItems } from "../view/selectRules";
import { selectBy } from "./select";
import { useStore } from "./store";

export { selectAllItems };

export function selectAll(): void {
  const s = useStore.getState();
  if (s.dialog) return void selectBy("select.all");
  if (s.snapshot) useStore.setState({ selection: selectAllItems(s.snapshot, s.hiddenBodies) });
}
