// The user's camera (ui-egui lib.rs's live camera): the orbit camera's maths (src/view/orbit.ts, shared with pictures
// drawn without a browser) and a small controller with listeners, so overlays (the axis compass) follow the camera
// without going through React state.

import { animationSeconds, DEFAULT_CAMERA, interpolate, shortTurn, type OrbitCamera } from "../../view/orbit";

export * from "../../view/orbit";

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
