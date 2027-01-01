// Sketch geometry scaled, turned and moved in one step, and the points that divide a curve evenly. Ported from solidcraft at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md):
// crates/engine/src/cmd/sketch_modify.rs (transform, stretch_round_curves, stretched_ellipse_axes, scale_dimensions, riders,
// holding, release_broken), sketch_divide.rs, and crates/sketch/src/curves.rs (arc_nurbs, ellipse_axes).
//
// A width and a height scaled apart keep every curve exact: an arc becomes the rational spline it is, a circle an ellipse, and
// an open fit spline the control point spline it is, on the same fit points.

import type { Vec2 } from "../kernel/types.js";
import { pointAlong } from "./arcWalk.js";
import { constraintError } from "./constraint-error.js";
import { MAX_SPLINE_POINTS } from "./curves.js";
import { ellipseAxisLines } from "./ellipse.js";
import { scaledDimension, withGroups } from "./groups.js";
import { addConstraint, addPoint, arcAngles, constraintName, constraintRefs, curveById, curvePoints, dist, isAngle, isDimension, MODEL_RANGE_MM, ORIGIN, pointById, refuseEndless, radiusInRange, radiusOf, type ConstraintKind, type SketchCurve, type SketchModel } from "./model.js";
import { refuseMovingCopies } from "./offset.js";
import { followPatternSeeds } from "./pattern.js";
import { splinePieces } from "./spline.js";
import { removeHandles } from "./splineHandles.js";
import { entitiesOf, involvedPoints, rigid, turnAxisConstraints, withEllipseAxes } from "./transform.js";

/** The factors a scale takes: more than the first, less than the second. */
export const SCALE_RANGE = [1e-9, 1e6] as const;
/** Most segments one curve is divided into, most curves one call divides, and most points it adds. */
export const MAX_SEGMENTS = 500;
export const MAX_DIVIDED_CURVES = 200;
export const MAX_DIVIDING_POINTS = 2000;

/** The weights of a conic's three control points: its apex's makes it pass `rho` of the way from the chord to the apex. */
export const conicWeights = (rho: number): number[] => [1, rho / (1 - rho), 1];

/** Upstream ellipse_axes: the half axes of the ellipse with conjugate half axes `u` and `v`: the major one on `u`'s side, the
 *  minor one on `toward`'s (a quarter turn counter-clockwise from the major where that says nothing). */
export function ellipseAxes(u: Vec2, v: Vec2, toward: Vec2): { major: Vec2; minor: Vec2 } {
  const p = u[0] * u[0] + v[0] * v[0], s = u[1] * u[1] + v[1] * v[1], q = u[0] * u[1] + v[0] * v[1];
  const big = (p + s) / 2 + Math.sqrt(((p - s) / 2) ** 2 + q * q), det = u[0] * v[1] - u[1] * v[0], small = big > 0 ? (det * det) / big : 0;
  const phi = 0.5 * Math.atan2(2 * q, p - s), a = Math.sqrt(big);
  let major: Vec2 = [Math.cos(phi) * a, Math.sin(phi) * a];
  if (major[0] * u[0] + major[1] * u[1] < 0) major = [-major[0], -major[1]];
  const k = Math.sqrt(small) / Math.max(a, 1e-12);
  let minor: Vec2 = [-major[1] * k, major[0] * k];
  if (toward[0] * minor[0] + toward[1] * minor[1] < 0) minor = [-minor[0], -minor[1]];
  return { major, minor };
}

/** Upstream arc_nurbs: the inner control points and all weights of the arc about `o` from angle `a0` to `a1`, radius `r`, as
 *  rational Bézier pieces of degree 2 of at most a quarter turn. */
function arcPieces(o: Vec2, r: number, a0: number, a1: number): { inner: Vec2[]; weights: number[] } {
  const spans = Math.min(4, Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 2) - 1e-12))), half = (a1 - a0) / spans / 2;
  const at = (a: number, l: number): Vec2 => [o[0] + Math.cos(a) * l, o[1] + Math.sin(a) * l];
  const inner: Vec2[] = [], weights = [1];
  for (let n = 0; n < spans; n++) {
    inner.push(at(a0 + half * (2 * n + 1), r / Math.cos(half)));
    if (n + 1 < spans) inner.push(at(a0 + half * (2 * n + 2), r));
    weights.push(Math.cos(half), 1);
  }
  return { inner, weights };
}

/** Every point a constraint holds: those it names and those of the curves it names. */
function pointsOf(m: SketchModel, k: ConstraintKind): string[] {
  const { points, curves } = constraintRefs(k);
  return [...points, ...curves.flatMap((c) => curvePoints(curveById(m, c)))];
}

