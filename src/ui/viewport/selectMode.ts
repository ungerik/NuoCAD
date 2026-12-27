// The selection mode and the pick filters (ui-egui selection_mode.rs and modules/selection_filter.rs): what a click on the
// model or in the sketch picks while no dialog or tool takes the pick, and so what the pointer lights. The mode is one of
// six, kept between visits as the preference `pick_mode`; a filter switched off leaves its kind out. The drag's shape, a
// rectangle or a lasso, is set beside them; it and the filters last as long as the page. None is a step of the design. Upstream read at solidcraft 0b976da3 (ATTRIBUTION.md).
//
// Parts and Components pick the place clicked, not the component everywhere it stands: the innermost one a body is in, and
// the top one. A body of the design itself is picked as the body.

import { create } from "zustand";
import { ROOT_COMPONENT } from "../../log/document";
import type { Snapshot } from "../../runtime/protocol";
import { placeOfBody } from "../../view/places";
import { PICK_MODES, SelectRefused, type PickMode } from "../../view/selectNames";
import { featureOfFace } from "../dialogs/featurePicks";
import { reloadOnHotUpdate } from "../hot";
import { prefs, setPref, usePrefs } from "../prefs";
import type { MenuItem } from "../shell/Menu";
import { useStore, type Sel } from "../store";

const MODE_LABEL: Readonly<Record<PickMode, string>> = { faces: "Faces & edges", bodies: "Bodies", features: "Features", parts: "Parts", components: "Components", sketch: "Sketch geometry" };

/** The icon of the button that opens the menu, by the mode. */
export const MODE_ICON: Readonly<Record<PickMode, string>> = { faces: "select_faces_edges", bodies: "select_bodies", features: "select_features", parts: "select_parts", components: "select_components", sketch: "select_sketch" };

/** The pick filters: of the solid, then of the open sketch. `datums`, for the origin planes and construction geometry, is
 *  NuoCAD's own (upstream picks them whatever is filtered). */
const SOLID_FILTERS = [["faces", "Faces"], ["edges", "Edges"], ["vertices", "Vertices"], ["datums", "Planes, axes and points"]] as const;
const SKETCH_FILTERS = [["sketch", "Geometry and profiles"], ["sketch_curves", "Curves"], ["sketch_points", "Points"], ["dimensions", "Dimensions"], ["constraints", "Constraints"]] as const;
export type PickFilter = (typeof SOLID_FILTERS)[number][0] | (typeof SKETCH_FILTERS)[number][0];

export interface SelectMode {
  readonly mode: PickMode;
  /** The filters switched off. */
  readonly off: ReadonlySet<PickFilter>;
  /** A drag draws a lasso rather than a rectangle. */
  readonly lasso: boolean;
}

export const useSelectMode = create<SelectMode>()(() => ({ mode: prefs().pick_mode, off: new Set<PickFilter>(), lasso: false }));

/** The mode and the filters for whatever shows their menu, drawn again when any row of it changes: Show Dimensions on
 *  Click is a preference, not part of the mode. */
export function useSelectionMenu(): SelectMode {
  usePrefs((s) => s.prefs.dimensions_on_face_click);
  return useSelectMode();
}

// The mode follows its preference: read at the start, chosen in the Preferences window, or in another tab.
usePrefs.subscribe((s, was) => {
  if (s.prefs.pick_mode !== was.prefs.pick_mode) useSelectMode.setState({ mode: s.prefs.pick_mode });
});
reloadOnHotUpdate(import.meta.hot);

function chooseMode(mode: PickMode): void {
  useSelectMode.setState({ mode });
  setPref("pick_mode", mode);
}

/** Whether the mode picks a whole object from a face. */
export const wholeMode = (m: PickMode): boolean => m !== "faces" && m !== "sketch";

/** Origin planes and construction geometry, which every mode of the solid picks unless they are filtered out. */
const DATUMS = ["plane", "cplane", "caxis", "cpoint"] as const;

/** What a click may pick of the model with no dialog out, as pick.ts takes it: a whole-object mode picks through a face. A
 *  body is what a section's cut face picks: anywhere else its face or edge comes first. In an open sketch (`sketching`) a
 *  cut face is not picked, as it lies under the whole sketch where its Slice cuts. */
export function modelKinds({ mode, off }: SelectMode = useSelectMode.getState(), sketching: boolean = useStore.getState().snapshot?.state.activeSketch != null): Sel["kind"][] {
  if (mode === "sketch") return [];
  const datums = [...(sketching || (mode === "faces" && off.has("faces")) ? [] : ["body" as const]), ...(off.has("datums") ? [] : DATUMS)];
  if (mode !== "faces") return ["face", ...datums];
  return [...(off.has("vertices") ? [] : ["vertex" as const]), ...(off.has("edges") ? [] : ["edge" as const]), ...(off.has("faces") ? [] : ["face" as const]), ...datums];
}

/** Whether the filters let an item of the open sketch be picked; `dimension`: whether a constraint has a value shown. */
export function sketchAllowed(kind: "skcurve" | "skpoint" | "skmid" | "skcons", dimension = false, { off }: SelectMode = useSelectMode.getState()): boolean {
  if (kind === "skcons") return !off.has(dimension ? "dimensions" : "constraints");
  return !off.has("sketch") && !off.has(kind === "skcurve" ? "sketch_curves" : "sketch_points");
}

