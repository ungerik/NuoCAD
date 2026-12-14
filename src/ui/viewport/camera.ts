// The orbit camera, ported from solidcraft's crates/render/src/camera.rs (crates/viewport/src/camera.rs at 578451de; roll,
// the screen-axis rotation, the unlimited orbits, turned_to and the quaternion glide at 0d753a90): a target, yaw about
// +Z, pitch, roll about the line of sight, distance and projection; yaw 0 looks along +Y (the Front view's eye is at -Y).
// Orthographic by default, half-height 0.4 × distance; in perspective the half-height at the target is
// distance · tan(fov / 2) (camera.rs half_height), so switching projection keeps the distance and the view's scale
// changes, as upstream. The camera carries its field of view, as upstream's (camera.rs fov), so the maths below depend on
// the camera alone. Pure functions plus a small controller with listeners, so overlays (the axis compass) follow the
// camera without going through React state.

export type V3 = readonly [number, number, number];

export interface OrbitCamera {
  readonly target: V3;
  readonly yaw: number;
  /** Elevation above the XY plane, in [−π/2, π/2]; past a pole a free orbit keeps it in range and carries the turn in
   *  yaw and roll (camera.rs pitch). */
  readonly pitch: number;
  /** Rotation of the picture about the line of sight (camera.rs roll): 0 keeps Z vertical on screen. Absent in a camera
   *  from before roll (an old recording), which reads as 0. */
  readonly roll?: number;
  readonly distance: number;
  /** Drawn in perspective: the controller's projection rule decides it (viewSettings.ts perspectiveView). */
  readonly perspective: boolean;
  /** The vertical field of view in perspective, radians: the rule sets it from the `perspective_fov` setting; absent,
   *  PERSPECTIVE_FOV (a camera recorded before the setting existed). */
  readonly fov?: number;
}

/** The default perspective field of view in radians (prefs.rs PERSPECTIVE_FOV). */
export const PERSPECTIVE_FOV = 0.6;

/** Home is the iso view from the front-right-top corner (camera.rs:59-70), upright (set_view levels the roll). */
export const HOME = { yaw: -Math.PI / 4, pitch: 0.61548, roll: 0 } as const;
export const DEFAULT_CAMERA: OrbitCamera = { target: [0, 0, 0], ...HOME, distance: 200, perspective: false };
/** The vertical field of view a camera is drawn with: its own in perspective, else 0 (parallel; lib.rs view_fov). */
export const fovOf = (c: Pick<OrbitCamera, "perspective" | "fov">): number => (c.perspective ? (c.fov ?? PERSPECTIVE_FOV) : 0);

/** `c` drawn with the field of view `fov`, 0 for orthographic (lib.rs sets cam.fov to view_fov each frame); `c` itself
 *  when it is drawn so already. */
export function drawnWith(c: OrbitCamera, fov: number): OrbitCamera {
  if (fov > 0) return c.perspective && c.fov === fov ? c : { ...c, perspective: true, fov };
  if (!c.perspective && c.fov === undefined) return c;
  const { fov: _, ...rest } = c;
  return { ...rest, perspective: false };
}
const PITCH_LIMIT = Math.PI / 2 - 1e-4;
const TAU = 2 * Math.PI;

/** A camera's roll: 0 when it has none. */
export const rollOf = (c: { readonly roll?: number }): number => c.roll ?? 0;
/** An angle brought into (−π, π]. */
export const wrapHalfTurn = (a: number): number => {
  const w = a - TAU * Math.floor((a + Math.PI) / TAU);
  return w <= -Math.PI ? w + TAU : w;
};
/** Whether a camera is unrolled: its roll a whole number of turns (camera.rs level_blend's upright). */
export const upright = (c: { readonly roll?: number }, tol = 1e-9): boolean => {
  const r = ((rollOf(c) % TAU) + TAU) % TAU;
  return r < tol || TAU - r < tol;
};

export const add = (a: V3, b: V3, s = 1): V3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const finite3 = (a: V3): boolean => a.every(Number.isFinite);
export const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Unit vector from the target toward the eye (camera.rs:248-251). */
export function back(c: Pick<OrbitCamera, "yaw" | "pitch">): V3 {
  const cp = Math.cos(c.pitch);
  return [-Math.sin(c.yaw) * cp, -Math.cos(c.yaw) * cp, Math.sin(c.pitch)];
}

