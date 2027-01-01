// Adapted from solidcraft crates/engine/src/cmd/sketch_spatial_move.rs and the spatial params of
// crates/engine/src/schema/sketch_modify.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md).
//
// sketch.move's world form (`spatial: {center?, rotation?, translate?}`, step W2 of docs/plans/2026-12-18-3d-sketches.md):
// turns about world X, then Y, then Z through `center`, then a shift. A motion that keeps the sketch plane runs the planar
// move (constraints, dimensions and profiles stay). Any other promotes the picked planar curves and points to 3D curves
// under their own ids (a copy mints `w`/`q` ids): a line keeps its two points, any other curve its exact shape (no fit
// points, so no 3D constraint holds it). The planar originals go with their constraints, which the reply lists as
// released; the sketch turns 3D. Picked 3D curves and drawn points move rigidly in the same step.

import type { Frame, Vec2, Vec3 } from "../geom/types.js";
import { heightAbove, toLocal, toWorld } from "../geom/frame.js";
import { cross, dot, len3 as norm, sub } from "../geom/vec3.js";
import { ellipseQuarters } from "./ellipse.js";
import { curvePoints, MODEL_RANGE_MM, ORIGIN, pointById, resolvePoint, type ConstraintKind, type SketchCurve, type SketchModel } from "./model.js";
import { splineCourse } from "./spline.js";
import { addDrawnArc, addDrawnWire, addMovedWire, blendsFollow, isPointWire, joinDrawnEnds, keepsPlace, mapWire, moveDrawnPoints, wireById, wiresOf, type SketchWire, type WireMoves } from "./wire.js";
import { refuseBlendInside } from "./wireBlend.js";
import type { Motion, WireExact } from "./wireGeom.js";

/** sketch.move's `spatial` object, read. */
export interface SpatialParams {
  readonly center: Vec3;
  readonly rotation: Vec3;
  readonly translate: Vec3;
}

/** A constraint a move let go of, named as upstream names its kind (Constraint::name). */
export interface Released {
  readonly id: string;
  readonly kind: string;
}

/** What a spatial move did (upstream MoveResult's spatial fields). */
export interface SpatialMoved {
  /** The 3D curves the step moved or made, then the planar shortcut's. */
  readonly curves: readonly string[];
  /** Planar curves and points that became 3D curves, or their copies' ids; none on the planar shortcut. */
  readonly promoted: readonly string[];
  readonly released: readonly Released[];
}

/** How the planar shortcut runs the planar move (sketchops.ts), and how planar curves and points are removed. */
export interface SpatialHooks {
  /** The sketch plane in the sketch's component's coordinates (wires are kept in those). */
  readonly plane: Frame;
  /** The world motion in the component's coordinates. */
  readonly motion: Motion;
  readonly planar: (params: Record<string, unknown>) => void;
  readonly remove: (ids: readonly string[]) => void;
  readonly fresh: (prefix: string) => string;
  /** Takes drawn 3D points to new places, with what is joined to them (wire.ts moveDrawnPoints, or the solver). */
  readonly moveDrawn: (moves: WireMoves) => void;
}

const LEGACY = ["translate", "angle", "center", "z"] as const;
const KEYS = ["center", "rotation", "translate"] as const;
/** How far (mm) the moved plane may leave its height and stay the plane (upstream sketch_modify TOL). */
const PLANE_TOL = 1e-7;
const RAD_TO_DEG = 180 / Math.PI;

/** Validates `spatial` on `sketch.move` params for both live execution and saved-file loading (cadops.ts). */
export function spatialParamsError(p: Record<string, unknown>): { path: string; expected: string; value: unknown } | null {
  if (!Object.hasOwn(p, "spatial")) return null;
  const s = p["spatial"];
  if (s === null || typeof s !== "object" || Array.isArray(s)) {
    return { path: "/spatial", expected: "an object { center?, rotation?, translate? }", value: s };
  }
  const mixed = LEGACY.find((k) => Object.hasOwn(p, k));
  if (mixed) {
    return { path: `/${mixed}`, expected: "absent when `spatial` is given (give world movement in `spatial`, without `translate`, `angle`, `center` or `z` at the top level)", value: p[mixed] };
  }
  const o = s as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!(KEYS as readonly string[]).includes(k)) {
      return { path: `/spatial/${k}`, expected: "one of `center`, `rotation`, `translate`", value: o[k] };
    }
  }
  for (const [k, kind] of [["center", "point"], ["rotation", "point"], ["translate", "move"]] as const) {
    if (!Object.hasOwn(o, k)) continue;
    const v = o[k];
    const ok = Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === "number" && Number.isFinite(c) && Math.abs(c) <= MODEL_RANGE_MM);
    if (!ok) return { path: `/spatial/${k}`, expected: `a ${kind} [x, y, z] of numbers within ±${MODEL_RANGE_MM}`, value: v };
  }
  return null;
}

