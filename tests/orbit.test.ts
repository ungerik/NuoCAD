// The orbit styles and roll (src/ui/viewport/camera.ts, navigation.ts, arcball.ts): ports of upstream's camera.rs,
// arcball.rs and navigation.rs tests at solidcraft 0d753a90, the owner's "grab the ball" case, the press bindings that
// must not both orbit and do something else, the Navigation preferences, and drawing and picking a rolled view.

import { beforeEach, describe, expect, it } from "vitest";
import { BORDER, RA, RI, sheetPoint, sheetRotation, sphereScale } from "../src/ui/viewport/arcball.js";
import {
  animationSeconds,
  axes,
  back,
  cross,
  DEFAULT_CAMERA,
  dot,
  eye,
  frameCoords,
  interpolate,
  orbit,
  orbitAbout,
  orbitUnlimited,
  orbitUnrolling,
  rollBy,
  rollOf,
  rotateInView,
  sub,
  turnedTo,
  UNROLL_TRAVEL,
  type OrbitCamera,
  type V3,
} from "../src/ui/viewport/camera.js";
import { standardView } from "../src/ui/viewport/gestures.js";
import { arcballStep, arrowTurn, OrbitDrag, orbitDragTurn, orbitFlip, orbitSnaps, orbitStep, pressKind, snappedAxisCamera, type OrbitPrefs, type PressFacts } from "../src/ui/viewport/navigation.js";
import { project, rayAt, syncCamera, view } from "../src/ui/viewport/view.js";
import { eventShapeOk, type TrackEvent } from "../src/ui/track.js";
import { configurePrefsStorage, DEFAULT_PREFS, parseStored, prefs, resetPage, setPref, storedText, STORAGE_KEY, type PrefsStorage } from "../src/ui/prefs.js";
import { pagePath, PAGES, searchHits } from "../src/ui/dialogs/prefsPages.js";
import { sameOrientation } from "../src/ui/viewTurns.js";

const { PI } = Math;
const HALF = PI / 2;
const K = 0.008;
const dist = (a: V3, b: V3) => Math.hypot(...sub(a, b));
const near = (a: V3, b: V3, tol = 1e-9) => dist(a, b) < tol;
const cam = (o: Partial<OrbitCamera>): OrbitCamera => ({ ...DEFAULT_CAMERA, ...o });
/** The Navigation preferences at upstream's defaults, with `o` on top. */
const nav = (o: Partial<OrbitPrefs> = {}): OrbitPrefs => ({ free_orbit: false, arcball_orbit: false, arcball_sensitivity: 2, free_orbit_upright: false, upright_orbit_unrolls: true, ...o });
/** A drag of `moves` pointer steps through orbitDragTurn, as the viewport runs it: each step turns the camera it left. */
function drag(c: OrbitCamera, moves: readonly [number, number][], p: OrbitPrefs, opts: { button?: number; flip?: boolean; shift?: boolean } = {}): OrbitCamera {
  const o = new OrbitDrag();
  let x = 400, y = 300;
  for (const [dx, dy] of moves) {
    x += dx, y += dy;
    c = orbitDragTurn(o, c, { x, y, dx, dy }, { button: opts.button ?? 2, flip: opts.flip ?? false, shift: opts.shift ?? false }, p, 800, 600);
  }
  return c;
}
const repeat = (n: number, step: [number, number]): [number, number][] => Array.from({ length: n }, () => step);

