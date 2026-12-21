// The navigation bar's menus and what its projection button does, ported from ui-egui navigation_bar_view.rs at
// 578451de (style_menu, display_menu, display_pick, toggle_projection, tip): the visual-style menu and the View menu
// the settings button opens. Rows for what NuoCAD has not ported are listed, disabled with the reason, as the toolbar
// does. English labels from upstream's assets/locales/en.json.

import { type MenuItem } from "../shell/Menu";
import { SHOW_UNPORTED, unported } from "../unported";
import { useViewSettings, VISUAL_STYLES, type ViewSettings, type VisualStyle } from "./viewSettings";
import { useStore } from "../store";
import { chooseSketchGrid, sketchGridShown } from "../sketch/grid";

/** Why the projection controls are inert: a sketch is always drawn orthographic (nav.perspective.sketch, #2144). */
export const PROJECTION_LOCKED = "Sketch editing uses orthographic view. Finish the sketch to switch perspective.";

/** Writes view settings; the menus take it so a test can run them without the store. */
export type SetSettings = (patch: Partial<ViewSettings>) => void;
const setStore: SetSettings = (patch) => useViewSettings.setState(patch);

/** The projection button and the menu's Perspective rows: the setting flips, unless a sketch is open
 *  (navigation_bar_view.rs toggle_projection). */
export function toggleProjection(s: ViewSettings, sketchOpen: boolean, set: SetSettings = setStore): void {
  if (!sketchOpen) set({ perspective: !s.perspective });
}

/** The style button's tip: its name and the current style (navbar.value_tip "{name} · {value}"). */
export function styleTip(s: ViewSettings): string {
  return `Visual style · ${VISUAL_STYLES[s.visualStyle].label}`;
}

/** The visual-style menu: the four styles, the current one checked, then Translucent in local dev; a pick closes it. */
export function styleMenuItems(s: ViewSettings, set: SetSettings = setStore): MenuItem[] {
  return [
    ...VISUAL_STYLES.map((v, i): MenuItem => ({ label: v.label, checked: s.visualStyle === i, run: () => set({ visualStyle: i as VisualStyle }) })),
    ...(SHOW_UNPORTED ? ["sep" as const, { label: "Translucent", unported: unported().translucent }] : []),
  ];
}

/** The View menu (display_menu): graphics, what the view shows, the projection, view options and the assistant. Rows
 *  stay open on a pick, showing the new state, as upstream's (close_on_pick false). Unported rows are shown in local
 *  dev and compiled out in production builds. */
export function displayMenuItems(s: ViewSettings, sketchOpen: boolean, set: SetSettings = setStore): MenuItem[] {
  const open = sketchOpen ? useStore.getState().snapshot?.state.activeSketch : null;
  const sketchGrid = open ? sketchGridShown(open) : null;
  const projection = (perspective: boolean): MenuItem => ({
    label: perspective ? "Perspective" : "Orthographic",
    checked: s.perspective === perspective,
    disabled: sketchOpen ? PROJECTION_LOCKED : null,
    stay: true,
    run: () => s.perspective !== perspective && toggleProjection(s, sketchOpen, set),
  });
  return [
    ...(SHOW_UNPORTED
      ? [
          { heading: "Graphics" } as MenuItem,
          { label: "Preset", unported: `${unported().control} (ambient occlusion, display quality and supersampling)` },
          "sep" as const,
        ]
      : []),
    { heading: "Show" },
    // In a sketch, the sketch's own grid, the choice kept for the next new sketch (lib.rs view.grid, upstream be9ecd4d0c).
    sketchGrid !== null ? { label: "Grid", checked: sketchGrid, stay: true, run: () => chooseSketchGrid(!sketchGrid) } : { label: "Grid", checked: s.showGrid, stay: true, run: () => set({ showGrid: !s.showGrid }) },
    ...(SHOW_UNPORTED
      ? [
          { label: "Ground shadow", unported: unported().control },
          { label: "Ambient occlusion", unported: unported().control },
          { label: "Origin axes across the whole view", unported: unported().control },
        ]
      : []),
    "sep",
    { heading: "Projection" },
    projection(false),
    projection(true),
    "sep",
    { label: "Perspective while orbiting, ortho on faces", checked: s.autoOrthoFaces, stay: true, run: () => set({ autoOrthoFaces: !s.autoOrthoFaces }) },
    ...(SHOW_UNPORTED
      ? [
          { label: "Show tool at cursor", unported: unported().control },
          { label: "View angles", unported: unported().control },
          "sep" as const,
          { heading: "Assistant" } as MenuItem,
          { label: "Show agent cursor", unported: unported().control },
        ]
      : []),
  ];
}
