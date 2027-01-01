// Trim, Break and Extend, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (cut_points, add_cut, pin,
// split_at, tie, release_extent, endpoint_tangencies, trim_cuts, remove_piece, trim_path, next_crossing, seg_cross,
// break_cmd, shared_end, separate_end, line_aim, grow_line, arc_aim, grow_arc, extend_pair) onto the sketch model: lines, circles and arcs. A curve is cut where other curves cross it or end on it; the new ends are held
// where they were cut (coincident with the cutting curve's end there, else on that curve), and the pieces of one curve
// stay one (lines collinear, arcs on one circle). The piece that keeps the curve's id keeps its constraints, and a
// distance from a trimmed line's end to a line parallel to it moves onto that piece (remove_piece's witnesses, upstream
// b5d931ff4, read at 578451de).

import type { Vec2 } from "../kernel/types.js";
import type { Solve, SolveOptions } from "./solver.js";
import { constraintError, meeting } from "./constraint-error.js";
import { outputPoints, pruneOffsets, releaseForTrim } from "./offset.js";
import { CUT_TOL, intersectionsWithin, isFull, onBounded, paramOf, pointOf, range, shapeOf, type Shape } from "./shape.js";
import { smoothEnd } from "./spline.js";
import { guidesOf } from "./splineHandles.js";
import { freePolyline } from "./profiles-freeform.js";
import { addArc, addConstraint, addLine, addLineAt, addPoint, coincidentGroups, constraintRefs, curveById, curveEnds, curvePoints, curveRolePoint, renameCurve, dist, endsOf, fresh, mapConstraintRefs, MODEL_RANGE_MM, ORIGIN, pointById, radiusOf, refuseEndless, resolvePoint, sub, type ConstraintKind, type CurveSplit, type SketchArc, type SketchCurve, type SketchLine, type SketchModel } from "./model.js";

export { CUT_TOL };

/** The most points one sketch.break takes (upstream MAX_BREAK_POINTS). */
export const MAX_BREAK_POINTS = 1000;
/** A cut nearer than this to an end or another cut makes no piece (upstream BREAK_GAP). */
const BREAK_GAP = 1e-6;
const TAU = 2 * Math.PI;

/** Why Trim, Break and Extend refuse a spline: its pieces would need splitting into splines of their own, not ported. */
export const SPLINE_UNCUT = "a spline or an ellipse cannot be trimmed, broken or extended yet: delete it, or move its points";

const norm = (a: number) => ((a % TAU) + TAU) % TAU;

export interface Cut {
  readonly t: number;
  readonly at: Vec2;
  /** The curve that cuts there. */
  readonly by: string;
}

/** Where other curves cross curve `id` or end on it, one cut per place: where several cut at one place, one with an end
 *  there wins, so the new end is tied to that end rather than onto a curve passing through (upstream cut_points,
 *  add_cut, #8612). */
export function cutPoints(m: SketchModel, id: string): Cut[] {
  const c = curveById(m, id), sh = shapeOf(m, c);
  const out: Cut[] = [];
  const endsAt = (by: string, q: Vec2) => endsOf(curveById(m, by)).some((e) => dist(pointById(m, e).pos, q) < CUT_TOL);
  const add = (cut: Cut) => {
    const i = out.findIndex((k) => dist(k.at, cut.at) < CUT_TOL);
    if (i < 0) out.push(cut);
    else if (!endsAt(out[i]!.by, out[i]!.at) && endsAt(cut.by, cut.at)) out[i] = { ...out[i]!, by: cut.by };
  };
  for (const o of m.curves) {
    if (o.id === id) continue;
    const other = shapeOf(m, o);
    const pts = [...intersectionsWithin(sh, other), ...endsOf(o).map((e) => pointById(m, e).pos)];
    for (const q of pts) {
      if (onBounded(other, q) === null) continue;
      const t = onBounded(sh, q);
      if (t !== null) add({ t, at: q, by: o.id });
    }
  }
  return out;
}

/** The cuts a trim chooses between: crossings and touching ends, in order along the curve, its own ends left out
 *  (upstream trim_cuts). */
function trimCuts(m: SketchModel, id: string): { cuts: Cut[]; full: boolean } {
  const sh = shapeOf(m, curveById(m, id));
  const full = isFull(sh);
  const [t0, t1] = range(sh), span = t1 - t0;
  const ends = full ? [] : [pointOf(sh, t0), pointOf(sh, t1)];
  const cuts = cutPoints(m, id).filter((k) => full || (k.t > t0 + 1e-9 * span && k.t < t1 - 1e-9 * span && ends.every((e) => dist(e, k.at) >= CUT_TOL)));
  return { cuts: cuts.sort((a, b) => a.t - b.t), full };
}

/** The cuts bracketing parameter `tq` (upstream TrimCuts::around): on a whole circle the two either side, wrapping. */
function around(cuts: readonly Cut[], full: boolean, tq: number): Cut[] {
  if (full) {
    if (cuts.length < 2) return [];
    const i = cuts.findIndex((k) => k.t > tq), after = i < 0 ? 0 : i, before = (after + cuts.length - 1) % cuts.length;
    return [cuts[before]!, cuts[after]!].sort((a, b) => a.t - b.t);
  }
  const before = [...cuts].reverse().find((k) => k.t < tq), after = cuts.find((k) => k.t > tq);
  return [before, after].filter((k): k is Cut => k !== undefined);
}

/** Holds new end `p` where `by` cut: coincident with `by`'s end there, else on `by` (upstream pin). */
function pin(m: SketchModel, p: string, by: string): void {
  tieTo(m, p, by);
  letTouch(m, p, by);
}

function tieTo(m: SketchModel, p: string, by: string): void {
  const at = pointById(m, p).pos;
  const e = endsOf(curveById(m, by)).find((q) => dist(pointById(m, q).pos, at) < CUT_TOL);
  if (e !== undefined) {
    if (e === p) return;
    addConstraint(m, { kind: "coincident", a: p, b: e });
  } else addConstraint(m, { kind: "point_on_curve", point: p, curve: by });
}

/** How far a Tangent misses at a cut that lies where it touches, in mm and as a share of the cut curve's size, whichever is less:
 *  such a cut is found less exactly than a crossing. */
const TOUCH_TOL = 0.05, TOUCH_SHARE = 0.01;

/** Lets new end `p` off `by`, a spline or an ellipse, where a curve ending there is tangent to `by` in another place: an end
 *  held on `by`, or joined to its end, is where a Tangent holds, so the touch would move to the cut and bend both curves (NuoCAD's own). */
function letTouch(m: SketchModel, p: string, by: string): void {
  const type = curveById(m, by).type;
  if (type !== "spline" && type !== "ellipse") return;
  const moved = m.constraints.some((k) => {
    if (k.kind.kind !== "tangent" || (k.kind.a !== by && k.kind.b !== by)) return false;
    const c = curveById(m, k.kind.a === by ? k.kind.b : k.kind.a), ends = curveEnds(c);
    if (!ends?.includes(p)) return false;
    const size = c.type === "arc" ? radiusOf(m, c) : dist(pointById(m, ends[0]).pos, pointById(m, ends[1]).pos);
    return constraintError(m, k) > Math.min(TOUCH_TOL, TOUCH_SHARE * size);
  });
  if (!moved) return;
  const byEnds = curveEnds(curveById(m, by)), holds = ({ kind: k }: { kind: ConstraintKind }) => (k.kind === "point_on_curve" && k.point === p && k.curve === by) || (k.kind === "coincident" && k.a === p && !!byEnds?.includes(k.b));
  m.constraints = m.constraints.filter((k) => !holds(k));
}

export function replaceCurve(m: SketchModel, id: string, next: SketchCurve): void {
  m.curves = m.curves.map((c) => (c.id === id ? next : c));
}

/** Splits curve `id` at the parameters `ts` (ascending): its pieces in order (the first keeps the id) and the new points
 *  (upstream split_at). A circle needs two cuts and becomes arcs. */
function splitAt(m: SketchModel, id: string, ts: readonly number[]): { pieces: string[]; points: string[] } {
  const c = curveById(m, id);
  if (c.type === "spline" || c.type === "ellipse") throw new RangeError(SPLINE_UNCUT);
  const sh = shapeOf(m, c);
  const points = ts.map((t) => addPoint(m, pointOf(sh, t)).id);
  const pieces = [id];
  if (c.type === "line") {
    const chain = [c.start, ...points, c.end];
    replaceCurve(m, id, { ...c, end: chain[1]! });
    for (let i = 1; i < chain.length - 1; i++) {
      const piece = addLine(m, chain[i]!, chain[i + 1]!, c.construction);
      if (c.lineType) piece.lineType = c.lineType;
      pieces.push(piece.id);
    }
    return { pieces, points };
  }
  // New pieces run anticlockwise, a clockwise arc's too, as upstream split_at builds them (`reversed: false`).
  const arc = (from: string, to: string): SketchArc => ({ id: fresh(m, "a"), type: "arc", center: c.center, start: from, end: to, reversed: false, construction: c.construction });
  if (c.type === "arc") {
    const chain = [c.start, ...points, c.end];
    replaceCurve(m, id, { ...c, end: chain[1]! });
    for (let i = 1; i < chain.length - 1; i++) {
      const a = arc(chain[i]!, chain[i + 1]!);
      m.curves.push(a);
      pieces.push(a.id);
    }
    return { pieces, points };
  }
  if (points.length < 2) throw new RangeError("a circle needs two points to split at");
  const chain = [...points, points[0]!];
  replaceCurve(m, id, { id, type: "arc", center: c.center, start: chain[0]!, end: chain[1]!, reversed: false, construction: c.construction });
  for (let i = 1; i < chain.length - 1; i++) {
    const a = arc(chain[i]!, chain[i + 1]!);
    m.curves.push(a);
    pieces.push(a.id);
  }
  return { pieces, points };
}

/** A split hands a curve's own points (`l1.end`) to other pieces, and resolvePoint takes a literal point id before a
 *  curve role, so `l1.end` would name another curve's end. Each point of `curve`'s own name that is no longer the
 *  point that role names is renamed `pN`, so the name follows the curve (as cutCorner renames a corner `cornerN`). */
