// Adapted from solidcraft crates/doc/src/eval.rs (path_points, path_segments_at, chain_order,
// from_profile_on_closed_path) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md).
//
// The path a sweep or a pipe follows, from sketch curves and 3D wires: each curve as pieces in space, then the curves
// chained end to end. A path with any 3D wire in it chains greedily within 1e-3 mm from its first free end; an
// all-planar one keeps the order it was listed in (chain_order) and chains within 1e-5 mm.

import { splitRationalBezier } from "../geom/bezier.js";
import { framePoint, frameDir, toWorld } from "../geom/frame.js";
import { cross } from "../geom/vec3.js";
import { dist3, pieceEnd, pieceFrom, pieceLength, piecePoint, pieceStart, pieceTo, reversePiece } from "../kernel/spacePath.js";
import type { Frame, ProfileSegment, SpacePiece, SweepOrientation, Vec3 } from "../kernel/types.js";
import { MODEL_RANGE_MM, type SketchModel } from "../sketch/model.js";
import { wireById, type SketchWire } from "../sketch/wire.js";
import { curvePieces } from "./engrave.js";
import { arcSweep, controlBeziers, fitBeziers } from "../sketch/wireGeom.js";

/** Upstream's bound on a path's curves (eval.rs: "the path needs 1…1000 curves"). */
export const MAX_PATH_CURVES = 1000;

/** How far apart the ends of a wire path's curves may be and still join (upstream path_points `tol`). */
export const WIRE_JOINT = 1e-3;

/** How far apart the ends of an all-planar path's curves may be and still join (upstream path_segments_at JOINT). */
export const PLANAR_JOINT = 1e-5;

/** A curve of a path: its pieces in space as drawn, and whether it is a 3D wire. */
export interface PathCurve {
  readonly id: string;
  readonly pieces: readonly SpacePiece[];
  readonly wire: boolean;
}

/** A sketch curve's pieces (engrave.ts curvePieces, in sketch coordinates) lifted into space through the sketch's
 *  frame, exactly: lines, arcs and circles on their circle, free-form pieces as their Bézier pieces. */
export function planarPieces(segs: readonly ProfileSegment[], frame: Frame): SpacePiece[] {
  const n = frame.normal;
  return segs.flatMap((s): SpacePiece[] => {
    switch (s.kind) {
      case "line": return [{ kind: "line", from: toWorld(frame, s.from), to: toWorld(frame, s.to), curveId: s.curveId }];
      case "circle": {
        const y: Vec3 = s.cw ? [-frame.yDir[0], -frame.yDir[1], -frame.yDir[2]] : frame.yDir;
        return [{ kind: "arc", center: toWorld(frame, s.center), x: frame.xDir, y, radius: s.r, start: 0, end: 360, curveId: s.curveId }];
      }
      case "arc": {
        const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
        const u: [number, number] = [(s.from[0] - s.center[0]) / r, (s.from[1] - s.center[1]) / r];
        const v: [number, number] = [(s.to[0] - s.center[0]) / r, (s.to[1] - s.center[1]) / r];
        // The angle from `from` to `to` the way the arc runs, in (0, 360] degrees.
        const turn = (Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) * (s.ccw ? 1 : -1) * 180) / Math.PI;
        const sweep = turn <= 0 ? turn + 360 : turn;
        const x: Vec3 = [u[0] * frame.xDir[0] + u[1] * frame.yDir[0], u[0] * frame.xDir[1] + u[1] * frame.yDir[1], u[0] * frame.xDir[2] + u[1] * frame.yDir[2]];
        const y = cross(s.ccw ? n : [-n[0], -n[1], -n[2]], x);
        return [{ kind: "arc", center: toWorld(frame, s.center), x, y, radius: r, start: 0, end: sweep, curveId: s.curveId }];
      }
      case "bezier":
        return s.pieces.map((p, k) => ({ kind: "bezier" as const, points: p.map((q) => toWorld(frame, q)), ...(s.weights ? { weights: [...s.weights[k]!] } : {}), curveId: s.curveId }));
    }
  });
}

/**
 * A 3D wire's pieces in world coordinates (upstream path_points' per-curve match, in its order): an exact arc on its
 * circle, a control point spline as its Bézier pieces, a fit point spline as its Catmull–Rom pieces, a promoted curve as
 * its exact pieces, anything else (a line, a polyline) as its straight runs. `place` is the wire's component placement
 * (null in the root); a world-space wire is taken as it is. A string says why the wire makes no path.
 */
