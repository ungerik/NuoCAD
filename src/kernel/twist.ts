// A sweep whose profile turns about its path (solid.sweep's `twist`): the motion that carries the section, as B-splines,
// the control nets of its walls, and the checks that no wrong solid comes out. Pure arithmetic, no OCCT:
// ReplicadKernel.sweepPath turns the nets into faces.
//
// The laws are solidcraft's, crates/kernel-solidcore/src/sweep_path.rs (controlled_stations) and smlib_sweeps.rs
// (sweep_controlled, at_path_start) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): the twist grows with the length run along the path, right-handed about the way the path
// leaves the profile, and comes before the turn the orientation gives. Upstream skins its walls through stations; here a
// point of the section with the coordinates c about the path's start is P + c0·E0 + c1·E1 + c2·E2 all along the path, with
// P the path's point and E the turned frame, so a wall is the tensor product of its section curve and one quintic
// B-spline of P and E, which has the value and two derivatives exact at every knot (as helix.ts does for a coil).

import { insidePolygon } from "../geom/polygon.js";
import { add, cross, dot, len3, scale, sub, unit } from "../geom/vec3.js";
import type { Vec2, Vec3 } from "../geom/types.js";
import { quinticPoles, sectionCurves, sectionPolygon, type Jet, type SectionCurve } from "./helix.js";
import { pieceEnd, pieceStart, pieceTangent } from "./spacePath.js";
import type { Frame, ProfileLoop, SpacePiece, SweepOrientation } from "./types.js";

const TAU = 2 * Math.PI;
/** Most twist of a sweep, in degrees: four turns (upstream SweepOptions::MAX_TWIST). */
export const MAX_TWIST_DEG = 1440;
/** Most walls times turns of a twisted sweep that goes through a boolean (with a body, for its holes, or to join its
 *  profiles): as many as a coil's (src/ops/coil.ts), since OCCT's boolean takes about 45 ms for each and cannot be stopped
 *  once it runs (100 walls over 4 turns cut at every flank took 18 s, 2026-12-23). One loop swept to a body of its own may
 *  have twice as many. */
const MAX_TOOL_WALLS = 400;

/** Why profiles of these loops (the curves of each) cannot be swept with this twist along `pieces` pieces of path, or
 *  null. */
export function twistWallsError(loops: readonly number[], pieces: number, twistDeg: number, operation: string): string | null {
  if (twistDeg === 0) return null;
  const alone = operation === "new" && loops.length === 1, curves = loops.reduce((a, b) => a + b, 0);
  const turns = Math.max(1, Math.abs(twistDeg) / 360), most = alone ? 2 * MAX_TOOL_WALLS : MAX_TOOL_WALLS, walls = curves * pieces;
  if (walls * turns <= most) return null;
  return `a twisted sweep of ${curves} profile curves along ${pieces} path curves has ${walls} walls${turns > 1 ? ` over ${+turns.toFixed(2)} turns` : ""}, more than the kernel can work with in reasonable time (${most} walls times turns${alone ? "" : " for one with holes, of several profiles, or joined to, cut from or intersected with a body"}): use a simpler profile, fewer path curves or less twist`;
}

/** Spans a turn of the section starts with, of the path's bends and the twist together. */
const SPANS_PER_TURN = 12;
/** The fewest spans along one piece of the path. With five or fewer, OCCT's search for where a wall meets a cylinder that
 *  runs close beside it (a drill's flute, 0.015 mm outside its rod) takes 4 to 25 s a wall; with six, half a second
 *  (measured 2026-12-23 for twists of 0.5 to 400 degrees). */
const MIN_SPANS = 8;
/** How far the motion's B-spline may be from the motion (mm): a tenth of what the walls are sewn within. */
const MOTION_MM = 1e-6;
/** The most spans the motion takes along one piece of the path. */
const MAX_SPANS = 4096;
/** Stations a span: where the motion is compared with its B-spline and the volume is summed (Simpson: an even number). */
const STATIONS = 4;
/** How far the sections of two pieces of the path may be apart where the pieces meet (mm). */
const JOINT_MM = 5e-6;
/** Parts of the sweep nearer each other than this count as touching (mm). */
const CLEAR_MM = 1e-3;
/** How many pairs of stretches the search for a sweep that meets itself looks at before it gives up. */
const MAX_PAIRS = 60_000;

/** A vector with its derivatives by the piece's parameter, 0 to 1 along it. */
type VecJet = readonly [Vec3, Vec3, Vec3];

/** The motion at one point of the path: the path's point and the turned frame, each with two derivatives. */
interface State {
  readonly p: VecJet;
  readonly e: readonly [VecJet, VecJet, VecJet];
}

/** The motion along one piece of the path: `states` at every STATIONS-th part of a span. */
interface PieceMotion {
  readonly spans: number;
  readonly states: readonly State[];
  /** The path's point and the frame without the twist, at places spread over the piece: where an untwisted wall lies. */
  readonly plain: readonly { readonly p: Vec3; readonly e: readonly [Vec3, Vec3, Vec3] }[];
}

/** A twisted sweep's motion along its whole path. */
export interface TwistMotion {
  readonly pieces: readonly PieceMotion[];
  /** The frame at the path's start: the path's point, its direction and two axes square to it. */
  readonly start: { readonly p: Vec3; readonly e: readonly [Vec3, Vec3, Vec3] };
  readonly closed: boolean;
}

/** One wall of a twisted sweep: the control net `poles[i][j]` by section pole and motion pole. */
export interface TwistWall {
  readonly curve: SectionCurve;
  readonly poles: readonly (readonly Vec3[])[];
  readonly motion: { readonly knots: readonly number[]; readonly mults: readonly number[]; readonly degree: number };
  /** The centroid of the same wall in a sweep without the twist, near enough: the walls of one curve are told apart by it. */
  readonly center: Vec3;
}

/** One loop of the section carried along the path. */
export interface TwistedLoop {
  readonly walls: readonly TwistWall[];
  /** Where the motion takes a point of the section at the path's start and at its end. */
  readonly at: (p: Vec2, where: "start" | "end") => Vec3;
  readonly volume: number;
}

const combine = (a: Vec3, b: Vec3, c: Vec3, k: Vec3): Vec3 => add(add(scale(a, k[0]), b, k[1]), c, k[2]);

