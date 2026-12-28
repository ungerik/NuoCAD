// How far a sketch's geometry misses each of its constraints, in mm, computed from the positions and radii alone by
// NuoCAD's own code: neither solver's residual is read. The sketch solver gate holds every solved sketch against it
// (docs/plans/2026-12-27-occt-kernel-module.md, "KS0 in more detail").
//
// Everything is a length. A direction that is off by an angle counts as the way the far end of the shorter curve is off:
// the angle times that curve's length (an arc's or a circle's radius). A curvature counts as how far two curves of these
// curvatures part over the shorter one's length.

import type { Vec2 } from "../../../src/kernel/types.js";
import { refreshOffsets } from "../../../src/sketch/offset.js";
import { patternImage } from "../../../src/sketch/pattern.js";
import { endLeg, fitEndDirection, sharedEnd } from "../../../src/sketch/spline.js";
import { nearestOnEllipse } from "../../../src/sketch/ellipse.js";
import { splinePieces } from "../../../src/sketch/spline.js";
import { centerOf, curveById, curvePoints, dist, isDimension, lineEnds, measureDimension, pointById, radiusOf, reflect, type SketchConstraint, type SketchCurve, type SketchEllipse, type SketchModel } from "../../../src/sketch/model.js";

const at = (m: SketchModel, id: string): Vec2 => pointById(m, id).pos;
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const norm = (a: Vec2) => Math.hypot(a[0], a[1]);
const way = (m: SketchModel, line: string): Vec2 => {
  const [a, b] = lineEnds(m, curveById(m, line));
  return [b[0] - a[0], b[1] - a[1]];
};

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
    const leg = endLeg(c, end ?? c.points[0]!);
    return dist(at(m, leg.end), at(m, leg.next));
  }
  if (c.type === "ellipse") return Math.min(c.r, dist(at(m, c.center), at(m, c.major)));
  return radiusOf(m, c);
}

/** A curve's direction at `q`, a point on it (a spline: at its end `end`); no number where it
 *  has none, so that nothing counts as met there. */
function directionAt(m: SketchModel, c: SketchCurve, q: Vec2, end: string): Vec2 {
  if (c.type === "line") return way(m, c.id);
  if (c.type === "spline") {
    if (!c.control) return fitEndDirection(m, c, end) ?? [NaN, NaN];
    const leg = endLeg(c, end), a = at(m, leg.end), b = at(m, leg.next);
    return [b[0] - a[0], b[1] - a[1]];
  }
  if (c.type === "ellipse") throw new RangeError("an ellipse has no end");
  const o = centerOf(m, c);
  return [-(q[1] - o[1]), q[0] - o[0]];
}

/** Where `a` and `b` meet at an end of one of them: an end of each in one coincident group, or an end of one held on the
 *  other by a driving Coincident. Null where they touch along their course. */
function meeting(m: SketchModel, a: SketchCurve, b: SketchCurve): { a: string; b: string; q: Vec2 } | null {
  const shared = sharedEnd(m, a, b);
  if (shared) return { ...shared, q: at(m, shared.a) };
  for (const [own, other] of [[a, b], [b, a]] as const) {
    if ((own.type !== "line" && own.type !== "arc") || other.type === "ellipse" || other.type === "spline") continue;
    for (const p of [own.start, own.end]) if (m.constraints.some((k) => !k.driven && k.kind.kind === "point_on_curve" && k.kind.point === p && k.kind.curve === other.id)) return { a: p, b: p, q: at(m, p) };
  }
  return null;
}

/** A line's distance from being tangent to an ellipse: its distance from the centre against the ellipse's reach that way. */
function lineEllipse(m: SketchModel, line: string, e: SketchEllipse): number {
  const d = way(m, line), l = norm(d);
  if (!(l > 0)) return Infinity;
  const n: Vec2 = [-d[1] / l, d[0] / l], c = at(m, e.center), mj = at(m, e.major);
  const u: Vec2 = [mj[0] - c[0], mj[1] - c[1]], a = norm(u);
  if (!(a > 0)) return Infinity;
  const v: Vec2 = [(-u[1] / a) * e.r, (u[0] / a) * e.r];
  return Math.abs(offLine(m, line, c) - Math.hypot(dot(n, u), dot(n, v)));
}