describe("roll and the screen-axis rotation (camera.rs)", () => {
  // Value: protects=camera.rs rotate_in_view (screen_rotation_crosses_both_poles_and_returns_after_a_full_turn): a free
  // turn about the screen's right, up or back axis moves on smoothly through both poles and a full turn comes back;
  // fails_when=the pitch clamps or the heading jumps at a pole, or the basis loses its handedness; why_new=the free
  // orbit is new; seam=none; no_claim=the Y-up world and design frames (NuoCAD has neither).
  it("crosses both poles and returns after a full turn", () => {
    for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]) {
      const initial = cam({ yaw: 0, pitch: 0, roll: 0 });
      let c = initial;
      const step = (2 * PI) / 256;
      for (let i = 0; i < 256; i++) {
        const before = axes(c);
        c = rotateInView(c, [axis[0] * step, axis[1] * step, axis[2] * step]);
        const after = axes(c);
        if (axis[2] === 0) expect(Math.abs(dot(before.back, after.back) - Math.cos(step))).toBeLessThan(1e-10);
        expect(dot(before.right, after.right)).toBeGreaterThan(0.999);
        expect(dot(before.up, after.up)).toBeGreaterThan(0.999);
        expect(dist(cross(after.right, after.up), after.back)).toBeLessThan(1e-10);
      }
      const a = axes(initial), b = axes(c);
      expect(near(a.right, b.right) && near(a.up, b.up) && near(a.back, b.back)).toBe(true);
      expect([c.target, c.distance]).toEqual([initial.target, initial.distance]);
    }
  });

  // Value: protects=camera.rs screen_rotation_ignores_invalid_motion_and_reverses_combined_axes; fails_when=a NaN or an
  // overflowing pointer step reaches the camera, or a combined turn and its reverse do not cancel; why_new=as above;
  // seam=none; no_claim=none.
  it("ignores invalid motion and reverses combined axes", () => {
    const initial = cam({ roll: 1.2 });
    for (const m of [[0, 0, 0], [NaN, 0, 0], [0, Infinity, 0], [Number.MAX_VALUE, Number.MAX_VALUE, 0]] as V3[]) expect(rotateInView(initial, m)).toEqual(initial);
    const back2 = rotateInView(rotateInView(initial, [0.3, -0.4, 0.2]), [-0.3, 0.4, -0.2]);
    expect(dist(axes(back2).right, axes(initial).right)).toBeLessThan(1e-12);
    expect(dist(back(back2), back(initial))).toBeLessThan(1e-12);
  });

  // Value: protects=camera.rs roll_rotates_the_picture_and_standard_views_level_it: a positive roll turns the model
  // clockwise on screen, the standard views and Home level it, and a camera written before roll (an old recording)
  // still loads and reads as upright; fails_when=the roll turns the wrong way, a standard view keeps a roll, or an old
  // recording's camera is refused or one with a bad roll is let in; why_new=roll is new; seam=view.ts's three.js camera
  // (the drawn picture); no_claim=none.
  it("turns the picture, and the standard views level it", () => {
    Object.assign(view, { width: 800, height: 600 });
    const front = standardView(cam({ roll: 0.7 }), 0);
    expect(rollOf(front)).toBe(0);
    syncCamera(front);
    expect(project([1, 0, 0]).y).toBeCloseTo(300, 6);
    syncCamera(rollBy(front, HALF));
    const p = project([1, 0, 0]);
    expect(p.x).toBeCloseTo(400, 6);
    expect(p.y).toBeGreaterThan(300);
    const old: OrbitCamera = { target: [0, 0, 0], yaw: 0.3, pitch: 0.2, distance: 100, perspective: false };
    const event = (camera: unknown) => ({ kind: "camera", rev: 0, camera }) as unknown as TrackEvent;
    expect(eventShapeOk(event(old))).toBe(true);
    expect(rollOf(old)).toBe(0);
    expect(eventShapeOk(event({ ...old, roll: 2.5 }))).toBe(true);
    expect(eventShapeOk(event({ ...old, roll: "x" }))).toBe(false);
    expect(eventShapeOk(event({ ...old, roll: 1e9 }))).toBe(false);
  });

  // Value: protects=camera.rs orbit_about_keeps_the_pivot_on_screen, in both projections and rolled; fails_when=the pivot
  // drifts on screen as the view turns about it; why_new=orbit_about is new; seam=view.ts project; no_claim=an orbit
  // point preference (NuoCAD turns about the view's centre).
  it("keeps the pivot on screen when it orbits about it", () => {
    Object.assign(view, { width: 800, height: 600 });
    const pivot: V3 = [12, -7, 9];
    for (const perspective of [false, true]) {
      for (const roll of [0, 0.4]) {
        let c = cam({ target: [3, 4, -2], distance: 150, yaw: 0.3, pitch: 0.5, roll, perspective, ...(perspective ? { fov: 0.6 } : {}) });
        syncCamera(c);
        const before = project(pivot);
        for (let i = 0; i < 10; i++) c = orbitAbout(c, 25, -12, pivot);
        syncCamera(c);
        const after = project(pivot);
        expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeLessThan(1e-6);
        expect(dist(eye(c), pivot)).toBeGreaterThan(1);
      }
    }
  });

  // Value: protects=camera.rs horizontal_orbit_follows_the_cursor and upstream's turntable sign (yaw + dx): dragging right
  // moves the side facing the viewer to the right; dragging down raises the eye; fails_when=the turntable's horizontal
  // direction is inverted again (NuoCAD's yaw − dx before this port); why_new=owner asked to match upstream's sign;
  // seam=view.ts project; no_claim=none.
  it("turns the turntable the way upstream does", () => {
    Object.assign(view, { width: 800, height: 600 });
    const front = cam({ yaw: 0, pitch: 0, roll: 0, distance: 50 });
    const nearSide: V3 = [0, -1, 0];
    syncCamera(front);
    const x0 = project(nearSide).x;
    const turned = orbit(front, 20, 0);
    syncCamera(turned);
    expect(project(nearSide).x).toBeGreaterThan(x0);
    expect(turned.yaw).toBeCloseTo(20 * K, 12);
    expect(orbit(front, 0, 20).pitch).toBeCloseTo(20 * K, 12);
    // A drag of the viewport's turntable is the same turn.
    expect(drag(front, [[20, 0]], nav()).yaw).toBeCloseTo(20 * K, 12);
  });
});

