// Offsets of sketch curves that follow their sources, ported from solidcraft's crates/sketch/src/offset.rs (OffsetChain,
// owns_output, offset_distance, follows_its_source, refresh_offsets, refresh_analytic_offsets, cut_to_joints,
// crosses_itself, offset_dimension_points) and the offset command of crates/engine/src/cmd/sketch_modify.rs (chain,
// offset_piece, Walked, chain_side, offset_runs, without_used_up_arcs, without_overrun_lines, offset_side, offset_group,
// offset). Lines, arcs and circles; offsets of splines and ellipses (freeform_offset.rs) are refused.
//
// An offset is an association: the source curves in the order its chain walks them, the copies made from them, and the
// signed distance (positive: to the left of the walk; a circle's, toward its centre). The copies' points are fixed while
// the sketch solves, so nothing pulls the sources toward where the copies stood, and after every solve the copies are
// rebuilt from where the sources are (refreshOffsets): a source that moves takes its copy with it. The distance is the
// value of the offset's dimension (an `offset_distance` constraint on the copy's first curve), which drives the offset and
// never the solver. NuoCAD deviation: an offset arc has its own centre point, fixed and kept on its source's centre by the
// refresh, where upstream shares the source's centre and leaves the arc's own condition out of the solve (#6569). NuoCAD
// addition: a closed offset placed again on replay keeps its inside or outside when its loop now runs the other way, as a
// projected loop does on a sketch turned over by Redefine Sketch Plane (keepSide); upstream keeps the walk's side.

import type { Vec2 } from "../kernel/types.js";
import type { SolveOptions, SolveReport } from "./solver.js";
import { intersections, paramOn, type AnalyticShape } from "./shape.js";
import { addArc, addCircle, addConstraint, addLine, addPoint, coincidentGroups, constraintRefs, curveById, curveEnds, curvePoints, fresh, dist, isDimension, isEndless, MODEL_RANGE_MM, refuseEndless, pointById, resolvePoint, sub, type SketchConstraint, type SketchCurve, type SketchModel } from "./model.js";

/** A source curve of an offset and whether its chain walks it from its stored start to its end (an arc's stored start is
 *  where it begins counter-clockwise). */
export interface OffsetSource {
  readonly curve: string;
  readonly forward: boolean;
}

/** One offset association (upstream OffsetChain). `outputs[i]` is the copy of `sources[i]`. */
export interface OffsetChain {
  readonly sources: readonly OffsetSource[];
  /** The copies in the sketch, in chain order (with `roles`, the roles not retired). */
  outputs: readonly string[];
  /** Signed, in mm: positive to the left of the chain as it is walked (a circle's: toward its centre). */
  distance: number;
  readonly closed: boolean;
  /** A rounded convex outline's copy (upstream OffsetTopology): one role per source, its corner arcs retired (taken out
   *  of the sketch, their ids kept) while the offset is deeper than their radius and back when it is not. */
  readonly roles?: readonly OffsetRole[];
  /** The copies were made as construction geometry (`construction: true`): a corner arc that comes back is too. */
  readonly construction?: true;
  /** The outline's arcs that had no room for a copy when the offset was made (upstream left_out, #41863); absent when there
   *  were none. An arc drawn between two sources later, a fillet of the corner they made, is not one of them. */
  readonly leftOut?: readonly string[];
}

/** One curve of a rounded convex outline's copy (upstream OffsetRole): its id, kind, the points it runs between (a
 *  retired arc's two points sit together where its neighbouring lines cross) and whether it is retired. */
export interface OffsetRole {
  readonly output: string;
  readonly kind: "line" | "arc";
  readonly start: string;
  readonly end: string;
  retired: boolean;
}

/** One side of an offset as the command's reply lists it (upstream OffsetSide, without parameters). */
export interface OffsetSide {
  readonly distance: number;
  readonly curves: readonly string[];
  /** The offset dimension that drives this side's distance. */
  readonly dimension?: string;
  readonly instance: number;
}

/** Ends this close are one corner (upstream ENDPOINT_JOIN: profile finding joins ends at the same distance). */
const ENDPOINT_JOIN = 1e-4;
/** The most curves one offset takes (upstream). */
export const MAX_OFFSET_CURVES = 500;
const TAU = 2 * Math.PI;

const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
/** A quarter turn to the left. */
const perp = (a: Vec2): Vec2 => [-a[1], a[0]];
const angle = (a: Vec2): number => Math.atan2(a[1], a[0]);
const remTau = (a: number): number => ((a % TAU) + TAU) % TAU;
function unit(a: Vec2): Vec2 | null {
  const l = Math.hypot(a[0], a[1]);
  return l > 0 && Number.isFinite(l) ? [a[0] / l, a[1] / l] : null;
}

/** The radius of an arc's copy at `d` to the left of the way it is walked, anticlockwise when `ccw` (upstream
 *  arc_copy_radius); null where the distance uses the radius up. */
function arcCopyRadius(r: number, ccw: boolean, d: number): number | null {
  const copy = ccw ? r - d : r + d;
  return copy > 1e-9 ? copy : null;
}

/** The association a curve is a copy in, if any (upstream owns_output). */
export function offsetOf(m: Pick<SketchModel, "offsets">, output: string): OffsetChain | undefined {
  return m.offsets?.find((o) => o.outputs.includes(output));
}

/** What a solve leaves to the offsets, worked out once per solve (a determination builds a system per point). */
export interface OffsetSolveTerms {
  /** Constraints the solver leaves out while their offset holds (upstream follows_its_source, #4464): the offset's
   *  dimension drives the offset itself, and the Parallel between a source line and its copy would only pin the source to
   *  the copy's direction while the copy's points are held. It drives again once the association is released. */
  readonly ignored: ReadonlySet<string>;
  /** Circles an offset made, whose radius the solve holds (upstream offset_circle_follows_source, #9264): the refresh
   *  sets it from the source after the solve. */
  readonly heldRadii: readonly string[];
  /** The offsets whose copies the solve reads as unknowns, kept one offset of their sources (solvedOffsets). */
  readonly solved: readonly SolvedOffset[];
  /** Their copies' points, which the solve leaves free though the offset marks them fixed. */
  readonly freed: ReadonlySet<string>;
}

/** How a piece of a solved offset meets the piece before it (upstream Join): its start is its own (an open chain's start),
 *  or it starts where the piece before ends, their sources meeting at a corner or tangent. */
export type SolvedJoin = "open" | "corner" | "smooth";

/** One piece of a solved offset (upstream DrivenPiece): the source and its copy, the source's ends and the copy's ends the
 *  way the chain runs. */
export interface SolvedPiece {
  readonly kind: "line" | "arc";
  readonly source: string;
  readonly output: string;
  readonly forward: boolean;
  readonly from: string;
  readonly to: string;
  readonly start: string;
  readonly end: string;
  readonly join: SolvedJoin;
  /** Its end is its own, not the next piece's start. */
  readonly openEnd: boolean;
}

/** An offset of lines and arcs whose copy a driving dimension of its own geometry reads (upstream DrivenOffset with
 *  `held`, 4ebc50896c and 5224cf3bf0, #32863): its copies are unknowns of the solve, held one offset of their sources at
 *  `distance` (signed as OffsetChain.distance), so the dimension moves the sources with them. */
export interface SolvedOffset {
  readonly distance: number;
  readonly pieces: readonly SolvedPiece[];
}

/**
 * Offset `o` as a solve reads it (upstream driven_offset): null unless each source is a line or an arc with its copy of
 * the same kind. Joins are found where a piece starts on the point the piece before ends, smooth where their sources run
 * on tangent. NuoCAD holds an offset arc's ends on its circle (its own centre, upstream #6569), so two arcs meeting
 * tangent would be held there twice: such an offset is not read (null), its copies held as before.
 */
function solvedOffset(m: SketchModel, o: OffsetChain): SolvedOffset | null {
  if (o.roles || o.sources.length !== o.outputs.length || !o.sources.length) return null;
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  const pos = new Map(m.points.map((p) => [p.id, p.pos]));
  const pieces: { -readonly [K in keyof SolvedPiece]: SolvedPiece[K] }[] = [];
  for (const [i, s] of o.sources.entries()) {
    const src = byId.get(s.curve), out = byId.get(o.outputs[i]!);
    if (!src || !out) return null;
    const order = (a: string, b: string): [string, string] => (s.forward ? [a, b] : [b, a]);
    if (src.type === "line" && out.type === "line") {
      const [from, to] = order(src.start, src.end);
      pieces.push({ kind: "line", source: src.id, output: out.id, forward: s.forward, from, to, start: out.start, end: out.end, join: "open", openEnd: true });
    } else if (src.type === "arc" && out.type === "arc") {
      const [from, to] = order(src.start, src.end), [start, end] = order(out.start, out.end);
      pieces.push({ kind: "arc", source: src.id, output: out.id, forward: s.forward, from, to, start, end, join: "open", openEnd: true });
    } else return null;
  }
  // The source's direction at its start or end, the way the chain runs.
  const tangent = (p: SolvedPiece, end: boolean): Vec2 | null => {
    const a = pos.get(p.from), b = pos.get(p.to);
    if (!a || !b) return null;
    if (p.kind === "line") return unit(sub(b, a));
    const c = byId.get(p.source) as Extract<SketchCurve, { type: "arc" }>, ctr = pos.get(c.center);
    const r = ctr && unit(sub(end ? b : a, ctr));
    if (!r) return null;
    const t = perp(r);
    return p.forward ? t : scale(t, -1);
  };
  const n = pieces.length;
  for (let i = 0; i < n; i++) {
    const h = i > 0 ? i - 1 : o.closed ? n - 1 : null;
    if (h === null || h === i) continue;
    const before = pieces[h]!, piece = pieces[i]!;
    if (before.end !== piece.start) continue;
    const u = tangent(before, true), v = tangent(piece, false);
    const smooth = u !== null && v !== null && dot(u, v) > 0 && Math.abs(cross(u, v)) < 1e-6;
    if (smooth && before.kind === "arc" && piece.kind === "arc") return null;
    piece.join = smooth ? "smooth" : "corner";
    before.openEnd = false;
  }
  return { distance: o.distance, pieces };
}

/**
 * The offsets the solve reads (upstream driven_offsets for offset_is_dimensioned, 4ebc50896c and 5224cf3bf0, #32863):
 * those of lines and arcs with a driving dimension of their own geometry, one that reads a copy and reads nothing but
 * copies and sources of that offset (a side's length, the gap between two sides). Their copies are then unknowns kept one
 * offset of their sources, so the dimension moves the sources with them; held in place, as an offset's copies otherwise
 * are, they could only refuse it. A dimension that reads other geometry too (a free point to a side) moves that geometry
 * and leaves the sources as drawn. NuoCAD has no driven offset distance (its dimension always drives), so the distance is
 * always the one held.
 */
function solvedOffsets(m: SketchModel): SolvedOffset[] {
  if (!m.offsets?.length || !m.constraints.length) return [];
  const dims = m.constraints.filter((c) => !c.driven && isDimension(c.kind) && c.kind.kind !== "offset_distance");
  if (!dims.length) return [];
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  const out: SolvedOffset[] = [];
  for (const o of m.offsets) {
    if (o.roles) continue;
    const outputs = new Set(o.outputs), own = new Set([...o.outputs, ...o.sources.map((s) => s.curve)]);
    // The curves among `ids` with point `p` as an end (a line's or an arc's).
    const endOf = (ids: ReadonlySet<string>, p: string) => [...ids].some((id) => {
      const c = byId.get(id);
      return (c?.type === "line" || c?.type === "arc") && (c.start === p || c.end === p);
    });
    const reads = (c: SketchConstraint) => {
      const r = constraintRefs(c.kind);
      const on = r.curves.some((x) => outputs.has(x)) || r.points.some((p) => endOf(outputs, p));
      return on && r.curves.every((x) => own.has(x)) && r.points.every((p) => endOf(own, p));
    };
    if (!dims.some(reads)) continue;
    const solved = solvedOffset(m, o);
    if (solved) out.push(solved);
  }
  return out;
}

export function offsetSolveTerms(m: SketchModel): OffsetSolveTerms {
  const ignored = new Set<string>();
  const pairs = new Set<string>();
  for (const o of m.offsets ?? []) {
    const out = o.roles ? o.roles.map((r) => r.output) : o.outputs;
    o.sources.forEach((s, i) => {
      const b = out[i];
      if (b !== undefined) pairs.add(`${s.curve}\u0000${b}`).add(`${b}\u0000${s.curve}`);
    });
  }
  for (const c of m.constraints) {
    const k = c.kind;
    if (k.kind === "offset_distance" || (k.kind === "parallel" && pairs.has(`${k.a}\u0000${k.b}`))) ignored.add(c.id);
  }
  if (!m.offsets?.length) return { ignored, heldRadii: [], solved: [], freed: new Set() };
  const circles = new Set(m.curves.flatMap((c) => (c.type === "circle" ? [c.id] : [])));
  const solved = solvedOffsets(m);
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  const freed = new Set(solved.flatMap((o) => o.pieces.flatMap((p) => ownPoints(byId.get(p.output)))));
  // A point another (held) offset still holds stays fixed.
  for (const o of m.offsets) if (!solved.some((x) => x.pieces[0]?.output === o.outputs[0])) for (const id of o.outputs) for (const p of ownPoints(byId.get(id))) freed.delete(p);
  return { ignored, heldRadii: m.offsets.flatMap((o) => o.outputs).filter((id) => circles.has(id)), solved, freed };
}