/** The first three derivatives of a piece by its parameter (0 to 1). */
function curveJets(piece: SpacePiece, w: number): { p: Vec3; d1: Vec3; d2: Vec3; d3: Vec3 } {
  const zero: Vec3 = [0, 0, 0];
  if (piece.kind === "line") return { p: add(piece.from, sub(piece.to, piece.from), w), d1: sub(piece.to, piece.from), d2: zero, d3: zero };
  if (piece.kind === "arc") {
    const k = ((piece.end - piece.start) * Math.PI) / 180, a = (piece.start * Math.PI) / 180 + k * w;
    const out = add(scale(piece.x, piece.radius * Math.cos(a)), piece.y, piece.radius * Math.sin(a));
    const on = add(scale(piece.x, -piece.radius * Math.sin(a)), piece.y, piece.radius * Math.cos(a));
    return { p: add(piece.center, out), d1: scale(on, k), d2: scale(out, -k * k), d3: scale(on, -k * k * k) };
  }
  // The homogeneous curve's derivatives from the differences of its poles, then the quotient rule; seen from its first pole,
  // since far from the origin the quotient loses a small curve's digits.
  const from: Vec3 = piece.points[0] ?? zero;
  let net = piece.points.map((q, i) => { const h = piece.weights?.[i] ?? 1; return [(q[0] - from[0]) * h, (q[1] - from[1]) * h, (q[2] - from[2]) * h, h]; });
  const h: number[][] = [];
  for (let k = 0, f = 1; k < 4; k++) {
    let c = net.length ? net : [[0, 0, 0, 0]];
    while (c.length > 1) c = c.slice(0, -1).map((a, j) => a.map((v, m) => v * (1 - w) + c[j + 1]![m]! * w));
    h.push(c[0]!.map((v) => v * f));
    f *= Math.max(0, piece.points.length - 1 - k);
    net = net.slice(0, -1).map((a, j) => a.map((v, m) => net[j + 1]![m]! - v));
  }
  const at = (k: number): Vec3 => [h[k]![0]!, h[k]![1]!, h[k]![2]!], W = h.map((x) => x[3]!) as [number, number, number, number];
  const p = scale(at(0), 1 / W[0]);
  const d1 = scale(add(at(1), p, -W[1]), 1 / W[0]);
  const d2 = scale(add(add(at(2), d1, -2 * W[1]), p, -W[2]), 1 / W[0]);
  const d3 = scale(add(add(add(at(3), d2, -3 * W[1]), d1, -3 * W[2]), p, -W[3]), 1 / W[0]);
  return { p: add(p, from), d1, d2, d3 };
}

/** `v` over its length, with two derivatives, and the length with one. */
function unitJet([v, v1, v2]: VecJet): { u: VecJet; l: number; l1: number } {
  const l = len3(v), u = scale(v, 1 / l);
  const l1 = dot(u, v1), u1 = scale(add(v1, u, -l1), 1 / l);
  const l2 = dot(u1, v1) + dot(u, v2);
  return { u: [u, u1, scale(add(add(v2, u, -l2), u1, -2 * l1), 1 / l)], l, l1 };
}

/** `v` turned by `angle` radians about the unit `k`. */
const turned = (v: Vec3, k: Vec3, angle: number): Vec3 => add(add(scale(v, Math.cos(angle)), cross(k, v), Math.sin(angle)), k, dot(k, v) * (1 - Math.cos(angle)));

const GAUSS: readonly (readonly [number, number])[] = [[0.1834346424956498, 0.362683783378362], [0.525532409916329, 0.3137066458778873], [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763]];

/** The length of a piece between two of its parameters, halved until two halves add up to it: a heavy weight makes a curve
 *  run through most of its length in a small part of its parameter. */
function lengthBetween(piece: SpacePiece, a: number, b: number): number {
  if (piece.kind !== "bezier") return len3(curveJets(piece, a).d1) * (b - a);
  const by = (from: number, to: number) => {
    const m = (from + to) / 2, h = (to - from) / 2;
    return h * GAUSS.reduce((sum, [x, w]) => sum + w * (len3(curveJets(piece, m - h * x).d1) + len3(curveJets(piece, m + h * x).d1)), 0);
  };
  const halved = (from: number, to: number, whole: number, depth: number): number => {
    const m = (from + to) / 2, left = by(from, m), right = by(m, to);
    return depth === 0 || Math.abs(left + right - whole) <= 1e-11 * whole ? left + right : halved(from, m, left, depth - 1) + halved(m, to, right, depth - 1);
  };
  return halved(a, b, by(a, b), 14);
}

/** The axis across the path carried from `a` to `b` along a piece without turning about it (a rotation-minimising frame). */
function carried(piece: SpacePiece, r: Vec3, a: number, b: number): Vec3 {
  if (piece.kind === "line") return r;
  if (piece.kind === "arc") return turned(r, unit(cross(piece.x, piece.y)), ((piece.end - piece.start) * Math.PI * (b - a)) / 180);
  // r' = −(r · t') t, by Runge–Kutta.
  const slope = (q: Vec3, w: number): Vec3 => {
    const c = curveJets(piece, w), { u } = unitJet([c.d1, c.d2, c.d3]);
    return scale(u[0], -dot(q, u[1]));
  };
  const steps = 8, h = (b - a) / steps;
  let q = r;
  for (let i = 0; i < steps; i++) {
    const w = a + h * i;
    const k1 = slope(q, w), k2 = slope(add(q, k1, h / 2), w + h / 2), k3 = slope(add(q, k2, h / 2), w + h / 2), k4 = slope(add(q, k3, h), w + h);
    q = add(add(add(add(q, k1, h / 6), k2, h / 3), k3, h / 3), k4, h / 6);
  }
  const t = unit(curveJets(piece, b).d1);
  return unit(add(q, t, -dot(q, t)));
}

/** The turn at a joint of a path, in radians, above which it is a corner (upstream smooth_runs). */
export const CORNER_TURN = 1e-3;

/** The way a piece runs at a parameter; where a Bézier piece's first two points coincide, the way it leaves them. */
export function tangentOf(piece: SpacePiece, w: number): Vec3 {
  const { d1 } = curveJets(piece, w);
  return len3(d1) > 1e-9 ? unit(d1) : pieceTangent(piece, w);
}

/** The angle between two unit vectors, in radians. */
export const turnBetween = (a: Vec3, b: Vec3): number => Math.atan2(len3(cross(a, b)), dot(a, b));

/** A frame moved rigidly, with `at` to `to` and each vector as `by` takes it. */
const movedFrame = (f: Frame, at: Vec3, to: Vec3, by: (v: Vec3) => Vec3): Frame => ({ origin: add(to, by(sub(f.origin, at))), xDir: by(f.xDir), yDir: by(f.yDir), normal: by(f.normal) });

/** A frame turned about `at` as the unit `a` turns to the unit `b` the shorter way: a section carried round a corner. */
export function turnedFrame(f: Frame, at: Vec3, a: Vec3, b: Vec3): Frame {
  const k = cross(a, b), s = len3(k);
  return s < 1e-12 ? f : movedFrame(f, at, at, (v) => turned(v, scale(k, 1 / s), Math.atan2(s, dot(a, b))));
}

