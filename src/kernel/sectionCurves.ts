// The curves of a closed section as B-splines, and as a polygon. The kernel module has a copy in Rust
// (kernel/geom/src/helix.rs), whose walls of a coil are the tensor product of these curves and one of the screw motion.
//
// TypeScript uses them for what it says of a sweep before the kernel is asked: how many walls it has
// (src/ops/replay.ts), and how far its section reaches from the path (twist.ts).

import type { Vec2 } from "../geom/types.js";
import type { ProfileLoop } from "./types.js";

const TAU = 2 * Math.PI;

/** One curve of a section as a B-spline, clamped at both ends. */
export interface SectionCurve {
  readonly curveId: string;
  readonly poles: readonly Vec2[];
  readonly weights?: readonly number[];
  readonly knots: readonly number[];
  readonly mults: readonly number[];
  readonly degree: number;
}

/** A section's curves as B-splines: a line, an arc or a circle exactly (rational quadratics), a Bézier curve piece by
 *  piece. */
export function sectionCurves(loop: ProfileLoop): SectionCurve[] {
  const clamped = (degree: number, spans: number, join: number) => ({
    knots: Array.from({ length: spans + 1 }, (_, i) => i),
    mults: Array.from({ length: spans + 1 }, (_, i) => (i === 0 || i === spans ? degree + 1 : join)),
    degree,
  });
  const arc = (curveId: string, c: Vec2, r: number, from: number, sweep: number): SectionCurve => {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), half = sweep / n / 2;
    const poles: Vec2[] = [], weights: number[] = [];
    for (let i = 0; i <= 2 * n; i++) {
      const a = from + i * half, mid = i % 2 === 1, l = mid ? r / Math.cos(half) : r;
      poles.push([c[0] + l * Math.cos(a), c[1] + l * Math.sin(a)]);
      weights.push(mid ? Math.cos(half) : 1);
    }
    return { curveId, poles, weights, ...clamped(2, n, 2) };
  };
  return loop.segments.flatMap((s): SectionCurve[] => {
    if (s.kind === "line") return [{ curveId: s.curveId, poles: [s.from, s.to], ...clamped(1, 1, 1) }];
    if (s.kind === "circle") return [arc(s.curveId, s.center, s.r, 0, TAU)];
    if (s.kind === "arc") {
      const a = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]), b = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
      const turn = (((s.ccw ? b - a : a - b) % TAU) + TAU) % TAU;
      const made = arc(s.curveId, s.center, Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]), a, s.ccw ? turn : -turn);
      return [{ ...made, poles: [s.from, ...made.poles.slice(1, -1), s.to] }];
    }
    return s.pieces.map((p, k) => ({ curveId: s.curveId, poles: p, ...(s.weights ? { weights: s.weights[k]! } : {}), ...clamped(p.length - 1, 1, 1) }));
  });
}

/** Points along a section curve, its start first and its end left out. */
function sampled(c: SectionCurve, perSpan: number): Vec2[] {
  if (c.degree === 1) return [c.poles[0]!];
  const out: Vec2[] = [];
  for (let span = 0; span + 1 < c.knots.length; span++) {
    const at = span * c.degree;
    for (let i = 0; i < perSpan; i++) {
      const t = i / perSpan;
      let q = c.poles.slice(at, at + c.degree + 1).map((p, j) => { const w = c.weights?.[at + j] ?? 1; return [p[0] * w, p[1] * w, w]; });
      while (q.length > 1) q = q.slice(0, -1).map((a, j) => a.map((v, m) => v * (1 - t) + q[j + 1]![m]! * t));
      out.push([q[0]![0]! / q[0]![2]!, q[0]![1]! / q[0]![2]!]);
    }
  }
  return out;
}

/** How far a chord of sectionPolygon may lie from its curve: well under TURN_GAP_MM, so that turns that overlap by less
 *  than a coarse chord cuts off are still seen to. */
const CHORD_MM = 1e-5;
/** The most chords a piece of a section is cut into: enough for CHORD_MM on a circle of 45 m radius. */
const MAX_CHORDS = 40_000;

/** The section as a polygon (curves in short chords), for the checks that need no exact curve. */
export function sectionPolygon(curves: readonly SectionCurve[]): Vec2[] {
  return curves.flatMap((c) => {
    // A Bézier piece in n chords lies within d (d - 1) / 8 n² of the greatest second difference of its poles.
    let bend = 0;
    for (let i = 2; i < c.poles.length; i++) bend = Math.max(bend, Math.hypot(c.poles[i]![0] - 2 * c.poles[i - 1]![0] + c.poles[i - 2]![0], c.poles[i]![1] - 2 * c.poles[i - 1]![1] + c.poles[i - 2]![1]));
    return sampled(c, Math.min(MAX_CHORDS, Math.max(16, Math.ceil(Math.sqrt((c.degree * (c.degree - 1) * bend) / 8 / CHORD_MM)))));
  });
}
