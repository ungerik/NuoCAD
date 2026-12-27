// The shape of a rib's or a web's wall before the kernel builds it (no kernel calls): the curves as one chain, where the
// bodies begin along rays from it, and from those the wall's outline. In the sketch's plane that is the region between the
// curves and the material they face; along the sketch's normal it is the curves widened to the wall's thickness, and how
// far that band runs.
//
// A port of solidcraft crates/doc/src/eval_more.rs (sample_chain, rib_tool, exact_rib_outline, extend_rib_ends,
// rib_tool_normal, ray_entry, point_on_polyline), crates/doc/src/eval.rs (SolvedSketch::chain_order) and
// solidcore/crates/solidcore-ops/src/measure.rs (leaves_support_edge) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6
// (crates/: MIT OR Apache-2.0, taken under MIT; solidcore/: Apache-2.0 only, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md).

import { insidePolygon } from "../geom/polygon.js";
import { add, scale, sub, unit } from "../geom/vec3.js";
import type { Frame, Profile, ProfileSegment, Vec2, Vec3 } from "../kernel/types.js";
import { TriangleTree } from "../mesh/compare.js";
import { loopPolyline, signedArea } from "../sketch/profiles.js";
import { curveSegments, reversedSegment } from "../sketch/sheets.js";
import type { SketchModel } from "../sketch/model.js";
import { bandParts, chordParts, crossesItself, endName, endOfCurve, thinBand, type Band } from "../sketch/thinBand.js";

/** Curve ends this close join in a chain (upstream chain_order's and sample_chain's 1e-5). */
const JOINED_MM = 1e-5;
/** Straight steps a piece of a curve is sampled in (upstream sample_chain). */
const PIECE_STEPS = 24;
/** Parts of an end's edge the fill beside it is looked for in (upstream end_fill's PARTS). */
const FILL_PARTS = 16;

const minus = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const plus = (a: Vec2, b: Vec2, s = 1): Vec2 => [a[0] + s * b[0], a[1] + s * b[1]];
const apart = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const perp = (a: Vec2): Vec2 => [-a[1], a[0]];
const unit2 = (a: Vec2): Vec2 | null => {
  const l = Math.hypot(a[0], a[1]);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : null;
};

/** A body as the walls meet it: its triangles, and for a solid where a point lies against its exact faces. */
export interface RibBody {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Whether the triangles close, so they have an inside: an open surface body holds up no wall. */
  readonly closed: boolean;
  /** Null for a mesh body, whose triangles are all there is. */
  readonly where: ((p: Vec3) => PointPlace) | null;
}

/** Where a point lies against a solid: in its material, on its skin (within the kernel's tolerance), or outside. */
export type PointPlace = "in" | "on" | "out";

/** The bodies a wall is built against, as the sketch's component sees them. */
export class RibMaterial {
  private readonly parts: readonly { readonly tree: TriangleTree; readonly where: RibBody["where"] }[];
  /** The largest body's box, corner to corner: how far a wall looks for material (upstream's reach). */
  readonly reach: number;
  /** Crossings this close along a ray are one. */
  readonly tol: number;

  constructor(bodies: readonly RibBody[]) {
    let reach = 0;
    this.parts = bodies.filter((b) => b.closed).map((b) => {
      const { positions: p, indices } = b, xyz = new Float64Array(3 * indices.length);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < indices.length; i++)
        for (let k = 0; k < 3; k++) {
          const x = (xyz[3 * i + k] = p[3 * indices[i]! + k]!);
          min[k] = Math.min(min[k]!, x);
          max[k] = Math.max(max[k]!, x);
        }
      if (indices.length) reach = Math.max(reach, Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!));
      return { tree: new TriangleTree(xyz), where: b.where };
    });
    this.reach = reach;
    this.tol = 1e-7 * (1 + reach);
  }

  /** Whether `p` lies inside a body, by its triangles. */
  inside(p: Vec3): boolean {
    return this.parts.some(({ tree }) => tree.inside(...p));
  }

  /** Whether `p` lies in or on a body, by a solid's exact faces. */
  holds(p: Vec3): boolean {
    return this.parts.some(({ tree, where }) => (where ? where(p) !== "out" : tree.inside(...p)));
  }

  /** Where the material begins and ends again along the ray from `o` along the unit `dir`, begun within `limit`: the first
   *  span between two crossings whose middle lies inside, from 0 when the ray starts in the material (upstream ray_entry). */
  entry(o: Vec3, dir: Vec3, limit: number): readonly [number, number] | null {
    const cuts = this.parts.flatMap(({ tree }) => tree.along(o, dir)).sort((a, b) => a - b);
    let start = 0;
    for (const c of cuts) {
      if (start > limit) return null;
      if (c - start <= this.tol) {
        // Of crossings within the tolerance the first counts, as upstream's dedup_by keeps it.
        if (start === 0) start = c;
        continue;
      }
      if (this.inside(add(o, dir, (start + c) / 2))) return [start, c];
      start = c;
    }
    return null;
  }

  /** Whether a run of the wall supported just inside the curves leaves its part at their tip (upstream leaves_support_edge):
   *  both starts lie on one solid's skin, the run from inside ends in it, and the one from the tip is in no solid at all. */
  leavesSupport(at: { readonly tip: Vec3; readonly inset: Vec3; readonly tipEnd: Vec3; readonly insetEnd: Vec3; readonly firstStep: Vec3 }): boolean {
    let leaves = false;
    for (const { where } of this.parts) {
      if (!where) continue;
      if (where(at.tipEnd) !== "out") return false;
      if (where(at.tip) === "on" && where(at.inset) === "on" && where(at.insetEnd) !== "out" && where(at.firstStep) === "out") leaves = true;
    }
    return leaves;
  }
}

