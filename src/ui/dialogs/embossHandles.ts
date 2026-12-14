// The Emboss dialog's handles on the canvas: where they stand and what a drag of each writes into the dialog. The view
// (EmbossHandles.tsx) draws them and feeds them the pointer.
//
// The move marker and the turn ring are ported from ui-egui place_gizmo/emboss.rs and the shared machinery of
// place_gizmo.rs at solidcraft 0d753a90 (#20386). The marker stands where the build puts the middle of the box round the
// picked profiles, moved by Offset X and Offset Y (`Onto`): in the sketch itself with no Target Face, on a flat Target
// Face along the sketch's normal, or round a cylinder wall Target Face as far round it as the sketch has the point across
// the axis (`unrolled`). A drag puts that middle under the pointer: on the Target Face when one is picked (anywhere on its
// wall), else on any face of the model, taken to the sketch along its normal; with nothing there that can take the
// profiles the marker stays. The ring lies on the face about the marker; its grip points the way the profiles' x runs there, and
// turning it sets Angle. The offsets snap to a round step of the view (snapStep) and the Angle to 5°, unless Alt or
// Ctrl/Cmd is held. A field a handle has not moved by half a step keeps what is typed in it; a value brought to zero
// empties its field, which leaves it out of the command. While either handle drags, the box round the profiles is
// outlined where it is built.
//
// A Target Face on a curved face other than a cylinder shows no handles, as upstream shows none for the faces it does not
// place on. NuoCAD records a face by its role, not the point it was picked at: a wall all the way round is laid on the
// side facing the sketch, as the build lays it.
//
// Not ported: the `placement_handles` preference (upstream's handles are off by default; NuoCAD's are on, the owner's request), the
// ring's compass ticks and its axis tint, its edge-on fallback (projected_rotation_angle: seen edge-on the ring takes no
// turn), the eased transitions, and the value box yielding to the handles (yield_box).
//
// The depth arrow is NuoCAD's own: upstream's Emboss has none. It is the Extrude arrow (extrudeArrow.ts) at
// EMBOSS_ARROW_SCALE: it stands on the marker's place, along the Target Face's outward normal (the sketch's normal with
// no face; out of a wall at the marker) for Emboss and into the body for Deboss, drawn 10 times as long as the depth (at least the Extrude arrow's
// 40 px), so a drag moves the depth at a tenth of the pointer's rate, snaps it to a tenth of snapStep, and keeps the tip
// under the pointer. Dragged back past the face the depth would turn negative: as Extrude's distance turns negative and
// extrudes the other way, the arrow turns Emboss into Deboss (and back) and keeps the depth positive.

import type { DisplayTessellation } from "../../kernel/types";
import type { SketchView } from "../../ops/cadops";
import type { BodyView } from "../../runtime/protocol";
import { pickKey } from "../../sketch/profiles";
import { formatLength, parseAngle, parseLength } from "../sketch/snap";
import type { Dialog } from "../store";
import { add, cross, dot, norm, sub, type V3 } from "../viewport/camera";
import { project, rayAt } from "../viewport/view";
import { dragTo, formatDragLength, roundHalfAway, type ArrowGeometry } from "./extrudeArrow";

export type EmbossDialog = Extract<Dialog, { kind: "emboss" }>;
type Vec2 = readonly [number, number];
type Px = { x: number; y: number };

/** The Angle's step without a modifier, degrees (emboss.rs STEP_DEG). */
export const STEP_DEG = 5;
/** While Alt or Ctrl frees a drag, a move smaller than this share of a step is the pointer standing still, and so is a
 *  turn smaller than STILL_DEG degrees (emboss.rs STILL, STILL_DEG). */
const STILL = 1e-3;
const STILL_DEG = 0.005;
/** How far either side of the middle a direction is followed between the sketch and the model, mm (emboss.rs NUDGE). */
const NUDGE = 1e-3;
/** A sketch runs along a wall's axis to this share of a unit, and touches the wall within this share of its radius
 *  (emboss.rs ALONG, TOUCHES); a point of the model is on the wall within ON_WALL of its radius (emboss.rs ON_WALL). */
