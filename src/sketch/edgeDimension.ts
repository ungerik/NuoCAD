// sketch.dimension to the edge of a circle or arc, and an arc's length (upstream crates/engine/src/cmd/sketch.rs
// dimension_result at 578451de, #4064, #1803, #754, #7464): a line and a circle or arc measure from the line to the edge,
// a point and a circle or arc from the point to the edge, two circles or arcs between their edges (the centre-to-centre
// distance for a slot's two caps), an arc and one of its own end points the arc's length. Each records how the
// entities lie as it lands (the point inside, the line cutting, the circles crossing or nested), so the solve keeps it.

import { apartAlong, axisDir, centerOf, circleEdgeGap, circlesGap, circlesOf, circlesPicked, coincidentGroups, curveById, lineEnds, pointById, radiusOf, type DimensionKind, type LinearAxis, type SketchCurve, type SketchModel, type TwoCircles } from "./model.js";
import type { Vec2 } from "../kernel/types.js";

/** Distances a step records: sqrt, not Math.hypot, whose last bit differs between JavaScript engines (bun records the
 *  sessions, node replays them), so a recording would not record the same again. */
const dist = (a: Vec2, b: Vec2) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);
/** A circle's or an arc's radius as a step records it: an arc's through `dist` (model.ts radiusOf uses Math.hypot). */
const radius = (m: SketchModel, c: SketchCurve) => (c.type === "arc" ? dist(pointById(m, c.center).pos, pointById(m, c.start).pos) : radiusOf(m, c));

type Ent = { readonly point: string } | { readonly curve: string };

const round = (c: SketchCurve) => c.type === "circle" || c.type === "arc";

/** Whether `q` is one of arc `c`'s own end points, or a point at one (upstream arc_end). */
function arcEnd(m: SketchModel, c: SketchCurve, q: string): boolean {
  if (c.type !== "arc") return false;
  const at = pointById(m, q).pos;
  return c.start === q || c.end === q || [c.start, c.end].some((e) => dist(pointById(m, e).pos, at) < 1e-9);
}

/** An arc's length along it. */
export function arcLength(m: SketchModel, c: SketchCurve): number {
  if (c.type !== "arc") throw new RangeError("arc length needs an arc");
  const ctr = centerOf(m, c), s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
  const a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]);
  let a1 = Math.atan2(e[1] - ctr[1], e[0] - ctr[0]);
  while (a1 <= a0 + 1e-12) a1 += 2 * Math.PI;
  return dist(ctr, s) * (a1 - a0);
}

/** Two arcs that are a slot's caps: at least two lines run between their ends tangent to both (upstream slot_caps). */
function slotCaps(m: SketchModel, a: SketchCurve, b: SketchCurve): boolean {
  if (a.type !== "arc" || b.type !== "arc" || a.id === b.id) return false;
  const groups = coincidentGroups(m), g = (p: string) => groups.get(p) ?? p;
  const on = (p: string, c: { start: string; end: string }) => g(p) === g(c.start) || g(p) === g(c.end);
  const tangentAt = (p: string, q: string, centre: readonly [number, number]) => {
    const pp = pointById(m, p).pos, qq = pointById(m, q).pos;
    const d = [qq[0] - pp[0], qq[1] - pp[1]], r = [pp[0] - centre[0], pp[1] - centre[1]];
    const ld = Math.hypot(d[0]!, d[1]!), lr = Math.hypot(r[0]!, r[1]!);
    return ld > 0 && lr > 0 && Math.abs((d[0]! * r[0]! + d[1]! * r[1]!) / (ld * lr)) < 1e-9;
  };
  let sides = 0;
  for (const l of m.curves) {
    if (l.type !== "line") continue;
    const [pa, pb] = on(l.start, a) && on(l.end, b) ? [l.start, l.end] : on(l.end, a) && on(l.start, b) ? [l.end, l.start] : [null, null];
    if (pa && pb && tangentAt(pa, pb, centerOf(m, a)) && tangentAt(pb, pa, centerOf(m, b))) sides++;
  }
  return sides >= 2;
}