/** Screen right, up and back in world space (camera.rs basis): the level basis of yaw and pitch, turned by the roll. */
export function axes(c: Pick<OrbitCamera, "yaw" | "pitch" | "roll">): { right: V3; up: V3; back: V3 } {
  const b = back(c);
  const right: V3 = [Math.cos(c.yaw), -Math.sin(c.yaw), 0];
  const up = cross(b, right);
  const roll = rollOf(c);
  if (roll === 0) return { right, up, back: b };
  const s = Math.sin(roll), k = Math.cos(roll);
  return { right: add(scale(right, k), up, s), up: add(scale(up, k), right, -s), back: b };
}


/** Whether the camera's numbers can be drawn (camera.rs is_valid). */
export function isValid(c: OrbitCamera): boolean {
  return finite3(c.target) && Number.isFinite(c.yaw) && Number.isFinite(c.pitch) && Number.isFinite(rollOf(c)) && Number.isFinite(c.distance) && c.distance > 0;
}

/** Where `p` lies from the target along the camera's right, up and back axes (camera.rs frame_coords). */
export function frameCoords(c: OrbitCamera, p: V3): V3 {
  const { right, up, back: b } = axes(c);
  const d = sub(p, c.target);
  return [dot(d, right), dot(d, up), dot(d, b)];
}

/** The camera moved so `p` lies at `coords` (from frameCoords) in its frame: with the distance unchanged, `p` is where it
 *  was on screen (camera.rs place). */
export function place(c: OrbitCamera, p: V3, coords: V3): OrbitCamera {
  const { right, up, back: b } = axes(c);
  return { ...c, target: sub(p, add(add(scale(right, coords[0]), up, coords[1]), b, coords[2])) };
}

/** The picture turned about the line of sight (camera.rs roll_by): positive turns the model clockwise on screen. */
export function rollBy(c: OrbitCamera, radians: number): OrbitCamera {
  return Number.isFinite(radians) ? { ...c, roll: (rollOf(c) + radians) % TAU } : c;
}

/** The same camera turned so its screen right and back are `right` and `back` (world directions; camera.rs with_frame).
 *  Straight up or down the heading is kept and roll carries the turn. Null when the frame gives no finite angles. */
export function withFrame(c: OrbitCamera, right: V3, backDir: V3): OrbitCamera | null {
  const l = Math.hypot(...backDir);
  if (!(l > 1e-300) || !Number.isFinite(l)) return null;
  const b: V3 = [backDir[0] / l, backDir[1] / l, backDir[2] / l];
  const yaw = Math.hypot(b[0], b[1]) < 1e-10 ? c.yaw : Math.atan2(-b[0], -b[1]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, b[2])));
  const baseRight: V3 = [Math.cos(yaw), -Math.sin(yaw), 0];
  const u = cross(b, baseRight);
  const ul = Math.hypot(...u);
  if (!(ul > 1e-300)) return null;
  const baseUp: V3 = [u[0] / ul, u[1] / ul, u[2] / ul];
  const roll = Math.atan2(dot(right, baseUp), dot(right, baseRight));
  return Number.isFinite(yaw) && Number.isFinite(pitch) && Number.isFinite(roll) ? { ...c, yaw, pitch, roll } : null;
}

/** Turns about the current screen right, up and back axes by `radians` (camera.rs rotate_in_view), without a pole limit:
 *  heading and roll are rebuilt, so crossing a pole keeps the picture continuous. Invalid motion changes nothing. */
export function rotateInView(c: OrbitCamera, radians: V3): OrbitCamera {
  if (!isValid(c) || !finite3(radians)) return c;
  const angle = Math.hypot(...radians);
  if (!(angle > 1e-12) || !Number.isFinite(angle)) return c;
  const { right, up, back: b } = axes(c);
  const a = add(add(scale(right, radians[0] / angle), up, radians[1] / angle), b, radians[2] / angle);
  const al = Math.hypot(...a);
  if (!(al > 0)) return c;
  const axis: V3 = [a[0] / al, a[1] / al, a[2] / al];
  const s = Math.sin(angle), k = Math.cos(angle);
  const rotate = (v: V3): V3 => add(add(scale(v, k), cross(axis, v), s), axis, dot(axis, v) * (1 - k));
  return withFrame(c, rotate(right), rotate(b)) ?? c;
}

