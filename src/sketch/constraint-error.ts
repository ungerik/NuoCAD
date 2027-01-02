// How far a sketch's geometry misses each of its constraints, in mm, computed from the positions and radii alone by
// NuoCAD's own code: no residual of the solver is read. Every answer of the sketch solver is held against it and refused
// when it misses (kernel-solver.ts), and so is every solved sketch of the recordings in the kernel lane (scripts/kernel/sketch/).
//
// Everything is a length. A direction that is off by an angle counts as the way the far end of the shorter curve is off:
// the angle times that curve's length (an arc's or a circle's radius). A curvature counts as how far two curves of these
// curvatures part over the shorter one's length.

import type { Vec2 } from "../kernel/types.js";
import { groupMisses, heldByGroups } from "./groups.js";
import { refreshOffsets } from "./offset.js";
import { patternImage } from "./pattern.js";
import { pointAlong, rationalDerivatives } from "./arcWalk.js";
import { nearestOnEllipse } from "./ellipse.js";
import { endLeg, fitEndDirection, isApart, ownPoints, sharedEnd, sharedPoint, smoothEnd, splineCourse, splinePieces } from "./spline.js";
import { centerOf, coincidentGroups, curveById, curveEnds, curvePoints, dist, isDimension, lineEnds, measureDimension, pointById, radiusOf, reflect, type SketchArc, type SketchConstraint, type SketchCurve, type SketchEllipse, type SketchModel } from "./model.js";

/**
 * How far a solved sketch may miss one of its own constraints, in mm: upstream's solver accepts a solution at this largest
 * residual (`ACCEPT` in its solver.rs) and NuoCAD connects two points this close (`CONNECT_TOL` in model.ts).
 */
export const TOLERANCE_MM = 1e-6;

/** Past this extent (mm) the tolerance grows with the sketch, one part in 10^9 of it: a coordinate has about 16 digits. */
export const TOLERANCE_EXTENT_MM = 1000;

/** How many times the tolerance a smooth join may miss, which is 0.00001 mm in a sketch of up to 1 m (the owner's decision of
 *  2026-12-28, docs/kernel-gate-ks0.md question 2): a curvature is read off second derivatives. */
export const SMOOTH_FACTOR = 10;

/** The tolerance for sketch `m`: TOLERANCE_MM, or a part in 10^9 of its largest coordinate where that is more. */
export function toleranceOf(m: SketchModel): number {
  let extent = 0;
  for (const p of m.points) extent = Math.max(extent, Math.abs(p.pos[0]), Math.abs(p.pos[1]));
  return TOLERANCE_MM * Math.max(1, extent / TOLERANCE_EXTENT_MM);
}

const at = (m: SketchModel, id: string): Vec2 => pointById(m, id).pos;
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const norm = (a: Vec2) => Math.hypot(a[0], a[1]);
const way = (m: SketchModel, line: string): Vec2 => {
  const [a, b] = lineEnds(m, curveById(m, line));
  return [b[0] - a[0], b[1] - a[1]];
};

const majorOf = (m: SketchModel, e: SketchEllipse): number => dist(at(m, e.center), at(m, e.major));

/** The angle between two directions as lines (0 to π/2): which way either runs does not matter. */
function between(a: Vec2, b: Vec2): number {
  return Math.atan2(Math.abs(cross(a, b)), Math.abs(dot(a, b)));
}

/** Point `q`'s distance from the infinite line of `line`; from its one point when it has no length. */
function offLine(m: SketchModel, line: string, q: Vec2): number {
  const [a] = lineEnds(m, curveById(m, line)), d = way(m, line), l = norm(d);
  return l > 0 ? Math.abs(cross(d, [q[0] - a[0], q[1] - a[1]])) / l : dist(a, q);
}

/** What a direction's error is multiplied with to be a length: a line's length, a round curve's radius, a spline's end leg. */
function reach(m: SketchModel, c: SketchCurve, end?: string): number {
  if (c.type === "line") return norm(way(m, c.id));
  if (c.type === "spline") {
    // Away from its ends, the mean distance of its points: a short leg at one end says nothing of the way between.
    if (end === undefined || !curveEnds(c)?.includes(end)) {
      const q = c.points.map((p) => at(m, p));
      return q.slice(1).reduce((l, x, i) => l + dist(q[i]!, x), 0) / (q.length - 1);
    }
    const leg = endLeg(c, end);
    return dist(at(m, leg.end), at(m, leg.next));
  }
  if (c.type === "ellipse") return Math.min(c.r, majorOf(m, c));
  return radiusOf(m, c);
}

