// What the Section Analysis dialog, the browser's Analysis folder, the viewport's menus and its status item do.
// Adapted from solidcraft crates/ui-egui/src/browser.rs, context_menu.rs and dialogs.rs at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): each
// change is a command of the registry, so it is an undo step and an agent can make it too.

import { create } from "zustand";
import type { OpCall } from "../../runtime/protocol";
import { sameCut, type KeptSection, type SavedSection, type SectionPlane } from "../../ops/section";
import type { SectionCommand } from "../../ops/section-params";
import type { MenuItem } from "../shell/Menu";
import { onDesignLeft, useStore, type Sel } from "../store";
import { editPlane, editSaved, type FieldKind, isSectionDialog, newSectionDialog, nextPlane, nextSectionName, plainField, planesOf, savedOf, sectionPreview, withDraft, type SectionDialogState, type SectionDraft } from "./dialog";
import { cardParams, type CardEdit } from "./card";
import { sectionBaseOf } from "./picks";
import { isRow, pickedSectionRow, sectionRowBecame } from "./rowPick";

/** The saved section whose browser row is being renamed, by name. */
export const useSectionRename = create<{ name: string | null }>(() => ({ name: null }));

/** What the dialog left on each plane, so Edit goes on from its fields; view state, as the section on show. */
let drafts: readonly SectionDraft[] = [];
onDesignLeft(() => {
  drafts = [];
  useSectionRename.setState({ name: null });
});

const design = () => useStore.getState().snapshot?.state;
const saved = (): readonly KeptSection[] => design()?.savedSections ?? [];

async function run(id: SectionCommand, params: Record<string, unknown>, intent: string): Promise<boolean> {
  return (await useStore.getState().mutate({ op: "execute", id, params }, intent)).ok;
}

// ---- the dialog --------------------------------------------------------------------------------------------------------

/** Section Analysis: a new plane; a plane or a flat face selected is the one it cuts on. */
export function startSection(): void {
  const s = useStore.getState();
  const picked = s.selection.length === 1 ? sectionBaseOf(s.selection[0]!) : null;
  s.openDialog(newSectionDialog(design()?.section, picked && !("refused" in picked) ? picked : null), true);
}

function open(d: SectionDialogState | null): void {
  if (d) useStore.getState().openDialog(d);
}
export const editSectionPlane = (id?: number): void => open(editPlane(design()?.section, saved(), drafts, id));
/** Edit Section Analysis on a saved section. One of several planes that is not on show is shown first, beside the section:
 *  the dialog then moves one of its planes, and Save keeps the others. */
export async function editSavedSection(name: string): Promise<void> {
  const x = saved().find((s) => s.name === name), gen = useStore.getState().dialogGen;
  if (x && x.planes.length > 1 && !planesOf(design()?.section, x).length) {
    if (!(await run("inspect.section.show", { section: name, add: true }, `show ${name}`)) || useStore.getState().dialogGen !== gen) return;
  }
  open(editSaved(design()?.section, saved(), drafts, name));
}

/** Save: the plane joins the section on show, or moves, and is kept as a saved section. A new plane's dialog stays open for
 *  the next one. */
export async function applySection(d: SectionDialogState, call: OpCall): Promise<void> {
  const s = useStore.getState(), gen = s.dialogGen;
  if (s.busy) return;
  const made = sectionPreview(d, design()?.section).plane;
  const r = await s.mutate(call, `${d.editing === null ? "a section on" : "move the section to"} ${d.base?.label ?? "a plane"}`);
  if (!r.ok) return;
  const plane = made && design()?.section?.planes.find((c) => sameCut(c, made));
  if (plane) drafts = withDraft(drafts, d, plane);
  const now = useStore.getState();
  if (now.dialogGen !== gen || !isSectionDialog(now.dialog)) return;
  if (d.editing === null) now.patchDialog(nextPlane);
  else now.openDialog(null);
}

// ---- the status item's card --------------------------------------------------------------------------------------------

/** What a field's text comes to in mm or degrees, an expression over the design's parameters too; null: it does not read. */
async function numberOf(text: string, kind: FieldKind): Promise<number | null> {
  const plain = plainField(text, kind);
  if (plain !== null || !text.trim()) return plain;
  const r = await useStore.getState().read("expr.evaluate", { expression: text.trim(), kind });
  const v = r.ok ? (r.value as { ok?: boolean; value?: unknown }) : null;
  return v?.ok && typeof v.value === "number" ? v.value : null;
}

