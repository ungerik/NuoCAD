// sketch.dimension to the edge of a circle or arc, and an arc's length (upstream crates/engine/src/cmd/sketch.rs
// dimension_result at 578451de, #4064, #1803, #754, #7464): a line and a circle or arc measure from the line to the edge,
// a point and a circle or arc from the point to the edge, two circles or arcs between their edges (the centre-to-centre
// distance for a slot's two caps), an arc and one of its own end points the arc's length. Each records how the
// entities lie as it lands (the point inside, the line cutting, the circles crossing or nested), so the solve keeps it.

import { centerOf, circlesGap, coincidentGroups, curveById, lineEnds, pointById, radiusOf, type DimensionKind, type SketchCurve, type SketchModel, type TwoCircles } from "./model.js";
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
 * null for pairs this does not take (the caller's other rules decide those). `far` names the circles or arcs measured to
 * their far edge, the side that faces away from the other entity (#26202); `farTaken` is set when the dimension made
 * goes to one (the caller refuses a `far` nothing took).
 */
export function edgeDimension(m: SketchModel, e0: Ent, e1: Ent | null, ty: string, far: ReadonlySet<string> = new Set(), taken?: { farTaken: boolean }): DimensionKind | null {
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
    // To the far edge, the side that faces away from the line (#26202), whether the line cuts the circle or not.
    if (far.has(c.id)) {
      if (taken) taken.farTaken = true;
      return { kind: "line_circle_distance", a: l.id, b: c.id, value: off + r, far: true };
    }
    return { kind: "line_circle_distance", a: l.id, b: c.id, value: Math.abs(off - r), ...(off < r ? { inside: true } : {}) };
  }
  if (!round(ca)) return null;
  if (ca.id === cb.id) throw new RangeError("pick two different circles or arcs");
  const l = dist(centerOf(m, ca), centerOf(m, cb));
  const ra = radius(m, ca), rb = radius(m, cb);
  const farA = far.has(ca.id), farB = far.has(cb.id);
  if (taken) taken.farTaken = farA || farB;
  // One inside the other, a far edge measures nothing their gap does not (#26202).
  if ((farA || farB) && l + Math.min(ra, rb) <= Math.max(ra, rb)) throw new RangeError("`far` needs two circles or arcs that do not lie one inside the other");
  const caps = (ty === "auto" || ty === "distance") && slotCaps(m, ca, cb);
  // A slot's two caps both to their outer edges: the slot's overall length (upstream SlotOverallLength, the centre
  // distance plus both radii, which NuoCAD holds as the two circles' overall extent).
  if (caps && farA && farB) return { kind: "circle_distance", a: ca.id, b: cb.id, value: l + ra + rb, circles: "overall" };
  // A slot's two caps: the centre-to-centre distance, the slot's length (#7464).
  if (caps && !farA && !farB) return { kind: "distance", a: (ca as { center: string }).center, b: (cb as { center: string }).center, value: l };
  const circles: TwoCircles | undefined = farA && farB ? "overall" : farA ? "far_a" : farB ? "far_b" : l >= ra + rb ? undefined : l <= Math.abs(ra - rb) ? "nested" : "crossing";
  return { kind: "circle_distance", a: ca.id, b: cb.id, value: Math.max(circlesGap(circles, l, ra, rb), 0), ...(circles ? { circles } : {}) };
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
