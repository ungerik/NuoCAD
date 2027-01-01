// What a call of the joint commands points at: a placement by its name or path, and the place on it that a joint stands on.

import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../../geom/placement.js";
import type { Vec3 } from "../../geom/types.js";
import { ROOT_COMPONENT } from "../../log/document.js";
import { withContext } from "../agent/host.js";
import { lookAt, type Target } from "../agent/looked.js";
import { badParams, type ErrorBase } from "../errors.js";
import { componentNameOf, occurrenceName, pathWorld, resolveOccurrence } from "../occurrences.js";
import { NAMED_FRAMES } from "../sketchplane.js";
import { atOf, frameMat, seatOf, xOf, zOf, type JointScene } from "./model.js";

export type Missed = { readonly error: ErrorBase };
/** A placement as a call names it: by id or name where it stands in one place, else by its path; "root": the design. */
export type PlaceGiven = string | readonly string[];
export interface FrameGiven { readonly origin?: Vec3; readonly z: Vec3; readonly x?: Vec3 }
export interface SideGiven {
  readonly occurrence?: PlaceGiven;
  readonly on?: Target;
  readonly frame?: FrameGiven;
}

export function placeOf(s: JointScene, id: string, given: PlaceGiven, pointer: string): { readonly path: readonly string[]; readonly world: Mat34 } | Missed {
  const { state } = s.doc, no = (expected: string): Missed => ({ error: badParams(id, pointer, expected, given) });
  if (given === ROOT_COMPONENT || (typeof given !== "string" && !given.length)) return { path: [], world: IDENTITY_MAT };
  if (typeof given !== "string") {
    const last = state.occurrences.get(given.at(-1)!), at = last ? pathWorld(state.occurrences, last.component, given) : { error: `no occurrence ${given.at(-1)}` };
    return "error" in at ? no(`a placement, occurrence ids from the design down: ${at.error}`) : { path: [...given], world: at.world };
  }
  const r = resolveOccurrence(state.occurrences, (c) => componentNameOf(state, c), given);
  if ("error" in r) return { error: withContext(no(`a placement, by its id, its name ("Bracket:2") or its path of ids: ${r.error}`).error, { candidates: [...state.occurrences.values()].slice(0, 50).map((o) => ({ occurrence: o.id, name: occurrenceName(componentNameOf(state, o.component), o.number) })) }) };
  const all = (s.places.get(state.occurrences.get(r.id)!.component) ?? []).filter((i) => i.path.at(-1) === r.id);
  if (!all.length) return no("a placement that stands somewhere: what it is in is placed nowhere");
  return all.length === 1 ? all[0]! : { error: withContext(no(`the path of one placement: what it is in stands in ${all.length} places`).error, { candidates: all.map((i) => i.path) }) };
}

/** One side of a joint where it is now. `frame`, `was`: in the coordinates of the part that `path` leads to. */
export interface SideFound {
  readonly path: readonly string[];
  readonly world: Mat34;
  /** The frame of what the side names; absent: the side says only which part. `faces`: it has a side to face with. */
  readonly seat?: { readonly frame: Mat34; readonly directed: boolean; readonly faces: boolean };
  readonly ref?: Record<string, unknown>;
  readonly maker?: string;
}

const AXES: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const starts = (path: readonly string[], head: readonly string[]) => head.every((x, k) => path[k] === x);

