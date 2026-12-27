// Which row of the browser's Analysis folder is picked, so that V shows or hides it and F2 renames it (upstream browser.rs,
// the keys of its menu items). It is no selection of the view: a click on anything else, or Esc, drops it.

import { create } from "zustand";
import { useStore, type Sel } from "../store";

/** The folder itself, a plane no saved section has, or a saved section. */
export type SectionRow = { readonly kind: "folder" } | { readonly kind: "plane"; readonly id: number } | { readonly kind: "saved"; readonly name: string };

/** The row, with the selection as it was made empty for it: any later selection, none too, is another. */
const useRowPick = create<{ readonly row: SectionRow | null; readonly at: readonly Sel[] | null }>(() => ({ row: null, at: null }));

const same = (a: SectionRow, b: SectionRow) => a.kind === b.kind && (a.kind !== "plane" || a.id === (b as typeof a).id) && (a.kind !== "saved" || a.name === (b as typeof a).name);

/** Picks `row` in place of what is selected; not while a dialog is open, whose picks the selection's are not. */
export function pickSectionRow(row: SectionRow): void {
  const s = useStore.getState();
  if (s.dialog) return;
  s.select(null);
  useRowPick.setState({ row, at: useStore.getState().selection });
}

export function pickedSectionRow(): SectionRow | null {
  const { row, at } = useRowPick.getState();
  return at === useStore.getState().selection ? row : null;
}
/** The row picked, for the browser. */
export function usePickedSectionRow(): SectionRow | null {
  const { row, at } = useRowPick(), selection = useStore((s) => s.selection);
  return at === selection ? row : null;
}
export const isRow = (picked: SectionRow | null, row: SectionRow): boolean => picked !== null && same(picked, row);

/** The pick follows a row that goes on as another: a section renamed, a plane saved. */
export function sectionRowBecame(was: SectionRow, now: SectionRow): void {
  if (isRow(pickedSectionRow(), was)) useRowPick.setState({ row: now });
}