/** The object the mode picks for what is under the pointer: the item itself, or the body, feature or placed component of a
 *  face, or of a body picked by a section's cut face; `placement`: the further place of its component the face was picked in. */
export function objectOf({ sel, placement }: { readonly sel: Sel; readonly placement?: number }, snap: Snapshot | null | undefined, mode: PickMode = useSelectMode.getState().mode): Sel {
  if ((sel.kind !== "face" && sel.kind !== "body") || !wholeMode(mode) || !snap) return sel;
  const body = snap.bodies.find((b) => b.name === sel.body), whole: Sel = { kind: "body", body: sel.body };
  if (!body || mode === "bodies") return whole;
  if (mode === "features") return { kind: "feature", step: (sel.kind === "face" ? featureOfFace(body, sel.index, snap) : null) ?? body.step };
  const path = placeOfBody({ ...(body.component !== undefined ? { component: body.component } : {}), ...(placement !== undefined ? { placement } : {}) }, snap);
  return path.length ? { kind: "occurrence", path: mode === "parts" ? path : path.slice(0, 1) } : whole;
}

/** A selected or hovered feature or component as the bodies and faces that show it; any other item as it is (a placement
 *  lights the bodies drawn there, one by one: places.ts drawnIn). */
export function shownAs(sel: Sel, snap: Snapshot | null | undefined): Sel[] {
  const firsts = snap?.bodies.filter((b) => b.placement === undefined) ?? [];
  if (snap && sel.kind === "feature") return firsts.flatMap((b) => b.faces.flatMap((_, index) => (featureOfFace(b, index, snap) === sel.step ? [{ kind: "face" as const, body: b.name, index }] : [])));
  if (snap && sel.kind === "component" && sel.id !== ROOT_COMPONENT) {
    const inside = (id: string | undefined): boolean => id !== undefined && id !== ROOT_COMPONENT && (id === sel.id || inside(snap.state.components?.find((c) => c.id === id)?.parent));
    return firsts.filter((b) => inside(b.component)).map((b) => ({ kind: "body", body: b.name }));
  }
  return [sel];
}

/** Runs `select.mode` or `select.filter` (the mode in the filter's three words); returns what the command answers. */
export function setMode(id: "select.mode" | "select.filter", params: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const mode = params["mode"];
  const extra = Object.keys(params).find((k) => k !== "mode");
  if (extra !== undefined) throw new SelectRefused(`unknown field \`${extra}\`, expected \`mode\``, `/params/${extra}`);
  if (id === "select.filter") {
    const as = ({ body: "bodies", face: "faces", component: "parts" } as const)[mode as "body"];
    if (typeof mode !== "string" || !as) throw new SelectRefused("mode must be body, face or component", "/params/mode");
    chooseMode(as);
  } else {
    if (!PICK_MODES.includes(mode as PickMode)) throw new SelectRefused("mode must be faces, bodies, features, parts, components or sketch", "/params/mode");
    chooseMode(mode as PickMode);
  }
  return { mode };
}

export function toggleFilter(id: PickFilter): void {
  const off = new Set(useSelectMode.getState().off);
  if (!off.delete(id)) off.add(id);
  useSelectMode.setState({ off });
}

/** The rows of the Selection mode menu (navigation bar) and of the toolbar's Select panel. */
export function selectionMenuItems(s: SelectMode = useSelectMode.getState()): MenuItem[] {
  const filter = ([id, label]: readonly [PickFilter, string]): MenuItem => ({ label, checked: !s.off.has(id), stay: true, run: () => toggleFilter(id) });
  const shape = (lasso: boolean, label: string): MenuItem => ({ label, checked: s.lasso === lasso, stay: true, run: () => useSelectMode.setState({ lasso }) });
  return [
    { heading: "What a click picks" },
    ...PICK_MODES.map((m): MenuItem => ({ label: MODE_LABEL[m], checked: s.mode === m, stay: true, run: () => chooseMode(m) })),
    "sep",
    { label: "Show dimensions on click", checked: prefs().dimensions_on_face_click, stay: true, run: () => setPref("dimensions_on_face_click", !prefs().dimensions_on_face_click) },
    "sep",
    { heading: s.off.size ? `Solid (pick filters: ${s.off.size} off)` : "Solid" },
    ...SOLID_FILTERS.map(filter),
    { heading: "Sketch" },
    ...SKETCH_FILTERS.map(filter),
    "sep",
    { heading: "Drag shape" },
    shape(false, "Rectangle"),
    shape(true, "Lasso"),
    "sep",
    { label: "Reset filters", icon: "refresh", stay: true, disabled: s.off.size || s.lasso ? null : "every filter is on and a drag draws a rectangle", run: () => useSelectMode.setState({ off: new Set(), lasso: false }) },
  ];
}

/** The navigation bar button's tip: its name and the mode. */
export const modeTip = (s: SelectMode): string => `Selection mode · ${MODE_LABEL[s.mode]}${s.off.size ? ` · ${s.off.size} off` : ""}`;