/** What edgeDimension takes besides the entities: `far` names the circles or arcs measured to their far edge, the side
 *  that faces away from the other entity (#26202); `taken` is set when the dimension made goes to one (the caller
 *  refuses a `far` nothing took); `textAt` places the text, which with `auto` chooses the axis (as for two points). */
export interface EdgeOptions {
  readonly far?: ReadonlySet<string>;
  readonly taken?: { farTaken: boolean };
  readonly textAt?: Vec2;
}

/** The axis `ty` names: horizontal or vertical (distance_x, distance_y and orientation already read as these). */
const typedAxis = (ty: string): LinearAxis | undefined => (ty === "horizontal" || ty === "vertical" ? ty : undefined);

/**
 * The dimension a pair (or an arc with `arc_length`) makes to a circle's edge or along an arc, as the entities lie now;
 * null for pairs this does not take (the caller's other rules decide those). See EdgeOptions.
 */
export function edgeDimension(m: SketchModel, e0: Ent, e1: Ent | null, ty: string, opts: EdgeOptions = {}): DimensionKind | null {
  const far = opts.far ?? new Set<string>(), taken = opts.taken, textAt = opts.textAt;
  if (!e1) {
    if (ty !== "arc_length" || !("curve" in e0)) return null;
    const c = curveById(m, e0.curve);
    return { kind: "arc_length", curve: c.id, value: arcLength(m, c) };
  }
  const point = "point" in e0 ? e0.point : "point" in e1 ? e1.point : null;
  const curves = [e0, e1].flatMap((e) => ("curve" in e ? [curveById(m, e.curve)] : []));
  // An arc and one of its own end points: its length (#754).
  // Upstream's arms for an arc's end and for a line and a circle take no type: they measure the same whatever it is.
  if (point && curves.length === 1 && arcEnd(m, curves[0]!, point)) {
    return { kind: "arc_length", curve: curves[0]!.id, value: arcLength(m, curves[0]!) };
  }
  const lone = curves.length === 1 ? curves[0]! : null;
  if (point && lone && (lone.type === "circle" || lone.type === "arc")) {
    // A point and a circle or arc: to its edge along the radius through the point (#4064), or with `far` to its far edge
    // across the centre; either along x or y as `type` says, or with auto as the text says, by the rule two circles
    // follow (3680647ea1).
    const c = lone;
    if (c.center === point) throw new RangeError("that point is the circle's own centre: dimension its radius or diameter instead");
    const centre = centerOf(m, c), r = radius(m, c), at = pointById(m, point).pos;
    const isFar = far.has(c.id);
    if (taken) taken.farTaken = isFar;
    const axis = typedAxis(ty) ?? (ty === "auto" && textAt ? circlesAxis(m, { kind: "point_circle_distance", point, curve: c.id, value: 0, ...(isFar ? { far: true } : {}) }, textAt) : undefined);
    const d = apartAlong(centre, at, axisDir(axis))[0];
    // A point within the circle, or within its reach along the axis, measures how far inside its near edge it lies.
    const inside = !isFar && d < r;
    return { kind: "point_circle_distance", point, curve: c.id, value: circleEdgeGap(d, r, inside, isFar), ...(inside ? { inside: true } : {}), ...(isFar ? { far: true } : {}), ...(axis ? { axis } : {}) };
  }
  if (curves.length !== 2) return null;
  const [ca, cb] = curves as [SketchCurve, SketchCurve];
  // Lines, circles and arcs only: an ellipse or a spline is dimensioned the ordinary way (or refused there).
  if (![ca, cb].every((c) => c.type === "line" || round(c))) return null;
  if (round(ca) !== round(cb)) {
    // A line and a circle or arc: from the line to the edge (#1803).
    const [l, c] = round(ca) ? [cb, ca] : [ca, cb];
    const [a, b] = lineEnds(m, l), q = centerOf(m, c), len = dist(a, b);
    if (!(len > 0)) throw new RangeError("that line has no length");
    const off = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / len, r = radius(m, c);
    // To the far edge, the side that faces away from the line (#26202), whether the line cuts the circle or not.
    if (far.has(c.id)) {
      if (taken) taken.farTaken = true;
      return { kind: "line_circle_distance", a: l.id, b: c.id, value: off + r, far: true };
    }
    return { kind: "line_circle_distance", a: l.id, b: c.id, value: Math.abs(off - r), ...(off < r ? { inside: true } : {}) };
  }
  if (!round(ca)) return null;
  if (ca.id === cb.id) throw new RangeError("pick two different circles or arcs");
  // Two circles or arcs: the gap between their edges, how far they overlap, or the narrowest gap between the inner one
  // and the outer one, as they lie now (#4064); a circle `far` names to its far edge, both far edges the overall extent
  // of the two (#26202). Any of these along x or y as `type` says, or with auto as the text says (082ddf5740).
  const pa = centerOf(m, ca), pb = centerOf(m, cb);
  const ra = radius(m, ca), rb = radius(m, cb);
  const apart = (axis: LinearAxis | undefined) => apartAlong(pa, pb, axisDir(axis))[0];
  const inside = (d: number) => d + Math.min(ra, rb) <= Math.max(ra, rb);
  const farA = far.has(ca.id), farB = far.has(cb.id), farTaken = farA || farB;
  if (taken) taken.farTaken = farTaken;
  // One inside the other, a far edge measures nothing their gap does not.
  if (farTaken && inside(apart(undefined))) throw new RangeError("`far` needs two circles or arcs that do not lie one inside the other");
  let axis = typedAxis(ty);
  if (!axis && ty === "auto" && textAt) {
    const along = circlesAxis(m, { kind: "circle_distance", a: ca.id, b: cb.id, value: 0, ...withCircles(circlesPicked(apart(undefined), ra, rb, farA, farB)) }, textAt);
    // Where the circles lie one inside the other along that axis, a far edge stays aligned rather than refuse the place;
    // near edges stay aligned where along that axis they would cross or nest, so the gap picked keeps its meaning (an
    // explicit horizontal or vertical measures that overlap, e0e562c8c2).
    const changes = along !== undefined && circlesOf(apart(along), ra, rb) !== circlesOf(apart(undefined), ra, rb);
    const nearChanges = !farTaken && !slotCaps(m, ca, cb) && changes;
    axis = along !== undefined && ((farTaken && inside(apart(along))) || nearChanges) ? undefined : along;
  }
  const d = apart(axis);
  if (farTaken && inside(d)) throw new RangeError("`far` needs two circles or arcs that do not lie one inside the other along the dimension");
  const caps = (ty === "auto" || ty === "distance" || ty === "horizontal" || ty === "vertical") && slotCaps(m, ca, cb);
  // A slot's two caps both to their outer edges: the slot's overall length (upstream SlotOverallLength, the centre
  // distance plus both radii, which NuoCAD holds as the two circles' overall extent).
  if (caps && farA && farB && !axis) return { kind: "circle_distance", a: ca.id, b: cb.id, value: d + ra + rb, circles: "overall" };
  // A slot's two caps: the centre-to-centre distance, the slot's length (#7464), along x or y too.
  if (caps && !farA && !farB) {
    const [qa, qb] = [(ca as { center: string }).center, (cb as { center: string }).center];
    return axis ? { kind: axis === "horizontal" ? "distance_x" : "distance_y", a: qa, b: qb, value: d } : { kind: "distance", a: qa, b: qb, value: d };
  }
  const circles = circlesPicked(d, ra, rb, farA, farB);
  return { kind: "circle_distance", a: ca.id, b: cb.id, value: Math.max(circlesGap(circles, d, ra, rb), 0), ...withCircles(circles), ...(axis ? { axis } : {}) };
}