/** Half the visible height at the target's depth (camera.rs half_height). */
export const halfHeight = (c: OrbitCamera): number => {
  const fov = fovOf(c);
  return fov > 0 ? c.distance * Math.tan(fov / 2) : 0.4 * c.distance;
};
export const eye = (c: OrbitCamera): V3 => add(c.target, back(c), c.distance);
/** Side of the origin plane squares (selection.rs origin_size): 7.5% of the view height, so they are drawn and picked
 *  at the same size in either projection. */
export const originSize = (c: OrbitCamera): number => Math.max(0.15 * halfHeight(c), 1e-6);

/** Yaw and pitch that look from direction `d` (the camera's back vector) toward the target, upright (camera.rs
 *  looking_from: the roll goes). */
export function lookFrom(d: V3, keepYaw?: number): { yaw: number; pitch: number; roll: 0 } {
  const b = norm(d);
  const pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, Math.asin(Math.max(-1, Math.min(1, b[2])))));
  // Straight up or down: keep the nearest quarter-turn yaw (navigation.rs:557-572).
  if (Math.abs(b[2]) > 0.999) return { yaw: Math.round((keepYaw ?? 0) / (Math.PI / 2)) * (Math.PI / 2), pitch, roll: 0 };
  return { yaw: Math.atan2(-b[0], -b[1]), pitch, roll: 0 };
}

/** The same camera looking from direction `dir` (target → eye), upright (camera.rs looking_from): straight up or down
 *  keeps the yaw, rounded to the nearest quarter turn so the view stays square. */
export function lookingFrom(c: OrbitCamera, dir: V3): OrbitCamera {
  const l = Math.hypot(...dir);
  if (!finite3(dir) || !(l > 1e-300) || !Number.isFinite(l)) return c;
  const b: V3 = [dir[0] / l, dir[1] / l, dir[2] / l];
  const lim = Math.PI / 2 - 1e-6;
  const pitch = Math.max(-lim, Math.min(lim, Math.asin(Math.max(-1, Math.min(1, b[2])))));
  const q = Math.PI / 2;
  const yaw = Math.hypot(b[0], b[1]) < 1e-6 ? Math.round(c.yaw / q) * q : Math.atan2(-b[0], -b[1]);
  return { ...c, yaw, pitch, roll: 0 };
}

/** The same camera turned the shortest way to look from `dir` (target → eye), as a navigator click turns the view
 *  (camera.rs turned_to, #21480). The turn's axis keeps its place on screen, so how the screen is turned carries over.
 *  With `square`, for a view along a world axis, the picture then turns to the nearest quarter turn that lays a world
 *  axis across the screen (a halfway tie takes the first of X, Y, Z, −X, −Y, −Z). An upright view looking neither
 *  straight up nor down, turning to such a view, stays upright (lookFrom). Unchanged for a direction that isn't finite
 *  and nonzero. */
export function turnedTo(c: OrbitCamera, dir: V3, square: boolean): OrbitCamera {
  const l = Math.hypot(...dir);
  if (!finite3(dir) || !(l > 1e-300) || !Number.isFinite(l)) return c;
  const d: V3 = [dir[0] / l, dir[1] / l, dir[2] / l];
  const level = (z: number) => 1 - Math.abs(z) > 1e-9;
  if (upright(c) && level(Math.sin(c.pitch)) && level(d[2])) return { ...c, ...lookFrom(d, c.yaw) };
  const { right, up, back: b } = axes(c);
  // The new direction in screen coordinates; the turn is about their cross product.
  const x = dot(d, right), y = dot(d, up), z = dot(d, b);
  const side = Math.hypot(x, y);
  let cam = c;
  if (side > 1e-12) cam = rotateInView(c, scale([-y, x, 0], Math.atan2(side, z) / side));
  else if (z < 0) cam = rotateInView(c, [0, Math.PI, 0]);
  const r = axes(cam).right;
  let across = r;
  if (square) {
    let best = -Infinity;
    for (const a of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]] as V3[]) {
      if (dot(a, r) > best + 1e-9) {
        best = dot(a, r);
        across = a;
      }
    }
  }
  // Rebuilt on the exact direction, so the view looks along it without rounding drift.
  const to = withFrame(cam, across, d);
  if (!to) return cam;
  // Straight up or down, heading and roll turn the picture the same way: the turn is kept in the heading, so a square
  // Top or Bottom is stored upright.
  if (Math.abs(Math.abs(to.pitch) - Math.PI / 2) < 1e-9 && rollOf(to) !== 0) {
    const yaw = to.yaw - Math.sign(to.pitch) * rollOf(to);
    return { ...to, yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)), roll: 0 };
  }
  return to;
}