export function wirePieces(w: SketchWire, place: Frame | null): SpacePiece[] | string {
  const at = (q: Vec3): Vec3 => (place && w.space !== "world" ? framePoint(place, q) : [q[0], q[1], q[2]]);
  const turn = (v: Vec3): Vec3 => (place && w.space !== "world" ? frameDir(place, v) : [v[0], v[1], v[2]]);
  const id = w.id;
  if (w.arc) {
    const a = w.arc;
    if (!(a.radius > 0)) return "a 3D arc of no radius";
    const u: Vec3 = [(a.start[0] - a.center[0]) / a.radius, (a.start[1] - a.center[1]) / a.radius, (a.start[2] - a.center[2]) / a.radius];
    const y: Vec3 = [a.normal[1] * u[2] - a.normal[2] * u[1], a.normal[2] * u[0] - a.normal[0] * u[2], a.normal[0] * u[1] - a.normal[1] * u[0]];
    return [{ kind: "arc", center: at(a.center), x: turn(u), y: turn(y), radius: a.radius, start: 0, end: arcSweep(a), curveId: id }];
  }
  if (w.control) {
    const spans = controlBeziers(w.fit, w.control.degree);
    if (!spans.length) return `3D control point spline \`${id}\` has no curve`;
    return spans.map((p) => ({ kind: "bezier", points: p.map(at), curveId: id }));
  }
  if (w.fit.length >= 3) {
    const spans = fitBeziers(w.fit);
    if (!spans) return "the 3D sketch spline is not finite";
    return spans.map((p) => ({ kind: "bezier", points: p.map(at), curveId: id }));
  }
  if (w.exact?.length) {
    return w.exact.map((e): SpacePiece => (e.type === "circle"
      ? { kind: "arc", center: at(e.origin), x: turn(e.x), y: turn(e.y), radius: e.radius, start: e.interval[0], end: e.interval[1], curveId: id }
      : { kind: "bezier", points: e.points.map(at), ...(e.weights ? { weights: [...e.weights] } : {}), curveId: id }));
  }
  const pts = w.pts.map(at);
  const out: SpacePiece[] = [];
  for (let i = 1; i < pts.length; i++) {
    const from = out.length ? (out[out.length - 1] as { to: Vec3 }).to : pts[0]!;
    if (dist3(from, pts[i]!) > 1e-9) out.push({ kind: "line", from, to: pts[i]!, curveId: id });
  }
  return out;
}

const curveStart = (c: PathCurve): Vec3 => pieceStart(c.pieces[0]!);
const curveEnd = (c: PathCurve): Vec3 => pieceEnd(c.pieces[c.pieces.length - 1]!);
const reversed = (c: PathCurve): PathCurve => ({ ...c, pieces: [...c.pieces].reverse().map(reversePiece) });

/**
 * The curves chained end to end into one path, from `start` (a sweep's profile centroid; null for a pipe, which has no
 * profile). A path with a 3D wire in it begins at the free end nearest `start` (the first free curve for a pipe) and
 * walks on to the nearest end each time (path_points); an all-planar path keeps its listed order where it is end to end
 * already, else chain_order's (path_segments_at). Each joint is made exact where a piece can move onto its neighbour
 * (a line's or a Bézier piece's end; an arc stays on its circle). A string says why the curves make no path.
 */
export function chainPath(curves: readonly PathCurve[], start: Vec3 | null): SpacePiece[] | string {
  const usable = curves.filter((c) => c.pieces.length > 0);
  if (!usable.length || curves.length > MAX_PATH_CURVES) return `the path needs 1…${MAX_PATH_CURVES} curves`;
  const wire = usable.some((c) => c.wire);
  const chained = wire ? chainWires(usable, start) : chainPlanar(usable, start);
  if (typeof chained === "string") return chained;
  return joined(chained, wire ? WIRE_JOINT : PLANAR_JOINT);
}

