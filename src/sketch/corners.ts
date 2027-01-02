// Corners sketch.fillet and the chamfers take beyond two lines ending at one point, as upstream's
// crates/engine/src/cmd/sketch_modify.rs takes them at 578451de: a corner drawn as two curves whose ends are held
// together by a coincident constraint becomes one point first (weld_corner, for arcs too); two lines that share no end
// are brought to where they meet (meet_lines); a corner where a line meets an arc, or two arcs meet, is rounded by
// an arc tangent to both (round_corner); and a whole circle and a line that cross are rounded at their crossing, the
// circle opened there into an arc and `at` picking the side kept (open_circle_corner, upstream cafbfa4851, f39ef9d5b1,
// 6e83f1dac2, f8c263a280, read at b01cd951).

import type { Vec2 } from "../kernel/types.js";
import { checkCornerCurves, cornerOf, END_TOL, filletCorner, keepCorner, replaceCurve, weldPoint } from "./modify.js";
import { intersectionsWithin, onBounded, paramOf, shapeOf, type Shape } from "./shape.js";
import { prunePatterns } from "./pattern.js";
import { addArc, addConstraint, addPoint, coincidentGroups, constraintRefs, curveById, curvePoints, dist, endsOf, isEndless, MODEL_RANGE_MM, ORIGIN, pointById, refuseEndless, resolvePoint, type SketchArc, type SketchCurve, type SketchLine, type SketchModel } from "./model.js";

/** A corner as sketch.fillet and the chamfers take it: a point two curves end at, or the two curves. */
export interface CornerPick {
  readonly point?: string;
  readonly a?: string;
  readonly b?: string;
  /** With `a` and `b` naming a whole circle and a line: a spot on the circle's side to keep (upstream `at`). */
  readonly at?: Vec2;
}

/** How near (mm) a tangent point may lie to the corner or a curve's far end before the round leaves nothing (upstream
 *  TOL * 10). */
const NEAR = 1e-6;

const curveOf = (m: SketchModel, id: string | undefined): SketchCurve | undefined => (id === undefined ? undefined : m.curves.find((c) => c.id === id));

/**
 * Upstream weld_corner: the corner's point and the ends held coincident with it by nothing but that constraint become
 * one point, so a line drawn to where an arc starts (#1208) is a corner like one drawn through one point. What else held
 * the partner (a dimension to the corner, #7507) holds the corner instead, unless one constraint would name it twice. The
 * origin is never welded away (a corner tied to it stays a point of its own on it).
 */
export function weldCorner(m: SketchModel, p: CornerPick): void {
  let q: string | undefined;
  if (p.point !== undefined) {
    q = resolvePoint(m, p.point) ?? undefined;
    // Curves already sharing a point at the corner need no weld (a rectangle's corner tied to the origin it was drawn on
    // stays a point of its own there, as cornerOf finds it).
    const groups = coincidentGroups(m), root = (x: string) => groups.get(x) ?? x;
    const at = m.curves.filter((c) => q !== undefined && endsOf(c).some((e) => root(e) === root(q!)));
    if (at.some((c, i) => at.some((d, j) => j > i && endsOf(c).some((e) => endsOf(d).includes(e))))) return;
  } else {
    const a = curveOf(m, p.a), b = curveOf(m, p.b);
    if (!a || !b) return;
    const ea = endsOf(a), eb = endsOf(b);
    if (ea.some((x) => eb.includes(x))) return;
    q = ea.find((x) => m.constraints.some((k) => k.kind.kind === "coincident" && ((k.kind.a === x && eb.includes(k.kind.b)) || (k.kind.b === x && eb.includes(k.kind.a)))));
  }
  if (q === undefined) return;
  for (let pass = 0, n = m.constraints.length; pass < n; pass++) {
    const at: string = q;
    const partner = m.constraints.flatMap((k) => (k.kind.kind !== "coincident" ? [] : k.kind.a === at && k.kind.b !== at ? [k.kind.b] : k.kind.b === at && k.kind.a !== at ? [k.kind.a] : [])).find((o) => o !== ORIGIN && !m.constraints.some((k) => k.kind.kind !== "coincident" && constraintRefs(k.kind).points.includes(o) && constraintRefs(k.kind).points.includes(at)));
    if (partner === undefined) return;
    weldPoint(m, partner, at);
  }
}