/** The curves of one wall end to end: their pieces, each run the way the chain goes, and the chain as a polyline. */
export interface RibChain {
  readonly pieces: readonly ProfileSegment[];
  /** For each piece, whether the chain runs it against the way it was drawn. */
  readonly turned: readonly boolean[];
  readonly points: readonly Vec2[];
  /** For each chord of `points`, the piece it was sampled from. */
  readonly of: readonly number[];
  readonly length: number;
}

const startOf = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.from);
const endOf = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? startOf(s) : s.to);

/** The points of a piece after its start, as a chain samples it. */
function sampled(s: ProfileSegment): Vec2[] {
  if (s.kind === "line") return [s.to];
  if (s.kind === "bezier") {
    return s.pieces.flatMap((p, i) => Array.from({ length: PIECE_STEPS }, (_, k) => bezierAt(p, s.weights?.[i], (k + 1) / PIECE_STEPS)));
  }
  const [c, from] = [s.center, startOf(s)];
  const r = Math.hypot(from[0] - c[0], from[1] - c[1]), a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
  const sweep = s.kind === "circle" ? 2 * Math.PI : arcSweep(s);
  const out = Array.from({ length: PIECE_STEPS }, (_, k): Vec2 => {
    const a = a0 + (sweep * (k + 1)) / PIECE_STEPS;
    return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
  });
  out[out.length - 1] = endOf(s);
  return out;
}