const ALONG = 1e-6;
const TOUCHES = 1e-3;
const ON_WALL = 0.02;
/** The depth arrow is drawn this many times as long as the depth, and drags it at a tenth of Extrude's rate. */
export const EMBOSS_ARROW_SCALE = 10;
/** The ring's radius on screen, px (look.rs RING_PX). */
export const RING_PX = 65;
/** Reach of the marker and of the ring's grip about their centres, px (place_gizmo.rs REACH). */
export const HANDLE_REACH = 18;

/** Where the build puts a point of the sketch (emboss.rs Onto), and so where the handles stand. */
export type Onto =
  /** No Target Face: the profiles are built where the sketch has them. */
  | { readonly kind: "sketch" }
  /** A flat Target Face, face `face` of `body`, through `point` facing out along `normal`: onto it along the sketch's
   *  normal. */
  | { readonly kind: "flat"; readonly body: string; readonly face: number; readonly point: V3; readonly normal: V3 }
  /** A Target Face on a cylinder of `radius` about `axis` through `origin`, face `face` of `body`, the material inside it
   *  (`convex`) or outside (a bore): the profiles are laid round its wall. `pick`, a point of a face that is not all the
   *  way round, says which side of the axis; `unrolled` is the wall as the sketch is laid round it (embossPicked sets it). */
  | { readonly kind: "wall"; readonly body: string; readonly face: number; readonly origin: V3; readonly axis: V3; readonly radius: number; readonly convex: boolean; readonly pick: V3 | null; readonly unrolled: Unrolled | null };

/** A wall unrolled as the build lays a sketch round it (emboss.rs Onto::Wall's unrolled): `origin` on the axis, `x` round
 *  the wall from the line the profiles are counted from, `y` along the axis, `n` out of the wall at that line. */
export interface Unrolled {
  readonly origin: V3;
  readonly x: V3;
  readonly y: V3;
  readonly n: V3;
}

/** What the handles place: the picked profiles in their sketch, as the dialog stands (emboss.rs Picked). */
export interface EmbossPicked {
  readonly frame: SketchView["frame"];
  /** The bounds of the picked profiles' outlines in the sketch. */
  readonly lo: Vec2;
  readonly hi: Vec2;
  /** Where the offsets put the middle of the box round the profiles, which Angle turns them about. */
  readonly middle: Vec2;
  /** Offset X and Offset Y, mm. */
  readonly shift: Vec2;
  /** Angle, degrees. */
  readonly angle: number;
  readonly onto: Onto;
}

/** A field's value as the command reads it; 0 while it is empty or does not read (emboss.rs read). */
function read(text: string, parse: (t: string) => number | null): number {
  const v = parse(text);
  return v !== null && Number.isFinite(v) ? v : 0;
}

/** The plane of face `index` of a display mesh, through one of its points and facing out along its normals; null for a
 *  face whose normals differ, a curved one. */
export function facePlane(mesh: DisplayTessellation, index: number): { point: V3; normal: V3 } | null {
  const f = mesh.faces[index];
  if (!f || f.count < 3) return null;
  const at = (a: ArrayLike<number>, i: number): V3 => [a[3 * i]!, a[3 * i + 1]!, a[3 * i + 2]!];
  const first = mesh.indices[f.start]!;
  const normal = norm(at(mesh.normals, first));
  for (let k = f.start + 1; k < f.start + f.count; k++) {
    if (dot(norm(at(mesh.normals, mesh.indices[k]!)), normal) < 1 - 1e-5) return null;
  }
  return { point: at(mesh.positions, first), normal };
}

/** Where the build puts the profiles for the dialog's Target Face: in the sketch with none, on its plane when it is
 *  flat, round its wall on a cylinder; null for another curved face or one no drawn body has, which take no handles. */