/** The nearest ends of two lines made one point when they lie within END_TOL (upstream #35217, its case 0), so a corner
 *  whose ends are held by other geometry is rounded all the same: the edges move by no more than that. The origin or a
 *  fixed end is the one kept; false, changing nothing, where neither end can go. */
function weldNearEnds(m: SketchModel, a: SketchLine, b: SketchLine): boolean {
  const at = (x: string) => pointById(m, x).pos;
  const near = [a.start, a.end].flatMap((x) => [b.start, b.end].map((y) => ({ x, y, d: dist(at(x), at(y)) }))).sort((p, q) => p.d - q.d)[0]!;
  if (near.d > END_TOL) return false;
  const both = (refs: readonly string[]) => refs.includes(near.x) && refs.includes(near.y);
  if (m.curves.some((c) => both(curvePoints(c))) || m.constraints.some((k) => both(constraintRefs(k.kind).points))) return false;
  const held = (x: string) => x === ORIGIN || pointById(m, x).fixed === true;
  if (held(near.x) && held(near.y)) return false;
  if (held(near.y)) weldPoint(m, near.x, near.y);
  else weldPoint(m, near.y, near.x);
  return true;
}

/**
 * Upstream meet_lines: two lines given as `a` and `b` that share no end are brought to where their lines meet. The end of
 * each on the shorter side of the meeting point moves there (the nearer end, for a line that stops short; a line that
 * runs past is cut there, losing its shorter piece), and the two become one corner point. Refused for parallel lines, an
 * end that would move but is held by other geometry (the origin, another curve, a fixed point, a constraint), and a line
 * whose length is held (a length, an equal length, a midpoint).
 */
export function meetLines(m: SketchModel, p: CornerPick): void {
  if (p.point !== undefined) return;
  const A = curveOf(m, p.a), B = curveOf(m, p.b);
  if (!A || !B || A.type !== "line" || B.type !== "line" || A.id === B.id) return;
  // Ends that share a point, or are held together by a coincident constraint (welded, or refused, by cornerOf), meet.
  const groups = coincidentGroups(m), root = (x: string) => groups.get(x) ?? x;
  if ([A.start, A.end].some((x) => [B.start, B.end].some((y) => root(x) === root(y)))) return;
  if (weldNearEnds(m, A, B)) return;
  const p0 = pointById(m, A.start).pos, p1 = pointById(m, A.end).pos, q0 = pointById(m, B.start).pos, q1 = pointById(m, B.end).pos;
  const da: Vec2 = [p1[0] - p0[0], p1[1] - p0[1]], db: Vec2 = [q1[0] - q0[0], q1[1] - q0[1]];
  const cross = (u: Vec2, v: Vec2) => u[0] * v[1] - u[1] * v[0];
  const den = cross(da, db);
  if (Math.abs(den) <= 1e-9 * Math.hypot(...da) * Math.hypot(...db)) throw new RangeError("the lines are parallel");
  const w: Vec2 = [q0[0] - p0[0], q0[1] - p0[1]];
  const t = cross(w, db) / den, u = cross(w, da) / den;
  const meet: Vec2 = [p0[0] + da[0] * t, p0[1] + da[1] * t];
  // Within the model range extend and drag keep to (upstream's 1e7 mm by distance from the origin is wider).
  if (!meet.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) throw new RangeError(`the lines meet outside the model range (±${MODEL_RANGE_MM} mm)`);
  const na = t >= 0.5 ? A.end : A.start, nb = u >= 0.5 ? B.end : B.start;
  const atMeet = (e: string) => dist(pointById(m, e).pos, meet) <= 1e-9 * (1 + Math.hypot(...meet));
  for (const [l, e] of [[A, na], [B, nb]] as const) {
    if (atMeet(e)) continue;
    const otherCurve = m.curves.some((c) => c.id !== l.id && curvePoints(c).includes(e));
    if (e === ORIGIN || otherCurve || pointById(m, e).fixed || m.constraints.some((k) => constraintRefs(k.kind).points.includes(e))) {
      throw new RangeError(`${l.id} doesn't reach the other line, and its end that would move there is held by other geometry`);
    }
    const sized = m.constraints.some((k) => ((k.kind.kind === "length" || k.kind.kind === "midpoint" || k.kind.kind === "point_along") && k.kind.curve === l.id) || (k.kind.kind === "equal" && (k.kind.a === l.id || k.kind.b === l.id)));
    if (sized) throw new RangeError(`${l.id} doesn't reach the other line, and its length is held: extending or cutting it would change that`);
  }
  for (const e of [na, nb]) pointById(m, e).pos = [meet[0], meet[1]];
  // One corner point: b's moved end becomes a's, and what held b's end holds the corner. The origin stays the corner.
  const [keep, gone] = nb === ORIGIN ? [nb, na] : [na, nb];
  weldPoint(m, gone, keep);
}