export function renameStrayOwnPoints(m: SketchModel, curve: string): void {
  const c = m.curves.find((x) => x.id === curve);
  if (!c) return;
  for (const role of ["start", "end", "center"]) {
    const id = `${curve}.${role}`;
    if (m.points.some((q) => q.id === id) && curveRolePoint(c, role) !== id) renamePoint(m, id, fresh(m, "p"));
  }
}

/** Keeps the pieces of one curve one (upstream tie): lines collinear; arcs on one circle, which arcs that share an end
 *  and their centre already are (an Equal there would be redundant). */
function tie(m: SketchModel, pieces: readonly string[]): void {
  for (let i = 1; i < pieces.length; i++) {
    const a = curveById(m, pieces[i - 1]!), b = curveById(m, pieces[i]!);
    if (a.type === "line") addConstraint(m, { kind: "collinear", a: a.id, b: b.id });
    else if (!curvePoints(a).some((q) => q !== (a as SketchArc).center && curvePoints(b).includes(q))) addConstraint(m, { kind: "equal", a: a.id, b: b.id });
  }
}

/** What measured the whole of curve `id` would stretch the piece that keeps its id back to the old size (upstream
 *  release_extent): a line's length becomes the distance between its old ends; an equal length with another line, a
 *  midpoint on it and an arc's length go. */
function releaseExtent(m: SketchModel, id: string): void {
  const c = curveById(m, id);
  m.constraints = m.constraints.flatMap((k) => {
    const kind = k.kind;
    if (kind.kind === "length" && kind.curve === id) return c.type === "line" ? [{ ...k, kind: { kind: "distance" as const, a: c.start, b: c.end, value: kind.value } }] : [];
    if (kind.kind === "equal" && c.type === "line" && (kind.a === id || kind.b === id)) return [];
    if (kind.kind === "midpoint" && kind.curve === id) return [];
    // Points at a share of its length stay where they are, free to slide on what is left (upstream loosen_along).
    if (kind.kind === "point_along" && kind.curve === id) return [{ ...k, kind: { kind: "point_on_curve" as const, point: kind.point, curve: id } }];
    // An arc's length measures the whole arc: on the shorter piece it would stretch the cut back (upstream drops ArcLength).
    if (kind.kind === "arc_length" && kind.curve === id) return [];
    return [k];
  });
}

/** Tangencies tied to one of the curve's ends (upstream endpoint_tangencies): constraint id and the end. */
function endpointTangencies(m: SketchModel, id: string): [string, string][] {
  const c = curveById(m, id);
  if (c.type === "circle" || c.type === "spline" || c.type === "ellipse") return [];
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  const out: [string, string][] = [];
  for (const k of m.constraints) {
    if ((k.kind.kind !== "tangent" && k.kind.kind !== "smooth") || (k.kind.a !== id && k.kind.b !== id)) continue;
    const o = curveById(m, k.kind.a === id ? k.kind.b : k.kind.a);
    // With a spline or an ellipse it is held at one of several places, an end held on the curve among them.
    if (o.type === "spline" || o.type === "ellipse") {
      // In the constraint's order, which decides where the two meet at both ends.
      const first = k.kind.a === id, [a, b] = first ? [c, o] : [o, c];
      const met = k.kind.kind === "smooth" ? smoothEnd(m, a, b) : meeting(m, a, b), end = met && [c.start, c.end].find((p) => p === (first ? met.a : met.b));
      if (end) out.push([k.id, end]);
      continue;
    }
    const oe = endsOf(o).map(root);
    const atStart = oe.includes(root(c.start)), atEnd = oe.includes(root(c.end));
    if (atStart !== atEnd) out.push([k.id, atStart ? c.start : c.end]);
  }
  return out;
}

/** A Tangent or Curvature held at an end of curve `id` (endpointTangencies) names the piece of `pieces` that has that
 *  end now, so it keeps holding where the curves meet after a Trim or a Break. */
function followEnds(m: SketchModel, id: string, tangencies: readonly [string, string][], pieces: readonly string[]): void {
  for (const [kid, end] of tangencies) {
    const owner = pieces.find((x) => endsOf(curveById(m, x)).includes(end));
    m.constraints = m.constraints.map((q) => (q.id === kid && (q.kind.kind === "tangent" || q.kind.kind === "smooth") && owner ? { ...q, kind: { ...q.kind, a: q.kind.a === id ? owner : q.kind.a, b: q.kind.b === id ? owner : q.kind.b } } : q));
  }
}

/** Removes curve `id`, its own points nothing else uses, and the constraints on them (upstream remove_curves). */
export function removeCurve(m: SketchModel, id: string): void {
  const c = curveById(m, id), own = curvePoints(c);
  // The lines that show a spline's tangents go with it.
  if (c.type === "spline") for (const g of guidesOf(m, c)) removeCurve(m, g);
  m.curves = m.curves.filter((c) => c.id !== id);
  const used = new Set(m.curves.flatMap(curvePoints));
  const gone = new Set(own.filter((q) => q !== ORIGIN && !used.has(q)));
  m.points = m.points.filter((q) => !gone.has(q.id));
  m.constraints = m.constraints.filter((k) => {
    const r = constraintRefs(k.kind);
    return !r.curves.includes(id) && !r.points.some((q) => gone.has(q));
  });
}

export type TrimOutcome = { readonly trimmed: string; readonly removed: Vec2[] } | { readonly deleted: string; readonly removed: Vec2[] };

/** A curve's points as a polyline, for the removed piece's preview. */
export function polylineOf(sh: Shape, from: number, to: number): Vec2[] {
  if (sh.kind === "free") return freePolyline(sh.fc, from, to);
  const n = sh.kind === "line" ? 1 : Math.max(2, Math.ceil(Math.abs(to - from) / (Math.PI / 48)));
  return Array.from({ length: n + 1 }, (_, i) => pointOf(sh, from + ((to - from) * i) / n));
}

/** The piece of curve `id` a trim at `at` removes, as a polyline, without changing the sketch (upstream trim_piece). */
export function trimPiece(m: SketchModel, id: string, at: Vec2): Vec2[] {
  const sh = shapeOf(m, curveById(m, id));
  const tq = paramOf(sh, at);
  const { cuts, full } = trimCuts(m, id);
  const b = around(cuts, full, tq);
  if (!b.length) return polylineOf(sh, ...range(sh));
  if (full) {
    const [a, c] = [b[0]!.t, b[1]!.t];
    return tq > a && tq < c ? polylineOf(sh, a, c) : polylineOf(sh, c, a + TAU);
  }
  const from = b.find((k) => k.t < tq)?.t ?? range(sh)[0], to = b.find((k) => k.t > tq)?.t ?? range(sh)[1];
  return polylineOf(sh, from, to);
}

/**
 * Upstream remove_piece: removes the piece of curve `id` around `at`, between the nearest crossings on either side, or
 * the whole curve when nothing crosses it. The new ends are held where they were cut, what measured the whole curve is
 * released, tangencies at its ends follow the piece that keeps that end, and the pieces kept stay one curve.
 */
export function trimCurve(m: SketchModel, id: string, at: Vec2): TrimOutcome {
  refuseEndless(m, [id], "it has no end to trim to");
  releaseForTrim(m, id); // an offset's copy, or a source, is released first (offset.ts)
  const c = curveById(m, id);
  const sh = shapeOf(m, c);
  const tq = paramOf(sh, at);
  const removedPiece = trimPiece(m, id, at);
  const { cuts, full } = trimCuts(m, id);
  const b = around(cuts, full, tq);
  if (!b.length) {
    removeCurve(m, id);
    pruneOffsets(m); // a source taken away whole is refused (upstream: the refresh fails, "offset source vanished")
    return { deleted: id, removed: removedPiece };
  }
  const witnesses = distanceWitnesses(m, id);
  releaseExtent(m, id);
  const tangencies = endpointTangencies(m, id);
  const ts = b.map((k) => k.t);
  const { pieces, points } = splitAt(m, id, ts);
  points.forEach((p, i) => tieTo(m, p, b[i]!.by));
  const k = full ? (tq > ts[0]! && tq < ts[1]! ? 0 : 1) : ts.filter((t) => t < tq).length;
  let gone = pieces[k]!;
  if (gone === id) {
    // The curve keeps its id (and its constraints): it takes a kept piece's geometry, and keeps its own direction
    // (upstream swaps the curves' kind only, so a clockwise arc stays clockwise).
    const other = pieces.find((x) => x !== id)!;
    const mine = curveById(m, id), theirs = curveById(m, other);
    replaceCurve(m, id, { ...theirs, id, construction: mine.construction, ...(mine.type === "arc" ? { reversed: mine.reversed } : {}) } as SketchCurve);
    replaceCurve(m, other, { ...mine, id: other } as SketchCurve);
    gone = other;
  }
  const keep = pieces.filter((x) => x !== gone);
  followEnds(m, id, tangencies, keep);
  tie(m, keep);
  if (witnesses.size) {
    const start = (curveById(m, id) as SketchLine).start;
    m.constraints = m.constraints.map((k) => (witnesses.has(k.id) && k.kind.kind === "point_line_distance" ? { ...k, kind: { ...k.kind, point: start } } : k));
  }
  removeCurve(m, gone);
  // Only now is it settled which piece each Tangent names.
  points.forEach((p, i) => { if (m.points.some((q) => q.id === p)) letTouch(m, p, b[i]!.by); });
  renameStrayOwnPoints(m, id);
  recordSplit(m, id, keep);
  return { trimmed: id, removed: removedPiece };
}

/** A Break or Trim cut curve `id` into `pieces` (upstream cut_pieces): kept in the sketch's splits, so a feature that
 *  lists the curve follows every piece (followSplits). A cut that left one piece (a circle trimmed into an arc) made no
 *  new curve and records nothing. */
function recordSplit(m: SketchModel, id: string, pieces: readonly string[]): void {
  if (pieces.length < 2) return;
  m.splits = [...(m.splits ?? []), { curve: id, pieces: [...pieces] }];
}

/**
 * Upstream FeatureKind::follow_split_curve (53fceb367d): a feature's list of curves after every Break and Trim of the
 * sketch that ran after the feature (`after`), each cut curve's id replaced in place by its pieces, in the order the cuts
 * ran, so a wall drawn along a curve keeps its whole run. A piece the list names already (an amend that listed it) is
 * not listed twice.
 */