/** A curve's direction at `q`, a place on it: a spline's at its end where `end` is one, and nearest `q` elsewhere; no number
 *  where it has none, so that nothing counts as met there. */
function directionAt(m: SketchModel, c: SketchCurve, q: Vec2, end: string): Vec2 {
  if (c.type === "line") return way(m, c.id);
  if (c.type === "ellipse" || (c.type === "spline" && !curveEnds(c)?.includes(end))) {
    const { d } = besideCourse(courseOf(m, c)!)(q, false);
    return norm(d) > 0 ? d : [NaN, NaN];
  }
  if (c.type === "spline") {
    if (!c.control) return fitEndDirection(m, c, end) ?? [NaN, NaN];
    const leg = endLeg(c, end), a = at(m, leg.end), b = at(m, leg.next);
    return [b[0] - a[0], b[1] - a[1]];
  }
  const o = centerOf(m, c);
  return [-(q[1] - o[1]), q[0] - o[0]];
}

/** Where `a` and `b` meet at an end of one of them, which is where a Tangent holds them: an end of each in one coincident
 *  group, an end of one held on the other by a driving Coincident, or an end that is one of the other's own points
 *  (spline.ts ownPoints). Of several, the solver's choice (upstream touch_point): a point that is an end of both, a held end,
 *  ends joined by Coincident, an own point. Null where they touch along their course. */
export function meeting(m: SketchModel, a: SketchCurve, b: SketchCurve): { a: string; b: string; q: Vec2 } | null {
  const point = sharedPoint(a, b);
  if (point !== null) return { a: point, b: point, q: at(m, point) };
  for (const [own, other] of [[a, b], [b, a]] as const) {
    for (const p of curveEnds(own) ?? []) if (m.constraints.some((k) => !k.driven && k.kind.kind === "point_on_curve" && k.kind.point === p && k.kind.curve === other.id)) return { a: p, b: p, q: at(m, p) };
  }
  const joined = sharedEnd(m, a, b);
  if (joined) return { ...joined, q: at(m, joined.a) };
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  for (const [own, other] of [[a, b], [b, a]] as const) {
    const on = ownPoints(other).map(root), p = curveEnds(own)?.find((e) => on.includes(root(e)));
    if (p !== undefined) return { a: p, b: p, q: at(m, p) };
  }
  return null;
}

/** A curve that bends freely, as evenly spread samples and as the place and direction at each parameter from 0 to `pieces`. */
interface Course {
  readonly pieces: number;
  readonly closed: boolean;
  readonly at: (t: number) => { readonly q: Vec2; readonly d: Vec2 };
}

/** The place and the derivative of a Bézier piece at `t`. */
function onPiece(p: readonly Vec2[], t: number): { q: Vec2; d: Vec2 } {
  let row = p.map((x) => [x[0], x[1]] as [number, number]), d: Vec2 = [0, 0];
  const n = p.length - 1;
  while (row.length > 1) {
    if (row.length === 2) d = [n * (row[1]![0] - row[0]![0]), n * (row[1]![1] - row[0]![1])];
    row = row.slice(1).map((x, i) => [row[i]![0] * (1 - t) + x[0] * t, row[i]![1] * (1 - t) + x[1] * t]);
  }
  return { q: row[0]!, d };
}

/** A spline's or an ellipse's course; null for a line, a circle or an arc, which are tangent along their whole line or circle. */
function courseOf(m: SketchModel, c: SketchCurve): Course | null {
  if (c.type === "spline") {
    const { pieces, weights } = splineCourse(m, c), n = pieces.length;
    return { pieces: n, closed: c.periodic, at: (t) => { const i = Math.min(Math.max(Math.floor(t), 0), n - 1); if (!weights) return onPiece(pieces[i]!, t - i); const [q, d] = rationalDerivatives(pieces[i]!, weights[i]!, t - i, 1); return { q: q!, d: d! }; } };
  }
  if (c.type !== "ellipse") return null;
  const o = at(m, c.center), mj = at(m, c.major), u: Vec2 = [mj[0] - o[0], mj[1] - o[1]], a = norm(u), v: Vec2 = [(-u[1] / a) * c.r, (u[0] / a) * c.r];
  const around = (t: number) => {
    const x = (t * Math.PI) / 2, cos = Math.cos(x), sin = Math.sin(x);
    return { q: [o[0] + u[0] * cos + v[0] * sin, o[1] + u[1] * cos + v[1] * sin] as Vec2, d: [v[0] * cos - u[0] * sin, v[1] * cos - u[1] * sin] as Vec2 };
  };
  return { pieces: 4, closed: true, at: around };
}

