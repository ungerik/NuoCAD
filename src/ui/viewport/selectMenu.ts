// The selection rows of the view's right-click menu (ui-egui context_menu.rs viewport_items, at solidcraft 0b976da3):
// Select Other… first, over anything; then, by what is selected, the others of its kind, the edges round a face, the
// loop an edge is in, its parallels, and the bodies that look alike.

import type { SelectRule } from "../../view/selectNames";
import { label } from "../commands";
import { selectBy } from "../select";
import type { MenuItem } from "../shell/Menu";
import type { Sel } from "../store";

const rule = (id: SelectRule, params?: Readonly<Record<string, unknown>>): MenuItem => ({ label: label(id), icon: "select", run: () => void selectBy(id, params) });

/** The rows for the rules that start from `selection`, by its first kind in upstream's order: faces, edges, bodies. */
export function selectMenuItems(selection: readonly Sel[]): MenuItem[] {
  const has = (kind: Sel["kind"]) => selection.some((x) => x.kind === kind);
  if (!has("face") && !has("edge") && !has("body")) return [];
  const body = selection.find((x) => x.kind === "body");
  return [
    rule("select.invert"),
    ...(has("face") ? [rule("select.boundary")] : has("edge") ? [rule("select.edge_loop"), rule("select.parallel_edges")] : [rule("select.same_look", { body: body?.kind === "body" ? body.body : "" })]),
  ];
}