/** The card's changes one after another: leaving a field for a box makes two at once, and the second goes on from the first. */
let edits: Promise<unknown> = Promise.resolve();
const next = <T>(run: () => Promise<T>): Promise<T> => {
  const done = edits.then(run);
  edits = done.catch(() => undefined);
  return done;
};

async function change(id: number, edit: CardEdit): Promise<void> {
  const section = design()?.section, c = section?.planes.find((x) => x.id === id);
  if (section && c) await run("inspect.section", cardParams(section, saved(), c, edit), `move Section ${id}`);
}
/** One change on the card of the plane `id`: one command, so one undo step. */
export const editOnCard = (id: number, edit: CardEdit): Promise<void> => next(() => change(id, edit));
/** A number typed on the card; a text that is none is said, and changes nothing. */
export const typeOnCard = (id: number, key: "distance" | "x" | "y" | "thickness", label: string, text: string): Promise<void> =>
  next(async () => {
    const kind = key === "distance" || key === "thickness" ? "length" : "angle", v = await numberOf(text, kind);
    if (v === null) return useStore.getState().say(`${label} must be ${kind === "length" ? "a length such as 10 or 10 mm" : "an angle such as 45 or 45 deg"}, or an expression`, true);
    await change(id, { [key]: v });
  });
/** Edit Section Analysis from the card, once what was typed there is in. */
export const editFromCard = (id: number): Promise<void> => next(async () => editSectionPlane(id));

// ---- the planes and the saved sections --------------------------------------------------------------------------------

/** Whether a plane's own eye is open: it cuts, or it comes back with the hidden Analysis folder. */
export const planeShown = (c: SectionPlane): boolean => !c.hidden || (design()?.section?.folder ?? []).includes(c.id);
/** The planes no saved section has: they have rows of their own. */
export const unsavedPlanes = (): SectionPlane[] => (design()?.section?.planes ?? []).filter((c) => !savedOf(saved(), c));
export function savedShown(x: SavedSection): boolean {
  const planes = planesOf(design()?.section, x);
  return planes.length > 0 && planes.every(planeShown);
}

export const showPlane = (id: number, on: boolean) => run("inspect.section", on ? { show: id } : { hide: id }, `${on ? "show" : "hide"} Section ${id}`);
export const removePlane = (id: number) => run("inspect.section", { remove: id }, `take Section ${id} out`);
export const showAnalysis = (on: boolean) => run("inspect.section", { folder: on }, `${on ? "show" : "hide"} the section view`);
export const turnOffSection = () => run("inspect.section", { clear: true }, "turn off the section view");
export async function showSavedSection(x: SavedSection, on: boolean): Promise<void> {
  if (on) return void (await run("inspect.section.show", { section: x.name, add: true }, `show ${x.name}`));
  const steps = planesOf(design()?.section, x).map((c) => ({ command: "inspect.section", params: { remove: c.id } }));
  // One step of Undo, however many planes it has.
  if (steps.length) await useStore.getState().mutate(steps.length === 1 ? { op: "execute", id: "inspect.section", params: steps[0]!.params } : { op: "batch", steps }, `hide ${x.name}`);
}
/** Renames a saved section; whether it has that name now. */
export async function renameSection(name: string, to: string): Promise<boolean> {
  const next = to.trim();
  if (next === "" || next === name) return next !== "";
  if (!(await run("inspect.section.rename", { section: name, name: next }, `rename ${name} to ${next}`))) return false;
  sectionRowBecame({ kind: "saved", name }, { kind: "saved", name: next });
  return true;
}
/** Keeps one plane as a saved section, the next free "Section N", and names it in its row. */
export async function savePlane(id: number): Promise<void> {
  const name = nextSectionName(saved());
  if (!(await run("inspect.section.save", { name, plane: id }, `save ${name}`))) return;
  sectionRowBecame({ kind: "plane", id }, { kind: "saved", name });
  useSectionRename.setState({ name });
}

/** Keeps the whole section on show under `name`. */
export const saveShown = (name: string) => run("inspect.section.save", { name }, `save the section as ${name}`);

/** Shows a saved section in place of what is on show; the open dialog goes on from it. */
export async function showSavedAlone(name: string): Promise<void> {
  const gen = useStore.getState().dialogGen;
  if (!(await run("inspect.section.show", { section: name }, `show ${name}`))) return;
  const now = useStore.getState(), d = editSaved(design()?.section, saved(), drafts, name);
  if (d && now.dialogGen === gen && isSectionDialog(now.dialog)) now.patchDialog(d);
}