/** The angle an arc turns through from its start, positive counter-clockwise. */
export function arcSweep(s: Extract<ProfileSegment, { kind: "arc" }>): number {
  const a = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]), b = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
  const turn = (((s.ccw ? b - a : a - b) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
  return s.ccw ? turn : -turn;
}

/** A point of one Bézier piece (rational with `w`), by de Casteljau. */
export function bezierAt(p: readonly Vec2[], w: readonly number[] | undefined, t: number): Vec2 {
  let q = p.map((x, i): [number, number, number] => [x[0] * (w?.[i] ?? 1), x[1] * (w?.[i] ?? 1), w?.[i] ?? 1]);
  while (q.length > 1) q = q.slice(1).map((b, i) => [q[i]![0] + (b[0] - q[i]![0]) * t, q[i]![1] + (b[1] - q[i]![1]) * t, q[i]![2] + (b[2] - q[i]![2]) * t]);
  return [q[0]![0] / q[0]![2], q[0]![1] / q[0]![2]];
}

/** The curves `ids` of a sketch as one chain, in whatever order and direction they were drawn and listed: as listed when
 *  each meets the next, else along the open chain they make. Throws upstream's words when they make none. */
export function ribChain(model: SketchModel, ids: readonly string[]): RibChain {
  const curves = ids.map((id) => {
    const c = model.curves.find((x) => x.id === id);
    if (!c) throw new RangeError(`no curve \`${id}\` in the sketch`);
    return curveSegments(model, c);
  });
  const drawn = curves.filter((c) => c.length);
  if (!drawn.length) throw new RangeError("no curves");
  const pieces = (joinedAsListed(drawn) ?? joinedAsListed(chainOrder(drawn) ?? drawn))?.flat();
  if (!pieces) throw new RangeError("the rib curves are not connected end to end");
  const points: Vec2[] = [startOf(pieces[0]!)], of: number[] = [];
  pieces.forEach((s, i) => {
    for (const p of sampled(s)) {
      points.push(p);
      of.push(i);
    }
  });
  let length = 0;
  for (let i = 1; i < points.length; i++) length += apart(points[i - 1]!, points[i]!);
  const asDrawn = new Set(drawn.flat());
  return { pieces, turned: pieces.map((s) => !asDrawn.has(s)), points, of, length };
}

/** The curve of the chain nearest `p`, and toward which end of it, as it was drawn, a direction there points. */
export function chainAt({ points, of, pieces, turned }: RibChain, p: Vec2): { readonly curve: string; readonly facing: (d: Vec2) => "start" | "end" } {
  let best = 0, least = Infinity;
  of.forEach((_, i) => {
    const a = points[i]!, u = minus(points[i + 1]!, a), l = u[0] * u[0] + u[1] * u[1], w = minus(p, a);
    const d = apart(p, plus(a, u, l > 0 ? Math.max(0, Math.min(1, (w[0] * u[0] + w[1] * u[1]) / l)) : 0));
    if (d < least - 1e-9) (least = d), (best = i);
  });
  const k = of[best]!, way = minus(points[best + 1]!, points[best]!);
  return { curve: pieces[k]!.curveId, facing: (d) => endOfCurve(turned[k]!, d[0] * way[0] + d[1] * way[1] > 0) };
}

/** The names of the faces at the chain's two ends (endName). */
const endNames = ({ pieces, turned }: RibChain): { readonly start: string; readonly end: string } => ({ start: endName(pieces[0]!.curveId, turned[0]!, false), end: endName(pieces.at(-1)!.curveId, turned.at(-1)!, true) });

type Curve = readonly ProfileSegment[];
const turned = (c: Curve): Curve => [...c].reverse().map(reversedSegment);

/** The curves in the order listed, each turned the way the chain goes (the first toward the second), or null when one does
 *  not start where the one before ends. */
function joinedAsListed(curves: readonly Curve[]): Curve[] | null {
  const out: Curve[] = [];
  for (const [k, c] of curves.entries()) {
    const s = startOf(c[0]!), e = endOf(c.at(-1)!), at = out.length ? endOf(out.at(-1)!.at(-1)!) : null, next = curves[k + 1];
    const back = at ? apart(e, at) < apart(s, at) : !!next && Math.min(apart(s, startOf(next[0]!)), apart(s, endOf(next.at(-1)!))) < 1e-6;
    const run = back ? turned(c) : c;
    if (at && apart(startOf(run[0]!), at) > JOINED_MM) return null;
    out.push(run);
  }
  return out;
}

/** The curves in order along the open chain they make, from a free end on, or null when they make none. */
function chainOrder(curves: readonly Curve[]): Curve[] | null {
  const ends = curves.map((c) => [startOf(c[0]!), endOf(c.at(-1)!)] as const);
  const free = (p: Vec2, k: number) => !ends.some((e, i) => i !== k && (apart(e[0], p) < JOINED_MM || apart(e[1], p) < JOINED_MM));
  const first = ends.findIndex((e, k) => free(e[0], k) || free(e[1], k));
  if (first < 0) return null;
  const order = [first];
  let at = free(ends[first]![0], first) ? ends[first]![1] : ends[first]![0];
  while (order.length < curves.length) {
    const k = ends.findIndex((e, i) => !order.includes(i) && (apart(e[0], at) < JOINED_MM || apart(e[1], at) < JOINED_MM));
    if (k < 0) return null;
    at = apart(ends[k]![0], at) < JOINED_MM ? ends[k]![1] : ends[k]![0];
    order.push(k);
  }
  return order.map((k) => curves[k]!);
}

/** The point `d` along a polyline (its last point past the end). */
function pointAlong(pts: readonly Vec2[], d: number): Vec2 {
  let left = Math.max(0, d);
  for (let i = 1; i < pts.length; i++) {
    const l = apart(pts[i - 1]!, pts[i]!);
    if (left <= l && l > 0) return lerp(pts[i - 1]!, pts[i]!, left / l);
    left -= l;
  }
  return pts.at(-1)!;
}

/** What every wall of a step has in common. */
export interface RibWallOptions {
  readonly thickness: number;
  /** Absent: to the next face. */
  readonly depth?: number;
  readonly flip: boolean;
  readonly symmetric: boolean;
  /** One face per curve; without it the wall follows the curves' samples, as upstream's older designs do. */
  readonly wholeCurves: boolean;
}

/** A wall to extrude: `profiles` in the sketch's plane, from `low` to `high` along its normal. */
export interface RibWallShape {
  /** One outline, or, for a wall along the normal that crosses itself, overlapping parts to unite. */
  readonly profiles: readonly Profile[];
  /** For a wall along the normal: its outline at each of these half thicknesses, null when one has none. */
  readonly bandAt?: (halves: readonly number[]) => Band | null;
  /** The same as overlapping parts, each at every half thickness. */
  readonly partsAt?: (halves: readonly number[]) => readonly (readonly Profile[])[] | null;
  readonly low: number;
  readonly high: number;
  /** A point of the plane its thickness is measured in, and the way it narrows with a draft when no pull is given. */
  readonly neutral: Vec3;
  readonly narrows: Vec3;
  /** For a wall along the normal to the next face: points between the sketch and the material, which the kept pieces of a
   *  wall that comes out past the part hold. */
  readonly probes: readonly Vec3[];
}

const profileOf = (segments: readonly ProfileSegment[]): Profile => {
  const area = signedArea(loopPolyline({ segments }));
  return { outer: { segments: area < 0 ? [...segments].reverse().map(reversedSegment) : segments }, holes: [], area: Math.abs(area) };
};

const line = (from: Vec2, to: Vec2, curveId: string): ProfileSegment => ({ kind: "line", from, to, curveId });

/** A piece moved by `d`, under another name. */
function shifted(s: ProfileSegment, d: Vec2, curveId: string): ProfileSegment {
  const m = (p: Vec2) => plus(p, d);
  switch (s.kind) {
    case "line": return { kind: "line", from: m(s.from), to: m(s.to), curveId };
    case "arc": return { ...s, from: m(s.from), to: m(s.to), center: m(s.center), mid: m(s.mid), curveId };
    case "circle": return { ...s, center: m(s.center), curveId };
    case "bezier": return { ...s, from: m(s.from), to: m(s.to), pieces: s.pieces.map((p) => p.map(m)), curveId };
  }
}

/** A polyline without the points that repeat the one before or lie on one straight line with their neighbours, so a flat
 *  face makes one edge of all the samples that reached it, also where the curves turn back above it and the samples run
 *  along it to and fro. */
function straightened(pts: readonly Vec2[], tol: number): Vec2[] {
  const out: Vec2[] = [];
  for (const [i, p] of pts.entries()) {
    const last = i === pts.length - 1;
    if (out.length && apart(out.at(-1)!, p) <= tol) {
      if (last && out.length > 1) out[out.length - 1] = p;
      continue;
    }
    while (out.length > 1) {
      const [a, b] = [out.at(-2)!, out.at(-1)!], u = minus(b, a), v = minus(p, a), l = Math.max(Math.hypot(...u), Math.hypot(...v));
      if (Math.abs(u[0] * v[1] - u[1] * v[0]) / l > 1e-9 * (1 + l)) break;
      out.pop();
    }
    // Back at the point the run along the line set out from.
    if (apart(out.at(-1) ?? [Infinity, 0], p) <= tol) {
      if (!last || out.length < 2) continue;
      out.pop();
    }
    out.push(p);
  }
  return out;
}

/** An outline without the loops its straight pieces make that are nowhere wider than `width`: the pieces that cross there
 *  end where they do. */
function withoutHooks(segments: readonly ProfileSegment[], width: number): ProfileSegment[] {
  const out = [...segments];
  // Twice, the second time from the last piece on, for a loop round the outline's start.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length && out[i]!.kind === "line" && out[j]!.kind === "line"; j++) {
        const [a, b] = [out[i]!, out[j]!], u = minus(endOf(a), startOf(a)), v = minus(endOf(b), startOf(b)), w = minus(startOf(b), startOf(a)), den = u[0] * v[1] - u[1] * v[0];
        const s = (w[0] * v[1] - w[1] * v[0]) / den, r = (w[0] * u[1] - w[1] * u[0]) / den;
        if (j < i + 2 || !(s > 0 && s < 1 && r > 0 && r < 1)) continue;
        const x = plus(startOf(a), u, s), loop = out.slice(i, j).map((q) => minus(endOf(q), x)), way = unit2(loop.reduce((p, q) => (Math.hypot(...q) > Math.hypot(...p) ? q : p)));
        if (way && loop.some((q) => Math.abs(way[0] * q[1] - way[1] * q[0]) > width)) continue;
        out.splice(i, j - i + 1, line(startOf(a), x, a.curveId), line(x, endOf(b), b.curveId));
        j = i + 1;
      }
    }
    out.unshift(out.pop()!);
  }
  return out;
}

