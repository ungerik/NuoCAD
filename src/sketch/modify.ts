// Trim, Break and Extend, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (cut_points, add_cut, pin,
// split_at, tie, release_extent, endpoint_tangencies, trim_cuts, remove_piece, break_cmd, line_aim, grow_line) onto the
// sketch model: lines, circles and arcs. A curve is cut where other curves cross it or end on it; the new ends are held
// where they were cut (coincident with the cutting curve's end there, else on that curve), and the pieces of one curve
// stay one (lines collinear, arcs on one circle). The piece that keeps the curve's id keeps its constraints.

import type { Vec2 } from "../kernel/types.js";
import type { Solve, SolveOptions } from "./solver.js";
import { addArc, addConstraint, addLine, addPoint, coincidentGroups, constraintRefs, curveById, curvePoints, curveRolePoint, dist, fresh, mapConstraintRefs, ORIGIN, pointById, resolvePoint, sub, type SketchArc, type SketchCurve, type SketchModel } from "./model.js";

/** Within this (mm) a point is on a curve or at another point (upstream TOL * 10). */
export const CUT_TOL = 1e-6;
/** The most points one sketch.break takes (upstream MAX_BREAK_POINTS). */
export const MAX_BREAK_POINTS = 1000;
/** A cut nearer than this to an end or another cut makes no piece (upstream BREAK_GAP). */
const BREAK_GAP = 1e-6;
const TAU = 2 * Math.PI;

/** A curve's carrier and its bounded part: a segment `a`→`b` (t in [0, 1]), or a circle about `c` from angle `a0`
 *  counter-clockwise through `sweep` (t is the angle past `a0`; a whole circle sweeps 2π). */
export type Shape = { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 } | { readonly kind: "round"; readonly c: Vec2; readonly r: number; readonly a0: number; readonly sweep: number };

const norm = (a: number) => ((a % TAU) + TAU) % TAU;

export function shapeOf(m: SketchModel, c: SketchCurve): Shape {
  if (c.type === "line") return { kind: "line", a: pointById(m, c.start).pos, b: pointById(m, c.end).pos };
  const ctr = pointById(m, c.center).pos;
  if (c.type === "circle") return { kind: "round", c: ctr, r: c.r, a0: 0, sweep: TAU };
  const s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
  const a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]);
  const sweep = norm(Math.atan2(e[1] - ctr[1], e[0] - ctr[0]) - a0);
  return { kind: "round", c: ctr, r: dist(ctr, s), a0, sweep: sweep < 1e-12 ? TAU : sweep };
}

export const isFull = (sh: Shape): boolean => sh.kind === "round" && sh.sweep >= TAU - 1e-12;
export const range = (sh: Shape): [number, number] => (sh.kind === "line" ? [0, 1] : [0, sh.sweep]);

export function pointOf(sh: Shape, t: number): Vec2 {
  if (sh.kind === "line") return [sh.a[0] + (sh.b[0] - sh.a[0]) * t, sh.a[1] + (sh.b[1] - sh.a[1]) * t];
  return [sh.c[0] + sh.r * Math.cos(sh.a0 + t), sh.c[1] + sh.r * Math.sin(sh.a0 + t)];
}

/** The parameter of `p` on the carrier (the angle past the start, in [0, 2π), on a circle). */
export function paramOf(sh: Shape, p: Vec2): number {
  if (sh.kind === "round") return norm(Math.atan2(p[1] - sh.c[1], p[0] - sh.c[0]) - sh.a0);
  const d = sub(sh.b, sh.a), l2 = d[0] ** 2 + d[1] ** 2;
  return l2 > 0 ? ((p[0] - sh.a[0]) * d[0] + (p[1] - sh.a[1]) * d[1]) / l2 : 0;
}

/** The distance from `p` to the carrier (the whole line or circle). */
function carrierDist(sh: Shape, p: Vec2): number {
  if (sh.kind === "round") return Math.abs(dist(sh.c, p) - sh.r);
  const d = sub(sh.b, sh.a), l = Math.hypot(d[0], d[1]);
  return l > 0 ? Math.abs((p[0] - sh.a[0]) * d[1] - (p[1] - sh.a[1]) * d[0]) / l : dist(sh.a, p);
}

