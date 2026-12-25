// The view settings the navigation bar sets (ui-egui navigation_bar_view.rs, navigation_slots.rs, lib.rs
// perspective_view): the projection, the visual style, the grid and the "Perspective while orbiting, ortho on faces"
// mode. Upstream read at solidcraft 578451de (ATTRIBUTION.md).
//
// Upstream keeps these between runs in its preferences file (lib.rs prefs_with_panel_layout / load_prefs: `perspective`,
// `auto_ortho_faces`, `visual_style`, `grid`) and the field of view as a preference (prefs.rs `perspective_fov`). NuoCAD
// keeps them in memory: they are not yet stored with the Preferences of src/ui/prefs.ts (TODOS.md). `storedViewSettings`
// and `loadViewSettings` read and write them under upstream's keys, with upstream's reading of a stored value, for that
// step.

import { create } from "zustand";
import { acceptedFov, DEFAULT_VIEW_SETTINGS, type ViewSettings, type VisualStyle } from "../../view/settings.js";

export * from "../../view/settings.js";
export const useViewSettings = create<ViewSettings>()(() => DEFAULT_VIEW_SETTINGS);

/** The settings as upstream's preferences file holds them (the persistence seam). */
export function storedViewSettings(s: ViewSettings = useViewSettings.getState()): Record<string, unknown> {
  return { perspective: s.perspective, auto_ortho_faces: s.autoOrthoFaces, visual_style: s.visualStyle, grid: s.showGrid, perspective_fov: s.perspectiveFov };
}

/** Restores settings saved by `storedViewSettings` (lib.rs load_prefs): a missing or mistyped key keeps its value, a
 *  style past the last is the last. */
export function loadViewSettings(v: unknown): void {
  if (typeof v !== "object" || v === null) return;
  const o = v as Record<string, unknown>;
  const flag = (k: string) => (typeof o[k] === "boolean" ? (o[k] as boolean) : undefined);
  const s = useViewSettings.getState();
  const style = o["visual_style"];
  useViewSettings.setState({
    perspective: flag("perspective") ?? s.perspective,
    autoOrthoFaces: flag("auto_ortho_faces") ?? s.autoOrthoFaces,
    showGrid: flag("grid") ?? s.showGrid,
    visualStyle: typeof style === "number" && Number.isInteger(style) && style >= 0 ? (Math.min(style, 3) as VisualStyle) : s.visualStyle,
    perspectiveFov: "perspective_fov" in o ? acceptedFov(o["perspective_fov"]) : s.perspectiveFov,
  });
}
