// Perspective, the visual styles and the navigation bar's settings (ui-egui navigation_bar_view.rs, lib.rs
// perspective_view, viewport camera.rs and render silhouette.rs at solidcraft 578451de): which projection the view is
// drawn with, the perspective camera's arithmetic, the Wireframe outlines, the bar's menus, and the seam persistent
// Preferences read the settings through.

import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { useStore } from "../src/ui/store.js";
import { back, camera, CameraController, DEFAULT_CAMERA, fit, halfHeight, holdMinDistance, HOME, pan, zoomAt, type OrbitCamera, type V3 } from "../src/ui/viewport/camera.js";
import { displayMenuItems, PROJECTION_LOCKED, styleMenuItems, styleTip, toggleProjection } from "../src/ui/viewport/navMenus.js";
import { pickAt, type PickInput } from "../src/ui/viewport/pick.js";
import { silhouetteCandidates, silhouetteSegments } from "../src/ui/viewport/silhouette.js";
import { clipPlanes, minZoomDistance, project, syncCamera, view } from "../src/ui/viewport/view.js";
import { alignedStandardView, DEFAULT_VIEW_SETTINGS, loadViewSettings, perspectiveView, PERSPECTIVE_FOV, storedViewSettings, styleDraws, useViewSettings, type ViewSettings } from "../src/ui/viewport/viewSettings.js";
import type { MenuItem } from "../src/ui/shell/Menu.js";
import { near } from "../src/ui/replay.js";
import { connected, mutated } from "./ui-support.js";

const deg = (d: number) => (d * Math.PI) / 180;
const TOL = deg(1);

afterEach(() => {
  useViewSettings.setState(DEFAULT_VIEW_SETTINGS);
  camera.setProjection((c) => c);
});