/** A line's or an arc's shape: the only curves a corner rounds (a spline's or an ellipse's never reaches here). */
type LineOrRound = Exclude<Shape, { kind: "free" }>;

function lineOrRound(sh: Shape): LineOrRound {
  if (sh.kind === "free") throw new RangeError("a spline or an ellipse cannot be filleted or chamfered yet");
  return sh;
}

/** The point of a line's or circle's carrier nearest `q`. */
function project(sh: LineOrRound, q: Vec2): Vec2 {
  if (sh.kind === "round") {
    const d = dist(q, sh.c);
    return d > 0 ? [sh.c[0] + ((q[0] - sh.c[0]) / d) * sh.r, sh.c[1] + ((q[1] - sh.c[1]) / d) * sh.r] : [sh.c[0] + sh.r, sh.c[1]];
  }
  const d: Vec2 = [sh.b[0] - sh.a[0], sh.b[1] - sh.a[1]], l2 = d[0] ** 2 + d[1] ** 2;
  const t = l2 > 0 ? ((q[0] - sh.a[0]) * d[0] + (q[1] - sh.a[1]) * d[1]) / l2 : 0;
  return [sh.a[0] + d[0] * t, sh.a[1] + d[1] * t];
}

/** The carriers `r` away from a curve's: a line's two parallels, an arc's two concentric circles (the inner one only
 *  where it has a radius). */
function offsets(sh: LineOrRound, r: number): LineOrRound[] {
  if (sh.kind === "line") {
    const d: Vec2 = [sh.b[0] - sh.a[0], sh.b[1] - sh.a[1]], l = Math.hypot(...d);
    if (!(l > 0)) return [];
    const n: Vec2 = [-d[1] / l, d[0] / l];
    return [1, -1].map((s) => ({ kind: "line", a: [sh.a[0] + n[0] * r * s, sh.a[1] + n[1] * r * s], b: [sh.b[0] + n[0] * r * s, sh.b[1] + n[1] * r * s] }));
  }
  const full = (rr: number): LineOrRound => ({ kind: "round", c: sh.c, r: rr, start: 0, sweep: 2 * Math.PI });
  return sh.r - r > 1e-9 ? [full(sh.r + r), full(sh.r - r)] : [full(sh.r + r)];
}

