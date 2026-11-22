// sketch.dimension to the edge of a circle or arc, and an arc's length (upstream crates/engine/src/cmd/sketch.rs
// dimension_result at 578451de, #4064, #1803, #754, #7464): a line and a circle or arc measure from the line to the edge,
// a point and a circle or arc from the point to the edge, two circles or arcs between their edges (the centre-to-centre
// distance for a slot's two caps), an arc and one of its own end points the arc's length. Each records how the
// entities lie as it lands (the point inside, the line cutting, the circles crossing or nested), so the solve keeps it.

import { centerOf, coincidentGroups, curveById, lineEnds, pointById, radiusOf, type DimensionKind, type SketchCurve, type SketchModel } from "./model.js";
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

/**
 * The dimension a pair (or an arc with `arc_length`) makes to a circle's edge or along an arc, as the entities lie now;
 * null for pairs this does not take (the caller's other rules decide those).
 */
export function edgeDimension(m: SketchModel, e0: Ent, e1: Ent | null, ty: string): DimensionKind | null {
  if (!e1) {
    if (ty !== "arc_length" || !("curve" in e0)) return null;
    const c = curveById(m, e0.curve);
    return { kind: "arc_length", curve: c.id, value: arcLength(m, c) };
  }
  const point = "point" in e0 ? e0.point : "point" in e1 ? e1.point : null;
  const curves = [e0, e1].flatMap((e) => ("curve" in e ? [curveById(m, e.curve)] : []));
  // An arc and one of its own end points: its length (#754).
  // Upstream's arms for an arc's end and for circle and arc edges take no type: they measure the same whatever it is.
  if (point && curves.length === 1 && arcEnd(m, curves[0]!, point)) {
    return { kind: "arc_length", curve: curves[0]!.id, value: arcLength(m, curves[0]!) };
  }
  const lone = curves.length === 1 ? curves[0]! : null;
  if (point && lone && (lone.type === "circle" || lone.type === "arc")) {
    const c = lone;
    if (c.center === point) throw new RangeError("that point is the circle's own centre: dimension its radius or diameter instead");
    const d = dist(pointById(m, point).pos, centerOf(m, c)), r = radius(m, c);
    return { kind: "point_circle_distance", point, curve: c.id, value: Math.abs(d - r), ...(d < r ? { inside: true } : {}) };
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
    return { kind: "line_circle_distance", a: l.id, b: c.id, value: Math.abs(off - r), ...(off < r ? { inside: true } : {}) };
  }
  if (!round(ca)) return null;
  if (ca.id === cb.id) throw new RangeError("pick two different circles or arcs");
  const l = dist(centerOf(m, ca), centerOf(m, cb));
  // A slot's two caps: the centre-to-centre distance, the slot's length (#7464).
  if ((ty === "auto" || ty === "distance") && slotCaps(m, ca, cb)) return { kind: "distance", a: (ca as { center: string }).center, b: (cb as { center: string }).center, value: l };
  const ra = radius(m, ca), rb = radius(m, cb);
  const circles = l >= ra + rb ? undefined : l <= Math.abs(ra - rb) ? "nested" : "crossing";
  const gap = circles === "crossing" ? ra + rb - l : circles === "nested" ? Math.abs(ra - rb) - l : l - ra - rb;
  return { kind: "circle_distance", a: ca.id, b: cb.id, value: Math.max(gap, 0), ...(circles ? { circles } : {}) };
}