const withCircles = (circles: TwoCircles | undefined): { circles?: TwoCircles } => (circles ? { circles } : {});

type EdgeKind = Extract<DimensionKind, { kind: "point_circle_distance" | "circle_distance" }>;

/**
 * The two points a distance from a point to a circle's edge, or between two circles' edges, measures between, and the
 * unit direction it measures along (upstream dims.rs dim_frame): from the point to the edge where the radius through it
 * crosses it, or with `far` the edge across the centre; between the edge points that face each other along the line
 * through the centres (for nested circles, where the inner one comes nearest the outer one), a far edge the one that
 * faces away from the other circle. Along x or y, the circles' extreme points along it. Null when an entity is missing.
 */
export function edgeFrame(m: SketchModel, k: EdgeKind): { p0: Vec2; p1: Vec2; dir: Vec2 } | null {
  const roundOf = (id: string) => {
    const c = m.curves.find((x) => x.id === id);
    return c && round(c) ? { c: centerOf(m, c), r: radiusOf(m, c) } : null;
  };
  const along = (o: Vec2, u: Vec2, t: number): Vec2 => [o[0] + u[0] * t, o[1] + u[1] * t];
  const dir = axisDir(k.axis);
  if (k.kind === "point_circle_distance") {
    const c = roundOf(k.curve), q = m.points.find((x) => x.id === k.point)?.pos;
    if (!c || !q) return null;
    const u = apartAlong(c.c, q, dir)[1], edge = along(c.c, u, k.far ? -c.r : c.r);
    const d = dist(edge, q);
    return { p0: edge, p1: q, dir: dir ?? (d > 0 && Number.isFinite(d) ? [(q[0] - edge[0]) / d, (q[1] - edge[1]) / d] : u) };
  }
  const a = roundOf(k.a), b = roundOf(k.b);
  if (!a || !b) return null;
  const u = apartAlong(a.c, b.c, dir)[1];
  const ends: [Vec2, Vec2] = k.circles === "nested"
    ? a.r >= b.r ? [along(b.c, u, b.r), along(a.c, u, a.r)] : [along(a.c, u, -a.r), along(b.c, u, -b.r)]
    : k.circles === "overall" ? [along(a.c, u, -a.r), along(b.c, u, b.r)]
      : k.circles === "far_a" ? [along(a.c, u, -a.r), along(b.c, u, -b.r)]
        : k.circles === "far_b" ? [along(a.c, u, a.r), along(b.c, u, b.r)]
          : [along(a.c, u, a.r), along(b.c, u, -b.r)];
  return { p0: ends[0], p1: ends[1], dir: u };
}