/** Upstream path_points' chaining: the first free curve nearest `start` first, then the nearest end each time. */
function chainWires(curves: readonly PathCurve[], start: Vec3 | null): PathCurve[] | string {
  const tol = WIRE_JOINT;
  const ends = (c: PathCurve) => [curveStart(c), curveEnd(c)];
  const near = (p: Vec3, c: PathCurve) => Math.min(...ends(c).map((q) => dist3(p, q)));
  const all = [...curves];
  // A free end meets no other curve's end; with no start every distance counts as 0, so the first free curve wins.
  const free = all.map((c, i) => ends(c).some((e) => all.every((o, j) => j === i || near(e, o) > tol)));
  let first = 0, best = Infinity;
  all.forEach((c, i) => {
    if (!free[i]) return;
    const d = start ? near(start, c) : 0;
    if (d < best) best = d, first = i;
  });
  [all[0], all[first]] = [all[first]!, all[0]!];
  let head = all[0]!;
  if (start) {
    if (dist3(curveEnd(head), start) < dist3(curveStart(head), start)) head = reversed(head);
  } else if (all.length > 1) {
    const next = all[1]!;
    if (near(curveStart(head), next) < near(curveEnd(head), next)) head = reversed(head);
  }
  const out = [head];
  const left = all.slice(1);
  while (left.length) {
    const tail = curveEnd(out[out.length - 1]!);
    let k = 0, d = Infinity, flip = false;
    left.forEach((c, i) => {
      const ds = dist3(tail, curveStart(c)), de = dist3(tail, curveEnd(c));
      if (Math.min(ds, de) < d) d = Math.min(ds, de), k = i, flip = de < ds;
    });
    if (d > tol) return "the path curves are not connected end to end";
    const c = left.splice(k, 1)[0]!;
    out.push(flip ? reversed(c) : c);
  }
  return out;
}

/** Upstream path_segments_at's chaining of planar curves: chain_order, the first curve run toward the second (else from
 *  the end nearest `start`, else as drawn), each next one turned to meet the one before. */
function chainPlanar(curves: readonly PathCurve[], start: Vec3 | null): PathCurve[] | string {
  const tol = PLANAR_JOINT;
  const ends = (c: PathCurve) => [curveStart(c), curveEnd(c)];
  const meets = (a: PathCurve, b: PathCurve) => ends(a).some((p) => ends(b).some((q) => dist3(p, q) <= tol));
  let order = [...curves];
  const endToEnd = order.every((c, i) => i === 0 || meets(order[i - 1]!, c));
  if (!endToEnd && order.length >= 3) {
    // chain_order: from the first listed curve with an end no other curve touches, on with the first listed unused curve
    // meeting the tail; curves that meet nothing go last, where the gap is reported.
    const touched = (c: PathCurve, p: Vec3) => order.some((o) => o !== c && ends(o).some((q) => dist3(p, q) <= tol));
    const head = order.find((c) => ends(c).some((p) => !touched(c, p))) ?? order[0]!;
    const chain = [head];
    const left = order.filter((c) => c !== head);
    // The chain runs away from the head's free end.
    let tail = touched(head, curveStart(head)) && !touched(head, curveEnd(head)) ? curveStart(head) : curveEnd(head);
    for (;;) {
      const i = left.findIndex((c) => ends(c).some((q) => dist3(tail, q) <= tol));
      if (i < 0) break;
      const c = left.splice(i, 1)[0]!;
      tail = dist3(curveStart(c), tail) <= tol ? curveEnd(c) : curveStart(c);
      chain.push(c);
    }
    order = [...chain, ...left];
  }
  let head = order[0]!;
  const second = order[1];
  const touching = second ? ends(head).filter((p) => ends(second).some((q) => dist3(p, q) <= tol)).length : 0;
  if (second && touching === 1) {
    if (ends(second).some((q) => dist3(curveStart(head), q) <= tol)) head = reversed(head);
  } else if (start && dist3(curveEnd(head), start) < dist3(curveStart(head), start)) head = reversed(head);
  const out = [head];
  for (const c of order.slice(1)) {
    const tail = curveEnd(out[out.length - 1]!);
    const next = dist3(curveEnd(c), tail) < dist3(curveStart(c), tail) ? reversed(c) : c;
    if (dist3(curveStart(next), tail) > tol) return "the path curves are not connected end to end";
    out.push(next);
  }
  return out;
}

/** Two arcs that meet within a joint's tolerance, neither of which can leave its circle, joined by a line across the gap
 *  (of the curve before it), so the kernel gets pieces that meet exactly. */
const bridge = (from: Vec3, to: Vec3, curveId: string): SpacePiece => ({ kind: "line", from, to, curveId });

/** The curves' pieces end to end, each joint within `tol` made exact (the piece after a joint moved onto the one before
 *  it, or the one before onto it when the piece after is an arc, or a line across the gap between two arcs), and a path
 *  that closes within `tol` closed exactly. */
