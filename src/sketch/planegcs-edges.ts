// The distances to a circle's or an arc's far edge (upstream #26202), and along x or y (082ddf5740, 3680647ea1), as
// planegcs constraints. Upstream's own solver takes each as one residual, a centre distance plus or minus the radii
// (solver.rs line_circle_gap, point_circle_gap, circle_circle_gap). planegcs has no sum primitive, so each is written
// as two parts: the centres' separation measured into a helper parameter (a p2l_distance or a p2p_distance whose
// distance is the radius of a helper circle, as pointCirclePrims's ring holds a radius), then the separation and the
// radii summed with ±1 by a chain of planegcs `difference` constraints, whose operands may be parameters or constants.
// A helper circle is only a parameter: it sits on the curve's centre, and nothing reads it back.

import { centerOf, circleEdgeGapSlopes, curveById, dist, pointById, radiusOf, type LinearAxis, type SketchConstraint, type SketchModel, type TwoCircles } from "./model.js";

type Primitive = Record<string, unknown> & { id: string; type: string };
type Param = { readonly o_id: string; readonly prop: string };
/** One term of a sum: a parameter, its sign, and its value now (to start the helpers where the sum stands). */
interface Term {
  readonly param: Param;
  readonly sign: 1 | -1;
  readonly now: number;
}

const radius = (id: string): Param => ({ o_id: id, prop: "radius" });

/**
 * Σ sign·param = `value` as planegcs `difference` constraints (param2 − param1 = difference): the running sum is a helper
 * circle's radius (`<tag>#s<n>`, centred on `anchor`) for each term past the first but the last, so n terms take n − 1
 * equations and n − 2 helpers, one freedom taken in all. The terms are put with a positive one first.
 */
function sumPrims(tag: string, anchor: string, terms: readonly Term[], value: number, driving: boolean): Primitive[] {
  let ts = [...terms], v = value;
  if (!ts.some((t) => t.sign === 1)) (ts = ts.map((t) => ({ ...t, sign: (-t.sign) as 1 | -1 }))), (v = -v);
  ts.sort((a, b) => b.sign - a.sign);
  const out: Primitive[] = [];
  let sum: Param = ts[0]!.param, now = ts[0]!.now;
  for (let i = 1; i < ts.length; i++) {
    const t = ts[i]!, id = `${tag}#${i}`;
    if (i === ts.length - 1) {
      // The last term closes the sum on the value: value − sum = t, or sum − t = value.
      out.push(t.sign === 1
        ? { id, type: "difference", param1: sum, param2: v, difference: t.param, driving }
        : { id, type: "difference", param1: t.param, param2: sum, difference: v, driving });
      break;
    }
    const h = `${tag}#s${i}`;
    now += t.sign * t.now;
    out.push({ id: h, type: "circle", c_id: anchor, radius: now });
    // h − sum = t, or sum − t = h.
    out.push(t.sign === 1
      ? { id, type: "difference", param1: sum, param2: radius(h), difference: t.param, driving }
      : { id, type: "difference", param1: t.param, param2: sum, difference: radius(h), driving });
    sum = radius(h);
  }
  return out;
}

/** The centre of a circle or arc, and its radius parameter as planegcs reads it. */
function round(m: SketchModel, id: string): { center: string; r: Param; now: number } {
  const c = curveById(m, id);
  if (c.type !== "circle" && c.type !== "arc") throw new RangeError(`${id} is not a circle or an arc`);
  return { center: c.center, r: radius(id), now: radiusOf(m, c) };
}

/**
 * How far apart points `p` and `q` are, held in a helper circle's radius (`<tag>#d`, on `p`): the distance between them,
 * or along `axis` x or y their offset along it, signed by the side `q` lies on now (upstream's solver reads its size and
 * opens points level along it the same way: `q` toward +x or +y).
 */