/** The points of the copies (an offset arc's own centre included): the refresh moves them after every solve, whatever
 *  the solve held. */
export function outputPoints(m: Pick<SketchModel, "offsets" | "curves">): Set<string> {
  if (!m.offsets?.length) return new Set();
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  return new Set(m.offsets.flatMap((o) => o.outputs.flatMap((id) => ownPoints(byId.get(id)))));
}

/** A copy's own points (a line's ends, an arc's centre and ends; a circle's centre is its source's). */
function ownPoints(c: SketchCurve | undefined): string[] {
  return c === undefined || c.type === "circle" ? [] : curvePoints(c);
}

/**
 * A solve of a sketch with offsets: the copies stay where they are while the sketch solves, then follow their sources
 * (refreshOffsets). Geometry attached to a copy (a constraint on its points or curves) is solved again with the copies
 * where they now are, a few rounds, until the copies stop moving. An offset its sources no longer allow (an arc offset
 * to nothing, copies that would cross) fails the solve, naming the offset's dimension, with the sketch as it was: the
 * positions, and the corner arcs an earlier round's refresh retired or brought back.
 */
export function solveFollowingSources(m: SketchModel, options: SolveOptions, once: (m: SketchModel, options: SolveOptions) => SolveReport): SolveReport {
  const saved = saveSolveState(m);
  const outputs = new Set(m.offsets!.flatMap((o) => o.outputs));
  const pts = outputPoints(m);
  const { ignored } = offsetSolveTerms(m);
  // Attached: a constraint on a copy or its points, or a curve of another kind drawn on a copy's point (an arc started
  // on a copy's corner keeps its own condition only once it is solved with the corner where it now is).
  // Every point and curve a constraint names counts, nested ones too: a pattern steered by a copy line names it in its
  // `directions`.
  const attached =
    m.constraints.some((c) => {
      if (ignored.has(c.id)) return false;
      const r = constraintRefs(c.kind);
      return r.curves.some((v) => outputs.has(v)) || r.points.some((v) => pts.has(v));
    }) || m.curves.some((c) => !outputs.has(c.id) && curvePoints(c).some((p) => pts.has(p)));
  const failed = (solver: string, reason?: string): SolveReport => {
    restoreSolveState(m, saved);
    return { status: "failed", dof: -1, redundant: [], conflicting: m.constraints.filter((c) => c.kind.kind === "offset_distance").map((c) => c.id), solver, ...(reason ? { reason } : {}) };
  };
  let report = once(m, options);
  // Every round ends with the copies rebuilt from where the solve left their sources; geometry attached to a copy is
  // solved again until the copies stop moving. Copies still moving after the last round did not settle: the solve fails
  // rather than report copies its sources have left.
  for (let round = 0; report.status === "ok"; round++) {
    let moved: boolean;
    try {
      const refresh = () => refreshOffsets(m);
      moved = refresh();
      // An offset of another offset's copy follows that copy only once the copy has moved: refresh until nothing moves.
      for (let k = 0; moved && k < m.offsets!.length && refresh(); k++);
    } catch (e) {
      return failed(report.solver, e instanceof LeftOutHasRoom ? e.message : undefined);
    }
    if (!moved || !attached) return report;
    if (round === MAX_FOLLOW_ROUNDS) return failed(report.solver);
    report = once(m, options);
  }
  // A solve failed, a later round's included: the sketch goes back to how it was before the first.
  restoreSolveState(m, saved);
  return report;
}

/** How often geometry attached to a copy is solved again after the copies moved. */
const MAX_FOLLOW_ROUNDS = 4;

export interface SolveState {
  readonly pointList: SketchModel["points"];
  readonly curveList: SketchModel["curves"];
  readonly counters: SketchModel["counters"];
  readonly points: ReadonlyMap<string, Vec2>;
  readonly radii: ReadonlyMap<string, number>;
  readonly offsets: readonly { readonly o: OffsetChain; readonly distance: number; readonly outputs: readonly string[]; readonly retired: readonly boolean[] | undefined }[];
}

/** What a solve with offsets changes: the positions and radii the solve and the refresh write, and what a convex copy's
 *  refresh changes as well (commitConvex: the curves and centre points of corner arcs, the id counters, and each offset's
 *  outputs and retired roles). The arrays are copied, the objects in them kept. */
export function saveSolveState(m: SketchModel): SolveState {
  return {
    pointList: [...m.points],
    curveList: [...m.curves],
    counters: { ...m.counters },
    points: new Map(m.points.map((p) => [p.id, p.pos])),
    radii: new Map(m.curves.flatMap((c) => (c.type === "circle" || c.type === "ellipse" ? [[c.id, c.r] as const] : []))),
    offsets: (m.offsets ?? []).map((o) => ({ o, distance: o.distance, outputs: o.outputs, retired: o.roles?.map((r) => r.retired) })),
  };
}

export function restoreSolveState(m: SketchModel, s: SolveState): void {
  // Copies again: a drag restores one snapshot more than once.
  m.points = [...s.pointList];
  m.curves = [...s.curveList];
  m.counters = { ...s.counters };
  for (const p of m.points) p.pos = s.points.get(p.id) ?? p.pos;
  for (const c of m.curves) if (c.type === "circle" || c.type === "ellipse") c.r = s.radii.get(c.id) ?? c.r;
  for (const { o, distance, outputs, retired } of s.offsets) {
    o.distance = distance;
    o.outputs = outputs;
    o.roles?.forEach((r, i) => (r.retired = retired![i]!));
  }
}

/** Where the determination of a sketch with offsets puts the copies: a copy is determined when all its sources are (its
 *  points are held in the solve, which would show every copy determined). */
export function offsetDetermination(m: SketchModel, d: { points: Set<string>; curves: Set<string> }): { points: Set<string>; curves: Set<string> } {
  if (!m.offsets?.length) return d;
  for (const o of m.offsets) {
    const known = o.sources.every((s) => d.curves.has(s.curve));
    for (const id of o.outputs) {
      const c = m.curves.find((x) => x.id === id);
      if (!c) continue;
      const own = ownPoints(c);
      if (known) {
        d.curves.add(id);
        for (const p of own) d.points.add(p);
      } else {
        d.curves.delete(id);
        for (const p of own) d.points.delete(p);
      }
    }
  }
  return d;
}

// ------------------------------------------------------------------------------------------------------------------
// Refresh: the copies rebuilt from their sources (upstream refresh_offsets, refresh_analytic_offsets).

/** An offset piece: its whole carrier, and its ends in walk order. */
interface Piece {
  readonly shape: AnalyticShape;
  readonly a: Vec2;
  readonly b: Vec2;
}

/** A piece of a closed outline: its shape, its two ends, and for an arc whether the chain follows it forward. */
interface Outline {
  readonly shape: AnalyticShape;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly ccw: boolean | null;
}

const fail = (why: string): never => {
  throw new RangeError(why);
};

/** A curve the offset left out when it was made has room for a copy now: the offset has to be made again. The one refusal
 *  of a refresh that says what to do about it, so a solve that fails on it hands its text on (solveFollowingSources). */
class LeftOutHasRoom extends RangeError {
  constructor(what: "a short line" | "an arc") {
    super(`${what} this offset left out has room for a copy now: delete the offset and make it again to follow the whole outline`);
  }
}

/** The sketch's curves and point positions by id, read once per refresh or offset (a chain plans every source and copy). */
interface Lookup {
  readonly curves: ReadonlyMap<string, SketchCurve>;
  readonly points: ReadonlyMap<string, Vec2>;
}
const lookupOf = (m: Pick<SketchModel, "curves" | "points">): Lookup => ({ curves: new Map(m.curves.map((c) => [c.id, c])), points: new Map(m.points.map((p) => [p.id, p.pos])) });

/**
 * Rebuilds every offset's copies from their sources as the sketch now stands (upstream refresh_offsets): each offset's
 * distance is first taken from its dimension, then each copy is placed at that distance from its source, its corners
 * where neighbouring copies meet. With `only`, that one offset alone (a new offset placed by the rules every later
 * refresh uses, leaving the others as they are). Returns whether a copy moved. Throws RangeError, changing nothing, when
 * a source is gone or changed kind, an arc or circle would be offset to nothing, the copies no longer meet, or a closed
 * outline's copies would cross where the outline does not.
 */
export function refreshOffsets(m: SketchModel, only?: OffsetChain): boolean {
  if (!m.offsets?.length) return false;
  const all = m.offsets;
  const picked = (o: OffsetChain) => only === undefined || o === only;
  const distances = all.map((o) => o.distance);
  const driven = new Set<number>();
  for (const c of m.constraints) {
    if (c.kind.kind !== "offset_distance") continue;
    const k = c.kind;
    const i = all.findIndex((o) => o.outputs.includes(k.curve));
    if (only !== undefined && all[i] !== only) continue;
    if (i < 0) fail("missing offset dimension association");
    if (c.driven || driven.has(i)) fail("an offset must have exactly one driving distance");
    driven.add(i);
    distances[i] = k.reverse ? -k.value : k.value;
  }
  const writes: { point: Map<string, Vec2>; radius: Map<string, number> } = { point: new Map(), radius: new Map() };
  const topologies: ConvexPlan[] = [];
  const lk = lookupOf(m);
  all.forEach((o, i) => {
    if (!picked(o)) return;
    const plan = o.roles ? planConvex(m, lk, o, distances[i]!, writes) : null;
    if (plan) topologies.push(plan);
    else planOffset(lk, ofItsCurves(o), distances[i]!, writes);
  });
  // A copy a source change or a new distance would take past the modelling range is refused, as making it there is.
  for (const q of writes.point.values()) if (!q.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) fail("the offset leaves the modelling range");
  for (const r of writes.radius.values()) if (!(r <= MODEL_RANGE_MM)) fail("the offset circle leaves the modelling range");
  // Retired arcs leave the sketch and come back under their ids before the points move.
  let moved = topologies.map((t) => commitConvex(m, t)).some(Boolean);
  all.forEach((o, i) => {
    if (o.distance !== distances[i]) moved = true;
    o.distance = distances[i]!;
  });
  for (const p of m.points) {
    const to = writes.point.get(p.id);
    if (!to) continue;
    if (dist(p.pos, to) > 1e-12 * Math.max(1, Math.abs(to[0]), Math.abs(to[1]))) moved = true;
    p.pos = to;
  }
  for (const c of m.curves) {
    const r = c.type === "circle" ? writes.radius.get(c.id) : undefined;
    if (c.type !== "circle" || r === undefined) continue;
    if (Math.abs(c.r - r) > 1e-12 * Math.max(1, r)) moved = true;
    c.r = r;
  }
  return moved;
}

/** An offset as its refresh reads it: the sources it copies now, their copies, and the arcs of the outline it left out. */
type Followed = Pick<OffsetChain, "sources" | "outputs" | "closed" | "leftOut">;

/**
 * An offset as an ordinary one of the curves it draws now (upstream of_its_curves, #43338, #29482): a rounded outline's
 * copy whose outline is no longer rounded all the way round is worked out as that, the arcs with no copy left out. Its
 * record keeps every role's id, for what uses its curves and for an outline that is rounded again.
 */
function ofItsCurves(o: OffsetChain): Followed {
  if (!o.roles) return o;
  const live = (_: unknown, i: number) => !o.roles![i]!.retired;
  return { sources: o.sources.filter(live), outputs: o.roles.filter(live).map((r) => r.output), closed: o.closed, leftOut: o.sources.filter((_, i) => o.roles![i]!.retired).map((s) => s.curve) };
}