export function followSplits(curves: readonly string[], splits: readonly CurveSplit[] | undefined, after: (split: CurveSplit) => boolean): string[] {
  let list = [...curves];
  for (const s of splits ?? []) {
    if (!after(s)) continue;
    const i = list.indexOf(s.curve);
    if (i >= 0) list.splice(i, 1, ...s.pieces);
  }
  list = list.filter((c, i) => list.indexOf(c) === i);
  return list;
}

/** The point-line distances measured from an end of line `id` to a line parallel to it (upstream remove_piece's
 *  witnesses, b5d931ff4 #10391): a released offset's distance to its source. Any point of a parallel line measures the
 *  same distance, so a trim moves them to the start of the piece that keeps the line's id before the cut-off end goes. */
function distanceWitnesses(m: SketchModel, id: string): Set<string> {
  const c = curveById(m, id);
  if (c.type !== "line") return new Set();
  const parallel = (l: string) => m.constraints.some((k) => k.kind.kind === "parallel" && ((k.kind.a === id && k.kind.b === l) || (k.kind.a === l && k.kind.b === id)));
  return new Set(m.constraints.flatMap((k) => (k.kind.kind === "point_line_distance" && (k.kind.point === c.start || k.kind.point === c.end) && parallel(k.kind.curve) ? [k.id] : [])));
}

/** The most points one sketch.trim.path takes (upstream MAX_PATH_POINTS). */
export const MAX_PATH_POINTS = 2000;
/** The most crossings one sketch.trim.path trims (upstream MAX_PATH_TRIMS): each one splits a curve, so this also caps
 *  the work a hostile path can ask for. */
const MAX_PATH_TRIMS = 500;

/** Where segment `a`–`b` crosses segment `c`–`d`: the parameter along `a`–`b` and the point (upstream seg_cross). */
function segCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { t: number; q: Vec2 } | null {
  const r = sub(b, a), s = sub(d, c), w = sub(c, a);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) <= 1e-15 * Math.max(r[0] ** 2 + r[1] ** 2, s[0] ** 2 + s[1] ** 2, 1e-30)) return null;
  const t = (w[0] * s[1] - w[1] * s[0]) / den, u = (w[0] * r[1] - w[1] * r[0]) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, q: [a[0] + r[0] * t, a[1] + r[1] * t] } : null;
}

type Box = readonly [number, number, number, number];
const boxOf = (pts: readonly Vec2[]): Box => pts.reduce<Box>((b, q) => [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])], [Infinity, Infinity, -Infinity, -Infinity]);

/** A curve's polyline and its bounding box, as nextCrossing searches it. */
type Traced = { readonly poly: Vec2[]; readonly box: Box };

/** The first place along `path` after `after` (segment, parameter along it) where the path crosses a curve: the
 *  segment, the parameter, the curve and the crossing (upstream next_crossing). Crossings are found on the curves'
 *  polylines; the trim projects them onto the exact curve. */
function nextCrossing(m: SketchModel, path: readonly Vec2[], after: readonly [number, number], polys: WeakMap<SketchCurve, Traced>): { si: number; t: number; id: string; q: Vec2 } | null {
  // A trim moves no point and replaces every curve it changes, so a curve object it left alone runs where it ran: only
  // the pieces the last trim made are traced again (`polys`, kept for the whole path, is keyed by the curve object).
  const curves = m.curves.map((c) => {
    let hit = polys.get(c);
    if (!hit) {
      const sh = shapeOf(m, c), poly = polylineOf(sh, ...range(sh));
      polys.set(c, (hit = { poly, box: boxOf(poly) }));
    }
    return { id: c.id, ...hit };
  });
  for (let si = after[0]; si < path.length - 1; si++) {
    const a = path[si]!, b = path[si + 1]!, from = si === after[0] ? after[1] : -Infinity;
    const [lx, ly, hx, hy] = boxOf([a, b]);
    let best: { t: number; id: string; q: Vec2 } | null = null;
    for (const c of curves) {
      if (c.box[0] > hx || c.box[1] > hy || c.box[2] < lx || c.box[3] < ly) continue;
      for (let i = 1; i < c.poly.length; i++) {
        const x = segCross(a, b, c.poly[i - 1]!, c.poly[i]!);
        if (x && x.t > from + 1e-9 && (!best || x.t < best.t)) best = { t: x.t, id: c.id, q: x.q };
      }
    }
    if (best) return { si, ...best };
  }
  return null;
}

export interface TrimPathOutcome {
  /** Each trim, in the order the path crossed the pieces (each as sketch.trim at that crossing). */
  readonly trimmed: TrimOutcome[];
  /** Why crossings were passed over, each reason once. */
  readonly skipped: string[];
}

/**
 * Upstream trim_path: every piece the path crosses is removed as sketch.trim removes the piece at that crossing, in the
 * order the path crosses them. A piece crossed again after it is gone is not trimmed twice, as it is no longer there; a
 * crossing trim refuses is passed over (why in `skipped`). Refused when it trims nothing.
 */
export function trimPath(m: SketchModel, path: readonly Vec2[]): TrimPathOutcome {
  if (path.length < 2) throw new RangeError("`points` needs at least two positions");
  const run = trimPathRun();
  const known = new Set(m.curves.map((c) => c.id));
  const recorded = m.splits?.length ?? 0;
  trimAlong(m, path, run);
  if (!run.trimmed.length) throw new RangeError(run.skipped[0] ?? "the path crosses no curve that can be trimmed");
  // A later crossing of the path can take away a piece an earlier one made (upstream trim_path, follow_split_curve with no
  // pieces): a feature that follows the cut then lists the pieces that are left, not a curve that is gone.
  const made = new Set((m.splits ?? []).slice(recorded).flatMap((s) => s.pieces));
  for (const gone of made) if (!known.has(gone) && !m.curves.some((c) => c.id === gone)) m.splits = [...m.splits!, { curve: gone, pieces: [] }];
  return { trimmed: run.trimmed, skipped: run.skipped };
}

/** How far a trim along a path has got: where on the path it continues (segment, parameter), the trims and reasons so
 *  far, the crossings visited (at most MAX_PATH_TRIMS) and the polylines traced. A run that goes on with a longer path on
 *  the same model ends as one run over the whole path would: the Trim drag's preview continues it on every move. */
export interface TrimPathRun extends TrimPathOutcome {
  after: readonly [number, number];
  crossings: number;
  readonly polys: WeakMap<SketchCurve, Traced>;
}

export const trimPathRun = (): TrimPathRun => ({ after: [0, -Infinity], crossings: 0, trimmed: [], skipped: [], polys: new WeakMap() });

/** Trims the pieces `path` crosses from where `run` stopped (upstream trim_path's loop). `path` may have grown since the
 *  last call; the points `run` went past must be the same. */
export function trimAlong(m: SketchModel, path: readonly Vec2[], run: TrimPathRun): void {
  while (run.crossings < MAX_PATH_TRIMS) {
    const x = nextCrossing(m, path, run.after, run.polys);
    if (!x) {
      // Every segment so far is searched to its end: a longer path goes on with its first new segment.
      run.after = [Math.max(run.after[0], path.length - 1), -Infinity];
      return;
    }
    run.crossings++;
    run.after = [x.si, x.t];
    const before = { points: [...m.points], curves: [...m.curves], constraints: [...m.constraints], counters: { ...m.counters }, offsets: m.offsets };
    const splits = m.splits;
    try {
      run.trimmed.push(trimCurve(m, x.id, x.q));
    } catch (e) {
      Object.assign(m, before);
      if (splits) m.splits = splits;
      else delete m.splits;
      const why = e instanceof Error ? e.message : String(e);
      if (!run.skipped.includes(why)) run.skipped.push(why);
    }
  }
}

/**
 * The end of curve `id` at `at` where another curve meets it, which Break there separates (upstream shared_end, #7410):
 * a point another curve also uses, or one tied by a Coincident to a point another curve uses. The second is NuoCAD's:
 * it ties the ends of curves drawn one after another with a Coincident where upstream shares the point.
 */
export function sharedEndAt(m: SketchModel, id: string, at: Vec2): string | null {
  const c = curveById(m, id);
  const end = endsOf(c).find((e) => dist(pointById(m, e).pos, at) <= CUT_TOL);
  if (end === undefined) return null;
  const usedByOther = (p: string) => m.curves.some((o) => o.id !== id && curvePoints(o).includes(p));
  if (usedByOther(end)) return end;
  const groups = coincidentGroups(m), root = groups.get(end);
  return m.points.some((p) => p.id !== end && groups.get(p.id) === root && usedByOther(p.id)) ? end : null;
}

/** Whether curves `a` and `b` meet at an end of each, by a shared point or a Coincident (as the solver takes a
 *  Tangent between them as tangency at that end). */
function meetAtEnds(m: SketchModel, groups: ReadonlyMap<string, string>, a: string, b: string): boolean {
  const root = (p: string) => groups.get(p) ?? p;
  const eb = new Set(endsOf(curveById(m, b)).map(root));
  return endsOf(curveById(m, a)).some((p) => eb.has(root(p)));
}

/** Curve `id` no longer meets the curves at its end `end` (upstream separate_end): a shared point gives the curve its own
 *  point there (`<curve>.start` or `.end` when that id is free); a Coincident tie is let go, the points it held together
 *  with the end staying together. Both curves stay where they are. A Tangent that held the curve to one it no longer
 *  meets at any end goes too (NuoCAD's: upstream keeps it, but the solver would take it as tangency to the whole circle,
 *  coupling the curves Break pulled apart and letting the solver shrink an arc onto the line). */