/**
 * Upstream cad_geom end_passed: the end of the segment from `a` to `b` that `p` lies clearly past along the segment, or
 * null when `p` lies beside it: between the perpendiculars through its ends, and a tenth of its length past them, so it
 * takes a clear pull past an end to leave. Null too where `a` and `b` coincide.
 */
export function endPassed(a: Vec2, b: Vec2, p: Vec2): Vec2 | null {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]], len = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
  const along = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / len, margin = len / 10;
  if (!Number.isFinite(along) || (along >= -margin && along <= len + margin)) return null;
  return along < 0 ? a : b;
}

/**
 * Upstream dims.rs linear_axis: which way a dimension between `a` and `b` measures with its text at `textAt`: across from
 * the two (and a tenth past them, endPassed) the distance between them; pulled past an end, the pull as seen from that
 * end decides, up or down the horizontal distance, sideways the vertical one (#257, #7295). Two that already line up
 * with an axis stay the distance between them. NuoCAD's two points still follow sketchops.ts autoOrientation, the rule
 * before the tenth past (ledger: the widened auto orientation is not ported there).
 */
export function linearAxis(a: Vec2, b: Vec2, textAt: Vec2): LinearAxis | undefined {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]], len = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
  if (Math.abs(d[0]) <= 1e-9 * len || Math.abs(d[1]) <= 1e-9 * len) return undefined;
  const end = endPassed(a, b, textAt);
  if (!end) return undefined;
  return Math.abs(textAt[1] - end[1]) >= Math.abs(textAt[0] - end[0]) ? "horizontal" : "vertical";
}

/**
 * Upstream dims.rs circles_axis: which way a dimension between two circles or arcs, or from a point to one, measures with
 * its text at `textAt`: linearAxis's rule for the two ends of their reach along the aligned dimension `aligned`, which
 * takes in both centres (a point is its own) and the edge points it measures. Undefined: aligned.
 */
export function circlesAxis(m: SketchModel, aligned: EdgeKind, textAt: Vec2): LinearAxis | undefined {
  const f = edgeFrame(m, aligned);
  if (!f) return undefined;
  const ends = aligned.kind === "circle_distance" ? [centerOf(m, curveById(m, aligned.a)), centerOf(m, curveById(m, aligned.b))] : [centerOf(m, curveById(m, aligned.curve)), pointById(m, aligned.point).pos];
  const reach = extentAlong([...ends, f.p0, f.p1], f.dir);
  return reach ? linearAxis(reach[0], reach[1], textAt) : undefined;
}

