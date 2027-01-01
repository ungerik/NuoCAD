// Circles that touch two curves with a given radius, or three curves (upstream sketch.circle.two_tangent and .three_tangent,
// crates/engine/src/cmd/sketch_create.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd; MIT OR Apache-2.0, taken under MIT, see
// NOTICE and ATTRIBUTION.md).
//
// Upstream lets its solver find one circle from a place near it. Here every circle that fits is worked out first (the problem
// of Apollonius, each curve touched from either side), in an order that depends on the curves alone, so that a choice by number
// or by place stays the same choice, and the constraints only have to hold what is already right.

import type { Vec2 } from "../kernel/types.js";
import { apart as dist } from "./curves.js";
import { addCircle, addConstraint, arcAngles, centerOf, curveById, lineEnds, MODEL_RANGE_MM, radiusOf, type SketchModel } from "./model.js";

/** A circle that touches the curves asked for. */
export interface TouchingCircle {
  readonly center: Vec2;
  readonly radius: number;
  /** Whether every place it touches is on the drawn part of its curve, not on where a line or an arc would run on. */
  readonly on_curves: boolean;
}

/** A line as `n · p = d` with `n` of length 1, or a circle, both seen from a place among the curves: far from the sketch's
 *  origin the squares of their places would leave no digits for how they lie to each other. */
type Support = { readonly id: string; readonly n: Vec2; readonly d: number } | { readonly id: string; readonly c: Vec2; readonly r: number };

const seen = (o: Vec2, p: Vec2): Vec2 => [p[0] - o[0], p[1] - o[1]];

function supportOf(m: SketchModel, id: string, o: Vec2): Support {
  const c = curveById(m, id);
  if (c.type === "line") {
    const [a, b] = lineEnds(m, c), l = dist(a, b);
    if (!(l > 1e-9)) throw new RangeError(`\`${id}\` has no length`);
    const n: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
    return { id, n, d: n[0] * (a[0] - o[0]) + n[1] * (a[1] - o[1]) };
  }
  if (c.type !== "circle" && c.type !== "arc") throw new RangeError(`\`${id}\` is ${c.type === "ellipse" ? "an ellipse" : "a spline"}: a tangent circle touches lines, circles and arcs`);
  const r = radiusOf(m, c);
  if (!(r > 1e-9)) throw new RangeError(`\`${id}\` has no size`);
  return { id, c: seen(o, centerOf(m, c)), r };
}

const SIDES = [1, -1] as const;

/** One linear equation `a·x + b·y + c·r = e` in the centre and the radius. */
type Linear = readonly [number, number, number, number];

/** The circles that touch `on` with each curve's side in `sides`: for a line which side of it the centre is on, for a circle
 *  whether the two are apart (+1) or one is in the other (−1). `radius`: its radius, where that is given. */