function separateEnd(m: SketchModel, id: string, end: string): void {
  const tangents = (groups: ReadonlyMap<string, string>) =>
    new Set(m.constraints.filter((k) => (k.kind.kind === "tangent" || k.kind.kind === "smooth") && (k.kind.a === id || k.kind.b === id) && meetAtEnds(m, groups, k.kind.a, k.kind.b)).map((k) => k.id));
  const atEnds = tangents(coincidentGroups(m));
  const c = curveById(m, id) as Exclude<SketchCurve, { type: "circle" | "ellipse" }>;
  if (m.curves.some((o) => o.id !== id && curvePoints(o).includes(end))) {
    const own = addPoint(m, pointById(m, end).pos).id;
    // A spline names the end in its point list (its first or last; both on a closed one, which has no shared end).
    replaceCurve(m, id, c.type === "spline" ? renameCurve(c, id, (q) => (q === end ? own : q)) : { ...c, [c.start === end ? "start" : "end"]: own });
    // The shared point may carry the curve's own name (`l1.end` of a chain l1, l2): it is the other curve's now.
    renameStrayOwnPoints(m, id);
    // The name is the role the end plays, which a reversed arc stores in the other field (curveRolePoint).
    const name = `${id}.${curveRolePoint(curveById(m, id), "start") === own ? "start" : "end"}`;
    if (!m.points.some((q) => q.id === name)) renamePoint(m, own, name);
  } else {
    const groups = coincidentGroups(m), root = groups.get(end);
    const rest = m.points.filter((p) => p.id !== end && groups.get(p.id) === root).map((p) => p.id);
    m.constraints = m.constraints.filter((k) => !(k.kind.kind === "coincident" && (k.kind.a === end || k.kind.b === end)));
    // Ties that ran through the end are made again between the points left, one per group they fell apart into.
    const after = coincidentGroups(m), firsts = new Map<string, string>();
    for (const p of rest) if (!firsts.has(after.get(p)!)) firsts.set(after.get(p)!, p);
    const reps = [...firsts.values()];
    for (const p of reps.slice(1)) addConstraint(m, { kind: "coincident", a: reps[0]!, b: p });
  }
  const still = tangents(coincidentGroups(m));
  m.constraints = m.constraints.filter((k) => !atEnds.has(k.id) || still.has(k.id));
}

/**
 * Upstream break_cmd: splits curve `id` at the crossings bracketing `at` (each new end held where it was cut), or at
 * `points` projected onto it, into pieces kept one curve. Refused where nothing breaks it, or it is already broken there.
 * At an end another curve meets, it separates the two instead (#7410).
 */
export function breakCurve(m: SketchModel, id: string, at: Vec2 | null, points: readonly Vec2[] | null): string[] {
  refuseEndless(m, [id], "it cannot be broken");
  const shared = at && !points ? sharedEndAt(m, id, at) : null;
  if (shared !== null) {
    separateEnd(m, id, shared);
    return [id];
  }
  const c = curveById(m, id);
  // Before the cuts are counted: a closed one (an ellipse, a periodic spline) crossed once was told about a circle.
  if (c.type === "spline" || c.type === "ellipse") throw new RangeError(SPLINE_UNCUT);
  const sh = shapeOf(m, c);
  let cuts: { t: number; by: string | null }[];
  if (points) {
    const ts = [...points.map((q) => paramOf(sh, q))].sort((a, b) => a - b).filter((t, i, xs) => i === 0 || Math.abs(t - xs[i - 1]!) > 1e-9);
    cuts = ts.map((t) => ({ t, by: null }));
  } else {
    const { cuts: all, full } = trimCuts(m, id);
    cuts = around(all, full, paramOf(sh, at!)).map((k) => ({ t: k.t, by: k.by }));
  }
  const [t0, t1] = range(sh);
  if (!cuts.length || (!isFull(sh) && cuts.some((k) => k.t <= t0 || k.t >= t1))) throw new RangeError("nothing to break at there");
  const ends = isFull(sh) ? [] : [pointOf(sh, t0), pointOf(sh, t1)];
  const kept: typeof cuts = [];
  for (const k of cuts) {
    const q = pointOf(sh, k.t);
    if (![...ends, ...kept.map((x) => pointOf(sh, x.t))].some((e) => dist(e, q) < BREAK_GAP)) kept.push(k);
  }
  if (!kept.length) throw new RangeError("the curve is already broken there");
  if (isFull(sh) && kept.length < 2) throw new RangeError("a circle needs two points to break at");
  releaseExtent(m, id);
  const tangencies = endpointTangencies(m, id);
  const { pieces, points: made } = splitAt(m, id, kept.map((k) => k.t));
  followEnds(m, id, tangencies, pieces);
  made.forEach((p, i) => {
    const by = kept[i]!.by;
    if (by) pin(m, p, by);
  });
  tie(m, pieces);
  renameStrayOwnPoints(m, id);
  recordSplit(m, id, pieces);
  return pieces;
}

/** Whether a constraint holds point `p` in place (upstream grow_line's end_is_held): ties it to another point, fixes
 *  it, or keeps it on a curve, at a middle, level with or mirrored to another point; or places it as a pattern copy of its
 *  seed. Upstream leaves the copy to its test solve, which cannot move it (the relation holds it to its seed, which the
 *  solve holds); here a solve leaves out a copy nothing else names and places it back afterwards, so it is counted held
 *  outright, with the same outcome: a new line or arc from it. */
function holds(k: SketchModel["constraints"][number]["kind"], p: string): boolean {
  switch (k.kind) {
    case "coincident":
    case "horizontal_points":
    case "vertical_points":
    case "symmetric": return k.a === p || k.b === p;
    case "fix": return k.point === p;
    case "point_on_curve":
    case "point_along":
    case "midpoint": return k.point === p;
    case "pattern_point": return k.q === p;
    default: return false;
  }
}

/** How far a line with nothing in its way extends (upstream EXTEND_REACH): the reach its preview draws and the length
 *  Extend adds, so a click on a preview that runs into empty space adds that line instead of nothing. */
export const EXTEND_REACH = 50;
/** Upstream sketch_modify.rs TOL: two stops nearer than this along the way are one. */
const TOL = 1e-7;

const pos = (m: SketchModel, id: string): Vec2 => pointById(m, id).pos;

/** One end of a line growing along its own line, and what stops it (upstream LineAim): the point it stops at (the first
 *  geometry on the way, else the reach into empty space), the curve that stops it there, and the stop as the sketch's own
 *  point when the sketch already has one there. */
interface LineAim {
  readonly end: string;
  readonly hit: Vec2;
  readonly cutter: string | null;
  readonly stop: string | null;
}

/** The end of line `id` a growth starts from, the end nearest `toward` (upstream line_end); null for a curve that is not
 *  a line. Refused when a line joined at that end runs on the way the growth would go: it has nowhere to go. */
function lineEnd(m: SketchModel, id: string, toward: Vec2): { end: string; atB: boolean; endPt: Vec2; dir: Vec2; length: number; sh: Shape } | null {
  const c = curveById(m, id);
  if (c.type !== "line") return null;
  const qa = pos(m, c.start), qb = pos(m, c.end);
  const atB = dist(toward, qb) <= dist(toward, qa);
  const [end, endPt, back] = atB ? [c.end, qb, qa] : [c.start, qa, qb];
  const length = dist(qa, qb);
  if (!(length > 0)) throw new RangeError("a line with no length has no direction to extend");
  const dir: Vec2 = [(endPt[0] - back[0]) / length, (endPt[1] - back[1]) / length];
  // A line joined at that end, by a shared point or (NuoCAD's usual join of lines drawn one by one) a coincident, counts.
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p, at = root(end);
  for (const o of m.curves) {
    if (o.id === id || o.type !== "line" || (root(o.start) !== at && root(o.end) !== at)) continue;
    // Arcs do not block a line: it runs past the point they share. A line running on the same way does.
    const v = sub(pos(m, root(o.start) === at ? o.end : o.start), endPt);
    if (Math.abs(v[0] * dir[1] - v[1] * dir[0]) < 1e-6 && v[0] * dir[0] + v[1] * dir[1] > 1e-6) throw new RangeError("that end is connected to other geometry: a line runs on from it the same way");
  }
  return { end, atB, endPt, dir, length, sh: { kind: "line", a: qa, b: qb } };
}

/** The first geometry line `id` meets growing past its end nearest `at`, or the reach past that end when nothing is in
 *  the way (upstream line_aim). Two curves stopping it equally far are one stop: the first is taken. */
function lineAim(m: SketchModel, id: string, at: Vec2): LineAim | null {
  const le = lineEnd(m, id, at);
  if (!le) return null;
  let best: { travel: number; q: Vec2; by: string } | null = null;
  for (const o of m.curves) {
    if (o.id === id) continue;
    const other = shapeOf(m, o);
    for (const q of intersectionsWithin(le.sh, other)) {
      if (onBounded(other, q) === null) continue;
      const t = paramOf(le.sh, q);
      const travel = le.atB ? (t - 1) * le.length : -t * le.length;
      if (travel <= CUT_TOL) continue;
      if (!best || travel < best.travel - TOL) best = { travel, q, by: o.id };
    }
  }
  if (!best) return { end: le.end, hit: [le.endPt[0] + le.dir[0] * EXTEND_REACH, le.endPt[1] + le.dir[1] * EXTEND_REACH], cutter: null, stop: null };
  return { end: le.end, hit: best.q, cutter: best.by, stop: stopPoint(m, id, best.q) };
}

/** An end of a curve other than `id` at `q`, if one is there. */
function endAt(m: SketchModel, id: string, q: Vec2): string | null {
  for (const o of m.curves) {
    if (o.id === id) continue;
    const e = endsOf(o).find((p) => dist(pos(m, p), q) <= CUT_TOL);
    if (e !== undefined) return e;
  }
  return null;
}

/** The point an extension of `id` stops at when the sketch already has one at `q` (upstream stop_point): another curve's
 *  end there, or a point held at another line's middle (a center rectangle's centre). Null when the stop needs a new
 *  point. */
function stopPoint(m: SketchModel, id: string, q: Vec2): string | null {
  const end = endAt(m, id, q);
  if (end !== null) return end;
  const mid = m.constraints.find((k) => k.kind.kind === "midpoint" && k.kind.curve !== id && dist(pos(m, k.kind.point), q) < CUT_TOL);
  return mid?.kind.kind === "midpoint" ? mid.kind.point : null;
}

/** The line an extension adds from `end` to the stop (upstream add_line_extension): the sketch's own point when the stop
 *  is one, else a new point, held on the curve it stops on. Returns the line's far end. */
function addLineExtension(m: SketchModel, end: string, q: Vec2, stop: string | null, cutter: string | null): string {
  const l = addLineAt(m, { pos: pos(m, end), ref: end }, stop !== null ? { pos: q, ref: stop } : { pos: q });
  if (stop === null && cutter !== null) pin(m, l.end, cutter);
  return l.end;
}