/** Samples of a course taken for each of its pieces. */
const SAMPLES = 24;

/** The parameter at which `f` is least between `lo` and `hi`, by golden-section search. */
function leastBetween(f: (t: number) => number, lo: number, hi: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let s = hi - g * (hi - lo), t = lo + g * (hi - lo), fs = f(s), ft = f(t);
  for (let i = 0; i < 80 && hi - lo > 1e-15 * Math.max(1, Math.abs(hi)); i++) {
    if (fs < ft) (hi = t), (t = s), (ft = fs), (s = hi - g * (hi - lo)), (fs = f(s));
    else (lo = s), (s = t), (fs = ft), (t = lo + g * (hi - lo)), (ft = f(t));
  }
  return (lo + hi) / 2;
}

/** How far place `q` is from a curve, and the curve's direction at the place nearest it. `coarse`: read off samples. */
type Beside = (q: Vec2, coarse: boolean) => { readonly gap: number; readonly d: Vec2 };

function besideCourse(course: Course): Beside {
  const samples = Array.from({ length: course.pieces * SAMPLES + 1 }, (_, i) => course.at(i / SAMPLES));
  // The box round each piece's samples: pieces farther than a sample found are passed over, so that two splines of hundreds of
  // points do not take the product of their samples.
  const boxes = Array.from({ length: course.pieces }, (_, k) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number];
    for (let i = k * SAMPLES; i <= (k + 1) * SAMPLES; i++) {
      const [x, y] = samples[i]!.q;
      (box[0] = Math.min(box[0], x)), (box[1] = Math.min(box[1], y)), (box[2] = Math.max(box[2], x)), (box[3] = Math.max(box[3], y));
    }
    return box;
  });
  const away = (k: number, q: Vec2) => { const b = boxes[k]!; return Math.max(b[0] - q[0], q[0] - b[2], 0) ** 2 + Math.max(b[1] - q[1], q[1] - b[3], 0) ** 2; };
  return (q, coarse) => {
    let near = 0, least = Infinity, first = 0;
    for (let k = 1, a = away(0, q); k < boxes.length; k++) { const x = away(k, q); if (x < a) (a = x), (first = k); }
    const look = (k: number) => {
      for (let i = k * SAMPLES; i <= (k + 1) * SAMPLES; i++) {
        const p = samples[i]!.q, x = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
        if (x < least) (least = x), (near = i);
      }
    };
    look(first);
    for (let k = 0; k < boxes.length; k++) if (away(k, q) < least) look(k);
    const { q: p, d } = samples[near]!;
    // Of two samples' direction the first is enough for the coarse look; its distance is the one across it.
    if (coarse) return { gap: Math.min(Math.sqrt(least), Math.abs(cross(d, [q[0] - p[0], q[1] - p[1]])) / (norm(d) || 1)), d };
    // Where the way to `q` is square to the curve: bisection of the slope of the squared distance, beside the nearest sample.
    const end = course.pieces, whole = (t: number) => (course.closed ? ((t % end) + end) % end : Math.min(Math.max(t, 0), end));
    const slope = (t: number) => { const { q: x, d: y } = course.at(whole(t)); return dot([x[0] - q[0], x[1] - q[1]], y); };
    let lo = (near - 1) / SAMPLES, hi = (near + 1) / SAMPLES;
    if (!course.closed) (lo = Math.max(lo, 0)), (hi = Math.min(hi, end));
    let t = near / SAMPLES;
    if (slope(lo) < 0 && slope(hi) > 0) {
      for (let i = 0; i < 60; i++) {
        t = (lo + hi) / 2;
        if (slope(t) < 0) lo = t;
        else hi = t;
      }
    } else if (slope(lo) >= 0) t = lo;
    else t = hi;
    const there = course.at(whole(t));
    return { gap: dist(there.q, q), d: there.d };
  };
}