const chords = (pts: readonly Vec2[], curveId: string): ProfileSegment[] => pts.slice(1).map((p, i) => line(pts[i]!, p, curveId));

/**
 * A wall in the sketch's plane (upstream rib_tool): from the curves across the plane to the material they face, or `depth`
 * far, half its thickness to each side of the plane. It runs a little way into the material, so that a join leaves no gap
 * along a curved face. `symmetric` runs it both ways; `extend` runs the chain's open ends on to the bodies first.
 */
export function wallInPlane(chain: RibChain, frame: Frame, material: RibMaterial, o: RibWallOptions & { readonly extend: boolean }): RibWallShape {
  const { thickness: t, depth } = o, { reach, tol } = material;
  const world = (q: Vec2, off = 0): Vec3 => add(add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]), frame.normal, off);
  const dirWorld = (d: Vec2): Vec3 => add(scale(frame.xDir, d[0]), frame.yDir, d[1]);
  const entry = (q: Vec2, d: Vec2, limit: number, off: number) => material.entry(world(q, off), dirWorld(d), limit);
  const drawn = [chain.points[0]!, chain.points.at(-1)!] as const, ends = endNames(chain);
  const pts = o.extend ? extended(chain.points, world, material, t) : [...chain.points];
  const [first, last] = [pts[0]!, pts.at(-1)!];
  const chord = apart(first, last) > JOINED_MM ? unit2(minus(last, first)) : null;
  if (!chord) throw new RangeError("a closed or zero-length rib curve");
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += apart(pts[i - 1]!, pts[i]!);
  const samples = Math.min(400, Math.max(2, Math.ceil(len / Math.max(Math.min(t, len) * 0.25, len / 400))));
  const along = Array.from({ length: samples + 1 }, (_, k) => pointAlong(pts, (len * k) / samples));
  // Toward the material: the side of the curves more of whose points face a body, the nearer body when both do, unless
  // flipped.
  let n = perp(chord);
  const probe = (side: Vec2) => {
    let reached = 0, nearest = Infinity;
    for (let i = 0; i < along.length; i += Math.max(1, Math.floor(along.length / 24))) {
      const hit = entry(along[i]!, side, reach * 2 + 1, 0);
      if (hit) (reached += 1), (nearest = Math.min(nearest, hit[0]));
    }
    return { reached, nearest };
  };
  const ahead = probe(n), behind = probe(scale2(n, -1));
  if (behind.reached > ahead.reached || (behind.reached === ahead.reached && behind.nearest < ahead.nearest)) n = scale2(n, -1);
  if (o.flip) n = scale2(n, -1);
  const narrows = dirWorld(o.symmetric && o.flip ? n : scale2(n, -1));
  const limit = depth ?? reach * 2 + 1;
  const step = Math.max(Math.min(limit, reach * 2 + 1) / 400, 1e-3);
  const overlap = Math.min(Math.max((len / samples) * 2, step * 2), t);
  const FACES = [-0.5, -0.25, 0.25, 0.5].map((k) => k * t);
  /** How far into the material the hits of one flat end go: past the farthest of them, never past where the nearest leaves
   *  it; where no flat end can do both, from the one on the sketch's plane. */
  const into = (centre: readonly [number, number] | null, hits: readonly (readonly [number, number])[]): { far: number; end: number } => {
    const far = Math.max(...hits.map((h) => h[0])), leaves = Math.min(...hits.map((h) => h[1]));
    const nearest = centre ?? hits.reduce((a, b) => (b[0] < a[0] ? b : a));
    return { far, end: far < leaves ? far + Math.min(overlap, (leaves - far) / 2) : nearest[0] + Math.min(overlap, (nearest[1] - nearest[0]) / 2) };
  };
  const hitsFrom = (q: Vec2, d: Vec2, reachTo: number) => {
    const centre = entry(q, d, reachTo, 0);
    return { centre, hits: [...FACES.map((off) => entry(q, d, reachTo, off)), centre].filter((h) => h !== null) };
  };
  const across = (q: Vec2, d: Vec2): number | null => {
    const { centre, hits } = hitsFrom(q, d, limit);
    if (!hits.length) return depth ?? null;
    const { far, end } = into(centre, hits);
    return depth !== undefined && far >= depth ? depth : end;
  };
  // An end of the curves often lies exactly on a wall, where the material's inside is ambiguous: it is looked for from just
  // inside the curve.
  const nudge = (len / samples) * 0.01;
  /** The curves' points with how far along them each lies and how far the wall runs from it. */
  type Run = { q: Vec2; at: number; h: number }[];
  const runSide = (d: Vec2): Run | null => {
    const wall: Run = [];
    for (const [i, q] of along.entries()) {
      const here = (len * i) / samples, tip = i === 0 || i === samples;
      const from = i === 0 ? pointAlong(pts, nudge) : i === samples ? pointAlong(pts, len - nudge) : q;
      let h = across(from, d);
      if (h === null) return null;
      if (depth === undefined && tip && h > tol) {
        const probes = { tip: world(q), inset: world(from), tipEnd: world(plus(q, d, h)), insetEnd: world(plus(from, d, h)), firstStep: world(plus(q, d, Math.min(nudge, h / 2))) };
        if (material.leavesSupport(probes)) h = 0;
      }
      const before = wall.at(-1);
      // Where an end run on meets the wall it reaches between two samples, the run jumps: the jump is found closely, so the
      // outline cuts no wedge off the corner there. One point of the curves for both sides of it.
      if (o.extend && before && Math.abs(h - before.h) > Math.max(apart(before.q, q), tol)) {
        let lo = 0, hi = 1, hLo = before.h, hHi = h;
        for (let k = 0; k < 12; k++) {
          const m = (lo + hi) / 2, hm = across(lerp(before.q, q, m), d);
          if (hm === null) break;
          if (Math.abs(hm - before.h) < Math.abs(hm - h)) (lo = m), (hLo = hm);
          else (hi = m), (hHi = hm);
        }
        if (Math.abs(hHi - hLo) > 0.5 * Math.abs(h - before.h)) {
          // At the end of the found interval that lies in the wall, where the run is the shorter one: between them, a gap as
          // wide as what is left of the interval would stay open along the wall.
          const m = hHi < hLo ? hi : lo, jump = { q: lerp(before.q, q, m), at: before.at + (here - before.at) * m };
          wall.push({ ...jump, h: hLo }, { ...jump, h: hHi });
        }
      }
      wall.push({ q, at: here, h });
    }
    return wall;
  };
  const toward = runSide(n), back = o.symmetric ? runSide(scale2(n, -1)) : null;
  if (!toward && !back) throw new RangeError("the rib curves do not face a body (give a depth)");
  // Both sides, each to its own next face; a side that faces no body stays on the curves, and the wall is then the
  // one-sided wall toward the other.
  const side = toward ? n : scale2(n, -1), wall = (toward ?? back)!;
  const shape = (outline: readonly ProfileSegment[]): RibWallShape => {
    const segments = outline.filter((s) => apart(startOf(s), endOf(s)) > tol || s.kind !== "line");
    let profile = profileOf(segments);
    // The ends are looked for from `nudge` inside the curves, so they reach that much more or less far than the samples
    // beside them: where the curves turn back above the ends, the outline makes a hook of that width there.
    if (crossesItself(profile)) profile = profileOf(withoutHooks(segments, 2 * nudge));
    if (crossesItself(profile)) throw new RangeError("the rib's outline would cross itself: its curves turn back across the way it grows; use curves that do not turn back, or one rib for each stretch");
    return { profiles: [profile], low: -t / 2, high: t / 2, neutral: world(lerp(drawn[0], drawn[1], 0.5)), narrows, probes: [] };
  };
  const owner = ownersAlong(chain, pts);
  /** The side of the wall that the curves' points reach, each piece named by the curve it lies across from: pieces named
   *  by where they lie would hand one's name to another when a curve is added. */
  const reached = (run: Run, d: Vec2, name: (curve: string) => string): ProfileSegment[] => {
    const from = new Map<Vec2, number>(), points = run.map(({ q, at, h }) => {
      const p = plus(q, d, h);
      from.set(p, at);
      return p;
    });
    const kept = straightened(points, tol);
    return kept.slice(1).map((p, i) => line(kept[i]!, p, name(owner((from.get(kept[i]!)! + from.get(p)!) / 2))));
  };
  const backward = (segments: readonly ProfileSegment[]) => [...segments].reverse().map(reversedSegment);
  // Which side the wall grows to turns with the curves and `flip`: a side is the left or the right of its curve as that was
  // drawn.
  const beside = (d: Vec2) => (curve: string) => {
    const own = chain.pieces.filter((s) => s.curveId === curve), way = minus(endOf(own.at(-1)!), startOf(own[0]!)), left = way[0] * d[1] - way[1] * d[0] >= 0;
    return `${curve} ${left !== chain.turned[chain.pieces.indexOf(own[0]!)]! ? "left" : "right"} edge`;
  };
  if (toward && back) {
    const near = reached(toward, n, beside(n)), far = backward(reached(back, scale2(n, -1), beside(scale2(n, -1))));
    return shape([...near, line(endOf(near.at(-1)!), startOf(far[0]!), ends.end), ...far, line(endOf(far.at(-1)!), startOf(near[0]!), ends.start)]);
  }
  // The wall's end is straight across the plane. Where the curves end on a wall of the part that is not square to them, that
  // leaves a wedge of air: the end's edge follows the part's wall down instead (upstream #31260).
  const fill = (tip: Vec2, h: number, dir: Vec2): Vec2[] => {
    const beside = plus(tip, side, Math.max(nudge, tol));
    const touches = material.inside(world(beside)) || entry(plus(beside, dir, -nudge), dir, nudge + overlap / 4, 0) !== null;
    if (!touches || h <= tol) return [];
    const out: Vec2[] = [];
    for (let i = 0; i < FILL_PARTS; i++) {
      const p = i === 0 ? beside : plus(tip, side, (h * i) / FILL_PARTS);
      const { centre, hits } = hitsFrom(p, dir, 2 * h);
      if (!hits.length) continue;
      const { far, end } = into(centre, hits);
      // A point in the material across the whole thickness already adds none.
      if (far > tol) out.push(plus(p, dir, end));
    }
    return out;
  };
  const [w0, w1] = [wall[0]!, wall.at(-1)!];
  const fill0 = fill(w0.q, w0.h, unit2(minus(along[0]!, along[1]!)) ?? scale2(chord, -1)), fill1 = fill(w1.q, w1.h, unit2(minus(along.at(-1)!, along.at(-2)!)) ?? chord);
  const edge1 = straightened([w1.q, ...fill1, plus(w1.q, side, w1.h)], tol), edge0 = straightened([plus(w0.q, side, w0.h), ...[...fill0].reverse(), w0.q], tol);
  const farEdge = beside(side);
  if (o.wholeCurves) {
    const near = [...chain.pieces];
    runOn(near, chain.turned, first, last, tol);
    const level = wall.every(({ h }) => Math.abs(h - w0.h) <= tol);
    // The far side: the curves moved across by the one distance, else the reached points.
    const far = level ? [...near].reverse().map((s) => reversedSegment(shifted(s, scale2(side, w0.h), farEdge(s.curveId)))) : backward(reached(wall, side, farEdge));
    return shape([...near, ...chords(edge1, ends.end), ...far, ...chords(edge0, ends.start)]);
  }
  const near = wall.map(({ q }) => q).filter((q, i, all) => i === 0 || apart(q, all[i - 1]!) > tol);
  let run = 0;
  const top = near.slice(1).map((q, i) => {
    const l = apart(near[i]!, q);
    run += l;
    return line(near[i]!, q, owner(run - l / 2));
  });
  return shape([...top, ...chords(edge1, ends.end), ...backward(reached(wall, side, farEdge)), ...chords(edge0, ends.start)]);
}

