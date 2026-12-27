// A path a point or a plane is placed along (construct.point.along_path, construct.plane.along_path), and where a curve
// crosses a plane (construct.point.edge_plane): an edge's or a sketch curve's exact pieces, read by arc length, and the
// chain of curves that runs on smoothly from the picked one. Plain arithmetic on SpacePiece, no kernel.
//
// Ported from solidcraft at 0b976da3: crates/doc/src/construct.rs (chain_order, path_at, piece_at, curve_plane; MIT OR
// Apache-2.0, taken under MIT), and from its solidcore/ (Apache-2.0 only, rewritten here in TypeScript) solidcore-kernel's
// datum/curve.rs (point_along_curves) and cad-geom's chain.rs (tangent_chain_order_with). See NOTICE and ATTRIBUTION.md.

import { bezierPoint, bezierVelocity } from "../geom/bezier.js";
import { DATUM_LINEAR, planeFromNormal, planesMeet, planesParallel, type Line3 } from "../geom/datum.js";
import type { Frame, Vec3 } from "../geom/types.js";
import { cross, dist3, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import { pieceEnd, piecePoint, pieceStart, pieceTangent, reversePiece } from "../kernel/spacePath.js";
import type { SpacePiece } from "../kernel/types.js";

const RAD = Math.PI / 180;

/** The 8-point Gauss–Legendre rule on [-1, 1]: half its places and weights, the other half mirrored. */
const GAUSS: readonly (readonly [number, number])[] = [
  [0.1834346424956498, 0.362683783378362], [0.525532409916329, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763],
];

/** The length of a Bézier piece between two of its parameters, to rounding: halved until the halves agree. */
function bezierLength(p: Extract<SpacePiece, { kind: "bezier" }>, from: number, to: number): number {
  const over = (a: number, b: number) => {
    const m = (a + b) / 2, h = (b - a) / 2;
    return h * GAUSS.reduce((sum, [x, w]) => sum + w * (len3(bezierVelocity(p.points, p.weights, m - h * x)) + len3(bezierVelocity(p.points, p.weights, m + h * x))), 0);
  };
  const halved = (a: number, b: number, whole: number, depth: number): number => {
    const m = (a + b) / 2, left = over(a, m), right = over(m, b);
    return depth <= 0 || Math.abs(left + right - whole) <= 1e-13 * (1 + whole) ? left + right : halved(a, m, left, depth - 1) + halved(m, b, right, depth - 1);
  };
  return from === to ? 0 : halved(from, to, over(from, to), 20);
}

/** A piece's length along its curve, exact for lines and arcs. */
export function exactLength(p: SpacePiece): number {
  if (p.kind === "line") return dist3(p.from, p.to);
  if (p.kind === "arc") return p.radius * (p.end - p.start) * RAD;
  return bezierLength(p, 0, 1);
}

/** The parameter of `p` (0 to 1) at `along` mm from its start. */
function parameterAt(p: SpacePiece, along: number, length: number): number {
  if (!(length > 0)) return 0;
  if (p.kind !== "bezier") return along / length;
  if (along >= length) return 1;
  let lo = 0, hi = 1, t = along / length;
  for (let i = 0; i < 60; i++) {
    const off = bezierLength(p, 0, t) - along;
    if (Math.abs(off) <= 1e-13 * (1 + length)) break;
    if (off > 0) hi = t;
    else lo = t;
    const speed = len3(bezierVelocity(p.points, p.weights, t)), next = t - off / speed;
    t = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return t;
}

/** Where a path is at some place along it, and the unit direction it runs there. */
export interface PathPlace {
  readonly at: Vec3;
  readonly along: Vec3;
}

/** A path measured once, to be read anywhere. */
export class MeasuredPath {
  private readonly lengths: readonly number[];
  readonly length: number;

  constructor(readonly pieces: readonly SpacePiece[]) {
    this.lengths = pieces.map(exactLength);
    this.length = this.lengths.reduce((a, b) => a + b, 0);
  }

  /** The place a fraction `t` (0 to 1) of the way along, by length. */
  at(t: number): PathPlace {
    let left = t * this.length;
    let k = 0;
    while (k < this.pieces.length - 1 && left > this.lengths[k]!) left -= this.lengths[k++]!;
    const p = this.pieces[k]!, u = Math.min(1, Math.max(0, parameterAt(p, left, this.lengths[k]!)));
    const v = p.kind === "bezier" ? unit3(bezierVelocity(p.points, p.weights, u)) : pieceTangent(p, u);
    return { at: piecePoint(p, u), along: len3(v) > 0 ? v : pieceTangent(p, u) };
  }
}

/** A curve a chain may take: its ends, and the way it runs at each. */
export interface CurveEnds {
  readonly start: Vec3;
  readonly startDir: Vec3;
  readonly end: Vec3;
  readonly endDir: Vec3;
}

/** The ends of pieces that run end to end. */
export function endsOf(pieces: readonly SpacePiece[]): CurveEnds {
  const a = pieces[0]!, z = pieces[pieces.length - 1]!;
  return { start: pieceStart(a), startDir: pieceTangent(a, 0), end: pieceEnd(z), endDir: pieceTangent(z, 1) };
}

/** Within this angle one curve runs on into the next (upstream TANGENT_CHAIN). */
const SMOOTH = Math.cos(2 * RAD);

/** How far apart two ends at `p` may lie and be one place (upstream point_tolerance). */
const joint = (p: Vec3): number => Math.max(1e-6 * (1 + len3(p)), DATUM_LINEAR);

/**
 * The curves that run on smoothly from `curves[picked]`, in walking order, each with whether it runs against its own
 * direction: from the far end behind it, through it the way it runs, to the far end ahead. A closed chain starts on the
 * picked curve. "branches" where two curves run on from one place: which way round it goes would be a guess.
 */
export function tangentChain(curves: readonly CurveEnds[], picked: number): { readonly k: number; readonly reversed: boolean }[] | "branches" {
  const taken = new Set([picked]);
  const walk = (from: Vec3, dir: Vec3): { k: number; reversed: boolean }[] | null => {
    const out: { k: number; reversed: boolean }[] = [];
    let at = from, along = dir;
    for (;;) {
      const on = curves.flatMap((c, k) => {
        if (taken.has(k)) return [];
        const found: { k: number; reversed: boolean }[] = [];
        if (dist3(c.start, at) <= joint(at) && dot(c.startDir, along) >= SMOOTH) found.push({ k, reversed: false });
        if (dist3(c.end, at) <= joint(at) && -dot(c.endDir, along) >= SMOOTH) found.push({ k, reversed: true });
        return found;
      });
      if (!on.length) return out;
      if (on.length > 1) return null;
      const next = on[0]!, c = curves[next.k]!;
      taken.add(next.k);
      out.push(next);
      [at, along] = next.reversed ? [c.start, scale(c.startDir, -1)] : [c.end, c.endDir];
    }
  };
  const own = curves[picked]!;
  // A curve that closes on itself is the whole path.
  if (dist3(own.start, own.end) <= joint(own.start) && dot(own.startDir, own.endDir) >= SMOOTH) return [{ k: picked, reversed: false }];
  const ahead = walk(own.end, own.endDir);
  const behind = ahead && walk(own.start, scale(own.startDir, -1));
  if (!ahead || !behind) return "branches";
  return [...behind.reverse().map((m) => ({ k: m.k, reversed: !m.reversed })), { k: picked, reversed: false }, ...ahead];
}

/** Pieces run the other way. */
export const reversePieces = (pieces: readonly SpacePiece[]): SpacePiece[] => [...pieces].reverse().map(reversePiece);

/** The parameters in [0, 1] where a polynomial in Bernstein form changes sign, or turns round within `near` of zero (as
 *  `value` reads it), each once. */
function bernsteinZeros(c: readonly number[], value: (t: number) => number, near: number): number[] {
  const at = (coefs: readonly number[], t: number): number => {
    let h = [...coefs];
    while (h.length > 1) h = h.slice(1).map((b, i) => h[i]! * (1 - t) + b * t);
    return h[0]!;
  };
  // Between two places its slope changes sign the polynomial only rises or only falls, so it holds one zero at most.
  const changes = (coefs: readonly number[], f: (t: number) => number, tol: number): number[] => {
    if (coefs.length < 2) return [];
    const slope = coefs.slice(1).map((b, i) => (b - coefs[i]!) * (coefs.length - 1));
    const stops = [0, ...changes(slope, (t) => at(slope, t), 0), 1];
    const out: number[] = [];
    stops.forEach((t, i) => {
      if (Math.abs(f(t)) <= tol) out.push(t);
      const b = stops[i + 1];
      if (b === undefined || Math.abs(f(t)) <= tol || Math.abs(f(b)) <= tol || f(t) > 0 === f(b) > 0) return;
      let lo = t, hi = b;
      const rises = f(b) > 0;
      for (let k = 0; k < 100 && hi - lo > 1e-15; k++) {
        const m = (lo + hi) / 2;
        if (f(m) > 0 === rises) hi = m;
        else lo = m;
      }
      out.push((lo + hi) / 2);
    });
    return out;
  };
  return changes(c, value, near);
}

/** Where pieces cross or touch a plane, in their order, each place once; null when a piece lies in it. */
export function planeCrossings(pieces: readonly SpacePiece[], plane: Frame): Vec3[] | null {
  const height = (p: Vec3) => dot(sub(p, plane.origin), plane.normal);
  const out: Vec3[] = [];
  const found = (p: Vec3) => {
    if (!out.some((q) => dist3(p, q) <= 1e-4)) out.push(p);
  };
  for (const p of pieces) {
    if (p.kind === "arc") {
      const c = height(p.center), a = p.radius * dot(p.x, plane.normal), b = p.radius * dot(p.y, plane.normal), swing = Math.hypot(a, b);
      if (swing <= DATUM_LINEAR) {
        if (Math.abs(c) <= DATUM_LINEAR) return null;
        continue;
      }
      if (Math.abs(c) > swing + DATUM_LINEAR) continue;
      const top = Math.atan2(b, a), off = Math.abs(Math.abs(c) - swing) <= DATUM_LINEAR ? (c < 0 ? 0 : Math.PI) : Math.acos(-c / swing);
      const slack = DATUM_LINEAR / p.radius / RAD;
      for (const angle of [top - off, top + off]) {
        const from = angle / RAD - p.start, turned = ((from % 360) + 360) % 360, sweep = p.end - p.start;
        const on = turned <= sweep + slack ? turned : turned >= 360 - slack ? 0 : null;
        if (on !== null) found(piecePoint(p, Math.min(1, on / sweep)));
      }
      continue;
    }
    const points = p.kind === "line" ? [p.from, p.to] : p.points, weights = p.kind === "line" ? undefined : p.weights;
    const heights = points.map(height);
    if (heights.every((h) => Math.abs(h) <= DATUM_LINEAR)) return null;
    for (const t of bernsteinZeros(heights.map((h, i) => h * (weights?.[i] ?? 1)), (t) => height(bezierPoint(points, weights, t)), DATUM_LINEAR)) found(bezierPoint(points, weights, t));
  }
  return out;
}

/** The places a circle about the line `axis` crosses a plane, in order along the line where the circle's own plane meets
 *  it: where the circle's curve starts can change when the model does, and the order must not. */
export function inCircleOrder(points: readonly Vec3[], axis: Line3, plane: Frame): readonly Vec3[] {
  const own = planeFromNormal(axis.origin, axis.dir);
  if (planesParallel(own, plane)) return points;
  const l = planesMeet(own, plane), place = (q: Vec3) => dot(sub(q, l.origin), l.dir);
  return [...points].sort((a, b) => place(a) - place(b));
}

/** The circle all of `pieces` run on, as its axis through its centre; null when they run on none. */
export function circleOf(pieces: readonly SpacePiece[]): Line3 | null {
  const a = pieces[0];
  if (a?.kind !== "arc") return null;
  const dir = cross(a.x, a.y);
  const same = pieces.every((p) => p.kind === "arc" && dist3(p.center, a.center) <= DATUM_LINEAR && Math.abs(p.radius - a.radius) <= DATUM_LINEAR && Math.abs(dot(cross(p.x, p.y), dir)) > 1 - 1e-9);
  return same ? { origin: a.center, dir } : null;
}

/** A piece where the rigid map (`point`, `dir`) puts it. */
export function placedPiece(p: SpacePiece, point: (v: Vec3) => Vec3, dir: (v: Vec3) => Vec3): SpacePiece {
  if (p.kind === "line") return { ...p, from: point(p.from), to: point(p.to) };
  if (p.kind === "arc") return { ...p, center: point(p.center), x: dir(p.x), y: dir(p.y) };
  return { ...p, points: p.points.map(point) };
}