/** Where `f` is 0 between `lo` and `hi`, and where it comes nearest to 0 without reaching it. */
function parallels(f: (t: number) => number, lo: number, hi: number): number[] {
  const PARTS = 8, at = Array.from({ length: PARTS + 1 }, (_, i) => lo + ((hi - lo) * i) / PARTS).map((t) => ({ t, y: f(t) }));
  // Two zeros within one part show as a dip that reaches over to the other side.
  const dips = at.slice(1, -1).flatMap(({ y }, i) => {
    const before = at[i]!, after = at[i + 2]!, side = Math.sign(y);
    if (!side || Math.sign(before.y) !== side || Math.sign(after.y) !== side || Math.abs(y) > Math.min(Math.abs(before.y), Math.abs(after.y))) return [];
    return [leastBetween((t) => f(t) * side, before.t, after.t)];
  });
  const all = [...at, ...dips.map((t) => ({ t, y: f(t) }))].sort((x, y) => x.t - y.t);
  const zeros = all.slice(1).flatMap((to, i) => {
    const from = all[i]!;
    if (from.y < 0 === to.y < 0) return [];
    let [a, b] = [from.t, to.t];
    for (let k = 0; k < 50; k++) { const middle = (a + b) / 2; if (f(middle) < 0 === from.y < 0) a = middle; else b = middle; }
    return [(a + b) / 2];
  });
  return [...dips, ...zeros];
}

/** How far two curves are from touching side by side, one of them a spline or an ellipse: the least, over the places along
 *  it, of the larger of the gap to the other curve there and what their directions differ by, as a length. An end that
 *  merely lies on the other curve does not touch it, as the directions part there. */
function touchError(m: SketchModel, a: SketchCurve, b: SketchCurve): number {
  const along = courseOf(m, a) ?? courseOf(m, b)!, other = courseOf(m, a) ? b : a, course = courseOf(m, other);
  const l = Math.min(reach(m, a), reach(m, b));
  const beside: Beside = course ? besideCourse(course)
    : other.type === "line" ? (q) => ({ gap: offLine(m, other.id, q), d: way(m, other.id) })
    : (q) => { const o = centerOf(m, other); return { gap: Math.abs(dist(o, q) - radiusOf(m, other)), d: [-(q[1] - o[1]), q[0] - o[0]] }; };
  const miss = (t: number, coarse = false) => {
    const { q, d } = along.at(t), side = beside(q, coarse);
    // At a cusp the curve stands still: the direction it has there is that of the places beside it.
    const still = Math.min(norm(d), norm(side.d)) <= 1e-12 * l;
    return Math.max(side.gap, (still ? Math.PI / 2 : between(d, side.d)) * l);
  };
  const n = along.pieces * SAMPLES, coarse = Array.from({ length: n + 1 }, (_, i) => miss(i / SAMPLES, true));
  // Each dip of the coarse look, the lowest first; a few of them are enough, as the touch is the lowest.
  const dips = coarse.flatMap((x, i) => (x <= (coarse[i - 1] ?? Infinity) && x <= (coarse[i + 1] ?? Infinity) ? [i] : [])).sort((i, j) => coarse[i]! - coarse[j]!).slice(0, 12);
  const found = dips.map((i) => {
    const lo = Math.max(0, (i - 1) / SAMPLES), hi = Math.min(along.pieces, (i + 1) / SAMPLES);
    return { lo, hi, miss: Math.min(miss(i / SAMPLES), miss(lo), miss(hi), miss(leastBetween(miss, lo, hi))) };
  }).sort((x, y) => x.miss - y.miss);
  let least = found[0]?.miss ?? NaN;
  // Beside an inflection two places lie close together where the curves are parallel, and they touch in one of them.
  const turned = (t: number) => { const { q, d } = along.at(t), e = beside(q, false).d; return cross(d, e) / Math.max(norm(d) * norm(e), 1e-300); };
  for (const { lo, hi } of found.slice(0, 3)) {
    if (least <= 1e-9) break;
    least = Math.min(least, ...parallels(turned, lo, hi).map((t) => miss(t)));
  }
  return Number.isFinite(least) ? least : NaN;
}