function joined(curves: readonly PathCurve[], tol: number): SpacePiece[] {
  const out: SpacePiece[] = [];
  for (const p of curves.flatMap((c) => c.pieces)) {
    const prev = out[out.length - 1];
    if (!prev) {
      out.push(p);
      continue;
    }
    const a = pieceEnd(prev), b = pieceStart(p);
    if (dist3(a, b) === 0) out.push(p);
    else if (p.kind !== "arc") out.push(pieceFrom(p, a));
    else if (prev.kind !== "arc") {
      out[out.length - 1] = pieceTo(prev, b);
      out.push(p);
    } else out.push(bridge(a, b, prev.curveId), p);
  }
  const first = out[0]!, last = out[out.length - 1]!;
  const gap = dist3(pieceEnd(last), pieceStart(first));
  if (out.length > 1 && gap > 0 && gap <= tol) {
    if (last.kind !== "arc") out[out.length - 1] = pieceTo(last, pieceStart(first));
    else if (first.kind !== "arc") out[0] = pieceFrom(first, pieceEnd(last));
    else out.push(bridge(pieceEnd(last), pieceStart(first), last.curveId));
  }
  return out;
}

/** The listed curves of a sketch as path curves: its planar curves lifted through `frame` (the sketch's, in the world),
 *  its 3D wires placed by `place` (their component's placement; null in the root). A string says which id is no curve
 *  of the sketch, or why a wire makes no path. */
export function pathCurves(m: SketchModel, frame: Frame, place: Frame | null, ids: readonly string[]): PathCurve[] | string {
  if (!ids.length || ids.length > MAX_PATH_CURVES) return `the path needs 1…${MAX_PATH_CURVES} curves`;
  const out: PathCurve[] = [];
  for (const id of ids) {
    const c = m.curves.find((x) => x.id === id);
    if (c) {
      out.push({ id, pieces: planarPieces(curvePieces(m, c), frame), wire: false });
      continue;
    }
    const w = wireById(m, id);
    if (!w) return `unknown path curve \`${id}\``;
    const pieces = wirePieces(w, place);
    if (typeof pieces === "string") return pieces;
    // A drawn 3D point has no length: named in a path it is refused, not left out of it.
    if (!pieces.length) return `\`${id}\` is a 3D point, not a curve a path can follow`;
    out.push({ id, pieces, wire: true });
  }
  return out;
}

/**
 * A closed path split where it crosses the profile's plane nearest `start` (the profile's centroid), so the sweep starts
 * at the profile (upstream from_profile_on_closed_path, #3345): the piece there split in two, its far part first and its
 * near part last. A path that is open, already starts on the profile's plane, or misses it near `start` is returned as
 * it is. Upstream splits the curves of one sketch plane only; the caller says so.
 */
export function fromProfileOnClosedPath(pieces: readonly SpacePiece[], profile: Frame, start: Vec3): readonly SpacePiece[] {
  const first = pieces[0], last = pieces[pieces.length - 1];
  if (!first || !last) return pieces;
  const size = pieces.reduce((s, p) => s + pieceLength(p), 0);
  const height = (q: Vec3) => (q[0] - profile.origin[0]) * profile.normal[0] + (q[1] - profile.origin[1]) * profile.normal[1] + (q[2] - profile.origin[2]) * profile.normal[2];
  if (!(size > 0 && Number.isFinite(size)) || dist3(pieceEnd(last), pieceStart(first)) > PLANAR_JOINT || Math.abs(height(pieceStart(first))) <= Math.max(size * 1e-9, 1e-9)) return pieces;
  let k = 0, t = 0, q: Vec3 = pieceStart(first), best = Infinity;
  pieces.forEach((p, i) => {
    const s = closestParam(p, start);
    const at = piecePoint(p, s);
    const d = dist3(at, start);
    if (d < best) best = d, k = i, t = s, q = at;
  });
  if (Math.abs(height(q)) > Math.max(size * 1e-6, 1e-6)) return pieces;
  const n = pieces.length;
  const from = (j: number) => Array.from({ length: n }, (_, i) => pieces[(j + i) % n]!);
  const seg = pieces[k]!;
  if (dist3(pieceStart(seg), q) <= 1e-6) return from(k);
  if (dist3(pieceEnd(seg), q) <= 1e-6) return from(k + 1);
  const [before, after] = splitPiece(seg, t);
  return [after, ...from(k + 1).slice(0, n - 1), before];
}