export function embossOnto(d: Pick<EmbossDialog, "face">, bodies: readonly BodyView[], meshes: ReadonlyMap<string, DisplayTessellation>): Onto | null {
  if (!d.face) return { kind: "sketch" };
  const want = d.face.ref;
  for (const b of bodies) {
    const k = b.faces.findIndex((x) => x.ref?.step === want.step && x.ref.role === want.role);
    const mesh = k < 0 ? undefined : meshes.get(b.meshId);
    if (!mesh) continue;
    const wall = b.faces[k]!.wall;
    if (wall) {
      const first = mesh.faces[k] && mesh.faces[k]!.count ? mesh.indices[mesh.faces[k]!.start]! : -1;
      const pick: V3 | null = wall.fullTurn || first < 0 ? null : [mesh.positions[3 * first]!, mesh.positions[3 * first + 1]!, mesh.positions[3 * first + 2]!];
      return { kind: "wall", body: b.name, face: k, origin: wall.origin, axis: wall.axis, radius: wall.radius, convex: wall.convex, pick, unrolled: null };
    }
    const plane = facePlane(mesh, k);
    return plane ? { kind: "flat", body: b.name, face: k, ...plane } : null;
  }
  return null;
}

/** The profiles the dialog has picked in `sk`, with its offsets, angle and Target Face (emboss.rs picked). Null while
 *  nothing is picked and for a Target Face without handles. */
export function embossPicked(d: EmbossDialog, sk: SketchView | null, onto: Onto | null): EmbossPicked | null {
  if (!sk || !onto) return null;
  const picked = new Set(d.profiles.map(pickKey));
  let lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  for (const r of sk.profiles) {
    if (!picked.has(pickKey(r.pick))) continue;
    for (const [x, y] of r.outer) {
      lo = [Math.min(lo[0], x), Math.min(lo[1], y)];
      hi = [Math.max(hi[0], x), Math.max(hi[1], y)];
    }
  }
  if (!(lo[0] <= hi[0] && lo[1] <= hi[1])) return null;
  const shift: Vec2 = [read(d.offsetX, parseLength), read(d.offsetY, parseLength)];
  const middle: Vec2 = [(lo[0] + hi[0]) / 2 + shift[0], (lo[1] + hi[1]) / 2 + shift[1]];
  let placed = onto;
  if (onto.kind === "wall") {
    const u = unrolled(sk.frame, onto.origin, onto.axis, onto.radius, onto.pick);
    if (!u) return null;
    placed = { ...onto, unrolled: u };
  }
  return { frame: sk.frame, lo, hi, middle, shift, angle: read(d.angle, parseAngle), onto: placed };
}

/**
 * The wall of the cylinder of radius `radius` about `axis` through `origin`, unrolled as the build lays a sketch on
 * `frame` round it (emboss.rs unrolled): from the line of the wall square to the way the sketch reads round it, which
 * is its x unless that runs more along the axis than its y, on the side of `pick` (a point of the Target Face; none for a
 * face all the way round, which is laid on the side facing the sketch). A sketch that touches the wall on that side is
 * wrapped from the same line. Null for a sketch square to the axis, which no line of the wall faces, and for one that
 * touches the wall on the other side from `pick`.
 */
export function unrolled(frame: SketchView["frame"], origin: V3, axis: V3, radius: number, pick: V3 | null): Unrolled | null {
  const a = norm(axis);
  if (Math.hypot(...cross(a, frame.normal)) < 1e-9) return null;
  const along: Vec2 = [dot(a, frame.xDir), dot(a, frame.yDir)];
  const reading = Math.abs(along[0]) > Math.abs(along[1]) ? frame.yDir : frame.xDir;
  const facing = cross(reading, a);
  if (Math.hypot(...facing) < 1e-9) return null;
  const fn = norm(facing);
  const touch = dot(sub(frame.origin, origin), fn);
  const side = pick ? dot(sub(pick, origin), fn) : touch;
  const touches = Math.abs(dot(a, frame.normal)) < ALONG && Math.abs(Math.abs(touch) - radius) < TOUCHES * radius;
  if (touches && touch < 0 !== side < 0) return null;
  const out: V3 = side < 0 ? [-fn[0], -fn[1], -fn[2]] : fn;
  const x = norm(cross(a, out));
  return { origin, x, y: a, n: cross(x, a) };
}