describe("which projection the view is drawn with", () => {
  // Value: protects=the #2682 alignment test (camera.rs aligned_standard_view), with upstream's own cases: the six axis
  // views within 1°, iso and off-axis never, yaw wrapping, any yaw at the poles, non-finite angles and a zero tolerance;
  // fails_when=the tolerance, the quarter-turn rounding or the pole test changes; why_new=auto ortho is new; seam=none;
  // no_claim=roll (NuoCAD's camera has none).
  it("finds the standard views within a degree, as upstream", () => {
    for (const [yaw, pitch] of [[0, 0], [Math.PI, 0], [Math.PI / 2, 0], [-Math.PI / 2, 0], [0, Math.PI / 2 - 1e-4], [0, -Math.PI / 2 + 1e-4]] as const) {
      expect(alignedStandardView({ yaw, pitch }, TOL), `${yaw} ${pitch}`).toBe(true);
    }
    expect(alignedStandardView(HOME, TOL)).toBe(false);
    expect(alignedStandardView({ yaw: 0.5, pitch: 0.3 }, TOL)).toBe(false);
    expect(alignedStandardView({ yaw: deg(0.5), pitch: deg(0.5) }, TOL)).toBe(true);
    expect(alignedStandardView({ yaw: deg(2), pitch: 0 }, TOL)).toBe(false);
    expect(alignedStandardView({ yaw: 3 * (Math.PI / 2), pitch: 0 }, TOL)).toBe(true);
    expect(alignedStandardView({ yaw: 2, pitch: Math.PI / 2 - 1e-6 }, TOL)).toBe(true);
    expect(alignedStandardView({ yaw: 2, pitch: -Math.PI / 2 + 1e-6 }, TOL)).toBe(true);
    expect(alignedStandardView({ yaw: NaN, pitch: 0 }, TOL)).toBe(false);
    expect(alignedStandardView({ yaw: 0, pitch: 0 }, 0)).toBe(false);
  });

  // Value: protects=lib.rs perspective_view as upstream's auto_ortho_faces_follows_camera_alignment walks it: an open
  // sketch is orthographic whatever is set (#2144), the auto mode is orthographic on the axis views and perspective off
  // them, and the manual setting rules otherwise; fails_when=the sketch lock or the auto mode's order changes;
  // why_new=perspective is new; seam=none; no_claim=how the camera is drawn (below).
  it("draws a sketch orthographic, and the auto mode orthographic only on the axis views", () => {
    const s = (p: Partial<ViewSettings>): ViewSettings => ({ ...DEFAULT_VIEW_SETTINGS, ...p });
    const front = { yaw: 0, pitch: 0 }, off = { yaw: 0.3, pitch: 0.2 };
    expect(perspectiveView(s({}), off, false)).toBe(false);
    expect(perspectiveView(s({ perspective: true }), off, false)).toBe(true);
    expect(perspectiveView(s({ perspective: true }), off, true)).toBe(false);
    expect(perspectiveView(s({ autoOrthoFaces: true }), front, false)).toBe(false);
    expect(perspectiveView(s({ autoOrthoFaces: true }), { yaw: Math.PI / 2, pitch: 0 }, false)).toBe(false);
    expect(perspectiveView(s({ autoOrthoFaces: true }), off, false)).toBe(true);
    expect(perspectiveView(s({ autoOrthoFaces: true, perspective: true }), off, true)).toBe(false);
  });

  // Value: protects=the controller applying the projection rule to every camera it shows: a set, an animation's end and
  // its frames, and a setting changed with no camera move (reproject); fails_when=one path skips the rule (the view
  // would draw a stale projection until the next orbit); why_new=the rule is new; seam=a rule passed in;
  // no_claim=react-three-fiber's camera swap (checked in the app).
  it("applies the projection rule to every camera it shows", () => {
    const c = new CameraController();
    let on = true;
    c.setProjection((x) => ({ ...x, perspective: on }));
    expect(c.get().perspective).toBe(true);
    c.set({ ...DEFAULT_CAMERA, distance: 80 });
    expect([c.get().perspective, c.get().distance]).toEqual([true, 80]);
    on = false;
    c.reproject();
    expect(c.get().perspective).toBe(false);
    c.animateTo({ ...DEFAULT_CAMERA, yaw: 0, perspective: true }, 0);
    expect(c.goal().perspective).toBe(false);
    c.tick(250);
    expect(c.get().perspective).toBe(false);
    on = true;
    c.reproject();
    expect([c.get().perspective, c.goal().perspective]).toEqual([true, true]);
  });
  // Value: protects=a replay reaching a recorded camera whatever the projection: the settings decide it now, so a camera
  // recorded in perspective and shown orthographic is the same place; fails_when=near compares the projection again (a
  // replay would glide to the same camera at every step); why_new=the projection left the camera's hands; seam=none;
  // no_claim=the replay's pacing.
  it("lets a replay reach a recorded camera whatever the projection", () => {
    expect(near(DEFAULT_CAMERA, { ...DEFAULT_CAMERA, perspective: true })).toBe(true);
    expect(near(DEFAULT_CAMERA, { ...DEFAULT_CAMERA, distance: 201 })).toBe(false);
  });
});