function tangentError(m: SketchModel, a: SketchCurve, b: SketchCurve): number {
  const met = meeting(m, a, b);
  if (met) {
    const angle = between(directionAt(m, a, met.q, met.a), directionAt(m, b, met.q, met.b));
    return angle * Math.min(reach(m, a, met.a), reach(m, b, met.b));
  }
  if (a.type === "line" || b.type === "line") {
    const [line, round] = a.type === "line" ? [a, b] : [b, a];
    if (round.type === "ellipse") return lineEllipse(m, line.id, round);
    if (round.type === "circle" || round.type === "arc") return Math.abs(offLine(m, line.id, centerOf(m, round)) - radiusOf(m, round));
    throw new RangeError(`no tangency between ${a.type} and ${b.type} away from their ends`);
  }
  const l = dist(centerOf(m, a), centerOf(m, b)), ra = radiusOf(m, a), rb = radiusOf(m, b);
  return Math.min(Math.abs(l - ra - rb), Math.abs(l - Math.abs(ra - rb)));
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
  const met = meeting(m, a, b);
  if (!met) return Infinity;
  const l = Math.min(reach(m, a, met.a), reach(m, b, met.b));
  // Both read away from the common end: where the curves run on into one another, their bends are opposite.
  return Math.max(tangentError(m, a, b), (Math.abs(endCurvature(m, a, met.a) + endCurvature(m, b, met.b)) * l * l) / 2);
}

/** `x` brought to the nearest whole turn: -π to π. */
const turn = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/** How far the sketch misses constraint `c`, in mm; 0 for a reference (driven) dimension, which holds nothing. */
export function constraintError(m: SketchModel, c: SketchConstraint): number {
  const k = c.kind;
  if (c.driven && isDimension(k)) return 0;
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
      if (o.type === "spline") return offSpline(splinePieces(m, o), q);
      return Math.abs(dist(centerOf(m, o), q) - radiusOf(m, o));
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
      return a.type === "line" ? Math.abs(norm(way(m, a.id)) - norm(way(m, b.id))) : Math.abs(radiusOf(m, a) - radiusOf(m, b));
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
    default: return Math.abs(measureDimension(m, k) - k.value);
  }
}

/** A point's distance from a curve of Bézier pieces: the nearest of 64 samples a piece, then golden-section search. */
export function offSpline(pieces: readonly (readonly Vec2[])[], q: Vec2): number {
  let best = Infinity;
  const point = (p: readonly Vec2[], t: number): Vec2 => {
    let row = p.map((x) => [x[0], x[1]] as [number, number]);
    while (row.length > 1) row = row.slice(1).map((x, i) => [row[i]![0] * (1 - t) + x[0] * t, row[i]![1] * (1 - t) + x[1] * t]);
    return row[0]!;
  };
  const N = 64, g = (Math.sqrt(5) - 1) / 2;
  for (const p of pieces) {
    let near = 0, d = Infinity;
    for (let i = 0; i <= N; i++) {
      const x = dist(point(p, i / N), q);
      if (x < d) (d = x), (near = i);
    }
    let lo = Math.max(0, (near - 1) / N), hi = Math.min(1, (near + 1) / N);
    for (let i = 0; i < 80; i++) {
      const s = hi - g * (hi - lo), t = lo + g * (hi - lo);
      if (dist(point(p, s), q) < dist(point(p, t), q)) hi = t;
      else lo = s;
    }
    best = Math.min(best, d, dist(point(p, (lo + hi) / 2), q));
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

/** Every constraint of the sketch with how far it is missed, every arc whose two ends are not on one circle about its
 *  centre (`<arc>#arc`), which is the arc's own rule, and every offset's copies. The largest first. */
export function misses(m: SketchModel): Miss[] {
  const out: Miss[] = m.constraints.map((c) => ({ id: c.id, kind: c.kind.kind, error: measured(m, c) }));
  for (const c of m.curves) if (c.type === "arc") out.push({ id: `${c.id}#arc`, kind: "arc", error: Math.abs(dist(at(m, c.center), at(m, c.start)) - dist(at(m, c.center), at(m, c.end))) });
  out.push(...offsetMisses(m));
  return out.sort((a, b) => (Number.isNaN(a.error) ? -1 : Number.isNaN(b.error) ? 1 : b.error - a.error));
}