/** A frame carried with the path from `a` to `b` along a piece, turning with it and not about it. */
export function carriedFrame(piece: SpacePiece, f: Frame, a: number, b: number): Frame {
  const from = curveJets(piece, a).p, to = curveJets(piece, b).p;
  if (piece.kind === "line") return movedFrame(f, from, to, (v) => v);
  if (piece.kind === "arc") return movedFrame(f, from, to, (v) => carried(piece, v, a, b));
  const t = tangentOf(piece, a), seed: Vec3 = Math.abs(t[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], r = unit(add(seed, t, -dot(seed, t)));
  let q = r;
  const steps = 64;
  for (let i = 0; i < steps; i++) q = carried(piece, q, a + ((b - a) * i) / steps, a + ((b - a) * (i + 1)) / steps);
  const u = tangentOf(piece, b), e = [t, r, cross(t, r)] as const, g = [u, q, cross(u, q)] as const;
  return movedFrame(f, from, to, (v) => combine(...g, [dot(v, e[0]), dot(v, e[1]), dot(v, e[2])]));
}

/** The Bézier poles of a span's quintic, given by the jets at its ends, `h` wide. */
function quinticNet(a: VecJet, b: VecJet, h: number): Vec3[] {
  const p1 = add(a[0], a[1], h / 5), p4 = add(b[0], b[1], -h / 5);
  const p2 = add(add(scale(p1, 2), a[0], -1), a[2], (h * h) / 20), p3 = add(add(scale(p4, 2), b[0], -1), b[2], (h * h) / 20);
  return [a[0], p1, p2, p3, p4, b[0]];
}

/** The value of such a span's quintic at `x` in 0…1 of its width. */
function quinticAt(a: VecJet, b: VecJet, h: number, x: number): Vec3 {
  let q = quinticNet(a, b, h);
  while (q.length > 1) q = q.slice(0, -1).map((v, i) => add(scale(v, 1 - x), q[i + 1]!, x));
  return q[0]!;
}

/**
 * The motion of a section that keeps `orientation` along the path and turns `twist` degrees about it over its length.
 * `reach`: how far the section reaches from the path's start, for the motion's accuracy. A string says why there is none.
 */
export function twistMotion(pieces: readonly SpacePiece[], orientation: SweepOrientation, twist: number, reach: number): TwistMotion | string {
  const first = pieces[0]!;
  if (pieces.some((p) => [0, 0.5, 1].some((w) => !(len3(curveJets(p, w).d1) > 1e-9)))) return "the path stands still at a point, where it has no direction to twist about";
  const total = pieces.reduce((sum, p) => sum + lengthBetween(p, 0, 1), 0), angle = (twist * Math.PI) / 180;
  const parallel = orientation === "parallel", d = typeof orientation === "object" ? unit(orientation.direction) : null;
  const t0 = unit(curveJets(first, 0).d1);
  const seed: Vec3 = Math.abs(t0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const r0 = unit(add(d ?? seed, t0, -dot(d ?? seed, t0)));
  const closed = len3(sub(curveJets(pieces[pieces.length - 1]!, 1).p, curveJets(first, 0).p)) < JOINT_MM;
  const corner = (a: Vec3, b: Vec3, at: Vec3): string | null => {
    const bend = Math.atan2(len3(cross(a, b)), dot(a, b));
    if (parallel || bend * Math.max(reach, 1e-3) <= JOINT_MM) return null;
    return `a twist along a path with corners is not ported yet, and this path turns by ${Number(((bend * 180) / Math.PI).toPrecision(3))} deg at (${at.map((x) => Number(x.toFixed(3))).join(", ")}): round the corner with an arc tangent to both sides, or keep the profile as drawn (orientation parallel)`;
  };
  const out: PieceMotion[] = [];
  let r = r0, run = 0, before: Vec3 | null = null;
  for (const piece of pieces) {
    const length = lengthBetween(piece, 0, 1), here = curveJets(piece, 0), tangent = unit(here.d1);
    const bent = before && corner(before, tangent, here.p);
    if (bent) return bent;
    if (!parallel) r = unit(add(r, tangent, -dot(r, tangent)));
    let turn = Math.abs(angle) * (length / total);
    for (let i = 0, n = piece.kind === "line" || parallel ? 0 : 64; i < n; i++) {
      const a = pieceTangent(piece, i / n), b = pieceTangent(piece, (i + 1) / n);
      turn += Math.atan2(len3(cross(a, b)), dot(a, b));
    }
    let made: PieceMotion & { r: Vec3 } | null = null;
    for (let spans = Math.max(MIN_SPANS, Math.ceil((turn / TAU) * SPANS_PER_TURN - 1e-9)); spans <= MAX_SPANS; spans *= 2) {
      const n = spans * STATIONS, states: State[] = [];
      const plain: PieceMotion["plain"][number][] = [], every = Math.max(1, Math.floor(n / 32));
      let at = r, s = run;
      for (let i = 0; i <= n; i++) {
        const w = i / n, c = curveJets(piece, w);
        if (i > 0) {
          s += lengthBetween(piece, (i - 1) / n, w);
          if (!parallel) at = carried(piece, at, (i - 1) / n, w);
        }
        const { u: t, l, l1 } = parallel ? { ...unitJet([c.d1, c.d2, c.d3]), u: [t0, [0, 0, 0], [0, 0, 0]] as VecJet } : unitJet([c.d1, c.d2, c.d3]);
        // How fast the frame turns about the path, beside the twist: only toward a direction.
        let axis = at, spin = 0, spin1 = 0;
        if (d) {
          const k = dot(d, t[0]), k1 = dot(d, t[1]), k2 = dot(d, t[2]);
          const across: VecJet = [add(d, t[0], -k), scale(add(scale(t[1], k), t[0], k1), -1), scale(add(add(scale(t[2], k), t[1], 2 * k1), t[0], k2), -1)];
          const { u: a } = unitJet(across), b = cross(t[0], a[0]);
          axis = a[0];
          spin = dot(a[1], b);
          spin1 = dot(a[2], b) + dot(a[1], add(cross(t[1], a[0]), cross(t[0], a[1])));
        }
        const b = cross(t[0], axis), theta = (angle * s) / total, w1 = (angle * l) / total + spin, w2 = (angle * l1) / total + spin1;
        const e1 = add(scale(axis, Math.cos(theta)), b, Math.sin(theta)), e2 = add(scale(axis, -Math.sin(theta)), b, Math.cos(theta));
        const d1 = add(scale(t[0], -dot(e1, t[1])), e2, w1), d2 = add(scale(t[0], -dot(e2, t[1])), e1, -w1);
        const dd = (e: Vec3, de: Vec3, other: Vec3, dother: Vec3, sign: number): Vec3 =>
          add(add(add(scale(t[0], -(dot(de, t[1]) + dot(e, t[2]))), t[1], -dot(e, t[1])), other, sign * w2), dother, sign * w1);
        states.push({ p: [c.p, c.d1, c.d2], e: [t, [e1, d1, dd(e1, d1, e2, d2, 1)], [e2, d2, dd(e2, d2, e1, d1, -1)]] });
        if (i % every === 0 || i === n) plain.push({ p: c.p, e: [t[0], axis, b] });
      }
      made = { spans, states, plain, r: at };
      if (motionError(made, reach) <= MOTION_MM) break;
      made = null;
    }
    if (!made) return "the path bends too sharply for the twist to follow it";
    out.push(made);
    r = made.r;
    run += length;
    before = unit(curveJets(piece, 1).d1);
  }
  const bent = closed && corner(before!, t0, curveJets(first, 0).p);
  if (bent) return bent;
  return { pieces: out, start: { p: curveJets(first, 0).p, e: [t0, r0, cross(t0, r0)] }, closed };
}

/** The furthest a motion's B-spline is from it at the stations between the knots, for a point `reach` off the path. */
function motionError(m: PieceMotion, reach: number): number {
  let worst = 0;
  const h = 1 / m.spans;
  for (let k = 0; k < m.spans; k++) {
    const a = m.states[k * STATIONS]!, b = m.states[(k + 1) * STATIONS]!;
    for (let i = 1; i < STATIONS; i++) {
      const s = m.states[k * STATIONS + i]!;
      const off = (x: VecJet, y: VecJet, z: Vec3) => len3(sub(quinticAt(x, y, h, i / STATIONS), z));
      worst = Math.max(worst, off(a.p, b.p, s.p[0]) + reach * (off(a.e[0], b.e[0], s.e[0][0]) + off(a.e[1], b.e[1], s.e[1][0]) + off(a.e[2], b.e[2], s.e[2][0])));
    }
  }
  return worst;
}

/** `p`, a point of the plane of `frame`, in the frame of the motion's start. */
function toStart(m: TwistMotion, frame: Frame, p: Vec2): Vec3 {
  const d = sub(add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]), m.start.p);
  return [dot(d, m.start.e[0]), dot(d, m.start.e[1]), dot(d, m.start.e[2])];
}

