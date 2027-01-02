// The menus of a feature, a sketch and a placement, one for each place that shows them: the timeline, the browser's rows
// and the view (ui-egui context_menu.rs feature_items, sketch_items and occurrence_items, at solidcraft 0b976da3).

import { openFailureReport } from "../failureReport";
import { ROOT_COMPONENT } from "../../log/document";
import type { OccurrenceView } from "../../ops/occurrences";
import { placeLabel } from "../../view/places";
import { openMoveOccurrence, openRedefine, showOccurrenceProperties, start } from "../actions";
import { exportSketchDxf } from "../dxfExport";
import { datumById, deleteDatum } from "../planeActions";
import { resetToolPending } from "../sketch/tools";
import { useStore } from "../store";
import { SHOW_UNPORTED, unported } from "../unported";
import { behindMarker, markerHeld, rollTo } from "./historyMarker";
import { editDimensionsItem } from "../viewport/featureDims";
import { featureList, type FeatureItem } from "./features";
import type { MenuItem } from "./Menu";

const editFeature = (step: string) => void import("./Browser").then((b) => b.editFeature(step));

/** Of a feature or a sketch. `one`: false while several rows are selected, when what takes one is off. */
export function featureMenuItems(f: FeatureItem, one = true): MenuItem[] {
  const sketch = f.command === "sketch.create", many = one ? {} : { disabled: "select one feature only" };
  const dimensions = editDimensionsItem(f.step);
  return [
    { label: sketch ? "Edit Sketch" : "Edit Feature", icon: sketch ? "sketch" : "edit", run: () => editFeature(f.step), ...many },
    typeof dimensions === "object" ? { ...dimensions, ...many } : dimensions,
    ...(sketch ? [{ label: "Redefine Sketch Plane", icon: "plane", run: () => openRedefine(f.step), ...many } as MenuItem] : []),
    ...(sketch ? [{ label: "Export DXF…", icon: "export", run: () => void exportSketchDxf(f.step, f.name) } as MenuItem] : []),
    ...(SHOW_UNPORTED ? [{ label: "Rename", unported: unported().renameFeature }] : []),
    { label: "Roll History Marker Here", icon: "rollback", run: () => void rollTo(f), disabled: markerHeld(useStore.getState().snapshot), ...many },
    { label: f.suppressed ? "Unsuppress Features" : "Suppress Features", icon: "suppress", run: () => void suppressFeatures(f) },
    "sep",
    ...(f.error ? [{ label: "Copy Error Message", run: () => void navigator.clipboard.writeText(f.error ?? "") } as MenuItem] : []),
    ...(f.kernel ? [{ label: "Kernel Failure Report…", run: () => void openFailureReport(f.step) } as MenuItem] : []),
    { label: "Delete", icon: "delete", key: "Del", run: () => deleteFeature(f.step, f.name) },
    ...(one ? deleteAfterMarker(f) : []),
  ];
}

/** On a feature behind the history marker, all of them in one delete; not where that is this feature alone, which Delete
 *  beside it does (upstream timeline.rs after_marker, #23191). */
function deleteAfterMarker(f: FeatureItem): MenuItem[] {
  const snap = useStore.getState().snapshot, features = f.rolledBack && snap ? behindMarker(featureList(snap)) : [];
  if (features.length < 2) return [];
  const label = `Delete ${features.length} Features after Marker`;
  return [{ label, icon: "delete", run: () => (resetToolPending(), void useStore.getState().mutate({ op: "execute", id: "timeline.delete", params: { features } }, `delete the ${features.length} features behind the history marker`)) }];
}

/** Suppress or unsuppress the features selected, `f` among them, or `f` alone. */
function suppressFeatures(f: FeatureItem): Promise<unknown> {
  const s = useStore.getState(), picked = s.selection.flatMap((x) => (x.kind === "feature" ? [x.step] : []));
  const features = picked.includes(f.step) ? picked : [f.step];
  return s.mutate({ op: "execute", id: "timeline.suppress", params: { features, suppressed: !f.suppressed } }, `${f.suppressed ? "unsuppress" : "suppress"} ${features.length > 1 ? `${features.length} features` : f.name}`);
}

export function deleteFeature(step: string, name: string): void {
  resetToolPending();
  void (datumById(step) ? deleteDatum(step) : useStore.getState().mutate({ op: "retract", stepId: step }, `delete ${name}`));
}

/** Of a finished sketch's region, curve or point right-clicked in the view: Extrude takes the regions selected, or the
 *  sketch of the curve; then the sketch's own menu. */
export function sketchPartMenuItems(sketch: string): MenuItem[] {
  const snap = useStore.getState().snapshot, f = snap && featureList(snap).find((x) => x.step === sketch);
  if (!f) return [];
  const regions = snap.sketches.find((k) => k.stepId === sketch)?.profiles.length;
  return [
    { heading: f.name },
    { label: "Extrude", icon: "extrude", key: "E", disabled: regions ? null : "the sketch has no closed region", run: () => void start("solid.extrude") },
    ...(regions ? [] : [{ label: "Pipe", icon: "pipe", run: () => void start("solid.pipe") } as MenuItem]),
    "sep",
    ...featureMenuItems(f),
  ];
}

/** The places in the world an occurrence stands in: more than one when its parent does. */
export function pathsOfOccurrence(o: OccurrenceView): string[][] {
  const all = useStore.getState().snapshot?.state.instances?.[o.component] ?? [];
  return all.filter((i) => i.path.at(-1) === o.id).map((i) => [...i.path]);
}