/** Scales the view about `anchor`, which stays put on screen (camera.rs zoom_at). In perspective the eye moves toward
 *  the anchor; orthographic changes the scale, not the depth, so the target moves only within the view plane and a
 *  zoom at a point nearer or farther than the target never drifts it along the view (#16601). */
export function zoomAt(c: OrbitCamera, factor: number, anchor: V3): OrbitCamera {
  const f = Number.isFinite(factor) ? Math.max(0.05, Math.min(20, factor)) : 1;
  const distance = Math.max(1e-3, Math.min(1e7, c.distance * f));
  const k = distance / c.distance;
  if (c.perspective) return { ...c, distance, target: add(anchor, sub(c.target, anchor), k) };
  const b = back(c);
  const d = sub(anchor, c.target);
  const inPlane = add(d, b, -dot(d, b));
  return { ...c, distance, target: add(c.target, inPlane, 1 - k) };
}

/** Keeps a perspective eye at least `min` from the target (camera.rs hold_min_distance, #16628): zooming in shrinks the
 *  distance geometrically, and left alone the near plane would clip the model. At the bound the target is dollied
 *  forward along the view instead, so the user can still fly close. Orthographic views have no eye. */
export function holdMinDistance(c: OrbitCamera, min: number): OrbitCamera {
  if (!c.perspective || !(min > 0) || !Number.isFinite(min) || !(c.distance < min)) return c;
  return { ...c, target: add(c.target, back(c), -(min - c.distance)), distance: min };
}

/** Moves the view 1:1 with a drag of (dx, dy) pixels at the target's depth (camera.rs:344-348). */
export function pan(c: OrbitCamera, dx: number, dy: number, viewportHeight: number): OrbitCamera {
  const k = (2 * halfHeight(c)) / Math.max(1, viewportHeight);
  const { right, up } = axes(c);
  return { ...c, target: add(add(c.target, right, -dx * k), up, dy * k) };
}

/** Orbit rate of a mouse drag (camera.rs:351-355): radians per pixel. */
export const ORBIT_RAD_PER_PX = 0.008;

/** Turntable orbit by pixel deltas at ORBIT_RAD_PER_PX (camera.rs orbit): the model follows the cursor, so dragging
 *  right turns the side facing the viewer to the right; the pitch stops short of the poles. The roll is kept. */
export function orbit(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  return { ...c, yaw: (c.yaw + dx * ORBIT_RAD_PER_PX) % TAU, pitch: Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, c.pitch + dy * ORBIT_RAD_PER_PX)) };
}

/** The free orbit (navigation.rs orbit_camera_styled, free style): a drag turns about the screen's own up axis
 *  (sideways) and right axis (up and down), as if the model were a ball under the pointer, through both poles. */
export function orbitFree(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  return rotateInView(c, [-dy * ORBIT_RAD_PER_PX, -dx * ORBIT_RAD_PER_PX, 0]);
}

/** Orbit by pixel deltas like `orbit`, without its pole limit (camera.rs orbit_unlimited): sideways turns about the
 *  world's up axis and up/down tilts about the screen's right, on over the top. Upside down (past a pole) sideways turns
 *  the other way, so the model still follows the cursor. */
export function orbitUnlimited(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  if (!isValid(c) || !Number.isFinite(dx) || !Number.isFinite(dy)) return c;
  const turn = (axes(c).up[2] >= 0 ? dx : -dx) * ORBIT_RAD_PER_PX;
  return rotateInView({ ...c, yaw: (c.yaw + turn) % TAU }, [-dy * ORBIT_RAD_PER_PX, 0, 0]);
}