/** Where one offset's copies go (upstream refresh_analytic_offsets for one chain), written into `writes`. */
function planOffset(lk: Lookup, o: Followed, d: number, writes: { point: Map<string, Vec2>; radius: Map<string, number> }): void {
  if (o.sources.length !== o.outputs.length || o.sources.length > 10_000 || !Number.isFinite(d)) fail("damaged offset chain");
  const bad = () => fail("an offset source vanished or changed shape");
  const curve = (id: string): SketchCurve => lk.curves.get(id) ?? bad();
  const at = (id: string): Vec2 => lk.points.get(id) ?? bad();
  const pieces: Piece[] = [], outline: Outline[] = [];
  for (const [k, s] of o.sources.entries()) {
    const c = curve(s.curve);
    if (c.type === "line") {
      const [a, b] = s.forward ? [at(c.start), at(c.end)] : [at(c.end), at(c.start)];
      outline.push({ shape: { kind: "line", a, b }, a, b, ccw: null });
      const n = scale(perp(unit(sub(b, a)) ?? bad()), d);
      pieces.push({ shape: { kind: "line", a: add(a, n), b: add(b, n) }, a: add(a, n), b: add(b, n) });
    } else if (c.type === "arc") {
      const ctr = at(c.center), a = at(c.start), b = at(c.end), r = dist(ctr, a);
      const start = angle(sub(a, ctr));
      outline.push({ shape: { kind: "round", c: ctr, r, start, sweep: remTau(angle(sub(b, ctr)) - start) }, a, b, ccw: s.forward });
      const nr = arcCopyRadius(r, s.forward, d) ?? fail("the offset collapses an arc");
      const pa = add(ctr, scale(unit(sub(a, ctr)) ?? bad(), nr)), pb = add(ctr, scale(unit(sub(b, ctr)) ?? bad(), nr));
      const [x, y] = s.forward ? [pa, pb] : [pb, pa];
      pieces.push({ shape: { kind: "round", c: ctr, r: nr, start: 0, sweep: TAU }, a: x, b: y });
      // The copy's own centre stays on its source's.
      const out = curve(o.outputs[k]!);
      if (out.type !== "arc") bad();
      writes.point.set((out as Extract<SketchCurve, { type: "arc" }>).center, ctr);
    } else if (c.type === "circle") {
      const nr = c.r - d;
      if (!(nr > 1e-9)) fail("the offset collapses a circle");
      const out = curve(o.outputs[k]!);
      if (out.type !== "circle") bad();
      writes.radius.set(out.id, nr);
    } else bad();
  }
  if (!pieces.length) return;
  refuseRoomForLeftOut(lk, o, outline, pieces, d);
  // Which way a piece runs at `p`: a line along itself, an arc anticlockwise round its centre when followed forward.
  const along = (i: number, p: Vec2): Vec2 => {
    const pc = pieces[i]!.shape, ccw = outline[i]!.ccw;
    if (pc.kind === "line") return sub(pc.b, pc.a);
    return ccw ? perp(sub(p, pc.c)) : perp(sub(pc.c, p));
  };
  const joint = (i: number, j: number): Vec2 => {
    const x = pieces[i]!, y = pieces[j]!;
    if (dist(x.b, y.a) < 1e-6) return x.b;
    const guess = scale(add(x.b, y.a), 0.5);
    const found = intersections(x.shape, y.shape).sort((p, q) => dist(p, guess) - dist(q, guess));
    // Where the sources touch (two tangent arcs at a dog bone's notch, #10984) both crossings are as far from the corner:
    // the pieces meet where both are cut short, not where both run on and cross into a loop.
    const cutShort = (p: Vec2) => dot(sub(p, x.b), along(i, x.b)) < 0 && dot(sub(p, y.a), along(j, y.a)) > 0;
    const [p, q] = found;
    if (p && q && Math.abs(dist(q, guess) - dist(p, guess)) <= 1e-9 * (1 + dist(p, q)) && !cutShort(p) && cutShort(q)) return q;
    return p ?? fail("the offset curves no longer meet");
  };
  const n = pieces.length;
  const joints: Vec2[] = [o.closed ? joint(n - 1, 0) : pieces[0]!.a];
  for (let i = 0; i + 1 < n; i++) joints.push(joint(i, i + 1));
  if (!o.closed) joints.push(pieces[n - 1]!.b);
  const crosses = "the offset is larger than the shape allows (the offset curves would cross)";
  if (o.closed && !crossesItself(outline, true) && crossesItself(cutToJoints(pieces, outline, joints), false)) fail(crosses);
  o.outputs.forEach((id, i) => {
    const a = joints[i]!, b = joints[o.closed ? (i + 1) % n : i + 1]!;
    const sh = pieces[i]!.shape;
    // A straight piece whose joints come out reversed (or meet) was overrun by its neighbours.
    if (sh.kind === "line" && dot(sub(b, a), sub(sh.b, sh.a)) <= 1e-9) fail(crosses);
    const c = curve(id);
    if (c.type === "line") {
      writes.point.set(c.start, a);
      writes.point.set(c.end, b);
    } else if (c.type === "arc") {
      const [pa, pb] = o.sources[i]!.forward ? [c.start, c.end] : [c.end, c.start];
      writes.point.set(pa, a);
      writes.point.set(pb, b);
    } else bad();
  });
}

/**
 * A short line the offset left out when it was made (withoutOverrunLines), because the copies of the pieces beside it met
 * before its own copy started, is still drawn between two sources that no longer touch (upstream refresh_analytic_offsets,
 * 241d58d2cc, #32535). While it stays run over, the pieces beside it meet at their crossing as they did. Once its copy has
 * room (a smaller distance, a longer line), that crossing lies outside the outline: the refresh is refused rather than draw
 * the copy across the corner. So it is for an arc the offset left out (`leftOut`, #41863, #11251), which has a copy again
 * once its radius is larger than the distance.
 */
function refuseRoomForLeftOut(lk: Lookup, o: Followed, outline: readonly Outline[], pieces: readonly Piece[], d: number): void {
  const n = pieces.length;
  if (outline.length !== n) return;
  for (let i = 0; i < (o.closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const from = outline[i]!, to = outline[j]!;
    // Where source `i` ends and source `j` starts, the way the chain runs.
    const e = from.ccw === false ? from.a : from.b, s = to.ccw === false ? to.b : to.a;
    if (dist(e, s) <= 1e-6) continue;
    const u = unit(sub(s, e));
    if (!u) continue;
    const near = (id: string, q: Vec2) => {
      const at = lk.points.get(id);
      return at !== undefined && dist(at, q) <= 1e-6;
    };
    for (const id of o.leftOut ?? []) {
      const c = lk.curves.get(id);
      if (c?.type !== "arc") continue;
      const ccw = near(c.start, e) && near(c.end, s), ctr = lk.points.get(c.center);
      if (ctr && (ccw || (near(c.start, s) && near(c.end, e))) && arcCopyRadius(dist(ctr, e), ccw, d) !== null) throw new LeftOutHasRoom("an arc");
    }
    let drawn = false;
    for (const c of lk.curves.values()) {
      if (c.type === "line" && ((near(c.start, e) && near(c.end, s)) || (near(c.start, s) && near(c.end, e)))) {
        drawn = true;
        break;
      }
    }
    if (!drawn) continue;
    const shift = scale(perp(u), d), ca = add(e, shift), cb = add(s, shift);
    const copy: AnalyticShape = { kind: "line", a: ca, b: cb };
    const nearest = (shape: AnalyticShape, guess: Vec2): Vec2 | undefined => intersections(shape, copy).sort((p, q) => dist(p, guess) - dist(q, guess))[0];
    const x = pieces[i]!, y = pieces[j]!;
    const ja = nearest(x.shape, scale(add(x.b, ca), 0.5)), jb = nearest(y.shape, scale(add(y.a, cb), 0.5));
    if (ja && jb && dot(sub(jb, ja), u) > 1e-7) throw new LeftOutHasRoom("a short line");
  }
}

/** The closed offset outline's pieces, each cut to its joints (upstream cut_to_joints). */
function cutToJoints(pieces: readonly Piece[], outline: readonly Outline[], joints: readonly Vec2[]): Outline[] {
  const n = pieces.length;
  return pieces.map((pc, i) => {
    const a = joints[i]!, b = joints[(i + 1) % n]!, ccw = outline[i]!.ccw;
    if (pc.shape.kind === "round" && ccw !== null) {
      const [from, to] = ccw ? [a, b] : [b, a];
      const start = angle(sub(from, pc.shape.c));
      return { shape: { kind: "round", c: pc.shape.c, r: pc.shape.r, start, sweep: remTau(angle(sub(to, pc.shape.c)) - start) }, a, b, ccw };
    }
    return { shape: { kind: "line", a, b }, a, b, ccw: null };
  });
}

/**
 * Whether a closed outline of lines and arcs crosses itself away from the ends its pieces share (upstream crosses_itself):
 * two pieces cross, or two lines lie along each other. With `touching`, pieces that are not neighbours meeting at all count
 * too. A simple outline whose offset crosses itself is refused, not drawn as a loop; an outline that already crosses or
 * touches itself keeps its crossing offset. Outlines of more than 1000 pieces are not checked.
 */
function crossesItself(outline: readonly Outline[], touching: boolean): boolean {
  const n = outline.length;
  if (n < 2 || n > 1000) return false;
  const ends = outline.flatMap((x) => [x.a, x.b]);
  const lo: Vec2 = [Math.min(...ends.map((p) => p[0])), Math.min(...ends.map((p) => p[1]))];
  const hi: Vec2 = [Math.max(...ends.map((p) => p[0])), Math.max(...ends.map((p) => p[1]))];
  const reach = ends.reduce((r, p) => Math.max(r, Math.abs(p[0]), Math.abs(p[1])), 0);
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1e-9);
  const tol = 1e-9 * extent + 1e-12 * reach, near = 1e-6 * extent + 1e-12 * reach;
  const bounds = (s: AnalyticShape): [number, number, number, number] =>
    s.kind === "line" ? [Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1]), Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])] : [s.c[0] - s.r, s.c[1] - s.r, s.c[0] + s.r, s.c[1] + s.r];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const x = outline[i]!, y = outline[j]!;
      const bx = bounds(x.shape), by = bounds(y.shape);
      if (bx[2] < by[0] - tol || by[2] < bx[0] - tol || bx[3] < by[1] - tol || by[3] < bx[1] - tol) continue;
      const neighbours = j === i + 1 || (i === 0 && j === n - 1);
      const shared = [x.a, x.b].filter((p) => Math.min(dist(p, y.a), dist(p, y.b)) <= tol);
      const withEnds = touching && !neighbours;
      const on = (piece: Outline, p: Vec2) => paramOn(piece.shape, p, tol) !== null || (withEnds && (dist(piece.a, p) <= tol || dist(piece.b, p) <= tol));
      if (withEnds && shared.length) return true;
      if (intersections(x.shape, y.shape).some((p) => on(x, p) && on(y, p) && (withEnds || shared.every((s) => dist(s, p) > near)))) return true;
      // Two lines along one another: no crossing point, but they overlap.
      if (x.shape.kind === "line" && y.shape.kind === "line") {
        const { a, b } = x.shape, u = unit(sub(b, a));
        if (!u) continue;
        const off = (p: Vec2) => Math.abs(cross(sub(p, a), u)), alongU = (p: Vec2) => dot(sub(p, a), u);
        const s0 = Math.min(alongU(y.shape.a), alongU(y.shape.b)), s1 = Math.max(alongU(y.shape.a), alongU(y.shape.b));
        if (off(y.shape.a) <= tol && off(y.shape.b) <= tol && Math.min(s1, dist(a, b)) - Math.max(s0, 0) > near) return true;
      }
    }
  }
  return false;
}

/** The ends of an offset's dimension: the middle of its first source and the point one signed distance off it, square to
 *  the source there (upstream offset_dimension_points). */
export function offsetDimensionPoints(m: Pick<SketchModel, "offsets" | "points" | "curves">, output: string): [Vec2, Vec2] | null {
  const o = offsetOf(m, output);
  const s = o?.sources[0];
  if (!o || !s) return null;
  const c = m.curves.find((x) => x.id === s.curve);
  const at = (id: string) => m.points.find((p) => p.id === id)?.pos;
  if (!c) return null;
  if (c.type === "line") {
    const a = at(c.start), b = at(c.end);
    const u = a && b ? unit(sub(b, a)) : null;
    if (!a || !b || !u) return null;
    const mid = scale(add(a, b), 0.5);
    return [mid, add(mid, scale(perp(u), s.forward ? o.distance : -o.distance))];
  }
  if (c.type !== "arc" && c.type !== "circle") return null;
  const ctr = at(c.center);
  if (!ctr) return null;
  let t = Math.PI / 2, r: number;
  if (c.type === "arc") {
    const a = at(c.start), b = at(c.end);
    if (!a || !b) return null;
    const a0 = angle(sub(a, ctr));
    t = a0 + remTau(angle(sub(b, ctr)) - a0) / 2;
    r = dist(ctr, a);
  } else r = c.r;
  const p: Vec2 = [ctr[0] + r * Math.cos(t), ctr[1] + r * Math.sin(t)];
  // Walked anticlockwise (an arc forward, a circle always) the left is toward the centre.
  const inward = c.type === "arc" && !s.forward ? -o.distance : o.distance;
  return [p, [ctr[0] + (r - inward) * Math.cos(t), ctr[1] + (r - inward) * Math.sin(t)]];
}

// ------------------------------------------------------------------------------------------------------------------
// The command (upstream offset, offset_group, offset_side).

/** A curve of a chain and the way the chain walks it. */
interface Walk {
  readonly curve: string;
  readonly forward: boolean;
}

/**
 * The connected chain through `start` among `pool` (upstream chain): curves joined where exactly two meet, in order, each
 * with the way it is walked. Ends count as one corner when they are one point, a coincident constraint joins them, or they
 * lie within ENDPOINT_JOIN of each other. Closed when the walk comes back to where it began.
 */