describe("the free orbit (navigation.rs orbit_camera_styled)", () => {
  // Value: protects=the owner's complaint (2026-12-13): "moving the mouse left should always turn the object relative to
  // from where I view". With Free orbit, after a 90° vertical drag a horizontal drag turns about the SCREEN's up axis as
  // it is then, the up direction on screen staying put; the turntable instead turns about the world's Z, which at the
  // top view spins the picture; fails_when=a drag is recomputed from where it began (the axes "lock" at the press), or
  // the free orbit turns about a world axis; why_new=the free orbit is new; seam=orbitDragTurn, the viewport's step;
  // no_claim=the browser's pointer events (Viewport.tsx feeds each move's delta to it).
  it("turns a horizontal drag about the screen's up axis after a 90° vertical drag", () => {
    const front = cam({ yaw: 0, pitch: 0, roll: 0 });
    const free = nav({ free_orbit: true });
    const steps = 100;
    const top = drag(front, repeat(steps, [0, HALF / K / steps]), free);
    expect(near(back(top), [0, 0, 1], 1e-9)).toBe(true); // looking straight down, over the pole without a stop
    const a0 = axes(top);
    const turned = drag(top, repeat(50, [2, 0]), free); // 100 px: 0.8 rad
    const a1 = axes(turned);
    expect(dist(a1.up, a0.up)).toBeLessThan(1e-9);
    expect(dot(a1.back, a0.back)).toBeCloseTo(Math.cos(0.8), 9);
    expect(dot(a1.back, a0.right)).toBeCloseTo(-Math.sin(0.8), 9); // the eye went left: the model turned right
    // The same drag one step at a time is the same turn as one move (no drift from many small steps).
    expect(dist(axes(drag(top, [[100, 0]], free)).back, a1.back)).toBeLessThan(1e-9);
    // The turntable stops short of the pole and spins the picture about Z instead: the screen's up moves.
    const tTop = drag(front, repeat(steps, [0, HALF / K / steps]), nav());
    const tTurned = drag(tTop, repeat(50, [2, 0]), nav());
    expect(dot(axes(tTurned).up, axes(tTop).up)).toBeLessThan(Math.cos(0.7));
  });

  // Value: protects=every orbit step applying to the current camera (the task's rule), also for the turntable: a drag
  // held past the pole and brought back tilts back at once; fails_when=the pitch waits for the overshoot to be undone (a
  // sum from the drag's start, upstream's OrbitFrom); why_new=the incremental rule; seam=orbitDragTurn; no_claim=none.
  it("brings the turntable back from the pole at once", () => {
    const c = drag(cam({ yaw: 0, pitch: 1.5, roll: 0 }), [[0, 100], [0, -10]], nav());
    expect(c.pitch).toBeCloseTo(HALF - 1e-4 - 10 * K, 9);
  });

  // Value: protects=navigation.rs free_orbit_upright_turns_about_the_vertical_axis_past_the_pole (camera.rs
  // orbit_unlimited): sideways drags keep the elevation and a level horizon, up/down goes on over the top, and past it
  // sideways still moves the near side the way the pointer goes; without the option the free orbit turns about the
  // screen's axes; fails_when=the upright variant tumbles or stops at the pole; why_new=as above; seam=orbitStep;
  // no_claim=the Y-up world.
  it("turns about the vertical axis past the pole with the upright option", () => {
    const p = nav({ free_orbit: true, free_orbit_upright: true, upright_orbit_unrolls: false });
    const height = (c: OrbitCamera) => back(c)[2];
    const before = cam({ yaw: 0.2, pitch: 0.6, roll: 0 });
    let c = before;
    for (let i = 0; i < 50; i++) {
      c = orbitStep(c, 7, 0, p, true);
      expect(Math.abs(height(c) - height(before))).toBeLessThan(1e-9);
      expect(Math.abs(axes(c).right[2])).toBeLessThan(1e-9);
    }
    expect(c.yaw).toBeCloseTo(before.yaw + 350 * K, 9);
    c = cam({ yaw: 0, pitch: 0.6, roll: 0 });
    for (let i = 0; i < 100; i++) c = orbitStep(c, 0, 2.5, p, true);
    const past = c;
    expect(height(past)).toBeCloseTo(Math.sin(2.6), 9);
    expect(axes(past).up[2]).toBeLessThan(0); // upside down past the pole
    c = orbitStep(past, 10, 0, p, true);
    expect(Math.abs(height(c) - height(past))).toBeLessThan(1e-9);
    const nearSide = (v: OrbitCamera): V3 => {
      const b = back(v), h = height(v);
      return [v.target[0] + (b[0]) * 10, v.target[1] + b[1] * 10, v.target[2] + (b[2] - h) * 10];
    };
    expect(frameCoords(c, nearSide(past))[0]).toBeGreaterThan(0.5);
    expect(frameCoords(orbitStep(before, 10, 0, p, true), nearSide(before))[0]).toBeGreaterThan(0.5);
    expect(orbitUnlimited(before, 7, 3)).toEqual(orbitStep(before, 7, 3, p, true));
    // Without the option the free orbit turns about the screen's axes: the elevation changes.
    expect(Math.abs(back(orbitStep(cam({ yaw: 0, pitch: 0.6, roll: 0 }), 50, 0, nav({ free_orbit: true }), true))[2] - Math.sin(0.6))).toBeGreaterThan(1e-3);
  });

  // Value: protects=navigation.rs free_orbit_upright_follows_the_pointer_on_a_rolled_view (camera.rs
  // orbit_unlimited_through_roll, #12458): upright, upside down or on its side, the near side goes the way the pointer
  // does and the roll is kept; off, it is orbit_unlimited; fails_when=a rolled view turns against the pointer;
  // why_new=as above; seam=orbitStep; no_claim=none.
  it("follows the pointer on a rolled view with the upright option", () => {
    const p = nav({ free_orbit: true, free_orbit_upright: true });
    for (const roll of [0, PI, HALF, -HALF, 0.7, -2.3]) {
      for (const [dx, dy] of [[6, 0], [-6, 0], [0, 6], [0, -6], [4, 3]] as [number, number][]) {
        const c = cam({ yaw: 0.4, pitch: 0.5, roll });
        const nearPoint: V3 = [c.target[0] + back(c)[0] * 10, c.target[1] + back(c)[1] * 10, c.target[2] + back(c)[2] * 10];
        const t = orbitStep(c, dx, dy, p, true);
        const m = frameCoords(t, nearPoint);
        const [mx, my] = [m[0], -m[1]];
        expect((mx * dx + my * dy) / (Math.hypot(mx, my) * Math.hypot(dx, dy))).toBeGreaterThan(0.95);
        expect(Math.abs(Math.atan2(Math.sin(rollOf(t) - roll), Math.cos(rollOf(t) - roll)))).toBeLessThan(1e-6);
      }
    }
    const c = cam({ yaw: 0.4, pitch: 0.5, roll: 0.7 });
    expect(orbitStep(c, 5, -3, { ...p, upright_orbit_unrolls: false }, true)).toEqual(orbitUnlimited(c, 5, -3));
  });

  // Value: protects=the turntable's "Orbiting stands a rolled view upright" (navigation.rs apply_orbit_with_pivot,
  // #12458): a rolled view turns the way the pointer goes on screen and its roll eases to zero within UNROLL_TRAVEL px,
  // in one drag or in many strokes; off, the roll stays; fails_when=a rolled view turns against the pointer, stays
  // rolled, or unrolls faster in short strokes; why_new=as above; seam=orbitStep; no_claim=none.
  it("stands a rolled view upright as the turntable orbits", () => {
    const rolled = cam({ yaw: 0.4, pitch: 0.3, roll: PI - 0.1 });
    let c = rolled;
    for (let i = 0; i < 24; i++) c = orbitStep(c, 5, 0, nav(), false);
    const travelled = 24 * 5;
    expect(Math.abs(rollOf(c))).toBeCloseTo(PI - 0.1 - (travelled * PI) / UNROLL_TRAVEL, 9);
    for (let i = 0; i < 40; i++) c = orbitStep(c, 5, 0, nav(), false);
    expect(rollOf(c)).toBe(0);
    // Upside down, a drag to the right still moves the near side right.
    const nearPoint: V3 = back(rolled).map((v, i) => rolled.target[i]! + v * 10) as unknown as V3;
    expect(frameCoords(orbitUnrolling(rolled, 6, 0), nearPoint)[0]).toBeGreaterThan(0);
    expect(rollOf(orbitStep(rolled, 50, 0, nav({ upright_orbit_unrolls: false }), false))).toBe(PI - 0.1);
  });

  // Value: protects=view_navigation.rs's arrow keys through roll (the task: arrows follow the screen): on a rolled view
  // Left and Right turn about the screen's up axis and Up and Down about its right axis, each the same way on screen as
  // on an upright view (Left and Right the way a mouse drag turns, the other way than upstream's arrows: owner,
  // 2026-12-14); an upright view still turns about Z and stays upright; fails_when=a rolled view's arrows turn
  // about the world's axes (sideways on screen) or the other way round; why_new=roll is new; seam=arrowTurn, which
  // keys.ts runs; no_claim=the key listeners (tests/ui.test.ts).
  it("turns the arrows through the roll", () => {
    const step = (15 * PI) / 180;
    for (const roll of [0, HALF, PI, -0.7]) {
      const c = cam({ yaw: 0.4, pitch: 0.5, roll });
      const a = axes(c);
      const left = axes(arrowTurn(c, "ArrowLeft", 15));
      const up = axes(arrowTurn(c, "ArrowUp", 15));
      if (roll !== 0) expect(dot(left.back, a.back)).toBeCloseTo(Math.cos(step), 9);
      expect(dot(left.back, a.right)).toBeGreaterThan(0); // as on an upright view: Left lowers the yaw
      expect(dot(up.back, a.up)).toBeGreaterThan(0); // Up raises the eye
      if (roll === 0) {
        expect(arrowTurn(c, "ArrowLeft", 15).yaw).toBeCloseTo(0.4 - step, 12);
        expect(arrowTurn(c, "ArrowUp", 15).pitch).toBeCloseTo(0.5 + step, 12);
      } else {
        expect(dist(left.up, a.up)).toBeLessThan(1e-9);
        expect(dist(up.right, a.right)).toBeLessThan(1e-9);
      }
    }
  });
});

