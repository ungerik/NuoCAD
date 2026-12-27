// The user's selection as an agent reads it (docs/plans/2026-12-18-agent-views.md, step V3). The selection lives in the
// tab's store, not the runtime, so the tab answers it. While a dialog is open its picks are listed too, after what stayed
// selected beside it (the selection it took is held for its Cancel), as the view lights both; the answer names the dialog.

import { commandRef } from "../../mcp/app/scene.js";
import { MAX_SELECTION_ITEMS, type SelectionAnswer, type SelectionItem } from "../../mcp/view.js";
import { rolesTaken } from "../../view/scenePayload.js";
import { selectionItem } from "../../view/selection.js";
import { selKey } from "../../view/selectRules.js";
import { useStore, type Sel } from "../store.js";
import { dialogPicks } from "../viewport/dialogPicks.js";

type Store = ReturnType<typeof useStore.getState>;

export { selectionItem };

const PARTS = { face: "faces", edge: "edges", vertex: "vertices" } as const;

/** `sels` as user.ask answers them and the feed tells them, whose refs an agent passes on to commands as they stand: a face
 *  by its role alone, and null where no command can name it (commandRef), as when another body has a face of the same name. */
export function forCommands(sels: readonly Sel[], s: Store = useStore.getState()): SelectionItem[] {
  const taken = s.snapshot && rolesTaken(s.snapshot);
  return sels.map((sel) => {
    const x = selectionItem(sel, s);
    if (!x.ref || !("step" in x.ref)) return x;
    const part = PARTS[x.kind as keyof typeof PARTS] as (typeof PARTS)[keyof typeof PARTS] | undefined;
    const by = part && x.ref.role !== undefined ? taken?.(x.ref.step, part).get(x.ref.role) : undefined;
    const maker = s.snapshot?.bodies.find((b) => b.name === x["body"])?.maker;
    return { ...x, ref: commandRef({ ref: x.ref, ...(by !== undefined && by !== maker ? { shared: true as const } : {}) }) };
  });
}

/** All that is selected, with the open dialog's picks. */
export function selected(s: Store): Sel[] {
  const had = new Set(s.selection.map(selKey));
  return [...s.selection, ...dialogPicks().filter((x) => !had.has(selKey(x)))];
}

/** The user's selection now, the first of it when it is long. */
export function selectionNow(s: Store = useStore.getState()): SelectionAnswer {
  const now = selected(s);
  return { count: now.length, items: now.slice(0, MAX_SELECTION_ITEMS).map((x) => selectionItem(x, s)), dialog: s.dialog?.kind ?? null };
}