export function chainOf(m: SketchModel, start: string, pool: readonly string[]): { order: Walk[]; closed: boolean } {
  const groups = coincidentGroups(m);
  const root = (p: string) => groups.get(p) ?? p;
  const byId = new Map(m.curves.map((c) => [c.id, c]));
  const ends = (id: string) => {
    const c = byId.get(id);
    return c ? curveEnds(c) : null;
  };
  const first = ends(start);
  if (!first) return { order: [{ curve: start, forward: true }], closed: true };
  const positions = new Map(m.points.map((p) => [p.id, p.pos]));
  const pos = (id: string) => positions.get(id) ?? pointById(m, id).pos;
  const same = (a: string, b: string) => a === b || root(a) === root(b) || dist(pos(a), pos(b)) <= ENDPOINT_JOIN;
  // The pool's curves by the corner group of each end and by the grid cell (ENDPOINT_JOIN wide) each end lies in: the
  // curves that can meet an end are the ones in its group or the cells round it, not the whole pool.
  const cell = (q: Vec2): [number, number] => [Math.floor(q[0] / ENDPOINT_JOIN), Math.floor(q[1] / ENDPOINT_JOIN)];
  const byRoot = new Map<string, number[]>(), byCell = new Map<string, number[]>();
  const file = (index: Map<string, number[]>, key: string, k: number) => {
    const list = index.get(key);
    if (!list) index.set(key, [k]);
    else if (list.at(-1) !== k) list.push(k);
  };
  pool.forEach((c, k) => {
    for (const p of ends(c) ?? []) {
      file(byRoot, root(p), k);
      file(byCell, cell(pos(p)).join(), k);
    }
  });
  const next = (from: string, at: string, used: ReadonlySet<string>): string | undefined => {
    const near = new Set(byRoot.get(root(at)));
    const [cx, cy] = cell(pos(at));
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of byCell.get(`${cx + dx},${cy + dy}`) ?? []) near.add(k);
    // In pool order, as a walk of the whole pool would find them.
    const users = [...near].sort((a, b) => a - b).map((k) => pool[k]!).filter((c) => {
      const e = ends(c);
      return e !== null && (same(e[0], at) || same(e[1], at));
    });
    if (users.length !== 2) return undefined;
    return users.find((c) => c !== from && !used.has(c));
  };
  let order: Walk[] = [{ curve: start, forward: true }];
  const used = new Set([start]);
  let cur = start, at = first[1];
  for (let n = next(cur, at, used); n !== undefined; n = next(cur, at, used)) {
    if (used.size >= MAX_OFFSET_CURVES) fail(`an offset chain holds at most ${MAX_OFFSET_CURVES} curves`);
    const [a, b] = ends(n)!;
    const forward = same(a, at);
    order.push({ curve: n, forward });
    used.add(n);
    cur = n;
    at = forward ? b : a;
  }
  if (order.length > 1 && same(at, first[0])) return { order, closed: true };
  const back: Walk[] = [];
  cur = start;
  at = first[0];
  for (let n = next(cur, at, used); n !== undefined; n = next(cur, at, used)) {
    if (used.size >= MAX_OFFSET_CURVES) fail(`an offset chain holds at most ${MAX_OFFSET_CURVES} curves`);
    const [a, b] = ends(n)!;
    const forward = same(b, at);
    back.push({ curve: n, forward });
    used.add(n);
    cur = n;
    at = forward ? a : b;
  }
  order = [...back.reverse(), ...order];
  return { order, closed: false };
}

/** A line or an arc as the chain walks it (upstream Walked): an arc turns about `c` anticlockwise when `ccw`. */
type Walked = { readonly kind: "line"; readonly from: Vec2; readonly to: Vec2 } | { readonly kind: "arc"; readonly c: Vec2; readonly from: Vec2; readonly to: Vec2; readonly ccw: boolean };

function walked(m: SketchModel, w: Walk): Walked | null {
  const c = m.curves.find((x) => x.id === w.curve);
  const at = (id: string) => pointById(m, id).pos;
  if (c?.type === "line") return w.forward ? { kind: "line", from: at(c.start), to: at(c.end) } : { kind: "line", from: at(c.end), to: at(c.start) };
  if (c?.type === "arc") return w.forward ? { kind: "arc", c: at(c.center), from: at(c.start), to: at(c.end), ccw: true } : { kind: "arc", c: at(c.center), from: at(c.end), to: at(c.start), ccw: false };
  return null;
}

/** Twice the signed area a closed chain of lines and arcs encloses as it is walked (anticlockwise positive), each arc with
 *  its bulge; null when a curve is not a line or an arc, or the loop has no area to tell its way round by. */
function walkArea2(m: SketchModel, order: readonly Walk[]): number | null {
  const pieces: Walked[] = [];
  for (const w of order) {
    if (!m.curves.some((c) => c.id === w.curve)) return null;
    const p = walked(m, w);
    if (!p) return null;
    pieces.push(p);
  }
  const a2 = loopArea2(pieces);
  const size = Math.max(1, ...pieces.flatMap((p) => [Math.abs(p.from[0]), Math.abs(p.from[1]), Math.abs(p.to[0]), Math.abs(p.to[1])]));
  return pieces.length && Math.abs(a2) > 1e-9 * size * size ? a2 : null;
}

/** Twice the signed area of a closed walk: the polygon through its pieces' ends, each arc's segment added its own way. */
function loopArea2(pieces: readonly Walked[]): number {
  let area2 = 0;
  pieces.forEach((piece, k) => {
    const { from, to } = piece, next = pieces[(k + 1) % pieces.length]!.from;
    area2 += cross(from, to) + cross(to, next);
    if (piece.kind === "arc") {
      const [, r, , sweep] = circleOf(piece);
      area2 += (piece.ccw ? 1 : -1) * r * r * (sweep - Math.sin(sweep));
    }
  });
  return area2;
}

/** An arc's centre, radius, and its anticlockwise start point and sweep. */
function circleOf(w: Extract<Walked, { kind: "arc" }>): [Vec2, number, Vec2, number] {
  const [a, b] = w.ccw ? [w.from, w.to] : [w.to, w.from];
  return [w.c, dist(a, w.c), a, remTau(angle(sub(b, w.c)) - angle(sub(a, w.c)))];
}

/** The point of a walked piece nearest `q`, and the way the chain runs there. */
function nearest(w: Walked, q: Vec2): [Vec2, Vec2] {
  if (w.kind === "line") {
    const d = sub(w.to, w.from), l2 = dot(d, d);
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(q, w.from), d) / l2)) : 0;
    return [add(w.from, scale(d, t)), d];
  }
  const [c, r, a, sweep] = circleOf(w);
  const v = sub(q, c), l2 = dot(v, v);
  const onSpan = l2 > 0 && remTau(angle(v) - angle(sub(a, c))) <= sweep;
  const p = onSpan ? add(c, scale(v, r / Math.sqrt(l2))) : dist(q, w.from) <= dist(q, w.to) ? w.from : w.to;
  const tangent = perp(sub(p, c));
  return [p, w.ccw ? tangent : scale(tangent, -1)];
}

/**
 * Whether `q` is left of a chain of lines and arcs as it is walked (upstream chain_side), or null when the chain has
 * another kind of curve. A closed chain's side is inside or outside it: its winding number round `q` is positive inside an
 * anticlockwise loop and negative inside a clockwise one; outside, the loop's signed area tells its way round. An open
 * chain has no inside: `q` is on the side of the piece nearest it, read off the way the chain runs there.
 */
export function chainSide(m: SketchModel, order: readonly Walk[], closed: boolean, q: Vec2): boolean | null {
  const pieces: Walked[] = [];
  for (const w of order) {
    const p = walked(m, w);
    if (!p) return null;
    pieces.push(p);
  }
  if (!closed) {
    let best = Infinity, left: boolean | null = null;
    for (const piece of pieces) {
      const [p, way] = nearest(piece, q), d = dist(q, p);
      if (d < best) [best, left] = [d, cross(way, sub(q, p)) >= 0];
    }
    return left;
  }
  let winding = 0;
  const crossLine = (p0: Vec2, p1: Vec2): number => {
    const turn = cross(sub(p1, p0), sub(q, p0));
    if (p0[1] <= q[1] && q[1] < p1[1] && turn > 0) return 1;
    if (p1[1] <= q[1] && q[1] < p0[1] && turn < 0) return -1;
    return 0;
  };
  pieces.forEach((piece, k) => {
    const { from, to } = piece, next = pieces[(k + 1) % pieces.length]!.from;
    winding += crossLine(to, next);
    if (piece.kind === "line") {
      winding += crossLine(from, to);
      return;
    }
    const [c, r, a, sweep] = circleOf(piece);
    // Split at the top and bottom of the circle, where it stops rising or falling.
    const start = angle(sub(a, c));
    const cuts: [number, Vec2][] = [[start, a]];
    for (let turn = Math.floor((start - Math.PI / 2) / Math.PI) + 1; Math.PI / 2 + turn * Math.PI < start + sweep; turn++) {
      const t = Math.PI / 2 + turn * Math.PI;
      cuts.push([t, [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]]);
    }
    cuts.push([start + sweep, piece.ccw ? to : from]);
    for (let w = 0; w + 1 < cuts.length; w++) {
      const [t0, p0] = cuts[w]!, [t1, p1] = cuts[w + 1]!;
      const lo = Math.min(p0[1], p1[1]), hi = Math.max(p0[1], p1[1]);
      if (lo > q[1] || q[1] >= hi) continue;
      const half = Math.cos((t0 + t1) / 2) >= 0 ? 1 : -1;
      const x = c[0] + half * Math.sqrt(Math.max(0, r * r - (q[1] - c[1]) ** 2));
      if (x > q[0]) winding += (p1[1] > p0[1]) === piece.ccw ? 1 : -1;
    }
  });
  return winding !== 0 ? winding > 0 : loopArea2(pieces) < 0;
}

/** A piece of one side's copy as the chain walks it, offset `d` to the left (upstream offset_piece); null for an arc the
 *  distance would shrink to nothing. */
type NewPiece = { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 } | { readonly kind: "arc"; readonly c: Vec2; readonly r: number; readonly a: Vec2; readonly b: Vec2; readonly ccw: boolean };

function newPiece(m: SketchModel, w: Walk, d: number): NewPiece | null {
  const c = curveById(m, w.curve);
  const at = (id: string) => pointById(m, id).pos;
  if (c.type === "line") {
    let p = at(c.start), q = at(c.end);
    if (!w.forward) [p, q] = [q, p];
    const u = unit(sub(q, p));
    if (!u) return null;
    const n = scale(perp(u), d);
    return { kind: "line", a: add(p, n), b: add(q, n) };
  }
  if (c.type === "arc") {
    const cc = at(c.center), pa = at(c.start), pb = at(c.end), r = dist(cc, pa);
    // Walking anticlockwise, left is toward the centre.
    const nr = arcCopyRadius(r, w.forward, d);
    if (nr === null) return null;
    const on = (q: Vec2) => add(cc, scale(unit(sub(q, cc)) ?? [1, 0], nr));
    const [s, e] = w.forward ? [on(pa), on(pb)] : [on(pb), on(pa)];
    return { kind: "arc", c: cc, r: nr, a: s, b: e, ccw: w.forward };
  }
  return null;
}

/** The distance from `q` to a piece's carrier. */
function pieceDist(p: NewPiece, q: Vec2): number {
  if (p.kind === "arc") return Math.abs(dist(q, p.c) - p.r);
  const u = unit(sub(p.b, p.a));
  return u ? Math.abs(cross(sub(q, p.a), u)) : dist(q, p.a);
}

/** The signed distances an offset runs at (upstream offset_runs): the distance as given, the same each way when
 *  symmetric, or an independent distance the other way; the primary side first. */
export function offsetRuns(d: number, symmetric: boolean, distance2: number | null): number[] {
  if (symmetric) return [Math.abs(d), -Math.abs(d)];
  if (distance2 !== null) return [d, -distance2 * Math.sign(d)];
  return [d];
}

/** A point made fixed: the copies' points are held while the sketch solves and moved by the refresh. */
function fixedPoint(m: SketchModel, q: Vec2): string {
  return addPoint(m, q, undefined, true).id;
}

function fixPoint(m: SketchModel, id: string): void {
  const i = m.points.findIndex((p) => p.id === id);
  if (i >= 0) m.points[i] = { ...m.points[i]!, fixed: true };
}

/** A new piece's carrier: a line, or an arc's whole circle (upstream piece_shape). */
function newPieceShape(p: NewPiece): AnalyticShape {
  return p.kind === "line" ? { kind: "line", a: p.a, b: p.b } : { kind: "round", c: p.c, r: p.r, start: 0, sweep: TAU };
}

/** Upstream TOL in sketch_modify.rs. */
const OVERRUN_TOL = 1e-7;

/** How far along a copy the point `at` of its carrier lies: 0 where the copy starts, 1 where it ends, outside those beyond
 *  its ends (upstream along_segment and along_arc: past an arc's end is above 1, whichever end is nearer); null for a copy
 *  without a length. */
function shareAlong(p: NewPiece, at: Vec2): number | null {
  if (p.kind === "line") {
    const run = sub(p.b, p.a), len2 = dot(run, run);
    return len2 > 0 ? dot(sub(at, p.a), run) / len2 : null;
  }
  const from = angle(sub(p.a, p.c));
  const swept = (q: Vec2) => remTau((p.ccw ? 1 : -1) * (angle(sub(q, p.c)) - from));
  const sweep = swept(p.b);
  return sweep > 0 ? swept(at) / sweep : null;
}

/**
 * The walked chain without the arcs its offset at `d` uses up, and the curves beside them (upstream without_used_up_arcs,
 * 7483efe35b, #11251). A fillet whose radius is no larger than the distance has no copy; the copies of the two curves it
 * joins cross before either gets to it, so they meet there in a corner. An arc stays, and the offset is refused as before,
 * where a curve beside it has no copy either, where the two copies don't cross between their own ends, and where too little
 * of the chain would be left.
 */