/** The parameter of `p` on the bounded curve, its ends included; null off it (upstream on_bounded). */
export function onBounded(sh: Shape, p: Vec2): number | null {
  if (carrierDist(sh, p) > CUT_TOL) return null;
  const t = paramOf(sh, p);
  if (isFull(sh)) return t;
  const slack = CUT_TOL / Math.max(sh.kind === "line" ? dist(sh.a, sh.b) : sh.r, 1e-12);
  if (sh.kind === "round" && t > sh.sweep + slack && TAU - t <= slack) return 0; // just before the start
  return t >= -slack && t <= range(sh)[1] + slack ? t : null;
}

/** Where two carriers meet, a touch within `tol` counting as one point (upstream intersections_within: a line or circle
 *  the solver made tangent touches within rounding noise, #588, #5074). */
export function crossings(p: Shape, q: Shape, tol = CUT_TOL): Vec2[] {
  if (p.kind === "line" && q.kind === "line") {
    const d1 = sub(p.b, p.a), d2 = sub(q.b, q.a), den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-12 * Math.hypot(...d1) * Math.hypot(...d2)) return [];
    const w = sub(q.a, p.a), t = (w[0] * d2[1] - w[1] * d2[0]) / den;
    return [pointOf(p, t)];
  }
  if (p.kind === "round" && q.kind === "line") return crossings(q, p, tol);
  if (p.kind === "line" && q.kind === "round") {
    const d = sub(p.b, p.a), l = Math.hypot(d[0], d[1]);
    if (!(l > 0)) return [];
    const u: Vec2 = [d[0] / l, d[1] / l], w = sub(q.c, p.a);
    const along = w[0] * u[0] + w[1] * u[1], off = Math.abs(w[0] * u[1] - w[1] * u[0]);
    const foot: Vec2 = [p.a[0] + u[0] * along, p.a[1] + u[1] * along];
    if (off > q.r + tol) return [];
    if (off >= q.r - tol) return [foot];
    const h = Math.sqrt(q.r * q.r - off * off);
    return [[foot[0] - u[0] * h, foot[1] - u[1] * h], [foot[0] + u[0] * h, foot[1] + u[1] * h]];
  }
  if (p.kind !== "round" || q.kind !== "round") return [];
  const d = dist(p.c, q.c);
  if (d < 1e-12 || d > p.r + q.r + tol || d < Math.abs(p.r - q.r) - tol) return [];
  const a = (p.r * p.r - q.r * q.r + d * d) / (2 * d);
  const u: Vec2 = [(q.c[0] - p.c[0]) / d, (q.c[1] - p.c[1]) / d], base: Vec2 = [p.c[0] + u[0] * a, p.c[1] + u[1] * a];
  const h2 = p.r * p.r - a * a;
  if (h2 <= tol * Math.max(p.r, 1)) return [base];
  const h = Math.sqrt(h2);
  return [[base[0] - u[1] * h, base[1] + u[0] * h], [base[0] + u[1] * h, base[1] - u[0] * h]];
}

/** A curve's end points: a line's or an arc's (a circle has none). */
function endsOf(c: SketchCurve): string[] {
  return c.type === "circle" ? [] : [c.start, c.end];
}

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
    const pts = [...crossings(sh, other), ...endsOf(o).map((e) => pointById(m, e).pos)];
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
  const at = pointById(m, p).pos;
  const e = endsOf(curveById(m, by)).find((q) => dist(pointById(m, q).pos, at) < CUT_TOL);
  if (e !== undefined) {
    if (e !== p) addConstraint(m, { kind: "coincident", a: p, b: e });
    return;
  }
  addConstraint(m, { kind: "point_on_curve", point: p, curve: by });
}

function replaceCurve(m: SketchModel, id: string, next: SketchCurve): void {
  m.curves = m.curves.map((c) => (c.id === id ? next : c));
}