/** Upstream extend's first check: the sketch must solve as it stands, or the test solve below could not tell the move's
 *  own effect from what was already wrong (a free end would then move against a length that holds it). */
function requireSolved(m: SketchModel, solve: Solve | undefined): void {
  if (solve && trySolve(solve, structuredClone(m), {}) === null) throw new RangeError("solve the existing sketch constraints before extending");
}

const inRange = (q: Vec2): boolean => Math.abs(q[0]) <= MODEL_RANGE_MM && Math.abs(q[1]) <= MODEL_RANGE_MM;

/** An extension stops inside the model range, as every drawn point does. */
function requireInRange(q: Vec2): void {
  if (!inRange(q)) throw new RangeError(`the extension would end outside the model range (±${MODEL_RANGE_MM} mm)`);
}

/** Moves free end `end` to `q` in place, held to the point (`stop`) or curve (`cutter`) that stopped it, if the sketch's
 *  constraints let it: upstream's test solve with every other point held, which must leave them all where they are and
 *  `end` at `q` (within upstream's TOL); an offset's copy points are the exception, as they follow their sources after
 *  the solve. False, with `m` unchanged, when they do not. Without a solver the move is taken. The hold goes in before
 *  the solve, as upstream grow_line does (grow_arc adds it after; both land the same). */
function moveEndInPlace(m: SketchModel, end: string, q: Vec2, stop: string | null, cutter: string | null, solve: Solve | undefined): boolean {
  const attempt = structuredClone(m);
  pointById(attempt, end).pos = [q[0], q[1]];
  if (stop !== null) {
    if (stop !== end) addConstraint(attempt, { kind: "coincident", a: end, b: stop });
  } else if (cutter !== null) pin(attempt, end, cutter);
  if (solve) {
    const follows = outputPoints(m);
    const before = new Map(m.points.filter((p) => !follows.has(p.id)).map((p) => [p.id, p.pos] as const));
    const hold = attempt.points.filter((p) => p.id !== end).map((p) => p.id);
    const holdRadii = attempt.curves.filter((c) => c.type === "circle").map((c) => c.id);
    if (!trySolve(solve, attempt, { hold, holdRadii })) return false;
    const stays = (p: { id: string; pos: Vec2 }) => {
      const was = before.get(p.id);
      return was === undefined || dist(p.pos, was) <= TOL;
    };
    if (dist(pos(attempt, end), q) > TOL || !attempt.points.every((p) => p.id === end || stays(p))) return false;
  }
  Object.assign(m, attempt);
  return true;
}

/** Grows line `id` past the end `aim` names, to `aim.hit` (upstream grow_line). An end another curve shares, one a
 *  constraint holds (a coincident, fix, point on a curve, midpoint, symmetry, horizontal or vertical points), or one on a
 *  circle or at an arc's end stays where it is: the extension is a new line from it. A free end moves there, held to the
 *  point or curve that stops it, if the sketch's constraints let it (upstream's test solve with every other point held);
 *  else the extension is a new line too. Returns the point at the stop. */
function growLine(m: SketchModel, id: string, aim: LineAim, solve: Solve | undefined): string {
  const { end, hit: q, cutter, stop } = aim;
  requireInRange(q);
  const ep = pos(m, end);
  const held =
    m.curves.some((o) => o.id !== id && curvePoints(o).includes(end)) ||
    m.constraints.some((k) => holds(k.kind, end)) ||
    m.curves.some((o) => {
      // On a circle means as far from its centre as its radius: an end inside it is not held (#9731).
      if (o.type === "circle") return Math.abs(dist(pos(m, o.center), ep) - o.r) < TOL;
      return o.type === "arc" && [o.start, o.end].some((p) => dist(pos(m, p), ep) < CUT_TOL);
    });
  if (held || !moveEndInPlace(m, end, q, stop, cutter, solve)) return addLineExtension(m, end, q, stop, cutter);
  return end;
}

/** One end of an arc growing along its own circle, and what stops it (upstream ArcAim): the end that grows and the far
 *  end it must not pass, whether the growing end is the arc's `end` (which grows counter-clockwise; `start` grows
 *  clockwise), the circle, the angle the growing end sits at, how far round the extension travels, the point it stops
 *  at and the curve that stops it there (none for a meeting point the caller chose). */
interface ArcAim {
  readonly end: string;
  readonly far: string;
  readonly atB: boolean;
  readonly c: Vec2;
  readonly r: number;
  readonly endAngle: number;
  readonly travel: number;
  readonly hit: Vec2;
  readonly cutter: string | null;
}

/** The end of arc `id` a growth starts from, the end nearest `toward`, and how far round it may travel: up to the far
 *  end, where the arc begins again (upstream arc_end). Null for a curve that is not an arc, or a whole circle. */
function arcEnd(m: SketchModel, id: string, toward: Vec2) {
  const c = curveById(m, id);
  if (c.type !== "arc") return null;
  const sh = shapeOf(m, c);
  if (sh.kind !== "round" || isFull(sh)) return null;
  if (!(sh.r > 0 && Number.isFinite(sh.r))) throw new RangeError("the arc's circle is not usable");
  const qa = pos(m, c.start), qb = pos(m, c.end);
  const atB = dist(toward, qb) <= dist(toward, qa);
  return { end: atB ? c.end : c.start, far: atB ? c.start : c.end, farPt: atB ? qa : qb, atB, c: sh.c, r: sh.r, endAngle: atB ? sh.start + sh.sweep : sh.start, reach: TAU - sh.sweep, angleTol: TOL / sh.r, farTol: CUT_TOL / sh.r };
}

/** The first geometry arc `id` meets growing from its end nearest `at`: past its `end` counter-clockwise, past its
 *  `start` clockwise (upstream arc_aim). With nothing in the way it runs round to its own far end, closing into a whole
 *  circle. An arc on the same circle stops it where that arc begins along the way; the arc already running on into one
 *  is refused. */
function arcAim(m: SketchModel, id: string, at: Vec2): ArcAim | null {
  const ae = arcEnd(m, id, at);
  if (!ae) return null;
  const { atB, c, r, endAngle, reach, angleTol, farTol } = ae;
  const circle: Shape = { kind: "round", c, r, start: 0, sweep: TAU };
  let best: { travel: number; q: Vec2; by: string } | null = null;
  const keep = (travel: number, q: Vec2, by: string) => {
    if (!best || travel < best.travel - angleTol) best = { travel, q, by };
  };
  for (const o of m.curves) {
    if (o.id === id) continue;
    const other = shapeOf(m, o);
    if (o.type === "arc" && other.kind === "round" && dist(other.c, c) <= CUT_TOL && Math.abs(other.r - r) <= CUT_TOL) {
      // A circle passes over arcs lying on it, so no crossing reports them: one stops the extension where it begins.
      const os = other.start, ow = other.sweep;
      const travel = atB ? norm(os - endAngle) : norm(endAngle - os - ow);
      const into = atB ? norm(endAngle - os) : norm(os + ow - endAngle);
      if (travel <= angleTol || into <= angleTol || into < ow - angleTol) throw new RangeError("the arc already continues into another arc on its circle");
      if (travel > reach + farTol) continue;
      const entry = atB ? os : os + ow;
      keep(travel, [c[0] + r * Math.cos(entry), c[1] + r * Math.sin(entry)], o.id);
      continue;
    }
    for (const q of intersectionsWithin(circle, other)) {
      if (onBounded(other, q) === null) continue;
      const angle = Math.atan2(q[1] - c[1], q[0] - c[0]);
      const travel = norm(atB ? angle - endAngle : endAngle - angle);
      // The growing end itself (a curve ending there touches the circle a hair beyond it), or past the far end.
      if (travel <= farTol || travel > reach + farTol) continue;
      keep(travel, q, o.id);
    }
  }
  const found = best as { travel: number; q: Vec2; by: string } | null;
  return { end: ae.end, far: ae.far, atB, c, r, endAngle, travel: found ? found.travel : reach, hit: found ? found.q : ae.farPt, cutter: found ? found.by : id };
}

/** The extension as points along the circle, the growing end first (upstream ArcAim::points). */
function arcAimPoints(a: ArcAim): Vec2[] {
  const n = 64, s = a.atB ? 1 : -1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a.endAngle + (s * a.travel * i) / n;
    return [a.c[0] + a.r * Math.cos(t), a.c[1] + a.r * Math.sin(t)] as Vec2;
  });
}

/** The point an arc's extension ends at when the sketch already has one there (upstream arc_stop): the arc's own far end
 *  (closing the gap between its ends), or another curve's end. Null when the stop needs a new point. */
function arcStop(m: SketchModel, id: string, a: ArcAim): string | null {
  return dist(pos(m, a.far), a.hit) <= CUT_TOL ? a.far : endAt(m, id, a.hit);
}

/** A new arc on arc `id`'s circle, from the growing end to the stop, sweeping the way the extension went (upstream
 *  add_arc_extension): the arc being extended keeps its geometry and its constraints; a new point at the stop is held on
 *  the curve it stops on. Returns the point at the stop. */
function addArcExtension(m: SketchModel, id: string, a: ArcAim, stop: string | null): string {
  const arc = curveById(m, id) as SketchArc;
  const center = { pos: pos(m, arc.center), ref: arc.center };
  const from = { pos: pos(m, a.end), ref: a.end };
  const to = stop !== null ? { pos: pos(m, stop), ref: stop } : { pos: a.hit };
  // Arcs run counter-clockwise from start to end: growing the end runs from it to the stop, growing the start runs from
  // the stop back to it.
  const made = a.atB ? addArc(m, center, from, to) : addArc(m, center, to, from);
  const far = a.atB ? made.end : made.start;
  // A new point stopped on another curve is held on it, as a line's extension holds its new end (upstream leaves it
  // loose, so a later drag of that curve leaves the arc's end behind).
  if (stop === null && a.cutter !== null && a.cutter !== id) pin(m, far, a.cutter);
  return far;
}

/** Grows arc `id` from the end `a` names, to `a.hit` (upstream grow_arc). A free end moves along in place, held to the
 *  point or curve that stops it, if the sketch's constraints let it; an end another curve shares or a constraint holds,
 *  a stop at the arc's own far end, or an end the solve will not move, is joined by a new arc instead. Returns the point
 *  at the stop. */