const scale2 = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];

/** The chain's pieces with the straight run-ons to `first` and `last`: a line runs on itself, any other curve is followed by
 *  a line of its own, named by the end of the curve it is at. */
function runOn(near: ProfileSegment[], turned: readonly boolean[], first: Vec2, last: Vec2, tol: number): void {
  const [a, b] = [near[0]!, near.at(-1)!], name = (s: ProfileSegment, back: boolean, last: boolean) => `${s.curveId} ${endOfCurve(back, last)} run-on`;
  if (apart(first, startOf(a)) > tol) {
    if (a.kind === "line") near[0] = { ...a, from: first };
    else near.unshift(line(first, startOf(a), name(a, turned[0]!, false)));
  }
  if (apart(last, endOf(b)) > tol) {
    const end = near.at(-1)!;
    if (end.kind === "line") near[near.length - 1] = { ...end, to: last };
    else near.push(line(endOf(b), last, name(b, turned.at(-1)!, true)));
  }
}

/** Which curve lies a distance along `pts`, the chain with its run-ons. */
function ownersAlong(chain: RibChain, pts: readonly Vec2[]): (d: number) => string {
  const before = pts[0] === chain.points[0] ? 0 : apart(pts[0]!, chain.points[0]!);
  const to: { d: number; id: string }[] = [];
  let d = before;
  chain.of.forEach((k, i) => {
    d += apart(chain.points[i]!, chain.points[i + 1]!);
    const id = chain.pieces[k]!.curveId;
    if (to.at(-1)?.id === id) to.at(-1)!.d = d;
    else to.push({ d, id });
  });
  return (at) => (to.find((x) => at <= x.d) ?? to.at(-1)!).id;
}