describe("the rounded arcball (arcball.rs)", () => {
  // Value: protects=arcball.rs's tests (the sheet's pole and plane, the 0.625 fillet constant meeting the sphere at
  // r_i, an off-centre sphere, a quarter turn about +y, the off-centre sensitivity) and arcball_camera_styled's sign:
  // dragging right turns the model right; fails_when=a constant or a sign changes; why_new=the arcball is new;
  // seam=none; no_claim=an orbit point off the view's centre (NuoCAD has none).
  it("projects onto FreeCAD's rounded sheet and turns the model with the pointer", () => {
    const pole = sheetPoint(0, 0);
    expect(Math.hypot(pole[0], pole[1])).toBeLessThan(1e-12);
    expect(pole[2]).toBeCloseTo(1, 12);
    expect(sheetPoint(-1, -1)[2]).toBeCloseTo(0, 12);
    expect(BORDER).toBe(0.5);
    expect(RA).toBe(1.5);
    const a = BORDER * (1 + BORDER / 2);
    expect(a).toBe(0.625);
    const dr = RA - RI;
    expect(a - Math.sqrt((a + dr) * (a - dr))).toBeCloseTo(Math.sqrt(1 - RI * RI), 9);
    expect(sheetPoint(RI / RA, 0)[2]).toBeCloseTo(Math.sqrt(1 - RI * RI), 12);
    const centre: [number, number] = [0.2, 0];
    const l = sheetPoint(0.3, 0.1, centre), r = sheetPoint(0.1, -0.1, centre);
    expect(Math.hypot(l[0] - 0.2, l[1], l[2]) - Math.hypot(r[0] - 0.2, r[1], r[2])).toBeCloseTo(0, 12);
    const q = RI / RA;
    const turn = sheetRotation([0, 0], [q, 0])!;
    expect(turn.axis[1]).toBeCloseTo(1, 9);
    expect(turn.angle).toBeCloseTo(Math.atan2(q, Math.sqrt(1 - RI * RI)), 9);
    expect(sheetRotation([0, 0], [0, 0])).toBeNull();
    expect(sphereScale([0, 0])).toBe(1);
    expect(sphereScale([0.3, 0.4])).toBeCloseTo(1.5, 12);
    // A drag to the right from the middle of an 800 × 600 view moves the near side right, as the other styles do.
    const c = cam({ yaw: 0.3, pitch: 0.4, roll: 0.5 });
    const nearPoint: V3 = back(c).map((v, i) => c.target[i]! + v * 10) as unknown as V3;
    expect(frameCoords(arcballStep(c, 420, 300, 20, 0, 800, 600, 2), nearPoint)[0]).toBeGreaterThan(0.5);
    // Through the viewport's step, with the preference on.
    expect(drag(c, [[20, 0]], nav({ arcball_orbit: true }))).toEqual(arcballStep(c, 420, 300, 20, 0, 800, 600, 2));
  });
});