/** Upstream SpatialMoveParams::read: null when `spatial` is absent (the planar form), else the world motion, refused when
 *  it is not an object, sits beside the planar form's keys, or has a key it does not know or a null. */
export function readSpatial(p: Record<string, unknown>): SpatialParams | null {
  if (!Object.hasOwn(p, "spatial")) return null;
  const err = spatialParamsError(p);
  if (err) throw new RangeError(`${err.path}: ${err.expected}`);
  const o = p["spatial"] as Record<string, unknown>;
  const read = (k: (typeof KEYS)[number]): Vec3 => {
    if (!Object.hasOwn(o, k)) return [0, 0, 0];
    const v = o[k] as [number, number, number];
    return [v[0], v[1], v[2]];
  };
  return { center: read("center"), rotation: read("rotation"), translate: read("translate") };
}

/** Upstream in_plane: the planar move (`offset` in sketch coordinates, `turn` in degrees about the sketch origin) the
 *  motion is on the sketch plane, or null when it takes the plane off itself (a half turn about a line in the plane
 *  flips the normal, so it leaves). */
export function inPlane(plane: Frame, f: Motion): { offset: Vec2; turn: number } | null {
  const o = plane.origin, n = plane.normal, x = plane.xDir, y = plane.yDir;
  const moved = sub(f.point(o), o);
  const still = (v: Vec3) => norm(sub(f.dir(v), v)) <= 1e-12;
  if (norm(moved) <= 1e-12 && still([1, 0, 0]) && still([0, 1, 0]) && still([0, 0, 1])) return { offset: [0, 0], turn: 0 };
  if (Math.abs(dot(moved, n)) >= PLANE_TOL) return null;
  if (norm(sub(f.dir(n), n)) > 1e-9) return null;
  const mx = f.dir(x);
  const turn = (Math.atan2(dot(cross(x, mx), n), dot(x, mx)) * 180) / Math.PI;
  return { offset: [dot(moved, x), dot(moved, y)], turn };
}

/** Upstream Constraint::name, as `released` lists a constraint's kind. */
function releasedKind(k: ConstraintKind): string {
  switch (k.kind) {
    case "coincident":
    case "point_on_curve": return "Coincident";
    case "horizontal":
    case "horizontal_points": return "Horizontal";
    case "vertical":
    case "vertical_points": return "Vertical";
    case "point_along": return "PointAlong";
    case "midpoint": return "MidPoint";
    case "parallel": return "Parallel";
    case "perpendicular": return "Perpendicular";
    case "collinear": return "Collinear";
    case "tangent": return "Tangent";
    case "smooth": return "Smooth";
    case "equal": return "Equal";
    case "concentric": return "Concentric";
    case "symmetric": return "Symmetry";
    case "fix": return "Fix";
    case "pattern_point":
    case "pattern_radius": return "Pattern";
    case "radius": return "RadialDimension";
    case "diameter": return "DiameterDimension";
    case "angle":
    case "line_angle": return "AngularDimension";
    default: return "LinearDimension";
  }
}

/** Upstream point_locked: a fixed or linked point, or one a Fix holds. */
function pointLocked(m: SketchModel, id: string): boolean {
  const q = m.points.find((x) => x.id === id);
  return !q || q.fixed || q.link !== undefined || m.constraints.some((c) => c.kind.kind === "fix" && c.kind.point === id);
}

/** A curve an offset or a pattern ties to others (upstream's `associated`). */
function associated(m: SketchModel, id: string): boolean {
  if ((m.offsets ?? []).some((o) => o.sources.some((s) => s.curve === id) || o.outputs.includes(id))) return true;
  return (m.patterns ?? []).some((x) => x.entities.includes(id) || x.instances.some((i) => i.curves.includes(id)));
}

const NO_EXACT = "the selected curve has no exact spatial representation";