/** Deletes a saved section and takes its planes off the view. A dialog on one of them goes on as a new plane, else its
 *  Save would move a plane that is gone and keep the deleted name again (upstream #32599). */
export async function deleteSaved(name: string): Promise<void> {
  const gen = useStore.getState().dialogGen, step = saved().find((x) => x.name === name)?.step;
  if (!(await run("inspect.section.delete", { section: name }, `delete ${name}`))) return;
  const now = useStore.getState(), d = now.dialog;
  if (now.dialogGen !== gen || !isSectionDialog(d)) return;
  const gone = d.editing !== null && !design()?.section?.planes.some((c) => c.id === d.editing);
  if (gone || d.saved === step) now.patchDialog({ ...(gone ? { editing: null } : {}), ...(d.saved === step ? { saved: null } : {}) });
}

// ---- the picked row's keys -----------------------------------------------------------------------------------------------

/** V: shows or hides the row picked in the Analysis folder; whether one is. */
export function toggleSectionRow(now: boolean): boolean {
  const row = pickedSectionRow(), section = design()?.section;
  if (!row) return false;
  const c = row.kind === "plane" ? unsavedPlanes().find((x) => x.id === row.id) : undefined;
  const x = row.kind === "saved" ? saved().find((s) => s.name === row.name) : undefined;
  if (!c && !x && !(row.kind === "folder" && section?.planes.length)) return false;
  if (!now) return true;
  if (c) void showPlane(c.id, !planeShown(c));
  else if (x) void showSavedSection(x, !savedShown(x));
  else void showAnalysis(section!.folder !== null);
  return true;
}
/** F2: renames the saved section whose row is picked; whether one is. */
export function renameSectionRow(now: boolean): boolean {
  const x = saved().find((s) => isRow(pickedSectionRow(), { kind: "saved", name: s.name }));
  if (x && now) useSectionRename.setState({ name: x.name });
  return x !== undefined;
}

// ---- the menus ---------------------------------------------------------------------------------------------------------

const EDIT = "Edit Section Analysis";

export function analysisItems(): MenuItem[] {
  const section = design()?.section, none = section?.planes.length ? null : "no plane is in the section";
  return [
    { label: "Show/Hide", icon: "eye", key: "V", disabled: none, run: () => void showAnalysis(section?.folder !== null) },
    "sep",
    { label: "Turn Off Section View", icon: "section", disabled: none, run: () => void turnOffSection() },
  ];
}

export function planeItems(c: SectionPlane): MenuItem[] {
  return [
    { label: EDIT, icon: "section", run: () => editSectionPlane(c.id) },
    { label: "Save", icon: "section", run: () => void savePlane(c.id) },
    "sep",
    { label: "Delete", icon: "delete", run: () => void removePlane(c.id) },
    "sep",
    { label: "Show/Hide", icon: "eye", key: "V", run: () => void showPlane(c.id, !planeShown(c)) },
  ];
}

export function savedItems(x: SavedSection): MenuItem[] {
  return [
    { label: EDIT, icon: "section", run: () => void editSavedSection(x.name) },
    "sep",
    { label: "Rename", icon: "rename", key: "F2", run: () => useSectionRename.setState({ name: x.name }) },
    { label: "Delete", icon: "delete", run: () => void deleteSaved(x.name) },
    "sep",
    { label: "Show/Hide", icon: "eye", key: "V", run: () => void showSavedSection(x, !savedShown(x)) },
  ];
}

/** Section View on a face, an origin plane or a construction plane: the dialog, with that plane picked. */
export function sectionViewItem(sel: Sel, placement?: number): MenuItem {
  return {
    label: "Section View",
    icon: "section",
    run: () => {
      const s = useStore.getState(), base = sectionBaseOf(sel, placement);
      if (!base) return;
      if ("refused" in base) return s.say(base.refused, true);
      s.select(null);
      s.openDialog(newSectionDialog(design()?.section, base));
    },
  };
}

/** What a right-click on a cut face offers. */
export function sectionCutItems(plane: number): MenuItem[] {
  return [
    { label: "Edit Section View", icon: "section", run: () => editSectionPlane(plane) },
    { label: "Turn Off Section View", icon: "section", run: () => void removePlane(plane) },
  ];
}