function withoutUsedUpArcs(m: SketchModel, order: readonly Walk[], closed: boolean, d: number): { kept: Walk[]; beside: ReadonlySet<string> } {
  const whole = { kept: [...order], beside: new Set<string>() };
  const n = order.length;
  const pieces = order.map((w) => newPiece(m, w, d));
  if (pieces.every((p) => p !== null)) return whole;
  /** For an arc without a copy, the pieces before and after it and how far along each they cross. */
  const usedUp = (k: number): { before: number; last: number; after: number; first: number } | null => {
    if (pieces[k] || curveById(m, order[k]!.curve).type !== "arc" || (!closed && (k === 0 || k + 1 === n))) return null;
    const i = (k + n - 1) % n, j = (k + 1) % n, x = pieces[i], y = pieces[j];
    if (i === j || !x || !y) return null;
    // A distance of just the radius: the two copies end where the round had its centre.
    if (dist(x.b, y.a) < OVERRUN_TOL * 10) return { before: i, last: 1, after: j, first: 0 };
    const guess = scale(add(x.b, y.a), 0.5);
    const at = intersections(newPieceShape(x), newPieceShape(y)).sort((p, q) => dist(p, guess) - dist(q, guess))[0];
    const last = at ? shareAlong(x, at) : null, first = at ? shareAlong(y, at) : null;
    const within = (t: number | null): t is number => t !== null && t >= 0 && t <= 1;
    return within(last) && within(first) ? { before: i, last, after: j, first } : null;
  };
  const gone = order.map((_, k) => usedUp(k)), cuts = gone.filter((g) => g !== null);
  // A piece cut at both ends has to have something left between the cuts.
  const eaten = cuts.some((c) => cuts.some((g) => g.before === c.after && c.first >= g.last));
  const kept = order.filter((_, k) => !gone[k]);
  // A closed outline keeps three pieces, an open chain two.
  if (!cuts.length || eaten || kept.length < (closed ? 3 : 2)) return whole;
  return { kept, beside: new Set(cuts.flatMap((g) => [order[g.before]!.curve, order[g.after]!.curve])) };
}

/**
 * The walked chain without the straight pieces its offset at `d` has no room for (upstream without_overrun_lines,
 * 6c157cd66c, #32535). A line whose two neighbours' copies meet before its own copy starts is overrun: a short line across
 * a corner, offset inward by more than it reaches. Its neighbours then meet at their own crossing and the line has no copy,
 * as a corner is trimmed back to the crossing. A line is left out only when both neighbours keep a copy of their own and
 * those copies cross, so an outline too small for the distance as a whole keeps all its pieces and is refused as before.
 * One line goes at a time, and what is left is looked at again. The arcs the distance uses up go before any line
 * (withoutUsedUpArcs), and a line beside one stays: the refresh looks for one curve where the offset left something out.
 */
function withoutOverrunLines(m: SketchModel, walked: readonly Walk[], closed: boolean, d: number): Walk[] {
  const { kept: order, beside } = withoutUsedUpArcs(m, walked, closed, d);
  for (;;) {
    const n = order.length;
    // A closed outline keeps three pieces, an open chain two.
    if (n <= (closed ? 3 : 2)) break;
    const made = order.map((w) => newPiece(m, w, d));
    if (made.some((p) => p === null)) break;
    const pieces = made as NewPiece[];
    // Where the copies of pieces `i` and `j` meet, when they do.
    const meet = (i: number, j: number): Vec2 | undefined => {
      const x = pieces[i]!, y = pieces[j]!;
      if (dist(x.b, y.a) < OVERRUN_TOL * 10) return x.b;
      const guess = scale(add(x.b, y.a), 0.5);
      return intersections(newPieceShape(x), newPieceShape(y)).sort((p, q) => dist(p, guess) - dist(q, guess))[0];
    };
    const before = (k: number) => (k > 0 ? k - 1 : closed ? n - 1 : null);
    const after = (k: number) => (k + 1 < n ? k + 1 : closed ? 0 : null);
    // Whether line `k`'s copy is run over: its joints come out reversed, or meet.
    const overrun = (k: number): boolean => {
      const p = pieces[k]!, i = before(k), j = after(k);
      if (p.kind !== "line" || i === null || j === null) return false;
      const ja = meet(i, k), jb = meet(k, j);
      return ja !== undefined && jb !== undefined && dot(sub(jb, ja), sub(p.b, p.a)) <= OVERRUN_TOL * dist(p.a, p.b);
    };
    let gone = -1;
    for (let k = 0; k < n && gone < 0; k++) {
      const i = before(k), j = after(k);
      if (i === null || j === null || i === j) continue;
      if (overrun(k) && !beside.has(order[k]!.curve) && !overrun(i) && !overrun(j) && intersections(newPieceShape(pieces[i]!), newPieceShape(pieces[j]!)).length > 0) gone = k;
    }
    if (gone < 0) break;
    order.splice(gone, 1);
  }
  return order;
}

/** Builds one side of a chain offset at the signed distance `d` (upstream offset_side): its copies, Parallel constraints
 *  from source lines to their copies, and the association. The corners start at the ends of the offset pieces; the
 *  refresh of this offset alone then puts them where the pieces meet, by the same rules as every later refresh, and
 *  refuses a shape it cannot take. Returns the copies. */
function offsetSide(m: SketchModel, walked: readonly Walk[], closed: boolean, d: number): string[] {
  // The arcs and lines the offset has no room for go first: the offset is of what is left (#11251, #32535).
  const order = withoutOverrunLines(m, walked, closed, d);
  const leftOut = walked.filter((w) => !order.some((k) => k.curve === w.curve) && curveById(m, w.curve).type === "arc").map((w) => w.curve);
  const pieces = order.map((w) => newPiece(m, w, d) ?? fail("the offset collapses an arc"));
  const n = pieces.length;
  const corners = closed ? pieces.map((pc) => pc.a) : [...pieces.map((pc) => pc.a), pieces[n - 1]!.b];
  for (const q of corners) if (!q.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) fail("the offset leaves the modelling range");
  const pts = corners.map((q) => fixedPoint(m, q));
  const made: string[] = [];
  pieces.forEach((pc, k) => {
    const pa = pts[k]!, pb = pts[closed ? (k + 1) % n : k + 1]!;
    const source = order[k]!.curve;
    if (pc.kind === "line") {
      const l = addLine(m, pa, pb);
      addConstraint(m, { kind: "parallel", a: source, b: l.id });
      made.push(l.id);
    } else {
      // The arc's own ends, on its circle, until the refresh moves them to the corners. A copy runs anticlockwise, a
      // clockwise arc's too, as upstream offset_side builds it.
      const a = pc.ccw ? addArc(m, { pos: pc.c }, { pos: pc.a, ref: pa }, { pos: pc.b, ref: pb }) : addArc(m, { pos: pc.c }, { pos: pc.b, ref: pb }, { pos: pc.a, ref: pa });
      fixPoint(m, a.center);
      made.push(a.id);
    }
  });
  const o: OffsetChain = { sources: order.map((w) => ({ ...w })), outputs: made, distance: d, closed, ...(leftOut.length ? { leftOut } : {}) };
  (m.offsets ??= []).push(o);
  refreshOffsets(m, o);
  return made;
}

/** The validated params of sketch.offset. */
interface OffsetParams {
  readonly curves: readonly string[];
  /** Signed, flip applied. */
  readonly distance: number;
  readonly side: Vec2 | null;
  readonly chain: boolean;
  readonly symmetric: boolean;
  readonly distance2: number | null;
}

const NOT_PORTED = "(expressions and parameters are not ported yet: give a number in mm)";

function lengthArg(p: Record<string, unknown>, key: string, positive: boolean): number {
  const v = p[key];
  if (typeof v === "string") fail(`\`${key}\` must be a number in mm ${NOT_PORTED}`);
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) <= 1e-9 || Math.abs(v) > MODEL_RANGE_MM || (positive && v < 0)) fail(`\`${key}\` must be a ${positive ? "positive " : "finite nonzero "}length within the sketch bounds`);
  return v as number;
}

/** sketch.offset's params, checked as upstream's offset does before it changes anything. */
export function offsetParams(p: Record<string, unknown>): OffsetParams {
  const ids = p["curves"];
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_OFFSET_CURVES || !ids.every((x) => typeof x === "string")) fail(`\`curves\` must list 1…${MAX_OFFSET_CURVES} curves`);
  const value = lengthArg(p, "distance", false);
  const distance = p["flip"] === true ? -value : value;
  const sideV = p["side"];
  const side = sideV === undefined || sideV === null ? null : Array.isArray(sideV) && sideV.length === 2 && sideV.every((x) => typeof x === "number" && Number.isFinite(x)) ? ([sideV[0], sideV[1]] as Vec2) : fail("`side` must be [x, y] in mm");
  const dir = typeof p["direction"] === "string" ? p["direction"].toLowerCase() : undefined;
  let symmetric: boolean;
  if (dir === undefined || dir === "positive" || dir === "one_side") symmetric = p["symmetric"] === true;
  else if (dir === "symmetric") symmetric = true;
  else if (dir === "negative" || dir === "reverse" || dir === "flip") return fail("an offset has no negative direction: give a negative `distance`, or a `side` to offset toward");
  else return fail(`unknown direction \`${dir}\` (one_side, symmetric)`);
  const distance2 = p["distance2"] !== undefined && p["distance2"] !== null ? lengthArg(p, "distance2", true) : null;
  if (symmetric && distance2 !== null) fail("give `distance2` or `symmetric`, not both");
  if (symmetric && side) fail("`symmetric` offsets both sides, so `side` has no side left to pick: drop one of them");
  const instances = p["instances"];
  if (instances !== undefined && instances !== null && instances !== 1) fail("`instances` above 1 (offsets stacked one behind another) is not ported yet");
  for (const key of ["param", "param2"]) if (p[key] !== undefined && p[key] !== null) fail(`\`${key}\` names a parameter ${NOT_PORTED}`);
  return { curves: ids as string[], distance, side, chain: p["chain"] !== false, symmetric, distance2 };
}

/**
 * sketch.offset (upstream offset): every connected group of the picked curves offset as one chain (with `chain`, the
 * whole chain each picked curve is in), on one side by the distance's sign or toward `side`, or on both sides
 * (`symmetric`, `distance2`). A circle is offset concentrically. Each side is an association with its own offset dimension.
 * With `construction` every copy is construction geometry, and stays so when the offset is rebuilt (upstream ff0fabc675).
 * Throws RangeError, changing nothing the caller keeps, when the shape cannot take the offset. Returns the sides.
 */
export function applyOffset(m: SketchModel, p: Record<string, unknown>): OffsetSide[] {
  const o = offsetParams(p);
  for (const id of o.curves) {
    const c = m.curves.find((x) => x.id === id) ?? fail(`unknown curve \`${id}\``);
    if (c.type !== "line" && c.type !== "arc" && c.type !== "circle") fail(`\`${id}\` is a free-form curve: offsets of free-form curves are not ported yet`);
  }
  refuseEndless(m, o.curves, "sketch.construction_line with mode parallel and infinite: true draws one beside it");
  // The pool is frozen before any copy is made, so a later group cannot walk an earlier group's copies.
  const eligible = m.curves.map((c) => c.id);
  let pending = [...o.curves];
  const sides: OffsetSide[] = [];
  const held = m.offsets?.length ?? 0;
  while (pending.length) {
    const { made, sources } = offsetGroup(m, pending, eligible, o);
    const before = pending.length;
    pending = pending.filter((id) => !sources.includes(id));
    if (pending.length === before) fail("offset did not consume its source selection");
    sides.push(...made);
  }
  if (p["construction"] === true) {
    for (const side of sides) for (const id of side.curves) curveById(m, id).construction = true;
    if (m.offsets) m.offsets = m.offsets.map((x, i) => (i < held ? x : { ...x, construction: true }));
  }
  return sides;
}

/** Every side of one connected source group (upstream offset_group and offset_rung), with the sources it consumed. */
function offsetGroup(m: SketchModel, ids: readonly string[], eligible: readonly string[], o: OffsetParams): { made: OffsetSide[]; sources: string[] } {
  const first = curveById(m, ids[0]!);
  const dimension = (curves: readonly string[], d: number): string => addConstraint(m, { kind: "offset_distance", curve: curves[0]!, value: Math.abs(d), reverse: d < 0 }).id;
  if (first.type === "circle") {
    // Concentric: both sides are a smaller circle and a larger one; the one toward the centre still has to have a size.
    const c = pointById(m, first.center).pos, r = first.r, d0 = o.distance;
    const grow = o.side ? dist(o.side, c) > r : d0 < 0;
    const radii = o.symmetric ? [r - Math.abs(d0), r + Math.abs(d0)] : o.distance2 !== null ? (grow ? [r + Math.abs(d0), r - o.distance2] : [r - Math.abs(d0), r + o.distance2]) : [grow ? r + Math.abs(d0) : r - Math.abs(d0)];
    const made: OffsetSide[] = [];
    for (const nr of radii) {
      if (!(nr > 1e-9) || nr > MODEL_RANGE_MM) fail("the offset circle would have no size");
      const out = addCircle(m, { pos: c, ref: first.center }, nr);
      (m.offsets ??= []).push({ sources: [{ curve: first.id, forward: true }], outputs: [out.id], distance: r - nr, closed: true });
      made.push({ distance: r - nr, curves: [out.id], dimension: dimension([out.id], r - nr), instance: 1 });
    }
    return { made, sources: [first.id] };
  }
  const pool = o.chain ? eligible.filter((id) => curveById(m, id).construction === first.construction && !isEndless(curveById(m, id))) : [...ids];
  const { order, closed } = chainOf(m, first.id, pool);
  for (const w of order) {
    const t = curveById(m, w.curve).type;
    if (t !== "line" && t !== "arc") fail(`\`${w.curve}\` is a free-form curve: offsets of free-form curves are not ported yet`);
  }
  // Side: toward `side`, else the sign. A chain of lines and arcs answers for itself; one curve says directly which side
  // `side` is on (the half-plane of a line; inside or outside an arc's circle).
  let d = o.distance;
  if (o.side) {
    const q = o.side;
    const chained = order.length > 1 ? chainSide(m, order, closed, q) : null;
    const forward = order.find((w) => w.curve === first.id)?.forward ?? true;
    let left = chained;
    if (left === null && first.type === "line") {
      const a = pointById(m, first.start).pos, b = pointById(m, first.end).pos;
      const [from, way] = forward ? [a, sub(b, a)] : [b, sub(a, b)];
      left = cross(way, sub(q, from)) >= 0;
    } else if (left === null && first.type === "arc") {
      const cc = pointById(m, first.center).pos, a = pointById(m, first.start).pos;
      left = (dist(q, cc) <= dist(cc, a)) === forward;
    }
    if (left === null) {
      const at = (dd: number) => {
        const pc = newPiece(m, { curve: first.id, forward }, dd);
        return pc ? pieceDist(pc, q) : Infinity;
      };
      left = at(Math.abs(d)) <= at(-Math.abs(d));
    }
    d = left ? Math.abs(d) : -Math.abs(d);
  }
  const made: OffsetSide[] = [];
  // A rounded convex outline's copy keeps its corner arcs' ids while a deep offset retires them (upstream
  // convex_offset_supported). Its boundary is the sources', which no side changes.
  const convex = closed ? convexBoundary(lookupOf(m), order) : null;
  for (const dd of offsetRuns(d, o.symmetric, o.distance2)) {
    if (convex) {
      const { curves, anchor } = offsetConvexSide(m, order, convex, dd);
      made.push({ distance: dd, curves, dimension: dimension([anchor], dd), instance: 1 });
      continue;
    }
    const curves = offsetSide(m, order, closed, dd);
    made.push({ distance: dd, curves, dimension: dimension(curves, dd), instance: 1 });
  }
  return { made, sources: order.map((w) => w.curve) };
}