/** What two curves' directions differ by where they meet, as a length. */
function bendAt(m: SketchModel, a: SketchCurve, b: SketchCurve, met: { a: string; b: string; q: Vec2 }): number {
  return between(directionAt(m, a, met.q, met.a), directionAt(m, b, met.q, met.b)) * Math.min(reach(m, a, met.a), reach(m, b, met.b));
}

function tangentError(m: SketchModel, a: SketchCurve, b: SketchCurve): number {
  const met = meeting(m, a, b);
  if (met) return bendAt(m, a, b, met);
  if ([a, b].some((c) => c.type === "spline" || c.type === "ellipse")) return touchError(m, a, b);
  if (a.type === "line" || b.type === "line") {
    const [line, round] = a.type === "line" ? [a, b] : [b, a];
    return Math.abs(offLine(m, line.id, centerOf(m, round)) - radiusOf(m, round));
  }
  const l = dist(centerOf(m, a), centerOf(m, b)), ra = radiusOf(m, a), rb = radiusOf(m, b);
  return Math.min(Math.abs(l - ra - rb), Math.abs(l - Math.abs(ra - rb)));
}

/** The way a curve leaves its end `end`. */
function leaving(m: SketchModel, c: SketchCurve, end: string): Vec2 {
  const d = directionAt(m, c, at(m, end), end);
  // A spline's is read into the curve, a line's from its start, and an arc's counter-clockwise, as it runs from its start.
  return c.type === "spline" || curveEnds(c)![0] === end ? d : [-d[0], -d[1]];
}

/** A curve's signed curvature at its end `end`, read along it away from that end. */
function endCurvature(m: SketchModel, c: SketchCurve, end: string): number {
  if (c.type === "line") return 0;
  if (c.type === "arc") return (c.start === end ? 1 : -1) / radiusOf(m, c);
  if (c.type !== "spline") throw new RangeError(`${c.type} has no end`);
  const pieces = splinePieces(m, c), first = c.points[0] === end;
  const p = first ? pieces[0]! : [...pieces.at(-1)!].reverse(), n = p.length - 1;
  if (n < 2) return 0;
  const d1: Vec2 = [n * (p[1]![0] - p[0]![0]), n * (p[1]![1] - p[0]![1])];
  const d2: Vec2 = [n * (n - 1) * (p[2]![0] - 2 * p[1]![0] + p[0]![0]), n * (n - 1) * (p[2]![1] - 2 * p[1]![1] + p[0]![1])];
  return cross(d1, d2) / Math.pow(norm(d1), 3);
}

function smoothError(m: SketchModel, a: SketchCurve, b: SketchCurve): number {
  // Of two places the solver takes an end of both, never an end held on the other curve (upstream smooth_ends).
  const met = smoothEnd(m, a, b);
  if (!met) return Infinity;
  const l = Math.min(reach(m, a, met.a), reach(m, b, met.b));
  // Both read away from the common end: where the curves run on into one another, bends to one side have opposite signs;
  // where both leave it the same way, one sign.
  const onward = dot(leaving(m, a, met.a), leaving(m, b, met.b)) < 0;
  const [ka, kb] = [endCurvature(m, a, met.a), endCurvature(m, b, met.b)];
  return Math.max(bendAt(m, a, b, { ...met, q: at(m, met.a) }), (Math.abs(onward ? ka + kb : ka - kb) * l * l) / 2);
}

/** `x` brought to the nearest whole turn: -π to π. */
const turn = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/** How far the sketch misses constraint `c`, in mm; 0 for a reference (driven) dimension and for a join whose curves came
 *  apart (spline.ts isApart), which hold nothing. */