const carry = (s: State, c: Vec3): Vec3 => add(s.p[0], combine(s.e[0][0], s.e[1][0], s.e[2][0], c));
const speedAt = (s: State, c: Vec3): Vec3 => add(s.p[1], combine(s.e[0][1], s.e[1][1], s.e[2][1], c));

/** The area of a loop and the area times its centroid, from its curves (the polygons of n and 2n chords, extrapolated). */
function areaOf(curves: readonly SectionCurve[]): { area: number; moment: Vec2 } {
  const point = (c: SectionCurve, span: number, t: number): Vec2 => {
    const at = span * c.degree;
    let q = c.poles.slice(at, at + c.degree + 1).map((p, j) => { const w = c.weights?.[at + j] ?? 1; return [p[0] * w, p[1] * w, w]; });
    while (q.length > 1) q = q.slice(0, -1).map((a, j) => a.map((v, m) => v * (1 - t) + q[j + 1]![m]! * t));
    return [q[0]![0]! / q[0]![2]!, q[0]![1]! / q[0]![2]!];
  };
  const by = (n: number): [number, number, number] => {
    const pts = curves.flatMap((c) => Array.from({ length: c.knots.length - 1 }, (_, span) => Array.from({ length: c.degree === 1 ? 1 : n }, (_, i) => point(c, span, i / (c.degree === 1 ? 1 : n)))).flat());
    const o = pts[0]!;
    let a = 0, mx = 0, my = 0;
    for (let i = 1; i + 1 < pts.length; i++) {
      const u = [pts[i]![0] - o[0], pts[i]![1] - o[1]] as const, v = [pts[i + 1]![0] - o[0], pts[i + 1]![1] - o[1]] as const;
      const k = (u[0] * v[1] - u[1] * v[0]) / 2;
      a += k, mx += (k * (u[0] + v[0])) / 3, my += (k * (u[1] + v[1])) / 3;
    }
    return [a, mx + a * o[0], my + a * o[1]];
  };
  const one = by(32), two = by(64), [a, x, y] = one.map((v, i) => (4 * two[i]! - v) / 3) as [number, number, number];
  return { area: a, moment: [x, y] };
}

/** How far a section reaches from a point, by its curves' poles. */
export function sectionReach(loops: readonly ProfileLoop[], frame: Frame, from: Vec3): number {
  return loops.flatMap(sectionCurves).reduce((m, c) => c.poles.reduce((n, p) => Math.max(n, len3(sub(add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]), from))), m), 0);
}

/** One loop of the section on `frame`, carried along the path; a string says why it sweeps no solid. */
export function twistedLoop(m: TwistMotion, frame: Frame, loop: ProfileLoop): TwistedLoop | string {
  const curves = sectionCurves(loop), place = (p: Vec2) => toStart(m, frame, p);
  const walls = m.pieces.flatMap((piece): TwistWall[] => {
    const n = piece.spans, knots = Array.from({ length: n + 1 }, (_, i) => i / n), mults = knots.map((_, i) => (i === 0 || i === n ? 6 : 3));
    const at = knots.map((_, i) => piece.states[i * STATIONS]!);
    const vec = (of: (s: State) => VecJet): Vec3[] => {
      const [x, y, z] = ([0, 1, 2] as const).map((k) => quinticPoles(knots, at.map((s): Jet => { const j = of(s); return [j[0][k], j[1][k], j[2][k]]; }))) as [number[], number[], number[]];
      return x.map((v, i) => [v, y[i]!, z[i]!]);
    };
    const p = vec((s) => s.p), e = [vec((s) => s.e[0]), vec((s) => s.e[1]), vec((s) => s.e[2])] as const;
    return curves.map((curve) => ({
      curve,
      poles: curve.poles.map((q) => { const c = place(q); return p.map((v, j) => add(v, combine(e[0][j]!, e[1][j]!, e[2][j]!, c))); }),
      motion: { knots, mults, degree: 5 },
      center: plainCenter(piece, along(curve).map(place)),
    }));
  });
  const states = m.pieces.flatMap((x) => x.states), last = states[states.length - 1]!;
  const { area, moment } = areaOf(curves);
  const centroid = place([moment[0] / area, moment[1] / area]), normal = sectionNormal(m, frame);
  // ∫ over the section of how fast it leaves its own plane: the speed is affine over it, so the area times the centroid's.
  let volume = 0;
  for (const piece of m.pieces) {
    const n = piece.states.length - 1;
    piece.states.forEach((s, i) => { volume += ((i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2) * dot(normalAt(s, normal), speedAt(s, centroid))) / (3 * n); });
  }
  if (m.closed) {
    const why = closes(curves, (c) => carry(states[0]!, place(c)), (c) => carry(last, place(c)));
    if (why) return why;
  }
  return { walls, at: (p, where) => carry(where === "start" ? states[0]! : last, place(p)), volume: Math.abs(area) * volume };
}

/** Points along a section curve, its ends among them. */
function along(c: SectionCurve): Vec2[] {
  const spans = c.knots.length - 1, n = Math.max(1, Math.ceil(16 / spans)), out: Vec2[] = [];
  for (let i = 0; i <= spans * n; i++) {
    const span = Math.min(spans - 1, Math.floor(i / n)), t = i / n - span;
    let q = c.poles.slice(span * c.degree, (span + 1) * c.degree + 1).map((p, j) => { const w = c.weights?.[span * c.degree + j] ?? 1; return [p[0] * w, p[1] * w, w]; });
    while (q.length > 1) q = q.slice(0, -1).map((a, j) => a.map((v, k) => v * (1 - t) + q[j + 1]![k]! * t));
    out.push([q[0]![0]! / q[0]![2]!, q[0]![1]! / q[0]![2]!]);
  }
  return out;
}

/** The centroid of the wall `points` leave along a piece without the twist, summed over small quadrangles. */
function plainCenter(piece: PieceMotion, points: readonly Vec3[]): Vec3 {
  const rows = piece.plain.map((s) => points.map((c) => add(s.p, combine(...s.e, c))));
  let sum: Vec3 = [0, 0, 0], area = 0;
  for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < points.length; j++) {
    const a = rows[i]![j]!, b = rows[i]![j + 1]!, c = rows[i + 1]![j + 1]!, d = rows[i + 1]![j]!;
    const part = len3(cross(sub(c, a), sub(d, b)));
    sum = add(sum, add(add(a, b), add(c, d)), part / 4), area += part;
  }
  return area > 0 ? scale(sum, 1 / area) : rows[0]![0]!;
}

/** The section's normal in the motion's start frame, on the side the path leaves to. */
function sectionNormal(m: TwistMotion, frame: Frame): Vec3 {
  const n = unit(frame.normal), k = dot(n, m.start.e[0]) < 0 ? -1 : 1;
  return [k * dot(n, m.start.e[0]), k * dot(n, m.start.e[1]), k * dot(n, m.start.e[2])];
}

const normalAt = (s: State, n: Vec3): Vec3 => combine(s.e[0][0], s.e[1][0], s.e[2][0], n);

/** Round a closed path, why the last section does not land on the first (upstream closing_offset), whichever of its curves
 *  meets which; null when it does. */
