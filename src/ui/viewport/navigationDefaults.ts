// Keep the viewer independent of the editor's global preferences and storage.
import type { Prefs } from "../prefs.js";

export const DEFAULT_NAVIGATION = {
  arcball_orbit: false,
  arcball_sensitivity: 2,
  free_orbit: false,
  free_orbit_key: "none",
  free_orbit_upright: false,
  upright_orbit_unrolls: true,
  browser_scroll_wheel: "automatic",
} as const;

export type ViewerNavigation = Pick<Prefs, keyof typeof DEFAULT_NAVIGATION>;
