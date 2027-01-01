// Where the copies of solid.pattern.path stand: how far along its path each one is, and how the path has turned there.
//
// Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/doc/src/eval.rs (the Path arm of pattern_transforms, path_station, path_station_beyond,
// chain_closed, nearest_along, straight_spaced_copies): behaviour, not the Rust. Upstream follows a free-form curve of a
// sketch along its polyline; here it is measured along the curve. How neighbours a straight line apart are found
// (chord_copies) is not published: what is here is written from what its callers and tests say.
//
// Distances are in mm along the path, points and vectors in the coordinates of the pattern's component.

import { applyDir, IDENTITY_MAT, mulMat, rotationMat, translationMat, type Mat34 } from "../geom/placement.js";
import { add, cross, dist3, dot, scale, sub, unit } from "../geom/vec3.js";
import { pieceEnd, piecePoint, pieceSamples, pieceStart, pieceTangent, reversePiece } from "../kernel/spacePath.js";
import type { SpacePiece, Vec3 } from "../kernel/types.js";
import type { PatternProblem } from "./bodyPattern.js";

/** What a pattern along a path is measured on. */
export interface PatternWay {
  readonly pieces: readonly SpacePiece[];
  /** What a copy turns half round about where the path doubles back on itself. */
  readonly normal: Vec3;
  /** Whether the path is of a body's edges: copies then turn only with a path in one plane. */
  readonly edges: boolean;
  /** The middle of what is copied, which says where along the path it is; null where it has none (a rounding). */
  readonly seed: () => Vec3 | null;
}

/** A copy's motion, and whether it comes to lie on the original, all the way round a closed path. */
export interface WayCopy {
  readonly m: Mat34;
  readonly again: boolean;
}