/** Upstream cad_geom extent_along: the first of `points` that lies farthest back along the unit direction `dir`, and the
 *  first that lies farthest forward. */
function extentAlong(points: readonly Vec2[], dir: Vec2): [Vec2, Vec2] | null {
  const at = (p: Vec2) => p[0] * dir[0] + p[1] * dir[1];
  let ends: [Vec2, Vec2] | null = null;
  for (const p of points) ends = ends ? [at(p) < at(ends[0]) ? p : ends[0], at(p) > at(ends[1]) ? p : ends[1]] : [p, p];
  return ends;
}

/** Upstream settle_point_side: a dimension from a point to the near edge of a circle or arc, told again which side of
 *  that edge its point lies on now (a reference that becomes driving holds the point where it is, 3cf72dd8a1); any other
 *  dimension as it is. */
export function settlePointSide(m: SketchModel, k: DimensionKind): DimensionKind {
  if (k.kind !== "point_circle_distance" || k.far) return k;
  const c = curveById(m, k.curve), inside = apartAlong(centerOf(m, c), pointById(m, k.point).pos, axisDir(k.axis))[0] < radiusOf(m, c);
  const { inside: _was, ...rest } = k;
  return inside ? { ...rest, inside: true } : rest;
}

/** How far past the side, square to the other entity, a click on a circle or arc must be to count as on its far half: the
 *  sine of about 15 degrees, so a click on the side itself keeps the near edge (upstream cad_geom FAR_HALF_MARGIN,
 *  06e3e48fe1). */
export const FAR_HALF_MARGIN = 0.25;

const len2 = (v: Vec2) => Math.sqrt(v[0] * v[0] + v[1] * v[1]);

/** Whether `at`, a click on a circle or arc centred at `centre`, lies clearly on its half that faces away from `toward`,
 *  the nearest point of the other entity's reach; false when the side cannot be told (`toward` at `centre` within the
 *  round-off of their coordinates and a billionth of `scale`, the size of the circle). Upstream on_far_half. */
function onFarHalf(centre: Vec2, toward: Vec2, at: Vec2, scale: number): boolean {
  const to: Vec2 = [toward[0] - centre[0], toward[1] - centre[1]], off: Vec2 = [at[0] - centre[0], at[1] - centre[1]];
  const reach = len2(to), roundoff = 8 * Number.EPSILON * (len2(centre) + len2(toward));
  if (!(Number.isFinite(reach) && Number.isFinite(scale)) || reach <= 1e-9 * (1 + Math.abs(scale)) + roundoff) return false;
  return to[0] * off[0] + to[1] * off[1] < -FAR_HALF_MARGIN * reach * len2(off);
}

/** Whether a click at `at` on a circle or arc (`centre`, `radius`) lies on its far half from the line through `a` and
 *  `b`; false when the line passes through the centre, or `a` and `b` coincide (upstream far_half_from_line). */
export function farHalfFromLine(centre: Vec2, radius: number, a: Vec2, b: Vec2, at: Vec2): boolean {
  const len = dist(a, b);
  if (!(len > 0) || !Number.isFinite(len)) return false;
  const d: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], t = (centre[0] - a[0]) * d[0] + (centre[1] - a[1]) * d[1];
  return onFarHalf(centre, [a[0] + d[0] * t, a[1] + d[1] * t], at, radius);
}

/** Whether a click at `at` on a circle or arc (`centre`, `radius`) lies on its far half from another one (`other`,
 *  `otherRadius`); false when the centres coincide or one lies inside the other (upstream far_half_from_circle). */
export function farHalfFromCircle(centre: Vec2, radius: number, other: Vec2, otherRadius: number, at: Vec2): boolean {
  if (dist(centre, other) + Math.min(radius, otherRadius) <= Math.max(radius, otherRadius)) return false;
  return onFarHalf(centre, other, at, Math.max(radius, otherRadius));
}