describe("Shift's snap (navigation.rs snap_orbit_with_pivot)", () => {
  // Value: protects=navigation.rs free_orbit_shift_snaps_direction_and_quarter_turn_roll: a free orbit with Shift shows
  // the nearest axis or diagonal direction and the nearest quarter-turn roll, target and distance kept; the turntable's
  // snap is upright; fails_when=the snap drops the roll, or moves the target; why_new=the snap is new to NuoCAD;
  // seam=orbitDragTurn; no_claim=the Y-up world.
  it("snaps the direction and the quarter-turn roll", () => {
    for (const perspective of [false, true]) {
      for (let q = 0; q < 4; q++) {
        const roll = q * HALF;
        const c = cam({ target: [2, 3, 4], yaw: 0.08, pitch: 0.1, roll: roll + 0.08, distance: 47, perspective });
        const expected = axes({ yaw: 0, pitch: 0, roll });
        const s = drag(c, [[0, 0]], nav({ free_orbit: true }), { shift: true });
        const got = axes(s);
        expect(near(got.right, expected.right) && near(got.up, expected.up) && near(got.back, expected.back)).toBe(true);
        expect([s.target, s.distance, s.perspective]).toEqual([c.target, c.distance, perspective]);
        expect(rollOf(drag(c, [[0, 0]], nav(), { shift: true }))).toBe(0);
      }
    }
    expect(near(back(snappedAxisCamera(cam({ yaw: -PI / 4 + 0.05, pitch: 0.6, roll: 0 }))), [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)])).toBe(true);
  });

  // Value: protects=navigation.rs free_orbit_shift_keeps_the_pivot_and_resumes_the_unsnapped_drag: while snapping the
  // orbit goes on underneath, so letting go of Shift resumes the drag as if it had never snapped; Shift+middle (whose
  // binding needs Shift) never snaps; fails_when=releasing Shift jumps back to the snapped view, or a Shift+middle orbit
  // snaps; why_new=as above; seam=OrbitDrag; no_claim=an orbit point.
  it("resumes the unsnapped drag when Shift is let go", () => {
    for (const free_orbit of [false, true]) {
      const initial = cam({ target: [2, 3, 4], yaw: 0.2, pitch: 0.3, roll: free_orbit ? 2.8 : 0 });
      const p = nav({ free_orbit });
      const reference = drag(initial, [[12, 5], [-6, 8], [3, -4]], p);
      const o = new OrbitDrag();
      let c = initial, x = 400, y = 300;
      for (const [[dx, dy], shift] of [[[12, 5], true], [[-6, 8], true], [[3, -4], true], [[0, 0], false]] as [[number, number], boolean][]) {
        x += dx, y += dy;
        c = orbitDragTurn(o, c, { x, y, dx, dy }, { button: 2, flip: false, shift }, p, 800, 600);
        o.shownAs(c);
      }
      const a = axes(c), b = axes(reference);
      expect(near(a.right, b.right) && near(a.up, b.up) && near(a.back, b.back)).toBe(true);
    }
    expect(orbitSnaps(1, true)).toBe(false);
    expect(orbitSnaps(2, true)).toBe(true);
    expect(orbitSnaps(0, true)).toBe(true);
    expect(orbitSnaps(2, false)).toBe(false);
  });
});