/** The checks that need no path. */
export function pathPatternError(p: Readonly<Record<string, unknown>>): PatternProblem | null {
  for (const k of ["even_spacing", "flip"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return [`/${k}`, "true or false", p[k]];
  const number = (k: string) => typeof p[k] === "number" && Number.isFinite(p[k]) && Math.abs(p[k]) < 1e9;
  const even = p["even_spacing"] === true;
  for (const k of ["spacing", "distance"] as const) {
    if (p[k] === undefined) continue;
    if (even) return [`/${k}`, "absent with even_spacing, which replaces spacing and distance", p[k]];
    if (!number(k)) return [`/${k}`, "a length in mm, a number or an expression", p[k]];
    if (p[k] === 0 && p["count"] !== 1) return [`/${k}`, "a length that is not zero: every copy would sit on the original", p[k]];
  }
  if (!even && p["spacing"] === undefined && p["distance"] === undefined) return ["/spacing", "a length: give `spacing` (between instances), `distance` (first to last) or `even_spacing: true`", undefined];
  if (p["spacing"] !== undefined && p["distance"] !== undefined) return ["/distance", "absent with spacing: give the length between instances or the one from the first to the last, not both", p["distance"]];
  if (p["orientation"] !== undefined && p["orientation"] !== "identical" && p["orientation"] !== "path") return ["/orientation", "identical or path", p["orientation"]];
  const straight = p["spacing_measured"] === "straight";
  if (p["spacing_measured"] !== undefined && p["spacing_measured"] !== "along_path" && !straight) return ["/spacing_measured", "along_path or straight", p["spacing_measured"]];
  if (straight && even) return ["/spacing_measured", "along_path with even_spacing: even spacing measures along the path", p["spacing_measured"]];
  for (const k of ["spacing", "distance"]) if (straight && typeof p[k] === "number" && p[k] < 0) return [`/${k}`, "above zero: straight spacing runs forward along the path; `flip` goes the other way", p[k]];
  if (p["start"] !== undefined && p["start_fraction"] !== undefined) return ["/start_fraction", "absent with start: give a distance along the path or a part of its length, not both", p["start_fraction"]];
  if (p["start"] !== undefined && !number("start")) return ["/start", "a length in mm, a number or an expression: how far along the path the original sits", p["start"]];
  if (p["start_fraction"] !== undefined && !(number("start_fraction") && (p["start_fraction"] as number) >= 0 && (p["start_fraction"] as number) <= 1)) return ["/start_fraction", "a number from 0 to 1, or an expression: how much of the path's length lies before the original", p["start_fraction"]];
  const sketch = p["path_sketch"] !== undefined || p["path"] !== undefined, edges = p["path_edges"] !== undefined;
  if (sketch && edges) return ["/path_edges", "absent with path_sketch: a path is of a sketch's curves or of a body's edges", p["path_edges"]];
  if (!sketch && !edges) return ["/path_sketch", "the sketch the path is in, with `path`; or give `path_edges`", undefined];
  return null;
}

/** Each copy of a pattern along `way`, in the order of its number, the original left out. */
export function wayCopies(p: Readonly<Record<string, unknown>>, count: number, way: PatternWay): WayCopy[] | PatternProblem {
  const line = new Line(p["flip"] === true ? [...way.pieces].reverse().map(reversePiece) : way.pieces, way.normal);
  const { total, closed } = line, long = `(${Number(total.toFixed(3))} mm long)`;
  if (!(total > 1e-9)) return ["/path", "a path that has a length", p["path"]];
  const orient = p["orientation"] === "path", even = p["even_spacing"] === true, straight = p["spacing_measured"] === "straight";
  const flat = way.edges || straight ? planeOf(line.pieces) : way.normal;
  if (orient && !flat) return ["/orientation", `identical: copies ${straight ? "spaced by a straight line " : ""}turn with the path only along a path in one plane`, p["orientation"]];
  // Where the original sits: where it is said to, or the place on the path nearest its middle.
  const fraction = p["start_fraction"], start = p["start"];
  let from = 0, measured = false;
  if (typeof fraction === "number") from = fraction * total;
  else if (typeof start === "number") {
    if (start < -1e-6 || start > total * (1 + 1e-5) + 1e-6) return ["/start", `on the path, from 0 to ${Number(total.toFixed(3))} mm`, start];
    from = Math.min(Math.max(start, 0), total);
  } else {
    const seed = way.seed();
    if (seed) (from = line.nearest(seed)), (measured = true);
  }
  if (even && !closed && total - from <= 1e-9) return [start === undefined && fraction === undefined ? "/flip" : start === undefined ? "/start_fraction" : "/start", "a place with some path after it: no path remains after the start point; flip the direction or change the start", start ?? fraction ?? p["flip"]];
  if (count < 2) return [];
  const spacing = p["spacing"] as number | undefined, distance = p["distance"] as number | undefined, key = spacing === undefined ? "/distance" : "/spacing";
  const step = even ? (closed ? total / count : (total - from) / (count - 1)) : spacing ?? distance! / (count - 1);
  // A closed path goes on past its end. On an open one the copies go on straight past its ends where they are measured
  // from where the original sits, and stay on it where the original's place is given.
  const past = (end: "end" | "start"): PatternProblem => [even ? "/count" : key, `a length that keeps the copies on the path: the instances run past the ${end} of the path ${long}`, even ? count : spacing ?? distance];
  const bound = !closed && !measured, last = from + step * (count - 1);
  if (bound && last > total * (1 + 1e-5) + 1e-6) return past("end");
  if (bound && last < -1e-6) return past("start");
  from = line.station(from);
  const first = line.at(from), same = (at: Vec3) => closed && dist3(at, first.point) <= total * 1e-5 + 1e-6;
  if (!straight) {
    return Array.from({ length: count - 1 }, (_, i) => {
      const to = line.at(line.station(from + step * (i + 1)));
      const turn = orient ? mulMat(to.turned, inverse(first.turned)) : IDENTITY_MAT;
      return { m: carrying(first.point, turn, to.point), again: same(to.point) };
    });
  }
  const at = [from];
  while (at.length < count) {
    const next = line.chord(at.at(-1)!, step);
    if (next === null) return [key, "a shorter length: straight spacing: the path turns too tightly for the spacing", step];
    if (bound && next > total * (1 + 1e-5) + 1e-6) return past("end");
    at.push(next);
  }
  const points = at.map((d) => line.at(line.station(d)).point);
  // Each copy lies along the line to the next one, the last along the path where it starts.
  const ways = points.map((q, k) => (k + 1 < points.length ? unit(sub(points[k + 1]!, q)) : line.at(line.station(at[k]!)).tangent));
  return points.slice(1).map((to, k) => {
    const turn = orient ? rotationMat(flat!, Math.atan2(dot(cross(ways[0]!, ways[k + 1]!), unit(flat!)), dot(ways[0]!, ways[k + 1]!)))! : IDENTITY_MAT;
    return { m: carrying(points[0]!, turn, to), again: same(to) };
  });
}

/** The motion that turns what is at `from` by `turn` and takes it to `to`. */
function carrying(from: Vec3, turn: Mat34, to: Vec3): Mat34 {
  return mulMat(translationMat(sub(to, applyDir(turn, from))), turn);
}

/** The turn back of a turn: its transpose. */
const inverse = (r: Mat34): Mat34 => [r[0]!, r[4]!, r[8]!, 0, r[1]!, r[5]!, r[9]!, 0, r[2]!, r[6]!, r[10]!, 0];

/** The normal of the plane all of a path lies in, or null for one that leaves every plane. A straight one lies in many. */
export function planeOf(pieces: readonly SpacePiece[]): Vec3 | null {
  const at = pieces.flatMap((p) => pieceSamples(p, 16)), o = at[0]!;
  const far = at.reduce((a, q) => (dist3(q, o) > dist3(a, o) ? q : a), o), along = sub(far, o), size = Math.hypot(...along);
  if (size < 1e-9) return null;
  const off = at.map((q) => cross(along, sub(q, o))), n = off.reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a));
  if (Math.hypot(...n) < 1e-6 * size) return unit(cross(along, Math.abs(along[2]) < 0.9 * size ? [0, 0, 1] : [1, 0, 0]));
  const normal = unit(n);
  return at.every((q) => Math.abs(dot(sub(q, o), normal)) <= 1e-6 * Math.max(1, size)) ? normal : null;
}