export function sideOf(s: JointScene, id: string, given: SideGiven, pointer: string): SideFound | Missed {
  const { doc, world } = s, no = (at: string, expected: string, got: unknown): Missed => ({ error: badParams(id, `${pointer}${at}`, expected, got) });
  const part = given.occurrence === undefined ? null : placeOf(s, id, given.occurrence, `${pointer}/occurrence`);
  if (part && "error" in part) return part;
  if (given.on === undefined) {
    if (!part) return no("", "a part: `occurrence`, or `on` with something that stands on one", given);
    if (!given.frame) return part;
    const back = invertRigid(part.world), f = given.frame;
    if (!(Math.hypot(...f.z) > 1e-9)) return no("/frame/z", "a direction that is not zero", f.z);
    return { ...part, seat: { frame: frameMat(applyPoint(back, f.origin ?? [0, 0, 0]), applyDir(back, f.z), f.x && applyDir(back, f.x)), directed: true, faces: false } };
  }
  if (given.frame) return no("/frame", "one of `on` and `frame`", given.frame);
  const on = given.on;
  if (("body" in on && !("face" in on) && !("edge" in on) && !("step" in on)) || "occurrence" in on) return no("/on", "a place on the part: a face, an edge, a sketch, a plane, an axis or a point", on);
  // The planes and axes of a component's own origin never move in it: the frame is theirs for good.
  const plane = "plane" in on ? NAMED_FRAMES[on.plane.toUpperCase()] : undefined, axis = "axis" in on ? AXES[on.axis.toUpperCase()] : undefined;
  if (plane || axis) {
    const own = ("path" in on && on.path) || null, at = own ? placeOf(s, id, own, `${pointer}/on/path`) : (part ?? { path: [], world: IDENTITY_MAT });
    if ("error" in at) return at;
    return { ...at, seat: { frame: plane ? frameMat(plane.origin, plane.normal, plane.xDir) : frameMat([0, 0, 0], axis!), directed: true, faces: plane !== undefined } };
  }
  const tries: Target[] = [on];
  if (part) {
    // Said of a part, a name is looked for on that part, where several have it.
    if ("step" in on && on.body === undefined) tries.unshift(...[...world.bodies.values()].filter((b) => starts(b.path, part.path)).map((b) => ({ ...on, body: b.name })));
    else if (!("step" in on) && !("body" in on) && on.path === undefined && part.path.length) tries.unshift({ ...on, path: [...part.path] });
  }
  let at = lookAt(doc, world, id, tries[0]!, `${pointer}/on`);
  for (const t of tries.slice(1)) if ("error" in at) at = lookAt(doc, world, id, t, `${pointer}/on`);
  if ("error" in at) return at;
  if ("face" in at.ref || "edge" in at.ref) return no("/on", `something a name leads to, which an edit keeps: ${at.label} has none. Give a \`frame\` in its place, which stays where it is on the part`, on);
  const body = at.body === undefined ? undefined : world.bodies.get(at.body)!, ref = at.ref as { sketch?: string; plane?: string; axis?: string; point?: string; path?: string[] };
  const component = body ? body.component : ref.sketch !== undefined ? doc.state.sketches.get(ref.sketch)!.component : ref.plane !== undefined ? doc.state.planes.get(ref.plane)!.component : ref.axis !== undefined ? doc.state.axes.get(ref.axis)!.component : doc.state.points.get(ref.point!)!.component;
  const path = body ? body.path : (ref.path ?? (component === ROOT_COMPONENT ? [] : s.places.get(component)?.[0]?.path));
  if (!path) return no("/on", `a place on a part that is placed: ${componentNameOf(doc.state, component)} is placed nowhere`, on);
  if (part && !starts(path, part.path)) return no("/on", `a place on ${typeof given.occurrence === "string" ? given.occurrence : JSON.stringify(given.occurrence)}: ${at.label} stands on another part`, on);
  const seat = seatOf(at), frame = seat ?? frameMat(applyPoint(invertRigid(at.world), at.at), [0, 0, 1]);
  const { body: _body, path: _path, ...bare } = at.ref as Record<string, unknown>;
  void _body, void _path;
  return { path, world: at.world, seat: { frame, directed: seat !== null, faces: at.way !== null && at.sided }, ref: bare, ...(body ? { maker: body.maker } : {}) };
}

/** The same side with its frame turned over, about its x. */
export const turnedOver = (m: Mat34): Mat34 => frameMat(atOf(m), zOf(m).map((v) => -v) as unknown as Vec3, xOf(m));
export const inWorld = (f: SideFound): Mat34 => mulMat(f.world, f.seat!.frame);