/** Whether a constraint holds as the sketch stands, judged against the size of what it touches (upstream broken_at). */
function holds(m: SketchModel, c: SketchModel["constraints"][number]): boolean {
  const far = pointsOf(m, c.kind).reduce((l, p) => Math.max(l, Math.hypot(...pointById(m, p).pos)), 1);
  try {
    return constraintError(m, c) <= 1e-7 * far;
  } catch {
    return false;
  }
}

export interface TransformParams {
  readonly entities: readonly string[];
  readonly scale: Vec2;
  /** Radians. */
  readonly angle: number;
  readonly center: Vec2;
  readonly translate: Vec2;
}

/** Upstream transform: the picked geometry scaled and turned about `center`, then moved. Driving lengths wholly inside it grow
 *  with it, a whole group moves as one, and what tied it to what stays and no longer holds is let go (`released`). */
export function transformEntities(m: SketchModel, { entities, scale: [sx, sy], angle, center, translate }: TransformParams): { curves: string[]; released: { id: string; kind: string }[] } {
  if (sx === 1 && sy === 1 && angle === 0 && translate[0] === 0 && translate[1] === 0) throw new RangeError("nothing to do: give a scale, an angle or a move");
  const stretched = sx !== sy, k = stretched ? 1 : sx;
  const turn = rigid(center, angle, translate), f = (q: Vec2): Vec2 => turn([center[0] + (q[0] - center[0]) * sx, center[1] + (q[1] - center[1]) * sy]);
  const { ids, groups } = withGroups(m, entitiesNamed(m, entities));
  const picked = entitiesOf(m, ids);
  let curves = withEllipseAxes(m, picked.curves);
  refuseMovingCopies(m, curves, picked.points);
  let moving = involvedPoints(m, curves, picked.points);
  // Free points held only to the picked geometry ride along (upstream riders).
  const on = new Set(m.curves.flatMap(curvePoints)), goes = new Set(moving);
  const riders = m.points.filter((p) => !goes.has(p.id) && !p.fixed && p.link === undefined && p.id !== ORIGIN && !on.has(p.id)).map((p) => p.id).filter((p) => {
    const ties = m.constraints.map((c) => pointsOf(m, c.kind)).filter((pts) => pts.includes(p));
    return ties.length > 0 && ties.every((pts) => pts.every((x) => x === p || goes.has(x)));
  });
  moving = [...moving, ...riders];
  const moves = new Set(moving), picks = new Set(curves);
  // A circle left out of the selection keeps its radius wherever its centre goes.
  const inside = (c: SketchModel["constraints"][number]) => {
    const r = constraintRefs(c.kind), pts = pointsOf(m, c.kind);
    return pts.length > 0 && pts.every((p) => moves.has(p)) && r.curves.every((x) => picks.has(x) || !("r" in curveById(m, x)));
  };
  const linked = curves.find((c) => curveById(m, c).link !== undefined) ?? moving.find((p) => pointById(m, p).link !== undefined);
  if (linked) throw new RangeError(`\`${linked}\` is projected and follows its source: change the source, or use Break Link on it first`);
  if (stretched) {
    const uneven = (what: string) => new RangeError(`a different width and height cannot keep ${what}; scale it evenly with \`factor\``);
    if (groups[0]) throw uneven(`the group \`${groups[0].id}\` its shape`);
    const dimension = m.constraints.find((c) => !c.driven && isDimension(c.kind) && inside(c));
    if (dimension) throw uneven(`the dimension \`${dimension.id}\``);
    const patterned = curves.find((c) => (m.patterns ?? []).some((p) => p.entities.includes(c) || p.instances.some((i) => i.curves.includes(c))));
    if (patterned) throw uneven(`\`${patterned}\` and its pattern alike`);
    const offset = curves.find((c) => (m.offsets ?? []).some((o) => o.outputs.includes(c) || o.sources.some((s) => s.curve === c)));
    if (offset) throw uneven(`\`${offset}\` and its offset at one distance`);
  }
  const still = (p: string) => dist(f(pointById(m, p).pos), pointById(m, p).pos) <= 1e-9;
  const stuck = moving.find((p) => !still(p) && (p === ORIGIN || pointById(m, p).fixed || m.constraints.some((c) => !c.driven && c.kind.kind === "fix" && c.kind.point === p)));
  if (stuck) throw new RangeError(stuck === ORIGIN ? "the sketch origin cannot move" : `point ${stuck} is fixed and cannot move`);

  const released: { id: string; kind: string }[] = [];
  const letGo = (gone: (c: SketchModel["constraints"][number]) => boolean) => {
    m.constraints = m.constraints.filter((c) => {
      if (!gone(c)) return true;
      released.push({ id: c.id, kind: constraintName(c.kind) });
      return false;
    });
  };
  const ellipses: { id: string; o: Vec2; u: Vec2; v: Vec2 }[] = [];
  const before = new Set(moving);
  if (stretched) {
    const changed = new Set<string>(), constraints = new Map(m.constraints.map((c) => [c.id, constraintName(c.kind)]));
    for (const id of curves) {
      const c = m.curves.find((x) => x.id === id), now = c && stretchable(m, c, ellipses);
      if (!now) continue;
      m.curves = m.curves.map((c) => (c.id === id ? now.curve : c));
      if (now.other) changed.add(id);
    }
    // What names an arc or a circle as a curve (a tangency, an equal radius) says nothing of what it has become.
    letGo((c) => constraintRefs(c.kind).curves.some((x) => changed.has(x)));
    // The tangent handles of a spline that became its Bézier pieces are gone, with what held them.
    const left = new Set([...m.constraints, ...released].map((c) => c.id)), points = new Set(m.points.map((p) => p.id)), drawn = new Set(m.curves.map((c) => c.id));
    for (const [id, kind] of constraints) if (!left.has(id)) released.push({ id, kind });
    curves = curves.filter((c) => drawn.has(c));
    moving = moving.filter((p) => points.has(p) || void moves.delete(p));
    for (const p of involvedPoints(m, curves, [])) if (!moves.has(p)) (moves.add(p), moving.push(p));
  }
  const held = new Set(groupsHeld(m));
  const ties = m.constraints.filter((c) => {
    if (held.has(c.id) || c.driven) return false;
    const pts = pointsOf(m, c.kind);
    return pts.some((p) => moves.has(p)) && (stretched || pts.some((p) => !moves.has(p))) && holds(m, c);
  }).map((c) => c.id);

  // Where the ellipses' axes end up, read before their points move.
  const axes = ellipses.map(({ id, o, u, v }) => {
    const e = curveById(m, id);
    if (e.type !== "ellipse") throw new RangeError(`${id} is no ellipse`);
    const c = f(o), lines = ellipseAxisLines(m, e), to: [string, Vec2][] = [];
    const image = (d: Vec2): Vec2 => { const q = f([o[0] + d[0], o[1] + d[1]]); return [q[0] - c[0], q[1] - c[1]]; };
    const minorLine = lines.minor ? curveById(m, lines.minor) : undefined, majorLine = lines.major ? curveById(m, lines.major) : undefined;
    const first = minorLine?.type === "line" ? f(pointById(m, minorLine.start).pos) : c;
    const { major, minor } = ellipseAxes(image(u), image(v), [first[0] - c[0], first[1] - c[1]]);
    const end = (d: Vec2, s: 1 | -1): Vec2 => [c[0] + s * d[0], c[1] + s * d[1]];
    to.push([e.major, end(major, 1)]);
    if (majorLine?.type === "line") to.push([majorLine.start === e.major ? majorLine.end : majorLine.start, end(major, -1)]);
    if (minorLine?.type === "line") to.push([minorLine.start, end(minor, 1)], [minorLine.end, end(minor, -1)]);
    return { id, r: Math.hypot(minor[0], minor[1]), to };
  });

  const moved = new Set(moving.filter((p) => !still(p)));
  letGo((c) => c.kind.kind === "coincident" && ((c.kind.a === ORIGIN && moved.has(c.kind.b)) || (c.kind.b === ORIGIN && moved.has(c.kind.a))));
  for (const p of moving) pointById(m, p).pos = f(pointById(m, p).pos);
  for (const id of curves) {
    const c = curveById(m, id);
    if (c.type === "circle" || c.type === "ellipse") c.r *= k;
  }
  for (const { id, r, to } of axes) {
    (curveById(m, id) as { r: number }).r = r;
    for (const [p, at] of to) pointById(m, p).pos = at;
  }
  for (const g of groups) g.length *= k;
  followPatternSeeds(m);
  const wrong = m.points.find((p) => !p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM));
  if (wrong || m.curves.some((c) => "r" in c && !radiusInRange(c.r))) throw new RangeError(`that would leave the modelling range (±${MODEL_RANGE_MM} mm)`);

  const all = new Map(m.constraints.map((c) => [c.id, constraintName(c.kind)]));
  if (angle !== 0) turnAxisConstraints(m, moves, picks, angle);
  if (k !== 1) m.constraints = m.constraints.map((c) => (!c.driven && isDimension(c.kind) && !isAngle(c.kind) && c.kind.kind !== "offset_distance" && inside(c) ? scaledDimension(c, k) : c));
  m.constraints = m.constraints.map((c) => (c.textAt && inside(c) ? { ...c, textAt: f(c.textAt) } : c));
  const was = new Set(ties);
  letGo((c) => was.has(c.id) && !holds(m, c));
  // The turn itself drops what no longer follows the sketch's axes.
  const left = new Set([...m.constraints.map((c) => c.id), ...released.map((r) => r.id)]);
  for (const [id, kind] of all) if (!left.has(id)) released.push({ id, kind });
  // A centre or an inner point that nothing uses any more goes with the curve it was part of.
  if (stretched) {
    const used = new Set([...m.curves.flatMap(curvePoints), ...m.constraints.flatMap((c) => constraintRefs(c.kind).points), ...picked.points, ...riders]);
    m.points = m.points.filter((p) => p.id === ORIGIN || !before.has(p.id) || used.has(p.id));
  }
  return { curves, released };
}

