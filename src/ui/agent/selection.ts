// The user's selection as an agent reads it (docs/plans/2026-12-18-agent-views.md, step V3). The selection lives in the
// tab's store, not the runtime, so the tab answers it. While a dialog is open its picks are listed too, after what stayed
// selected beside it (the selection it took is held for its Cancel), as the view lights both; the answer names the dialog.

import { MAX_SELECTION_ITEMS, type SelectionAnswer } from "../../mcp/view.js";
import { selectionItem } from "../../view/selection.js";
import { selKey } from "../../view/selectRules.js";
import { useStore } from "../store.js";
import { dialogPicks } from "../viewport/dialogPicks.js";

type Store = ReturnType<typeof useStore.getState>;

export { selectionItem };

/** The user's selection now. */
export function selectionNow(s: Store = useStore.getState()): SelectionAnswer {
  const had = new Set(s.selection.map(selKey)), now = [...s.selection, ...dialogPicks().filter((x) => !had.has(selKey(x)))];
  return { count: now.length, items: now.slice(0, MAX_SELECTION_ITEMS).map((x) => selectionItem(x, s)), dialog: s.dialog?.kind ?? null };
}
