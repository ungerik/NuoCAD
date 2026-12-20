// A picture's projection without three.js (docs/plans/2026-12-18-agent-views.md, V4): where a world point lands in a
// picture of an orbit camera, and the ray through a pixel, as the viewport's three.js camera (ui/viewport/view.ts
// frame) has them: orthographic with half-height 0.4 × distance, or perspective of the camera's field of view, Z up.
// The tab and the headless renderer both pick and label through it, so their answers agree.

import { axes, eye, fovOf, halfHeight, type OrbitCamera } from "../ui/viewport/camera.js";
import type { Vec3 } from "../kernel/types.js";

/** A ray in the world: `dir` is a unit vector. */
export interface Ray {
  readonly origin: Vec3;
  readonly dir: Vec3;
}

/** A picture's projection, in pixels from its top left. */
export interface Screen {
  readonly width: number;
  readonly height: number;
  /** Where `p` lands, or null at or behind a perspective eye. */
  readonly toPixel: (p: Vec3) => { x: number; y: number } | null;
  /** How far in front of the eye `p` lies, along the line of sight (mm). */
  readonly depth: (p: Vec3) => number;
  /** The ray through a pixel: from the eye's plane (parallel) or the eye (perspective). */
  readonly rayAt: (x: number, y: number) => Ray;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The projection of a picture `width` × `height` drawn from `c`. */
export function screenFor(c: OrbitCamera, width: number, height: number): Screen {
  const { right, up, back } = axes(c);
  const e = eye(c);
  const aspect = width / Math.max(1, height);
  const fov = fovOf(c);
  const hh = halfHeight(c);
  const t = Math.tan(fov / 2);
  const rel = (p: Vec3): Vec3 => [p[0] - e[0], p[1] - e[1], p[2] - e[2]];
  return {
    width,
    height,
    toPixel(p) {
      const q = rel(p);
      const xr = dot(q, right), yu = dot(q, up), zb = dot(q, back);
      let nx: number, ny: number;
      if (fov > 0) {
        if (zb >= -1e-12) return null;
        nx = xr / (-zb * t * aspect);
        ny = yu / (-zb * t);
      } else {
        nx = xr / (hh * aspect);
        ny = yu / hh;
      }
      return { x: ((nx + 1) / 2) * width, y: ((1 - ny) / 2) * height };
    },
    depth: (p) => -dot(rel(p), back),
    rayAt(x, y) {
      const nx = (x / width) * 2 - 1, ny = 1 - (y / height) * 2;
      if (fov > 0) {
        const d: Vec3 = [right[0] * nx * t * aspect + up[0] * ny * t - back[0], right[1] * nx * t * aspect + up[1] * ny * t - back[1], right[2] * nx * t * aspect + up[2] * ny * t - back[2]];
        const n = Math.hypot(d[0], d[1], d[2]);
        return { origin: e, dir: [d[0] / n, d[1] / n, d[2] / n] };
      }
      const sx = nx * hh * aspect, sy = ny * hh;
      return { origin: [e[0] + right[0] * sx + up[0] * sy, e[1] + right[1] * sx + up[1] * sy, e[2] + right[2] * sx + up[2] * sy], dir: [-back[0], -back[1], -back[2]] };
    },
  };
}