/** The chain's points with its open ends run on, each in its own direction, until they meet the bodies and on until both
 *  faces of the wall are in the material too (upstream extend_rib_ends). An end in or on the material already, or one that
 *  faces none, stays where it is. */
function extended(points: readonly Vec2[], world: (q: Vec2, off?: number) => Vec3, material: RibMaterial, t: number): Vec2[] {
  const pts = [...points];
  const solid = (q: Vec2, off: number) => material.holds(world(q, off));
  for (const atStart of [true, false]) {
    const [p, q] = atStart ? [pts[0]!, pts[1]!] : [pts.at(-1)!, pts.at(-2)!];
    const dir = q && unit2(minus(p, q));
    if (!dir || solid(p, 0)) continue;
    const hit = material.entry(world(p), unit(sub(world(plus(p, dir)), world(p))), Math.max(material.reach, 0.2));
    if (!hit) continue;
    // The triangles stand a little off a curved wall: its exact face lies between a point outside and one inside.
    const slack = Math.max(1e-3, material.reach * 2e-3);
    let lo = Math.max(0, hit[0] - slack), hi = Math.min(hit[0] + slack, (hit[0] + hit[1]) / 2);
    if (!solid(plus(p, dir, hi), 0)) hi = (hit[0] + hit[1]) / 2;
    for (let i = 0; i < 30; i++) {
      const m = (lo + hi) / 2;
      if (solid(plus(p, dir, m), 0)) hi = m;
      else lo = m;
    }
    let h = hi + t * 0.05;
    for (let i = 0; i <= 20; i++) {
      const d = hi + (t * i) / 20, c = plus(p, dir, d);
      if (solid(c, t / 2) && solid(c, -t / 2)) {
        h = d + t * 0.05;
        break;
      }
      h = d;
    }
    const tip = plus(p, dir, h);
    if (atStart) pts.unshift(tip);
    else pts.push(tip);
  }
  return pts;
}

