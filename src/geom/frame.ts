// Points between a frame's plane coordinates and the world.

import type { Frame, Vec2, Vec3 } from "./types.js";

/** The root coordinate frame (origin at [0,0,0], standard right-handed axes). */
export const IDENTITY_FRAME: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };

/** A point of a frame's plane in the world. */
export function toWorld(f: Frame, p: Vec2): Vec3 {
  return [f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0], f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1], f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2]];
}

/** A 3D point in a frame's coordinates, expressed in the world. */
export function framePoint(f: Frame, p: Vec3): Vec3 {
  return [
    f.origin[0] + p[0] * f.xDir[0] + p[1] * f.yDir[0] + p[2] * f.normal[0],
    f.origin[1] + p[0] * f.xDir[1] + p[1] * f.yDir[1] + p[2] * f.normal[1],
    f.origin[2] + p[0] * f.xDir[2] + p[1] * f.yDir[2] + p[2] * f.normal[2],
  ];
}

/** A 3D direction vector in a frame's coordinates, expressed in the world. */
export function frameDir(f: Frame, v: Vec3): Vec3 {
  return [
    v[0] * f.xDir[0] + v[1] * f.yDir[0] + v[2] * f.normal[0],
    v[0] * f.xDir[1] + v[1] * f.yDir[1] + v[2] * f.normal[1],
    v[0] * f.xDir[2] + v[1] * f.yDir[2] + v[2] * f.normal[2],
  ];
}

/** `local` expressed in `parent`'s coordinate frame. */
export function composeFrame(parent: Frame, local: Frame): Frame {
  return {
    origin: framePoint(parent, local.origin),
    xDir: frameDir(parent, local.xDir),
    yDir: frameDir(parent, local.yDir),
    normal: frameDir(parent, local.normal),
  };
}

/** A world point in a frame's plane coordinates (projected onto the plane along its normal). */
export function toLocal(f: Frame, q: Vec3): Vec2 {
  const d: Vec3 = [q[0] - f.origin[0], q[1] - f.origin[1], q[2] - f.origin[2]];
  return [d[0] * f.xDir[0] + d[1] * f.xDir[1] + d[2] * f.xDir[2], d[0] * f.yDir[0] + d[1] * f.yDir[1] + d[2] * f.yDir[2]];
}

/** How far a world point is above a frame's plane, along its normal. */
export function heightAbove(f: Frame, q: Vec3): number {
  return (q[0] - f.origin[0]) * f.normal[0] + (q[1] - f.origin[1]) * f.normal[1] + (q[2] - f.origin[2]) * f.normal[2];
}

/** A world point in a frame's own coordinates (the inverse of framePoint, for an orthonormal frame). */
export function frameLocal(f: Frame, q: Vec3): Vec3 {
  const d: Vec3 = [q[0] - f.origin[0], q[1] - f.origin[1], q[2] - f.origin[2]];
  return [
    d[0] * f.xDir[0] + d[1] * f.xDir[1] + d[2] * f.xDir[2],
    d[0] * f.yDir[0] + d[1] * f.yDir[1] + d[2] * f.yDir[2],
    d[0] * f.normal[0] + d[1] * f.normal[1] + d[2] * f.normal[2],
  ];
}
