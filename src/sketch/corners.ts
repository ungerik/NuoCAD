// Corners sketch.fillet and the chamfers take beyond two lines ending at one point, as upstream's
// crates/engine/src/cmd/sketch_modify.rs takes them at 578451de: a corner drawn as two curves whose ends are held
// together by a coincident constraint becomes one point first (weld_corner, for arcs too); two lines that share no end
// are brought to where they meet (meet_lines); and a corner where a line meets an arc, or two arcs meet, is rounded by
// an arc tangent to both (round_corner).

import type { Vec2 } from "../kernel/types.js";
import { cornerOf, filletCorner, keepCorner, replaceCurve, weldPoint } from "./modify.js";
import { intersectionsWithin, onBounded, shapeOf, type Shape } from "./shape.js";
import { addArc, addConstraint, addPoint, coincidentGroups, constraintRefs, curveById, curvePoints, dist, endsOf, MODEL_RANGE_MM, ORIGIN, pointById, resolvePoint, type SketchCurve, type SketchModel } from "./model.js";

/** A corner as sketch.fillet and the chamfers take it: a point two curves end at, or the two curves. */
export interface CornerPick {
  readonly point?: string;
  readonly a?: string;
  readonly b?: string;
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
    const sized = m.constraints.some((k) => ((k.kind.kind === "length" || k.kind.kind === "midpoint") && k.kind.curve === l.id) || (k.kind.kind === "equal" && (k.kind.a === l.id || k.kind.b === l.id)));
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
export function roundCorner(m: SketchModel, p: CornerPick, r: number): string | null {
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
  weldCorner(m, p);
  meetLines(m, p);
}

/** Upstream fillet_corner: one corner rounded with radius `r`, a corner of two lines (filletCorner) or, failing that, of
 *  a line and an arc or two arcs (roundCorner). Returns the arc. */
export function filletAt(m: SketchModel, p: CornerPick, r: number): string {
  prepareCorner(m, p);
  let k: ReturnType<typeof cornerOf>;
  try {
    k = cornerOf(m, p);
  } catch (e) {
    const arc = roundCorner(m, p, r);
    if (arc === null) throw e;
    return arc;
  }
  return filletCorner(m, k, r);
}