function touching(on: readonly Support[], sides: readonly number[], radius: number | undefined): [Vec2, number][] {
  // A circle's equation less the first one's is linear; the first one's stays and is met last.
  const rounds = on.flatMap((s, i) => ("c" in s ? [{ ...s, side: sides[i]! }] : [])), first = rounds[0];
  const linear: Linear[] = on.flatMap((s, i) => ("n" in s ? [[s.n[0], s.n[1], -sides[i]!, s.d] as const] : []));
  const k = (o: (typeof rounds)[number]) => o.c[0] ** 2 + o.c[1] ** 2 - o.r ** 2;
  for (const o of rounds.slice(1)) linear.push([2 * (o.c[0] - first!.c[0]), 2 * (o.c[1] - first!.c[1]), 2 * (o.side * o.r - first!.side * first!.r), k(o) - k(first!)]);
  if (radius !== undefined) linear.push([0, 0, 1, radius]);
  const size = (v: readonly number[]) => Math.sqrt(v[0]! ** 2 + v[1]! ** 2 + v[2]! ** 2);
  const cross = (u: Linear, v: Linear): [number, number, number] => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  if (linear.length < 2) return [];
  if (!first) {
    const [u, v, w] = linear as [Linear, Linear, Linear], vw = cross(v, w), det = u[0] * vw[0] + u[1] * vw[1] + u[2] * vw[2];
    if (Math.abs(det) < 1e-10 * size(u) * size(v) * size(w)) return [];
    const wu = cross(w, u), uv = cross(u, v), x = [0, 1, 2].map((i) => (u[3] * vw[i]! + v[3] * wu[i]! + w[3] * uv[i]!) / det);
    return [[[x[0]!, x[1]!], x[2]!]];
  }
  const [u, v] = linear as [Linear, Linear], along = cross(u, v), l2 = along[0] ** 2 + along[1] ** 2 + along[2] ** 2;
  if (Math.sqrt(l2) < 1e-10 * size(u) * size(v)) return [];
  // Where both hold is a line in (x, y, r): its point nearest 0, and its direction.
  const va = cross([v[0], v[1], v[2], 0], [...along, 0] as unknown as Linear), au = cross([...along, 0] as unknown as Linear, [u[0], u[1], u[2], 0]);
  const p = [0, 1, 2].map((i) => (u[3] * va[i]! + v[3] * au[i]!) / l2), t = along.map((x) => x / Math.sqrt(l2));
  const rel = [p[0]! - first.c[0], p[1]! - first.c[1], first.r + first.side * p[2]!], dir = [t[0]!, t[1]!, first.side * t[2]!];
  const a = dir[0]! ** 2 + dir[1]! ** 2 - dir[2]! ** 2, b = rel[0]! * dir[0]! + rel[1]! * dir[1]! - rel[2]! * dir[2]!, c = rel[0]! ** 2 + rel[1]! ** 2 - rel[2]! ** 2;
  const at = (s: number): [Vec2, number] => [[p[0]! + t[0]! * s, p[1]! + t[1]! * s], p[2]! + t[2]! * s];
  if (Math.abs(a) < 1e-12) return Math.abs(b) < 1e-12 ? [] : [at(-c / (2 * b))];
  const scale = Math.max(b * b, Math.abs(a * c)), disc = b * b - a * c;
  if (disc < -1e-12 * scale) return [];
  const root = Math.sqrt(Math.max(disc, 0));
  return root <= 1e-9 * Math.sqrt(scale) ? [at(-b / a)] : [at((-b - root) / a), at((-b + root) / a)];
}

/** Where a circle touches a support. */
function contact(s: Support, center: Vec2): Vec2 {
  if ("n" in s) {
    const h = s.n[0] * center[0] + s.n[1] * center[1] - s.d;
    return [center[0] - s.n[0] * h, center[1] - s.n[1] * h];
  }
  return [s.c[0], s.c[1]];
}

/** Whether the place a circle touches `s` at is on the curve as drawn, its ends included. */
function onDrawn(m: SketchModel, s: Support, center: Vec2, radius: number, o: Vec2): boolean {
  const c = curveById(m, s.id);
  if (c.type === "line") {
    if (c.lineType === "infinite") return true;
    const [a, b] = lineEnds(m, c).map((e) => seen(o, e)) as [Vec2, Vec2], q = contact(s, center), l = dist(a, b), t = ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / l;
    return t >= -1e-6 && t <= l + 1e-6;
  }
  if (c.type !== "arc" || !("c" in s)) return true;
  // From its centre towards the circle's, or away from it where it lies within that circle.
  const away = dist(s.c, center) < radius && s.r < radius ? -1 : 1, turn = 2 * Math.PI, [from, to] = arcAngles(m, c);
  const angle = Math.atan2(away * (center[1] - s.c[1]), away * (center[0] - s.c[0])), span = (((angle - from) % turn) + turn) % turn;
  return span <= to - from + 1e-8 || span > turn - 1e-8;
}

/** Every circle that touches `ids`: two curves with `radius`, or three. Those that touch the curves where they are drawn come
 *  first. */