/** A planar curve's exact pieces on the plane (upstream sketch_record_curve over exact_segs or segs), circle intervals in degrees. */
function exactOf(m: SketchModel, c: SketchCurve, on: (p: Vec2) => Vec3, plane: Frame): WireExact[] {
  const pos = (id: string) => pointById(m, id).pos;
  switch (c.type) {
    case "circle":
      return [{ type: "circle", origin: on(pos(c.center)), x: [...plane.xDir], y: [...plane.yDir], radius: c.r, interval: [0, 360] }];
    case "arc": {
      const ctr = pos(c.center), s = pos(c.start), e = pos(c.end);
      const r = Math.hypot(s[0] - ctr[0], s[1] - ctr[1]);
      const a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]) * RAD_TO_DEG;
      let sweep = Math.atan2(e[1] - ctr[1], e[0] - ctr[0]) * RAD_TO_DEG - a0;
      while (sweep <= 0) sweep += 360;
      if (!(r > 0)) throw new RangeError(NO_EXACT);
      return [{ type: "circle", origin: on(ctr), x: [...plane.xDir], y: [...plane.yDir], radius: r, interval: [a0, a0 + sweep] }];
    }
    case "spline": {
      let course: ReturnType<typeof splineCourse>;
      try {
        course = splineCourse(m, c);
      } catch {
        throw new RangeError(NO_EXACT);
      }
      return course.pieces.map((pts, i) => ({ type: "bezier", points: pts.map(on), ...(course.weights ? { weights: [...course.weights[i]!] } : {}) }));
    }
    case "ellipse": {
      const { pieces, weights } = ellipseQuarters(m, c);
      return pieces.map((pts, i) => ({ type: "bezier", points: pts.map(on), weights: [...weights[i]!] }));
    }
    case "line":
      return [];
  }
}

/** The picks of a spatial move, read (upstream Picks::read). */
interface Picks {
  /** Planar curves to promote, in pick order, as wires on the plane. */
  readonly promoted: SketchWire[];
  readonly curves: string[];
  readonly points: string[];
  readonly whole: string[];
  readonly subpoints: { wire: string; index: number }[];
}

function readPicks(m: SketchModel, ids: readonly string[], copy: boolean, plane: Frame): Picks {
  const on = (p: Vec2) => toWorld(plane, p);
  const picks: Picks = { promoted: [], curves: [], points: [], whole: [], subpoints: [] };
  const seen = new Set<string>();
  const planarPoints: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const c = m.curves.find((x) => x.id === id);
    if (c) {
      picks.curves.push(id);
      picks.promoted.push(promote(m, c, copy, plane, on));
      continue;
    }
    if (wireById(m, id)) {
      if (!copy && wireById(m, id)!.link !== undefined) throw new RangeError(`\`${id}\` follows what it was read from: break its link first (sketch.break_link), or copy it`);
      picks.whole.push(id);
      continue;
    }
    const at = id.indexOf("@");
    if (at > 0 && wireById(m, id.slice(0, at))) {
      if (copy) throw new RangeError("not supported yet: copying drawn 3D points");
      const w = wireById(m, id.slice(0, at))!;
      const raw = id.slice(at + 1);
      const index = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
      if (!(index < w.fit.length)) throw new RangeError(`\`${id}\`: no such drawn point`);
      keepsPlace(w, index);
      picks.subpoints.push({ wire: w.id, index });
      continue;
    }
    const q = resolvePoint(m, id);
    if (q !== null) {
      if (q === ORIGIN || (!copy && pointLocked(m, q))) throw new RangeError("the sketch origin and fixed or projected points cannot move");
      planarPoints.push(q);
      continue;
    }
    throw new RangeError(`unknown sketch entity \`${id}\``);
  }
  const carried = new Set(m.curves.filter((c) => picks.curves.includes(c.id)).flatMap(curvePoints));
  for (const q of [...new Set(planarPoints)].sort()) {
    if (carried.has(q)) continue;
    if (!copy && m.curves.some((c) => curvePoints(c).includes(q))) throw new RangeError("select a point's curves to move their endpoints in 3D");
    picks.points.push(q);
    picks.promoted.push({ id: q, pts: [], space: "component", fit: [on(pointById(m, q).pos)] });
  }
  return picks;
}