describe("the perspective camera", () => {
  const ortho: OrbitCamera = { ...DEFAULT_CAMERA, target: [3, 4, -2], distance: 150 };
  const persp: OrbitCamera = { ...ortho, perspective: true };

  // Value: protects=camera.rs half_height and the view's scale: orthographic 0.4·d, perspective d·tan(fov/2), so
  // switching keeps the distance (upstream does not rescale) and a pan moves the target 1:1 at its depth either way;
  // fails_when=the factor or the field of view changes; why_new=perspective is new; seam=none; no_claim=the drawn pixels.
  it("keeps the distance across a switch and scales the view by the field of view", () => {
    expect(halfHeight(ortho)).toBeCloseTo(60, 12);
    expect(halfHeight(persp)).toBeCloseTo(150 * Math.tan(PERSPECTIVE_FOV / 2), 12);
    useViewSettings.setState({ perspectiveFov: deg(90) });
    expect(halfHeight(persp)).toBeCloseTo(150, 9);
    useViewSettings.setState({ perspectiveFov: PERSPECTIVE_FOV });
    const p = pan(persp, 10, 0, 600);
    expect(Math.hypot(p.target[0] - persp.target[0], p.target[1] - persp.target[1], p.target[2] - persp.target[2])).toBeCloseTo((2 * halfHeight(persp) * 10) / 600, 9);
    // Fit frames the box further out in perspective (the near half of the box must fit too).
    expect(fit(persp, [-10, -10, -10], [10, 10, 10], 4 / 3).distance).toBeGreaterThan(fit(ortho, [-10, -10, -10], [10, 10, 10], 4 / 3).distance);
  });

  // Value: protects=camera.rs zoom_at: perspective moves the eye toward the anchor (the target scales about it);
  // orthographic changes the scale, not the depth, so the target moves only within the view plane (#16601), and the
  // anchor keeps its place on the screen in both; fails_when=the orthographic target drifts along the view or either
  // anchor moves on screen; why_new=perspective is new and the orthographic zoom follows upstream's fix; seam=none;
  // no_claim=wheel factors.
  it("zooms about an anchor that stays put on the screen", () => {
    const anchor: V3 = [30, -10, 25];
    const zp = zoomAt(persp, 0.5, anchor);
    for (let i = 0; i < 3; i++) expect(zp.target[i]!).toBeCloseTo(anchor[i]! + (persp.target[i]! - anchor[i]!) * 0.5, 9);
    const zo = zoomAt(ortho, 0.5, anchor);
    const b = back(ortho);
    const along = (c: OrbitCamera) => c.target[0] * b[0] + c.target[1] * b[1] + c.target[2] * b[2];
    expect(along(zo)).toBeCloseTo(along(ortho), 9);
    view.width = 800;
    view.height = 600;
    view.bounds = null;
    for (const [before, after] of [[ortho, zo], [persp, zp]] as const) {
      syncCamera(before);
      const s0 = project(anchor);
      syncCamera(after);
      const s1 = project(anchor);
      expect(s1.x).toBeCloseTo(s0.x, 6);
      expect(s1.y).toBeCloseTo(s0.y, 6);
    }
  });

  // Value: protects=camera.rs hold_min_distance and viewport.rs min_zoom_distance (#16628): a perspective eye nearer than
  // 2% of the scene's radius stays where it is and the target is dollied forward instead; orthographic is left alone;
  // fails_when=the eye jumps or the bound changes; why_new=perspective is new; seam=none; no_claim=near-plane clipping
  // in the GPU.
  it("keeps a perspective eye off the target, moving the target instead", () => {
    const bounds = { min: [-50, -50, -50] as V3, max: [50, 50, 50] as V3 };
    const min = minZoomDistance(bounds);
    expect(min).toBeCloseTo(Math.hypot(100, 100, 100) / 2 * 0.02, 12);
    expect(minZoomDistance(null)).toBe(1);
    const close = { ...persp, distance: min / 4 };
    const held = holdMinDistance(close, min);
    const eyeOf = (c: OrbitCamera) => { const k = back(c); return [0, 1, 2].map((i) => c.target[i]! + k[i]! * c.distance); };
    expect(held.distance).toBe(min);
    eyeOf(held).forEach((v, i) => expect(v).toBeCloseTo(eyeOf(close)[i]!, 9));
    expect(holdMinDistance({ ...ortho, distance: min / 4 }, min).distance).toBe(min / 4);
  });

  // Value: protects=camera.rs clip and clip_bounds: perspective keeps two radii, its near plane positive and at most half
  // the depth of the bounds' nearest corner (a deep model is not clipped in front); orthographic keeps four radii either
  // side; fails_when=a near plane at or behind the eye, or one that clips the model's front; why_new=perspective is new;
  // seam=none; no_claim=depth precision.
  it("puts the near plane in front of the model and never behind the eye", () => {
    const bounds = { min: [-20, -20, -20] as V3, max: [20, 20, 20] as V3 };
    const o = clipPlanes(ortho, bounds);
    expect(o.near).toBeLessThan(0);
    // From the home view the box's nearest corner is (20, -20, 20), 20·√3 in front of the target along the view.
    const nearestAt = (d: number) => d - 60 / Math.sqrt(3);
    // 200 out: the near plane is in front of that corner, and the far plane past the box.
    const far = clipPlanes({ ...persp, target: [0, 0, 0], distance: 200 }, bounds);
    expect(far.near).toBeGreaterThan(0);
    expect(far.near).toBeLessThanOrEqual(nearestAt(200) / 2);
    expect(far.far).toBeGreaterThan(200 + Math.hypot(20, 20, 20));
    // 30 out the box reaches past the eye (the corner is behind it): the least positive near plane, 1e-3 at this distance.
    expect(nearestAt(30)).toBeLessThan(0);
    expect(clipPlanes({ ...persp, target: [0, 0, 0], distance: 30 }, bounds).near).toBe(1e-3);
  });

  // Value: protects=the drawn camera follows the camera's projection (a perspective three.js camera of the setting's
  // field of view, the target at the screen's centre) and picking through it: the plate's front edge is still picked
  // in perspective; fails_when=syncCamera keeps the orthographic camera or the ray misses; why_new=perspective is new;
  // seam=an in-process runtime; no_claim=pixel equality with upstream.
  it("draws and picks through a perspective camera", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10 } }, "a plate");
    camera.set({ ...DEFAULT_CAMERA, target: [20, 15, 5], distance: 120, perspective: true });
    syncCamera(camera.get());
    expect(view.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect((view.camera as THREE.PerspectiveCamera).fov).toBeCloseTo((PERSPECTIVE_FOV * 180) / Math.PI, 9);
    const centre = project([20, 15, 5]);
    expect([centre.x, centre.y]).toEqual([expect.closeTo(400, 6), expect.closeTo(300, 6)]);
    const s = useStore.getState();
    const input: PickInput = { bodies: s.snapshot!.bodies, meshes: s.meshes, hidden: new Set(), planeSize: 0, accept: new Set(["edge", "face"]), planesXray: false };
    const front = project([40, 0, 5]);
    const edge = pickAt(front.x, front.y, input)?.sel;
    expect(s.snapshot!.bodies[0]!.edges[(edge as { index: number }).index]!.ref?.role).toBe("side:l1|side:l2");
    camera.set({ ...camera.get(), perspective: false });
    syncCamera(camera.get());
    expect(view.camera).toBeInstanceOf(THREE.OrthographicCamera);
  });
});