function closes(curves: readonly SectionCurve[], first: (p: Vec2) => Vec3, last: (p: Vec2) => Vec3): string | null {
  const same = (a: SectionCurve, b: SectionCurve) =>
    a.poles.length === b.poles.length && a.poles.every((p, i) => len3(sub(last(p), first(b.poles[i]!))) <= JOINT_MM && Math.abs((a.weights?.[i] ?? 1) - (b.weights?.[i] ?? 1)) <= 1e-9);
  const n = curves.length;
  for (let k = 0; k < n; k++) if (curves.every((c, i) => same(c, curves[(i + k) % n]!))) return null;
  return "a sweep along a closed path must return to its starting profile, side for side; adjust the twist, and draw the sides that meet with the same pieces";
}

/** The convex hull of points in a plane. */
function hull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (from: readonly Vec2[]) => {
    const out: Vec2[] = [];
    for (const q of from) {
      while (out.length > 1 && (out[out.length - 1]![0] - out[out.length - 2]![0]) * (q[1] - out[out.length - 2]![1]) - (out[out.length - 1]![1] - out[out.length - 2]![1]) * (q[0] - out[out.length - 2]![0]) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half([...p].reverse())];
}

/** The section as the search for a crossing sees it at one place, each part worked out when it is first asked for: the
 *  corners of its hull, which way each moves, and the corners of a coarse outline round it. */
interface Slice {
  readonly normal: Vec3;
  readonly at: () => readonly Vec3[];
  readonly speed: () => readonly Vec3[];
  readonly round: readonly Vec3[];
}

/** The hull of a section, in few corners and with no part of the section outside it. */
function outerHull(loop: ProfileLoop): Vec2[] {
  const outline = sectionCurves(loop).map((c) => sectionPolygon([c])), all = hull(outline.flat()), n = all.length;
  const away = (p: Vec2, a: Vec2, b: Vec2) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return l > 0 ? Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l : 0; };
  // Sharp corners stay; of the others as many as make 256, and the hull is widened by what the rest reach past it.
  const step = Math.max(1, Math.ceil(n / 256)), sharp = (i: number) => {
    const a = all[(i + n - 1) % n]!, p = all[i]!, b = all[(i + 1) % n]!, x = [p[0] - a[0], p[1] - a[1]] as const, y = [b[0] - p[0], b[1] - p[1]] as const;
    return Math.atan2(x[0] * y[1] - x[1] * y[0], x[0] * y[0] + x[1] * y[1]) > TAU / 128;
  };
  const kept = all.flatMap((_, i) => (i % step === 0 || sharp(i) ? [i] : []));
  let missed = 0;
  kept.forEach((from, k) => { const to = kept[k + 1] ?? n; for (let i = from + 1; i < to; i++) missed = Math.max(missed, away(all[i]!, all[from]!, all[to % n]!)); });
  // A curve bulges past the chord between two points along it a quarter as far as past the chord over both.
  const bulge = Math.max(0, ...outline.map((c) => c.reduce((most, p, i) => (i > 0 && i + 1 < c.length ? Math.max(most, away(p, c[i - 1]!, c[i + 1]!)) : most), 0))) / 4;
  return widened(kept.map((i) => all[i]!), missed + (bulge > 1e-12 ? 1.1 * bulge : 0));
}

const choose = (n: number, k: number): number => { let c = 1; for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1); return c; };
/** What the i-th pole of a quintic and the j-th of a quartic add to the (i + j)-th of their product. */
const PRODUCT = Array.from({ length: 6 }, (_, i) => Array.from({ length: 5 }, (_, j) => (choose(5, i) * choose(4, j)) / choose(9, i + j)));

/** Whether every one of `corners` leaves the section's plane all along a span: its speed along the section's normal is a
 *  polynomial, which is positive where all its Bézier coefficients are, halved until they tell. */
function leavesItsPlane(a: State, b: State, h: number, normal: Vec3, corners: readonly Vec3[]): boolean {
  const nets = [(s: State) => s.p, (s: State) => s.e[0], (s: State) => s.e[1], (s: State) => s.e[2]].map((of) => quinticNet(of(a), of(b), h)) as [Vec3[], Vec3[], Vec3[], Vec3[]];
  const n = nets[1].map((x, i) => combine(x, nets[2][i]!, nets[3][i]!, normal));
  // A corner's speed is the path's and so much of each axis's, and so is its part along the normal.
  const along = nets.map((net) => {
    const out = new Array<number>(10).fill(0);
    for (let j = 0; j < 5; j++) { const d = scale(sub(net[j + 1]!, net[j]!), 5 / h); for (let i = 0; i < 6; i++) out[i + j]! += PRODUCT[i]![j]! * dot(n[i]!, d); }
    return out;
  }) as [number[], number[], number[], number[]];
  const slow = 1e-9 * Math.max(len3(a.p[1]), len3(b.p[1]));
  const positive = (c: readonly number[], depth: number): boolean => {
    if (!(c[0]! > slow && c[9]! > slow)) return false;
    if (c.every((x) => x > 0)) return true;
    if (depth === 0) return false;
    const low: number[] = [], high: number[] = [];
    let q = [...c];
    while (q.length) { low.push(q[0]!), high.unshift(q[q.length - 1]!); q = q.slice(0, -1).map((x, i) => (x + q[i + 1]!) / 2); }
    return positive(low, depth - 1) && positive(high, depth - 1);
  };
  return corners.every((c) => positive(along[0].map((x, i) => x + c[0] * along[1][i]! + c[1] * along[2][i]! + c[2] * along[3][i]!), 12));
}

/** A hull (counter-clockwise) with every side moved out by `by`. */
function widened(points: readonly Vec2[], by: number): Vec2[] {
  if (!(by > 0) || points.length < 3) return [...points];
  const n = points.length;
  const out = points.map((p, i): Vec2 => { const q = points[(i + 1) % n]!, l = Math.hypot(q[0] - p[0], q[1] - p[1]); return [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]; });
  return points.map((p, i) => {
    const a = out[(i + n - 1) % n]!, b = out[i]!, k = by / Math.max(0.1, 1 + a[0] * b[0] + a[1] * b[1]);
    return [p[0] + k * (a[0] + b[0]), p[1] + k * (a[1] + b[1])];
  });
}

/** The corners of a polygon of at most 16 sides round a hull, at most a fiftieth wider than it. */
function roundHull(points: readonly Vec2[]): Vec2[] {
  const n = 16, reach = Array.from({ length: n }, (_, i) => { const a = (i * TAU) / n, c = Math.cos(a), s = Math.sin(a); return Math.max(...points.map((p) => p[0] * c + p[1] * s)); });
  return reach.map((h, i) => {
    // Where the sides at the angles a and a + 2π/n meet.
    const a = (i * TAU) / n, k = (reach[(i + 1) % n]! - h * Math.cos(TAU / n)) / Math.sin(TAU / n);
    return [h * Math.cos(a) - k * Math.sin(a), h * Math.sin(a) + k * Math.cos(a)];
  });
}

/**
 * Why the sweep of `outer` crosses itself, or null. The section must leave its own plane everywhere on it all the way (a
 * path that bends tighter than the section reaches folds it), and no two stretches of the sweep may touch: a stretch is
 * clear of itself while every point of it moves ahead of all the sections before it, and two stretches are clear of each
 * other when the hulls of their middle sections are further apart than the sections of each move from its middle.
 */
