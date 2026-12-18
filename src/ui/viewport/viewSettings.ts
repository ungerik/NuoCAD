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
import { drawnWith, holdMinDistance, PERSPECTIVE_FOV, type OrbitCamera } from "./camera";

export { PERSPECTIVE_FOV };

/** The engine's style ids in index order (`ui.visual_style` 0..3), with the menu label (navigation_slots.rs). */
export const VISUAL_STYLES = [
  { id: "shaded_with_edges", label: "Shaded with edges" },
  { id: "shaded", label: "Shaded" },
  { id: "wireframe", label: "Wireframe" },
  { id: "shaded_with_hidden_edges", label: "Shaded with hidden edges" },
] as const;

/** 0 shaded with edges, 1 shaded, 2 wireframe, 3 shaded with hidden edges. */
export type VisualStyle = 0 | 1 | 2 | 3;

/** What a visual style draws of a body (viewport.rs body_scene): faces, edges, and edges behind the model, faintly. */
export function styleDraws(style: VisualStyle): { faces: boolean; edges: boolean; hiddenEdges: boolean } {
  return { faces: style !== 2, edges: style !== 1, hiddenEdges: style === 3 };
}

/** The field of view the `perspective_fov` preference accepts (prefs.rs: 15°..90°; default PERSPECTIVE_FOV). */
const FOV_RANGE = [(15 * Math.PI) / 180, (90 * Math.PI) / 180] as const;

/** How close (radians) the camera must be to a standard axis view for `autoOrthoFaces` to draw it orthographic
 *  (lib.rs ORTHO_FACE_TOLERANCE, #2682): exact axis views land inside it, free orbiting does not linger in it. */
export const ORTHO_FACE_TOLERANCE = Math.PI / 180;

export interface ViewSettings {
  /** The projection the user chose (`ui.perspective`); a sketch draws orthographic whatever it says. */
  readonly perspective: boolean;
  /** Perspective while orbiting, orthographic on the standard views (`ui.auto_ortho_faces`, #2682). */
  readonly autoOrthoFaces: boolean;
  readonly visualStyle: VisualStyle;
  /** The ground grid outside a sketch (`ui.show_grid`); an open sketch has its own Sketch Grid (sketch/grid.ts). */
  readonly showGrid: boolean;
  /** The perspective field of view in radians (the `perspective_fov` preference). */
  readonly perspectiveFov: number;
}

/** Upstream's defaults (lib.rs UiState::default, prefs.rs). */
export const DEFAULT_VIEW_SETTINGS: ViewSettings = { perspective: false, autoOrthoFaces: false, visualStyle: 0, showGrid: true, perspectiveFov: PERSPECTIVE_FOV };

export const useViewSettings = create<ViewSettings>()(() => DEFAULT_VIEW_SETTINGS);

/** Whether the camera faces a standard axis view within `tol` radians (render camera.rs aligned_standard_view): top or
 *  bottom at any yaw, or a side view at pitch 0 with the yaw on a quarter turn. */
export function alignedStandardView(c: Pick<OrbitCamera, "yaw" | "pitch">, tol: number): boolean {
  if (!Number.isFinite(c.yaw) || !Number.isFinite(c.pitch) || !(tol > 0)) return false;
  if (Math.PI / 2 - Math.abs(c.pitch) <= tol) return true;
  if (Math.abs(c.pitch) > tol) return false;
  const q = c.yaw / (Math.PI / 2);
  const off = q - Math.floor(q);
  return Math.min(off, 1 - off) * (Math.PI / 2) <= tol;
}

/** Is the view drawn in perspective (lib.rs perspective_view)? The setting, except while a sketch is open (always
 *  orthographic, #2144) or in the `autoOrthoFaces` mode, where the standard views are orthographic. */
export function perspectiveView(s: ViewSettings, c: Pick<OrbitCamera, "yaw" | "pitch">, sketchOpen: boolean): boolean {
  if (sketchOpen) return false;
  if (s.autoOrthoFaces) return !alignedStandardView(c, ORTHO_FACE_TOLERANCE);
  return s.perspective;
}

/** How the settings draw camera `c` (the viewport's projection rule; lib.rs view_fov, camera.rs hold_min_distance): in
 *  perspective with the setting's field of view and the eye at least `min` off the target, or orthographic. */
export function drawnCamera(c: OrbitCamera, s: ViewSettings, sketchOpen: boolean, min: number): OrbitCamera {
  return holdMinDistance(drawnWith(c, perspectiveView(s, c, sketchOpen) ? s.perspectiveFov : 0), min);
}

/** The field of view a stored setting gives: the stored angle inside the accepted range, else the default
 *  (prefs.rs perspective_fov: a hand-edited angle out of range costs that setting only). */
export function acceptedFov(v: unknown): number {
  return typeof v === "number" && v >= FOV_RANGE[0] && v <= FOV_RANGE[1] ? v : PERSPECTIVE_FOV;
}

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