/** Upstream promote_curve: the planar curve as a wire on the plane, under its own id. */
function promote(m: SketchModel, c: SketchCurve, copy: boolean, plane: Frame, on: (p: Vec2) => Vec3): SketchWire {
  if (c.link !== undefined || associated(m, c.id) || c.construction) {
    throw new RangeError("3D Move/Copy needs ordinary unlinked curves: release links, offsets and patterns first");
  }
  if (!copy && curvePoints(c).some((q) => q !== ORIGIN && pointLocked(m, q))) throw new RangeError("fixed or projected geometry cannot move");
  if (c.type === "line") return { id: c.id, pts: [], space: "component", fit: [on(pointById(m, c.start).pos), on(pointById(m, c.end).pos)] };
  const exact = exactOf(m, c, on, plane);
  if (!exact.length) throw new RangeError(NO_EXACT);
  return { id: c.id, pts: [], space: "component", fit: [], exact };
}

/**
 * sketch.move with `spatial` (upstream spatial_move::run). `entities` names planar curves and points, 3D curves and
 * drawn points (`w1@0`); `copy` keeps the originals.
 */
export function spatialMove(m: SketchModel, p: Record<string, unknown>, hooks: SpatialHooks): SpatialMoved {
  const raw = p["entities"];
  const ids = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
  if (!ids || !ids.length || !ids.every((x) => typeof x === "string")) throw new RangeError("`entities` must list sketch curves or points");
  const names = ids as string[];
  const copy = p["copy"] === true;
  const f = hooks.motion;
  const shortcut = inPlane(hooks.plane, f);
  if (shortcut) {
    const drawn = (id: string) => wireById(m, id.includes("@") ? id.slice(0, id.indexOf("@")) : id) !== undefined;
    const planar = names.filter((id) => !drawn(id));
    const rest = names.filter(drawn);
    if (!planar.length && !rest.length) throw new RangeError("no sketch curves or points to move");
    const before = m.constraints.map((c) => [c.id, c.kind] as const);
    if (planar.length) {
      // The planar form's own bound (cadops sketch.move /translate): a world motion that stays in the plane moves no further.
      if (!shortcut.offset.every((c) => Math.abs(c) <= MODEL_RANGE_MM)) throw new RangeError(`\`spatial\` moves the sketch's curves ${shortcut.offset.map((c) => Math.round(c)).join(", ")} mm in its plane: a move within ±${MODEL_RANGE_MM} mm`);
      hooks.planar({ entities: planar, translate: shortcut.offset, angle: shortcut.turn, ...(copy ? { copy: true } : {}), ...(p["rotate_constraints"] !== undefined ? { rotate_constraints: p["rotate_constraints"] } : {}) });
    }
    const released = copy ? [] : releasedSince(m, before);
    const moved = rest.length ? applyPicks(m, readPicks(m, rest, copy, hooks.plane), copy, hooks) : null;
    if (rest.length) m.view = { ...m.view, three_d: true };
    return { curves: [...planar, ...(moved?.curves ?? [])], promoted: [], released };
  }
  const picks = readPicks(m, names, copy, hooks.plane);
  const out = applyPicks(m, picks, copy, hooks);
  m.view = { ...m.view, three_d: true };
  return out;
}