describe("the bindings and the free-orbit key (navigation.rs decide_orbit_flip, spare_orbit_key)", () => {
  const press = (o: Partial<PressFacts>): PressFacts => ({ button: 0, shift: false, ctrl: false, alt: false, mode: null, tool: false, traceRegion: false, empty: true, ...o });

  // Value: protects=the owner's rule "rotating the viewport should not conflict with other stuff": a press either orbits
  // or does its other thing, never both. Ctrl/Cmd+left orbits only from empty space without Shift or Alt (a Ctrl+click
  // on geometry toggles the selection and drags it, as upstream's ctrl_orbit), never with a tool out or in Trace Region
  // (its Ctrl+click adds a shape); middle pans and Shift+middle orbits; right orbits; a nav-bar mode takes the left
  // button; fails_when=a Ctrl+click on a body orbits instead of selecting (NuoCAD before this), Ctrl+Shift or Ctrl+Alt
  // orbits, or a tool's press orbits; why_new=the owner's rule; seam=pressKind, which Viewport.tsx's press runs;
  // no_claim=grips and value boxes, which stop their own presses (tests/extrude-arrow-overlay.test.ts).
  it("decides each press once: orbit, pan, zoom or a click", () => {
    expect(pressKind(press({ ctrl: true }))).toBe("orbit");
    expect(pressKind(press({ ctrl: true, empty: false }))).toBe("click");
    expect(pressKind(press({ ctrl: true, shift: true }))).toBe("click");
    expect(pressKind(press({ ctrl: true, alt: true }))).toBe("click");
    expect(pressKind(press({ ctrl: true, tool: true }))).toBe("click");
    expect(pressKind(press({ ctrl: true, traceRegion: true }))).toBe("click");
    for (const o of [{}, { shift: true }, { alt: true }]) expect(pressKind(press(o))).toBe("click");
    expect(pressKind(press({ button: 1 }))).toBe("pan");
    expect(pressKind(press({ button: 1, shift: true }))).toBe("orbit");
    for (const o of [{}, { shift: true }, { ctrl: true }, { alt: true }, { tool: true }]) expect(pressKind(press({ button: 2, ...o }))).toBe("orbit");
    expect(pressKind(press({ mode: "orbit" }))).toBe("orbit");
    expect(pressKind(press({ mode: "pan", ctrl: true }))).toBe("pan");
  });

  // Value: protects=navigation.rs the_free_orbit_key_does_nothing_where_the_binding_needs_that_key and
  // free_orbit_key_defaults_to_none_and_changes_no_orbit: the key flips only an orbit drag that would still orbit with
  // it let go; no key is chosen by default, so Alt and Ctrl change no orbit; fails_when=Ctrl flips the Ctrl+left orbit,
  // Alt on a plain left press or a Ctrl+Alt press starts an orbit, or the default flips anything; why_new=the key is
  // new; seam=orbitFlip; no_claim=Ctrl+Shift+middle (upstream's Fusion zoom; NuoCAD orbits there, so Ctrl is spare).
  it("flips only an orbit whose binding does not need the key", () => {
    expect(DEFAULT_PREFS.free_orbit_key).toBe("none");
    for (const o of [{ alt: true }, { ctrl: true }]) expect(orbitFlip("none", press({ button: 2, ...o }))).toBe(false);
    expect(orbitFlip("alt", press({ button: 2, alt: true }))).toBe(true);
    expect(orbitFlip("ctrl", press({ button: 2, ctrl: true }))).toBe(true);
    expect(orbitFlip("ctrl", press({ button: 2 }))).toBe(false);
    expect(orbitFlip("alt", press({ button: 2, ctrl: true }))).toBe(false);
    expect(orbitFlip("ctrl", press({ ctrl: true }))).toBe(false); // the Ctrl+left orbit's own key
    expect(orbitFlip("alt", press({ ctrl: true, alt: true }))).toBe(false); // Ctrl+Alt+left is a click, no orbit
    expect(orbitFlip("alt", press({ alt: true }))).toBe(false); // Alt+left is a click
    expect(orbitFlip("alt", press({ button: 1, shift: true }))).toBe(false);
    expect(orbitFlip("alt", press({ button: 1, shift: true, alt: true }))).toBe(true);
    expect(orbitFlip("alt", press({ button: 1, alt: true }))).toBe(false); // Alt+middle pans
    expect(orbitFlip("ctrl", press({ button: 1, shift: true, ctrl: true }))).toBe(true);
    expect(orbitFlip("alt", press({ mode: "orbit", alt: true }))).toBe(true);
    expect(orbitFlip("alt", press({ mode: "pan", alt: true }))).toBe(false);
  });

  // Value: protects=navigation.rs the_free_orbit_key_makes_one_drag_free_and_the_other_way_round: over the pole the
  // turntable stops and the free orbit goes on; the key held at the press makes that one drag free, or, with Free
  // chosen, the turntable; the drag keeps the style it began with; fails_when=the key is ignored, or the flip outlives
  // its drag; why_new=as above; seam=orbitFlip and orbitDragTurn as the viewport runs them; no_claim=the press's
  // modifiers as the browser reports them.
  it("makes one drag the other style", () => {
    const start = cam({ yaw: 0, pitch: 1.4, roll: 0 });
    const overThePole = repeat(10, [0, 10]);
    const run = (free_orbit: boolean, held: boolean) => drag(start, overThePole, nav({ free_orbit }), { flip: orbitFlip("alt", press({ button: 2, alt: held })) });
    const same = (a: OrbitCamera, b: OrbitCamera) => dist(back(a), back(b)) < 1e-9;
    const turntable = run(false, false), free = run(true, false);
    expect(same(turntable, free)).toBe(false);
    expect(same(run(false, true), free)).toBe(true);
    expect(same(run(true, true), turntable)).toBe(true);
  });
});