describe("the visual styles", () => {
  // Value: protects=viewport.rs body_scene's style table: 0 faces and edges, 1 faces only, 2 edges only, 3 faces, edges
  // and the hidden edges; fails_when=a style draws the wrong parts; why_new=the styles are new; seam=none;
  // no_claim=colours and widths (checked in the app).
  it("draws faces, edges and hidden edges per style", () => {
    expect([0, 1, 2, 3].map((s) => styleDraws(s as 0 | 1 | 2 | 3))).toEqual([
      { faces: true, edges: true, hiddenEdges: false },
      { faces: true, edges: false, hiddenEdges: false },
      { faces: false, edges: true, hiddenEdges: false },
      { faces: true, edges: true, hiddenEdges: true },
    ]);
  });

  /** A closed octagonal prism along Z (radius 10, height 20), its vertices split per side as a renderer splits them. */
  function prism(): { positions: Float32Array; indices: Uint32Array } {
    const pos: number[] = [], idx: number[] = [];
    const at = (k: number): [number, number] => [10 * Math.cos((k * Math.PI) / 4 + Math.PI / 8), 10 * Math.sin((k * Math.PI) / 4 + Math.PI / 8)];
    const v = (x: number, y: number, z: number) => (pos.push(x, y, z), pos.length / 3 - 1);
    for (let k = 0; k < 8; k++) {
      const [ax, ay] = at(k), [bx, by] = at(k + 1);
      const a0 = v(ax, ay, 0), b0 = v(bx, by, 0), b1 = v(bx, by, 20), a1 = v(ax, ay, 20);
      idx.push(a0, b0, b1, a0, b1, a1);
    }
    for (const z of [0, 20]) {
      const c = v(0, 0, z);
      for (let k = 0; k < 8; k++) {
        const [ax, ay] = at(k), [bx, by] = at(k + 1);
        const a = v(ax, ay, z), b = v(bx, by, z);
        idx.push(...(z === 0 ? [c, b, a] : [c, a, b]));
      }
    }
    return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  }

  // Value: protects=render silhouette.rs: candidates are the edges two non-coplanar triangles share (the side
  // diagonals and the caps' spokes are left out, split vertices are joined), and from the side the outline is the two
  // vertical edges where the sides turn away plus the cap rims facing opposite sides; an eye in perspective outlines
  // from its own position; fails_when=coplanar diagonals draw, split vertices break adjacency, or the facing test
  // flips; why_new=Wireframe is new; seam=none; no_claim=upstream's work budget per frame (NuoCAD prepares a mesh at
  // once).
  it("outlines a curved body where it turns away from the eye", () => {
    const c = silhouetteCandidates(prism());
    // 8 vertical edges + 8 bottom rim + 8 top rim edges; no diagonals, no spokes.
    expect(c.length / 12).toBe(24);
    const side = silhouetteSegments(c, { towardEye: [1, 0, 0] });
    const vertical = (segs: number[]) => {
      const out: number[][] = [];
      for (let i = 0; i < segs.length; i += 6) if (Math.abs(segs[i + 2]! - segs[i + 5]!) > 1) out.push(segs.slice(i, i + 6));
      return out;
    };
    const v = vertical(side);
    expect(v).toHaveLength(2);
    // The sides at 90° and 270° are edge-on (counted as facing, as upstream's roundoff rule does): the outline is at the
    // corners 112.5° and 247.5°, the first ones turned away.
    for (const s of v) {
      expect(s[0]!).toBeCloseTo(10 * Math.cos(deg(112.5)), 4);
      expect(Math.abs(s[1]!)).toBeCloseTo(10 * Math.sin(deg(112.5)), 4);
    }
    // From straight above every side is edge-on: no vertical edge outlines, only the bottom rim (cap turned away).
    expect(vertical(silhouetteSegments(c, { towardEye: [0, 0, 1] }))).toHaveLength(0);
    // An eye close in front sees less of the round: its outline edges are nearer the eye's side.
    const near = vertical(silhouetteSegments(c, { eye: [25, 0, 10] }));
    expect(near).toHaveLength(2);
    expect(Math.min(...near.map((s) => s[0]!))).toBeGreaterThan(Math.min(...v.map((s) => s[0]!)));
  });
});

