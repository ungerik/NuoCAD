// solid.move and solid.mirror: what their params mean as a rigid motion (or a reflection) of a body, how the motions of a
// body carry the names earlier steps gave its faces, and how a copy's faces, edges and corners are named.
//
// Ported from solidcraft at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/engine/src/cmd/features.rs (move_bodies, move_matrix_params, move_body_feature, mirror),
// crates/engine/src/frames.rs (split_move: a body moves in its own component's frame by the world's vectors),
// crates/doc/src/eval.rs (Move, Mirror, move_motion, copied_thread, copy_body_name) and crates/doc/src/naming.rs (a moved
// body keeps its names, a copy's are its own): behaviour, not the Rust.
//
// - A move turns about `axis` through `origin` by `angle`, then goes along `translate`: vectors and points of the world,
//   in mm and degrees. Left out, the axis is the Z axis and the pivot the origin of the body's own component.
// - A body placed by its component moves in that component's frame. The placement is the one it had when the step was
//   made (`decided.frames`), so moving the component later carries the moved body along with it.

import { MAX_ID_CHARS, type EntityRef } from "../log/document.js";
import type { Topology, Vec3 } from "../kernel/types.js";
import { applyDir, applyPoint, columnMajorProblem, determinant, IDENTITY_MAT, invertRigid, isPlacement, MAX_PLACEMENT_MM, MAX_ROTATION_TOLERANCE, mulMat, orthogonalityError, orthonormalised, readMat, reflectionMat, rotationMat, ROTATION_TOLERANCE, translationMat, type Mat34 } from "../geom/placement.js";
import { isEdgeRef } from "./edgeRefs.js";
import { planeRefOf } from "./constructplane.js";
import { parseRevolveAxis, REVOLVES } from "./revolve.js";
import { roleParts } from "./roles.js";
import { parseFaceRef, resolveFrame } from "./sketchplane.js";
import type { ThreadInfo } from "./hole.js";

/** The commands of this file: each changes the bodies it names in place, or makes a copy of one. */
export const MOTION_COMMANDS: ReadonlySet<string> = new Set(["solid.move", "solid.mirror"]);

/** Whether a step moves or joins the bodies it names where they are (they keep their identity), rather than making a new
 *  body beside them: a move without `copy`, a mirror with `combine`. */
export function changesInPlace(command: string, p: Readonly<Record<string, unknown>>): boolean {
  return command === "solid.move" ? p["copy"] !== true : command === "solid.mirror" && p["combine"] === true;
}

/** Whether a step makes a body of its own by copying one (the other half of changesInPlace). */
export function copiesBody(command: string, p: Readonly<Record<string, unknown>>): boolean {
  return MOTION_COMMANDS.has(command) && !changesInPlace(command, p);
}

// The motions of a body.

/** An in-place move of a body, in its component's coordinates; `order`, its place in the log (Ctx.bodyHistory). */
export interface BodyMotion {
  readonly order: number;
  readonly step: string;
  readonly m: Mat34;
}

/** What carries geometry read off a body after `seen` of its motions to where it stands before log place `before`: null
 *  when nothing moved it in between. */
export function motionSince(motions: readonly BodyMotion[] | undefined, seen: number, before = Infinity): Mat34 | null {
  let m: Mat34 | null = null;
  for (const x of motions?.slice(seen) ?? []) if (x.order < before) m = m ? mulMat(x.m, m) : x.m;
  return m;
}

/** A topology where `m` (a rigid placement, or a reflection) puts it: the same faces, edges and corners in the same order
 *  (the kernel's transform keeps the order), their points and normals moved. */
export function movedTopology(t: Topology, m: Mat34): Topology {
  return {
    faces: t.faces.map((f) => ({ ...f, center: applyPoint(m, f.center), normal: applyDir(m, f.normal) })),
    edges: t.edges.map((e) => ({ ...e, midpoint: applyPoint(m, e.midpoint) })),
    ...(t.vertices ? { vertices: t.vertices.map((v) => ({ ...v, point: applyPoint(m, v.point) })) } : {}),
  };
}

/** A topology with each role through `f`, that of a numbered one before its number (FaceInfo.of) and those merged into a
 *  face (FaceInfo.also) too. */
