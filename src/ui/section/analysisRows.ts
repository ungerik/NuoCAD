// The browser's Analysis folder (upstream browser.rs analysis_rows): the saved sections by name and the planes on show that
// none of them has, each with its eye; there while there is any.

import type { MenuItem } from "../shell/Menu";
import type { State } from "../../ops/cadops";
import type { SectionRow } from "./rowPick";
import { analysisItems, editSavedSection, editSectionPlane, planeItems, planeShown, renameSection, savedItems, savedShown, showAnalysis, showPlane, showSavedSection, unsavedPlanes, useSectionRename } from "./actions";

/** One row, as the browser draws it. */
export interface AnalysisRow {
  readonly key: string;
  /** What a click picks for V and F2 (rowPick.ts). */
  readonly row: SectionRow;
  readonly deeper: boolean;
  readonly icon: string;
  readonly label: string;
  readonly eye?: { readonly on: boolean; readonly toggle: () => void };
  readonly dim: boolean;
  readonly title?: string;
  readonly edit?: () => void;
  readonly items: () => MenuItem[];
  readonly renamed?: (name: string | null) => void;
}

/** The folder's row and, `open`, those in it; none when the design has no saved section and no plane is in the section. */
export function analysisRows(state: Pick<State, "section" | "savedSections"> | undefined, open: boolean, renaming: string | null): AnalysisRow[] {
  const saved = state?.savedSections ?? [], planes = state?.section?.planes ?? [];
  if (!saved.length && !planes.length) return [];
  const on = (state?.section?.folder ?? null) === null;
  const folder: AnalysisRow = { key: "analysis", row: { kind: "folder" }, deeper: false, icon: "folder", label: "Analysis", dim: !on, items: analysisItems, ...(planes.length ? { eye: { on, toggle: () => void showAnalysis(!on) } } : {}) };
  if (!open) return [folder];
  return [
    folder,
    ...saved.map((x): AnalysisRow => {
      const shown = savedShown(x);
      return {
        key: `saved-section-${x.name}`, row: { kind: "saved", name: x.name }, deeper: true, icon: "section", label: x.name, dim: !shown || !on, title: "a saved section: double-click to edit",
        eye: { on: shown, toggle: () => void showSavedSection(x, !shown) }, edit: () => editSavedSection(x.name), items: () => savedItems(x),
        ...(renaming === x.name ? { renamed: (name: string | null) => { useSectionRename.setState({ name: null }); if (name !== null) void renameSection(x.name, name); } } : {}),
      };
    }),
    ...unsavedPlanes().map((c): AnalysisRow => {
      const shown = planeShown(c);
      return {
        key: `section-plane-${c.id}`, row: { kind: "plane", id: c.id }, deeper: true, icon: "section", label: `Section ${c.id}`, dim: !shown || !on, title: "a section plane that is not saved with the design: double-click to edit",
        eye: { on: shown, toggle: () => void showPlane(c.id, !shown) }, edit: () => editSectionPlane(c.id), items: () => planeItems(c),
      };
    }),
  ];
}
