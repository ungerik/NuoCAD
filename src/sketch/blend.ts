// A curve blended between the ends of two others (upstream crates/engine/src/cmd/sketch_create.rs blend_curve and
// solidcore's cad-geom hermite.rs): what the curve it leaves does at its end, as derivatives of its exact end piece, and the
// one Bézier curve that starts and ends alike.

import type { Vec2 } from "../kernel/types.js";
import { bezierDerivative, rationalDerivatives } from "./arcWalk.js";
import { arcAngles, curveEnds, lineEnds, radiusOf, type SketchCurve, type SketchModel } from "./model.js";
import { splineCourse } from "./spline.js";

/** The continuity a blend may have: the number of derivatives it shares with each curve. */
export const BLEND_ORDERS = { g1: 1, g2: 2, g3: 3, g4: 4 } as const;
export type Continuity = keyof typeof BLEND_ORDERS;

/** Derivatives 1 to `order` of curve `c`'s exact end piece at the curve's end point `p`, in the piece's own parameter (0 to
 *  1 along its stored direction), and whether that end is the piece's last. */
function endDerivatives(m: SketchModel, c: SketchCurve, p: string, order: number): { d: Vec2[]; atEnd: boolean } | null {
  const ends = curveEnds(c);
  if (!ends || !ends.includes(p)) return null;
  const atEnd = ends[1] === p && ends[0] !== p;
  const zero = (): Vec2 => [0, 0];
  const d = Array.from({ length: order }, zero);
  if (c.type === "line") {
    const [a, b] = lineEnds(m, c);
    d[0] = [b[0] - a[0], b[1] - a[1]];
  } else if (c.type === "arc") {
    const r = radiusOf(m, c), [from, to] = arcAngles(m, c), sweep = to - from, t = atEnd ? to : from;
    // Each derivative turns the radius a quarter further and grows by the sweep.
    for (let j = 1; j <= order; j++) d[j - 1] = [r * sweep ** j * Math.cos(t + (j * Math.PI) / 2), r * sweep ** j * Math.sin(t + (j * Math.PI) / 2)];
  } else if (c.type === "spline") {
    const { pieces, weights } = splineCourse(m, c), k = atEnd ? pieces.length - 1 : 0, w = weights?.[k];
    let q: Vec2[] | undefined = pieces[k];
    if (q && w) return { d: rationalDerivatives(q, w, atEnd ? 1 : 0, order).slice(1), atEnd };
    for (let j = 1; j <= order && q && q.length > 1; j++) {
      q = bezierDerivative(q);
      d[j - 1] = (atEnd ? q.at(-1) : q[0])!;
    }
  } else return null;
  return { d, atEnd };
}

/** The derivatives the blend has where it leaves curve `c` at `p` (`leaving`), or runs into it there: the curve's own, read
 *  in the blend's direction. */
function joinedDerivatives(m: SketchModel, c: SketchCurve, p: string, order: number, leaving: boolean): Vec2[] | null {
  const e = endDerivatives(m, c, p, order);
  if (!e) return null;
  return e.atEnd === leaving ? e.d : e.d.map((v, i): Vec2 => (i % 2 === 0 ? [-v[0], -v[1]] : v));
}

const choose = (n: number, k: number): number => {
  let v = 1;
  for (let i = 1; i <= k; i++) v = (v * (n - k + i)) / i;
  return v;
};

/** The control points next to a Bézier curve's end at `p`, `p` first, that give it derivatives `d` there (degree `n`). */
function controlsFrom(p: Vec2, d: readonly Vec2[], n: number): Vec2[] {
  // Δ^j P0 = d_j (n − j)! / n!, and P_i is the sum of its binomials.
  const delta: Vec2[] = [p];
  let scale = 1;
  d.forEach((v, j) => {
    scale /= n - j;
    delta.push([v[0] * scale, v[1] * scale]);
  });
  return delta.map((_, i) => delta.slice(0, i + 1).reduce((s, v, j): Vec2 => [s[0] + choose(i, j) * v[0], s[1] + choose(i, j) * v[1]], [0, 0] as Vec2));
}

/** The control points of the one Bézier curve of degree 2·order + 1 from `pa` to `pb` whose derivatives 1 to `order` are
 *  those of curve `a` at its end `ea` and of curve `b` at its end `eb`; null where either has no such end. */
export function blendControls(m: SketchModel, a: { curve: SketchCurve; end: string; at: Vec2 }, b: { curve: SketchCurve; end: string; at: Vec2 }, order: number): Vec2[] | null {
  const da = joinedDerivatives(m, a.curve, a.end, order, true), db = joinedDerivatives(m, b.curve, b.end, order, false);
  if (!da || !db) return null;
  const n = 2 * order + 1;
  const into = controlsFrom(b.at, db.map((v, i): Vec2 => (i % 2 === 0 ? [-v[0], -v[1]] : v)), n);
  return [...controlsFrom(a.at, da, n), ...into.reverse()];
}
