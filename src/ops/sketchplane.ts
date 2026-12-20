// A sketch's plane: the named and explicit ones (NAMED_FRAMES, resolveFrame), and a planar face of a body (upstream's sketch on a face,
// crates/engine/src/cmd/sketch_face.rs capture_impl), and turned over (`flip`, upstream PlaneRef::Flipped and flip_param),
// with Redefine Sketch Plane's rule that keeps a sketch facing the way it did (crates/engine/src/cmd/browser.rs
// keep_facing, #12705). Plane geometry only: replay finds the face (replay.ts sketchPlane), cadops.ts the redefine.

import type { Frame, Vec3 } from "../kernel/types.js";
import { isRefPath, type EntityRef } from "../log/document.js";
import { cross, dot, unit } from "../geom/vec3.js";

/** A sketch.create plane that names a face: `{face: {step, role}}` (or `{step, index}`), with an optional `path` beside
 *  it (facePlanePath); null for any other plane. */
export function parseFacePlane(plane: unknown): EntityRef | null {
  if (plane === null || typeof plane !== "object" || Array.isArray(plane) || !("face" in plane)) return null;
  const keys = Object.keys(plane);
  if (keys.some((k) => k !== "face" && k !== "path")) return null;
  if ("path" in plane && !isRefPath((plane as { path?: unknown }).path)) return null;
  return parseFaceRef((plane as { face?: unknown }).face);
}

/** The placement a face plane names (upstream's `{face, body?, index?, path?}`, FaceAnchor.path): occurrence ids from the
 *  design down to the placement of the face's component the sketch is attached at; undefined (its first placement)
 *  without one, or for a plane that names no face. */
export function facePlanePath(plane: unknown): readonly string[] | undefined {
  if (!parseFacePlane(plane)) return undefined;
  const path = (plane as { path?: unknown }).path;
  return isRefPath(path) ? path : undefined;
}

/** A face reference `{step, role}` (or `{step, index}`), as a sketch's face plane and an emboss's `face` take it; null for
 *  any other value. */
export function parseFaceRef(f: unknown): EntityRef | null {
  if (f === null || typeof f !== "object" || Array.isArray(f)) return null;
  const o = f as Record<string, unknown>;
  if (typeof o["step"] !== "string" || !o["step"] || Object.keys(o).some((k) => k !== "step" && k !== "role" && k !== "index")) return null;
  if (o["role"] !== undefined) return typeof o["role"] === "string" && o["role"] && o["index"] === undefined ? { step: o["step"], role: o["role"] } : null;
  return Number.isInteger(o["index"]) && (o["index"] as number) >= 0 ? { step: o["step"], index: o["index"] as number } : null;
}

/**
 * The frame of a flat face (upstream sketch_face.rs: `Plane::from_normal(normal * on_plane.dot(normal), normal)`): its
 * origin where the world origin lands on the face's plane, its normal out of the material, its x axis world X on a
 * horizontal face and the horizontal direction Z × n on any other (upstream PlaneGeom::from_normal).
 */
export function faceFrame(onPlane: Vec3, n: Vec3): Frame {
  const normal = unit(n);
  const d = dot(onPlane, normal);
  const cand: Vec3 = Math.abs(normal[2]) > 0.9 ? [1, 0, 0] : cross([0, 0, 1], normal);
  const k = dot(cand, normal);
  const xDir = unit([cand[0] - normal[0] * k, cand[1] - normal[1] * k, cand[2] - normal[2] * k]);
  const yDir = cross(normal, xDir);
  const clean = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-15 ? 0 : x)) as unknown as Vec3;
  return { origin: clean([normal[0] * d, normal[1] * d, normal[2] * d]), xDir: clean(xDir), yDir: clean(yDir), normal: clean(normal) };
}

/** Upstream Plane::flipped: the same plane seen from its other side, a half turn about the sketch x axis (y reversed), or
 *  about its y axis (x reversed) when `aboutY`. Still right-handed. */
export function flipFrame(f: Frame, aboutY: boolean): Frame {
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return aboutY ? { ...f, xDir: neg(f.xDir), normal: neg(f.normal) } : { ...f, yDir: neg(f.yDir), normal: neg(f.normal) };
}

/** Upstream flip_param: `true` turns about y (x reversed) when the plane's y axis climbs (points up, +z), else about x
 *  (y reversed); `"x"` and `"y"` name the axis, false or absent does not flip. Returns the axis (`"x"`, `"y"`) or null. */
export function flipAxis(flip: unknown, plane: Frame): "x" | "y" | null {
  if (flip === undefined || flip === null || flip === false) return null;
  if (flip === "x" || flip === "X") return "x";
  if (flip === "y" || flip === "Y") return "y";
  if (flip === true) return plane.yDir[2] > 1e-9 ? "y" : "x";
  throw new RangeError("`flip` must be true, false, \"x\" or \"y\"");
}

/** Upstream keep_facing (#12705): a new plane whose normal points against the sketch's present one is turned over, about
 *  the axis that keeps more of the sketch's orientation (a half turn about x reverses y, about y reverses x); null when the
 *  new plane already faces the sketch's way. */
export function keepFacing(now: Frame, next: Frame): "x" | "y" | null {
  if (dot(now.normal, next.normal) >= -1e-9) return null;
  return dot(next.yDir, now.yDir) > dot(next.xDir, now.xDir) ? "y" : "x";
}

export const NAMED_FRAMES: Record<string, Frame> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};

/** A named plane, or `{origin?, x_dir, y_dir}` with non-zero perpendicular axes (normalised here); null otherwise. */
export function resolveFrame(plane: unknown): Frame | null {
  if (typeof plane === "string") return Object.hasOwn(NAMED_FRAMES, plane) ? NAMED_FRAMES[plane]! : null;
  if (typeof plane === "object" && plane !== null) {
    const o = plane as Record<string, unknown>;
    const origin = o["origin"] === undefined ? ([0, 0, 0] as Vec3) : asVec3(o["origin"]);
    const x = asVec3(o["x_dir"]), y = asVec3(o["y_dir"]);
    if (!origin || !x || !y) return null;
    const lx = Math.hypot(...x), ly = Math.hypot(...y);
    // An axis whose length overflows would normalise to zero and slip past the checks below.
    if (!(lx > 1e-9) || !(ly > 1e-9) || !Number.isFinite(lx) || !Number.isFinite(ly)) return null;
    const xDir: Vec3 = [x[0] / lx, x[1] / lx, x[2] / lx], yDir: Vec3 = [y[0] / ly, y[1] / ly, y[2] / ly];
    // Parallel axes are the extreme case of non-perpendicular ones.
    if (Math.abs(xDir[0] * yDir[0] + xDir[1] * yDir[1] + xDir[2] * yDir[2]) > 1e-6) return null;
    const normal: Vec3 = [xDir[1] * yDir[2] - xDir[2] * yDir[1], xDir[2] * yDir[0] - xDir[0] * yDir[2], xDir[0] * yDir[1] - xDir[1] * yDir[0]];
    return { origin, xDir, yDir, normal };
  }
  return null;
}

function asVec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null;
}