/** The sides of the offsets whose copies are among `curves` (an offset step's reply), from a sketch or a step's record. */
export function offsetSides(m: { readonly offsets?: readonly OffsetChain[]; readonly constraints: readonly SketchConstraint[] }, curves: readonly string[]): OffsetSide[] {
  const made = new Set(curves);
  return (m.offsets ?? [])
    .filter((o) => o.outputs.some((id) => made.has(id)))
    .map((o) => {
      const dim = m.constraints.find((c) => c.kind.kind === "offset_distance" && o.outputs.includes(c.kind.curve));
      return { distance: o.distance, curves: [...o.outputs], ...(dim ? { dimension: dim.id } : {}), instance: 1 };
    });
}

/** Offset associations as a step recorded them (sketchops.ts SketchDecision), checked as a log written by hand may carry
 *  anything: each names curves the sketch has, copies no other offset owns, and a finite distance. Throws RangeError. */
export function placeOffsets(m: SketchModel, recorded: readonly OffsetChain[], owned: ReadonlySet<string>): void {
  const curve = (id: unknown) => (typeof id === "string" && m.curves.some((c) => c.id === id) ? id : fail(`the recorded offset names no curve ${JSON.stringify(id)}`));
  for (const o of recorded) {
    if (o === null || typeof o !== "object") fail("the recorded offset is not an offset association");
    const roles = (o as { roles?: unknown }).roles;
    const roleOk = (r: unknown): r is OffsetRole => {
      const x = r as Partial<OffsetRole> | null;
      return x !== null && typeof x === "object" && typeof x.output === "string" && (x.kind === "line" || x.kind === "arc") && typeof x.start === "string" && typeof x.end === "string" && typeof x.retired === "boolean" && m.points.some((p) => p.id === x.start) && m.points.some((p) => p.id === x.end);
    };
    const ok = o !== null && typeof o === "object" && Array.isArray(o.sources) && Array.isArray(o.outputs) && o.sources.length > 0 && typeof o.distance === "number" && Number.isFinite(o.distance) && typeof o.closed === "boolean"
      && (roles === undefined ? o.sources.length === o.outputs.length : Array.isArray(roles) && roles.length === o.sources.length && roles.every(roleOk) && o.outputs.length === roles.filter((r) => !(r as OffsetRole).retired).length);
    if (!ok) fail("the recorded offset is not an offset association");
    if (!o.sources.every((s) => s !== null && typeof s === "object" && typeof s.forward === "boolean")) fail("the recorded offset is not an offset association");
    const sources = o.sources.map((s) => ({ curve: curve(s.curve), forward: s.forward }));
    const outputs = o.outputs.map(curve);
    // The copies are curves this step made, never a source and never another offset's: a log written by hand cannot make
    // an offset rewrite a curve it does not own.
    if (outputs.some((id) => !owned.has(id))) fail("a recorded offset copy is not a curve its step made");
    if (new Set(outputs).size !== outputs.length || outputs.some((id) => sources.some((s) => s.curve === id))) fail("a recorded offset copies a curve onto itself");
    if (outputs.some((id) => offsetOf(m, id))) fail("a recorded offset copy belongs to another offset");
    if (roles !== undefined) {
      const rs = roles as OffsetRole[];
      const live = rs.filter((r) => !r.retired);
      if (live.some((r, i) => r.output !== outputs[i] || curveById(m, r.output).type !== r.kind)) fail("the recorded offset's roles do not match its copies");
      if (rs.some((r) => r.retired && m.curves.some((c) => c.id === r.output))) fail("the recorded offset's retired corner is in the sketch");
    }
    const left: unknown = o.leftOut;
    if (left !== undefined && !(Array.isArray(left) && left.length <= MAX_OFFSET_CURVES && left.every((id) => typeof id === "string"))) fail("the recorded offset's left out arcs are no curve ids");
    // One deleted by an earlier step since has no room to ask for.
    const leftOut = ((left ?? []) as string[]).filter((id) => m.curves.some((c) => c.id === id));
    const placed: OffsetChain = { sources, outputs, distance: o.distance, closed: o.closed, ...(roles ? { roles: structuredClone(roles as OffsetRole[]) } : {}), ...(o.construction === true ? { construction: true } : {}), ...(leftOut.length ? { leftOut } : {}) };
    (m.offsets ??= []).push(placed);
    if (placed.closed) keepSide(m, placed);
  }
}

/**
 * A closed offset placed again keeps its inside or outside when its loop now runs round the other way (NuoCAD; upstream
 * keeps the walk-relative distance alone and has no test of it): a sketch moved to a plane that faces the other way
 * (Redefine Sketch Plane onto a bottom face, or with `flip`) mirrors what it projects in its own coordinates, so a projected
 * loop walked anticlockwise is walked clockwise, and each projected arc (stored anticlockwise) has its ends swapped. The
 * walk is read again in the recorded order from where the sources now are; a copy arc whose source is now walked the other
 * way swaps its ends too, so the copy's corners stay shared as they were. The copies' recorded corners still run the way
 * the loop did when the offset was made (a copy runs the way its source does): when the loop now runs the other way, the
 * signed distance (left of the walk) and its dimension's `reverse` turn over with it. Left as recorded when the sources no
 * longer close in that order or a loop has no area to tell its way round by.
 */
function keepSide(m: SketchModel, o: OffsetChain): void {
  const sources = rewalk(m, o.sources);
  if (!sources) return;
  const copies: Walk[] = o.roles
    ? o.roles.flatMap((r, i) => (r.retired ? [] : [{ curve: r.output, forward: r.kind === "line" || o.sources[i]!.forward }]))
    : o.outputs.map((id, i) => ({ curve: id, forward: typeOf(m, id) === "line" || o.sources[i]!.forward }));
  const made = walkArea2(m, copies), now = walkArea2(m, sources);
  if (made === null || now === null) return;
  const copyOf = (i: number) => (o.roles ? o.roles[i]!.output : o.outputs[i]!);
  sources.forEach((s, i) => {
    if (s.forward === o.sources[i]!.forward) return;
    const k = m.curves.findIndex((c) => c.id === copyOf(i));
    const c = m.curves[k];
    if (c?.type === "arc") m.curves[k] = { ...c, start: c.end, end: c.start };
  });
  (o as { sources: readonly OffsetSource[] }).sources = sources;
  if (Math.sign(now) === Math.sign(made)) return;
  o.distance = -o.distance;
  const owned = new Set([...o.outputs, ...(o.roles ?? []).map((r) => r.output)]);
  m.constraints = m.constraints.map((c) => (c.kind.kind === "offset_distance" && owned.has(c.kind.curve) ? { ...c, kind: { ...c.kind, reverse: !c.kind.reverse } } : c));
}

/** A closed chain's sources in their recorded order, each walked the way that meets its neighbours where the sources now
 *  are (ends meet as chainOf's do); a curve whose ends meet its neighbours either way keeps its recorded way. Null when the
 *  sources no longer close in that order, or one has no ends. */
function rewalk(m: SketchModel, recorded: readonly OffsetSource[]): OffsetSource[] | null {
  const groups = coincidentGroups(m);
  const root = (p: string) => groups.get(p) ?? p;
  const same = (a: string, b: string) => a === b || root(a) === root(b) || dist(pointById(m, a).pos, pointById(m, b).pos) <= ENDPOINT_JOIN;
  const ends: [string, string][] = [];
  for (const s of recorded) {
    const c = m.curves.find((x) => x.id === s.curve);
    const e = c ? curveEnds(c) : null;
    if (!e) return null;
    ends.push(e);
  }
  const n = recorded.length;
  const walkEnd = (j: number, forward: boolean) => (forward ? ends[j]![1] : ends[j]![0]);
  const out: OffsetSource[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = ends[i]!, next = ends[(i + 1) % n]!, prev = ends[(i + n - 1) % n]!;
    // Walked forward, it leaves its start where the previous curve's walk ends and reaches the next curve at its end.
    const from = (p: string) => (i === 0 ? prev.some((q) => same(p, q)) : same(p, walkEnd(i - 1, out[i - 1]!.forward)));
    const fwd = next.some((q) => same(b, q)) && from(a);
    const back = next.some((q) => same(a, q)) && from(b);
    if (!fwd && !back) return null;
    out.push({ curve: recorded[i]!.curve, forward: fwd && back ? recorded[i]!.forward : fwd });
  }
  return same(walkEnd(n - 1, out[n - 1]!.forward), out[0]!.forward ? ends[0]![0] : ends[0]![1]) ? out : null;
}

// ------------------------------------------------------------------------------------------------------------------
// What other tools do with an offset (upstream release_offsets, release_trim_offsets, release_corner_offsets,
// refuse_offset_ends, refuse_offset_corner, prune_offsets_for_removed_curves, transform_in_place's fixed points).

const typeOf = (m: SketchModel, id: string) => m.curves.find((c) => c.id === id)?.type;
const lineOrArc = (m: SketchModel, id: string) => {
  const t = typeOf(m, id);
  return t === "line" || t === "arc";
};
const family = (m: SketchModel, id: string) => {
  const t = typeOf(m, id);
  return t === "line" ? "line" : t === "arc" || t === "circle" ? "round" : null;
};

/** Lets go of points the released copies held (called once their offsets are out of `m.offsets`): each copy point no
 *  copy of an offset still in the sketch owns. Only offsets fix points this way (a user's fix is a constraint), so a
 *  point another curve shares is let go too. */
function unfixPoints(m: SketchModel, outputs: ReadonlySet<string>): void {
  const pts = new Set(m.curves.filter((c) => outputs.has(c.id)).flatMap(ownPoints));
  const held = outputPoints(m);
  m.points = m.points.map((p) => (pts.has(p.id) && p.id !== "origin" && !held.has(p.id) && p.fixed ? { ...p, fixed: false } : p));
}

/**
 * Releases offsets into ordinary curves that still follow their sources (upstream release_offsets): each line stays
 * parallel to its source at the offset's distance, as a point-line dimension, and each arc or circle stays concentric
 * with its source with the gap between their radii dimensioned. The first of these dimensions takes the offset dimension's
 * id, which goes; without one the stored distance holds. Returns the released copies, sorted.
 */
export function releaseOffsets(m: SketchModel, which: readonly OffsetChain[]): string[] {
  const released: string[] = [];
  for (const o of which) {
    m.offsets = (m.offsets ?? []).filter((x) => x !== o);
    const dims = m.constraints.filter((c) => c.kind.kind === "offset_distance" && o.outputs.includes(c.kind.curve));
    const dim = dims[0];
    const value = dim && dim.kind.kind === "offset_distance" ? dim.kind.value : Math.abs(o.distance);
    m.constraints = m.constraints.filter((c) => !dims.includes(c));
    unfixPoints(m, new Set(o.outputs));
    if (o.roles) {
      // A rounded outline's copy is set free as it stands (upstream break_offset_topology); its Parallels stay.
      released.push(...o.outputs);
      continue;
    }
    o.sources.forEach((s, i) => {
      const out = curveById(m, o.outputs[i]!), src = curveById(m, s.curve);
      let kind: SketchConstraint["kind"];
      if (out.type === "line") {
        if (!m.constraints.some((c) => c.kind.kind === "parallel" && ((c.kind.a === s.curve && c.kind.b === out.id) || (c.kind.a === out.id && c.kind.b === s.curve)))) addConstraint(m, { kind: "parallel", a: s.curve, b: out.id });
        kind = { kind: "point_line_distance", point: out.start, curve: s.curve, value };
      } else {
        if (out.type === "arc" && (src.type === "arc" || src.type === "circle") && out.center !== src.center) addConstraint(m, { kind: "concentric", a: s.curve, b: out.id });
        kind = { kind: "radius_gap", a: s.curve, b: out.id, value };
      }
      const k = addConstraint(m, kind);
      if (i === 0 && dim) {
        const at = m.constraints.indexOf(k);
        m.constraints[at] = { ...k, id: dim.id, ...(dim.textAt ? { textAt: dim.textAt } : {}) };
      }
    });
    released.push(...o.outputs);
  }
  return released.sort();
}