describe("turning to a view (camera.rs turned_to, interpolate)", () => {
  // Value: protects=camera.rs turned_to_turns_the_shortest_way_and_squares_views_along_an_axis (the compass's clicks): the
  // turn's axis keeps its place on screen, so a rolled view keeps how its screen is turned, a view along an axis
  // squares up, Top from Iso is stored upright with heading 0, and an upright view stays upright on a side; fails_when=a
  // compass click on a rolled view swings the picture round, or an upright view's clicks change from before;
  // why_new=roll is new; seam=none; no_claim=design frames and the Y-up world.
  it("turns the shortest way and squares views along an axis", () => {
    const front = cam({ yaw: 0, pitch: 0, roll: 0 });
    const top = { ...front, pitch: HALF };
    let a = axes(turnedTo(top, [1, 0, 0], true));
    expect(near(a.back, [1, 0, 0]) && near(a.up, [0, 1, 0]) && near(a.right, [0, 0, -1])).toBe(true);
    a = axes(turnedTo(front, [0, 0, 1], true));
    expect(near(a.back, [0, 0, 1]) && near(a.up, [0, 1, 0])).toBe(true);
    a = axes(turnedTo(front, [1, 0, 0], true));
    expect(near(a.back, [1, 0, 0]) && near(a.up, [0, 0, 1])).toBe(true);
    const iso = { ...front, yaw: -PI / 4, pitch: 0.6155 };
    const isoTop = turnedTo(iso, [0, 0, 1], true);
    a = axes(isoTop);
    expect(near(a.back, [0, 0, 1]) && near(a.right, [1, 0, 0]) && near(a.up, [0, 1, 0])).toBe(true);
    expect(isoTop.yaw).toBeCloseTo(0, 9);
    expect(rollOf(isoTop)).toBe(0);
    const backLeft = turnedTo({ ...iso, yaw: (-3 * PI) / 4 }, [0, 0, 1], true);
    expect((backLeft.yaw * 180) / PI).toBeCloseTo(-90, 6);
    expect(rollOf(backLeft)).toBe(0);
    const axesList: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
    for (const [yaw, pitch] of [[0, 0], [HALF, 0], [0, HALF], [PI, -HALF]] as const) {
      for (const roll of [0, HALF, PI, -HALF]) {
        const c = cam({ yaw, pitch, roll });
        const a0 = axes(c);
        for (const axis of axesList) {
          const t = axes(turnedTo(c, axis, true));
          expect(near(t.back, axis)).toBe(true);
          const cr = cross(a0.back, axis);
          const pivot = Math.hypot(...cr) > 1e-9 ? (cr.map((v) => v / Math.hypot(...cr)) as unknown as V3) : a0.up;
          expect(Math.abs(dot(pivot, t.right) - dot(pivot, a0.right)) + Math.abs(dot(pivot, t.up) - dot(pivot, a0.up))).toBeLessThan(1e-9);
        }
        if (roll === 0 && pitch === 0) continue;
        for (const dir of [[1, 1, 1], [0, 0.3, -0.9], [-0.2, 0.7, 0.1]] as V3[]) {
          const d = dir.map((v) => v / Math.hypot(...dir)) as unknown as V3;
          const t = axes(turnedTo(c, dir, false));
          const cr = cross(a0.back, d);
          const pivot = cr.map((v) => v / Math.hypot(...cr)) as unknown as V3;
          expect(near(t.back, d)).toBe(true);
          expect(Math.abs(dot(pivot, t.right) - dot(pivot, a0.right)) + Math.abs(dot(pivot, t.up) - dot(pivot, a0.up))).toBeLessThan(1e-9);
        }
      }
    }
    for (const dir of [[0.5, -0.866, 0], [-0.8, 0.1, 0.6], [1, 1, 1]] as V3[]) {
      const t = turnedTo(iso, dir, false);
      expect(rollOf(t)).toBe(0);
      expect(near(back(t), dir.map((v) => v / Math.hypot(...dir)) as unknown as V3, 1e-6)).toBe(true);
    }
    for (const bad of [[0, 0, 0], [NaN, 0, 1], [Infinity, 0, 0]] as V3[]) expect(turnedTo(top, bad, true)).toBe(top);
  });

  // Value: protects=camera.rs quarter_turns_glide_about_the_screen_axis_across_the_poles (#15633) and CameraAnim::new's
  // duration: a quarter turn about a screen axis glides about that axis over the top too, upright or rolled, in the
  // usual half second, and lands on its ends; a rolled view's glide back to a standard view levels it; and a sketch's
  // "unless turned" test counts a roll as a turn; fails_when=the glide swings sideways at a pole, a rolled glide wobbles,
  // or a roll goes unnoticed when a sketch ends; why_new=roll is new; seam=interpolate and animationSeconds, which the
  // camera's animation runs; no_claim=the frame clock.
  it("glides about the screen axis across the poles", () => {
    const front = cam({ yaw: 0, pitch: 0, roll: 0 });
    for (const start of [front, { ...front, roll: 0.7 }]) {
      for (const [about, keep] of [[[-HALF, 0, 0], "right"], [[0, HALF, 0], "up"]] as [V3, "right" | "up"][]) {
        let from = start;
        for (let turn = 1; turn <= 4; turn++) {
          const to = rotateInView(from, about);
          expect(animationSeconds(from, to)).toBeCloseTo(0.5, 6);
          const end = axes(interpolate(from, to, 1));
          expect(near(end.back, axes(to).back) && near(end.right, axes(to).right)).toBe(true);
          for (let f = 1; f < 20; f++) expect(dist(axes(interpolate(from, to, f / 20))[keep], axes(from)[keep])).toBeLessThan(1e-9);
          from = to;
        }
      }
    }
    const rolled = cam({ yaw: 0.4, pitch: 0.5, roll: 1.1 });
    const home = standardView(rolled, 6);
    expect(rollOf(interpolate(rolled, home, 1))).toBeCloseTo(0, 12);
    expect(sameOrientation(rolled, { ...rolled, roll: 0 })).toBe(false);
    expect(sameOrientation(rolled, { ...rolled, target: [5, 5, 5] })).toBe(true);
  });
});

