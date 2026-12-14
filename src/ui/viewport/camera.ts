// The orbit camera, ported from solidcraft's crates/render/src/camera.rs (crates/viewport/src/camera.rs at 578451de): a
// target, yaw about +Z, pitch, distance and projection; yaw 0 looks along +Y (the Front view's eye is at -Y).
// Orthographic by default, half-height 0.4 × distance; in perspective the half-height at the target is
// distance · tan(fov / 2) (camera.rs half_height), so switching projection keeps the distance and the view's scale
// changes, as upstream. The camera carries its field of view, as upstream's (camera.rs fov), so the maths below depend on
// the camera alone. Pure functions plus a small controller with listeners, so overlays (the axis compass) follow the
// camera without going through React state.

export type V3 = readonly [number, number, number];

export interface OrbitCamera {
  readonly target: V3;
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  /** Drawn in perspective: the controller's projection rule decides it (viewSettings.ts perspectiveView). */
  readonly perspective: boolean;
  /** The vertical field of view in perspective, radians: the rule sets it from the `perspective_fov` setting; absent,
   *  PERSPECTIVE_FOV (a camera recorded before the setting existed). */
  readonly fov?: number;
}

/** The default perspective field of view in radians (prefs.rs PERSPECTIVE_FOV). */
export const PERSPECTIVE_FOV = 0.6;

/** Home is the iso view from the front-right-top corner (camera.rs:59-70). */
export const HOME = { yaw: -Math.PI / 4, pitch: 0.61548 } as const;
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

export const add = (a: V3, b: V3, s = 1): V3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Unit vector from the target toward the eye (camera.rs:248-251). */
export function back(c: Pick<OrbitCamera, "yaw" | "pitch">): V3 {
  const cp = Math.cos(c.pitch);
  return [-Math.sin(c.yaw) * cp, -Math.cos(c.yaw) * cp, Math.sin(c.pitch)];
}

/** Screen right and up in world space. */
export function axes(c: Pick<OrbitCamera, "yaw" | "pitch">): { right: V3; up: V3; back: V3 } {
  const b = back(c);
  const right: V3 = [Math.cos(c.yaw), -Math.sin(c.yaw), 0];
  return { right, up: cross(b, right), back: b };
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

/** Yaw and pitch that look from direction `d` (the camera's back vector) toward the target. */
export function lookFrom(d: V3, keepYaw?: number): { yaw: number; pitch: number } {
  const b = norm(d);
  const pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, Math.asin(Math.max(-1, Math.min(1, b[2])))));
  // Straight up or down: keep the nearest quarter-turn yaw (navigation.rs:557-572).
  if (Math.abs(b[2]) > 0.999) return { yaw: Math.round((keepYaw ?? 0) / (Math.PI / 2)) * (Math.PI / 2), pitch };
  return { yaw: Math.atan2(-b[0], -b[1]), pitch };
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

/** Turntable orbit at ORBIT_RAD_PER_PX. */
export function orbit(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  return { ...c, yaw: c.yaw - dx * ORBIT_RAD_PER_PX, pitch: Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, c.pitch + dy * ORBIT_RAD_PER_PX)) };
}

/** The orbit of a mouse drag in the viewport: as `orbit`, with the left-right turn the other way than upstream's
 *  (owner, 2026-12-14). The arrow keys and a trackpad's Shift+swipe keep `orbit`'s direction. */
export function mouseOrbit(c: OrbitCamera, dx: number, dy: number): OrbitCamera {
  return orbit(c, -dx, dy);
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

/** Animation duration: 0.5 s, up to 1 s for turns past a quarter turn (camera.rs:165-173). */
export function animationSeconds(from: OrbitCamera, to: OrbitCamera): number {
  const turn = Math.acos(Math.max(-1, Math.min(1, dot(back(from), back(to)))));
  return 0.5 * Math.max(1, Math.min(2, turn / (Math.PI / 2)));
}

/** The signed turn from yaw `a` to yaw `b` the short way round. */
function shortTurn(a: number, b: number): number {
  let dy = (b - a) % (2 * Math.PI);
  if (dy > Math.PI) dy -= 2 * Math.PI;
  if (dy < -Math.PI) dy += 2 * Math.PI;
  return dy;
}

/** Linear interpolation with smoothstep easing; yaw takes the short way round (camera.rs:417-439), or turns by `sweep`
 *  when given (an animation whose end moved on while it ran keeps the direction it set out in). */
export function interpolate(a: OrbitCamera, b: OrbitCamera, t: number, sweep = shortTurn(a.yaw, b.yaw)): OrbitCamera {
  const s = t * t * (3 - 2 * t);
  const dy = sweep;
  return {
    target: add(a.target, sub(b.target, a.target), s),
    yaw: a.yaw + dy * s,
    pitch: a.pitch + (b.pitch - a.pitch) * s,
    distance: a.distance + (b.distance - a.distance) * s,
    perspective: b.perspective,
    ...(b.fov === undefined ? {} : { fov: b.fov }),
  };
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
    this.anim = { ...this.anim, to: this.projection(to), sweep: this.anim.sweep + (to.yaw - this.anim.to.yaw) };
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