/**
 * Upstream round_corner: a corner where a line meets an arc, or two arcs meet, rounded by the arc of radius `r` touching
 * both nearest the corner; both curves are cut back to it and held tangent to it, and the corner point stays as a virtual
 * sharp corner when anything measures to it (keepCorner). Null when the corner is not one of a line and an arc or two
 * arcs (the caller then gives the two-line corner's refusal). Refused where the curves meet smoothly (there is no corner)
 * and where the radius does not fit (a tangent point at a curve's far end would leave nothing of it). Returns the arc.
 */
export function roundCorner(m: SketchModel, p: CornerPick, r: number, opened?: OpenedCircle): string | null {
  const rounded = (c: SketchCurve | undefined): c is Extract<SketchCurve, { type: "line" | "arc" }> => !!c && (c.type === "line" || c.type === "arc");
  let ca: Extract<SketchCurve, { type: "line" | "arc" }>, cb: typeof ca, q: string;
  if (p.point !== undefined) {
    const at = resolvePoint(m, p.point);
    if (at === null) return null;
    const all = m.curves.filter((c): c is typeof ca => rounded(c) && endsOf(c).includes(at));
    // A construction curve ending there too is not a side (as cornerOf, #1026).
    const cs = all.length === 2 ? all : all.filter((c) => !c.construction);
    if (cs.length !== 2) return null;
    [ca, cb, q] = [cs[0]!, cs[1]!, at];
  } else {
    const a = curveOf(m, p.a), b = curveOf(m, p.b);
    if (!rounded(a) || !rounded(b)) return null;
    const shared = endsOf(a).find((x) => endsOf(b).includes(x));
    if (shared === undefined) return null;
    [ca, cb, q] = [a, b, shared];
  }
  if (ca.type === "line" && cb.type === "line") return null;
  const sa = lineOrRound(shapeOf(m, ca)), sb = lineOrRound(shapeOf(m, cb)), pc = pointById(m, q).pos;
  const far = (c: typeof ca) => pointById(m, c.start === q ? c.end : c.start).pos;
  const farA = far(ca), farB = far(cb);
  let smooth = false, short = false;
  let best: { score: number; cen: Vec2; ta: Vec2; tb: Vec2 } | null = null;
  for (const oa of offsets(sa, r)) {
    for (const ob of offsets(sb, r)) {
      for (const cen of intersectionsWithin(oa, ob, 0)) {
        const ta = project(sa, cen), tb = project(sb, cen);
        if (onBounded(sa, ta) === null || onBounded(sb, tb) === null) continue;
        // Where the curves meet smoothly (a line along an arc's end, off by rounding) the round's tangent points fall on
        // the corner: an arc of no length.
        if (dist(ta, pc) < NEAR || dist(tb, pc) < NEAR) {
          smooth = true;
          continue;
        }
        if (dist(ta, farA) < NEAR || dist(tb, farB) < NEAR) {
          short = true;
          continue;
        }
        // A circle just opened at the corner has both ends there, so its whole circle is in bounds: the round cuts back
        // the end on the side `at` picked (the first half turn from the corner end, anticlockwise from its start or
        // clockwise from its end).
        const wrongSide = (c: typeof ca, sh: LineOrRound, t: Vec2) => opened?.circle === c.id && (c.start === q ? paramOf(sh, t) > Math.PI : paramOf(sh, t) < Math.PI);
        if (wrongSide(ca, sa, ta) || wrongSide(cb, sb, tb)) continue;
        const score = dist(ta, pc) + dist(tb, pc);
        if (!best || score < best.score) best = { score, cen, ta, tb };
      }
    }
  }
  if (!best) throw new RangeError(smooth && !short ? "the curves meet smoothly there: there is no corner to round" : "that radius does not fit the corner");
  const { cen, ta, tb } = best;
  const na = addPoint(m, ta).id, nb = addPoint(m, tb).id;
  for (const [c, n] of [[ca, na], [cb, nb]] as const) {
    const now = curveById(m, c.id) as typeof ca;
    replaceCurve(m, c.id, { ...now, start: now.start === q ? n : now.start, end: now.end === q ? n : now.end });
  }
  const ccw = (ta[0] - cen[0]) * (tb[1] - cen[1]) - (ta[1] - cen[1]) * (tb[0] - cen[0]) > 0;
  const arc = ccw ? addArc(m, { pos: cen }, { pos: ta, ref: na }, { pos: tb, ref: nb }) : addArc(m, { pos: cen }, { pos: tb, ref: nb }, { pos: ta, ref: na });
  addConstraint(m, { kind: "tangent", a: ca.id, b: arc.id });
  addConstraint(m, { kind: "tangent", a: cb.id, b: arc.id });
  keepCorner(m, q, [ca.id, na], [cb.id, nb]);
  return arc.id;
}