/** `orbitUnlimited` with the pointer's motion taken through the view's roll (camera.rs orbit_unlimited_through_roll,
 *  #12458): the part across the world's up axis as the screen shows it turns about that axis, the part along it tilts
 *  about the level axis across the screen, so the model follows the cursor however the view is rolled; the roll is
 *  kept. Looking straight along the up axis, the screen's own axes are used. */
export function orbitUnlimitedThroughRoll(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  if (!isValid(c) || !Number.isFinite(dx) || !Number.isFinite(dy)) return c;
  const { right, up } = axes(c);
  // The world's up axis on screen (y down).
  let ux = right[2], uy = -up[2];
  const len = Math.hypot(ux, uy);
  [ux, uy] = len > 1e-6 ? [ux / len, uy / len] : [0, -1];
  const turn = (dy * ux - dx * uy) * ORBIT_RAD_PER_PX;
  const along = dx * ux + dy * uy;
  return rotateInView({ ...c, yaw: (c.yaw + turn) % TAU }, [-along * uy * ORBIT_RAD_PER_PX, -along * ux * ORBIT_RAD_PER_PX, 0]);
}

/** How far (pixels) the pointer goes in a turntable orbit while an upside-down view stands upright (UNROLL_TRAVEL). */
export const UNROLL_TRAVEL = 240;

/** The turntable orbit of a rolled view with "Orbiting stands a rolled view upright" on (navigation.rs
 *  apply_orbit_with_pivot, #12458): each step turns the way it goes on screen through the roll the view has, and takes
 *  the roll a step nearer upright, all of it within UNROLL_TRAVEL pixels of travel. An unrolled view is `orbit`. */
export function orbitUnrolling(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  const roll = wrapHalfTurn(rollOf(c));
  if (roll === 0 || !Number.isFinite(roll)) return orbit(c, dx, dy);
  const s = Math.sin(roll), k = Math.cos(roll);
  const unroll = Math.min((Math.hypot(dx, dy) * Math.PI) / UNROLL_TRAVEL, Math.abs(roll));
  return { ...orbit(c, dx * k + dy * s, dy * k - dx * s), roll: roll - Math.sign(roll) * unroll };
}

/** An orbit step about `pivot` (camera.rs orbit_about): the camera turns rigidly about it, so the pivot keeps its place
 *  on screen, in perspective as in parallel views. `step` is the orbit style (`orbit` by default). */
export function orbitAbout(c: OrbitCamera, dx: number, dy: number, pivot: V3, step: (c: OrbitCamera, dx: number, dy: number) => OrbitCamera = orbit): OrbitCamera {
  return place(step(c, dx, dy), pivot, frameCoords(c, pivot));
}

/** Frames a bounding box, keeping the orientation (viewport_layout.rs:82-138, simplified to the whole viewport). */
export function fit(c: OrbitCamera, min: V3, max: V3, aspect: number, margin = 0.85): OrbitCamera {
  const center: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const { right, up } = axes(c);
  let hx = 0, hy = 0;
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
    const d = sub([x, y, z], center);
    hx = Math.max(hx, Math.abs(dot(d, right)));
    hy = Math.max(hy, Math.abs(dot(d, up)));
  }
  const hh = Math.max(hx / Math.max(aspect, 1e-3), hy, 0.5) / margin;
  const fov = fovOf(c);
  const distance = fov > 0 ? hh / Math.tan(fov / 2) + Math.hypot(...sub(max, min)) / 2 : hh / 0.4;
  return { ...c, target: center, distance };
}

/** `to` (already facing a sketch) moved onto the sketch's geometry, `corners` its bounds' corners in world space
 *  (dialogs.rs onto_sketch, upstream #3198): centred on it, and zoomed out when it would not fit but never in, so a zoom
 *  the user chose stays. A sketch without geometry keeps `to` (its plane's origin). */
export function ontoSketch(to: OrbitCamera, corners: readonly V3[], aspect: number): OrbitCamera {
  if (!corners.length) return to;
  const min = [0, 1, 2].map((i) => Math.min(...corners.map((c) => c[i]!))) as unknown as V3;
  const max = [0, 1, 2].map((i) => Math.max(...corners.map((c) => c[i]!))) as unknown as V3;
  const f = fit(to, min, max, aspect);
  return to.distance > f.distance ? { ...f, distance: to.distance } : f;
}