export function twistCrosses(m: TwistMotion, frame: Frame, outer: ProfileLoop): string | null {
  const around = outerHull(outer);
  const [corners, coarse] = [around, roundHull(around)].map((ps) => ps.map((p) => toStart(m, frame, p))) as [Vec3[], Vec3[]];
  const normal = sectionNormal(m, frame);
  for (const piece of m.pieces) for (let k = 0; k < piece.spans; k++) {
    if (!leavesItsPlane(piece.states[k * STATIONS]!, piece.states[(k + 1) * STATIONS]!, 1 / piece.spans, normal, corners)) return "the sweep crosses itself: the path bends, or the twist turns, more tightly than the profile reaches from the path; use a smaller profile, a gentler bend or less twist";
  }
  const total = m.pieces.length, known = new Map<number, Slice>();
  // Places run 0…total, one a piece; past the end of a closed path they run on from its start.
  const slice = (x: number): Slice => {
    const w = x > total ? x - total : x, seen = known.get(w);
    if (seen) return seen;
    const k = Math.min(total - 1, Math.floor(w)), piece = m.pieces[k]!, f = (w - k) * piece.spans, i = Math.min(piece.spans - 1, Math.floor(f));
    const a = piece.states[i * STATIONS]!, b = piece.states[(i + 1) * STATIONS]!, h = 1 / piece.spans, u = f - i;
    const value = (of: (s: State) => VecJet) => quinticAt(of(a), of(b), h, u);
    const rate = (of: (s: State) => VecJet) => { const e = 1e-4, lo = Math.max(0, u - e), hi = Math.min(1, u + e); return scale(sub(quinticAt(of(a), of(b), h, hi), quinticAt(of(a), of(b), h, lo)), 1 / ((hi - lo) * h)); };
    const p = (s: State) => s.p, e = [(s: State) => s.e[0], (s: State) => s.e[1], (s: State) => s.e[2]] as const;
    const P = value(p), E = e.map(value) as [Vec3, Vec3, Vec3];
    let at: Vec3[] | null = null, speed: Vec3[] | null = null;
    const made: Slice = {
      normal: unit(combine(...E, normal)),
      at: () => (at ??= corners.map((c) => add(P, combine(...E, c)))),
      speed: () => {
        if (speed) return speed;
        const dP = rate(p), dE = e.map(rate) as [Vec3, Vec3, Vec3];
        return (speed = corners.map((c) => unit(add(dP, combine(...dE, c)))));
      },
      round: coarse.map((c) => add(P, combine(...E, c))),
    };
    known.set(w, made);
    return made;
  };
  const inside = (a: number, b: number): Slice[] => {
    const n = Math.max(4, Math.ceil((b - a) * 8));
    return Array.from({ length: n + 1 }, (_, i) => slice(i === n ? b : a + ((b - a) * i) / n));
  };
  /** The sections at every station of the motion between `a` and `b`: it was made fine enough to follow the path there, so
   *  a bend that lies between the few of `inside` shows at these. */
  const stations = (a: number, b: number): Slice[] => {
    const out: Slice[] = [];
    for (let k = Math.floor(a); k < b; k++) {
      const n = m.pieces[k >= total ? k - total : k]!.spans * STATIONS;
      for (let i = Math.max(0, Math.ceil((a - k) * n)), last = Math.min(n, Math.floor((b - k) * n)); i <= last; i++) out.push(slice(k + i / n));
    }
    return out;
  };
  /** Whether every section from `a` to `b` lies ahead of those before it. */
  const ahead = (a: number, b: number): boolean => inOrder(inside(a, b), a, b) && inOrder(stations(a, b), a, b);
  const inOrder = (all: readonly Slice[], a: number, b: number): boolean => {
    const mid = slice((a + b) / 2).normal;
    const tilt = all.reduce((most, s) => Math.max(most, Math.acos(Math.min(1, dot(s.normal, mid)))), 0);
    if (!(tilt < Math.PI / 3)) return false;
    // A little more than the tilt seen, for the sections between those looked at.
    const least = Math.sin(1.5 * tilt) + 1e-12;
    return all.every((s) => s.speed().every((v) => dot(v, mid) > least));
  };
  const spreads = new Map<string, number>();
  /** How far the sections from `a` to `b` are from the middle one, at the most: by the coarse outline, since no point of a
   *  section moves further than the furthest corner of an outline round it. */
  const spread = (a: number, b: number): number => {
    const key = `${a},${b}`, seen = spreads.get(key);
    if (seen !== undefined) return seen;
    const mid = slice((a + b) / 2).round;
    const most = 1.1 * [...inside(a, b), ...stations(a, b)].reduce((far, s) => s.round.reduce((f, q, i) => Math.max(f, len3(sub(q, mid[i]!))), far), 0);
    spreads.set(key, most);
    return most;
  };
  let pairs = 0;
  const meet = "the sweep crosses itself: two stretches of it run into or touch each other; use a smaller profile, less twist or a path that keeps clear of itself";
  const pair = (a: number, b: number, c: number, d: number): boolean => {
    if (ahead(a, d) || (m.closed && ahead(c, total + b))) return true;
    const near = spread(a, b), far = spread(c, d);
    if (apart(slice((a + b) / 2).at(), slice((c + d) / 2).at(), near + far)) return true;
    if (near + far < CLEAR_MM || ++pairs > MAX_PAIRS) return false;
    if (near >= far) { const x = (a + b) / 2; return pair(a, x, c, d) && pair(x, b, c, d); }
    const x = (c + d) / 2;
    return pair(a, b, c, x) && pair(a, b, x, d);
  };
  const alone = (a: number, b: number): boolean => {
    if (ahead(a, b)) return true;
    if (spread(a, b) < CLEAR_MM) return false;
    const x = (a + b) / 2;
    return alone(a, x) && alone(x, b) && pair(a, x, x, b);
  };
  if (alone(0, total)) return null;
  return pairs > MAX_PAIRS ? "the sweep passes so close to itself that the kernel cannot tell in reasonable time whether it touches; use a smaller profile or a path that keeps further from itself" : meet;
}

/** Whether the hulls of two sets of points are more than `gap` apart (Gilbert's distance algorithm; false when it does not
 *  settle it, so the caller looks closer). */
export function apart(a: readonly Vec3[], b: readonly Vec3[], gap: number): boolean {
  const furthest = (of: readonly Vec3[], way: Vec3) => of.reduce((best, q) => (dot(q, way) > dot(best, way) ? q : best));
  let z = sub(b[0]!, a[0]!);
  for (let i = 0; i < 40; i++) {
    const l = len3(z);
    if (l <= gap) return false;
    const u = scale(z, 1 / l), p = sub(furthest(b, scale(u, -1)), furthest(a, u));
    if (dot(p, u) > gap) return true;
    const d = sub(p, z), dd = dot(d, d);
    if (!(dd > 0)) return false;
    z = add(z, d, Math.min(1, Math.max(0, -dot(z, d) / dd)));
  }
  return false;
}

/** Whether a loop is one circle about the path's direction where it starts: a twist turns it onto itself. */
export function turnsOntoItself(pieces: readonly SpacePiece[], frame: Frame, loop: ProfileLoop): boolean {
  const s = loop.segments[0]!;
  if (loop.segments.length !== 1 || s.kind !== "circle") return false;
  const at = curveJets(pieces[0]!, 0), t = unit(at.d1);
  const c = sub(add(add(frame.origin, frame.xDir, s.center[0]), frame.yDir, s.center[1]), at.p);
  return len3(cross(c, t)) <= 1e-9 * (1 + s.r) && len3(cross(unit(frame.normal), t)) < 1e-6;
}

/**
 * The section's frame where the sweep starts. A profile drawn part-way along the path is the section there as the plain
 * sweep carries it, so it is taken back along the path untwisted, and the twist runs from the path's start (upstream
 * at_path_start). `centre`: the middle of the profile, which picks between the places the path crosses its plane.
 */