/**
 * Lets the offset that made curve `id` go (upstream break_ordinary_offset): its curves stay where they are, free of their
 * sources and of its distance. A centre they share with a curve outside the offset is theirs alone from now on. Returns
 * its curves.
 */
export function breakOffset(m: SketchModel, id: string): string[] {
  const o = offsetOf(m, id);
  if (!o) throw new RangeError(`\`${curveById(m, id).id}\` was not made by an offset`);
  m.offsets = (m.offsets ?? []).filter((x) => x !== o);
  const outputs = new Set(o.outputs);
  m.constraints = m.constraints.filter((c) => !(c.kind.kind === "offset_distance" && outputs.has(c.kind.curve)));
  const others = new Set(m.curves.filter((c) => !outputs.has(c.id)).flatMap(curvePoints));
  const apart = new Map<string, string>();
  m.curves = m.curves.map((c) => {
    if (!outputs.has(c.id) || (c.type !== "circle" && c.type !== "arc") || !others.has(c.center)) return c;
    if (!apart.has(c.center)) apart.set(c.center, addPoint(m, pointById(m, c.center).pos).id);
    return { ...c, center: apart.get(c.center)! };
  });
  unfixPoints(m, outputs);
  return [...o.outputs];
}

/**
 * Before Trim cuts curve `id` (upstream release_trim_offsets): trimming a piece of an offset's copy releases the whole
 * copy when it is made of lines and arcs, or is one curve; trimming a source releases its offsets when they are all lines
 * or all round. Then a copy that is still an offset is refused (upstream refuse_offset_ends): its ends follow its source.
 */
export function releaseForTrim(m: SketchModel, id: string): string[] {
  if (!m.offsets?.length || !family(m, id)) return [];
  const affected = m.offsets.filter((o) => {
    const first = family(m, o.sources[0]?.curve ?? "");
    const oneFamily = first !== null && o.sources.every((s, i) => family(m, s.curve) === first && family(m, o.outputs[i]!) === first);
    const ofSource = o.sources.some((s) => s.curve === id), ofCopy = o.outputs.includes(id);
    const linesAndArcs = o.outputs.every((x) => lineOrArc(m, x)) && o.sources.every((s) => lineOrArc(m, s.curve));
    if (o.roles) return ofSource || ofCopy; // b7368420c (#19109): a rounded outline's copy is released before a trim too
    return o.sources.length === o.outputs.length && ((oneFamily && (ofSource || (ofCopy && o.sources.length === 1))) || (ofCopy && linesAndArcs));
  });
  const released = releaseOffsets(m, affected);
  refuseOffsetEnds(m, id, "trim");
  return released;
}

/** Extend, Break and an unreleasable Trim refuse a copy (upstream refuse_offset_ends): its ends are rebuilt from its
 *  source on every solve, so a new end there would be pulled straight back. */
export function refuseOffsetEnds(m: SketchModel, id: string, what: "trim" | "extend" | "break"): void {
  if (offsetOf(m, id)) fail(`\`${id}\` is an offset, and its ends follow its source curves: ${what} the source curves instead, or delete the offset and draw the curve again`);
}

/**
 * A fillet or chamfer at a corner of an offset's copy releases the offset first (upstream release_corner_offsets, #8903),
 * when its sources and copies are all lines and arcs; a copy that is still an offset is refused (refuse_offset_corner):
 * its corners follow its source. `curves` are the curves meeting at the corners.
 */
export function releaseCornerOffsets(m: SketchModel, curves: readonly string[]): string[] {
  if (!m.offsets?.length) return [];
  const affected = m.offsets.filter((o) => !o.roles && o.sources.length === o.outputs.length && o.outputs.some((x) => curves.includes(x)) && o.outputs.every((x) => lineOrArc(m, x)) && o.sources.every((s) => lineOrArc(m, s.curve)));
  const released = releaseOffsets(m, affected);
  const still = curves.find((c) => offsetOf(m, c));
  if (still) fail(`\`${still}\` is an offset, and its corners follow its source curves: round or cut the source corners before offsetting`);
  return released;
}

/**
 * Before a delete takes `removed` curves away (upstream release_offsets_following, e0c81dbd39 and 88d156f2de): each
 * offset that follows one of them is released, its copies staying where they are as ordinary curves, with their distance
 * dimension gone and the points it held let go, as when one of its own curves is deleted. Unlike Trim's release
 * (releaseOffsets) nothing ties the copies to the sources that stay. Copies deleted in the same call lose their dimension
 * too. Returns the released copies, sorted.
 */
export function releaseOffsetsFollowing(m: SketchModel, removed: ReadonlySet<string>): string[] {
  if (!m.offsets?.length) return [];
  const following = m.offsets.filter((o) => o.sources.some((s) => removed.has(s.curve)));
  const released = new Set(following.flatMap((o) => [...o.outputs, ...(o.roles ?? []).map((r) => r.output)]));
  if (!released.size) return [];
  m.offsets = m.offsets.filter((o) => !following.includes(o));
  m.constraints = m.constraints.filter((c) => !(c.kind.kind === "offset_distance" && released.has(c.kind.curve)));
  unfixPoints(m, released);
  if (!m.offsets.length) delete m.offsets;
  return [...released].sort();
}

/**
 * After a delete or a Trim (upstream prune_offsets_for_removed_curves): an offset whose copy lost a curve goes, its
 * surviving copies becoming ordinary curves with the points it held let go and its dimension removed. An offset whose
 * source is gone cannot follow it: a delete released it before (releaseOffsetsFollowing), so this refuses only a Trim
 * that takes a whole source away, naming the copies to delete with it. An arc the offset left out may go: the offset then
 * has none to make room for.
 */
export function pruneOffsets(m: SketchModel): void {
  if (!m.offsets?.length) return;
  const have = new Set(m.curves.map((c) => c.id));
  const broken = m.offsets.filter((o) => o.outputs.some((id) => !have.has(id)));
  for (const o of broken) {
    m.offsets = m.offsets!.filter((x) => x !== o);
    m.constraints = m.constraints.filter((c) => !(c.kind.kind === "offset_distance" && o.outputs.includes(c.kind.curve)));
    unfixPoints(m, new Set(o.outputs));
  }
  const orphan = m.offsets!.find((o) => o.sources.some((s) => !have.has(s.curve)));
  if (orphan) fail(`${orphan.outputs.join(", ")} ${orphan.outputs.length === 1 ? "is an offset" : "are an offset"} of curves this would remove: delete ${orphan.outputs.length === 1 ? "it" : "them"} too`);
  m.offsets = m.offsets!.map((o) => {
    if (!o.leftOut?.some((id) => !have.has(id))) return o;
    const { leftOut, ...rest } = o, left = leftOut.filter((id) => have.has(id));
    return left.length ? { ...rest, leftOut: left } : rest;
  });
  if (!m.offsets.length) delete m.offsets;
}

/** Move refuses a copy's points unless all its sources move too (upstream transform_in_place: a fixed point cannot move;
 *  NuoCAD lets a copy go with its sources, where it would follow them anyway). */
export function refuseMovingCopies(m: SketchModel, curves: readonly string[], points: readonly string[]): void {
  if (!m.offsets?.length) return;
  const moving = new Set(curves);
  const pts = new Set([...points, ...m.curves.filter((c) => moving.has(c.id)).flatMap(ownPoints)]);
  for (const o of m.offsets) {
    if (o.sources.every((s) => moving.has(s.curve))) continue;
    const id = o.outputs.find((x) => moving.has(x) || ownPoints(m.curves.find((c) => c.id === x)).some((p) => pts.has(p)));
    if (id) fail(`\`${id}\` is an offset and follows its source curves: move ${o.sources.map((s) => s.curve).join(", ")} instead`);
  }
}

/** The curves meeting at fillet or chamfer corners, each a point (the curves ending on it) or `a` and `b`, as upstream's
 *  release_corner_offsets reads them; unknown references are left to the corner's own checks. */
export function cornerCurves(m: SketchModel, corners: readonly { point?: string; a?: string; b?: string }[]): string[] {
  const out: string[] = [];
  for (const q of corners) {
    if (q.point !== undefined) {
      const p = resolvePoint(m, q.point);
      // The curves ending there: a centre on the point is no corner (an offset circle shares its source's).
      if (p) out.push(...m.curves.filter((c) => curveEnds(c)?.includes(p)).map((c) => c.id));
    } else out.push(...[q.a, q.b].filter((x): x is string => typeof x === "string"));
  }
  return out;
}

/**
 * A new `distance` or `distance2` for an offset step, as a value edit of what the step recorded (upstream's parameter
 * change of the offset's dimension): each recorded side keeps its copies and ids and takes its new distance, the side
 * it went kept. A side is told by its distance's size: `distance`'s or `distance2`'s. Undefined when the edit is no value
 * edit (the sign of `distance` changes, `distance2` comes or goes, or the two sizes were equal and now differ): the step
 * then runs again.
 */
export function offsetValueEdit<T extends { readonly constraints: readonly SketchConstraint[]; readonly offsets?: readonly OffsetChain[] }>(d: T, was: Record<string, unknown>, now: Record<string, unknown>): T | undefined {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v !== 0 ? v : undefined);
  const d0 = num(was["distance"]), d1 = num(now["distance"]);
  const e0 = was["distance2"] === undefined ? undefined : num(was["distance2"]), e1 = now["distance2"] === undefined ? undefined : num(now["distance2"]);
  if (d0 === undefined || d1 === undefined || Math.sign(d0) !== Math.sign(d1) || (was["distance2"] === undefined) !== (now["distance2"] === undefined)) return undefined;
  if (was["distance2"] !== undefined && (e0 === undefined || e1 === undefined || e0 < 0 || e1 < 0)) return undefined;
  // One tolerance tells the sides apart here and in size(): sizes within it are one size, its side unknown.
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  if (!d.offsets?.length || (e0 !== undefined && same(Math.abs(d0), e0) && !same(Math.abs(d1), e1!))) return undefined;
  const size = (old: number): number | undefined => (same(Math.abs(old), Math.abs(d0)) ? Math.abs(d1) : e0 !== undefined && same(Math.abs(old), e0) ? e1 : undefined);
  const offsets: OffsetChain[] = [];
  for (const o of d.offsets) {
    const v = size(o.distance);
    if (v === undefined) return undefined;
    offsets.push({ ...structuredClone(o), distance: Math.sign(o.distance) * v });
  }
  const constraints = d.constraints.map((c) => {
    if (c.kind.kind !== "offset_distance") return c;
    const k = c.kind;
    const i = d.offsets!.findIndex((o) => o.outputs.includes(k.curve) || o.roles?.some((r) => r.output === k.curve));
    return i < 0 ? c : { ...c, kind: { ...k, value: Math.abs(offsets[i]!.distance) } };
  });
  return { ...d, constraints, offsets };
}

// ------------------------------------------------------------------------------------------------------------------
// Rounded convex outlines (upstream crates/sketch/src/offset_topology.rs: convex_boundary, Boundary::build, max_dot,
// arc_projection, arc_against_arc, add_convex_offset, refresh_convex_offset, break_offset_topology).

interface SrcArc {
  readonly c: Vec2;
  readonly r: number;
  readonly start: number;
  readonly sweep: number;
}
/** A source of a convex boundary as walked: its ends, and its arc (a turn the loop's own way). */
interface Src {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly arc: SrcArc | null;
}
interface Boundary {
  readonly src: readonly Src[];
  readonly orientation: number;
  readonly pad: number;
}
/** A piece of the copy: its ends, its arc (the source's angles, its own radius) and whether it is retired. */
interface Span {
  a: Vec2;
  b: Vec2;
  readonly arc: SrcArc | null;
  readonly retired: boolean;
}

const fromAngle = (t: number): Vec2 => [Math.cos(t), Math.sin(t)];
const angleIn = (t: number, arc: SrcArc) => remTau(t - arc.start) <= arc.sweep + 1e-12;
function maxDot(v: Vec2, arc: SrcArc): number {
  let value = Math.max(dot(v, fromAngle(arc.start)), dot(v, fromAngle(arc.start + arc.sweep)));
  if (angleIn(angle(v), arc)) value = Math.max(value, Math.hypot(...v));
  return value;
}
const arcProjection = (arc: SrcArc, n: Vec2) => dot(arc.c, n) + arc.r * maxDot(n, arc);
function arcAgainstArc(output: SrcArc, source: SrcArc): number {
  const delta = sub(output.c, source.c);
  const candidates = [source.start, source.start + source.sweep];
  for (const t of [output.start, output.start + output.sweep, angle(delta)]) if (angleIn(t, source)) candidates.push(t);
  for (const phi of [output.start, output.start + output.sweep]) {
    const t = angle(add(delta, scale(fromAngle(phi), output.r)));
    if (angleIn(t, source)) candidates.push(t);
  }
  return Math.max(...candidates.map((t) => dot(delta, fromAngle(t)) + output.r * maxDot(fromAngle(t), output)));
}

/**
 * A closed chain that is a rounded convex outline (upstream convex_boundary): 3 to 512 lines and arcs, at least three
 * lines, each arc turning the loop's own way, tangent at every joint, turning once round in all. Null for any other chain.
 */
