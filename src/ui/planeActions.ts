// What a construction plane's row and its square in the view do (ui-egui context_menu.rs and browser.rs at b01cd951):
// sketch on it, measure another plane from it, edit, rename, show or hide, delete. The eye is view state, as a body's is;
// every other change is a command, so Undo takes it back.

import { create } from "zustand";
import type { PlaneView } from "../ops/cadops";
import { createSketchOn, start } from "./actions";
import type { MenuItem } from "./shell/Menu";
import { useStore } from "./store";

/** The construction plane whose browser row is being renamed (F2, Rename), by step id. */
export const usePlaneRename = create<{ id: string | null }>(() => ({ id: null }));

export function planeById(step: string): PlaneView | null {
  return useStore.getState().snapshot?.planes?.find((p) => p.id === step) ?? null;
}

/** The construction planes selected: in the browser, in the view, or by their timeline items. */
export function selectedPlanes(): PlaneView[] {
  const steps = new Set(useStore.getState().selection.flatMap((x) => (x.kind === "cplane" || x.kind === "feature" ? [x.step] : [])));
  return [...steps].flatMap((id) => planeById(id) ?? []);
}

export async function renamePlane(step: string, name: string): Promise<void> {
  const now = planeById(step)?.name;
  const next = name.trim();
  if (!next || next === now) return;
  await useStore.getState().mutate({ op: "amend", stepId: step, params: { name: next } }, `rename ${now ?? "the plane"} to ${next}`);
}

/** Whether the open sketch lies on this plane, or on one measured from it. */
function carriesOpenSketch(step: string): boolean {
  const snap = useStore.getState().snapshot;
  const params = (id: unknown) => snap?.steps.find((x) => x.stepId === id)?.params;
  // A plane is only ever measured from an earlier step, so the walk ends.
  for (let on = params(snap?.state.activeSketch)?.["plane"]; typeof on === "string"; on = params(on)?.["base"]) if (on === step) return true;
  return false;
}

/** Deletes a construction plane. Not the one under the open sketch, which a click beside the sketch's curves picks:
 *  upstream asks first when other features would fail (delete.rs `checked`); here the sketch is to be finished first. */
export async function deletePlane(step: string): Promise<void> {
  const s = useStore.getState();
  const name = planeById(step)?.name ?? "the plane";
  if (carriesOpenSketch(step)) return s.say(`Delete: the open sketch lies on ${name}. Finish the sketch first`, true);
  await s.mutate({ op: "retract", stepId: step }, `delete ${name}`);
}

export function planeMenuItems(step: string): MenuItem[] {
  const p = planeById(step);
  if (!p) return [];
  const s = useStore.getState();
  const from = (id: string) => () => (useStore.getState().select({ kind: "cplane", step }), void start(id));
  return [
    { label: "Create Sketch", icon: "sketch", run: () => void createSketchOn(p.id, p.name) },
    { label: "Offset Plane", icon: "plane", run: from("construct.plane.offset") },
    { label: "Plane at Angle", icon: "plane_angle", run: from("construct.plane.at_angle") },
    "sep",
    { label: "Edit Feature", run: () => void import("./shell/Browser").then((m) => m.editFeature(step)) },
    { label: "Rename", icon: "rename", key: "F2", run: () => usePlaneRename.setState({ id: step }) },
    { label: "Show/Hide", key: "V", run: () => s.togglePlane(step) },
    "sep",
    { label: "Delete", icon: "delete", key: "Del", run: () => void deletePlane(step) },
  ];
}