/** Of a placement (step A1): every row runs an occurrence command through the registry (agent parity). `at`: the place
 *  right-clicked in the view; from a row, the active one of several, else the first. */
export function occurrenceMenuItems(o: OccurrenceView, at?: readonly string[]): MenuItem[] {
  const s = useStore.getState(), snap = s.snapshot!, components = snap.state.components ?? [];
  const m = (id: string, params: Record<string, unknown>, intent: string) => void s.mutate({ op: "execute", id, params }, intent);
  const paths = pathsOfOccurrence(o), several = paths.length > 1, active = snap.state.activePath ?? [];
  const path = at ?? paths.find((p) => p.join("/") === active.join("/")) ?? paths[0];
  const named = path && several ? { path } : {};
  const activate: MenuItem[] = several && !at
    ? paths.map((p): MenuItem => ({ label: `Activate ${placeLabel(p, snap)}`, icon: "component", run: () => m("component.activate", { component: o.component, occurrence: o.id, path: p }, `activate ${placeLabel(p, snap)}`) }))
    : [{ label: "Activate Placement", icon: "component", run: () => m("component.activate", { component: o.component, occurrence: o.id, ...named }, `activate ${o.name}`) }];
  const items: MenuItem[] = [
    ...activate,
    { label: "Properties", icon: "measure", run: () => void showOccurrenceProperties(o.id, several ? path : undefined) },
    { label: "Move…", icon: "move", run: () => openMoveOccurrence(o, several ? path : undefined) },
    { label: o.grounded ? "Unground" : "Ground", icon: "component", run: () => m("occurrence.ground", { occurrence: o.id, grounded: !o.grounded }, `${o.grounded ? "unground" : "ground"} ${o.name}`) },
    { label: "Copy Instance", icon: "component", tip: "place the same component again, on top of this placement: move it after", run: () => m("occurrence.copy", { occurrence: o.id }, `place ${o.name} again`) },
    { label: "Paste New", icon: "component", tip: "an independent copy of the component and its history", run: () => m("component.paste_new", { component: o.component, occurrence: o.id }, `paste a new copy of ${o.name}`) },
    { heading: "Mirror" },
    ...(["YZ", "XZ", "XY"] as const).map((plane): MenuItem => ({ label: `Mirror across ${plane}`, icon: "mirror", tip: "the same part placed where its mirror image stands (a part symmetric about one of its own mid-planes)", run: () => m("component.mirror", { components: [o.id], plane }, `mirror ${o.name} across ${plane}`) })),
    ...(["YZ", "XZ", "XY"] as const).map((plane): MenuItem => ({ label: `Mirror Opposite Hand across ${plane}`, icon: "mirror", tip: "a new mirrored part that follows this one", run: () => m("component.mirror", { components: [o.id], plane, as: "opposite_hand" }, `mirror ${o.name} across ${plane} as the opposite hand`) })),
  ];
  const dests = [{ id: ROOT_COMPONENT, name: snap.state.rootName ?? s.doc.name }, ...components.map((c) => ({ id: c.id, name: c.name }))].filter((d) => d.id !== o.parent && d.id !== o.component);
  if (dests.length) items.push({ heading: "Move to" }, ...dests.map((d): MenuItem => ({ label: `Move to ${d.name}`, icon: "component", ...(several ? { tip: `out of ${everywhere(o)}` } : {}), run: () => void reparent(o, d, named) })));
  if (keptBecause(o) === null) items.push({ label: "Remove Placement", icon: "delete", ...(several ? { tip: `from ${everywhere(o)}` } : {}), run: () => void removePlacements([o]) });
  return items;
}

/** Why Delete does not take a placement away, or null when it does. */
export function keptBecause(o: OccurrenceView): string | null {
  if (o.id === o.component) return `${o.name} is where its component was made: delete the component from its browser row`;
  const step = useStore.getState().snapshot?.steps.find((st) => st.stepId === o.id);
  return step && step.owner === undefined ? null : `${o.name} came with its import or mirror: delete that step`;
}

/** What to say of a change to a placement whose parent stands in several places, where it is the same one: null when it
 *  stands in one. */
function everywhere(o: OccurrenceView): string | null {
  const n = pathsOfOccurrence(o).length, parent = useStore.getState().snapshot?.state.components?.find((c) => c.id === o.parent)?.name ?? "its component";
  return n > 1 ? `all ${n} places of ${parent}` : null;
}

/** Takes the placements away, one undo step each, and says where a shared one went from every place, or which one stays. */
export async function removePlacements(all: readonly OccurrenceView[]): Promise<void> {
  const s = useStore.getState(), kept = all.flatMap((o) => keptBecause(o) ?? []), said: string[] = [];
  for (const o of all.filter((q) => keptBecause(q) === null)) {
    const from = everywhere(o);
    if (!(await s.mutate({ op: "retract", stepId: o.id }, `remove placement ${o.name}`)).ok) return;
    if (from) said.push(`${o.name} is gone from ${from}`);
  }
  if (said.length || kept.length) useStore.getState().say([...said, ...kept].join("; "), kept.length > 0);
}

/** Puts the placement into the component `to`, out of every place its parent stands in. */
async function reparent(o: OccurrenceView, to: { readonly id: string; readonly name: string }, params: Readonly<Record<string, unknown>>): Promise<void> {
  const from = everywhere(o), s = useStore.getState();
  const r = await s.mutate({ op: "execute", id: "occurrence.reparent", params: { occurrence: o.id, ...params, parent: to.id } }, `move ${o.name} into ${to.name}`);
  if (r.ok && from) s.say(`${o.name} is in ${to.name} now, and gone from ${from}`);
}
