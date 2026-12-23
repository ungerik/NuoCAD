// The helical sweep's geometry (docs/solidcraft-porting-guide.md §8): a closed section carried by a screw motion, as the
// control nets of its walls. Pure arithmetic: ReplicadKernel.screwSweep turns the nets into OCCT faces.
//
// OCCT's own pipe along a helix follows a fitted path and leaves the walls a few µm off, and its booleans fail on them.
// Here every wall is the tensor product of the section curve and one B-spline of the screw motion: a point (x, y, z) of
// the section at turn angle t is (x·cos t − y·sin t, x·sin t + y·cos t, z + pitch·t/2π), so any curve of the section, in
// any plane, gives its wall by its own control points. The motion is quintic, with the value, the first and the second
// derivative of cos and sin exact at SPANS_PER_TURN knots a turn (the circle it stands for is within 2e-8 of its radius).
//
// What the sweep refuses follows solidcraft crates/kernel/src/modelling.rs (sweep_helix) and
// crates/kernel/src/stub/ops.rs (require_unfolded_screw_section) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the rules, not the Rust.

import { add, cross, dot, scale, sub } from "../geom/vec3.js";
import type { Vec2, Vec3 } from "../geom/types.js";
import type { ProfileLoop } from "./types.js";

/** Knots a turn of the motion's B-spline. */
const SPANS_PER_TURN = 12;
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

/** A B-spline of the screw motion over one stretch of turn angle: the poles of cos t, sin t and t. */
export interface ScrewMotion {
  readonly cos: readonly number[];
  readonly sin: readonly number[];
  readonly angle: readonly number[];
  readonly knots: readonly number[];
  readonly mults: readonly number[];
  readonly degree: 5;
}

/** A wall's control net, `poles[i][j]` by section pole and motion pole. */
export interface ScrewWall {
  /** `side:<curveId>`, numbered `#2`, `#3`… after the curve's first wall: turn by turn, and within a turn piece by piece
   *  for a curve of several Bézier pieces (a spline). */
  readonly role: string;
  readonly poles: readonly (readonly Vec3[])[];
  readonly curve: SectionCurve;
  readonly motion: ScrewMotion;
}

/** The axes of a screw motion: `k` along the axis, `x` and `y` square to it. */
export interface ScrewFrame {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly k: Vec3;
}