function growArc(m: SketchModel, id: string, a: ArcAim, solve: Solve | undefined): string {
  requireInRange(a.hit);
  const stop = arcStop(m, id, a);
  const held = m.curves.some((o) => o.id !== id && curvePoints(o).includes(a.end)) || m.constraints.some((k) => holds(k.kind, a.end));
  if (stop === a.far || held || !moveEndInPlace(m, a.end, a.hit, stop, a.cutter, solve)) return addArcExtension(m, id, a, stop);
  return a.end;
}

/**
 * Upstream sketch.extend for one curve: a line grows past its end nearest `at` to the first curve on the way, or
 * EXTEND_REACH into empty space; an arc grows along its circle, either way round, to the first curve on the way, or
 * round to its own far end, closing into a whole circle. A free end moves there in place; an end that carries other
 * geometry or a constraint stays, and the extension is a new line or arc from it. Returns the point at the stop.
 */
export function extendCurve(m: SketchModel, id: string, at: Vec2, solve?: Solve): string {
  refuseEndless(m, [id], "it has no end to extend");
  const c = curveById(m, id);
  if (c.type === "spline" || c.type === "ellipse") throw new RangeError(SPLINE_UNCUT);
  requireSolved(m, solve);
  if (c.type === "arc") {
    const aim = arcAim(m, id, at);
    if (!aim) throw new RangeError("an arc that is already a whole circle has no end to extend");
    return growArc(m, id, aim, solve);
  }
  const aim = lineAim(m, id, at);
  if (!aim) throw new RangeError("only lines and arcs can be extended");
  return growLine(m, id, aim, solve);
}

/** Which end of line or arc `id` an Extend at `at` grows: true for its `end` (upstream extend_end_at). The preview
 *  depends on `at` only through this choice, so a hover may keep its preview while the cursor stays nearer that end. */
export function extendEndAt(m: SketchModel, id: string, at: Vec2): boolean | null {
  const c = m.curves.find((x) => x.id === id);
  if (!c || c.type === "circle" || c.type === "spline" || c.type === "ellipse") return null;
  return dist(at, pos(m, c.end)) <= dist(at, pos(m, c.start));
}

/** What Extend at `at` would add to curve `id`, as a polyline from the growing end (upstream extend_preview and
 *  extend_arc_preview, which the click takes the same aim as); null when the curve cannot grow. */
export function extendPreview(m: SketchModel, id: string, at: Vec2): Vec2[] | null {
  try {
    const c = curveById(m, id);
    if (c.type === "arc") {
      const aim = arcAim(m, id, at);
      return aim ? arcAimPoints(aim) : null;
    }
    const aim = lineAim(m, id, at);
    return aim ? [pos(m, aim.end), aim.hit] : null;
  } catch {
    return null;
  }
}

/** The line or circle a curve of the two-curve form lies on (upstream support). */
type Support = { readonly kind: "line"; readonly p: Vec2; readonly d: Vec2 } | { readonly kind: "circle"; readonly c: Vec2; readonly r: number };

function supportOf(m: SketchModel, id: string): Support {
  const c = curveById(m, id);
  if (c.type === "circle") throw new RangeError("only lines and arcs can be extended: a circle has no end");
  if (c.type === "spline" || c.type === "ellipse") throw new RangeError(SPLINE_UNCUT);
  const sh = shapeOf(m, c);
  if (sh.kind === "line") {
    const d = sub(sh.b, sh.a);
    if (!(Math.hypot(...d) > TOL)) throw new RangeError("a line with no length has no direction to extend");
    return { kind: "line", p: sh.a, d };
  }
  if (sh.kind === "free") throw new RangeError(SPLINE_UNCUT);
  if (!(sh.r > 0 && Number.isFinite(sh.r))) throw new RangeError("the curve's geometry is not usable");
  return { kind: "circle", c: sh.c, r: sh.r };
}

/** Where two supports meet (upstream support_meets, a near-touch counted once); parallel and collinear lines and arcs on
 *  one circle are refused. */
function supportMeets(a: Support, b: Support): Vec2[] {
  const cross = (u: Vec2, v: Vec2) => u[0] * v[1] - u[1] * v[0];
  if (a.kind === "line" && b.kind === "line") {
    const den = cross(a.d, b.d), la = Math.hypot(...a.d);
    if (Math.abs(den) <= 1e-12 * la * Math.hypot(...b.d)) {
      if (Math.abs(cross(sub(b.p, a.p), a.d)) / la <= CUT_TOL) throw new RangeError("these lines are collinear: they lie on one line and never meet at a point");
      throw new RangeError("these lines are parallel: they never meet");
    }
    const s = cross(sub(b.p, a.p), b.d) / den;
    return [[a.p[0] + a.d[0] * s, a.p[1] + a.d[1] * s]];
  }
  if (a.kind === "circle" && b.kind === "circle" && dist(a.c, b.c) <= TOL && Math.abs(a.r - b.r) <= CUT_TOL) throw new RangeError("these arcs lie on one circle: they do not meet at a point");
  // A line or circle the solver made tangent touches within rounding noise: one meeting point, as intersectionsWithin() counts it
  // (upstream support_meets has no tolerance there, and refuses a solver-tangent pair).
  const shape = (x: Support): Shape => (x.kind === "line" ? { kind: "line", a: x.p, b: [x.p[0] + x.d[0], x.p[1] + x.d[1]] } : { kind: "round", c: x.c, r: x.r, start: 0, sweep: TAU });
  return intersectionsWithin(shape(a), shape(b));
}

type Grow = { readonly kind: "line"; readonly aim: LineAim } | { readonly kind: "arc"; readonly aim: ArcAim };

/** How line or arc `id` reaches the meeting point `q` from its end nearest `toward`, and how far it grows (upstream
 *  reach_to); null when `q` lies behind that end (the growth would shorten the curve) or past an arc's far end. */
function reachTo(m: SketchModel, id: string, toward: Vec2, q: Vec2): { grow: Grow; length: number } | null {
  const c = curveById(m, id);
  if (c.type === "line") {
    const le = lineEnd(m, id, toward);
    if (!le) return null;
    const t = paramOf(le.sh, q);
    const travel = le.atB ? (t - 1) * le.length : -t * le.length;
    if (travel < -CUT_TOL) return null;
    return { grow: { kind: "line", aim: { end: le.end, hit: q, cutter: null, stop: stopPoint(m, id, q) } }, length: Math.max(travel, 0) };
  }
  const ae = arcEnd(m, id, toward);
  if (!ae) return null;
  let travel = norm(ae.atB ? Math.atan2(q[1] - ae.c[1], q[0] - ae.c[0]) - ae.endAngle : ae.endAngle - Math.atan2(q[1] - ae.c[1], q[0] - ae.c[0]));
  // Just behind the growing end is the end itself, not a whole turn round.
  if (travel >= TAU - ae.angleTol) travel = 0;
  if (travel > ae.reach + ae.farTol) return null;
  return { grow: { kind: "arc", aim: { end: ae.end, far: ae.far, atB: ae.atB, c: ae.c, r: ae.r, endAngle: ae.endAngle, travel, hit: q, cutter: null } }, length: travel * ae.r };
}

/**
 * Upstream extend_pair: two lines or arcs (`ids`, resolved) grown until they meet, and joined there. Each grows from the end `ats` names
 * for it (the end nearest that point), else from its end nearest the meeting point; of several meeting points, the one
 * with the least growth in all wins, and two with the same growth are refused. A curve that already reaches the point
 * does not grow. Returns the joined end's id.
 */
export function extendPair(m: SketchModel, ids: readonly [string, string], ats: readonly [Vec2, Vec2] | null, solve?: Solve): string {
  refuseEndless(m, ids, "it has no end to extend");
  const cs = ids;
  if (cs[0] === cs[1]) throw new RangeError("`curves` names the same curve twice: give two different curves");
  requireSolved(m, solve);
  const meets = supportMeets(supportOf(m, cs[0]), supportOf(m, cs[1])).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
  const cands = meets.filter(inRange);
  if (!cands.length) throw new RangeError(meets.length ? `these curves meet only outside the model range (±${MODEL_RANGE_MM} mm)` : "these curves do not meet: there is no point to extend them to");
  const toward = (i: 0 | 1, q: Vec2) => (ats ? ats[i] : q);
  const valid: { q: Vec2; length: number }[] = [];
  let firstError: unknown = null;
  for (const q of cands) {
    try {
      const r0 = reachTo(m, cs[0], toward(0, q), q), r1 = reachTo(m, cs[1], toward(1, q), q);
      if (r0 && r1 && valid.every((v) => dist(v.q, q) > CUT_TOL)) valid.push({ q, length: r0.length + r1.length });
    } catch (e) {
      firstError ??= e;
    }
  }
  if (!valid.length) {
    if (firstError) throw firstError;
    throw new RangeError("the curves meet only where growing one would shorten it: the meeting point lies on a curve's body or behind its chosen end; pick the other end with `at`, or extend one curve to the point by hand");
  }
  const least = Math.min(...valid.map((v) => v.length));
  const best = valid.filter((v) => v.length - least <= CUT_TOL);
  if (best.length !== 1) throw new RangeError("the curves meet at two points that take the same growth: extend one of them by hand");
  if (least <= CUT_TOL) throw new RangeError("the two curves already meet there: nothing to extend");
  const q = best[0]!.q;
  // The first grown end becomes the second's stop, so the second joins it; each reach is taken from the sketch as it is
  // by then.
  let joined = "";
  for (const i of [0, 1] as const) {
    const r = reachTo(m, cs[i], toward(i, q), q);
    if (!r) throw new RangeError("the curves do not meet beyond their ends");
    if (r.length <= CUT_TOL) joined = r.grow.aim.end;
    else joined = r.grow.kind === "line" ? growLine(m, cs[i], r.grow.aim, solve) : growArc(m, cs[i], r.grow.aim, solve);
  }
  return joined;
}

/** `m` solved in place with `options`, or null when the solve fails; a solver abort throws. */
function trySolve(solve: Solve, m: SketchModel, options: SolveOptions): SketchModel | null {
  // A solver that throws aborted: that fails the step (the replay retries it), never reads as a move refused, which
  // would quietly add a new curve instead.
  return solve(m, options).status === "ok" ? m : null;
}

