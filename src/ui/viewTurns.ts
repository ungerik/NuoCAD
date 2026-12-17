// Where the view goes around a sketch and around Extrude, as Preferences say (ui-egui lib.rs look_at_opened_sketch,
// PreSketchView, turn_for_extrude, return_from_extrude_view; prefs.rs SketchExitView): a sketch opened turns the view to
// face it unless "Turn to face a sketch when it opens" is off (upstream 94b399e98, #9188); when it ends the view stays,
// goes back to the view from before it opened, or goes back unless it was turned meanwhile ("When a sketch ends",
// 436ee9509, #7038); Extrude opening turns the view to isometric and closing goes back, each when asked for (f0d47e1d2,
// #9176), back to the view Extrude was clicked in when that finished an open sketch first (8ac4c0360, #10571).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { prefs, type SketchExitView } from "./prefs";
import { useStore } from "./store";
import { axes, camera, dot, type OrbitCamera } from "./viewport/camera";
import { standardView } from "./viewport/gestures";
import { reloadOnHotUpdate } from "./hot";

/** The views around opening the open sketch: from before it, and the one facing it then (null until the look-at runs). */
let preSketch: { readonly sketch: string; readonly before: OrbitCamera; readonly facing: OrbitCamera | null } | null = null;
/** The view Extrude goes back to when it closes. */
let preExtrude: OrbitCamera | null = null;
/** The view a command that ends an open sketch was clicked in, taken before the sketch's own end turns the view. */
let preCommand: OrbitCamera | null = null;

/** A sketch just opened: the view turns to face it (the Viewport's look-at) unless Preferences keep it, and the view
 *  from before is remembered for when the sketch ends. */
export function lookAtOpenedSketch(sketch: string): void {
  const before = camera.goal();
  if (prefs().sketch_open_look_at) {
    preSketch = { sketch, before, facing: null };
    useStore.getState().requestLookAtSketch();
  } else preSketch = { sketch, before, facing: before };
}

/** The Viewport's look-ats so far, and the view the last one turned to: a replay takes it as the view it framed. */
let faced: { readonly count: number; readonly view: OrbitCamera | null } = { count: 0, view: null };

/** How many look-ats the Viewport ran, and the view the last one turned to. */
export function lastLookAt(): { readonly count: number; readonly view: OrbitCamera | null } {
  return faced;
}

/** The Viewport turned the view to face `sketch` (its look-at): that is the view the sketch opened with. */
export function facedSketch(sketch: string, facing: OrbitCamera): void {
  faced = { count: faced.count + 1, view: facing };
  if (preSketch?.sketch === sketch && !preSketch.facing) preSketch = { ...preSketch, facing };
}

/** Whether two cameras look the same way: pans and zooms move a camera without turning it. Half a degree absorbs the
 *  rounding of the animation that turned the view (prefs.rs same_orientation). */
export function sameOrientation(a: OrbitCamera, b: OrbitCamera): boolean {
  const near = Math.cos((0.5 * Math.PI) / 180);
  // The screen's own axes, so a roll counts as a turn (and a pole's heading and roll trade places without one).
  const p = axes(a), q = axes(b);
  return dot(p.back, q.back) > near && dot(p.right, q.right) > near;
}

/** The view to turn to when a sketch ends with the camera at `now`, or null to leave it (prefs.rs view_after): `before`
 *  is the view from before the sketch opened and `facing` the one it opened with. Going back keeps `now`'s projection. */
export function viewAfterSketch(exit: SketchExitView, before: OrbitCamera, facing: OrbitCamera, now: OrbitCamera): OrbitCamera | null {
  const back = { ...before, perspective: now.perspective };
  if (exit === "previous") return back;
  if (exit === "unless_rotated") return sameOrientation(facing, now) ? back : null;
  return null;
}

/** The open sketch `sketch` ended (Finish Sketch, Cancel, a double Esc): the view goes where Preferences say. Only the
 *  views saved when this sketch opened count: one opened another way saved none. */
export function sketchEnded(sketch: string): void {
  const view = preSketch;
  preSketch = null;
  if (!view || view.sketch !== sketch || !view.facing) return;
  const to = viewAfterSketch(prefs().sketch_exit_view, view.before, view.facing, camera.goal());
  if (to) camera.animateTo(to);
}

/** A command that finishes the open sketch first (Extrude) was clicked: the view it was clicked in. */
export function noteCommandView(): void {
  preCommand = camera.goal();
}

/** Extrude opened: the view turns to isometric when Preferences say so, remembering the view from before for when it
 *  closes. */
export function extrudeOpened(): void {
  const before = preCommand ?? camera.goal();
  preCommand = null;
  const p = prefs();
  if (!p.extrude_view_isometric) return;
  preExtrude = p.extrude_view_return ? before : null;
  camera.animateTo(standardView(camera.goal(), 6));
}

/** Extrude closed, however it closed: the view goes back to where it was before Extrude turned it. */
export function extrudeClosed(): void {
  preCommand = null;
  const before = preExtrude;
  preExtrude = null;
  if (before) camera.animateTo({ ...before, perspective: camera.goal().perspective });
}

// Extrude's dialog opening and closing, whichever way (a new extrude, Edit Feature, OK, Cancel, Esc).
useStore.subscribe((n, p) => {
  const open = n.dialog?.kind === "extrude", was = p.dialog?.kind === "extrude";
  if (open && !was && !n.replay) extrudeOpened();
  else if (!open && was) extrudeClosed();
});

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