export function atPathStart(pieces: readonly SpacePiece[], orientation: SweepOrientation, frame: Frame, centre: Vec3): Frame | string {
  const n = unit(frame.normal), height = (q: Vec3) => dot(sub(q, frame.origin), n);
  const total = pieces.reduce((s, p) => s + lengthBetween(p, 0, 1), 0);
  if (Math.abs(height(curveJets(pieces[0]!, 0).p)) <= Math.max(total * 1e-9, 1e-9)) return frame;
  let best: { piece: number; w: number; far: number } | null = null, nearest: { piece: number; w: number; far: number } = { piece: 0, w: 0, far: Infinity };
  const point = (k: number, w: number) => curveJets(pieces[k]!, w).p;
  pieces.forEach((_, k) => {
    for (let i = 0; i < 32; i++) {
      let lo = i / 32, hi = (i + 1) / 32;
      const a = height(point(k, lo)), b = height(point(k, hi));
      for (const w of [lo, hi]) { const far = len3(sub(point(k, w), centre)); if (far < nearest.far) nearest = { piece: k, w, far }; }
      if (a * b > 0 || (a === 0 && i > 0)) continue;
      for (let j = 0; j < 60; j++) { const mid = (lo + hi) / 2; if (height(point(k, mid)) < 0 === a < b) lo = mid; else hi = mid; }
      const w = (lo + hi) / 2, far = len3(sub(point(k, w), centre));
      if (!best || far < best.far) best = { piece: k, w, far };
    }
  });
  if (!best) {
    // No crossing: the point of the path nearest the profile.
    const { piece, w } = nearest;
    let lo = Math.max(0, w - 1 / 32), hi = Math.min(1, w + 1 / 32);
    for (let j = 0; j < 60; j++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (len3(sub(point(piece, a), centre)) < len3(sub(point(piece, b), centre))) hi = b; else lo = a; }
    best = { piece, w: (lo + hi) / 2, far: 0 };
  }
  const at = best as { piece: number; w: number };
  // The untwisted frame along the path up to there.
  const cut = pieces.slice(0, at.piece + 1);
  if (orientation === "perpendicular" && cut.some((p, i) => i > 0 && turnBetween(tangentOf(cut[i - 1]!, 1), tangentOf(p, 0)) > CORNER_TURN)) {
    // Round corners a section turns as the path does.
    return cut.reduceRight((f, p, i) => {
      const back = carriedFrame(p, f, i === at.piece ? at.w : 1, 0);
      return i ? turnedFrame(back, pieceStart(p), tangentOf(p, 0), tangentOf(cut[i - 1]!, 1)) : back;
    }, frame);
  }
  const plain = twistMotion(cut, orientation, 0, 0);
  if (typeof plain === "string") return plain;
  const piece = cut[at.piece]!, there = curveJets(piece, at.w), t = orientation === "parallel" ? plain.start.e[0] : unit(there.d1);
  const from = plain.pieces[at.piece]!.states[0]!;
  let r: Vec3;
  if (orientation === "parallel") r = plain.start.e[1];
  else if (typeof orientation === "object") { const d = unit(orientation.direction); r = unit(add(d, t, -dot(d, t))); }
  else { r = from.e[1][0]; for (let i = 0; i < 64; i++) r = carried(piece, r, (at.w * i) / 64, (at.w * (i + 1)) / 64); }
  const e = [t, r, cross(t, r)] as const, back = (v: Vec3): Vec3 => combine(...plain.start.e, [dot(v, e[0]), dot(v, e[1]), dot(v, e[2])]);
  return { origin: add(plain.start.p, back(sub(frame.origin, there.p))), xDir: back(frame.xDir), yDir: back(frame.yDir), normal: back(frame.normal) };
}

/** Where a path bends more tightly than a section swept along it allows. */
export interface FoldingBend {
  readonly at: Vec3;
  /** The path's radius of curvature there. */
  readonly radius: number;
  /** How far the section reaches from the path towards the inside of the bend, square to the path. */
  readonly reach: number;
  /** The most it may reach there: `radius` for a section square to the path, less for a tilted one, which folds sooner. */
  readonly allowed: number;
}

/** Stations a curved piece of the path is read at by foldingBend (upstream BEND_STATIONS). */
const BEND_STATIONS = 256;

/** The middle of a loop's area, in space. */
export function centreOf(loop: ProfileLoop, frame: Frame): Vec3 {
  const { area, moment } = areaOf(sectionCurves(loop));
  return add(add(frame.origin, frame.xDir, moment[0] / area), frame.yDir, moment[1] / area);
}

/** The section's outlines as points: enough on a curve to miss less than a thousandth of its size. */
export function outlinePoints(loops: readonly ProfileLoop[]): Vec2[][] {
  return loops.map((loop) => sectionCurves(loop).flatMap((c) => {
    const all = sectionPolygon([c]), step = Math.max(1, Math.floor(all.length / 48));
    return all.filter((_, i) => i % step === 0);
  }));
}

/** The least and the most of a value linear in the plane over a circle, from its values at the centre and at the ends of two
 *  radii square to each other. */
function circleSpan([centre, x, y]: readonly number[]): [number, number] {
  const far = Math.hypot(x! - centre!, y! - centre!);
  return [centre! - far, centre! + far];
}

/**
 * The bend of the path at which a section swept along it, turning with it, folds back through itself, the worst of them
 * (upstream cad-geom path.rs folding_bend, #39597, Apache-2.0, see NOTICE and ATTRIBUTION.md, which reads free-form bends only). A point of the section carried at
 * the offsets a along the path's direction T and o across it moves through the section's plane (normal n) as
 * 1 − κ·(o − a·n⊥/n_T): it turns back where κ times its offset towards the inside of the bend exceeds one. The section
 * folds where that holds for part of it and not for the rest; reaching outwards it never does. Along a path in one plane
 * the offsets stay as they are round corners too; along any other the smooth motion carries them. Null when no bend
 * folds it, and for a section kept parallel or turned toward a direction that is not square to the path's plane.
 */