export function touchingCircles(m: SketchModel, ids: readonly string[], radius?: number): TouchingCircle[] {
  if (new Set(ids).size !== ids.length) throw new RangeError("choose different curves");
  const near = curveById(m, ids[0]!), o = near.type === "line" ? lineEnds(m, near)[0] : near.type === "spline" ? ([0, 0] as Vec2) : centerOf(m, near);
  const on = ids.map((id) => supportOf(m, id, o)), out: TouchingCircle[] = [];
  const reach = Math.max(1, ...on.map((s) => ("c" in s ? s.r : 0)));
  for (let k = 0; k < 2 ** on.length; k++) {
    for (const [center, r] of touching(on, on.map((_, i) => SIDES[(k >> i) & 1]!), radius)) {
      if (!(r > 1e-9 && r <= MODEL_RANGE_MM) || !center.every((v, i) => Number.isFinite(v) && Math.abs(v + o[i]!) <= MODEL_RANGE_MM)) continue;
      const tol = 1e-7 * Math.max(reach, r);
      const meets = on.every((s) => {
        if ("n" in s) return Math.abs(Math.abs(s.n[0] * center[0] + s.n[1] * center[1] - s.d) - r) < tol;
        const d = dist(s.c, center);
        // One centre for both is one circle on the other, not a touch.
        return d > tol && Math.min(Math.abs(d - s.r - r), Math.abs(d - Math.abs(s.r - r))) < tol;
      });
      if (!meets || out.some((x) => dist(x.center, center) < 10 * tol && Math.abs(x.radius - r) < 10 * tol)) continue;
      out.push({ center, radius: r, on_curves: on.every((s) => onDrawn(m, s, center, r, o)) });
    }
  }
  const placed = out.map((x) => ({ ...x, center: [x.center[0] + o[0], x.center[1] + o[1]] as Vec2 }));
  return [...placed.filter((x) => x.on_curves), ...placed.filter((x) => !x.on_curves)];
}

const shown = (v: number) => String(Number(v.toFixed(3)));

/** Draws the circle that `solution` or `near` picks, held tangent to the curves, and with its radius as a dimension where it is
 *  given. With neither, one that fits alone is drawn, and of several none. */
export function drawTouchingCircle(m: SketchModel, p: { readonly curves: readonly string[]; readonly radius?: number; readonly near?: Vec2; readonly solution?: number }): { curve: string; solution: number; solutions: TouchingCircle[] } {
  const all = touchingCircles(m, p.curves, p.radius);
  if (!all.length) throw new RangeError(p.radius === undefined ? "no circle touches all three curves" : `no circle of radius ${shown(p.radius)} touches both curves`);
  const list = all.map((s, i) => `${i}: centre ${shown(s.center[0])},${shown(s.center[1])} radius ${shown(s.radius)}${s.on_curves ? "" : " (touches where a curve would run on)"}`).join("; ");
  let pick = 0;
  if (p.solution !== undefined) {
    if (p.solution >= all.length) throw new RangeError(`\`solution\` is outside the circles that fit: ${list}`);
    pick = p.solution;
  } else if (p.near !== undefined) {
    // Nearest by its line, as a click by the circle would say, its centre deciding between two that pass equally near.
    const far = (s: TouchingCircle) => Math.min(dist(s.center, p.near!), Math.abs(dist(s.center, p.near!) - s.radius));
    pick = all.reduce((best, s, i) => (far(s) < far(all[best]!) - 1e-9 ? i : best), 0);
  } else if (all.length > 1) throw new RangeError(`${all.length} circles fit: pick one with \`solution\` or \`near\`: ${list}`);
  const s = all[pick]!, c = addCircle(m, { pos: s.center }, s.radius);
  for (const id of p.curves) addConstraint(m, { kind: "tangent", a: id, b: c.id });
  if (p.radius !== undefined) addConstraint(m, { kind: "radius", curve: c.id, value: p.radius });
  return { curve: c.id, solution: pick, solutions: all };
}