/** Splits curve `id` at the parameters `ts` (ascending): its pieces in order (the first keeps the id) and the new points
 *  (upstream split_at). A circle needs two cuts and becomes arcs. */
function splitAt(m: SketchModel, id: string, ts: readonly number[]): { pieces: string[]; points: string[] } {
  const c = curveById(m, id), sh = shapeOf(m, c);
  const points = ts.map((t) => addPoint(m, pointOf(sh, t)).id);
  const pieces = [id];
  if (c.type === "line") {
    const chain = [c.start, ...points, c.end];
    replaceCurve(m, id, { ...c, end: chain[1]! });
    for (let i = 1; i < chain.length - 1; i++) pieces.push(addLine(m, chain[i]!, chain[i + 1]!, c.construction).id);
    return { pieces, points };
  }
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
function renameStrayOwnPoints(m: SketchModel, curve: string): void {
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
 *  release_extent): a line's length becomes the distance between its old ends; an equal length with another line and a
 *  midpoint on it go. */
function releaseExtent(m: SketchModel, id: string): void {
  const c = curveById(m, id);
  m.constraints = m.constraints.flatMap((k) => {
    const kind = k.kind;
    if (kind.kind === "length" && kind.curve === id) return c.type === "line" ? [{ ...k, kind: { kind: "distance" as const, a: c.start, b: c.end, value: kind.value } }] : [];
    if (kind.kind === "equal" && c.type === "line" && (kind.a === id || kind.b === id)) return [];
    if (kind.kind === "midpoint" && kind.curve === id) return [];
    return [k];
  });
}

/** Tangencies tied to one of the curve's ends (upstream endpoint_tangencies): constraint id and the end. */
function endpointTangencies(m: SketchModel, id: string): [string, string][] {
  const c = curveById(m, id);
  if (c.type === "circle") return [];
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  const out: [string, string][] = [];
  for (const k of m.constraints) {
    if (k.kind.kind !== "tangent" || (k.kind.a !== id && k.kind.b !== id)) continue;
    const o = curveById(m, k.kind.a === id ? k.kind.b : k.kind.a);
    const oe = endsOf(o).map(root);
    const atStart = oe.includes(root(c.start)), atEnd = oe.includes(root(c.end));
    if (atStart !== atEnd) out.push([k.id, atStart ? c.start : c.end]);
  }
  return out;
}

/** Removes curve `id`, its own points nothing else uses, and the constraints on them (upstream remove_curves). */
function removeCurve(m: SketchModel, id: string): void {
  const own = curvePoints(curveById(m, id));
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
  const c = curveById(m, id);
  const sh = shapeOf(m, c);
  const tq = paramOf(sh, at);
  const removedPiece = trimPiece(m, id, at);
  const { cuts, full } = trimCuts(m, id);
  const b = around(cuts, full, tq);
  if (!b.length) {
    removeCurve(m, id);
    return { deleted: id, removed: removedPiece };
  }
  releaseExtent(m, id);
  const tangencies = endpointTangencies(m, id);
  const ts = b.map((k) => k.t);
  const { pieces, points } = splitAt(m, id, ts);
  points.forEach((p, i) => pin(m, p, b[i]!.by));
  const k = full ? (tq > ts[0]! && tq < ts[1]! ? 0 : 1) : ts.filter((t) => t < tq).length;
  let gone = pieces[k]!;
  if (gone === id) {
    // The curve keeps its id (and its constraints): it takes a kept piece's geometry.
    const other = pieces.find((x) => x !== id)!;
    const mine = curveById(m, id), theirs = curveById(m, other);
    replaceCurve(m, id, { ...theirs, id, construction: mine.construction } as SketchCurve);
    replaceCurve(m, other, { ...mine, id: other } as SketchCurve);
    gone = other;
  }
  const keep = pieces.filter((x) => x !== gone);
  for (const [kid, end] of tangencies) {
    const owner = keep.find((x) => endsOf(curveById(m, x)).includes(end));
    m.constraints = m.constraints.map((q) => (q.id === kid && q.kind.kind === "tangent" && owner ? { ...q, kind: { ...q.kind, a: q.kind.a === id ? owner : q.kind.a, b: q.kind.b === id ? owner : q.kind.b } } : q));
  }
  tie(m, keep);
  removeCurve(m, gone);
  renameStrayOwnPoints(m, id);
  return { trimmed: id, removed: removedPiece };
}

/**
 * Upstream break_cmd: splits curve `id` at the crossings bracketing `at` (each new end held where it was cut), or at
 * `points` projected onto it, into pieces kept one curve. Refused where nothing breaks it, or it is already broken there.
 */
export function breakCurve(m: SketchModel, id: string, at: Vec2 | null, points: readonly Vec2[] | null): string[] {
  const c = curveById(m, id), sh = shapeOf(m, c);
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
  const { pieces, points: made } = splitAt(m, id, kept.map((k) => k.t));
  made.forEach((p, i) => {
    const by = kept[i]!.by;
    if (by) pin(m, p, by);
  });
  tie(m, pieces);
  renameStrayOwnPoints(m, id);
  return pieces;
}

/** Whether a constraint holds point `p` in place (upstream grow_line's end_is_held): ties it to another point, fixes
 *  it, or keeps it on a curve, at a middle, level with or mirrored to another point. */
function holds(k: SketchModel["constraints"][number]["kind"], p: string): boolean {
  switch (k.kind) {
    case "coincident":
    case "horizontal_points":
    case "vertical_points":
    case "symmetric": return k.a === p || k.b === p;
    case "fix": return k.point === p;
    case "point_on_curve":
    case "midpoint": return k.point === p;
    default: return false;
  }
}

/**
 * Upstream extend for a line (line_aim, grow_line): its end nearest `at` runs on along the line to the nearest curve in
 * the way and is held there. An end another curve shares, one a constraint holds (a coincident, fix, point on a curve,
 * midpoint, symmetry, or horizontal or vertical points), or one lying on a circle or at an arc's end, is refused: it
 * would drag that geometry along. With `solve`, the move is tried on a copy with every other point held, as upstream
 * does, and refused when the sketch's constraints (the line's own length, say) would not let the end go there. Arcs, and
 * a line with nothing in the way, are refused (NuoCAD does not grow arcs, extend into empty space, or add a new line
 * from a held end yet).
 */
export function extendLine(m: SketchModel, id: string, at: Vec2, solve?: Solve): { end: string; to: Vec2; by: string } {
  const c = curveById(m, id);
  if (c.type !== "line") throw new RangeError("only lines extend in NuoCAD so far");
  const a = pointById(m, c.start).pos, b = pointById(m, c.end).pos;
  const fromEnd = dist(at, b) <= dist(at, a);
  const end = fromEnd ? c.end : c.start, from = fromEnd ? b : a, back = fromEnd ? a : b;
  if (m.curves.some((o) => o.id !== id && curvePoints(o).includes(end))) throw new RangeError("that end is shared with another curve");
  if (m.constraints.some((k) => holds(k.kind, end))) throw new RangeError("that end is held to another point");
  const onRound = m.curves.some((o) => {
    if (o.type === "line" || o.id === id) return false;
    if (o.type === "circle") return Math.abs(dist(pointById(m, o.center).pos, from) - o.r) < CUT_TOL;
    return [o.start, o.end].some((q) => dist(pointById(m, q).pos, from) < CUT_TOL);
  });
  if (onRound) throw new RangeError("that end lies on a circle or arc");
  const len = dist(back, from);
  if (!(len > 0)) throw new RangeError("the line has no length");
  const u: Vec2 = [(from[0] - back[0]) / len, (from[1] - back[1]) / len];
  const ray: Shape = { kind: "line", a: back, b: from };
  let best: { s: number; q: Vec2; by: string } | null = null;
  for (const o of m.curves) {
    if (o.id === id) continue;
    const other = shapeOf(m, o);
    for (const q of crossings(ray, other)) {
      if (onBounded(other, q) === null) continue;
      const s = (q[0] - from[0]) * u[0] + (q[1] - from[1]) * u[1];
      if (s > CUT_TOL && (!best || s < best.s)) best = { s, q, by: o.id };
    }
  }
  if (!best) throw new RangeError("nothing to extend to: no curve lies ahead of that end");
  // The sketch as it solves now, so the attempt below tells the move's own effect apart from a sketch already unsolved.
  const solves = solve !== undefined && trySolve(solve, structuredClone(m), {}) !== null;
  pointById(m, end).pos = best.q;
  pin(m, end, best.by);
  if (solves) {
    const attempt = structuredClone(m);
    const hold = attempt.points.filter((q) => q.id !== end).map((q) => q.id);
    const holdRadii = attempt.curves.filter((c) => c.type === "circle").map((c) => c.id);
    const solved = trySolve(solve, attempt, { hold, holdRadii });
    const stays = solved !== null && dist(pointById(solved, end).pos, best.q) <= CUT_TOL && solved.points.every((q) => q.id === end || dist(q.pos, pointById(m, q.id).pos) <= CUT_TOL);
    if (!stays) throw new RangeError("the sketch's constraints do not let that end move there (a length or another constraint holds the line)");
  }
  return { end, to: best.q, by: best.by };
}

/** `m` solved in place with `options`, or null when the solve fails or the solver aborts. */
function trySolve(solve: Solve, m: SketchModel, options: SolveOptions): SketchModel | null {
  try {
    return solve(m, options).status === "ok" ? m : null;
  } catch {
    return null;
  }
}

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
 *  names both of (it would name the corner twice). */
export function cornerOf(m: SketchModel, p: { point?: string; a?: string; b?: string }): Corner {
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  const lines = m.curves.filter((c): c is Extract<SketchCurve, { type: "line" }> => c.type === "line");
  let la: string, lb: string;
  if (p.point !== undefined) {
    const q = resolvePointOf(m, p.point);
    const at = lines.filter((l) => root(l.start) === root(q) || root(l.end) === root(q));
    // A construction line ending there too (a diagonal) is not one of the corner's sides (#1026).
    const sides = at.length === 2 ? at : at.filter((l) => !l.construction);
    if (sides.length !== 2) throw new RangeError("the corner must join exactly two lines (or give the two lines as a and b)");
    [la, lb] = [sides[0]!.id, sides[1]!.id];
  } else {
    if (p.a === undefined || p.b === undefined) throw new RangeError("give the corner's point, or its two lines as a and b");
    [la, lb] = [p.a, p.b];
    if (la === lb) throw new RangeError("choose two distinct lines");
  }
  const A = curveById(m, la), B = curveById(m, lb);
  if (A.type !== "line" || B.type !== "line") throw new RangeError("fillets and chamfers work on two lines");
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
    retargetPoint(m, gone, keep);
    m.constraints = m.constraints.filter((k) => !(k.kind.kind === "coincident" && k.kind.a === k.kind.b));
    m.points = m.points.filter((q) => q.id !== gone);
    shared = keep;
  }
  const a2 = curveById(m, la) as typeof A, b2 = curveById(m, lb) as typeof B;
  return { la, lb, c: shared, fa: a2.start === shared ? a2.end : a2.start, fb: b2.start === shared ? b2.end : b2.start };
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
function retargetPoint(m: SketchModel, from: string, to: string): void {
  const r = (q: string) => (q === from ? to : q);
  m.curves = m.curves.map((c) => (c.type === "line" ? { ...c, start: r(c.start), end: r(c.end) } : c.type === "circle" ? { ...c, center: r(c.center) } : { ...c, center: r(c.center), start: r(c.start), end: r(c.end) }));
  m.constraints = m.constraints.map((k) => ({ ...k, kind: mapConstraintRefs(k.kind, r, (c) => c) }));
}

/** Equal lengths and midpoints describe the whole side, not its shortened piece: they move to a construction line over
 *  the original side (upstream keep_side_relations). */
function keepSideRelations(m: SketchModel, line: string): void {
  const l = curveById(m, line) as Extract<SketchCurve, { type: "line" }>;
  const affected = (k: SketchModel["constraints"][number]) => (k.kind.kind === "equal" && (k.kind.a === line || k.kind.b === line)) || (k.kind.kind === "midpoint" && k.kind.curve === line);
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
  const used = m.curves.some((c) => curvePoints(c).includes(k.c));
  let moved = m.constraints.some((q) => constraintRefs(q.kind).points.includes(k.c));
  m.constraints = m.constraints.map((q) => {
    if (q.kind.kind !== "length" || (q.kind.curve !== k.la && q.kind.curve !== k.lb)) return q;
    moved = true;
    const L = curveById(m, q.kind.curve) as Extract<SketchCurve, { type: "line" }>;
    const fresh = q.kind.curve === k.la ? ta : tb;
    return { ...q, kind: L.start === fresh ? { kind: "distance", a: k.c, b: L.end, value: q.kind.value } : { kind: "distance", a: L.start, b: k.c, value: q.kind.value } };
  });
  if (!moved && !used && k.c !== ORIGIN) {
    m.points = m.points.filter((q) => q.id !== k.c);
    return { ta, tb };
  }
  for (const l of [k.la, k.lb]) if (!m.constraints.some((q) => q.kind.kind === "point_on_curve" && q.kind.point === k.c && q.kind.curve === l)) addConstraint(m, { kind: "point_on_curve", point: k.c, curve: l });
  const own = /^(.+)\.(start|end)$/.exec(k.c);
  if (!used && own && (own[1] === k.la || own[1] === k.lb)) renamePoint(m, k.c, fresh(m, "corner"));
  return { ta, tb };
}

/** The angle between a corner's two lines, in (0, π). */
function cornerAngle(m: SketchModel, k: Corner): number {
  const pc = pointById(m, k.c).pos, u = sub(pointById(m, k.fa).pos, pc), v = sub(pointById(m, k.fb).pos, pc);
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
}

/**
 * Upstream fillet_corner for two lines: an arc of radius `r` tangent to both, the lines cut back to where it touches
 * them. Refused for parallel lines and a radius that needs a whole line (upstream then takes the line away, #2500).
 * Returns the arc.
 */
export function filletCorner(m: SketchModel, k: Corner, r: number): string {
  const angle = cornerAngle(m, k), half = angle / 2;
  if (!(half >= 1e-6 && half <= Math.PI / 2 - 1e-9)) throw new RangeError("the lines are parallel");
  const d = r / Math.tan(half);
  const pc = pointById(m, k.c).pos, pa = pointById(m, k.fa).pos, pb = pointById(m, k.fb).pos;
  if (d >= dist(pc, pa) - 1e-9 || d >= dist(pc, pb) - 1e-9) throw new RangeError(`the radius is too large for that corner (it needs ${d.toFixed(3)} mm of each line)`);
  const u = sub(pa, pc), v = sub(pb, pc), lu = Math.hypot(...u), lv = Math.hypot(...v);
  const bis: Vec2 = [u[0] / lu + v[0] / lv, u[1] / lu + v[1] / lv], lb = Math.hypot(...bis);
  const center: Vec2 = [pc[0] + (bis[0] / lb) * (r / Math.sin(half)), pc[1] + (bis[1] / lb) * (r / Math.sin(half))];
  const { ta, tb } = cutCorner(m, k, d, d);
  const qa = pointById(m, ta).pos, qb = pointById(m, tb).pos;
  const ccw = (qa[0] - center[0]) * (qb[1] - center[1]) - (qa[1] - center[1]) * (qb[0] - center[0]) > 0;
  const arc = ccw ? addArc(m, { pos: center }, { pos: qa, ref: ta }, { pos: qb, ref: tb }) : addArc(m, { pos: center }, { pos: qb, ref: tb }, { pos: qa, ref: ta });
  addConstraint(m, { kind: "tangent", a: k.la, b: arc.id });
  addConstraint(m, { kind: "tangent", a: k.lb, b: arc.id });
  return arc.id;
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
