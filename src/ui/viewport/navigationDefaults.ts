// Keep the viewer independent of the editor's global preferences and storage.
/** What a small vertical scroll does in the browser (schema/ui_prefs.rs BrowserScrollWheel, upstream 0efc31d7 #16464):
 *  `automatic` tells a trackpad swipe (pan) from a wheel notch (zoom) by gestures.ts's rule and offers once to make a
 *  smooth-scrolling mouse wheel zoom (wheelHint.ts); `always_zoom` takes every unmodified vertical step as a notch;
 *  `always_pan` routes as automatic and is never asked. */
export type BrowserScrollWheel = "automatic" | "always_zoom" | "always_pan";

/** The key that, held at an orbit drag's press, flips its orbit style (prefs.rs FreeOrbitKey; navigation.ts). */
export type FreeOrbitKey = "none" | "alt" | "ctrl";

export interface ViewerNavigation {
  readonly arcball_orbit: boolean;
  readonly arcball_sensitivity: number;
  readonly free_orbit: boolean;
  readonly free_orbit_key: FreeOrbitKey;
  readonly free_orbit_upright: boolean;
  readonly upright_orbit_unrolls: boolean;
  readonly browser_scroll_wheel: BrowserScrollWheel;
}

export const DEFAULT_NAVIGATION = {
  arcball_orbit: false,
  arcball_sensitivity: 2,
  free_orbit: false,
  free_orbit_key: "none",
  free_orbit_upright: false,
  upright_orbit_unrolls: true,
  browser_scroll_wheel: "automatic",
} as const satisfies ViewerNavigation;