export function rolesThrough(t: Topology, f: (role: string) => string): Topology {
  const through = <T extends { readonly role: string; readonly of?: string }>(x: T): T => ({ ...x, role: f(x.role), ...(x.of !== undefined ? { of: f(x.of) } : {}) });
  return { faces: t.faces.map((x) => ({ ...through(x), ...(x.also ? { also: x.also.map(f) } : {}) })), edges: t.edges.map(through), ...(t.vertices ? { vertices: t.vertices.map(through) } : {}) };
}

/** A topology as a step hands it on that takes a body over whole (a move, a copy): what an earlier step numbered it from
 *  (FaceInfo.of) is not this step's. */
export function handedOn(t: Topology): Topology {
  return { ...t, faces: t.faces.map(({ of: _, ...f }) => f) };
}

/** A topology with each face's name, alone and in the names of its edges and corners, through `name`. */
function renamedTopology(t: Topology, name: (part: string) => string): Topology {
  const all = (role: string) => roleParts(role).map(name).join("|");
  return rolesThrough(t, all);
}

/** A copy's names, the copy made by `step`: a name of the body's own stays (`top`: it is `{step: <the copy's>, role: "top"}`
 *  now), one that already holds the step it came from is given the copy's in front (`<step>:<maker>:top`), so a boolean
 *  of the copy with its source never finds two faces of one name. `all`: every name is (a mirror image joined to its own
 *  body). `qualified`: whether a name holds its step (replay.ts). */
export function copiedNames(t: Topology, step: string, qualified: (role: string) => boolean, all = false): Topology {
  return renamedTopology(handedOn(t), (r) => (all || qualified(r) ? `${step}:${r}` : r));
}

/** A cosmetic thread carried with its bore by `m`; a reflection turns its hand (upstream copied_thread). */
export function movedThread(t: ThreadInfo, m: Mat34): ThreadInfo {
  return { ...t, axis_point: applyPoint(m, t.axis_point), axis: applyDir(m, t.axis), ...(determinant(m) < 0 ? { hand: t.hand === "right" ? "left" as const : "right" as const } : {}) };
}

/** Whether two threads mark the same wall the same way (upstream dedup_threads): on one body, of one size and hand,
 *  at one place. Which step listed each does not count. */
export function sameThread(a: ThreadInfo, b: ThreadInfo): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= 1e-8;
  const at = (x: Vec3, y: Vec3) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) <= 1e-8;
  return a.maker === b.maker && a.designation === b.designation && a.series === b.series && a.class === b.class && a.hand === b.hand && a.starts === b.starts && a.modeled === b.modeled
    && near(a.major_diameter, b.major_diameter) && near(a.pitch, b.pitch) && near(a.start, b.start) && near(a.end, b.end)
    && at(a.axis_point, b.axis_point) && at(a.axis, b.axis);
}

/** A body's name for a copy (upstream unique_body_name): `base`, else `base (2)`, `base (3)`…; a base too long to take the
 *  number is cut short, as a name longer than MAX_ID_CHARS makes a log no file can hold. */
export function uniqueBodyName(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let k = 2; ; k++) {
    const name = suffixedName(base, ` (${k})`);
    if (!taken(name)) return name;
  }
}

/** The name of a pasted copy of body `name` (upstream copy_name, crates/doc/src/names.rs): the name and the next free
 *  number, `Cube (2)`, `Cube (3)`; after a name that ends in brackets without a space, `Cube (2)(2)`. */
export function copyName(name: string, taken: (name: string) => boolean): string {
  const base = name.trim(), gap = base.endsWith(")") ? "" : " ";
  for (let k = 2; ; k++) {
    const next = suffixedName(base, `${gap}(${k})`);
    if (!taken(next)) return next;
  }
}

/** `base` with `suffix` after it, `base` cut short where the two are longer than MAX_ID_CHARS. */
export function suffixedName(base: string, suffix: string): string {
  let kept = base.slice(0, MAX_ID_CHARS - suffix.length);
  // Never half of a character stored as two units.
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
  return kept + suffix;
}

// solid.move's params.

/** What a move turns about, picked on the model (`about`): a straight or circular edge, or a cylinder, cone or torus face. */
export type MoveAbout = { readonly kind: "edge" | "face"; readonly ref: EntityRef };