/** Grid spacing for a view (engine view.rs:191-202): minor = 1, 2 or 5 × 10^k at or below halfHeight/10. */
export function gridStep(hh: number): { minor: number; major: number } {
  const raw = Math.max(hh / 10, 1e-9);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  const minor = (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
  return { minor, major: 5 * minor };
}

/** A unit quaternion (camera.rs Quat): the camera → world rotation. */
type Quat = readonly [number, number, number, number];

/** The orientation of an orthonormal right-handed basis (camera.rs Quat::from_basis). */
function quatOf(c0: V3, c1: V3, c2: V3): Quat {
  const [m00, m11, m22] = [c0[0], c1[1], c2[2]];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [0.25 * s, (c1[2] - c2[1]) / s, (c2[0] - c0[2]) / s, (c0[1] - c1[0]) / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [(c1[2] - c2[1]) / s, 0.25 * s, (c1[0] + c0[1]) / s, (c2[0] + c0[2]) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(c2[0] - c0[2]) / s, (c1[0] + c0[1]) / s, 0.25 * s, (c2[1] + c1[2]) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(c0[1] - c1[0]) / s, (c2[0] + c0[2]) / s, (c2[1] + c1[2]) / s, 0.25 * s];
  }
  return quatNorm(q);
}
const quatDot = (a: Quat, b: Quat): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
function quatNorm(q: Quat): Quat {
  const l = Math.sqrt(quatDot(q, q));
  return l > 1e-300 && Number.isFinite(l) ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [1, 0, 0, 0];
}
/** Shortest-arc spherical interpolation (Quat::slerp). */
function slerp(a: Quat, b0: Quat, t: number): Quat {
  let d = quatDot(a, b0);
  const b: Quat = d < 0 ? [-b0[0], -b0[1], -b0[2], -b0[3]] : b0;
  d = Math.abs(d);
  const mix = (ka: number, kb: number): Quat => quatNorm([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb, a[3] * ka + b[3] * kb]);
  if (d > 0.9995) return mix(1 - t, t);
  const th = Math.acos(Math.min(1, d));
  const s = Math.sin(th);
  return mix(Math.sin((1 - t) * th) / s, Math.sin(t * th) / s);
}
/** The rotated basis (Quat::basis): right, up, back. */
function quatBasis([w, x, y, z]: Quat): { right: V3; up: V3; back: V3 } {
  return {
    right: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    up: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    back: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  };
}
/** The camera's orientation (camera.rs orientation). */
const orientation = (c: OrbitCamera): Quat => {
  const { right, up, back: b } = axes(c);
  return quatOf(right, up, b);
};

/** Whether a glide from `a` to `b` blends heading and elevation (camera.rs level_blend): both ends upright. Otherwise a
 *  blend of the angles one by one would wobble, so the glide turns the shortest way about one axis (#15633). */
export const levelBlend = (a: OrbitCamera, b: OrbitCamera): boolean => upright(a) && upright(b);

/** Animation duration: 0.5 s, up to 1 s for turns past a quarter turn (camera.rs:165-173); a rolled glide measures its
 *  one turn (CameraAnim::new). */
export function animationSeconds(from: OrbitCamera, to: OrbitCamera): number {
  const turn = levelBlend(from, to) ? Math.acos(Math.max(-1, Math.min(1, dot(back(from), back(to))))) : 2 * Math.acos(Math.max(0, Math.min(1, Math.abs(quatDot(orientation(from), orientation(to))))));
  return 0.5 * Math.max(1, Math.min(2, (Number.isFinite(turn) ? turn : 0) / (Math.PI / 2)));
}

/** The signed turn from yaw `a` to yaw `b` the short way round. */
function shortTurn(a: number, b: number): number {
  let dy = (b - a) % (2 * Math.PI);
  if (dy > Math.PI) dy -= 2 * Math.PI;
  if (dy < -Math.PI) dy += 2 * Math.PI;
  return dy;
}

/** Linear interpolation with smoothstep easing (camera.rs interpolate): upright ends blend heading and elevation, the
 *  yaw taking the short way round, or turning by `sweep` when given (an animation whose end moved on while it ran keeps
 *  the direction it set out in); a rolled end turns the shortest way about one axis in the world. */
export function interpolate(a: OrbitCamera, b: OrbitCamera, t: number, sweep = shortTurn(a.yaw, b.yaw)): OrbitCamera {
  const s = t * t * (3 - 2 * t);
  const dy = sweep;
  const blended: OrbitCamera = {
    target: add(a.target, sub(b.target, a.target), s),
    yaw: a.yaw + dy * s,
    pitch: a.pitch + (b.pitch - a.pitch) * s,
    // A camera from before roll keeps its shape: roll is only written once a camera has one.
    ...(a.roll === undefined && b.roll === undefined ? {} : { roll: 0 }),
    distance: a.distance + (b.distance - a.distance) * s,
    perspective: b.perspective,
    ...(b.fov === undefined ? {} : { fov: b.fov }),
  };
  if (levelBlend(a, b)) return blended;
  if (t >= 1) return { ...blended, yaw: b.yaw, pitch: b.pitch, roll: rollOf(b) };
  if (!(t > 0)) return { ...blended, yaw: a.yaw, pitch: a.pitch, roll: rollOf(a) };
  const { right, back: k } = quatBasis(slerp(orientation(a), orientation(b), s));
  return withFrame(blended, right, k) ?? blended;
}

/** The rule that decides how a camera is drawn (its `perspective` and `fov`, and the perspective eye's minimum
 *  distance). */
export type Projection = (c: OrbitCamera) => OrbitCamera;

/** Holds the live camera; viewport, compass and navigation read and write it without React re-renders. */
export class CameraController {
  private cam: OrbitCamera = DEFAULT_CAMERA;
  private projection: Projection = (c) => c;
  /** An animation in flight; `sweep` is the yaw it turns, fixed when it starts and moved with its end by retarget. */
  private anim: { from: OrbitCamera; to: OrbitCamera; start: number; seconds: number; sweep: number } | null = null;
  private readonly listeners = new Set<() => void>();

  get(): OrbitCamera {
    return this.cam;
  }

  set(c: OrbitCamera): void {
    this.anim = null; // user navigation cancels an animation (lib.rs:1288-1291)
    this.cam = this.projection(c);
    this.emit();
  }

  /** Installs the projection rule (the viewport's view settings) and applies it at once. */
  setProjection(p: Projection): void {
    this.projection = p;
    this.reproject();
  }

  /** `c` as the projection rule would show it now (where `set(c)` puts the camera). */
  projected(c: OrbitCamera): OrbitCamera {
    return this.projection(c);
  }

  /** Applies the projection rule again (a setting changed, a sketch opened or closed), keeping an animation running. */
  reproject(): void {
    if (this.anim) this.anim = { ...this.anim, to: this.projection(this.anim.to) };
    this.cam = this.projection(this.cam);
    this.emit();
  }

  /** Tells the listeners to draw again (the canvas changed size), leaving the camera and an animation as they are. */
  refresh(): void {
    this.emit();
  }

  /** Where the camera is going: an animation's end, else where it is. */
  goal(): OrbitCamera {
    return this.anim?.to ?? this.cam;
  }

  /** Moves where the camera is going: an animation in flight keeps its start and pace and ends there instead, its turn
   *  growing by the yaw the end moved (past half a turn it does not flip to the short way); otherwise the camera goes
   *  there at once. */
  retarget(to: OrbitCamera): void {
    if (!this.anim) return this.set(to);
    this.anim = { ...this.anim, to: this.projection(to), sweep: this.anim.sweep + shortTurn(this.anim.to.yaw, to.yaw) };
    this.emit();
  }

  animateTo(to: OrbitCamera, now = performance.now()): void {
    this.anim = { from: this.cam, to: this.projection(to), start: now, seconds: animationSeconds(this.cam, to), sweep: shortTurn(this.cam.yaw, to.yaw) };
    this.emit();
  }

  /** Advances an animation; returns whether one is running (the viewport keeps rendering while it is). */
  tick(now = performance.now()): boolean {
    if (!this.anim) return false;
    const t = Math.min(1, (now - this.anim.start) / 1000 / this.anim.seconds);
    this.cam = this.projection(interpolate(this.anim.from, this.anim.to, t, this.anim.sweep));
    if (t >= 1) this.anim = null;
    this.emit();
    return this.anim !== null;
  }

  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  private emit(): void {
    for (const f of this.listeners) f();
  }
}

export const camera = new CameraController();