export function foldingBend(pieces: readonly SpacePiece[], orientation: SweepOrientation, frame: Frame, loops: readonly ProfileLoop[]): FoldingBend | null {
  if (orientation === "parallel") return null;
  const jets = pieces.map((p) => Array.from({ length: p.kind === "line" ? 1 : BEND_STATIONS + 1 }, (_, i) => curveJets(p, i / BEND_STATIONS)));
  const all = jets.flat().filter((j) => len3(j.d1) > 1e-9);
  const bend = (j: { d1: Vec3; d2: Vec3 }) => len3(cross(j.d1, j.d2)) / len3(j.d1) ** 3;
  const bent = all.reduce((a, b) => (bend(b) > bend(a) ? b : a));
  if (!(bend(bent) > 1e-9)) return null;
  const up = unit(cross(bent.d1, bent.d2)), flat = all.every((j) => Math.abs(dot(unit(j.d1), up)) < 1e-6);
  if (typeof orientation === "object" && !(flat && len3(cross(unit(orientation.direction), up)) < 1e-6)) return null;
  const start = atPathStart(pieces, orientation, frame, centreOf(loops[0]!, frame));
  if (typeof start === "string") return null;
  const n = unit(start.normal), from = curveJets(pieces[0]!, 0), t0 = unit(from.d1);
  const stations: { p: Vec3; k: Vec3; axes: readonly [Vec3, Vec3] }[] = [];
  let axes: readonly [Vec3, Vec3];
  if (flat) {
    axes = [cross(up, t0), up];
    for (const j of all) {
      const t = unit(j.d1), across = add(j.d2, t, -dot(j.d2, t));
      stations.push({ p: j.p, k: scale(across, 1 / dot(j.d1, j.d1)), axes: [cross(up, t), up] });
    }
  } else {
    const m = twistMotion(pieces, orientation, 0, sectionReach(loops, start, from.p));
    if (typeof m === "string") return null;
    axes = [m.start.e[1], m.start.e[2]];
    for (const s of m.pieces.flatMap((p) => p.states)) stations.push({ p: s.p[0], k: scale(s.e[0][1], 1 / len3(s.p[1])), axes: [s.e[1][0], s.e[2][0]] });
  }
  const through = dot(n, t0);
  if (Math.abs(through) < 1e-6) return null;
  const lean: Vec2 = [dot(n, axes[0]) / through, dot(n, axes[1]) / through];
  const offsets = (q: Vec2) => {
    const d = sub(add(add(start.origin, start.xDir, q[0]), start.yDir, q[1]), from.p), along = dot(d, t0);
    const o: Vec2 = [dot(d, axes[0]), dot(d, axes[1])];
    return { o, folds: [o[0] - along * lean[0], o[1] - along * lean[1]] as const };
  };
  // A circle by its centre and two of its radii, exactly: both offsets are linear in the section.
  const only = loops[0]!.segments[0]!, round = only.kind === "circle" ? { center: only.center, r: only.r } : null;
  const points = (round ? ([[0, 0], [round.r, 0], [0, round.r]] as const).map(([x, y]): Vec2 => [round.center[0] + x, round.center[1] + y]) : outlinePoints(loops.slice(0, 1))[0]!).map(offsets);
  // The motion of a path in space is worked out in steps, so a bend that only just folds is let through.
  const slack = flat ? 1e-6 : 1e-3;
  let worst: (FoldingBend & { far: number }) | null = null;
  for (const s of stations) {
    const curve = len3(s.k);
    if (!(curve > 1e-12)) continue;
    const inward: Vec2 = [dot(s.k, s.axes[0]) / curve, dot(s.k, s.axes[1]) / curve];
    const folds = points.map((p) => p.folds[0] * inward[0] + p.folds[1] * inward[1]), across = points.map((p) => p.o[0] * inward[0] + p.o[1] * inward[1]);
    const [least, most] = round ? circleSpan(folds) : [Math.min(...folds), Math.max(...folds)], reach = round ? circleSpan(across)[1] : Math.max(...across);
    const far = curve * most;
    if (far > 1 + slack && curve * least < 1 && (!worst || far > worst.far * (1 + 1e-9))) worst = { far, at: s.p, radius: 1 / curve, reach, allowed: reach / curve / most };
  }
  return worst;
}

/** Whether a path comes within `near` of itself after turning by a right angle or more on the way: a sweep that no bend
 *  folds meets itself nowhere else. Read at places along the path, the way between two of them counted as near. */
function comesBack(pieces: readonly SpacePiece[], near: number): boolean {
  const at: { p: Vec3; step: number; turned: number }[] = [];
  let turning = 0, before: Vec3 | null = null;
  for (const piece of pieces) {
    const n = piece.kind === "line" ? 1 : 16;
    for (let i = 0; i <= n; i++) {
      const { p, d1 } = curveJets(piece, i / n), t = unit(d1), from = at.at(-1);
      if (before) turning += Math.atan2(len3(cross(before, t)), dot(before, t));
      // The arc between two places is a little longer than its chord.
      at.push({ p, step: from ? 1.1 * len3(sub(p, from.p)) : 0, turned: turning });
      before = t;
    }
  }
  return at.some((a, i) => at.some((b, j) => j > i && b.turned - a.turned > Math.PI / 2 - 0.2 && len3(sub(a.p, b.p)) <= near + a.step + b.step));
}

/** The most sections runsIntoItself looks for in the rest of the sweep. */
const MEETING_SECTIONS = 256;

/**
 * Whether a sweep runs into itself: a point on the outline of one of its sections lies inside another section, by more
 * than a hundredth of the section's reach, so the place is swept twice (upstream sweep_clearance.rs, #34650, which looks
 * at the end sections of a path that comes back). Only an overlap found says so: parts that touch decide nothing, nor does
 * a path with corners, whose runs are asked about one by one (mitredPath).
 */
export function runsIntoItself(pieces: readonly SpacePiece[], orientation: SweepOrientation, frame: Frame, loops: readonly ProfileLoop[]): boolean {
  if (orientation === "parallel" || (pieces.length === 1 && pieces[0]!.kind === "line")) return false;
  const start = atPathStart(pieces, orientation, frame, centreOf(loops[0]!, frame));
  if (typeof start === "string") return false;
  const reach = sectionReach(loops, start, pieceStart(pieces[0]!));
  if (!comesBack(pieces, 2 * reach)) return false;
  const m = twistMotion(pieces, orientation, 0, reach);
  if (typeof m === "string") return false;
  const outlines = outlinePoints(loops), points = outlines.flat().map((q) => toStart(m, start, q)), normal = sectionNormal(m, start);
  // Long straight pieces have few stations: the way from one to the next counts as reach.
  const states = m.pieces.flatMap((p, i) => (i ? p.states.slice(1) : p.states)), steps = states.map((s, i) => (i ? len3(sub(s.p[0], states[i - 1]!.p[0])) : 0));
  const normals = states.map((s) => normalAt(s, normal)), margin = Math.max(CLEAR_MM, 0.01 * reach);
  /** Where a point of the world lies in the section at a station, in the section's own sketch. */
  const inSection = (s: State, w: Vec3): Vec2 => {
    const d = sub(w, s.p[0]), at = sub(add(m.start.p, combine(...m.start.e, [dot(d, s.e[0][0]), dot(d, s.e[1][0]), dot(d, s.e[2][0])])), start.origin);
    return [dot(at, start.xDir), dot(at, start.yDir)];
  };
  const within = (q: Vec2): boolean =>
    insidePolygon(q, outlines[0]!) && !outlines.slice(1).some((h) => insidePolygon(q, h)) && outlines.every((o) => o.every((a, i) => {
      const b = o[(i + 1) % o.length]!, x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y;
      const u = l > 0 ? Math.min(1, Math.max(0, ((q[0] - a[0]) * x + (q[1] - a[1]) * y) / l)) : 0;
      return Math.hypot(q[0] - a[0] - u * x, q[1] - a[1] - u * y) > margin;
    }));
  const every = Math.max(1, Math.ceil(states.length / MEETING_SECTIONS));
  for (const here of states.filter((_, k) => k % every === 0 || k === states.length - 1)) {
    const world = points.map((c) => carry(here, c));
    for (let i = 1; i < states.length; i++) {
      if (len3(sub(states[i]!.p[0], here.p[0])) > 2 * reach + steps[i]!) continue;
      const [a, b] = [states[i - 1]!, states[i]!];
      for (const w of world) {
        const f = dot(sub(w, a.p[0]), normals[i - 1]!) - dot(points[0]!, normal), g = dot(sub(w, b.p[0]), normals[i]!) - dot(points[0]!, normal);
        if (f === g || f * g > 0) continue;
        const p = inSection(a, w), q = inSection(b, w), u = f / (f - g);
        if (within([p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1])])) return true;
      }
    }
  }
  return false;
}