/** A move's `about`, or null when it is no edge or face reference. */
export function parseMoveAbout(v: unknown): MoveAbout | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1) return null;
  if (keys[0] === "edge" && isEdgeRef(o["edge"])) return { kind: "edge", ref: o["edge"] };
  const f = keys[0] === "face" ? parseFaceRef(o["face"]) : null;
  return f ? { kind: "face", ref: f } : null;
}

/** The faces and edges of the model a move, a mirror, a circular pattern or one along edges names, with the pointer to each. */
export function motionRefs(command: string, p: Readonly<Record<string, unknown>>): { key: "about" | "plane" | "axis" | "path_edges"; path: string; kind: "face" | "edge"; ref: EntityRef }[] {
  if (command === "solid.move") {
    const a = parseMoveAbout(p["about"]);
    return a ? [{ key: "about", path: `/about/${a.kind}`, kind: a.kind, ref: a.ref }] : [];
  }
  if (command === "solid.pattern.circular") {
    const a = parseRevolveAxis(p["axis"]);
    return a?.kind === "edge" || a?.kind === "face" ? [{ key: "axis", path: `/axis/${a.kind}`, kind: a.kind, ref: a.ref }] : [];
  }
  if (command === "solid.pattern.path") return (Array.isArray(p["path_edges"]) ? p["path_edges"] : []).flatMap((ref: unknown, i) => (isEdgeRef(ref) ? [{ key: "path_edges" as const, path: `/path_edges/${i}`, kind: "edge" as const, ref }] : []));
  const plane = command === "solid.mirror" ? parseMirrorPlane(p["plane"]) : null;
  return plane && "face" in plane ? [{ key: "plane", path: "/plane/face", kind: "face", ref: plane.face }] : [];
}

/** The construction axis or plane a revolve or a circular pattern turns about or a mirror reflects in, by its step (a
 *  call may give its name for the step), or null. */
export function bodyDatum(command: string, p: Readonly<Record<string, unknown>>): { readonly key: "axis" | "plane"; readonly ref: EntityRef } | null {
  if (command === "solid.mirror") {
    const plane = parseMirrorPlane(p["plane"]);
    return plane && "plane" in plane ? { key: "plane", ref: plane.plane } : null;
  }
  const axis = command === "solid.pattern.circular" || REVOLVES.has(command) ? parseRevolveAxis(p["axis"]) : null;
  return axis?.kind === "axis" ? { key: "axis", ref: axis.ref } : null;
}

/** `p` with the axis or plane `key` holds given as the construction step `step`. */
export const withBodyDatum = (p: Readonly<Record<string, unknown>>, key: "axis" | "plane", step: string): Record<string, unknown> => ({ ...p, [key]: key === "axis" ? { axis: step } : step });

const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const VEC = "[x, y, z] in mm, each a number or an expression";

/** Upstream's params of the two commands this port leaves out, refused by name (cadops.ts NOT_PORTED_KEYS; `TODOS.md` lists
 *  them). */
export const MOTION_LEFT_OUT: Readonly<Record<"solid.move" | "solid.mirror", Readonly<Record<string, string>>>> = {
  "solid.move": {
    occurrences: "absent: copying placements of whole components is not ported to solid.move; use occurrence.copy, or component.paste_new for an independent copy",
    carry: "absent: construction geometry that goes along with the bodies is not ported",
    leave: "absent: construction geometry that stays behind is not ported",
    body_name: "absent: name names the copy (upstream's name names the feature, which NuoCAD's steps do not carry)",
    body_names: "absent: copies of several bodies are named after them; copy one body at a time and give name",
  },
  "solid.mirror": {
    features: "absent: mirroring features is not ported; name the bodies to mirror in `bodies`",
    components: "absent: component.mirror mirrors components",
    placements: "absent: mirroring a body where one of several placements shows it is not ported; its component's first placement is read",
    body_name: "absent: name names the new body (upstream's name names the feature, which NuoCAD's steps do not carry)",
  },
};

/** What is wrong with a move's params (its bodies apart) by the checks that need no document: [pointer, expected, got].
 *  Expressions have been read by then (exprFields.ts). */