/** The constraints `before` held that the sketch no longer has, in id order. */
function releasedSince(m: SketchModel, before: readonly (readonly [string, ConstraintKind])[]): Released[] {
  const now = new Set(m.constraints.map((c) => c.id));
  return before.filter(([id]) => !now.has(id)).map(([id, kind]) => ({ id, kind: releasedKind(kind) })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Upstream Picks::apply. */
function applyPicks(m: SketchModel, picks: Picks, copy: boolean, hooks: SpatialHooks): SpatialMoved {
  const f = hooks.motion;
  const out: string[] = [];
  let released: Released[] = [];
  if (!copy) {
    // The drawn fit points of whole 3D curves and the drawn points picked move to where the motion takes them (ends
    // joined to them move along); 3D curves with exact pieces are carried whole.
    const whole = new Set(picks.whole);
    const moves: { wire: string; index: number; to: Vec3 }[] = [];
    for (const id of picks.whole) {
      const w = wireById(m, id)!;
      w.fit.forEach((q, index) => moves.push({ wire: id, index, to: f.point(q) }));
    }
    for (const sp of picks.subpoints) if (!whole.has(sp.wire)) refuseBlendInside(m, sp.wire, sp.index);
    for (const sp of picks.subpoints) if (!whole.has(sp.wire)) moves.push({ ...sp, to: f.point(wireById(m, sp.wire)!.fit[sp.index]!) });
    if (moves.length) hooks.moveDrawn(moves);
    m.wires = wiresOf(m).map((w) => (whole.has(w.id) && (w.fit.length === 0 || w.exact?.length) ? mapWire(w, f) : w));
    blendsFollow(m);
    const before = m.constraints.map((c) => [c.id, c.kind] as const);
    if (picks.curves.length || picks.points.length) hooks.remove([...picks.curves, ...picks.points]);
    released = releasedSince(m, before);
    out.push(...picks.whole);
    for (const sp of picks.subpoints) if (!out.includes(sp.wire)) out.push(sp.wire);
  }
  const promoted: string[] = [];
  const joined: string[] = [];
  const place = (w: SketchWire, became3d: boolean) => {
    const id = copy ? hooks.fresh(isPointWire(w) ? "q" : "w") : w.id;
    const placed = addMovedWire(m, mapWire({ ...w, id }, f));
    if (became3d) promoted.push(id);
    out.push(id);
    if (placed.fit.length) joined.push(id);
  };
  for (const w of picks.promoted) place(w, true);
  if (copy) for (const id of picks.whole) place(structuredClone(wireById(m, id)!), false);
  if (joined.length) joinDrawnEnds(m, hooks.fresh, joined);
  return { curves: out, promoted, released };
}

// ---- the planar form's `z` (upstream move_copy_in_plane and sketch_3d.rs lift) -------------------------------------

/** What the planar form moves in a 3D sketch, and how. */
export interface LiftHooks {
  /** The sketch plane in the component's coordinates. */
  readonly plane: Frame;
  /** The planar move or copy of the planar picks (sketchops.ts planarMove): the curves and lone points it moved, or
   *  their copies. Not called when the planar picks are none. */
  readonly planar: (entities: readonly string[]) => { curves: string[]; points: string[] };
  readonly remove: (ids: readonly string[]) => void;
  readonly fresh: (prefix: string) => string;
  /** Takes drawn 3D points to new places, with what is joined to them (wire.ts moveDrawnPoints, or the solver). */
  readonly moveDrawn: (moves: WireMoves) => void;
  /** The planar motion in sketch coordinates (turn and shift). */
  readonly f: (q: Vec2) => Vec2;
  /** Whether the planar motion (translate and angle) moves nothing. */
  readonly still: boolean;
  readonly threeD: boolean;
}

/** Whether any entry in `ids` names a 3D wire or one of its drawn points (rather than a planar curve or point). */
export function hasWirePick(m: SketchModel, ids: readonly unknown[]): boolean {
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    if (m.curves.some((c) => c.id === raw) || resolvePoint(m, raw) !== null) continue;
    if (wireById(m, raw)) return true;
    const at = raw.lastIndexOf("@") >= 0 ? raw.lastIndexOf("@") : raw.lastIndexOf(".");
    if (at > 0 && wireById(m, raw.slice(0, at))) return true;
  }
  return false;
}

/** Upstream lift's 3D gate. */
export const NEEDS_3D_LIFT = "turn on 3D Sketch (sketch.options sketch_3d: true) to draw off the sketch plane";

/** Upstream's drawn pick `w.start`, `w.end`, `w.through`, `w.<n>` or `w@<n>`: the wire and its fit point; a whole wire
 *  id gives no index. Null when `id` names no 3D curve. */
function drawnPick(m: SketchModel, id: string): { wire: string; index?: number } | null {
  if (wireById(m, id)) return { wire: id };
  const at = id.lastIndexOf("@") >= 0 ? id.lastIndexOf("@") : id.lastIndexOf(".");
  if (at <= 0) return null;
  const w = wireById(m, id.slice(0, at));
  if (!w) return null;
  const role = id.slice(at + 1);
  const index = role === "start" ? 0 : role === "end" ? w.fit.length - 1 : role === "through" ? 1 : /^[0-9]+$/.test(role) ? Number(role) : NaN;
  if (!w.fit.length) throw new RangeError(`\`${w.id}\` is not an editable drawn 3D curve`);
  if (!(index >= 0 && index < w.fit.length)) throw new RangeError(`\`${w.id}\` has no drawn point ${role}`);
  if (role !== "end") keepsPlace(w, index);
  return { wire: w.id, index };
}

/**
 * sketch.move's planar form with `z` (upstream move_copy_in_plane): the planar picks turn and shift in the plane, the
 * drawn 3D picks turn and shift with them, and everything moves `z` along the sketch normal. Planar curves and points
 * lifted off the plane become drawn 3D curves under fresh ids (lines, arcs, open fit point splines and lone points; a
 * point on curves that are not lifted bends them). Returns the new and moved 3D curves' ids.
 */
export function liftMove(m: SketchModel, p: Record<string, unknown>, z: number, hooks: LiftHooks): string[] {
  const raw = p["entities"];
  const ids = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
  if (!ids || !ids.length || !ids.every((x) => typeof x === "string")) throw new RangeError("entities must list sketch curves or points");
  if (Math.abs(z) < 1e-12 && hooks.still) throw new RangeError("give a move (translate) or a turn (angle)");
  const copy = p["copy"] === true;
  const plane = hooks.plane, n = plane.normal;
  const drawn = new Map<string, { wire: string; index?: number }>();
  const planar: string[] = [];
  for (const id of ids as string[]) {
    const d = m.curves.some((c) => c.id === id) || resolvePoint(m, id) !== null ? null : drawnPick(m, id);
    if (d) drawn.set(id, d);
    else planar.push(id);
  }
  if (copy && [...drawn.values()].some((d) => d.index !== undefined)) throw new RangeError("not supported yet: copying drawn 3D points");
  const map = (q: Vec3): Vec3 => {
    const h = heightAbove(plane, q) + z;
    const w = toWorld(plane, hooks.f(toLocal(plane, q)));
    return [w[0] + n[0] * h, w[1] + n[1] * h, w[2] + n[2] * h];
  };
  const out: string[] = [];
  const made: string[] = [];
  if (!copy) {
    const moves: { wire: string; index: number; to: Vec3 }[] = [];
    for (const d of drawn.values()) {
      const w = wireById(m, d.wire)!;
      if (!w.fit.length) throw new RangeError(`\`${w.id}\` is not an editable drawn 3D curve`);
      if (d.index !== undefined) refuseBlendInside(m, w.id, d.index);
      const at = d.index === undefined ? w.fit.map((_, i) => i) : [d.index];
      for (const i of at) moves.push({ wire: w.id, index: i, to: map(w.fit[i]!) });
      if (!out.includes(w.id)) out.push(w.id);
    }
    if (moves.length) hooks.moveDrawn(moves);
  }
  const moved = planar.length ? hooks.planar(planar) : { curves: [], points: [] };
  if (copy) {
    for (const d of drawn.values()) {
      const w = wireById(m, d.wire)!;
      if (!w.fit.length) throw new RangeError("Copy supports drawn 3D curves; reference wires cannot be copied");
      const id = hooks.fresh(isPointWire(w) ? "q" : "w");
      const fit = w.fit.map(map);
      addMovedWire(m, { id, pts: [], space: "component", fit, ...(w.arc ? { arc: w.arc } : {}), ...(w.control ? { control: { degree: w.control.degree } } : {}) });
      made.push(id);
    }
  }
  if (z !== 0 && (moved.curves.length > 0 || moved.points.length > 0)) made.unshift(...lift(m, moved.curves, moved.points, [n[0] * z, n[1] * z, n[2] * z], hooks));
  if (made.length) joinDrawnEnds(m, hooks.fresh, made);
  return [...made, ...out];
}

/** Upstream liftable: the 3D curve a planar curve becomes, as fit points (and whether they make an arc). */
function liftable(m: SketchModel, c: SketchCurve): { fit: Vec2[]; arc: boolean } {
  const pos = (id: string) => pointById(m, id).pos;
  if (c.link !== undefined) throw new RangeError(`\`${c.id}\` is projected geometry; it stays where it was projected`);
  switch (c.type) {
    case "line":
      return { fit: [pos(c.start), pos(c.end)], arc: false };
    case "spline":
      if (c.control || c.periodic) break;
      if (c.handles) throw new RangeError(`\`${c.id}\` has tangent handles, which a 3D curve has none of: take them away first (sketch.spline.handles with \`remove\`)`);
      return { fit: c.points.map(pos), arc: false };
    case "arc": {
      const ctr = pos(c.center), a = pos(c.start), b = pos(c.end);
      const r = Math.hypot(a[0] - ctr[0], a[1] - ctr[1]);
      const a0 = Math.atan2(a[1] - ctr[1], a[0] - ctr[0]);
      let sweep = Math.atan2(b[1] - ctr[1], b[0] - ctr[0]) - a0;
      while (sweep <= 0) sweep += 2 * Math.PI;
      if (!(r > 0) || !(sweep > 1e-12)) throw new RangeError(`\`${c.id}\` has no length to lift`);
      const mid: Vec2 = [ctr[0] + r * Math.cos(a0 + sweep / 2), ctr[1] + r * Math.sin(a0 + sweep / 2)];
      return { fit: [a, mid, b], arc: true };
    }
  }
  const what = c.type === "spline" ? "a control-point or closed spline" : c.type === "circle" ? "a circle" : "an ellipse";
  throw new RangeError(`\`${c.id}\` is ${what}: only lines, arcs, fit-point splines and lone points can leave the sketch plane`);
}

/** Upstream lift: `curves` and lone `points` leave the plane by `offset`; a point on curves not lifted bends them (they
 *  become 3D curves in place, then that point moves). The planar curves and points go; returns the new wires' ids. */
function lift(m: SketchModel, curves: readonly string[], points: readonly string[], offset: Vec3, hooks: LiftHooks): string[] {
  if (!hooks.threeD) throw new RangeError(NEEDS_3D_LIFT);
  const on = (q: Vec2, by: Vec3 | null): Vec3 => {
    const w = toWorld(hooks.plane, q);
    return by ? [w[0] + by[0], w[1] + by[1], w[2] + by[2]] : w;
  };
  const lifted = new Map<string, { fit: Vec2[]; arc: boolean }>();
  for (const id of curves) {
    const c = m.curves.find((x) => x.id === id);
    if (!c) throw new RangeError(`no curve \`${id}\``);
    lifted.set(id, liftable(m, c));
  }
  const inPlace = new Map<string, { fit: Vec2[]; arc: boolean }>();
  const bent: Vec2[] = [];
  const lone: string[] = [];
  for (const r of points) {
    if (r === ORIGIN) throw new RangeError("the sketch origin and fixed or projected points cannot move");
    if (!m.points.some((q) => q.id === r)) throw new RangeError(`no point \`${r}\``);
    const on = m.curves.filter((c) => curvePoints(c).includes(r));
    if (!on.length) {
      lone.push(r);
      continue;
    }
    if (on.every((c) => lifted.has(c.id))) continue;
    for (const c of on) {
      if (c.type === "arc" && c.center === r) throw new RangeError(`\`${r}\` is the centre of arc \`${c.id}\`; move the arc to take it off the sketch plane`);
      if (!lifted.has(c.id) && !inPlace.has(c.id)) inPlace.set(c.id, liftable(m, c));
    }
    bent.push(pointById(m, r).pos);
  }
  const made: string[] = [];
  const add = (l: { fit: Vec2[]; arc: boolean }, by: Vec3 | null) => {
    const fit = l.fit.map((q) => on(q, by));
    made.push((l.arc ? addDrawnArc(m, hooks.fresh, fit[0]!, fit[1]!, fit[2]!) : addDrawnWire(m, hooks.fresh, fit)).id);
  };
  const lonePos = lone.map((r) => pointById(m, r).pos);
  hooks.remove([...lifted.keys(), ...inPlace.keys(), ...lone]);
  for (const l of lifted.values()) add(l, offset);
  for (const l of inPlace.values()) add(l, null);
  for (const q of lonePos) made.push(addDrawnWire(m, hooks.fresh, [on(q, offset)]).id);
  const moves = bent.flatMap((q) => {
    const from = on(q, null);
    const w = wiresOf(m).find((x) => made.includes(x.id) && x.fit.some((f) => Math.hypot(f[0] - from[0], f[1] - from[1], f[2] - from[2]) < 1e-9));
    const index = w ? w.fit.findIndex((f) => Math.hypot(f[0] - from[0], f[1] - from[1], f[2] - from[2]) < 1e-9) : -1;
    return w ? [{ wire: w.id, index, to: on(q, offset) }] : [];
  });
  if (moves.length) moveDrawnPoints(m, moves);
  return made;
}