/** Whether a click at `at` on circle or arc `c` lies on its far side from `other`, a line or another circle or arc: the
 *  Dimension tool then names `c` in `far` (upstream picked_far_side, #26202). False for any other pair. */
export function pickedFarSide(m: SketchModel, c: string, other: string, at: Vec2): boolean {
  const cc = m.curves.find((x) => x.id === c), oc = m.curves.find((x) => x.id === other);
  if (!cc || !oc || c === other || !round(cc)) return false;
  const centre = centerOf(m, cc), r = radius(m, cc);
  if (oc.type === "line") {
    const [a, b] = lineEnds(m, oc);
    return farHalfFromLine(centre, r, a, b, at);
  }
  return round(oc) && farHalfFromCircle(centre, r, centerOf(m, oc), radius(m, oc), at);
}

const len2Of = (v: Vec2) => Math.sqrt(v[0] * v[0] + v[1] * v[1]);

/** Upstream cad_geom far_side_along: for a dimension along the unit axis `dir` between a circle centred at `centre` and
 *  another centred at `other`, whether a click at `at` on the first picks its far edge along the axis, the extreme point on
 *  the side of its centre away from the other one. Null when the side cannot be told (the centres, or the click and the
 *  centre, line up across the axis within round-off). */
export function farSideAlong(centre: Vec2, other: Vec2, at: Vec2, dir: Vec2): boolean | null {
  const toward = (other[0] - centre[0]) * dir[0] + (other[1] - centre[1]) * dir[1];
  const click = (at[0] - centre[0]) * dir[0] + (at[1] - centre[1]) * dir[1];
  const tiny = 1e-9 + 8 * Number.EPSILON * (len2Of(centre) + len2Of(other) + len2Of(at));
  if (!(Number.isFinite(toward) && Number.isFinite(click)) || Math.abs(toward) <= tiny || Math.abs(click) <= tiny) return null;
  return toward < 0 !== click < 0;
}

/** Upstream cad_geom far_edge_from_point: whether a click at `at` on a circle or arc (`centre`, `radius`) picks its far
 *  edge for a dimension from `point`. Along the unit axis `dir`, the edge on the side of the centre the click is on, far
 *  when that side faces away from the point; without `dir`, or where the click is level with the centre along it, the half
 *  that faces away from the point. The point may lie inside the circle. */
export function farEdgeFromPoint(centre: Vec2, radius: number, point: Vec2, at: Vec2, dir?: Vec2): boolean {
  if (dir) {
    const toward = apartAlong(centre, point, dir)[1];
    const click = (at[0] - centre[0]) * toward[0] + (at[1] - centre[1]) * toward[1];
    if (Math.abs(click) > 1e-9 + 8 * Number.EPSILON * (len2Of(centre) + len2Of(at))) return click < 0;
  }
  return onFarHalf(centre, point, at, radius);
}

/** Upstream picked_far_side_along: pickedFarSide for a dimension that measures along `axis`. Along x or y between two
 *  circles or arcs, the click picks the edge by which side of the centre it lies on along the axis (e0e562c8c2); where that
 *  cannot be told, and for an aligned dimension or any other pair, pickedFarSide. */
export function pickedFarSideAlong(m: SketchModel, c: string, other: string, at: Vec2, axis: LinearAxis | undefined): boolean {
  const cc = m.curves.find((x) => x.id === c), oc = m.curves.find((x) => x.id === other), dir = axisDir(axis);
  const along = dir && cc && oc && c !== other && round(cc) && round(oc) ? farSideAlong(centerOf(m, cc), centerOf(m, oc), at, dir) : null;
  return along ?? pickedFarSide(m, c, other, at);
}

/** Upstream picked_far_edge_from_point: whether a click at `at` on circle or arc `c` picks its far edge for a dimension
 *  from point `p` that measures along `axis` (3680647ea1). False for any other curve. */
export function pickedFarEdgeFromPoint(m: SketchModel, c: string, p: string, at: Vec2, axis: LinearAxis | undefined): boolean {
  const cc = m.curves.find((x) => x.id === c), q = m.points.find((x) => x.id === p);
  if (!cc || !round(cc) || !q) return false;
  return farEdgeFromPoint(centerOf(m, cc), radius(m, cc), q.pos, at, axisDir(axis));
}