export function moveParamsError(p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  if (p["copy"] !== undefined && typeof p["copy"] !== "boolean") return ["/copy", "true or false", p["copy"]];
  const given = ["translate", "axis", "angle", "origin", "about"].filter((k) => p[k] !== undefined);
  if (p["matrix"] !== undefined) {
    if (given.length) return [`/${given[0]!}`, "absent with matrix: matrix cannot be combined with translate, axis, angle, origin or about", p[given[0]!]];
    if (p["tolerance"] !== undefined && !(typeof p["tolerance"] === "number" && p["tolerance"] > 0 && p["tolerance"] <= MAX_ROTATION_TOLERANCE)) return ["/tolerance", `a number above 0 and at most ${MAX_ROTATION_TOLERANCE}`, p["tolerance"]];
    const m = readMat(p["matrix"]);
    const columnMajor = m ? null : columnMajorProblem(p["matrix"], typeof p["tolerance"] === "number" ? p["tolerance"] : undefined);
    if (columnMajor) return ["/matrix", `a row-major matrix: this one ${columnMajor}`, p["matrix"]];
    if (!m) return ["/matrix", "12 numbers (a row-major 3×4, flat or as three rows) or 16 (a 4×4 ending [0, 0, 0, 1])", p["matrix"]];
    const tol = typeof p["tolerance"] === "number" ? p["tolerance"] : ROTATION_TOLERANCE;
    if (orthogonalityError(m) > tol || determinant(m) <= 0) return ["/matrix", `a rigid move: a rotation and a translation, with no scale, shear or mirror (solid.mirror mirrors), within tolerance ${tol}`, p["matrix"]];
    return isPlacement(orthonormalised(m)) ? null : ["/matrix", "a translation within 1e9 mm", p["matrix"]];
  }
  if (p["tolerance"] !== undefined) return ["/tolerance", "absent without matrix: tolerance requires matrix", p["tolerance"]];
  for (const k of ["translate", "origin"]) if (p[k] !== undefined && !(isVec(p[k]) && p[k].every((x) => Math.abs(x) <= 1e9))) return [`/${k}`, `${VEC}, within 1e9 mm`, p[k]];
  if (p["axis"] !== undefined) {
    if (!isVec(p["axis"])) return ["/axis", "a finite non-zero [x, y, z]", p["axis"]];
    if (!(Math.hypot(...p["axis"]) > 1e-12)) return ["/axis", "a non-zero [x, y, z]: axis must be non-zero", p["axis"]];
  }
  if (p["angle"] !== undefined && !(typeof p["angle"] === "number" && Number.isFinite(p["angle"]))) return ["/angle", "a number of degrees, or an expression", p["angle"]];
  if (p["about"] !== undefined) {
    if (!parseMoveAbout(p["about"])) return ["/about", "{edge: {step, role}} (a straight or circular edge) or {face: {step, role}} (a cylinder, cone or torus): what the move turns about", p["about"]];
    for (const k of ["axis", "angle"]) if (p[k] === undefined) return [`/${k}`, "a value: `about` needs `axis` (which way round the turn goes) and `angle`", p[k]];
    if (p["origin"] !== undefined) return ["/origin", "absent with about: the edge or face is where the turn's axis runs", p["origin"]];
  }
  for (const k of ["axis", "origin"]) if (p[k] !== undefined && p["angle"] === undefined) return ["/angle", `degrees: \`${k}\` says what the move turns about`, undefined];
  if (!given.length && p["copy"] !== true) return ["/translate", "how to move: translate, angle (with axis and origin or about), or matrix", undefined];
  return null;
}

/**
 * A move's motion in the coordinates of a body's component, which stands at `frame` in the world (null: at the identity):
 * the world's motion seen from there. `line`: the axis `about` names, in the component's coordinates, turned to run
 * the way `axis` does.
 */
