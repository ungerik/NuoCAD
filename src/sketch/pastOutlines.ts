// The ends of lines, arcs and open splines that run on past the outlines they help to close, for the joined DXF
// (upstream crates/engine/src/cmd/sketch_import.rs past_outlines and cad-geom's uncovered_by at a0f1e05e3b2 and
// 03f6ba69097, #34007 and #34116; cad-geom is Apache-2.0, see NOTICE and ATTRIBUTION.md). A loop holds only the pieces that bound its region, so the rest of such a curve would
// be left out of a file of loops. Upstream cuts a curve at the outline pieces that run along it; here it is cut at every
// outline end that lies on it and a stretch is kept when no outline runs along its middle, so that a spline that crosses
// itself, where one place has two parameters, is cut at both.

import type { Profile, ProfileSegment, Vec2 } from "../kernel/types.js";
import { arcAngles, dist, lineEnds, pointById, type SketchCurve, type SketchModel } from "./model.js";
import { freeAt, freeBox, freeNearest, freePolyline, freeSamples, type FreeCurve } from "./profiles-freeform.js";
import { splineCourse } from "./spline.js";

/** Closer than this (mm) is the same place: outline ends are joined across smaller gaps. */
const TOL = 1e-3;

/** A stretch of a curve no outline runs along: a line's or an arc's (counter-clockwise from `a0` to `a1`, radians), or a
 *  spline's as the polyline the sketch draws. */
export type PastPiece =
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "arc"; readonly c: Vec2; readonly r: number; readonly a0: number; readonly a1: number }
  | { readonly kind: "polyline"; readonly pts: readonly Vec2[] };

