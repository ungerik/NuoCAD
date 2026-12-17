// How a pointer, the wheel and the arrow keys turn the view (ui-egui navigation.rs at 0d753a90: orbit_drag_styled,
// orbit_camera_styled, arcball_camera_styled, mouse_free_orbit, decide_orbit_flip, spare_orbit_key,
// snap_orbit_with_pivot, snapped_axis_camera, snapped_quarter_roll; engine view_navigation.rs for the arrow keys).
//
// Every orbit is a step per pointer-move delta applied to the camera as it is now, so a drag always turns the model
// the way the pointer goes on screen from where the view is, never from where the drag began. The style is upstream's:
// the turntable (`orbit`, Z stays up, the pitch stops at the poles), the free orbit (turns about the screen's own axes,
// like a ball under the hand, through both poles), the free orbit's upright variant, and FreeCAD's rounded arcball.
//
// The viewport's bindings, and what each does (the owner's rule: a gesture never both orbits and does something else):
//   left click / drag             select, drag sketch geometry or a canvas, or the running tool's press
//   Shift+left                    add to the selection; a tool's own Shift meaning
//   Ctrl/Cmd+left on geometry     toggle the selection (click), drag geometry (drag)
//   Ctrl/Cmd+left on empty space  orbit (drag); without Shift or Alt; not with a tool out nor in Trace Region
//   left with a nav-bar mode      that mode (orbit, pan, zoom)
//   middle drag                   pan;  Shift+middle drag: orbit
//   right drag                    orbit;  right click: the context menu, or ends a tool's pending shape
//   wheel / pinch (Ctrl+wheel)    zoom;  a trackpad swipe pans;  Shift+swipe orbits
//   arrows                        turn the view;  Ctrl/Cmd+arrows pan
//   presses on a grip, handle or value box (.extrude-grip, .place-grip, .canvas-value) are theirs: no orbit
// On an orbit drag only, the free-orbit key (none by default; Alt or Ctrl/Cmd) held at the press flips the style for
// that drag, unless the binding itself needs the key (Ctrl for the Ctrl+left orbit); Shift held during an orbit drag
// whose binding does not need Shift (all but Shift+middle) snaps the view to the nearest axis or diagonal.

import type { FreeOrbitKey } from "../prefs";
import { sheetRotation, sphereScale } from "./arcball";
import {
  axes,
  back,
  dot,
  lookingFrom,
  orbit,
  orbitFree,
  orbitUnlimited,
  orbitUnlimitedThroughRoll,
  orbitUnrolling,
  ORBIT_RAD_PER_PX,
  rollOf,
  rotateInView,
  upright,
  type OrbitCamera,
  type V3,
} from "./camera";



/** The Navigation preferences an orbit reads. */
export interface OrbitPrefs {
  readonly free_orbit: boolean;
  readonly arcball_orbit: boolean;
  readonly arcball_sensitivity: number;
  readonly free_orbit_upright: boolean;
  readonly upright_orbit_unrolls: boolean;
}

/** One orbit step of (dx, dy) pixels in the turntable or free style (navigation.rs orbit_camera_styled, with the
 *  turntable's unrolling of apply_orbit_with_pivot). */
export function orbitStep(c: OrbitCamera, dx: number, dy: number, p: OrbitPrefs, freeStyle: boolean): OrbitCamera {
  if (!freeStyle) return p.upright_orbit_unrolls ? orbitUnrolling(c, dx, dy) : orbit(c, dx, dy);
  // The same preference as the upright orbit's: the pointer is read through the view's roll. Free orbit keeps the roll.
  if (p.free_orbit_upright && p.upright_orbit_unrolls) return orbitUnlimitedThroughRoll(c, dx, dy);
  if (p.free_orbit_upright) return orbitUnlimited(c, dx, dy);
  return orbitFree(c, dx, dy);
}

/** A pointer position in the viewport's normalised device coordinates (navigation.rs arcball_ndc). */
const ndc = (x: number, y: number, w: number, h: number): [number, number] => [(2 * x) / Math.max(1, w) - 1, 1 - (2 * y) / Math.max(1, h)];

/** The rounded arcball's step (navigation.rs arcball_camera_styled): the camera turns by the sheet's rotation from the
 *  pointer's previous position (`x - dx`, `y - dy`) to its current one, in a viewport `w` × `h`; the sphere is centred
 *  in the view (NuoCAD has no orbit point yet). FreeCAD's `r.invert()` is the negative sign: dragging right turns the
 *  model right. */
export function arcballStep(c: OrbitCamera, x: number, y: number, dx: number, dy: number, w: number, h: number, sensitivity: number): OrbitCamera {
  const centre: [number, number] = [0, 0];
  const turn = sheetRotation(ndc(x - dx, y - dy, w, h), ndc(x, y, w, h), centre);
  if (!turn) return c;
  const k = -turn.angle * sensitivity * sphereScale(centre);
  return rotateInView(c, [turn.axis[0] * k, turn.axis[1] * k, turn.axis[2] * k]);
}