export function moveMotion(p: Readonly<Record<string, unknown>>, frame: Mat34 | null, line?: { readonly origin: Vec3; readonly dir: Vec3 }): Mat34 {
  const back = frame ? invertRigid(frame) : IDENTITY_MAT;
  if (p["matrix"] !== undefined) {
    const m = orthonormalised(readMat(p["matrix"])!);
    return frame ? mulMat(back, mulMat(m, frame)) : m;
  }
  const t = isVec(p["translate"]) ? applyDir(back, p["translate"]) : ([0, 0, 0] as Vec3);
  const axis = isVec(p["axis"]) ? applyDir(back, p["axis"]) : ([0, 0, 1] as Vec3);
  const origin = isVec(p["origin"]) ? applyPoint(back, p["origin"]) : ([0, 0, 0] as Vec3);
  // Whole turns off first: the angle in radians of a great many of them is too coarse for a rotation.
  const angle = typeof p["angle"] === "number" ? p["angle"] % 360 : 0;
  let turn: Mat34 = IDENTITY_MAT;
  if (angle !== 0) {
    if (line) {
      const along = line.dir[0] * axis[0] + line.dir[1] * axis[1] + line.dir[2] * axis[2];
      turn = turnedBy(along < 0 ? [-line.dir[0], -line.dir[1], -line.dir[2]] : line.dir, angle, line.origin);
    } else turn = turnedBy(axis, angle, origin);
  }
  return mulMat(translationMat(t), turn);
}

/** A turn of `degrees` about the line through `origin` along `axis`; a whole number of quarter turns about a coordinate
 *  axis is exact, so a part turned by 90° keeps faces square to the axes. */
export function turnedBy(axis: Vec3, degrees: number, origin: Vec3): Mat34 {
  const m = rotationMat(axis, (degrees * Math.PI) / 180, origin);
  if (!m) throw new RangeError("axis must be non-zero");
  if (degrees % 90 !== 0 || axis.filter((x) => x !== 0).length !== 1) return m;
  const r = m.map((v, i) => (i % 4 === 3 ? 0 : Math.round(v) + 0));
  const o = applyDir(r, origin);
  return r.map((v, i) => (i % 4 === 3 ? origin[(i - 3) / 4]! - o[(i - 3) / 4]! : v));
}

// solid.mirror's params.

/** The plane a mirror reflects in: a point and a normal in the step's component, a flat face of the model or a
 *  construction plane. */
export type MirrorPlane = { readonly origin: Vec3; readonly normal: Vec3 } | { readonly face: EntityRef } | { readonly plane: EntityRef };

/** A mirror's `plane`: XY, XZ or YZ, `{origin, normal}`, `{origin, x_dir, y_dir}` as a sketch's plane, `{face: {step,
 *  role}}`, or a construction plane's step id (or, in a call, its name); null for anything else. */
export function parseMirrorPlane(v: unknown): MirrorPlane | null {
  const named = planeRefOf(v);
  if (named) return { plane: named };
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort().join(",");
    if (keys === "face") {
      const f = parseFaceRef(o["face"]);
      return f ? { face: f } : null;
    }
    if (keys === "normal,origin" || keys === "normal") {
      const origin = o["origin"] ?? [0, 0, 0];
      return isVec(origin) && isVec(o["normal"]) && Math.hypot(...o["normal"]) > 1e-12 ? { origin: [...origin], normal: [...o["normal"]] } : null;
    }
    if (Object.keys(o).some((k) => k !== "origin" && k !== "x_dir" && k !== "y_dir")) return null;
  }
  const f = resolveFrame(v);
  return f ? { origin: f.origin, normal: f.normal } : null;
}

/** What is wrong with a mirror's params (its bodies apart) by the checks that need no document. */
export function mirrorParamsError(p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  if (p["combine"] !== undefined && typeof p["combine"] !== "boolean") return ["/combine", "true (each image is joined to its own body) or false (each is a body of its own)", p["combine"]];
  const plane = parseMirrorPlane(p["plane"]);
  if (!plane) return ["/plane", "the plane to mirror in: XY, XZ, YZ, {origin, normal}, {origin, x_dir, y_dir}, {face: {step, role}} (a flat face) or a construction plane by its step id or name", p["plane"]];
  if ("origin" in plane && plane.origin.some((x) => Math.abs(x) > MAX_PLACEMENT_MM)) return ["/plane", "a plane whose origin is within 1e9 mm", p["plane"]];
  return null;
}

/** The reflection in `plane`, its point and normal carried by `into` (the plane's coordinates seen from the body's). */
export function mirrorMotion(plane: { readonly origin: Vec3; readonly normal: Vec3 }, into: Mat34 | null): Mat34 {
  const m = reflectionMat(into ? applyPoint(into, plane.origin) : plane.origin, into ? applyDir(into, plane.normal) : plane.normal);
  if (!m) throw new RangeError("the mirror plane has no normal");
  return m;
}