/** The checks and joins before a fillet or chamfer cuts a corner (upstream prepare_corner); again on a corner already
 *  prepared, they change nothing. */
export function prepareCorner(m: SketchModel, p: CornerPick): void {
  checkCornerCurves(m, p);
  const there = p.point === undefined ? [] : m.curves.filter((c) => endsOf(c).includes(resolvePoint(m, p.point!) ?? ""));
  refuseEndless(m, p.point === undefined ? [p.a ?? "", p.b ?? ""] : there.length === 2 ? there.filter(isEndless).map((c) => c.id) : [], "it has no corner to cut");
  weldCorner(m, p);
  meetLines(m, p);
}

/** Upstream fillet_corner: one corner rounded with radius `r`, a corner of two lines (filletCorner) or, failing that, of
 *  a line and an arc or two arcs (roundCorner); a whole circle and a line are first opened and met at their crossing
 *  (openCircleCorner). Returns the arc. */
export function filletAt(m: SketchModel, p: CornerPick, r: number): string {
  const opened = openCircleCorner(m, p);
  prepareCorner(m, p);
  let k: ReturnType<typeof cornerOf>;
  try {
    k = cornerOf(m, p);
  } catch (e) {
    const arc = roundCorner(m, p, r, opened ?? undefined);
    if (arc === null) throw e;
    return arc;
  }
  return filletCorner(m, k, r);
}

/** A whole circle openCircleCorner opened into an arc whose two ends lie at its crossing with the line. */
export interface OpenedCircle {
  readonly circle: string;
}

/** Whether end `e` of curve `id` is held by other geometry (upstream end_attached): the origin, another curve's point, a
 *  point tied by a Coincident to another curve's (NuoCAD ties curves drawn one after another so), a fixed or linked one. */
function endAttached(m: SketchModel, id: string, e: string): boolean {
  if (e === ORIGIN) return true;
  const groups = coincidentGroups(m), root = (x: string) => groups.get(x) ?? x;
  if (m.curves.some((c) => c.id !== id && curvePoints(c).some((x) => root(x) === root(e)))) return true;
  const q = pointById(m, e);
  return q.fixed || q.link !== undefined;
}

/**
 * Upstream open_circle_corner (cafbfa4851, f39ef9d5b1, 6e83f1dac2, f8c263a280): a corner given as `a` and `b`, a whole
 * circle and a line, is opened at their crossing. The crossing is the first along the line of those on both curves; the
 * circle becomes an arc (keeping its id, centre and radius) with both ends there, its pattern radius relation released
 * (the pattern goes, as a trim's would); the line meets it there, its end at the crossing, or cut there losing the piece
 * past the circle (the shorter one, or the one away from what holds the line, upstream choose_keep_first). Its corner end
 * is the arc's start when `at` (a spot on the circle) lies within the half turn anticlockwise from the crossing, or with
 * no `at`; else its end, so the round keeps the side `at` is on. Null for any other corner. Refused: a circle and an
 * arc, a line tangent to the circle, one that does not reach it; and (NuoCAD, until upstream's T-junction, #28556, is
 * ported) a line whose piece past the circle is held by other geometry, or whose length is held.
 */
