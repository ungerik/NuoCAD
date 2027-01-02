// How curves in space bend: the tightest place of one, and how two that meet end to end go on into each other
// (inspect.minimum_radius; upstream crates/engine/src/cmd/sketch_inspect.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd,
// MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).

import { bezierJet, bezierPoint } from "../geom/bezier.js";
import { add, cross, dist3, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import { pieceEnd, piecePoint, pieceStart, pieceTangent } from "../kernel/spacePath.js";
import type { SpacePiece, Vec3 } from "../kernel/types.js";

/** Two ends this near are one place, as they are for a sweep's path (mm). */
const MEET = 1e-3;
/** How finely a free curve is searched for its tightest place, and how often the search halves its step there. */
const ALONG = 200, HALVINGS = 40;
/** A bend below this (1/mm) is none. */
const STRAIGHT = 1e-9;

export interface Tight { readonly radius: number; readonly at: Vec3 }

/** The curvature vector of a piece at `t`: toward the centre it bends about, 1 over the radius long. */
export function bendAt(p: SpacePiece, t: number): Vec3 {
  if (p.kind === "line") return [0, 0, 0];
  if (p.kind === "arc") return scale(sub(p.center, piecePoint(p, t)), 1 / (p.radius * p.radius));
  const { first, second } = bezierJet(p.points, p.weights, t), speed = len3(first);
  // Where two control points lie on each other the curve has no speed, and so no bend to tell, as in tightestOn.
  if (!(speed > 0)) return [0, 0, 0];
  const square = sub(second, scale(first, dot(second, first) / (speed * speed)));
  return scale(square, 1 / (speed * speed));
}

/** The smallest radius along `pieces` and where it is; null where none of them bends. */
export function tightestOn(pieces: readonly SpacePiece[]): Tight | null {
  let best: { bend: number; at: Vec3 } | null = null;
  const offer = (bend: number, at: Vec3) => { if (bend > Math.max(STRAIGHT, best?.bend ?? 0)) best = { bend, at }; };
  for (const p of pieces) {
    if (p.kind === "line") continue;
    if (p.kind === "arc") { offer(1 / p.radius, piecePoint(p, 0.5)); continue; }
    const bend = (t: number) => { const { first, second } = bezierJet(p.points, p.weights, t), v = len3(first); return v > 0 ? len3(cross(first, second)) / v ** 3 : 0; };
    let top = 0, most = -1;
    for (let k = 0; k <= ALONG; k++) { const b = bend(k / ALONG); if (b > most) [most, top] = [b, k / ALONG]; }
    for (let k = 0, step = 1 / ALONG; k < HALVINGS; k++) {
      step /= 2;
      for (const t of [top - step, top + step]) { const b = t >= 0 && t <= 1 ? bend(t) : 0; if (b > most) [most, top] = [b, t]; }
    }
    offer(most, bezierPoint(p.points, p.weights, top));
  }
  const found = best as { bend: number; at: Vec3 } | null;
  return found && { radius: 1 / found.bend, at: found.at };
}

/** An open end of a curve: where it is, which way the curve would run on past it, and how it bends there. */
export interface CurveEnd { readonly at: Vec3; readonly out: Vec3; readonly bend: Vec3 }

/** The two ends of `pieces`, which follow each other; none of a closed curve. */
export function endsOf(pieces: readonly SpacePiece[]): CurveEnd[] {
  const first = pieces[0], last = pieces.at(-1);
  if (!first || !last) return [];
  const [from, to] = [pieceStart(first), pieceEnd(last)];
  if (dist3(from, to) <= 1e-6) return [];
  return [
    { at: from, out: scale(unit3(pieceTangent(first, 0)), -1), bend: bendAt(first, 0) },
    { at: to, out: unit3(pieceTangent(last, 1)), bend: bendAt(last, 1) },
  ];
}

/** Where the curves of ends `a` and `b` meet: how far the second turns from the first running on, in degrees, and the
 *  difference of how they bend there. */
export function joinsOf(a: readonly CurveEnd[], b: readonly CurveEnd[]): { at: Vec3; angle_deg: number; curvature_jump_per_mm: number }[] {
  return a.flatMap((x) => b.filter((y) => dist3(x.at, y.at) <= MEET).map((y) => {
    const on = scale(y.out, -1);
    return { at: add(x.at, [0, 0, 0]), angle_deg: (Math.atan2(len3(cross(x.out, on)), dot(x.out, on)) * 180) / Math.PI, curvature_jump_per_mm: len3(sub(x.bend, y.bend)) };
  }));
}