function convexBoundary(lk: Lookup, sources: readonly OffsetSource[]): Boundary | null {
  if (sources.length < 3 || sources.length > 512) return null;
  if (new Set(sources.map((s) => s.curve)).size !== sources.length) fail("duplicate convex offset source");
  const src: Src[] = [];
  const at = (id: string) => lk.points.get(id) ?? fail("an offset source vanished or changed shape");
  for (const s of sources) {
    const c = lk.curves.get(s.curve) ?? fail("an offset source vanished or changed shape");
    let piece: Src;
    if (c.type === "line") {
      const a = at(c.start), b = at(c.end);
      piece = s.forward ? { a, b, arc: null } : { a: b, b: a, arc: null };
    } else if (c.type === "arc") {
      const ctr = at(c.center), a = at(c.start), b = at(c.end), r = dist(ctr, a), start = angle(sub(a, ctr)), sweep = remTau(angle(sub(b, ctr)) - start);
      if (!(r > 1e-9) || !(sweep > 1e-9) || Math.abs(dist(ctr, b) - r) > 1e-6) return null;
      const arc = { c: ctr, r, start, sweep };
      piece = s.forward ? { a, b, arc } : { a: b, b: a, arc };
    } else return null;
    if (![...piece.a, ...piece.b].every(Number.isFinite) || dist(piece.a, piece.b) <= 1e-9) return null;
    src.push(piece);
  }
  const n = src.length, origin = src[0]!.a;
  const size = Math.max(1, ...src.flatMap((p) => [dist(p.a, origin), dist(p.b, origin)]));
  const pad = 1e-7 + 256 * Number.EPSILON * size;
  if (!(pad < 0.002)) fail("convex offset coordinate precision exceeds certificate");
  let area = 0;
  for (let i = 0; i < n; i++) {
    const p = src[i]!;
    if (dist(p.b, src[(i + 1) % n]!.a) > pad) return null;
    const a = sub(p.a, origin), b = sub(p.b, origin);
    area += 0.5 * cross(a, b);
    if (p.arc) {
      const sweep = sources[i]!.forward ? p.arc.sweep : -p.arc.sweep;
      area += 0.5 * p.arc.r * p.arc.r * (sweep - Math.sin(sweep));
    }
  }
  if (!Number.isFinite(area) || Math.abs(area) <= pad * size) return null;
  const orientation = Math.sign(area);
  const tangent = (p: Src, end: boolean): Vec2 | null => (p.arc ? (unit(sub(end ? p.b : p.a, p.arc.c)) ? scale(perp(unit(sub(end ? p.b : p.a, p.arc.c))!), orientation) : null) : unit(sub(p.b, p.a)));
  let turn = 0, lines = 0;
  for (let i = 0; i < n; i++) {
    const p = src[i]!;
    if (p.arc) {
      if (orientation > 0 ? !sources[i]!.forward : sources[i]!.forward) return null;
      turn += p.arc.sweep;
    } else lines++;
    const end = tangent(p, true) ?? fail("singular offset tangent"), next = tangent(src[(i + 1) % n]!, false) ?? fail("singular offset tangent");
    if (dot(end, next) < 1 - 1e-8 || Math.abs(cross(end, next)) > 1e-6) return null;
  }
  return lines >= 3 && Math.abs(turn - TAU) <= 1e-6 ? { src, orientation, pad } : null;
}

/** A rounded outline whose joints are drawn too far off tangent for its exact copy at a distance (upstream
 *  ConvexOffsetFit::Uncertified, d1833fb91f, #38002): an ordinary offset may still take it. */
class InexactJoints extends RangeError {}

/** The copy of a convex boundary at signed distance `d` (upstream Boundary::build): arcs whose radius the offset takes to
 *  nothing retire, their neighbouring lines meeting where they cross; checked against the whole boundary. Throws
 *  InexactJoints where only the joints drawn off tangent are in the way. */
function buildConvex(bd: Boundary, d: number): Span[] {
  if (!Number.isFinite(d) || Math.abs(d) <= 1e-9 || Math.abs(d) >= 1e9) fail("invalid convex offset distance");
  const inset = d * bd.orientation;
  const spans: Span[] = bd.src.map((p) => {
    if (p.arc) {
      const arc = { ...p.arc, r: p.arc.r - inset };
      if (arc.r <= 1e-9) return { a: p.a, b: p.b, arc, retired: true };
      return { a: add(arc.c, scale(unit(sub(p.a, arc.c)) ?? fail("singular offset arc"), arc.r)), b: add(arc.c, scale(unit(sub(p.b, arc.c)) ?? fail("singular offset arc"), arc.r)), arc, retired: false };
    }
    const shift = scale(perp(unit(sub(p.b, p.a)) ?? fail("singular offset line")), d);
    return { a: add(p.a, shift), b: add(p.b, shift), arc: null, retired: false };
  });
  const n = spans.length;
  const active = spans.flatMap((s, i) => (s.retired ? [] : [i]));
  if (active.length < 3) fail("the offset is larger than the shape allows (the convex offset region disappears)");
  active.forEach((i, pos) => {
    const j = active[(pos + 1) % active.length]!, A = spans[i]!, B = spans[j]!, next = (i + 1) % n;
    let joint: Vec2;
    if (next === j) {
      if (dist(A.b, B.a) > bd.pad) throw new InexactJoints("offset tangent junction no longer meets");
      joint = A.b;
    } else {
      const R = spans[next]!;
      if ((next + 1) % n !== j || !R.retired || A.arc || B.arc || !R.arc || R.arc.sweep >= Math.PI - 1e-8) fail("offset arc extinction requires two adjacent straight supports");
      const u = sub(A.b, A.a), v = sub(B.b, B.a), cr = cross(u, v);
      if (Math.abs(cr) <= 1e-10 * Math.hypot(...u) * Math.hypot(...v)) fail("ambiguous offset extinction junction");
      const q = add(A.a, scale(u, cross(sub(B.a, A.a), v) / cr));
      if (!q.every((x) => Number.isFinite(x) && Math.abs(x) < 1e9)) fail("unbounded offset extinction junction");
      R.a = q;
      R.b = q;
      joint = q;
    }
    A.b = joint;
    B.a = joint;
  });
  /** Why a span leaves the copy no region, if it does. */
  const vanished = (span: Span, index: number): string | null => {
    if (span.retired) return null;
    if (dist(span.a, span.b) <= bd.pad) return "the convex offset region disappears";
    const own = bd.src[index]!;
    return !span.arc && dot(sub(span.b, span.a), sub(own.b, own.a)) <= bd.pad * dist(own.a, own.b) ? "an offset line is overrun by its neighbours" : null;
  };
  spans.forEach((span, index) => {
    if (span.retired) return;
    const why = vanished(span, index);
    if (why) fail(`the offset is larger than the shape allows (${why})`);
    for (const source of bd.src) {
      let maximum: number, limit: number;
      if (source.arc) {
        maximum = span.arc ? arcAgainstArc(span.arc, source.arc) : Math.max(maxDot(sub(span.a, source.arc.c), source.arc), maxDot(sub(span.b, source.arc.c), source.arc));
        limit = source.arc.r - inset;
      } else {
        const normal = scale(perp(unit(sub(source.b, source.a)) ?? fail("singular source support")), -bd.orientation);
        maximum = span.arc ? arcProjection({ ...span.arc, c: sub(span.arc.c, source.a) }, normal) : Math.max(dot(sub(span.a, source.a), normal), dot(sub(span.b, source.a), normal));
        limit = -inset;
      }
      if (!Number.isFinite(maximum) || maximum > limit + bd.pad) {
        // Spans that all keep their direction bound the copy: then only the outline's own errors break a support.
        const text = "the offset is larger than the shape allows (the convex offset fails the whole-boundary support check)";
        if (!Number.isFinite(maximum) || spans.some((x, i) => vanished(x, i) !== null)) fail(text);
        throw new InexactJoints(text);
      }
    }
  });
  return spans;
}

/** One side of a rounded convex outline's offset (upstream add_convex_offset) from the outline's boundary: a fixed point
 *  per joint, a curve per role not retired (a retired arc's id is minted and kept), Parallels from source lines to their
 *  copies. Returns the copies and the first line, which carries the offset's dimension (a line never retires). */
function offsetConvexSide(m: SketchModel, order: readonly Walk[], bd: Boundary, d: number): { curves: string[]; anchor: string } {
  const spans = buildConvex(bd, d);
  for (const s of spans) if (![...s.a, ...s.b].every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) fail("the offset leaves the modelling range");
  const nodes = spans.map((s) => fixedPoint(m, s.a));
  const roles: OffsetRole[] = [];
  const outputs: string[] = [];
  spans.forEach((span, i) => {
    const a = nodes[i]!, b = nodes[(i + 1) % nodes.length]!;
    const kind = span.arc ? "arc" : "line";
    const id = fresh(m, kind === "arc" ? "a" : "l");
    if (!span.retired) {
      makeRole(m, { output: id, kind, start: a, end: b, retired: false }, order[i]!, span, span.a, span.b);
      if (kind === "line") addConstraint(m, { kind: "parallel", a: order[i]!.curve, b: id });
      outputs.push(id);
    }
    roles.push({ output: id, kind, start: a, end: b, retired: span.retired });
  });
  (m.offsets ??= []).push({ sources: order.map((w) => ({ ...w })), outputs, distance: d, closed: true, roles });
  return { curves: outputs, anchor: roles.find((r) => r.kind === "line")!.output };
}

/** A role's curve, made under its id between its points (at `pa`, `pb` where they are going): a line, or an arc about a
 *  fixed centre of its own on its source's, running the way its source does. */
function makeRole(m: SketchModel, role: OffsetRole, w: Walk, span: Span, pa: Vec2, pb: Vec2): void {
  if (role.kind === "line") {
    addLine(m, role.start, role.end, false, role.output);
    return;
  }
  const c = span.arc!.c;
  const arc = w.forward ? addArc(m, { pos: c }, { pos: pa, ref: role.start }, { pos: pb, ref: role.end }, false, role.output) : addArc(m, { pos: c }, { pos: pb, ref: role.end }, { pos: pa, ref: role.start }, false, role.output);
  fixPoint(m, arc.center);
}

/** What a convex copy's refresh changes (upstream refresh_convex_offset), checked before anything is changed. */
interface ConvexPlan {
  readonly o: OffsetChain;
  readonly spans: Span[];
  readonly retiring: readonly OffsetRole[];
  readonly reviving: readonly OffsetRole[];
}

/** Null when the outline has a corner, or bends inwards, by now: the copy follows it as any other offset (ofItsCurves). So
 *  it is with a corner too slight to say so, as long as no arc is retired: it would stay out where it has room again. */
function planConvex(m: SketchModel, lk: Lookup, o: OffsetChain, d: number, writes: { point: Map<string, Vec2> }): ConvexPlan | null {
  const bd = convexBoundary(lk, o.sources);
  if (!bd) return null;
  const roles = o.roles!;
  let spans: Span[];
  try {
    spans = buildConvex(bd, d);
  } catch (e) {
    if (e instanceof InexactJoints && !roles.some((r) => r.retired)) return null;
    throw e;
  }
  if (roles.length !== spans.length) fail("damaged convex offset role count");
  const retiring = roles.filter((r, i) => spans[i]!.retired && lk.curves.has(r.output));
  const reviving = roles.filter((r, i) => !spans[i]!.retired && !lk.curves.has(r.output));
  for (const r of retiring) {
    const arc = lk.curves.get(r.output);
    const centre = arc?.type === "arc" ? arc : undefined;
    const holds = (c: SketchConstraint) => {
      const refs = constraintRefs(c.kind);
      return refs.curves.includes(r.output) || (centre !== undefined && refs.points.includes(centre.center));
    };
    if (m.constraints.some((c) => c.kind.kind !== "offset_distance" && holds(c))) fail(`the offset's corner arc ${r.output} would vanish, and a constraint holds it or its centre`);
    if (centre && m.curves.some((c) => c.id !== r.output && curvePoints(c).includes(centre.center))) fail(`the offset's corner arc ${r.output} would vanish, and another curve is drawn on its centre`);
    if (m.offsets!.some((x) => x.sources.some((s) => s.curve === r.output))) fail(`the offset's corner arc ${r.output} would vanish, and another offset follows it`);
  }
  for (const r of reviving) if (!r.retired || lk.points.has(r.output) || m.constraints.some((c) => c.id === r.output)) fail(`the offset's corner ${r.output} is missing from the sketch`);
  roles.forEach((r, i) => {
    const s = spans[i]!;
    writes.point.set(r.start, s.a);
    writes.point.set(r.end, s.b);
    const c = lk.curves.get(r.output);
    if (c?.type === "arc" && !s.retired) writes.point.set(c.center, s.arc!.c);
  });
  return { o, spans, retiring, reviving };
}

/** Takes retiring corner arcs out of the sketch (their own centres with them) and brings reviving ones back under their
 *  ids; the copy's `outputs` become the roles not retired. Returns whether a curve came or went. */
function commitConvex(m: SketchModel, p: ConvexPlan): boolean {
  const roles = p.o.roles!;
  const gone = new Set(p.retiring.map((r) => r.output));
  if (gone.size) {
    const centres = new Set(m.curves.flatMap((c) => (gone.has(c.id) && c.type === "arc" ? [c.center] : [])));
    m.curves = m.curves.filter((c) => !gone.has(c.id));
    const used = new Set(m.curves.flatMap(curvePoints));
    m.points = m.points.filter((q) => !centres.has(q.id) || used.has(q.id));
  }
  roles.forEach((r, i) => {
    const s = p.spans[i]!;
    if (p.reviving.includes(r)) {
      makeRole(m, r, p.o.sources[i]!, s, s.a, s.b);
      if (p.o.construction) curveById(m, r.output).construction = true;
    }
    r.retired = s.retired;
  });
  p.o.outputs = roles.filter((r) => !r.retired).map((r) => r.output);
  return gone.size > 0 || p.reviving.length > 0;
}
