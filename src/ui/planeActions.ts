// What a construction plane's, axis's or point's row and its shape in the view do (ui-egui context_menu.rs plane_items and
// browser.rs at 0b976da3): sketch on a plane, measure another from it, edit, rename, show or hide, delete. The eye is view
// state, as a body's is; every other change is a command, so Undo takes it back.

import { create } from "zustand";
import type { DatumKind } from "../ops/construct";
import type { Snapshot } from "../runtime/protocol";
import { createSketchOn, start } from "./actions";
import { sectionCutItems, sectionViewItem } from "./section/actions";
import type { MenuItem } from "./shell/Menu";
import { useStore, type Sel } from "./store";

/** The construction geometry whose browser row is being renamed (F2, Rename), by step id. */
export const useDatumRename = create<{ id: string | null }>(() => ({ id: null }));

/** A construction plane, axis or point: its step id, its name, and which it is. */
export interface Datum {
  readonly id: string;
  readonly name: string;
  readonly kind: DatumKind;
}

/** The design's construction geometry: planes, then axes, then points. */
export function datumsOf(snap: Pick<Snapshot, "planes" | "axes" | "points"> | null): (Datum & { readonly component?: string | undefined })[] {
  const of = (kind: DatumKind, list: readonly { readonly id: string; readonly name: string; readonly component?: string }[] | undefined) => (list ?? []).map((x) => ({ id: x.id, name: x.name, kind, component: x.component }));
  return snap ? [...of("plane", snap.planes), ...of("axis", snap.axes), ...of("point", snap.points)] : [];
}

export function datumById(step: string, snap = useStore.getState().snapshot): Datum | null {
  return datumsOf(snap).find((d) => d.id === step) ?? null;
}

/** The selection that is this construction geometry. */
export const datumSel = (d: Datum): Sel => ({ kind: d.kind === "plane" ? "cplane" : d.kind === "axis" ? "caxis" : "cpoint", step: d.id });

/** Whether a selection names a step that has a dialog: construction geometry, or a timeline item. */
export const isStepSel = (x: Sel): x is Extract<Sel, { kind: "cplane" | "caxis" | "cpoint" | "feature" }> => x.kind === "cplane" || x.kind === "caxis" || x.kind === "cpoint" || x.kind === "feature";

/** The construction geometry selected: in the browser, in the view, or by its timeline items. */
export function selectedDatums(): Datum[] {
  const steps = new Set(useStore.getState().selection.flatMap((x) => (isStepSel(x) ? [x.step] : [])));
  return [...steps].flatMap((id) => datumById(id) ?? []);
}

export async function renameDatum(step: string, name: string): Promise<void> {
  const now = datumById(step);
  const next = name.trim();
  if (!next || next === now?.name) return;
  await useStore.getState().mutate({ op: "amend", stepId: step, params: { name: next } }, `rename ${now?.name ?? "the construction geometry"} to ${next}`);
}

/** Deletes a construction plane, axis or point. Not a plane under the open sketch, which a click beside the sketch's curves
 *  picks: upstream asks first when other features would fail (delete.rs `checked`); here the sketch is to be finished
 *  first. */
export async function deleteDatum(step: string): Promise<void> {
  const s = useStore.getState();
  const name = datumById(step)?.name ?? "the construction geometry";
  if (s.snapshot?.state.sketchPlanes?.includes(step)) return s.say(`Delete: the open sketch lies on ${name}. Finish the sketch first`, true);
  await s.mutate({ op: "retract", stepId: step }, `delete ${name}`);
}

/** What a right-click offers on a section's cut face: its plane's items, and below them those of the construction
 *  geometry picked there: a plane in front of it, or an axis or a point, which show over it (context_menu.rs
 *  viewport_items has the section's first). */
export function cutFaceItems(plane: number, picked: Sel | null): MenuItem[] {
  return [...sectionCutItems(plane), ...(picked?.kind === "cplane" || picked?.kind === "caxis" || picked?.kind === "cpoint" ? (["sep", ...datumMenuItems(picked.step)] as const) : [])];
}

export function datumMenuItems(step: string): MenuItem[] {
  const d = datumById(step);
  if (!d) return [];
  const s = useStore.getState();
  const from = (id: string) => () => (useStore.getState().select(datumSel(d)), void start(id));
  return [
    ...(d.kind === "plane"
      ? ([
          { label: "Create Sketch", icon: "sketch", run: () => void createSketchOn(d.id, d.name) },
          { label: "Offset Plane", icon: "plane", run: from("construct.plane.offset") },
          { label: "Plane at Angle", icon: "plane_angle", run: from("construct.plane.at_angle") },
          sectionViewItem({ kind: "cplane", step }),
          "sep",
        ] as MenuItem[])
      : []),
    { label: "Edit Feature", run: () => void import("./shell/Browser").then((m) => m.editFeature(step)) },
    { label: "Rename", icon: "rename", key: "F2", run: () => useDatumRename.setState({ id: step }) },
    { label: "Show/Hide", key: "V", run: () => s.togglePlane(step) },
    "sep",
    { label: "Delete", icon: "delete", key: "Del", run: () => void deleteDatum(step) },
  ];
}