describe("the navigation bar's menus", () => {
  const rows = (items: MenuItem[]) => items.filter((i): i is Extract<MenuItem, { label: string }> => typeof i === "object" && "label" in i);

  // Value: protects=navigation_bar_view.rs style_menu and the slot's tip: the four styles in upstream's order with the
  // current one checked, a pick setting it, Translucent listed for later, and the tip naming the current style;
  // fails_when=the order, labels or check drift; why_new=the menu is new; seam=a settings writer passed in;
  // no_claim=icons (upstream's style icons are not vendored yet).
  it("offers the four styles with the current one checked", () => {
    const set: Partial<ViewSettings>[] = [];
    const items = styleMenuItems({ ...DEFAULT_VIEW_SETTINGS, visualStyle: 2 }, (p) => set.push(p));
    expect(rows(items).map((r) => [r.label, r.checked ?? false, r.disabled ?? null])).toEqual([
      ["Shaded with edges", false, null],
      ["Shaded", false, null],
      ["Wireframe", true, null],
      ["Shaded with hidden edges", false, null],
      ["Translucent", false, "Later"],
    ]);
    rows(items)[3]!.run!();
    expect(set).toEqual([{ visualStyle: 3 }]);
    expect(styleTip({ ...DEFAULT_VIEW_SETTINGS, visualStyle: 1 })).toBe("Visual style · Shaded");
  });

  // Value: protects=navigation_bar_view.rs display_menu and toggle_projection: the projection rows check the setting and
  // are locked with upstream's message while a sketch is open, the button does nothing then, Grid and the auto mode
  // toggle and keep the menu open, and unported rows are listed disabled; fails_when=a sketch can switch perspective,
  // or the menu closes on a toggle; why_new=the menu is new; seam=a settings writer passed in; no_claim=layout.
  it("locks the projection in a sketch and keeps the View menu open on a toggle", () => {
    const set: Partial<ViewSettings>[] = [];
    const s = { ...DEFAULT_VIEW_SETTINGS, perspective: true };
    const open = rows(displayMenuItems(s, false, (p) => set.push(p)));
    const row = (label: string) => open.find((r) => r.label === label)!;
    expect([row("Orthographic").checked, row("Perspective").checked]).toEqual([false, true]);
    row("Orthographic").run!();
    row("Perspective").run!(); // already chosen: nothing changes
    row("Grid").run!();
    row("Perspective while orbiting, ortho on faces").run!();
    expect(set).toEqual([{ perspective: false }, { showGrid: false }, { autoOrthoFaces: true }]);
    expect(["Orthographic", "Perspective", "Grid", "Perspective while orbiting, ortho on faces"].every((l) => row(l).stay)).toBe(true);
    expect(["Preset", "Ground shadow", "Ambient occlusion", "Show agent cursor"].every((l) => Boolean(row(l).disabled))).toBe(true);
    const sketching = rows(displayMenuItems(s, true, (p) => set.push(p)));
    expect(sketching.find((r) => r.label === "Perspective")!.disabled).toBe(PROJECTION_LOCKED);
    set.length = 0;
    toggleProjection(s, true, (p) => set.push(p));
    expect(set).toEqual([]);
    toggleProjection(s, false, (p) => set.push(p));
    expect(set).toEqual([{ perspective: false }]);
  });
});

