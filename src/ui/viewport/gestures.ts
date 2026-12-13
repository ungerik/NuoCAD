// Trackpad swipes and the standard views (ui-egui navigation.rs WebWheelGestures, upstream be873036 #4834 and
// 04dc68d9 #3446; Front … Isometric View, 8cbde001 #5058).
//
// A wheel event in pixels without Ctrl is a trackpad swipe when a swipe is already under way (one came within 100 ms)
// or it is not a mouse wheel's notch (it moves sideways, or less than 40 px): a swipe pans the view, and with Shift it
// orbits it (the Fusion preset). A notch, a wheel in lines, and a pinch (Ctrl, as the browser sends it) zoom at the
// cursor, as before.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { type OrbitCamera } from "./camera";

/** A swipe ends when no wheel event came for this long (navigation.rs IDLE). */
const SWIPE_IDLE_MS = 100;
/** A vertical wheel event at least this many pixels long, alone, is a mouse wheel's notch (WHEEL_STEP_MIN). */
const WHEEL_STEP_MIN = 40;

let lastSwipe: number | null = null;

export type WheelAction = "pan" | "orbit" | "zoom";

/** What a wheel event does, from its delta mode (0 pixels, 1 lines), deltas, modifiers and time (ms). */
export function wheelAction(e: { deltaMode: number; deltaX: number; deltaY: number; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; altKey: boolean }, now: number): WheelAction {
  if (lastSwipe !== null && !(now >= lastSwipe && now - lastSwipe < SWIPE_IDLE_MS)) lastSwipe = null;
  const pixels = e.deltaMode === 0;
  const moved = Number.isFinite(e.deltaX) && Number.isFinite(e.deltaY) && (e.deltaX !== 0 || e.deltaY !== 0);
  const notch = e.deltaX === 0 && Math.abs(e.deltaY) >= WHEEL_STEP_MIN;
  if (pixels && moved && !e.ctrlKey && (lastSwipe !== null || !notch)) {
    lastSwipe = now;
    return e.shiftKey && !e.metaKey && !e.altKey ? "orbit" : "pan";
  }
  lastSwipe = null;
  return "zoom";
}

/** Front … Isometric: the camera's yaw and pitch for each (camera.rs StandardView::angles), in the order Ctrl+1…7 take. */
export const STANDARD_VIEWS = [
  { id: "view.front", label: "Front", yaw: 0, pitch: 0 },
  { id: "view.back", label: "Back", yaw: Math.PI, pitch: 0 },
  { id: "view.left", label: "Left", yaw: Math.PI / 2, pitch: 0 },
  { id: "view.right", label: "Right", yaw: -Math.PI / 2, pitch: 0 },
  { id: "view.top", label: "Top", yaw: 0, pitch: Math.PI / 2 - 1e-4 },
  { id: "view.bottom", label: "Bottom", yaw: 0, pitch: -(Math.PI / 2 - 1e-4) },
  { id: "view.isometric", label: "Isometric", yaw: -Math.PI / 4, pitch: 0.6154797086703874 },
] as const;

/** The camera turned to standard view `i` (0 Front … 6 Isometric), upright (camera.rs set_view levels the roll), its
 *  target and distance kept. */
export function standardView(c: OrbitCamera, i: number): OrbitCamera {
  const v = STANDARD_VIEWS[i]!;
  return { ...c, yaw: v.yaw, pitch: v.pitch, roll: 0 };
}