type Box = readonly [number, number, number, number];
const meets = (a: Box, b: Box) => a[0] <= b[2] + TOL && b[0] <= a[2] + TOL && a[1] <= b[3] + TOL && b[1] <= a[3] + TOL;
const boxOf = (pts: readonly Vec2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const round = (c: Vec2, r: number): Box => [c[0] - r, c[1] - r, c[0] + r, c[1] + r];

/** An open curve run by a parameter from 0 to `end`. */
interface Run {
  readonly end: number;
  readonly box: Box;
  at(u: number): Vec2;
  /** Every parameter at which the curve passes within TOL of `p`. */
  passes(p: Vec2): number[];
  piece(u0: number, u1: number): PastPiece;
}

/** The turn from angle `a` counter-clockwise to `b`, in [0, 2π). */
const turn = (a: number, b: number) => (((b - a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

function lineRun(a: Vec2, b: Vec2): Run {
  const end = dist(a, b), d: Vec2 = [(b[0] - a[0]) / (end || 1), (b[1] - a[1]) / (end || 1)];
  const at = (u: number): Vec2 => [a[0] + d[0] * u, a[1] + d[1] * u];
  return {
    end, at, box: boxOf([a, b]),
    passes: (p) => {
      const u = Math.min(end, Math.max(0, (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]));
      return dist(at(u), p) <= TOL ? [u] : [];
    },
    piece: (u0, u1) => ({ kind: "line", a: u0 === 0 ? a : at(u0), b: u1 === end ? b : at(u1) }),
  };
}

function arcRun(c: Vec2, r: number, a0: number, a1: number): Run {
  const end = (a1 - a0) * r;
  const at = (u: number): Vec2 => [c[0] + r * Math.cos(a0 + u / r), c[1] + r * Math.sin(a0 + u / r)];
  return {
    end, at, box: round(c, r),
    passes: (p) => {
      const u = turn(a0, Math.atan2(p[1] - c[1], p[0] - c[0])) * r;
      // Past the end is nearest one of the two ends.
      return (u <= end ? [u] : [0, end]).filter((x) => dist(at(x), p) <= TOL);
    },
    piece: (u0, u1) => ({ kind: "arc", c, r, a0: a0 + u0 / r, a1: a0 + u1 / r }),
  };
}

function freeRun(fc: FreeCurve): Run {
  const s = freeSamples(fc);
  const at = (u: number) => freeAt(fc, u);
  return {
    end: fc.pieces.length, at, box: freeBox(fc),
    passes: (p) => {
      const out: number[] = [];
      const away = (u: number) => dist(at(u), p);
      const d = s.map((x) => dist(x.p, p));
      for (let i = 0; i < s.length; i++) {
        if (d[i]! > (d[i - 1] ?? Infinity) || d[i]! > (d[i + 1] ?? Infinity)) continue;
        let lo = s[Math.max(0, i - 1)]!.u, hi = s[Math.min(s.length - 1, i + 1)]!.u;
        for (let it = 0; it < 80 && hi - lo > 1e-12; it++) {
          const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
          if (away(m1) < away(m2)) hi = m2;
          else lo = m1;
        }
        if (away((lo + hi) / 2) <= TOL) out.push((lo + hi) / 2);
      }
      return out;
    },
    piece: (u0, u1) => ({ kind: "polyline", pts: freePolyline(fc, u0, u1) }),
  };
}

/** One piece of a drawn outline: its box, its ends, and how far a point is from it. */
interface Cover {
  readonly box: Box;
  readonly ends: readonly Vec2[];
  away(p: Vec2): number;
}

function coverOf(s: ProfileSegment): Cover {
  if (s.kind === "circle") return { box: round(s.center, s.r), ends: [], away: (p) => Math.abs(dist(p, s.center) - s.r) };
  const ends = [s.from, s.to];
  const toEnds = (p: Vec2) => Math.min(dist(p, s.from), dist(p, s.to));
  if (s.kind === "line") {
    const run = lineRun(s.from, s.to);
    return {
      box: run.box, ends,
      away: (p) => {
        const l2 = run.end * run.end;
        const t = l2 > 0 ? ((p[0] - s.from[0]) * (s.to[0] - s.from[0]) + (p[1] - s.from[1]) * (s.to[1] - s.from[1])) / l2 : 0;
        return t > 0 && t < 1 ? dist(p, run.at(t * run.end)) : toEnds(p);
      },
    };
  }
  if (s.kind === "arc") {
    const r = dist(s.from, s.center);
    const angle = (p: Vec2) => Math.atan2(p[1] - s.center[1], p[0] - s.center[0]);
    const [a0, a1] = s.ccw ? [angle(s.from), angle(s.to)] : [angle(s.to), angle(s.from)];
    const sweep = turn(a0, a1) || 2 * Math.PI;
    return { box: round(s.center, r), ends, away: (p) => (turn(a0, angle(p)) <= sweep ? Math.abs(dist(p, s.center) - r) : toEnds(p)) };
  }
  const fc: FreeCurve = { pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false };
  return { box: freeBox(fc), ends, away: (p) => freeNearest(fc, p).d };
}

/** The curve as an open run, null for one that bounds a region itself: a circle, an ellipse, a periodic spline or one
 *  whose last point is its first. */
function runOf(m: SketchModel, c: SketchCurve): Run | null {
  if (c.type === "line") return lineRun(...lineEnds(m, c));
  if (c.type === "arc") {
    const ctr = pointById(m, c.center).pos;
    return arcRun(ctr, dist(ctr, pointById(m, c.start).pos), ...arcAngles(m, c));
  }
  if (c.type !== "spline" || c.periodic) return null;
  const course = splineCourse(m, c), { pieces } = course;
  const first = pieces[0]?.[0], last = pieces.at(-1)?.at(-1);
  return !first || !last || dist(first, last) <= TOL ? null : freeRun({ ...course, closed: false });
}

/** The parts of the profiles' open curves (`ids`: the curves some piece of which bounds a profile) that no outline drawn
 *  (`drawn`) runs along, each longer than TOL: an end that runs on past the loop it helps to close. */
export function pastOutlines(m: SketchModel, drawn: readonly Profile[], ids: ReadonlySet<string>): PastPiece[] {
  const covers = drawn.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments.map(coverOf));
  const out: PastPiece[] = [];
  for (const c of m.curves) {
    if (c.construction || !ids.has(c.id)) continue;
    const run = runOf(m, c);
    if (!run) continue;
    const near = covers.filter((o) => meets(o.box, run.box));
    const cuts = [0, run.end, ...near.flatMap((o) => o.ends.flatMap((p) => run.passes(p)))].sort((a, b) => a - b);
    let from: number | null = null;
    const close = (to: number) => {
      if (from !== null && !(dist(run.at(from), run.at(to)) <= TOL && dist(run.at(from), run.at((from + to) / 2)) <= TOL)) out.push(run.piece(from, to));
      from = null;
    };
    for (let i = 1; i < cuts.length; i++) {
      const [u0, u1] = [cuts[i - 1]!, cuts[i]!];
      if (u1 - u0 <= run.end * 1e-12) continue;
      const mid = run.at((u0 + u1) / 2);
      if (near.some((o) => o.away(mid) <= TOL)) close(u0);
      else from ??= u0;
    }
    close(run.end);
  }
  return out;
}