/** The six principal views, twelve edge diagonals and eight isometric corner directions (navigation.rs
 *  snap_directions). */
export const SNAP_DIRECTIONS: readonly V3[] = [-1, 0, 1].flatMap((x) =>
  [-1, 0, 1].flatMap((y) =>
    [-1, 0, 1].flatMap((z) => {
      const l = Math.hypot(x, y, z);
      return l > 0 ? [[x / l, y / l, z / l] as V3] : [];
    }),
  ),
);

/** The camera looking from the nearest standard or diagonal direction, upright (navigation.rs snapped_axis_camera):
 *  straight up or down the yaw goes to the nearest quarter turn. */
export function snappedAxisCamera(c: OrbitCamera): OrbitCamera {
  const b = back(c);
  let dir: V3 = [0, 0, 1];
  let best = -Infinity;
  for (const d of SNAP_DIRECTIONS) if (dot(d, b) > best) (best = dot(d, b)), (dir = d);
  return lookingFrom(c, dir);
}

/** `target` turned to the quarter-turn roll whose picture is nearest `reference`'s (navigation.rs snapped_quarter_roll):
 *  the free orbit's snap keeps a rolled view's roll to the nearest quarter, also at a pole. */
export function snappedQuarterRoll(target: OrbitCamera, reference: OrbitCamera): OrbitCamera {
  const { right, up, back: b } = axes(reference);
  let best = target, score = -Infinity;
  for (let q = 0; q < 4; q++) {
    const t = { ...target, roll: (q * Math.PI) / 2 };
    const a = axes(t);
    // Maximizing the rotation's trace minimizes the angle between the orientations.
    const s = dot(a.right, right) + dot(a.up, up) + dot(a.back, b);
    if (s > score) (best = t), (score = s);
  }
  return best;
}

/** Whether two cameras show the same view (the projection aside): a camera that moved meanwhile ends a snap's memory. */
function sameView(a: OrbitCamera, b: OrbitCamera): boolean {
  return a.target.every((v, i) => v === b.target[i]) && a.yaw === b.yaw && a.pitch === b.pitch && rollOf(a) === rollOf(b) && a.distance === b.distance;
}

/** An orbit drag in progress, for Shift's snap (navigation.rs orbit_free and snap_orbit_with_pivot): while snapping, the
 *  view shows the nearest standard or diagonal direction, and the unsnapped orbit goes on underneath so many small
 *  steps still cross a snap boundary; let go of Shift and the drag goes on from the unsnapped view. */
export class OrbitDrag {
  /** The unsnapped camera while a snap is shown. */
  private free: OrbitCamera | null = null;
  /** The camera the last step gave. */
  private shown: OrbitCamera | null = null;

  /** One step: `turn` applied to the current camera `cur` (or, while snapping, to the unsnapped one under it). */
  step(cur: OrbitCamera, turn: (c: OrbitCamera) => OrbitCamera, snap: boolean, freeStyle: boolean): OrbitCamera {
    // Anything else that moved the camera meanwhile (a wheel zoom) starts the orbit again from there.
    const previousFree = this.free && this.shown && sameView(this.shown, cur) ? this.free : null;
    const free = turn(previousFree ?? cur);
    let out = free;
    if (snap) {
      let target = snappedAxisCamera(free);
      // Keep the direction already chosen unless the orbit has clearly left it (a margin against flicker).
      if (previousFree) {
        const b = back(free);
        if (dot(back(cur), b) + 0.025 >= dot(back(target), b)) target = { ...target, yaw: cur.yaw, pitch: cur.pitch };
      }
      out = freeStyle ? snappedQuarterRoll(target, free) : target;
      this.free = free;
    } else this.free = null;
    this.shown = out;
    return out;
  }

  /** The camera as the controller shows it after the step (its projection rule applied): what the next step starts
   *  from. */
  shownAs(c: OrbitCamera): void {
    this.shown = c;
  }
}

/** One pointer move of a mouse orbit drag (navigation.rs orbit_drag_styled): the pointer went (dx, dy) to (x, y) in a
 *  viewport `w` × `h`. The camera as it is now (`cur`) turns by that step in the drag's style (the preference, flipped
 *  by the free-orbit key at the press; the arcball when on), and Shift held now snaps unless the binding needs it. */
export function orbitDragTurn(o: OrbitDrag, cur: OrbitCamera, move: { x: number; y: number; dx: number; dy: number }, drag: { button: number; flip: boolean; shift: boolean }, p: OrbitPrefs, w: number, h: number): OrbitCamera {
  const free = mouseFreeOrbit(p, drag.flip);
  const turn = (c: OrbitCamera) => (p.arcball_orbit ? arcballStep(c, move.x, move.y, move.dx, move.dy, w, h, p.arcball_sensitivity) : orbitStep(c, move.dx, move.dy, p, free));
  return o.step(cur, turn, orbitSnaps(drag.button, drag.shift), free);
}