/** A curve type as a refusal names it. */
export const CURVE_NAMES: Readonly<Record<SketchCurve["type"], string>> = { line: "a line", circle: "a circle", arc: "an arc", spline: "a spline", ellipse: "an ellipse" };

/** A corner of two lines: the lines, the point they share, and their far ends (upstream corner). */
interface Corner {
  readonly la: string;
  readonly lb: string;
  readonly c: string;
  readonly fa: string;
  readonly fb: string;
}

/** A corner a fillet or chamfer takes: `point` (a point two lines end at) or `a` and `b` (two lines that end at one
 *  point). Lines drawn one by one end at points of their own held by a coincident constraint: they are welded onto one
 *  point first (upstream weld_corner), and what else held b's end (a dimension to the corner, #7507) holds the corner
 *  instead. Lines that share no end are refused (upstream first brings them to meet), and so are ends one constraint
 *  names both of (it would name the corner twice). `tool`: what the refusal of a curve that is not a line names. */
export function cornerOf(m: SketchModel, p: { point?: string; a?: string; b?: string }, tool: "fillet" | "chamfer" = "fillet"): Corner {
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  const lines = m.curves.filter((c): c is Extract<SketchCurve, { type: "line" }> => c.type === "line");
  let la: string, lb: string;
  if (p.point !== undefined) {
    const q = resolvePointOf(m, p.point);
    const here = (c: SketchCurve) => endsOf(c).some((e) => root(e) === root(q));
    const at = lines.filter(here);
    // A construction line ending there too (a diagonal) is not one of the corner's sides (#1026), nor is one beside a
    // drawn line and a drawn arc: that corner is the line's and the arc's (corners.ts roundCorner).
    const arcThere = m.curves.some((c) => c.type === "arc" && !c.construction && here(c));
    const sides = at.length === 2 && !arcThere ? at : at.filter((l) => !l.construction);
    if (sides.length !== 2) throw new RangeError(`the corner must join exactly two lines (or give the two lines as a and b)${whatMeets(m, q)}`);
    [la, lb] = [sides[0]!.id, sides[1]!.id];
  } else {
    if (p.a === undefined || p.b === undefined) throw new RangeError("give the corner's point, or its two lines as a and b");
    [la, lb] = [p.a, p.b];
    checkCornerCurves(m, p);
  }
  const A = curveById(m, la), B = curveById(m, lb);
  if (A.type !== "line" || B.type !== "line") {
    // Upstream says "fillets and chamfers work on two lines" for both, though its fillet rounds a line and an arc
    // (corners.ts roundCorner, which a fillet tries when this refuses).
    if (tool === "fillet") throw new RangeError("a fillet rounds a corner where two lines or arcs meet at an end");
    const other = A.type !== "line" ? A : B;
    throw new RangeError(`a chamfer cuts a corner of two lines, and ${other.id} is ${CURVE_NAMES[other.type]}${other.type === "arc" ? ": Fillet rounds a corner of a line and an arc" : ""}`);
  }
  let shared = [A.start, A.end].find((x) => x === B.start || x === B.end);
  if (shared === undefined) {
    // Welded: B's end in A's corner group becomes A's point everywhere the sketch names it (curves and constraints),
    // and the coincidences that now join the corner to itself go. The origin is never welded away: it is the corner.
    const ea = [A.start, A.end].find((x) => [B.start, B.end].some((y) => root(y) === root(x)));
    const eb = ea === undefined ? undefined : [B.start, B.end].find((y) => root(y) === root(ea));
    if (ea === undefined || eb === undefined) throw new RangeError("the lines must share a corner point");
    const [keep, gone] = eb === ORIGIN ? [eb, ea] : [ea, eb];
    if (m.constraints.some((k) => k.kind.kind !== "coincident" && constraintRefs(k.kind).points.includes(keep) && constraintRefs(k.kind).points.includes(gone))) {
      throw new RangeError("a constraint measures between the corner's two ends: delete it, or join the lines first");
    }
    weldPoint(m, gone, keep);
    shared = keep;
  }
  const a2 = curveById(m, la) as typeof A, b2 = curveById(m, lb) as typeof B;
  return { la, lb, c: shared, fa: a2.start === shared ? a2.end : a2.start, fb: b2.start === shared ? b2.end : b2.start };
}

/** How near (mm) two ends lie to be at one place, and an end to a curve to lie on it: where profiles let an end touch
 *  (upstream END_TOL). A solved sketch leaves ends that touch a few millionths of a millimetre apart. */
export const END_TOL = 1e-5;

/** A corner given as `a` and `b` names two curves of the sketch, and two different ones (upstream check_corner_curves). */
export function checkCornerCurves(m: SketchModel, p: { point?: string; a?: string; b?: string }): void {
  if (p.point !== undefined) return;
  for (const id of [p.a, p.b]) if (id !== undefined && !m.curves.some((c) => c.id === id)) throw new RangeError(`unknown curve \`${id}\``);
  if (p.a !== undefined && p.a === p.b) throw new RangeError("`a` and `b` must be two different curves");
}

/** What a refused corner `q` joins where the sketch looks right, to follow the refusal (upstream what_meets, #37297): the
 *  curves of more than two, with one that lies on another and so cannot be seen, or the only one, with the ends that touch
 *  it without being tied to it. Empty where neither is so. */
function whatMeets(m: SketchModel, q: string): string {
  const NAMED = 6;
  const groups = coincidentGroups(m), root = (x: string) => groups.get(x) ?? x;
  const names = (cs: readonly SketchCurve[]) => cs.slice(0, NAMED).map((c) => `\`${c.id}\``).join(", ") + (cs.length > NAMED ? ", …" : "");
  const drawn = m.curves.filter((c) => !c.construction && endsOf(c).length);
  const at = drawn.filter((c) => endsOf(c).some((e) => root(e) === root(q)));
  const what = at.every((c) => c.type === "line") ? "lines" : "curves";
  if (at.length > 2) {
    // A line from the corner whose far end is on another line there lies on it.
    const lines = at.slice(0, 50).flatMap((c) => (c.type === "line" ? [{ id: c.id, near: pointById(m, c.start).pos, far: pointById(m, c.end).pos, out: root(c.start) === root(q) }] : []));
    const onIt = ({ near, far }: (typeof lines)[number], p: Vec2) => {
      const d: Vec2 = [far[0] - near[0], far[1] - near[1]], l2 = d[0] ** 2 + d[1] ** 2;
      const t = l2 > 0 ? Math.min(Math.max(((p[0] - near[0]) * d[0] + (p[1] - near[1]) * d[1]) / l2, 0), 1) : 0;
      return dist(p, [near[0] + d[0] * t, near[1] + d[1] * t]) <= END_TOL;
    };
    let hidden = "";
    for (const l of lines) {
      const under = lines.find((o) => o.id !== l.id && onIt(o, l.out ? l.far : l.near));
      if (under) {
        hidden = `; \`${l.id}\` lies on \`${under.id}\``;
        break;
      }
    }
    return `; ${at.length} ${what} meet at \`${q}\`: ${names(at)}${hidden}`;
  }
  if (at.length !== 1) return "";
  const here = pointById(m, q).pos;
  const loose = drawn.filter((c) => c !== at[0] && c.link === undefined && endsOf(c).some((e) => dist(pointById(m, e).pos, here) <= END_TOL));
  if (!loose.length) return "";
  const [end, are] = loose.length === 1 ? ["ends", "isn't"] : ["end", "aren't"];
  return `; only ${names(at)} ends at \`${q}\`: ${names(loose)} ${end} at the same place but ${are} tied to it (add a Coincident constraint first)`;
}

function resolvePointOf(m: SketchModel, ref: string): string {
  const id = resolvePoint(m, ref);
  if (!id) throw new RangeError(`unknown sketch point ${ref}`);
  return id;
}

/** Renames point `from` to `to` wherever the sketch names it. */
function renamePoint(m: SketchModel, from: string, to: string): void {
  m.points = m.points.map((q) => (q.id === from ? { ...q, id: to } : q));
  retargetPoint(m, from, to);
}

/** Makes every curve and constraint that names point `from` name point `to` instead. */
export function retargetPoint(m: SketchModel, from: string, to: string): void {
  const r = (q: string) => (q === from ? to : q);
  // Curves that do not name it stay the same objects (a trim along a path keeps their traced polylines by object).
  m.curves = m.curves.map((c) => (!curvePoints(c).includes(from) ? c : renameCurve(c, c.id, r)));
  m.constraints = m.constraints.map((k) => ({ ...k, kind: mapConstraintRefs(k.kind, r, (c) => c) }));
}

/** Point `gone` welded into point `keep` (a corner's two ends becoming one): everything that named `gone` names `keep`,
 *  `keep` is fixed if `gone` was, and the point goes. The coincidences that now join `keep` to itself go, and a constraint
 *  the merge made the same as another is said once (only one the merge changed can repeat another). */
export function weldPoint(m: SketchModel, gone: string, keep: string): void {
  if (pointById(m, gone).fixed) m.points = m.points.map((x) => (x.id === keep ? { ...x, fixed: true } : x));
  const before = m.constraints.map((k) => JSON.stringify(k.kind));
  retargetPoint(m, gone, keep);
  const after = m.constraints.map((k) => JSON.stringify(k.kind));
  m.constraints = m.constraints.filter((k, i) => {
    if (k.kind.kind === "coincident" && k.kind.a === k.kind.b) return false;
    return !(after[i] !== before[i] && after.some((x, j) => j !== i && x === after[i] && (j < i || after[j] === before[j])));
  });
  m.points = m.points.filter((x) => x.id !== gone);
}

/** Equal lengths, midpoints and points at a share of its length describe the whole side, not its shortened piece: they move to a construction line over
 *  the original side (upstream keep_side_relations). */
