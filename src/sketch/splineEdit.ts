// Points of a spline already drawn (solidcraft's crates/sketch/src/spline_points.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd;
// MIT OR Apache-2.0, taken under MIT, see NOTICE and ATTRIBUTION.md): one put in where the curve passes, one the curve runs on
// to past an end, one taken out, and the lines between its control points.
//
// A spline with tangent handles gets one at a new point, along the curve, and loses that of a point taken out. Where upstream
// leaves the handles beside it in place, here they keep the direction and strength the curve has there: what a handle's distance
// means goes by the points beside it, and those changed.

import type { Vec2 } from "../kernel/types.js";
import { apart as dist, handleAt, handleDerivative, lerp, naturalHandles } from "./curves.js";
import { addLine, addPoint, constraintRefs, curveById, curvePoints, ORIGIN, pointById, resolvePoint, type SketchLine, type SketchModel, type SketchSpline } from "./model.js";
import { offsetOf } from "./offset.js";
import { freeNearest } from "./profiles-freeform.js";
import { splineCourse, splinePositions } from "./spline.js";
import { guideOf, isLocked, isNatural } from "./splineHandles.js";

/** Nearer than this (mm) to a point the spline has, a new one is that point again. */
const SAME = 1e-6;

/** The spline, or why its points are not its own to change. */
function editable(m: SketchModel, id: string): SketchSpline {
  const c = curveById(m, id);
  if (c.type !== "spline") throw new RangeError(`\`${id}\` is not a spline`);
  if (c.link !== undefined) throw new RangeError(`\`${id}\` is projected from the model and follows its source: break its link first`);
  if (offsetOf(m, id) || (m.offsets ?? []).some((o) => o.sources.some((s) => s.curve === id))) throw new RangeError(`\`${id}\` is part of an offset: let it go first (sketch.offset.break)`);
  if ((m.patterns ?? []).some((p) => p.entities.includes(id) || p.instances.some((i) => i.curves.includes(id)))) throw new RangeError(`\`${id}\` belongs to a pattern, whose copies follow it`);
  return c;
}

const put = (m: SketchModel, s: SketchSpline): void => {
  m.curves = m.curves.map((c) => (c.id === s.id ? s : c));
};
const lineBetween = (m: SketchModel, a: string, b: string): SketchLine | undefined => m.curves.find((c): c is SketchLine => c.type === "line" && c.construction && ((c.start === a && c.end === b) || (c.start === b && c.end === a)));

function dropLines(m: SketchModel, ids: ReadonlySet<string>): void {
  m.curves = m.curves.filter((c) => !ids.has(c.id));
  m.constraints = m.constraints.filter((k) => !constraintRefs(k.kind).curves.some((c) => ids.has(c)));
}

/** Takes a point away with its constraints, unless another curve is drawn on it. Returns whether it went. */
function letGo(m: SketchModel, p: string): boolean {
  if (p === ORIGIN || m.curves.some((c) => curvePoints(c).includes(p))) return false;
  m.points = m.points.filter((q) => q.id !== p);
  m.constraints = m.constraints.filter((k) => !constraintRefs(k.kind).points.includes(p));
  return true;
}

/** Gives `s` the points `points`, one of which, at `i`, is new and passed in direction and strength `d`, or gone (null). Its
 *  tangent handles go along: see above. */
function repoint(m: SketchModel, s: SketchSpline, points: readonly string[], i: number, d: Vec2 | null): void {
  if (!s.handles) return put(m, { ...s, points: [...points] });
  const was = splinePositions(m, s), handles = [...s.handles], at = (h: string) => pointById(m, h).pos;
  const pace: (Vec2 | null)[] = handles.map((h, j) => handleDerivative(was, s.periodic, j, at(h)));
  const natural = !handles.some((h) => isLocked(m, h)) && isNatural(was, handles.map(at), s.periodic);
  const line = d ? undefined : guideOf(m, s, i), gone = d ? undefined : handles[i]!;
  const made = d ? addPoint(m, at(points[i]!)).id : null;
  handles.splice(i, d ? 0 : 1, ...(made === null ? [] : [made]));
  pace.splice(i, d ? 0 : 1, ...(d ? [d] : []));
  const next: SketchSpline = { ...s, points: [...points], handles }, fit = splinePositions(m, next), n = handles.length, free = natural ? naturalHandles(fit, s.periodic) : null;
  const beside = new Set((d ? [i - 1, i, i + 1] : [i - 1, i]).map((j) => (s.periodic ? (j + n) % n : j)));
  const to = new Map(handles.flatMap((h, j): [string, Vec2][] => (isLocked(m, h) || (!free && !beside.has(j)) ? [] : [[h, free ? free[j]! : handleAt(fit, s.periodic, j, pace[j]!)]])));
  m.points = m.points.map((q) => (to.has(q.id) ? { ...q, pos: to.get(q.id)! } : q));
  if (line) dropLines(m, new Set([line.id]));
  put(m, next);
  if (gone !== undefined) letGo(m, gone);
  if (made !== null) addLine(m, i === n - 1 && !s.periodic ? made : points[i]!, i === n - 1 && !s.periodic ? points[i]! : made, true);
}

/** Puts a new point on the spline where it passes nearest `at`, or runs it on to `at` past its start or end. The curve runs
 *  through the point as well, and bends a little differently than before between its neighbours. Returns the point. */
