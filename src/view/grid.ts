// The ground grid's lines (engine view.rs:191-202, ui-egui viewport.rs:750-792): on world XY, or on the open sketch's
// plane, spaced for the camera's half height and centred on the target's foot. The viewport draws them for the user's
// camera (ui/viewport/scene.tsx Grid); a picture without a browser draws them for the agent's (render.ts).

import type { Frame } from "../kernel/types.js";
import { back, gridStep, halfHeight, type OrbitCamera } from "./orbit.js";

const WORLD_XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

export interface GridLayout {
  readonly frame: Frame;
  readonly minor: number;
  readonly major: number;
  /** The centre, in the plane's coordinates: the target's foot snapped to the major step (view.rs:364-367). */
  readonly u0: number;
  readonly v0: number;
  /** Minor steps each side of the centre. */
  readonly n: number;
}

/** Where the grid lies for camera `c`, on `frame` (null: world XY). */
export function gridLayout(c: OrbitCamera, frame: Frame | null): GridLayout {
  const f = frame ?? WORLD_XY;
  const hh = halfHeight(c);
  const { minor, major } = gridStep(hh);
  const rel = [c.target[0] - f.origin[0], c.target[1] - f.origin[1], c.target[2] - f.origin[2]];
  const u0 = Math.round(dot(rel, f.xDir) / major) * major;
  const v0 = Math.round(dot(rel, f.yDir) / major) * major;
  const slant = Math.abs(dot(back(c), f.normal));
  const ext = Math.min(300 * minor, (Math.ceil((3 * hh) / major) * major) / Math.max(slant, 0.25));
  return { frame: f, minor, major, u0, v0, n: Math.ceil(ext / minor) };
}

/** The grid's minor and major lines as segment end points in world coordinates (x, y, z of each end in turn). */
export function gridSegments(g: GridLayout): { minor: number[]; major: number[] } {
  const { frame: f, minor: step, major: majorStep, u0, v0, n } = g;
  const minor: number[] = [], major: number[] = [];
  const P = (u: number, v: number) => {
    const o = f.origin, x = f.xDir, y = f.yDir;
    return [o[0] + u * x[0] + v * y[0], o[1] + u * x[1] + v * y[1], o[2] + u * x[2] + v * y[2]];
  };
  const isMajor = (k: number) => Math.abs(Math.round(k / majorStep) * majorStep - k) < step * 1e-3;
  for (let i = -n; i <= n; i++) {
    const u = u0 + i * step, v = v0 + i * step;
    (isMajor(u) ? major : minor).push(...P(u, v0 - n * step), ...P(u, v0 + n * step));
    (isMajor(v) ? major : minor).push(...P(u0 - n * step, v), ...P(u0 + n * step, v));
  }
  return { minor, major };
}
