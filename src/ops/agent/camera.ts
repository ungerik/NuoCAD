// A camera as the view commands for agents take and give it, in the view tools' terms (src/mcp/view.ts ViewCamera: mm and
// degrees, fov 0 or absent for parallel), and the camera that looks at something from a given side.

import type { Box } from "../../geom/box.js";
import type { Vec3 } from "../../geom/types.js";
import { add, scale } from "../../geom/vec3.js";
import { eyeAngles, fit, type OrbitCamera } from "../../view/orbit.js";
import { badParams, type ErrorBase } from "../errors.js";
import { number, object, optional, point3, union, type Infer } from "../schema.js";

const fov = optional(number("the perspective's vertical field of view in degrees, 0 (parallel, the default) to 170"));
export const anglesSchema = object({
  target: point3("the point looked at, mm"),
  yaw: number("degrees; 0 looks along +Y (the Front view)"),
  pitch: number("degrees above the XY plane; 90 looks down (the Top view)"),
  roll: optional(number("degrees the picture is turned about the line of sight")),
  distance: number("mm from the target, above 0; it also sets the scale of a parallel view, whose picture is 0.8 × distance high"),
  fov,
});
export const cameraOf = (what: string) => union(
  [anglesSchema, object({ eye: point3("the point looked from, mm"), target: point3("the point looked at, mm"), up: optional(point3("the direction that is up in the picture; default level")), fov })],
  "{target, yaw, pitch, distance, roll?, fov?} or {eye, target, up?, fov?}",
  what,
);
export type Angles = Infer<typeof anglesSchema>;
export type CameraGiven = Infer<ReturnType<typeof cameraOf>>;

const DEG = 180 / Math.PI;
const clean = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** The camera at `eye` that looks at `target` with `up` up in the picture. */
function looking(eye: Vec3, target: Vec3, up: Vec3 | null, lens: number | undefined): Angles | "eye" | "up" {
  const a = eyeAngles(eye, target, up);
  if ("refused" in a) return a.refused;
  const roll = clean(a.roll * DEG);
  return { target: target.map(clean) as unknown as Vec3, yaw: clean(a.yaw * DEG), pitch: clean(a.pitch * DEG), ...(roll ? { roll } : {}), distance: clean(a.distance), ...(lens ? { fov: lens } : {}) };
}

/** A camera a call gives, by its angles, or what is wrong with it. */
export function anglesOf(id: string, pointer: string, c: CameraGiven): { readonly camera: Angles } | { readonly error: ErrorBase } {
  const no = (at: string, expected: string, got: unknown) => ({ error: badParams(id, `${pointer}${at}`, expected, got) });
  if (c.fov !== undefined && !(c.fov >= 0 && c.fov < 170)) return no("/fov", "degrees, 0 (parallel) to 170", c.fov);
  if (!("eye" in c)) return c.distance > 0 ? { camera: c } : no("/distance", "a length above 0", c.distance);
  const camera = looking(c.eye, c.target, c.up ?? null, c.fov);
  return camera === "eye" ? no("/eye", "a point away from the target", c.eye) : camera === "up" ? no("/up", "a direction that is not zero and not along the line of sight", c.up) : { camera };
}

/** The directions of a camera in the world: from the target toward the eye, and up in the picture. */
export function directionsOf(c: Angles): { readonly back: Vec3; readonly up: Vec3 } {
  const y = c.yaw / DEG, p = c.pitch / DEG, r = (c.roll ?? 0) / DEG;
  const back: Vec3 = [-Math.sin(y) * Math.cos(p), -Math.cos(y) * Math.cos(p), Math.sin(p)];
  const right: Vec3 = [Math.cos(y), -Math.sin(y), 0], level: Vec3 = [Math.sin(y) * Math.sin(p), Math.cos(y) * Math.sin(p), Math.cos(p)];
  return { back, up: add(scale(level, Math.cos(r)), right, -Math.sin(r)) };
}

/** The camera that looks at `focus` from the side `back` points to. Its distance is given, or shows all of `box` in a
 *  picture of `aspect` with the focus in the middle. */
export function cameraAt(focus: Vec3, back: Vec3, up: Vec3, size: { readonly distance: number } | { readonly box: Box; readonly aspect: number }, lens: number | undefined): Angles {
  const at = (distance: number) => looking(add(focus, back, distance), focus, up, lens) as Angles;
  if ("distance" in size) return { ...at(size.distance), distance: size.distance };
  const unit = at(1), reach = focus.map((f, k) => Math.max(Math.abs(size.box.min[k]! - f), Math.abs(size.box.max[k]! - f)));
  const c: OrbitCamera = { target: focus, yaw: unit.yaw / DEG, pitch: unit.pitch / DEG, roll: (unit.roll ?? 0) / DEG, distance: 1, perspective: Boolean(lens), ...(lens ? { fov: lens / DEG } : {}) };
  const around = (s: number) => focus.map((f, k) => f + s * reach[k]!) as unknown as Vec3;
  return { ...unit, distance: clean(fit(c, around(-1), around(1), size.aspect).distance) };
}