export function constraintError(m: SketchModel, c: SketchConstraint): number {
  const k = c.kind;
  if ((c.driven && isDimension(k)) || isApart(m, k)) return 0;
  switch (k.kind) {
    case "horizontal": return Math.abs(way(m, k.curve)[1]);
    case "vertical": return Math.abs(way(m, k.curve)[0]);
    case "horizontal_points": return Math.abs(at(m, k.a)[1] - at(m, k.b)[1]);
    case "vertical_points": return Math.abs(at(m, k.a)[0] - at(m, k.b)[0]);
    case "coincident": return dist(at(m, k.a), at(m, k.b));
    case "point_on_curve": {
      const o = curveById(m, k.curve), q = at(m, k.point);
      if (o.type === "line") return offLine(m, o.id, q);
      if (o.type === "ellipse") return dist(nearestOnEllipse(m, o, q), q);
      if (o.type === "spline") { const { pieces, weights } = splineCourse(m, o); return offSpline(pieces, q, weights); }
      return Math.abs(dist(centerOf(m, o), q) - radiusOf(m, o));
    }
    case "point_along": {
      const q = pointAlong(m, curveById(m, k.curve), k.at);
      return q ? dist(q, at(m, k.point)) : NaN;
    }
    case "midpoint": {
      const [a, b] = lineEnds(m, curveById(m, k.curve));
      return dist([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], at(m, k.point));
    }
    case "parallel":
    case "perpendicular": {
      const a = way(m, k.a), b = way(m, k.b);
      const angle = between(a, k.kind === "parallel" ? b : [-b[1], b[0]]);
      return angle * Math.min(norm(a), norm(b));
    }
    case "collinear": return Math.max(...lineEnds(m, curveById(m, k.b)).map((q) => offLine(m, k.a, q)));
    case "tangent": return tangentError(m, curveById(m, k.a), curveById(m, k.b));
    case "smooth": return smoothError(m, curveById(m, k.a), curveById(m, k.b));
    case "equal": {
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (a.type === "line") return Math.abs(norm(way(m, a.id)) - norm(way(m, b.id)));
      const minor = Math.abs(radiusOf(m, a) - radiusOf(m, b));
      // Two ellipses are equal when both half-axes are (upstream's meaning).
      if (a.type === "ellipse" && b.type === "ellipse") return Math.max(minor, Math.abs(majorOf(m, a) - majorOf(m, b)));
      return minor;
    }
    case "concentric": {
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (!("center" in a) || !("center" in b)) throw new RangeError("concentric needs round curves");
      return dist(at(m, a.center), at(m, b.center));
    }
    case "symmetric": return dist(reflect(...lineEnds(m, curveById(m, k.curve)), at(m, k.a)), at(m, k.b));
    case "fix": return dist(at(m, k.point), k.at);
    case "line_angle": return Math.abs(turn(measureDimension(m, k) - k.value)) * norm(way(m, k.curve));
    case "angle": return Math.abs(turn(measureDimension(m, k) - k.value)) * Math.min(norm(way(m, k.a)), norm(way(m, k.b)));
    case "pattern_point": return dist(patternImage(m, k), at(m, k.q));
    case "pattern_radius": return Math.abs(radiusOf(m, curveById(m, k.a)) - radiusOf(m, curveById(m, k.b)));
    case "point_line_distance": return Math.abs(measureDimension(m, k) - k.value) / (k.across ? 2 : 1);
    default: return Math.abs(measureDimension(m, k) - k.value);
  }
}

/** A point's distance from a curve of Bézier pieces: 64 samples a piece, then golden-section search beside each that is nearer
 *  than its neighbours, as where a curve crosses itself the nearest sample can lie on the other branch. */
export function offSpline(pieces: readonly (readonly Vec2[])[], q: Vec2, weights?: readonly (readonly number[])[]): number {
  let best = Infinity;
  const point = (k: number, t: number): Vec2 => {
    const p = pieces[k]!;
    if (weights) return rationalDerivatives(p, weights[k]!, t, 0)[0]!;
    let row = p.map((x) => [x[0], x[1]] as [number, number]);
    while (row.length > 1) row = row.slice(1).map((x, i) => [row[i]![0] * (1 - t) + x[0] * t, row[i]![1] * (1 - t) + x[1] * t]);
    return row[0]!;
  };
  const N = 64, g = (Math.sqrt(5) - 1) / 2;
  for (const p of pieces.keys()) {
    const samples = Array.from({ length: N + 1 }, (_, i) => point(p, i / N)), far = samples.map((x) => dist(x, q));
    for (let near = 0; near <= N; near++) {
      const d = far[near]!, before = Math.max(0, near - 1), after = Math.min(N, near + 1);
      if (d > far[before]! || d > far[after]!) continue;
      // The curve beside a sample comes no nearer than by about its way to the next ones.
      if (d - 2 * Math.max(dist(samples[before]!, samples[near]!), dist(samples[near]!, samples[after]!)) > best) continue;
      let lo = before / N, hi = after / N;
      for (let i = 0; i < 80; i++) {
        const s = hi - g * (hi - lo), t = lo + g * (hi - lo);
        if (dist(point(p, s), q) < dist(point(p, t), q)) hi = t;
        else lo = s;
      }
      best = Math.min(best, d, dist(point(p, (lo + hi) / 2), q));
    }
  }
  return best;
}