/** What starts with a press in the viewport, as far as navigation goes. */
export type PressKind = "orbit" | "pan" | "zoom" | "click";

/** The facts of a press that decide what it does. */
export interface PressFacts {
  /** 0 left, 1 middle, 2 right. */
  readonly button: number;
  readonly shift: boolean;
  /** Ctrl, or Cmd on macOS. */
  readonly ctrl: boolean;
  readonly alt: boolean;
  /** The navigation bar's sticky mode on the left button. */
  readonly mode: "orbit" | "pan" | "zoom" | null;
  /** A tool is out: its presses are its own. */
  readonly tool: boolean;
  /** The Trace Region dialog is open: a Ctrl/Cmd+click there adds a shape. */
  readonly traceRegion: boolean;
  /** Nothing is under the press (no body, plane, sketch geometry, glyph or canvas). */
  readonly empty: boolean;
}

/** What a press does (navigation.rs, its Fusion preset and the Ctrl+left orbit): middle pans, Shift+middle and right
 *  orbit, a nav-bar mode takes the left button, and Ctrl/Cmd+left orbits only from empty space without Shift or Alt
 *  (a Ctrl+click still selects, and Ctrl on geometry drags it), never with a tool out or in Trace Region. */
export function pressKind(f: PressFacts): PressKind {
  if (f.button === 1) return f.shift ? "orbit" : "pan";
  if (f.button === 2) return "orbit";
  if (f.button !== 0) return "click";
  if (f.mode) return f.mode;
  if (f.ctrl && !f.shift && !f.alt && !f.tool && !f.traceRegion && f.empty) return "orbit";
  return "click";
}

/** Whether the free-orbit key held at an orbit drag's press flips that drag's style (navigation.rs decide_orbit_flip and
 *  spare_orbit_key): the key must be held and spare, the drag still orbiting with it let go, so a key the binding needs
 *  (Ctrl for the Ctrl+left orbit) does nothing. Read at the press only: the key means nothing else at that moment, and
 *  the drag keeps its style to the end. */
export function orbitFlip(key: FreeOrbitKey, f: PressFacts): boolean {
  const held = key === "alt" ? f.alt : key === "ctrl" ? f.ctrl : false;
  if (!held) return false;
  const released: PressFacts = key === "alt" ? { ...f, alt: false } : { ...f, ctrl: false };
  return pressKind(f) === "orbit" && pressKind(released) === "orbit";
}

/** Whether Shift held now snaps an orbit drag started with `button` (navigation.rs: only a Shift the binding does not
 *  need snaps, so not Shift+middle's). */
export const orbitSnaps = (button: number, shiftNow: boolean): boolean => shiftNow && button !== 1;

/** The style of a mouse orbit drag (navigation.rs mouse_free_orbit): the `free_orbit` preference, turned over when the
 *  free-orbit key flipped it at the press. */
export const mouseFreeOrbit = (p: OrbitPrefs, flip: boolean): boolean => p.free_orbit !== flip;

/** An arrow key's turn of `deg` degrees (engine view_navigation.rs, the arrow keys' steps): an upright view turns left
 *  and right about the world's up axis and up and down in its vertical plane, staying upright; a rolled view turns about
 *  the screen's own axes, so the arrows follow the screen however it is rolled. Left and right turn the way a mouse drag
 *  that way does (Right raises the yaw), the other way than upstream's arrows (owner, 2026-12-14); up and down as
 *  upstream. */
export function arrowTurn(c: OrbitCamera, key: string, deg: number): OrbitCamera {
  const step = (deg * Math.PI) / 180;
  if (upright(c, 1e-6)) {
    if (key === "ArrowLeft") return { ...c, yaw: c.yaw - step, roll: 0 };
    if (key === "ArrowRight") return { ...c, yaw: c.yaw + step, roll: 0 };
    // Up raises the eye. Upstream looks from the direction turned in the vertical plane, which past a pole flips the
    // view round and back on every frame of a held arrow; here the pitch stops at the pole, as the turntable's does.
    const dp = key === "ArrowUp" ? step : key === "ArrowDown" ? -step : 0;
    return dp === 0 ? c : { ...orbit(c, 0, dp / ORBIT_RAD_PER_PX), roll: 0 };
  }
  const about: V3 | null = key === "ArrowLeft" ? [0, step, 0] : key === "ArrowRight" ? [0, -step, 0] : key === "ArrowUp" ? [-step, 0, 0] : key === "ArrowDown" ? [step, 0, 0] : null;
  return about ? rotateInView(c, about) : c;
}