export function insertSplinePoint(m: SketchModel, id: string, at: Vec2, end?: "start" | "end"): string {
  const s = editable(m, id);
  if (s.control) throw new RangeError(`\`${id}\` is drawn by control points, which take no new one yet: draw it again with one more`);
  const q = s.points, last = q.length - 1;
  if (end) {
    const old = end === "start" ? q[0]! : q[last]!;
    if (s.periodic || q[0] === q[last]) throw new RangeError("a closed spline has no end to run on from");
    if (joined(m, s, old)) throw new RangeError(`\`${old}\` is joined to other geometry or held by a constraint: the spline can't run on past it`);
    if (dist(pointById(m, old).pos, at) < SAME) throw new RangeError("there is already a spline point there");
    // It ends along the chord to its new end, at that chord's pace.
    const from = pointById(m, old).pos, l = dist(from, at), sign = end === "start" ? -1 : 1, p = addPoint(m, at).id;
    repoint(m, s, end === "start" ? [p, ...q] : [...q, p], end === "start" ? 0 : q.length, [(sign * (at[0] - from[0])) / l, (sign * (at[1] - from[1])) / l]);
    return p;
  }
  const course = { ...splineCourse(m, s), closed: s.periodic }, { u } = freeNearest(course, at), pieces = course.pieces;
  const k = Math.min(Math.floor(u), pieces.length - 1), t = u - k, piece = pieces[k]!;
  let row: readonly Vec2[] = piece, ends = row;
  while (row.length > 1) {
    ends = row;
    row = row.slice(1).map((b, i) => lerp(ends[i]!, b, t));
  }
  const place = row[0]!, chord = Math.max(dist(piece[0]!, piece[3]!), 1e-9), slope: Vec2 = [(3 * (ends[1]![0] - ends[0]![0])) / chord, (3 * (ends[1]![1] - ends[0]![1])) / chord];
  if ([piece[0]!, piece[piece.length - 1]!].some((e) => dist(e, place) < SAME)) throw new RangeError("there is already a spline point there");
  const p = addPoint(m, place).id;
  repoint(m, s, [...q.slice(0, k + 1), p, ...q.slice(k + 1)], k + 1, slope);
  return p;
}

/** Whether another curve is drawn on the spline's end `p`, or a constraint holds it or the spline's direction there. */
function joined(m: SketchModel, s: SketchSpline, p: string): boolean {
  const own = new Set([...s.points, ...(s.handles ?? [])]), guide = (c: SketchLine) => c.construction && own.has(c.start) && own.has(c.end);
  return m.curves.some((c) => c.id !== s.id && curvePoints(c).includes(p) && !(c.type === "line" && guide(c)))
    || m.constraints.some((k) => constraintRefs(k.kind).points.includes(p) || ((k.kind.kind === "tangent" || k.kind.kind === "smooth") && constraintRefs(k.kind).curves.includes(s.id)));
}

/** Takes point `name` out of the spline, which then runs through (or is drawn by) the others. Returns the point and whether it
 *  went from the sketch too. */
export function removeSplinePoint(m: SketchModel, id: string, name: string): { point: string; deleted: boolean } {
  const s = editable(m, id), p = resolvePoint(m, name);
  if (!p) throw new RangeError(`unknown sketch point \`${name}\``);
  if (s.weights) throw new RangeError(`\`${id}\` has weights of its own, which its other points would no longer fit`);
  const last = s.points.length - 1, i = s.points.indexOf(p), closed = s.periodic || s.points[0] === s.points[last];
  if (i < 0) throw new RangeError(s.handles?.includes(p) ? `\`${p}\` is a tangent handle of \`${id}\`: take out the point it belongs to, or every handle with sketch.spline.handles and \`remove\`` : `\`${p}\` is not one of \`${id}\`'s points`);
  if (closed && (i === 0 || i === last)) throw new RangeError("a closed spline's closing point stays: take another one");
  if (s.points.length < (closed ? 5 : 3)) throw new RangeError(`a spline keeps at least ${closed ? 3 : 2} points`);
  const atEnd = !closed && (i === 0 || i === last);
  if (atEnd && joined(m, s, p)) throw new RangeError(`\`${p}\` is joined to other geometry or held by a constraint: release it first`);
  // The sides of its control polygon at the point go; its two neighbours get one.
  const sides = [s.points[i - 1], s.points[i + 1]].flatMap((o) => (s.control && o !== undefined ? [lineBetween(m, o, p)] : [])).filter((l): l is SketchLine => l !== undefined);
  dropLines(m, new Set(sides.map((l) => l.id)));
  repoint(m, s, s.points.filter((_, j) => j !== i), i, null);
  if (sides.length && !atEnd) addLine(m, s.points[i - 1]!, s.points[i + 1]!, true);
  return { point: p, deleted: letGo(m, p) };
}

/** A construction line between each two control points that follow one another; those already there stay. Returns all, in order. */
export function controlPolygon(m: SketchModel, id: string): string[] {
  const s = editable(m, id);
  if (!s.control) throw new RangeError(`\`${id}\` runs through its points: only a spline drawn by control points has a control polygon (sketch.spline.handles shows a fit spline's tangents)`);
  splinePositions(m, s);
  return s.points.slice(1).map((p, i) => (lineBetween(m, s.points[i]!, p) ?? addLine(m, s.points[i]!, p, true)).id);
}