function keepSideRelations(m: SketchModel, line: string): void {
  const l = curveById(m, line) as Extract<SketchCurve, { type: "line" }>;
  const affected = (k: SketchModel["constraints"][number]) => (k.kind.kind === "equal" && (k.kind.a === line || k.kind.b === line)) || ((k.kind.kind === "midpoint" || k.kind.kind === "point_along") && k.kind.curve === line);
  if (!m.constraints.some(affected)) return;
  const support = addLine(m, l.start, l.end, true).id;
  const to = (x: string) => (x === line ? support : x);
  m.constraints = m.constraints.map((k) => (affected(k) ? { ...k, kind: mapConstraintRefs(k.kind, (q) => q, to) } : k));
}

/**
 * Upstream cut_corner and keep_corner: points `da` along line a and `db` along line b from the corner; the lines end
 * there now. The corner point stays as a virtual sharp corner, held on both lines, when anything measures to it or
 * places it (a constraint on it, either line's length, which becomes the distance from the far end to it, the origin,
 * or another curve ending there); a corner named after one of the two lines (`l1.end`) is renamed `cornerN`, so that
 * name follows the line's new end. Otherwise the corner point goes.
 */
function cutCorner(m: SketchModel, k: Corner, da: number, db: number): { ta: string; tb: string } {
  const pc = pointById(m, k.c).pos, pa = pointById(m, k.fa).pos, pb = pointById(m, k.fb).pos;
  if (!(da > 1e-9 && db > 1e-9 && da < dist(pc, pa) - 1e-9 && db < dist(pc, pb) - 1e-9)) throw new RangeError("too large for these lines");
  const u: Vec2 = [(pa[0] - pc[0]) / dist(pc, pa), (pa[1] - pc[1]) / dist(pc, pa)], v: Vec2 = [(pb[0] - pc[0]) / dist(pc, pb), (pb[1] - pc[1]) / dist(pc, pb)];
  const ta = addPoint(m, [pc[0] + u[0] * da, pc[1] + u[1] * da]).id, tb = addPoint(m, [pc[0] + v[0] * db, pc[1] + v[1] * db]).id;
  keepSideRelations(m, k.la);
  keepSideRelations(m, k.lb);
  for (const [l, t] of [[k.la, ta], [k.lb, tb]] as const) {
    const L = curveById(m, l) as Extract<SketchCurve, { type: "line" }>;
    replaceCurve(m, l, L.start === k.c ? { ...L, start: t } : { ...L, end: t });
  }
  keepCorner(m, k.c, [k.la, ta], [k.lb, tb]);
  return { ta, tb };
}

/**
 * Upstream keep_corner: corner point `c` of curves `ca` and `cb`, whose corner ends were just moved to `na` and `nb`,
 * stays as a virtual sharp corner held on both curves when anything measures to it or places it (a constraint on it,
 * either line's length, which becomes the distance from the far end to it, the origin, or another curve ending there);
 * a corner named after one of the two curves (`l1.end`) is renamed `cornerN`, so that name follows the curve's new end.
 * Otherwise the corner point goes.
 */
export function keepCorner(m: SketchModel, c: string, [ca, na]: readonly [string, string], [cb, nb]: readonly [string, string]): void {
  const used = m.curves.some((x) => curvePoints(x).includes(c));
  let moved = m.constraints.some((q) => constraintRefs(q.kind).points.includes(c));
  m.constraints = m.constraints.map((q) => {
    if (q.kind.kind !== "length" || (q.kind.curve !== ca && q.kind.curve !== cb)) return q;
    const L = curveById(m, q.kind.curve);
    if (L.type !== "line") return q;
    moved = true;
    const end = q.kind.curve === ca ? na : nb;
    return { ...q, kind: L.start === end ? { kind: "distance", a: c, b: L.end, value: q.kind.value } : { kind: "distance", a: L.start, b: c, value: q.kind.value } };
  });
  if (!moved && !used && c !== ORIGIN) {
    m.points = m.points.filter((q) => q.id !== c);
    return;
  }
  for (const l of [ca, cb]) if (!m.constraints.some((q) => q.kind.kind === "point_on_curve" && q.kind.point === c && q.kind.curve === l)) addConstraint(m, { kind: "point_on_curve", point: c, curve: l });
  const own = /^(.+)\.(start|end)$/.exec(c);
  if (!used && own && (own[1] === ca || own[1] === cb)) renamePoint(m, c, fresh(m, "corner"));
}

/** The angle between a corner's two lines, in (0, π). */
function cornerAngle(m: SketchModel, k: Corner): number {
  const pc = pointById(m, k.c).pos, u = sub(pointById(m, k.fa).pos, pc), v = sub(pointById(m, k.fb).pos, pc);
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
}

/**
 * Upstream fillet_corner for two lines: an arc of radius `r` tangent to both, the lines cut back to where it touches
 * them. A radius that needs all of a line (the second corner of a side filleted with half its length, #2500) takes the
 * line away: the arc ends where the line ended, tangent to the curve going on from there. Refused for parallel lines
 * and a radius that needs more than a whole line. Returns the arc.
 */
export function filletCorner(m: SketchModel, k: Corner, r: number): string {
  const angle = cornerAngle(m, k), half = angle / 2;
  if (!(half >= 1e-6 && half <= Math.PI / 2 - 1e-9)) throw new RangeError("the lines are parallel");
  const d = r / Math.tan(half);
  const pc = pointById(m, k.c).pos, pa = pointById(m, k.fa).pos, pb = pointById(m, k.fb).pos;
  const lenA = dist(pc, pa), lenB = dist(pc, pb), tol = 1e-7 * (1 + Math.max(lenA, lenB));
  if (d > lenA + tol || d > lenB + tol) throw new RangeError(`the radius is too large for that corner (it needs ${d.toFixed(3)} mm of each line)`);
  // The arc ends at a spent line's far end along that line's direction: only a curve going on that way there (or none)
  // can be held tangent to it. With any other, a line the radius leaves more than 1e-9 mm of is cut as before #2500
  // (a stub stays); one it needs all of is refused as too large, and nothing moves.
  const spent = (len: number, line: string, far: string): boolean => {
    if (d < len - tol || continuesFrom(m, line, far, k.c)) return d >= len - tol;
    if (d < len - 1e-9) return false;
    throw new RangeError(`the radius is too large for that corner (it needs ${d.toFixed(3)} mm of each line)`);
  };
  const spentA = spent(lenA, k.la, k.fa), spentB = spent(lenB, k.lb, k.fb);
  // A spent line is cut just short of its far end, and the stub is removed below.
  const short = (len: number) => len - Math.max(len * 1e-6, 1e-6);
  const u = sub(pa, pc), v = sub(pb, pc), lu = Math.hypot(...u), lv = Math.hypot(...v);
  const bis: Vec2 = [u[0] / lu + v[0] / lv, u[1] / lu + v[1] / lv], lb = Math.hypot(...bis);
  const center: Vec2 = [pc[0] + (bis[0] / lb) * (r / Math.sin(half)), pc[1] + (bis[1] / lb) * (r / Math.sin(half))];
  const { ta, tb } = cutCorner(m, k, spentA ? short(lenA) : d, spentB ? short(lenB) : d);
  const qa = pointById(m, ta).pos, qb = pointById(m, tb).pos;
  const ccw = (qa[0] - center[0]) * (qb[1] - center[1]) - (qa[1] - center[1]) * (qb[0] - center[0]) > 0;
  const arc = ccw ? addArc(m, { pos: center }, { pos: qa, ref: ta }, { pos: qb, ref: tb }) : addArc(m, { pos: center }, { pos: qb, ref: tb }, { pos: qa, ref: ta });
  for (const [line, t, spent, far] of [[k.la, ta, spentA, k.fa], [k.lb, tb, spentB, k.fb]] as const) {
    if (!spent) {
      addConstraint(m, { kind: "tangent", a: line, b: arc.id });
      continue;
    }
    // The arc ends where the line did, tangent to the curve that goes on from there; the line's stub goes.
    const a = curveById(m, arc.id) as SketchArc;
    replaceCurve(m, arc.id, { ...a, start: a.start === t ? far : a.start, end: a.end === t ? far : a.end });
    const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
    const next = m.curves.find((c) => c.id !== line && c.id !== arc.id && !c.construction && endsOf(c).some((e) => root(e) === root(far)));
    if (next) addConstraint(m, { kind: "tangent", a: next.id, b: arc.id });
    removeCurve(m, line);
  }
  return arc.id;
}

/** Whether the drawn curves going on from line `line`'s far end `far` (away from `corner`) leave it along the line's
 *  direction: none, or exactly one whose tangent there is the line's within 1e-6 rad. */
function continuesFrom(m: SketchModel, line: string, far: string, corner: string): boolean {
  // Ends held at the far end by a coincident constraint (a line drawn on in a second call) go on from it too.
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  const next = m.curves.filter((c) => c.id !== line && !c.construction && endsOf(c).some((e) => root(e) === root(far)));
  if (!next.length) return true;
  if (next.length > 1) return false;
  const f = pointById(m, far).pos, cp = pointById(m, corner).pos;
  const u = sub(f, cp), lu = Math.hypot(...u);
  const c = next[0]!;
  let t: Vec2;
  const atStart = root(endsOf(c)[0] ?? "") === root(far);
  if (c.type === "line") t = sub(pointById(m, atStart ? c.end : c.start).pos, f);
  else if (c.type === "arc") {
    const ctr = pointById(m, c.center).pos, r = sub(f, ctr);
    // Counter-clockwise from its start: leaving its start turns left of the radius, leaving its end right of it.
    t = atStart ? [-r[1], r[0]] : [r[1], -r[0]];
  } else return false;
  const lt = Math.hypot(...t);
  if (!(lu > 0 && lt > 0)) return false;
  const cross = (u[0] * t[1] - u[1] * t[0]) / (lu * lt), dot = (u[0] * t[0] + u[1] * t[1]) / (lu * lt);
  return dot > 0 && Math.abs(cross) <= 1e-6;
}

/** Upstream chamfer_corner: the corner cut by a line `da` back along line a and `db` along line b (from `dists`, given
 *  the corner's angle). Returns the new line. */
export function chamferCorner(m: SketchModel, k: Corner, dists: (angle: number) => [number, number]): string {
  const angle = cornerAngle(m, k);
  if (!(angle >= 2e-6 && angle <= Math.PI - 2e-9)) throw new RangeError("the lines are parallel");
  const [da, db] = dists(angle);
  const { ta, tb } = cutCorner(m, k, da, db);
  return addLine(m, ta, tb).id;
}