describe("drawing and picking a rolled view (view.ts)", () => {
  // Value: protects=roll everywhere the camera is drawn and picked: the three.js camera, project and rayAt agree with the
  // camera's own rolled basis in both projections, so a click lands on what is drawn under it; fails_when=the drawn
  // picture ignores the roll, or a pick's ray misses the point drawn under the pointer; why_new=roll is new;
  // seam=view.ts syncCamera, project, rayAt; no_claim=WebGL itself.
  it("projects and picks through the roll", () => {
    Object.assign(view, { width: 800, height: 600 });
    for (const perspective of [false, true]) {
      const c = cam({ target: [5, -3, 2], yaw: 0.7, pitch: -0.4, roll: 2.2, distance: 120, perspective, ...(perspective ? { fov: 0.6 } : {}) });
      syncCamera(c);
      const { right, up } = axes(c);
      // A point right of the target on the rolled screen is drawn right of the middle, one above it higher.
      const r = project([c.target[0] + right[0] * 10, c.target[1] + right[1] * 10, c.target[2] + right[2] * 10]);
      const u = project([c.target[0] + up[0] * 10, c.target[1] + up[1] * 10, c.target[2] + up[2] * 10]);
      expect(r.x).toBeGreaterThan(400);
      expect(r.y).toBeCloseTo(300, 6);
      expect(u.y).toBeLessThan(300);
      expect(u.x).toBeCloseTo(400, 6);
      for (const p of [[12, 4, -6], [-20, 7, 9]] as V3[]) {
        const s = project(p);
        const ray = rayAt(s.x, s.y);
        const o: V3 = [ray.origin.x, ray.origin.y, ray.origin.z];
        const d: V3 = [ray.direction.x, ray.direction.y, ray.direction.z];
        const w = sub(p, o);
        const off = sub(w, d.map((v) => v * dot(w, d)) as unknown as V3);
        expect(Math.hypot(...off)).toBeLessThan(1e-6);
      }
    }
  });
});

describe("the Navigation preferences", () => {
  /** A Web Storage stand-in. */
  const memory = (initial: Record<string, string> = {}): PrefsStorage & { data: Map<string, string> } => {
    const data = new Map(Object.entries(initial));
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };
  beforeEach(() => {
    configurePrefsStorage({ storage: memory() });
    configurePrefsStorage({ storage: null });
  });

  // Value: protects=prefs/fields/navigation.rs's fields with upstream's defaults (turntable, no arcball at 2×, upright
  // off, unrolling on, no free-orbit key, a drag keeps its mode) kept between visits, a stored value out of range or of
  // another kind falling back alone, and the Navigation page (Input > Navigation) whose Restore page defaults resets
  // them; fails_when=a default differs from upstream, a setting is not written or read back, a bad free-orbit key is
  // taken, or the page misses a setting; why_new=the settings are new; seam=a memory storage; no_claim=the window's
  // React rendering (tests/preferences-window.test.ts covers the row kinds).
  it("keeps upstream's defaults and persists the owner's choices", () => {
    expect([DEFAULT_PREFS.free_orbit, DEFAULT_PREFS.arcball_orbit, DEFAULT_PREFS.arcball_sensitivity, DEFAULT_PREFS.free_orbit_upright, DEFAULT_PREFS.upright_orbit_unrolls, DEFAULT_PREFS.free_orbit_key, DEFAULT_PREFS.nav_drag_keeps_mode]).toEqual([false, false, 2, false, true, "none", true]);
    const storage = memory();
    configurePrefsStorage({ storage });
    setPref("free_orbit", true);
    setPref("free_orbit_key", "alt");
    setPref("arcball_sensitivity", 3);
    const text = storage.data.get(STORAGE_KEY)!;
    expect(JSON.parse(text).preferences).toMatchObject({ free_orbit: true, free_orbit_key: "alt", arcball_sensitivity: 3 });
    configurePrefsStorage({ storage: null });
    configurePrefsStorage({ storage: memory({ [STORAGE_KEY]: text }) });
    expect([prefs().free_orbit, prefs().free_orbit_key, prefs().arcball_sensitivity]).toEqual([true, "alt", 3]);
    const bad = parseStored(JSON.stringify({ preferences: { free_orbit_key: "shift", arcball_sensitivity: 5, free_orbit: true } }));
    expect([bad.prefs.free_orbit_key, bad.prefs.arcball_sensitivity, bad.prefs.free_orbit]).toEqual(["none", 2, true]);
    expect(JSON.parse(storedText(bad)).preferences.free_orbit_key).toBe("shift"); // a newer version's value is kept
    const page = PAGES.findIndex((p) => p.id === "Navigation");
    expect(PAGES[page - 1]!.id).toBe("Tools");
    expect(PAGES[page + 1]!.id).toBe("Shortcuts");
    expect(pagePath(page)).toBe("Input > Navigation");
    const settings = PAGES[page]!.sections.flatMap((s) => s.rows.map((r) => ("setting" in r ? r.setting : null)));
    expect(new Set(settings)).toEqual(new Set(["free_orbit", "arcball_orbit", "arcball_sensitivity", "free_orbit_upright", "free_orbit_key", "upright_orbit_unrolls", "nav_drag_keeps_mode", "browser_scroll_wheel"]));
    expect(searchHits("Turntable").map((h) => h.page)).toContain(page);
    resetPage("Navigation");
    expect([prefs().free_orbit, prefs().free_orbit_key, prefs().arcball_sensitivity]).toEqual([false, "none", 2]);
  });
});