/** Where the sketch point `at` is built, and the way the surface faces there (out from the axis, on a wall), which the
 *  ring lies across (emboss.rs land). Null for a flat face the sketch stands square to. */
export function land(p: EmbossPicked, at: Vec2): { at: V3; n: V3 } | null {
  const f = p.frame;
  const from = add(add(f.origin, f.xDir, at[0]), f.yDir, at[1]);
  if (p.onto.kind === "sketch") return { at: from, n: f.normal };
  if (p.onto.kind === "wall") {
    const u = p.onto.unrolled;
    if (!u) return null;
    const d = sub(from, u.origin);
    const t = dot(d, u.x) / p.onto.radius;
    const out = add([u.n[0] * Math.cos(t), u.n[1] * Math.cos(t), u.n[2] * Math.cos(t)], u.x, Math.sin(t));
    return { at: add(add(u.origin, u.y, dot(d, u.y)), out, p.onto.radius), n: out };
  }
  const den = dot(f.normal, p.onto.normal);
  if (Math.abs(den) < 1e-9) return null;
  return { at: add(from, f.normal, dot(sub(p.onto.point, from), p.onto.normal) / den), n: p.onto.normal };
}

/** The sketch point that is built at `on`, a point of the model: land the other way round (emboss.rs lift). On a wall,
 *  as far across the axis as `on` is round it, at its own height; null where the sketch stands square to the wall. */
export function lift(p: EmbossPicked, on: V3): Vec2 | null {
  const f = p.frame;
  if (p.onto.kind === "wall") {
    const u = p.onto.unrolled;
    if (!u) return null;
    const round = nearer(angleOf(sub(on, u.origin), u.y) - angleOf(u.n, u.y));
    const across = add(add(u.origin, u.x, round * p.onto.radius), u.y, dot(sub(on, u.origin), u.y));
    const den = dot(u.n, f.normal);
    if (Math.abs(den) < 1e-12) return null;
    on = add(across, u.n, dot(sub(f.origin, across), f.normal) / den);
  }
  const d = sub(on, f.origin);
  return [dot(d, f.xDir), dot(d, f.yDir)];
}

/** `at` moved a whole turn round the wall onto the turn `near` is on (emboss.rs on_the_turn_of): a turn apart, two points
 *  of the sketch are built at one place. `at` itself off a wall, and where `near` is over a turn and a half from it. */
export function onTheTurnOf(p: EmbossPicked, at: Vec2, near: Vec2): Vec2 {
  if (p.onto.kind !== "wall" || !p.onto.unrolled) return at;
  const u = p.onto.unrolled, f = p.frame;
  const length = 2 * Math.PI * p.onto.radius;
  // A turn as the sketch has it: that far across the axis, read back as lift reads.
  const den = dot(u.n, f.normal);
  if (Math.abs(den) < 1e-12) return at;
  const far = add(f.origin, u.x, length);
  const turn = sub(add(far, u.n, dot(sub(f.origin, far), f.normal) / den), f.origin);
  const across = (q: Vec2) => dot(sub(add(add(f.origin, f.xDir, q[0]), f.yDir, q[1]), u.origin), u.x);
  const turns = Math.round((across(near) - across(at)) / length);
  return Math.abs(turns) <= 1 ? [at[0] + dot(turn, f.xDir) * turns, at[1] + dot(turn, f.yDir) * turns] : at;
}