/**
 * A wall along the sketch's normal (upstream rib_tool_normal): the curves widened to the thickness in the sketch's plane,
 * run from there to the side where more of them meet a body, `depth` far or until all of them have met it.
 */
export function wallAlongNormal(chain: RibChain, frame: Frame, material: RibMaterial, o: RibWallOptions): RibWallShape {
  const { thickness: t, depth } = o, { reach, tol } = material, len = chain.length;
  if (!(len > 1e-9)) throw new RangeError("a zero-length rib curve");
  const world = (q: Vec2): Vec3 => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]);
  const samples = Math.min(400, Math.max(2, Math.ceil(len / Math.max(t * 0.5, len / 400))));
  const along = Array.from({ length: samples + 1 }, (_, k) => world(pointAlong(chain.points, (len * k) / samples)));
  const limit = reach * 2 + 1, step = Math.max(limit / 400, 1e-3);
  type Hit = { q: Vec3; in: number; out: number };
  const hits = (sign: number): Hit[] => along.flatMap((q) => {
    const h = material.entry(q, scale(frame.normal, sign), limit);
    return h ? [{ q, in: h[0], out: h[1] }] : [];
  });
  /** How far the wall runs on a side: `depth`, or to the farthest entry and on into the material, at most half way through. */
  const run = (reached: readonly Hit[]): number | null => {
    if (depth !== undefined) return depth;
    if (!reached.length) return null;
    const far = reached.reduce((a, b) => (b.in >= a.in ? b : a));
    return far.in + Math.min(Math.max(t * 0.5, step), (far.out - far.in) / 2);
  };
  const noBody = () => new RangeError("the rib curves do not face a body along the sketch normal (give a depth)");
  const between = (reached: readonly Hit[], sign: number): Vec3[] => (depth !== undefined ? [] : reached.filter((h) => h.in > tol).map((h) => add(h.q, frame.normal, (sign * h.in) / 2)));
  const front = hits(1), back = hits(-1);
  let low: number, high: number, probes: Vec3[];
  if (o.symmetric) {
    const up = run(front) ?? (back.length ? 0 : null), down = run(back) ?? (front.length ? 0 : null);
    if (up === null || down === null) throw noBody();
    (low = -down), (high = up), (probes = [...between(front, 1), ...between(back, -1)]);
  } else {
    let sign = back.length > front.length ? -1 : 1;
    let reached = sign > 0 ? front : back;
    if (o.flip) (sign = -sign), (reached = sign > 0 ? front : back);
    const h = run(reached);
    if (h === null) throw noBody();
    (low = sign > 0 ? 0 : -h), (high = sign > 0 ? h : 0), (probes = between(reached, sign));
  }
  const bandAt = (halves: readonly number[]) => thinBand(chain.pieces, chain.turned, halves);
  const profiles = (o.wholeCurves ? (bandAt([t / 2])?.profiles ?? bandParts(chain.pieces, chain.turned, [t / 2])?.map((p) => p[0]!)) : null) ?? sampledWall(chain, t / 2);
  return { profiles, ...(o.wholeCurves ? { bandAt, partsAt: (halves: readonly number[]) => bandParts(chain.pieces, chain.turned, halves) } : {}), low, high, neutral: frame.origin, narrows: scale(frame.normal, low === 0 ? -1 : 1), probes };
}