const groupsHeld = (m: SketchModel): string[] => (m.groups ?? []).flatMap((g) => g.held);

/** `entities` as ids a group may name: a point by its role as the point's id. */
function entitiesNamed(m: SketchModel, entities: readonly string[]): string[] {
  const { curves, points } = entitiesOf(m, entities);
  return [...curves, ...points];
}

/** Curve `c` as a curve that a stretch keeps exact, null where it is one already; `other`: it is of another type now. An
 *  ellipse, and a circle that becomes one, goes into `ellipses` with its centre and half axes. */
function stretchable(m: SketchModel, c: SketchCurve, ellipses: { id: string; o: Vec2; u: Vec2; v: Vec2 }[]): { curve: SketchCurve; other: boolean } | null {
  const own = { id: c.id, construction: c.construction };
  if (c.type === "arc") {
    const [a0, a1] = arcAngles(m, c), { inner, weights } = arcPieces(pointById(m, c.center).pos, radiusOf(m, c), a0, a1);
    return { curve: { ...own, type: "spline", points: [c.start, ...inner.map((p) => addPoint(m, p).id), c.end], control: true, degree: 2, periodic: false, weights }, other: true };
  }
  if (c.type === "circle") {
    const o = pointById(m, c.center).pos, major = addPoint(m, [o[0] + c.r, o[1]]).id;
    ellipses.push({ id: c.id, o, u: [c.r, 0], v: [0, c.r] });
    return { curve: { ...own, type: "ellipse", center: c.center, major, r: c.r }, other: true };
  }
  if (c.type === "ellipse") {
    const o = pointById(m, c.center).pos, e = pointById(m, c.major).pos, u: Vec2 = [e[0] - o[0], e[1] - o[1]], l = Math.max(Math.hypot(u[0], u[1]), 1e-12);
    ellipses.push({ id: c.id, o, u, v: [(-u[1] * c.r) / l, (u[0] * c.r) / l] });
    return null;
  }
  // Scaled apart, the chords a fit spline is spaced by change their proportions, and the curve between its points with them:
  // as its own Bézier pieces it stays what it is.
  if (c.type === "spline" && !c.control && !c.periodic && 3 * (c.points.length - 1) + 1 <= MAX_SPLINE_POINTS) {
    const pieces = splinePieces(m, c);
    if (c.handles) removeHandles(m, c.id);
    const points = [c.points[0]!, ...pieces.flatMap((b, i) => [addPoint(m, b[1]!).id, addPoint(m, b[2]!).id, c.points[i + 1]!])];
    return { curve: { ...own, type: "spline", points, control: true, degree: 3, periodic: false, weights: points.map(() => 1) }, other: false };
  }
  return null;
}

/** Upstream divide: points at equal lengths along each curve, each held at its share of the curve's length. */
export function divideCurves(m: SketchModel, ids: readonly string[], segments: number): { points: string[]; constraints: string[] } {
  refuseEndless(m, ids, "it has no length to divide");
  const curves = [...new Set(ids)].map((id) => curveById(m, id));
  const closed = (c: SketchCurve) => c.type === "circle" || c.type === "ellipse" || (c.type === "spline" && c.periodic);
  const total = curves.reduce((n, c) => n + segments - (closed(c) ? 0 : 1), 0);
  if (total > MAX_DIVIDING_POINTS) throw new RangeError(`that would add ${total} points; at most ${MAX_DIVIDING_POINTS} at once`);
  const points: string[] = [], constraints: string[] = [];
  for (const c of curves) {
    for (let i = closed(c) ? 0 : 1; i < segments; i++) {
      const at = i / segments, pos = pointAlong(m, c, at);
      if (!pos) throw new RangeError(`\`${c.id}\` has no length to divide`);
      const p = addPoint(m, pos).id;
      points.push(p);
      constraints.push(addConstraint(m, { kind: "point_along", point: p, curve: c.id, at }).id);
    }
  }
  return { points, constraints };
}