function separation(m: SketchModel, tag: string, p: string, q: string, axis: LinearAxis | undefined, driving: boolean): { prims: Primitive[]; term: Term } {
  const d = `${tag}#d`, pp = pointById(m, p).pos, qq = pointById(m, q).pos;
  if (!axis) {
    const now = dist(pp, qq);
    return { prims: [{ id: d, type: "circle", c_id: p, radius: now }, { id: `${tag}#m`, type: "p2p_distance", p1_id: p, p2_id: q, distance: radius(d), driving }], term: { param: radius(d), sign: 1, now } };
  }
  const i = axis === "horizontal" ? 0 : 1, prop = axis === "horizontal" ? "x" : "y", off = qq[i]! - pp[i]!;
  const [from, to] = off < 0 ? [q, p] : [p, q];
  return {
    prims: [{ id: d, type: "circle", c_id: p, radius: Math.abs(off) }, { id: `${tag}#m`, type: "difference", param1: { o_id: from, prop }, param2: { o_id: to, prop }, difference: radius(d), driving }],
    term: { param: radius(d), sign: 1, now: Math.abs(off) },
  };
}

/** The signs of the separation and the two radii in a distance between circles as `circles` measures it (upstream
 *  TwoCircles::gap); nested reads |ra − rb| with the order the radii have now. */
function circleSigns(circles: TwoCircles | undefined, ra: number, rb: number): [1 | -1, 1 | -1, 1 | -1] {
  switch (circles) {
    case "crossing": return [-1, 1, 1];
    case "nested": return ra >= rb ? [-1, 1, -1] : [-1, -1, 1];
    case "overall": return [1, 1, 1];
    case "far_a": return [1, 1, -1];
    case "far_b": return [1, -1, 1];
    default: return [1, -1, -1];
  }
}

/**
 * The planegcs constraints of a distance to a circle's edge that is a sum: a far edge, or one along x or y; null for the
 * ones planegcs states directly (c2ldistance, c2cdistance, pointCirclePrims's ring).
 */
export function edgeSumPrims(m: SketchModel, c: SketchConstraint, driving: boolean): Primitive[] | null {
  const k = c.kind;
  if (k.kind === "line_circle_distance" && k.far) {
    // |distance from the centre to the line| + r = value.
    const o = round(m, k.b), d = `${c.id}#d`, l = curveById(m, k.a);
    if (l.type !== "line") throw new RangeError(`${k.a} is not a line`);
    const [a, b] = [pointById(m, l.start).pos, pointById(m, l.end).pos], q = centerOf(m, curveById(m, k.b));
    const now = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / dist(a, b);
    return [
      { id: d, type: "circle", c_id: o.center, radius: now },
      { id: `${c.id}#m`, type: "p2l_distance", p_id: o.center, l_id: k.a, distance: radius(d), driving },
      ...sumPrims(c.id, o.center, [{ param: radius(d), sign: 1, now }, { param: o.r, sign: 1, now: o.now }], k.value, driving),
    ];
  }
  if (k.kind === "point_circle_distance" && (k.far || k.axis)) {
    // ±(how far the point lies from the centre) ± r = value (upstream circle_edge_gap).
    const o = round(m, k.curve), sep = separation(m, c.id, o.center, k.point, k.axis, driving);
    const [byApart, byRadius] = circleEdgeGapSlopes(k.inside === true, k.far === true);
    return [...sep.prims, ...sumPrims(c.id, o.center, [{ ...sep.term, sign: byApart }, { param: o.r, sign: byRadius, now: o.now }], k.value, driving)];
  }
  if (k.kind === "circle_distance" && (k.axis || k.circles === "overall" || k.circles === "far_a" || k.circles === "far_b")) {
    const a = round(m, k.a), b = round(m, k.b), sep = separation(m, c.id, a.center, b.center, k.axis, driving);
    const [sd, sa, sb] = circleSigns(k.circles, a.now, b.now);
    return [...sep.prims, ...sumPrims(c.id, a.center, [{ ...sep.term, sign: sd }, { param: a.r, sign: sa, now: a.now }, { param: b.r, sign: sb, now: b.now }], k.value, driving)];
  }
  return null;
}