export function openCircleCorner(m: SketchModel, p: CornerPick): OpenedCircle | null {
  if (p.point !== undefined) return null;
  const A = curveOf(m, p.a), B = curveOf(m, p.b);
  if (!A || !B || A.id === B.id) return null;
  const pair = ([[A, B], [B, A]] as const).find(([c, o]) => c.type === "circle" && (o.type === "line" || o.type === "arc"));
  if (!pair) return null;
  const [circle, other] = pair as unknown as [Extract<SketchCurve, { type: "circle" }>, SketchLine | SketchArc];
  if (other.type === "arc") throw new RangeError("not supported yet: filleting a circle and an arc; trim the circle first");
  const sc = shapeOf(m, circle) as Extract<Shape, { kind: "round" }>, sl = shapeOf(m, other);
  const foot = project(lineOrRound(sl), sc.c);
  if (Math.abs(dist(foot, sc.c) - sc.r) <= NEAR) throw new RangeError("the line is tangent to the circle: there is no corner to round");
  // The crossings of the carriers that lie on both curves; only one of those can be the corner.
  const hit = intersectionsWithin(sl, sc, NEAR).find((x) => onBounded(sc, x) !== null && onBounded(sl, x) !== null);
  if (!hit) throw new RangeError("the circle and the other curve do not meet: there is no corner to round");
  const ccw = p.at === undefined || (paramOf(sc, project(sc, p.at)) - paramOf(sc, hit) + 4 * Math.PI) % (2 * Math.PI) <= Math.PI;
  // The line's end at the crossing, or the end that moves there: the piece past it goes.
  const line = other;
  const t = paramOf(sl, hit);
  let corner = [line.start, line.end].find((e) => dist(pointById(m, e).pos, hit) <= NEAR);
  if (corner === undefined) {
    const [att0, att1] = [endAttached(m, line.id, line.start), endAttached(m, line.id, line.end)];
    const keepFirst = att0 && !att1 ? true : !att0 && att1 ? false : t >= 1 - t;
    const moving = keepFirst ? line.end : line.start;
    const heldOn = (k: SketchModel["constraints"][number]) => (k.kind.kind === "point_on_curve" || k.kind.kind === "point_along" || k.kind.kind === "midpoint") && k.kind.curve === line.id && k.kind.point !== moving && (paramOf(sl, pointById(m, k.kind.point).pos) < t) !== keepFirst;
    if (endAttached(m, line.id, moving) || m.constraints.some((k) => (!k.driven && constraintRefs(k.kind).points.includes(moving)) || heldOn(k))) {
      throw new RangeError(`${line.id} runs on past the circle to geometry that holds it: trim it at the circle first`);
    }
    const sized = m.constraints.some((k) => ((k.kind.kind === "length" || k.kind.kind === "midpoint" || k.kind.kind === "point_along") && k.kind.curve === line.id) || (k.kind.kind === "equal" && (k.kind.a === line.id || k.kind.b === line.id)));
    if (sized) throw new RangeError(`${line.id} runs on past the circle, and its length is held: cutting it there would change that`);
    pointById(m, moving).pos = [hit[0], hit[1]];
    corner = moving;
  }
  // Upstream release_pattern_radius: a pattern's radius relation holds circles only.
  const before = m.constraints.length;
  m.constraints = m.constraints.filter((k) => !(k.kind.kind === "pattern_radius" && (k.kind.a === circle.id || k.kind.b === circle.id)));
  if (m.constraints.length !== before) prunePatterns(m);
  const free = addPoint(m, hit).id;
  const [start, end] = ccw ? [corner, free] : [free, corner];
  m.curves = m.curves.map((c) => (c.id === circle.id ? ({ id: circle.id, type: "arc", center: circle.center, start, end, reversed: false, construction: circle.construction } satisfies SketchArc) : c));
  return { circle: circle.id };
}