describe("the settings' persistence seam", () => {
  // Value: protects=the keys and reading upstream's preferences file uses (lib.rs prefs_with_panel_layout / load_prefs,
  // prefs.rs perspective_fov), so persistent Preferences store what upstream stores: a round trip, a style past the last
  // read as the last, a mistyped key kept, an angle outside 15°–90° read as the default; fails_when=a key or a reading
  // rule drifts; why_new=the settings are new; seam=none; no_claim=where Preferences store the file.
  it("stores and reads the settings under upstream's keys", () => {
    useViewSettings.setState({ perspective: true, autoOrthoFaces: true, visualStyle: 3, showGrid: false, perspectiveFov: deg(45) });
    const stored = storedViewSettings();
    expect(stored).toEqual({ perspective: true, auto_ortho_faces: true, visual_style: 3, grid: false, perspective_fov: deg(45) });
    useViewSettings.setState(DEFAULT_VIEW_SETTINGS);
    loadViewSettings(JSON.parse(JSON.stringify(stored)));
    expect(useViewSettings.getState()).toEqual({ perspective: true, autoOrthoFaces: true, visualStyle: 3, showGrid: false, perspectiveFov: deg(45) });
    loadViewSettings({ visual_style: 9, grid: "no", perspective_fov: deg(120) });
    expect(useViewSettings.getState()).toMatchObject({ visualStyle: 3, showGrid: false, perspectiveFov: PERSPECTIVE_FOV });
    loadViewSettings(null);
    expect(useViewSettings.getState().perspective).toBe(true);
  });
});