/** The marker's place: where the middle of the profiles is built, and the way the face faces there (emboss.rs places). */
export function markerPlace(p: EmbossPicked): { at: V3; n: V3 } | null {
  return land(p, p.middle);
}

/**
 * The length a drag came to (mm) as a field writes it (emboss.rs write_length): on the round step `step` (snapStep at
 * the view's zoom), or as it is while `free`; a field the drag has not left by half a step (a hair of it while free)
 * keeps its text, a typed value included, since the profiles have not moved that way; zero empties the field.
 */
export function writeLength(field: string, mm: number, step: number, free: boolean): string {
  if (Math.abs(read(field, parseLength) - mm) < step * (free ? STILL : 0.5)) return field;
  const v = free ? mm : roundHalfAway(mm / step) * step;
  if (Math.abs(v) < 1e-9) return "";
  return free ? formatLength(v) : formatDragLength(v, step);
}

/**
 * Offset X and Offset Y that put the middle of the profiles at `hit`, the point of the model under the pointer (emboss.rs
 * move_to): on the Target Face when one is picked, else on any face, taken to the sketch along its normal. Null when the
 * hit cannot take the profiles (another face than the Target Face, or nothing).
 */
export function moveTo(p: EmbossPicked, d: Pick<EmbossDialog, "offsetX" | "offsetY">, hit: { body: string; index: number; point: V3 } | null, step: number, free: boolean): { offsetX: string; offsetY: string } | null {
  if (!hit) return null;
  if (p.onto.kind === "flat" && (hit.body !== p.onto.body || hit.index !== p.onto.face)) return null;
  if (p.onto.kind === "wall") {
    // Anywhere on the Target Face's wall, which can be several faces between its seams.
    const u = p.onto.unrolled;
    if (!u || hit.body !== p.onto.body) return null;
    const d3 = sub(hit.point, u.origin);
    if (Math.abs(Math.hypot(dot(d3, u.x), dot(d3, u.n)) - p.onto.radius) >= ON_WALL * p.onto.radius) return null;
  }
  const lifted = lift(p, hit.point);
  if (!lifted) return null;
  // The offsets count from where the sketch has the middle, and stay on the turn round a wall they are on.
  const to = onTheTurnOf(p, [lifted[0] - (p.middle[0] - p.shift[0]), lifted[1] - (p.middle[1] - p.shift[1])], p.shift);
  return { offsetX: writeLength(d.offsetX, to[0], step, free), offsetY: writeLength(d.offsetY, to[1], step, free) };
}

/** The corners of the box round the profiles, turned `angle` degrees about its middle and moved by `shift`, in the
 *  sketch (doc emboss_box): as the build places the profiles. */
export function boxCorners(lo: Vec2, hi: Vec2, shift: Vec2, angle: number): Vec2[] {
  const m = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] as const;
  const a = (angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return ([lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]] as Vec2[]).map(([x, y]) => {
    const u = x - m[0], v = y - m[1];
    return [m[0] + c * u - s * v + shift[0], m[1] + s * u + c * v + shift[1]] as const;
  });
}

/** The box round the profiles where it is built (emboss.rs footprint): each corner on the model as the marker is. */
export function footprint(p: EmbossPicked): V3[] {
  const out: V3[] = [];
  for (const c of boxCorners(p.lo, p.hi, p.shift, p.angle)) {
    const on = land(p, c);
    if (!on) return [];
    out.push(on.at);
  }
  return out;
}

// ---- the turn ring (place_gizmo.rs axes, dir_at, angle_of, stepped; emboss.rs angle, set) --------------------------------

/** In-plane axes about `n`: any unit vector square to it, and the one that completes them (place_gizmo.rs axes). */
export function ringAxes(n: V3): { x: V3; y: V3 } {
  const a: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = norm(cross(a, n));
  return { x, y: cross(n, x) };
}