/** The wall along the curves' samples: one band, or, where that would cross itself because the curves bend tighter than the
 *  wall is thick, what of it is sound (chordParts). */
function sampledWall(chain: RibChain, half: number): readonly Profile[] {
  const band = sampledBand(chain, half);
  if (!crossesItself(band)) return [band];
  const at = chain.of.flatMap((_, i) => (apart(chain.points[i]!, chain.points[i + 1]!) > JOINED_MM / 10 ? [i] : []));
  const parts = chordParts(at.map((i) => line(chain.points[i]!, chain.points[i + 1]!, chain.pieces[chain.of[i]!]!.curveId)), at.map((i) => chain.turned[chain.of[i]!]!), half);
  if (!parts) throw new RangeError("the wall crosses itself: its curves bend tighter than it is thick; use a thinner wall or gentler curves");
  return parts;
}

/** The curves' samples moved half the thickness to each side along the mitres of their corners, joined into one band with
 *  square ends: exact for lines. */
function sampledBand(chain: RibChain, half: number): Profile {
  const pts = chain.points, left: Vec2[] = [], right: Vec2[] = [];
  const closed = apart(pts[0]!, pts.at(-1)!) <= JOINED_MM;
  const way = (i: number, j: number) => (pts[i] && pts[j] ? unit2(minus(pts[j]!, pts[i]!)) : null);
  pts.forEach((p, i) => {
    const end = pts.length - 1;
    const a = way(i - 1, i) ?? (closed && i === 0 ? way(end - 1, end) : null), b = way(i, i + 1) ?? (closed && i === end ? way(0, 1) : null);
    const one = a ?? b!;
    const m = a && b ? (unit2(plus(perp(a), perp(b))) ?? perp(a)) : perp(one);
    const s = a && b ? half / Math.max(m[0] * perp(a)[0] + m[1] * perp(a)[1], 0.25) : half;
    left.push(plus(p, m, s));
    right.push(plus(p, m, -s));
  });
  const wall = (side: readonly Vec2[], name: string, other: string) => side.slice(1).flatMap((q, i) => (apart(side[i]!, q) > JOINED_MM / 10 ? [line(side[i]!, q, `${chain.pieces[chain.of[i]!]!.curveId}:${chain.turned[chain.of[i]!] ? other : name}`)] : []));
  if (closed) {
    const [a, b] = [profileOf(wall(left, "left", "right")), profileOf(wall(right, "right", "left"))], [outer, hole] = a.area > b.area ? [a, b] : [b, a];
    return { outer: outer.outer, holes: insidePolygon(loopPolyline(hole.outer)[0]!, loopPolyline(outer.outer)) ? [{ segments: [...hole.outer.segments].reverse().map(reversedSegment) }] : [], area: outer.area - hole.area };
  }
  const ends = endNames(chain), segments = [...wall(left, "left", "right"), line(left.at(-1)!, right.at(-1)!, ends.end), ...wall(right, "right", "left").reverse().map(reversedSegment), line(right[0]!, left[0]!, ends.start)];
  return profileOf(segments);
}