/** The least turn that brings unit direction `a` onto `b`; a half turn about `normal`, or a line square to `a`, where they
 *  are opposite. */
function leastTurn(a: Vec3, b: Vec3, normal: Vec3): Mat34 {
  const axis = cross(a, b), sin = Math.hypot(...axis), cos = dot(a, b);
  if (sin > 1e-12) return rotationMat(axis, Math.atan2(sin, cos))!;
  if (cos >= 0) return IDENTITY_MAT;
  const square = [normal, [0, 0, 1] as Vec3, [1, 0, 0] as Vec3].find((k) => Math.hypot(...cross(k, a)) > 0.5) ?? ([0, 1, 0] as Vec3);
  return rotationMat(square, Math.PI)!;
}

/** Spans of a free-form curve between which its length is worked out. */
const SPANS = 128;

/** Where a path is so far along, and how it has turned since its start, without rolling about itself. */
interface Station {
  readonly point: Vec3;
  readonly tangent: Vec3;
  readonly turned: Mat34;
}
interface Stretch {
  readonly piece: SpacePiece;
  readonly from: number;
  readonly length: number;
  /** How the path has turned where the piece starts, and for a free-form one at each of its spans. */
  readonly turned: readonly Mat34[];
  readonly reach: readonly number[];
}

/** The length of a free-form piece from `a` to `b`, by chords, whose first error the half chords take out. */
function spanLength(p: SpacePiece, a: number, b: number): number {
  const x = piecePoint(p, a), m = piecePoint(p, (a + b) / 2), y = piecePoint(p, b);
  return (4 * (dist3(x, m) + dist3(m, y)) - dist3(x, y)) / 3;
}

class Line {
  readonly pieces: readonly SpacePiece[];
  readonly total: number;
  readonly closed: boolean;
  private readonly stretches: Stretch[] = [];

  constructor(pieces: readonly SpacePiece[], private readonly normal: Vec3) {
    let from = 0, turned: Mat34 = IDENTITY_MAT, came: Vec3 | null = null;
    for (const piece of pieces) {
      const reach = [0];
      if (piece.kind === "bezier") for (let k = 0; k < SPANS; k++) reach.push(reach[k]! + spanLength(piece, k / SPANS, (k + 1) / SPANS));
      const length = piece.kind === "line" ? dist3(piece.from, piece.to) : piece.kind === "arc" ? (piece.radius * (piece.end - piece.start) * Math.PI) / 180 : reach.at(-1)!;
      // A piece without a length has no direction: the next one turns from the last that had one.
      if (!(length > 1e-9)) continue;
      const into = pieceTangent(piece, 0);
      if (came) turned = mulMat(leastTurn(came, into, normal), turned);
      const turns = [turned];
      if (piece.kind === "bezier") for (let k = 1; k <= SPANS; k++) turns.push(mulMat(leastTurn(pieceTangent(piece, (k - 1) / SPANS), pieceTangent(piece, k / SPANS), normal), turns[k - 1]!));
      const s: Stretch = { piece, from, length, turned: turns, reach };
      this.stretches.push(s);
      turned = this.within(s, length).turned;
      came = pieceTangent(piece, 1);
      from += length;
    }
    this.pieces = this.stretches.map((s) => s.piece);
    this.total = from;
    const first = this.pieces[0], last = this.pieces.at(-1);
    const gap = Math.max(1e-4 * Math.max(from, 1), 1e-6);
    this.closed = first !== undefined && from > gap && dist3(pieceStart(first), pieceEnd(last!)) <= gap;
  }