export interface Miss {
  readonly id: string;
  readonly kind: string;
  /** mm. */
  readonly error: number;
}

/** How far each copy of an offset lies from where NuoCAD puts it from its source, its distance and its side
 *  (`<copy>#offset`; offset.ts refreshOffsets). The offset's own dimension says nothing of that: it is the distance the
 *  copies were made with. */
export function offsetMisses(m: SketchModel): Miss[] {
  if (!m.offsets?.length) return [];
  const right = structuredClone(m);
  try {
    refreshOffsets(right);
  } catch {
    return [{ id: "#offsets", kind: "offset", error: NaN }];
  }
  const places = (s: SketchModel, c: SketchCurve) => curvePoints(c).map((id) => at(s, id));
  return m.offsets.flatMap((o) =>
    (o.roles ? o.roles.flatMap((r) => (r.retired ? [] : [r.output])) : o.outputs).map((id): Miss => {
      const is = curveById(m, id), should = right.curves.find((c) => c.id === id);
      if (!should) return { id: `${id}#offset`, kind: "offset", error: NaN };
      const to = places(right, should);
      const round = is.type === "circle" && should.type === "circle" ? Math.abs(is.r - should.r) : 0;
      return { id: `${id}#offset`, kind: "offset", error: Math.max(round, ...places(m, is).map((p, i) => dist(p, to[i]!))) };
    }),
  );
}

/** constraintError, or no number for a constraint this file cannot measure: a miss, and not a solver that threw. */
function measured(m: SketchModel, c: SketchConstraint): number {
  try {
    return constraintError(m, c);
  } catch {
    return NaN;
  }
}

/** How far an arc misses its own rule, that both its ends are on one circle about its centre, in mm. */
const arcError = (m: SketchModel, c: SketchArc): number => Math.abs(dist(at(m, c.center), at(m, c.start)) - dist(at(m, c.center), at(m, c.end)));

/**
 * What a solved sketch misses by more than the tolerance, the farthest first: its constraints but those of `except` and
 * those that only measure, and its arcs' own rule. Where a point's place is no number, those points alone. An error that is
 * no number is a miss.
 */
export function missedBy(m: SketchModel, except: ReadonlySet<string>): Miss[] {
  // Such a point has no extent to measure the tolerance by.
  const nowhere = m.points.filter((p) => !p.pos.every(Number.isFinite));
  if (nowhere.length) return nowhere.map((p) => ({ id: p.id, kind: "point", error: NaN }));
  const tolerance = toleranceOf(m), out: Miss[] = [], held = heldByGroups(m);
  const hold = (id: string, kind: string, error: number, most: number) => {
    if (!(error <= most)) out.push({ id, kind, error });
  };
  for (const c of m.constraints) if (!c.driven && !except.has(c.id) && !held.has(c.id)) hold(c.id, c.kind.kind, measured(m, c), c.kind.kind === "smooth" ? SMOOTH_FACTOR * tolerance : tolerance);
  for (const c of m.curves) if (c.type === "arc") hold(c.id, "arc", arcError(m, c), tolerance);
  for (const g of groupMisses(m)) hold(g.id, g.kind, g.error, tolerance);
  return out.sort(farthestFirst);
}

const farthestFirst = (a: Miss, b: Miss) => (Number.isNaN(a.error) ? -1 : Number.isNaN(b.error) ? 1 : b.error - a.error);

/** Every constraint of the sketch with how far it is missed, every arc whose two ends are not on one circle about its
 *  centre (`<arc>#arc`), which is the arc's own rule, and every offset's copies. The largest first. */
export function misses(m: SketchModel): Miss[] {
  const held = heldByGroups(m);
  const out: Miss[] = m.constraints.filter((c) => !held.has(c.id)).map((c) => ({ id: c.id, kind: c.kind.kind, error: measured(m, c) }));
  for (const c of m.curves) if (c.type === "arc") out.push({ id: `${c.id}#arc`, kind: "arc", error: arcError(m, c) });
  out.push(...offsetMisses(m), ...groupMisses(m));
  return out.sort(farthestFirst);
}