/** The direction in the face at `angle` (radians) about `n` from ringAxes' x. */
export function dirAt(n: V3, angle: number): V3 {
  const { x, y } = ringAxes(n);
  return add([x[0] * Math.cos(angle), x[1] * Math.cos(angle), x[2] * Math.cos(angle)], y, Math.sin(angle));
}

/** The angle of `v` about `n` from ringAxes' x, radians. */
export function angleOf(v: V3, n: V3): number {
  const { x, y } = ringAxes(n);
  return Math.atan2(dot(v, y), dot(v, x));
}

/** `deg` rounded to `step` degrees unless `free` (place_gizmo.rs stepped; Rust rounds a half away from zero). */
export function stepped(deg: number, step: number, free: boolean): number {
  return free ? deg : roundHalfAway(deg / step) * step;
}

/** An angle taken the nearer way round: within a half turn of none (emboss.rs nearer). */
export function nearer(turn: number): number {
  const t = (turn + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
}

/** Where the grip stands: the angle about `n` of the way the profiles' x runs on the model (emboss.rs angle, run). */
export function gripAngle(p: EmbossPicked, n: V3): number {
  const a = (p.angle * Math.PI) / 180;
  const x: Vec2 = [Math.cos(a) * NUDGE, Math.sin(a) * NUDGE];
  const ahead = land(p, [p.middle[0] + x[0], p.middle[1] + x[1]]), behind = land(p, [p.middle[0] - x[0], p.middle[1] - x[1]]);
  return ahead && behind ? angleOf(sub(ahead.at, behind.at), n) : 0;
}

/**
 * The Angle field once the grip points at `raw` about `n` (emboss.rs set): that way on the model is read back in the
 * sketch, whose x Angle counts from. The turn goes the nearer way round, in 5° steps unless `free`; a grip not turned
 * half a step from where the profiles run (a hair of a degree while free) leaves the Angle as it is typed. The Angle is
 * written in degrees to 0.01 without its whole turns, and none empties the field.
 */
export function turnTo(p: EmbossPicked, angleField: string, n: V3, raw: number, free: boolean): string {
  const place = land(p, p.middle);
  if (!place) return angleField;
  const from = lift(p, place.at), ahead = lift(p, add(place.at, dirAt(n, raw), NUDGE));
  if (!from || !ahead) return angleField;
  const turn = nearer(Math.atan2(ahead[1] - from[1], ahead[0] - from[0]) - (p.angle * Math.PI) / 180);
  if (Math.abs(turn) < ((free ? STILL_DEG : STEP_DEG / 2) * Math.PI) / 180) return angleField;
  const turned = (p.angle % 360) + (turn * 180) / Math.PI;
  const degrees = roundHalfAway((stepped(turned, STEP_DEG, free) % 360) * 100) / 100;
  return degrees === 0 ? "" : `${degrees} deg`;
}

/** The readout beside the grip while it turns: the Angle as its field holds it, in degrees (emboss.rs readout). */
export function readout(angleField: string): number {
  return read(angleField, parseAngle);
}

// ---- the ring on screen, at the live camera (viewport/view.ts) ------------------------------------------------------------

/** The world radius of a circle about `base` across `n` that is RING_PX on screen along the face direction the view
 *  foreshortens least (place_gizmo.rs ring_radius); null when the face is too small to see. */
export function ringRadius(base: V3, n: V3): number | null {
  const { x, y } = ringAxes(n);
  const o = project(base), px = project(add(base, x)), py = project(add(base, y));
  const a = [px.x - o.x, px.y - o.y] as const, b = [py.x - o.x, py.y - o.y] as const;
  const p = a[0] * a[0] + a[1] * a[1], q = b[0] * b[0] + b[1] * b[1], r = a[0] * b[0] + a[1] * b[1];
  const perMm = Math.sqrt((p + q + Math.sqrt((p - q) ** 2 + 4 * r * r)) / 2);
  return perMm > 1e-6 ? RING_PX / perMm : null;
}

/** A point of the ring about `base` across `n` of world radius `radius`, on screen, by its angle about `n` and its
 *  offsets from the circle in screen px, outwards and along the tangent (place_gizmo.rs ring_point), so the grip lies on
 *  the face like the ring and foreshortens with it. */
export function ringPoint(base: V3, n: V3, radius: number, a: number, outPx = 0, alongPx = 0): Px {
  const { x, y } = ringAxes(n);
  const perPx = radius / RING_PX;
  const rd = add([x[0] * Math.cos(a), x[1] * Math.cos(a), x[2] * Math.cos(a)], y, Math.sin(a));
  const td = add([y[0] * Math.cos(a), y[1] * Math.cos(a), y[2] * Math.cos(a)], x, -Math.sin(a));
  return project(add(add(base, rd, radius + outPx * perPx), td, alongPx * perPx));
}

/** The angle about `n` of the pointer at `p` on the ring about `base`: where the view ray meets the ring's plane; null
 *  with the plane seen nearly edge-on, where a pixel moves the point by far (place_gizmo.rs on_plane). */
export function pointerRingAngle(base: V3, n: V3, p: Px): number | null {
  const ray = rayAt(p.x, p.y);
  const dir: V3 = [ray.direction.x, ray.direction.y, ray.direction.z], origin: V3 = [ray.origin.x, ray.origin.y, ray.origin.z];
  const den = dot(dir, n);
  if (Math.abs(den) < 0.05) return null;
  const q = add(origin, dir, dot(sub(base, origin), n) / den);
  const a = angleOf(sub(q, base), n);
  return Number.isFinite(a) ? a : null;
}

// ---- the depth arrow (NuoCAD's own) ---------------------------------------------------------------------------------------

/** The depth arrow: on the marker's place, along the Target Face's outward normal there (the sketch's normal with no face;
 *  out from the axis on a wall) for Emboss and against it for Deboss, drawn EMBOSS_ARROW_SCALE times the depth. Null
 *  where the marker has no place. */
export function embossArrow(p: EmbossPicked, d: Pick<EmbossDialog, "depth" | "mode">): ArrowGeometry | null {
  const place = land(p, p.middle);
  const out = outward(p);
  if (!place || !out) return null;
  const sign = d.mode === "deboss" ? -1 : 1;
  return { base: place.at, n: [out[0] * sign, out[1] * sign, out[2] * sign], length: parseLength(d.depth), symmetric: false, scale: EMBOSS_ARROW_SCALE };
}

/** Out of the material where the marker stands: the Target Face's outward normal (the sketch's normal with no face; on a
 *  wall away from the axis, towards it in a bore). Null where the marker has no place. */
export function outward(p: EmbossPicked): V3 | null {
  const place = land(p, p.middle);
  if (!place) return null;
  return p.onto.kind === "wall" && !p.onto.convex ? [-place.n[0], -place.n[1], -place.n[2]] : place.n;
}

/** Emboss and Deboss swapped. */
export function flipped(mode: EmbossDialog["mode"]): EmbossDialog["mode"] {
  return mode === "emboss" ? "deboss" : "emboss";
}

/**
 * The Depth and Type a drag of the depth arrow writes with the pointer at `p` (null when looking straight along it):
 * `press` is the arrow and the Type at the press, `gap` what the press kept (pressGap). The depth moves at a tenth of the
 * pointer's rate on a tenth of the zoom's step (dragTo at EMBOSS_ARROW_SCALE); dragged back past the face it would turn
 * negative, so the Type flips, as Extrude's direction does past its plane, and the depth stays positive.
 */
export function depthDragTo(press: { geom: ArrowGeometry; mode: EmbossDialog["mode"] }, gap: number, p: Px, free: boolean): { depth: string; mode: EmbossDialog["mode"] } | null {
  const text = dragTo(press.geom, gap, p, free);
  if (text === null) return null;
  return text.startsWith("-") ? { depth: text.slice(1), mode: flipped(press.mode) } : { depth: text, mode: press.mode };
}