  /** `d` as a place on the path: brought round on a closed one. */
  station(d: number): number {
    return this.closed ? ((d % this.total) + this.total) % this.total : d;
  }

  /** Where the path is `d` along; past an end, straight on from there. */
  at(d: number): Station {
    const s = d <= 0 ? this.stretches[0]! : this.stretches.find((x) => d <= x.from + x.length + 1e-9) ?? this.stretches.at(-1)!;
    const along = Math.min(Math.max(d - s.from, 0), s.length), here = this.within(s, along), over = d < 0 ? d : Math.max(d - this.total, 0);
    return Math.abs(over) > 1e-9 ? { ...here, point: add(here.point, scale(here.tangent, over)) } : here;
  }

  private within({ piece, length, turned, reach }: Stretch, along: number): Station {
    if (piece.kind !== "bezier") {
      const t = along / length, tangent = pieceTangent(piece, t);
      // An arc turns about its own axis, also by half a turn and more.
      const turn = piece.kind === "line" ? turned[0]! : mulMat(rotationMat(cross(piece.x, piece.y), ((piece.end - piece.start) * t * Math.PI) / 180)!, turned[0]!);
      return { point: piecePoint(piece, t), tangent, turned: turn };
    }
    const k = Math.max(Math.min(reach.findIndex((r) => r >= along) - 1, SPANS - 1), 0), left = along - reach[k]!;
    let lo = k / SPANS, hi = (k + 1) / SPANS;
    for (let i = 0; i < 50 && hi - lo > 1e-15; i++) {
      const mid = (lo + hi) / 2;
      if (spanLength(piece, k / SPANS, mid) < left) lo = mid;
      else hi = mid;
    }
    const t = (lo + hi) / 2, tangent = pieceTangent(piece, t);
    return { point: piecePoint(piece, t), tangent, turned: mulMat(leastTurn(pieceTangent(piece, k / SPANS), tangent, this.normal), turned[k]!) };
  }

  /** How far along the path its point nearest `q` is. */
  nearest(q: Vec3): number {
    let best = 0, least = Infinity;
    const away = (d: number) => dist3(this.at(d).point, q);
    for (const s of this.stretches) {
      const n = s.piece.kind === "line" ? 1 : 64, near = (k: number) => s.from + (s.length * k) / n;
      for (let k = 0; k < n; k++) {
        // Between two looks the way off has one lowest place at most, near enough.
        let lo = near(k), hi = near(k + 1);
        if (n > 1 && Math.min(away(lo), away(hi)) - (hi - lo) > least) continue;
        for (let i = 0; i < 80 && hi - lo > 1e-10; i++) {
          const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
          if (away(a) <= away(b)) hi = b;
          else lo = a;
        }
        const d = [near(k), (lo + hi) / 2, near(k + 1)].reduce((a, b) => (away(b) < away(a) - 1e-9 ? b : a));
        if (away(d) < least - 1e-9) (least = away(d)), (best = d);
      }
    }
    return best;
  }

  /** The first place after `from` a straight line of `step` from the one there, or null where the path never gets so far. */
  chord(from: number, step: number): number | null {
    const o = this.at(this.station(from)).point, off = (d: number) => dist3(this.at(this.station(d)).point, o) - step;
    const most = this.closed ? from + this.total : Math.max(from, this.total) + 2 * step + dist3(o, this.at(this.total).point), look = Math.max(step / 16, (most - from) / 1e5);
    for (let lo = from; lo < most; lo += look) {
      let a = lo, b = Math.min(lo + look, most);
      if (off(b) < 0) continue;
      for (let i = 0; i < 60; i++) {
        const mid = (a + b) / 2;
        if (off(mid) < 0) a = mid;
        else b = mid;
      }
      return b;
    }
    return null;
  }
}
