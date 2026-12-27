// The user's selection as an agent reads it (docs/plans/2026-12-18-agent-views.md, step V3). The selection lives in the
// tab's store, not the runtime, so the tab answers it. While a dialog is open its picks are listed too, after what stayed
// selected beside it (the selection it took is held for its Cancel), as the view lights both; the answer names the dialog.

import { commandRef } from "../../mcp/app/scene.js";
import { MAX_SELECTION_ITEMS, type SelectionAnswer, type SelectionItem } from "../../mcp/view.js";
import { selectionItem } from "../../view/selection.js";
import { selKey } from "../../view/selectRules.js";
import { useStore, type Sel } from "../store.js";
import { dialogPicks } from "../viewport/dialogPicks.js";

type Store = ReturnType<typeof useStore.getState>;

export { selectionItem };

/** `items` with each ref as a command takes it (commandRef): a face by its role alone, and none for one no command can name.
 *  What user.ask answers and the feed tells is passed on to commands as it stands. */
export const forCommands = (items: readonly SelectionItem[]): SelectionItem[] => items.map((x) => (x.ref && "step" in x.ref ? { ...x, ref: commandRef({ ref: x.ref }) } : x));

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