/** The parameter in [0, 1] of the point of a piece nearest `q` (a Bézier piece's by 64 samples, then narrowed). */
function closestParam(p: SpacePiece, q: Vec3): number {
  if (p.kind === "line") {
    const d: Vec3 = [p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]];
    const l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    if (!(l2 > 0)) return 0;
    return Math.min(1, Math.max(0, ((q[0] - p.from[0]) * d[0] + (q[1] - p.from[1]) * d[1] + (q[2] - p.from[2]) * d[2]) / l2));
  }
  if (p.kind === "arc") {
    const r: Vec3 = [q[0] - p.center[0], q[1] - p.center[1], q[2] - p.center[2]];
    let a = (Math.atan2(r[0] * p.y[0] + r[1] * p.y[1] + r[2] * p.y[2], r[0] * p.x[0] + r[1] * p.x[1] + r[2] * p.x[2]) * 180) / Math.PI;
    while (a < p.start) a += 360;
    while (a > p.start + 360) a -= 360;
    if (a <= p.end) return (a - p.start) / (p.end - p.start);
    // Past the arc's end: the nearer of its ends.
    return dist3(piecePoint(p, 0), q) < dist3(piecePoint(p, 1), q) ? 0 : 1;
  }
  const n = 64;
  let t = 0, d = Infinity;
  for (let i = 0; i <= n; i++) {
    const e = dist3(piecePoint(p, i / n), q);
    if (e < d) d = e, t = i / n;
  }
  let lo = Math.max(0, t - 1 / n), hi = Math.min(1, t + 1 / n);
  for (let i = 0; i < 60; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (dist3(piecePoint(p, a), q) < dist3(piecePoint(p, b), q)) hi = b;
    else lo = a;
  }
  return (lo + hi) / 2;
}

/** A piece split at `t` into the part before and the part after, each exactly on the curve. */
function splitPiece(p: SpacePiece, t: number): [SpacePiece, SpacePiece] {
  if (p.kind === "line") {
    const at = piecePoint(p, t);
    return [{ ...p, to: at }, { ...p, from: at }];
  }
  if (p.kind === "arc") {
    const a = p.start + (p.end - p.start) * t;
    return [{ ...p, end: a }, { ...p, start: a }];
  }
  const { left, right } = splitRationalBezier(p.points, p.weights, t);
  return [
    { kind: "bezier", ...left, curveId: p.curveId },
    { kind: "bezier", ...right, curveId: p.curveId },
  ];
}

/** A sweep's `orientation` as recorded (upstream sweep_orientation): "perpendicular" or "parallel" (any case), or a
 *  non-zero direction from [x, y, z], {x, y, z} or {direction: …} as [x, y, z]; a string says what is wrong otherwise.
 *  Absent is perpendicular. */
export function sweepOrientationParam(v: unknown): "perpendicular" | "parallel" | [number, number, number] | string {
  if (v === undefined) return "perpendicular";
  if (typeof v === "string") {
    const l = v.toLowerCase();
    if (l === "perpendicular" || l === "parallel") return l;
  }
  const vec = (x: unknown): [number, number, number] | null => {
    if (Array.isArray(x) && x.length === 3 && x.every((c) => typeof c === "number" && Number.isFinite(c) && Math.abs(c) <= MODEL_RANGE_MM)) return [x[0], x[1], x[2]];
    if (typeof x === "object" && x !== null && !Array.isArray(x)) {
      const o = x as Record<string, unknown>;
      if (Object.keys(o).length === 3 && [o["x"], o["y"], o["z"]].every((c) => typeof c === "number" && Number.isFinite(c) && Math.abs(c) <= MODEL_RANGE_MM)) return [o["x"] as number, o["y"] as number, o["z"] as number];
    }
    return null;
  };
  const d = vec(v) ?? (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 ? vec((v as Record<string, unknown>)["direction"]) : null);
  if (!d) return "`orientation` must be perpendicular, parallel or a direction [x, y, z]";
  if (!(Math.hypot(d[0], d[1], d[2]) > 1e-9)) return "the `orientation` direction must not be zero";
  return d;
}

/** A sweep's recorded `orientation` for the kernel (sweepOrientationParam); a string says what is wrong. */
export function sweepOrientationOf(v: unknown): SweepOrientation | string {
  const o = sweepOrientationParam(v);
  return Array.isArray(o) ? { direction: o } : o;
}
