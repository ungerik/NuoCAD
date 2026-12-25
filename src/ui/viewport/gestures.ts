// Trackpad swipes and the standard views (ui-egui navigation.rs WebWheelGestures, upstream be873036 #4834 and
// 04dc68d9 #3446; Front … Isometric View, 8cbde001 #5058).
//
// A wheel event in pixels without Ctrl is a trackpad swipe when a swipe is already under way (one came within 100 ms)
// or it is not a mouse wheel's notch (it moves sideways, or less than 40 px): a swipe pans the view, and with Shift it
// orbits it (the Fusion preset). A notch, a wheel in lines, and a pinch (Ctrl, as the browser sends it) zoom at the
// cursor, as before.
// Preferences › Navigation › Scroll wheel in the browser (upstream 0efc31d7 #16464, read at b01cd951): Always zoom takes
// every vertical step with no modifier held as a notch, so a smooth-scrolling mouse wheel zooms; a swipe already under
// way, a sideways step, Shift (orbit) and Alt or Cmd (pan) still move the view as a swipe. Automatic and Always pan
// route as above; only Automatic asks once about a smooth wheel (wheelHint.ts).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import type { BrowserScrollWheel } from "../prefs";

export { STANDARD_VIEWS, standardView } from "../../view/orbit";

/** A swipe ends when no wheel event came for this long (navigation.rs IDLE). */
const SWIPE_IDLE_MS = 100;
/** A vertical wheel event at least this many pixels long, alone, is a mouse wheel's notch (WHEEL_STEP_MIN). */
const WHEEL_STEP_MIN = 40;

export type WheelAction = "pan" | "orbit" | "zoom";

/** What a wheel event does, from its delta mode (0 pixels, 1 lines), deltas, modifiers, time (ms) and the Scroll wheel
 *  preference. */
export function createWheelAction() {
  let lastSwipe: number | null = null;
  return function wheelAction(e: { deltaMode: number; deltaX: number; deltaY: number; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; altKey: boolean }, now: number, mode: BrowserScrollWheel = "automatic"): WheelAction {
    if (lastSwipe !== null && !(now >= lastSwipe && now - lastSwipe < SWIPE_IDLE_MS)) lastSwipe = null;
    const pixels = e.deltaMode === 0;
    const moved = Number.isFinite(e.deltaX) && Number.isFinite(e.deltaY) && (e.deltaX !== 0 || e.deltaY !== 0);
    const alwaysZoom = mode === "always_zoom" && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey;
    const notch = e.deltaX === 0 && (Math.abs(e.deltaY) >= WHEEL_STEP_MIN || alwaysZoom);
    if (pixels && moved && !e.ctrlKey && (lastSwipe !== null || !notch)) {
      lastSwipe = now;
      return e.shiftKey && !e.metaKey && !e.altKey ? "orbit" : "pan";
    }
    lastSwipe = null;
    return "zoom";
  };
}

/** The main viewport's gesture history. Each embedded viewer keeps its own. */
export const wheelAction = createWheelAction();