/** A frame of the axis through `origin` along `direction` (null when it has no direction). */
export function screwFrame(origin: Vec3, direction: Vec3): ScrewFrame | null {
  const len = Math.hypot(...direction);
  if (!(len > 1e-12)) return null;
  const k: Vec3 = [direction[0] / len, direction[1] / len, direction[2] / len];
  const seed: Vec3 = Math.abs(k[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x0 = add(seed, k, -dot(seed, k));
  const l = Math.hypot(...x0);
  const x: Vec3 = [x0[0] / l, x0[1] / l, x0[2] / l];
  return { origin, x, y: cross(k, x), k };
}

/** `p` in the frame's coordinates. */
export function toScrew(f: ScrewFrame, p: Vec3): Vec3 {
  const d = sub(p, f.origin);
  return [dot(d, f.x), dot(d, f.y), dot(d, f.k)];
}

/** The point of the screw motion at turn angle `t` (radians) from the frame's coordinates `q`, in space. */
export function screwPoint(f: ScrewFrame, q: Vec3, pitch: number, t: number): Vec3 {
  const c = Math.cos(t), s = Math.sin(t);
  return add(add(add(f.origin, f.x, q[0] * c - q[1] * s), f.y, q[0] * s + q[1] * c), f.k, q[2] + (pitch * t) / TAU);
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

/** A value of a motion at a knot with its first and second derivative. */
export type Jet = readonly [value: number, first: number, second: number];

/** The poles of the quintic B-spline that has `jets` at `knots`, three times each inside and six times at the ends. */
export function quinticPoles(knots: readonly number[], jets: readonly Jet[]): number[] {
  const n = knots.length - 1;
  const flat = knots.flatMap((k, i) => Array.from({ length: i === 0 || i === n ? 6 : 3 }, () => k));
  // Each span as a quintic Bézier that has f, f' and f'' at both of its ends; read as one B-spline by blossoming.
  const spans = knots.slice(0, -1).map((a, i) => {
    const h = knots[i + 1]! - a, A = jets[i]!, B = jets[i + 1]!;
    const c1 = A[0] + (A[1] * h) / 5, c4 = B[0] - (B[1] * h) / 5;
    return [A[0], c1, 2 * c1 - A[0] + (A[2] * h * h) / 20, 2 * c4 - B[0] + (B[2] * h * h) / 20, c4, B[0]];
  });
  return Array.from({ length: flat.length - 6 }, (_, i) => {
    const us = flat.slice(i + 1, i + 6);
    let span = 0;
    while (span < n - 1 && !(us[2]! <= knots[span + 1]!)) span++;
    const a = knots[span]!, b = knots[span + 1]!;
    let p = spans[span]!;
    for (const u of us) p = p.slice(0, -1).map((v, j) => v + ((p[j + 1]! - v) * (u - a)) / (b - a));
    return p[0]!;
  });
}

/** The motion from turn angle `t0` to `t1` (radians), `t0 < t1`. Always two spans or more: by its inner knots the kernel
 *  tells a screw wall from other surfaces when it measures a body. */
export function screwMotion(t0: number, t1: number): ScrewMotion {
  const n = Math.max(2, Math.ceil(((t1 - t0) / TAU) * SPANS_PER_TURN - 1e-9));
  const knots = Array.from({ length: n + 1 }, (_, i) => (i === n ? t1 : t0 + ((t1 - t0) * i) / n));
  const mults = knots.map((_, i) => (i === 0 || i === n ? 6 : 3));
  const poles = (f: (t: number) => Jet): number[] => quinticPoles(knots, knots.map(f));
  return {
    cos: poles((t) => [Math.cos(t), -Math.sin(t), -Math.cos(t)]),
    sin: poles((t) => [Math.sin(t), Math.cos(t), -Math.sin(t)]),
    angle: poles((t) => [t, 1, 0]),
    knots,
    mults,
    degree: 5,
  };
}

/** The walls of `curves` (points of the section placed in the frame by `place`) over `turns` turns, a wall per curve and
 *  turn: OCCT's booleans lose a wall that runs over itself for several turns, and return an empty body without an error. */
export function screwWalls(f: ScrewFrame, curves: readonly SectionCurve[], place: (p: Vec2) => Vec3, pitch: number, turns: number): ScrewWall[] {
  const count = new Map<string, number>();
  const out: ScrewWall[] = [];
  const whole = Math.max(1, Math.ceil(turns - 1e-6));
  for (let k = 0; k < whole; k++) {
    const motion = screwMotion(k * TAU, (k === whole - 1 ? turns : k + 1) * TAU);
    for (const curve of curves) {
      const seen = (count.get(curve.curveId) ?? 0) + 1;
      count.set(curve.curveId, seen);
      const poles = curve.poles.map((p) => {
        const q = toScrew(f, place(p));
        return motion.cos.map((c, j) => {
          const s = motion.sin[j]!;
          return add(add(add(f.origin, f.x, q[0] * c - q[1] * s), f.y, q[0] * s + q[1] * c), f.k, q[2] + (pitch * motion.angle[j]!) / TAU);
        });
      });
      out.push({ role: `side:${curve.curveId}${seen > 1 ? `#${seen}` : ""}`, poles, curve, motion });
    }
  }
  return out;
}

/** A section's outline carried round the axis to one half-plane by the motion: at each of its points the distance from the
 *  axis, the height there, and the angle it was carried back by. */
type TracePoint = readonly [r: number, z: number, angle: number];

/** The outline's trace, `at` its points in the screw's frame. A straight piece of the outline is a curve there, so a side
 *  is split until its trace lies within CHORD_MM of the chords. */
function traced(at: readonly Vec3[], pitch: number): TracePoint[] {
  const start = Math.atan2(at[0]![1], at[0]![0]);
  const carried = (q: Vec3, near: number): TracePoint => {
    let a = Math.atan2(q[1], q[0]);
    while (a - near > Math.PI) a -= TAU;
    while (near - a > Math.PI) a += TAU;
    return [Math.hypot(q[0], q[1]), q[2] - (pitch * (a - start)) / TAU, a];
  };
  const out: TracePoint[] = [];
  const side = (p: Vec3, from: TracePoint, q: Vec3, to: TracePoint, depth: number): void => {
    const m = scale(add(p, q), 0.5), mid = carried(m, from[2]);
    if (depth < 12 && Math.hypot(mid[0] - (from[0] + to[0]) / 2, mid[1] - (from[1] + to[1]) / 2) > CHORD_MM) {
      side(p, from, m, mid, depth + 1);
      side(m, mid, q, to, depth + 1);
    } else out.push(from);
  };
  let from = carried(at[0]!, start);
  for (let i = 0; i < at.length; i++) {
    const q = at[(i + 1) % at.length]!, to = carried(q, from[2]);
    side(at[i]!, from, q, to, 0);
    from = to;
  }
  return out;
}

/** How much further round the axis, at the most, the outline lies where a turn meets the one before it than where the
 *  one before does, over the places where the trace and itself moved by `pitch` cross or come within `tol`; null when
 *  they clear each other. Two outlines of one shape and size hold neither the other, so they meet on their sides. */
function turnsMeet(trace: readonly TracePoint[], pitch: number, tol: number): number | null {
  type Side = readonly [TracePoint, TracePoint];
  const moved = (p: TracePoint): TracePoint => [p[0], p[1] + pitch, p[2]];
  let [r0, r1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [r, z] of trace) r0 = Math.min(r0, r), r1 = Math.max(r1, r), z0 = Math.min(z0, z), z1 = Math.max(z1, z);
  // Only what lies in the heights both share can meet, sorted into bands of height.
  const lo = Math.max(z0, z0 + pitch) - tol, hi = Math.min(z1, z1 + pitch) + tol;
  if (!(lo <= hi)) return null;
  const sides = trace.map((p, i): Side => [p, trace[(i + 1) % trace.length]!]);
  const shared = (l: readonly Side[]) => l.filter(([p, q]) => Math.max(p[1], q[1]) >= lo && Math.min(p[1], q[1]) <= hi);
  const own = shared(sides), next = shared(sides.map(([p, q]): Side => [moved(p), moved(q)]));
  const bands = Math.max(1, Math.min(next.length, 20_000)), band = (z: number) => Math.min(bands - 1, Math.max(0, Math.floor(((z - lo) / (hi - lo)) * bands)));
  const sorted: Side[][] = Array.from({ length: bands }, () => []);
  for (const s of next) for (let b = band(Math.min(s[0][1], s[1][1])), e = band(Math.max(s[0][1], s[1][1])); b <= e; b++) sorted[b]!.push(s);

  const cross = (p: TracePoint, q: TracePoint, r: TracePoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  /** Where on p–q (0 to 1) `r` lies nearest, and how far off. */
  const foot = (p: TracePoint, q: TracePoint, r: TracePoint): readonly [number, number] => {
    const x = q[0] - p[0], y = q[1] - p[1], l2 = x * x + y * y;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((r[0] - p[0]) * x + (r[1] - p[1]) * y) / l2)) : 0;
    return [t, Math.hypot(p[0] + x * t - r[0], p[1] + y * t - r[1])];
  };
  const angle = ([p, q]: Side, t: number) => p[2] + (q[2] - p[2]) * t;
  let most: number | null = null;
  const met = (a: Side, t: number, b: Side, u: number) => { most = Math.max(most ?? -Infinity, angle(b, u) - angle(a, t)); };
  for (const a of own) {
    const [p, q] = a;
    const x0 = Math.min(p[0], q[0]) - tol, x1 = Math.max(p[0], q[0]) + tol, y0 = Math.min(p[1], q[1]) - tol, y1 = Math.max(p[1], q[1]) + tol;
    for (let k = band(y0), e = band(y1); k <= e; k++) {
      for (const b of sorted[k]!) {
        const [r, s] = b;
        if ((r[0] < x0 && s[0] < x0) || (r[0] > x1 && s[0] > x1) || (r[1] < y0 && s[1] < y0) || (r[1] > y1 && s[1] > y1)) continue;
        const cr = cross(p, q, r), cs = cross(p, q, s), cp = cross(r, s, p), cq = cross(r, s, q);
        if (cr > 0 !== cs > 0 && cp > 0 !== cq > 0) met(a, cp / (cp - cq), b, cr / (cr - cs));
        const [t, dr] = foot(p, q, r), [u, dp] = foot(r, s, p);
        if (dr <= tol) met(a, t, b, 0);
        if (dp <= tol) met(a, 0, b, u);
      }
    }
  }
  return most;
}

/** Whether the section, at the start of the sweep and where the motion has taken it after `angle`, shares a point: both
 *  are flat, so on the line their planes meet in. */
function endsMeet(at: readonly Vec3[], n: Vec3, pitch: number, angle: number, tol: number): boolean {
  const c = Math.cos(angle), s = Math.sin(angle);
  const turn = (q: Vec3): Vec3 => [q[0] * c - q[1] * s, q[0] * s + q[1] * c, q[2]];
  const end = at.map((q) => add(turn(q), [0, 0, 1], (pitch * angle) / TAU)), m = turn(n), along = cross(n, m), l = Math.hypot(...along);
  if (l < 1e-12 * dot(n, n)) return false;
  const d = scale(along, 1 / l), size = Math.hypot(...n);
  /** Where the outline `own` crosses the plane through `o` square to `v`, along the line, as spans that lie inside it. */
  const spans = (own: readonly Vec3[], o: Vec3, v: Vec3): [number, number][] => {
    const off = own.map((q) => dot(sub(q, o), v) / size), cuts: number[] = [], out: [number, number][] = [];
    own.forEach((q, i) => {
      const j = (i + 1) % own.length;
      if (off[i]! > 0 !== off[j]! > 0) cuts.push(dot(add(q, sub(own[j]!, q), off[i]! / (off[i]! - off[j]!)), d));
      if (Math.abs(off[i]!) <= tol) out.push([dot(q, d), dot(q, d)]);
    });
    cuts.sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i += 2) out.push([cuts[i]!, cuts[i + 1]!]);
    return out;
  };
  const a = spans(at, end[0]!, m), b = spans(end, at[0]!, n);
  return a.some(([p, q]) => b.some(([r, t]) => p <= t + tol && r <= q + tol));
}

/** Turns nearer than this count as touching. */
const TURN_GAP_MM = 1e-4;

/**
 * Why a section does not sweep into a solid, or its volume (mm³). The section must stay off the axis, cross the motion on
 * one side throughout (a plane that holds the direction of motion folds the sweep over itself), and clear its own next
 * turn: its trace on a half-plane through the axis, moved one pitch along it, may not even touch itself.
 */
export function screwCheck(f: ScrewFrame, polygon: readonly Vec2[], place: (p: Vec2) => Vec3, normal: Vec3, pitch: number, turns: number): { error: string } | { volume: number } {
  const n: Vec3 = [dot(normal, f.x), dot(normal, f.y), dot(normal, f.k)];
  const at = polygon.map((p) => toScrew(f, place(p)));
  // How fast the motion leaves the section's plane, per radian: affine over the plane.
  const speed = (q: Vec3) => n[1] * q[0] - n[0] * q[1] + (pitch / TAU) * n[2];
  const speeds = at.map(speed);
  const size = at.reduce((m, q) => Math.max(m, Math.hypot(q[0], q[1])), Math.abs(pitch));
  if (at.some((q) => Math.hypot(q[0], q[1]) < 1e-6)) return { error: "the section reaches the axis" };
  if (!(speeds.every((v) => v > 1e-9 * size) || speeds.every((v) => v < -1e-9 * size))) return { error: "the section's plane holds the direction of the screw motion somewhere on it (or the section crosses the axis), so the sweep folds over itself; draw it in a plane that holds the axis, or in one square to it, clear of the axis" };
  // Turns meet where the trace meets itself one pitch on. The point of the later turn lies `most` radians further back in
  // the section there, at the most, so it comes round after a turn less that angle. A sweep that stops short of it still
  // meets itself if its two ends do: the angles at which its turns meet are one span, which then holds its last.
  const most = turnsMeet(traced(at, pitch), pitch, TURN_GAP_MM);
  if (most !== null && (turns * TAU >= TAU - most - 1e-9 || endsMeet(at, n, pitch, turns * TAU, TURN_GAP_MM))) {
    return { error: "the sweep runs into itself: each turn overlaps or touches the one before; use a larger pitch or a smaller section" };
  }
  // ∫ speed dA over the polygon (the speed is affine: exact per triangle by its mean), times the turn.
  const flat = polygon.map((p, i) => [p, speeds[i]!] as const);
  let volume = 0;
  for (let i = 1; i + 1 < flat.length; i++) {
    const [[a, u], [b, v], [c, w]] = [flat[0]!, flat[i]!, flat[i + 1]!];
    volume += (((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2) * ((u + v + w) / 3);
  }
  return { volume: Math.abs(volume) * turns * TAU };
}
