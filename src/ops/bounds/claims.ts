// What can be said of every point of a face or a seam: how far two faces lie apart along the edge they share, how they turn
// into each other there, whether a blend is the track of a ball, and how far an offset lies from what it is offset from.
// Each answer is a pair of bounds with the place of the worst value found. Only where both come from the surfaces
// themselves is a claim proven; finite samples never prove one.

import type { FaceNet, NetPiece, Vec3 } from "../../kernel/types.js";
import { exactly, fixed, hull, jCross, jDot, jMinus, jNorm2, jOver, jPlus, jRoot, jScaled, jSquared, jTimes, jUnit, middle, minus, negated, vMinus, vPlus, vScaled, type Iv, type Jet, type Jet3 } from "./interval.js";
import { centred, largest, lengthBounds, steepest, type Bounded, type Box, type Known } from "./search.js";
import { boxJets, outOf, roundBends, surfaceOver, type BendOrder, type Bends, type Place, type SurfaceOver } from "./surface.js";
import { borderAt, trimOf } from "./trim.js";

export type Outcome = "proven" | "disproven" | "sampled" | "indeterminate";
/** closed_form: by comparing the formulas of the surfaces; bounds: by branch and bound over the whole extent; samples: at places. */
export type Method = "closed_form" | "bounds" | "samples";

/** Where a claim is not decided, in space. */
export interface Open { readonly at: Vec3; readonly within_mm: number }

export interface Verdict {
  readonly outcome: Outcome;
  readonly method: Method;
  /** No value is above `upper`, and one of at least `lower` is taken at `at`. An upper bound is null where there is none. */
  readonly lower: number;
  readonly upper: number | null;
  readonly at: Vec3 | null;
  /** The share of the seam's length or the face's range, by its parameters, over which the claim is certain. */
  readonly share: number;
  readonly open: readonly Open[];
  /** Boxes, or places, that were looked at. */
  readonly work: number;
  readonly why?: string;
}

const DEG = 180 / Math.PI;
/** A bend below this (1/mm) is none. */
const FLAT = 1e-9;
/** Places that are told of what stays open, at most. */
const TOLD = 8;
const spot = (s: Jet3): Vec3 => [middle(s[0].v), middle(s[1].v), middle(s[2].v)];
const point = (box: Box): Box => box.map(([a, b]) => exactly((a + b) / 2));

function told(b: Bounded, limit: number, where: (box: Box) => Place["s"], unit = (x: number) => x): Verdict {
  const at = b.at && spot(where(b.at.map(exactly))), upper = Number.isFinite(b.upper) ? unit(b.upper) : null, lower = Math.max(0, unit(Math.max(0, b.lower)));
  const outcome: Outcome = b.lower > limit ? "disproven" : b.upper <= limit ? "proven" : "indeterminate";
  // Of neighbouring boxes one place is told.
  const open: Open[] = [];
  if (outcome === "indeterminate") {
    for (const box of b.open) {
      const s = where(box), size = Math.hypot(...s.map((x) => x.v[1] - x.v[0])) / 2, mid = spot(where(point(box))), reach = Number.isFinite(size) ? size : 0;
      const k = open.findIndex((o) => Math.hypot(o.at[0] - mid[0], o.at[1] - mid[1], o.at[2] - mid[2]) <= 2 * (o.within_mm + reach));
      if (k >= 0) open[k] = { at: open[k]!.at, within_mm: Math.max(open[k]!.within_mm, Math.hypot(open[k]!.at[0] - mid[0], open[k]!.at[1] - mid[1], open[k]!.at[2] - mid[2]) + reach) };
      else if (open.length < TOLD) open.push({ at: mid, within_mm: reach });
    }
  }
  return { outcome, method: "bounds", lower, upper, at, share: outcome === "proven" ? 1 : b.share, open, work: b.boxes };
}

/* ------------------------------------------------------ along a seam ------------------------------------------------------ */

/** An edge as one of its faces has it. */
export interface Side { readonly surface: SurfaceOver; readonly pieces: readonly NetPiece[] }

/** A side at shares of the edge; `back`: the other edge runs the other way. */
function along(side: Side, t: Iv, back: boolean): Place {
  const b = borderAt(side.pieces, back ? minus([1, 1], t) : t), turn = (j: Jet): Jet => (back ? { v: j.v, d: j.d.map(negated) } : j), p = side.surface.at(turn(b.u), turn(b.v));
  return p.smooth && !b.smooth ? { ...p, smooth: false } : p;
}

/** How far apart two faces lie along an edge, and how far their normals turn from one to the other, at the same shares of
 *  it. `same`: 1 where both look out of one body there, -1 where one looks the other way; `only`: the other one is not
 *  worked out. */
export function seam(a: Side, b: Side, limits: { readonly gap: number; readonly angle: number }, work: number, options: { readonly back?: boolean; readonly same?: 1 | -1; readonly only?: "gap" | "angle" } = {}): { readonly gap: Verdict; readonly angle: Verdict } {
  const cuts = [...new Set([...a.pieces.flatMap((p) => [p.from, p.to]), ...b.pieces.flatMap((p) => (options.back ? [1 - p.from, 1 - p.to] : [p.from, p.to]))])].sort((x, y) => x - y);
  const boxes: Box[] = cuts.flatMap((x, k) => (k + 1 < cuts.length && cuts[k + 1]! - x > 1e-12 ? [[[x, cuts[k + 1]!] as Iv]] : []));
  const two = (t: Iv): readonly [Place, Place] => [along(a, t, false), along(b, t, options.back ?? false)];
  const ask = (apart: (x: Place, y: Place) => Jet3) => (box: Box): Known => {
    const [x, y] = two(box[0]!), [mx, my] = two(point(box)[0]!), mid = apart(mx, my), e = apart(x, y);
    return { upper: lengthBounds(box, e, x.smooth && y.smooth && mx.smooth && my.smooth ? mid : null)[1], lower: lengthBounds(box, mid, null)[0] };
  };
  const at = (box: Box) => two(box[0]!)[0].s;
  // Two unit vectors whose ends lie c apart turn by 2 asin(c / 2).
  const turn = (c: number) => 2 * Math.asin(Math.min(1, c / 2)) * DEG, chord = 2 * Math.sin(Math.min(180, limits.angle) / DEG / 2);
  const not = unknown("not asked for");
  return {
    gap: options.only === "angle" ? not : told(largest(boxes, limits.gap, work, ask((x, y) => vMinus(x.s, y.s))), limits.gap, at),
    angle: options.only === "gap" ? not : told(largest(boxes, chord, work, ask((x, y) => (options.same === -1 ? vPlus(x.n, y.n) : vMinus(x.n, y.n)))), chord, at, turn),
  };
}

/* ------------------------------------------------------- over a face ------------------------------------------------------- */

const exact = (off: number, limit: number): Verdict => ({ outcome: off <= limit ? "proven" : "disproven", method: "closed_form", lower: off, upper: off, at: null, share: 1, open: [], work: 0 });
export const unknown = (why: string): Verdict => ({ outcome: "indeterminate", method: "bounds", lower: 0, upper: null, at: null, share: 0, open: [], work: 0, why });

/** Bounds the length of a vector over the face itself. */
function over(face: SurfaceOver, limit: number, work: number, apart: (box: Box) => { readonly e: Jet3; readonly smooth: boolean }): Verdict {
  const { u, v } = { u: face.net.domain[0], v: face.net.domain[1] }, where = trimOf(face.net);
  if (!where) return unknown("an edge of the face has no exact form in its parameters");
  const know = (box: Box): Known => {
    const x = apart(box), m = apart(point(box));
    return { upper: lengthBounds(box, x.e, x.smooth && m.smooth ? m.e : null)[1], lower: lengthBounds(box, m.e, null)[0], halve: steepest(box, x.e) };
  };
  const b = largest(face.cells, limit, work, know, where, [1 / (u[1] - u[0] || 1), 1 / (v[1] - v[0] || 1)]);
  return told(b, limit, (box) => face.at(...(boxJets(box) as [Jet, Jet])).s);
}

/** Two verdicts on one claim that has to hold in both ways. */
function both(a: Verdict, b: Verdict): Verdict {
  const rank = { disproven: 3, indeterminate: 2, sampled: 1, proven: 0 }, worse = rank[a.outcome] !== rank[b.outcome] ? (rank[a.outcome] > rank[b.outcome] ? a : b) : a.lower >= b.lower ? a : b;
  return { ...worse, lower: Math.max(a.lower, b.lower), upper: a.upper === null || b.upper === null ? null : Math.max(a.upper, b.upper), at: a.lower >= b.lower ? a.at : b.at, share: Math.min(a.share, b.share), work: a.work + b.work };
}

/** Whether a face is what a ball of radius `r` leaves that rolls along. Two things are asked of every line across it: that the
 *  circle through its two ends and its middle has that radius, and that all of it lies that far from the middle of the
 *  ball that touches it halfway. The deviation is the larger of both (mm); a round face is told by its radius.
 *  Which way the face looks beside its edges is not part of it: that is what a seam's angle says. */
export function rolled(net: FaceNet, r: number, limit: number, work: number): Verdict {
  const face = surfaceOver(net);
  if (!face) return unknown(`the kernel has no exact patches of a surface of kind ${net.kind}`);
  if (net.place && net.offset === null) {
    const size = net.kind === "cylinder" || net.kind === "sphere" ? net.place.sizes[0] : net.kind === "torus" ? net.place.sizes[1] : null;
    // A plane and a cone are the track of no ball: how far they are from one is measured like any other.
    if (size !== null) return exact(Math.abs(size - r), limit);
  }
  /** `across`: the parameter that runs over the blend, `k` of its range being 0 to 1. */
  const on = (across: 0 | 1, k: number, along: Jet): Place => { const [from, to] = net.domain[across], x = fixed(exactly(from + (to - from) * k), along.d.length); return across === 0 ? face.at(x, along) : face.at(along, x); };
  /** How far the radius of the line across is from r. */
  const arc = (across: 0 | 1) => (along: Jet): { readonly e: Jet; readonly s: Jet3; readonly smooth: boolean } => {
    const [p, m, q] = [on(across, 0, along), on(across, 0.5, along), on(across, 1, along)], a = vMinus(p.s, m.s), b = vMinus(q.s, m.s);
    const sides = jTimes(jTimes(jRoot(jNorm2(a)), jRoot(jNorm2(b))), jRoot(jNorm2(vMinus(a, b)))), twice = jScaled(jRoot(jNorm2(jCross(a, b))), 2);
    return { e: jMinus(jOver(sides, twice), fixed(exactly(r), along.d.length)), s: m.s, smooth: p.smooth && m.smooth && q.smooth };
  };
  /** How far a place is off the ball that touches the blend halfway across. */
  const off = (across: 0 | 1, side: 1 | -1) => (box: Box) => {
    const [u, v] = boxJets(box) as [Jet, Jet], here = face.at(u, v), there = on(across, 0.5, across === 0 ? v : u), none = fixed(exactly(0), 2);
    const e: Jet3 = [jMinus(jRoot(jNorm2(vMinus(here.s, vPlus(there.s, vScaled(there.n, side * r))))), fixed(exactly(r), 2)), none, none];
    return { e, smooth: here.smooth && there.smooth };
  };
  // Which way runs across, and on which side the ball is, by what fits better at a few places.
  const places = [0.13, 0.37, 0.61, 0.89].flatMap((x) => [0.21, 0.5, 0.83].map((y): Box => [[x, 0], [y, 1]].map(([s, k]) => { const d = net.domain[k as 0 | 1]; return exactly(d[0] + (d[1] - d[0]) * s!); })));
  const ways = ([0, 1] as const).flatMap((across) => ([1, -1] as const).map((side) => ({ across, go: off(across, side) })));
  const misfit = ways.map((w) => Math.max(...places.map((p) => lengthBounds(p, w.go(p).e, null)[0]))), { across, go } = ways[misfit.indexOf(Math.min(...misfit))]!;
  const measure = arc(across), at = (box: Box) => measure(boxJets(box)[0]!), none = fixed(exactly(0), 1);
  const radius = largest([...new Set(face.cells.map((c) => c[across === 0 ? 1 : 0]).map((c) => JSON.stringify(c)))].map((c) => [JSON.parse(c) as Iv]), limit, Math.ceil(work / 4), (box) => {
    const x = at(box), m = at(point(box)), as3 = (e: Jet): Jet3 => [e, none, none];
    return { upper: lengthBounds(box, as3(x.e), x.smooth && m.smooth ? as3(m.e) : null)[1], lower: lengthBounds(box, as3(m.e), null)[0] };
  });
  return both(told(radius, limit, (box) => at(box).s), over(face, limit, work, go));
}

/** How far apart two flat or round surfaces of one kind are all over the face, where they are parallel but for rounding: between
 *  two bounds, which take in what their axes and sizes differ by. Null where they are not. */
function parallel(net: FaceNet, from: FaceNet, face: SurfaceOver): Iv | null {
  const a = net.place, b = from.place, kind = net.kind;
  if (!a || !b || from.kind !== kind) return null;
  const dot = (p: readonly number[], q: readonly number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!, len = (p: readonly number[]) => Math.sqrt(dot(p, p));
  const cross = (p: readonly number[], q: readonly number[]) => [p[1]! * q[2]! - p[2]! * q[1]!, p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!];
  // The way between the two axes by the cross product: what is left of the whole way without the part along the axis would
  // lose it where that part is long.
  const way = [0, 1, 2].map((k) => a.origin[k]! - b.origin[k]!), aside = len(cross(way, b.axis)), turn = len(cross(a.axis, b.axis)), facing = dot(a.axis, b.axis) > 0 ? 1 : -1;
  const near = 1e-9, straight = turn < 1e-12, lean = kind === "cone" ? Math.abs(a.sizes[1] * facing - b.sizes[1]) : 0, wide = kind === "torus" ? Math.abs(a.sizes[0] - b.sizes[0]) : 0;
  const astray = kind === "plane" ? 0 : kind === "sphere" || kind === "torus" ? len(way) : aside;
  if (!(astray < near && wide < near && lean < 1e-12 && (straight || kind === "sphere"))) return null;
  // As far as the face reaches from where the two meet, which is what a turn of the axis is carried over. Twice what they
  // differ by: the one place looked at may be off by all of it one way, and the place across from it the other way.
  const all = face.cells.map((c) => face.at(...(boxJets(c) as [Jet, Jet])).s), reach = Math.max(...all.map((s) => Math.hypot(...s.map((x, k) => Math.max(Math.abs(x.v[0] - b.origin[k]!), Math.abs(x.v[1] - b.origin[k]!))))));
  const off = outOf(from, face.at(...(boxJets(point(face.cells[0]!)) as [Jet, Jet])).s)?.v, slack = 2 * (astray + wide + (kind === "sphere" ? 0 : turn + lean) * 2 * reach);
  return off && Number.isFinite(slack) ? [off[0] - slack, off[1] + slack] : null;
}

/** What a distance between two bounds says of one that should be `distance`: null where it says neither. */
function held([low, high]: Iv, distance: number, limit: number): Verdict | null {
  const upper = Math.max(Math.abs(low - distance), Math.abs(high - distance)), lower = Math.max(0, low - distance, distance - high);
  return upper <= limit || lower > limit ? { ...exact(upper, limit), outcome: upper <= limit ? "proven" : "disproven", lower, upper } : null;
}

/** Whether every point of a face lies `distance` out of the surface another one lies on, along that one's outward normal: where
 *  that other face ends is no part of it. From a flat or round face
 *  that is the true distance. From a free one it is told place by place, by the parameters the two share: null where they
 *  share none. */
export function offset(net: FaceNet, from: FaceNet, distance: number, limit: number, work: number): Verdict | null {
  const face = surfaceOver(net), base = surfaceOver(from);
  if (!face) return unknown(`the kernel has no exact patches of a surface of kind ${net.kind}`);
  if (!base) return unknown(`the kernel has no exact patches of a surface of kind ${from.kind}`);
  const same = parallel(net, from, face), all = same && held(same, distance, limit);
  if (all) return all;
  if (from.place) {
    // Two surfaces of one formula: a parallel plane, or the same axis with another radius.
    return over(face, limit, work, (box) => {
      const p = face.at(...(boxJets(box) as [Jet, Jet])), off = jMinus(outOf(from, p.s)!, fixed(exactly(distance), 2)), none = fixed(exactly(0), 2);
      return { e: [off, none, none], smooth: p.smooth };
    });
  }
  const alike = net.patches.length > 0 && net.kind === from.kind && net.patches.every((p) => from.patches.some((q) => JSON.stringify(p) === JSON.stringify(q)));
  // The kernel holds the face as the offset of the very surface the other lies on.
  if (alike) return exact(Math.abs(((net.offset ?? 0) - (from.offset ?? 0)) * (from.reversed ? -1 : 1) - distance), limit);
  const apart = (box: Box) => {
    const [u, v] = boxJets(box) as [Jet, Jet], p = face.at(u, v), q = base.at(u, v);
    return { e: vMinus(vMinus(p.s, q.s), vScaled(q.n, distance)), smooth: p.smooth && q.smooth };
  };
  const places = face.cells.map((c) => point(c)), near = Math.max(limit * 100, Math.abs(distance) * 0.05);
  if (places.some((p) => lengthBounds(p, apart(p).e, null)[0] > near)) return null;
  return over(face, limit, work, apart);
}

/* ------------------------------------------------------ the widest range ------------------------------------------------------ */

/** The least and the largest value of a function over a face, each between two bounds that are `within` of each other, unless
 *  the work runs out first. Null where the face has no exact form. */
export function range(net: FaceNet, within: number, work: number, of: (p: Place) => Jet): { readonly min: Iv; readonly max: Iv; readonly least_at: Vec3 | null; readonly most_at: Vec3 | null; readonly work: number } | null {
  const face = surfaceOver(net), where = face && trimOf(net);
  if (!face || !where) return null;
  const at = (box: Box) => face.at(...(boxJets(box) as [Jet, Jet])), unit = net.domain.map(([a, b]) => 1 / (b - a || 1));
  const end = (sign: 1 | -1) => {
    const value = (box: Box): Known => {
      const p = at(box), m = at(point(box)), f = jScaled(of(p), sign), g = jScaled(of(m), sign);
      return { upper: (p.smooth && m.smooth ? centred(box, f, g.v) : f.v)[1], lower: g.v[0], halve: steepest(box, [f]) };
    };
    return largest(face.cells, { within }, work, value, where, unit);
  };
  const top = end(1), low = end(-1);
  return { max: [top.lower, top.upper], min: [-low.upper, -low.lower], most_at: top.at && spot(at(top.at.map(exactly)).s), least_at: low.at && spot(at(low.at.map(exactly)).s), work: top.boxes + low.boxes };
}

/** The bend of a polynomial surface over a box that is tightest on one side, 1/mm: the larger eigenvalue of its shape in a frame
 *  square to the normal, below 0 where it bends the other way only. */
function bendOver({ su, sv, suu, suv, svv, n }: Bends, side: 1 | -1): Jet {
  const one = fixed([1, 1], n[0].d.length), e1 = jUnit(su), e2 = jCross(n, e1);
  // Along u and along the direction square to it: what a millimetre each way is in parameters.
  const lu = jOver(one, jRoot(jNorm2(su))), pv = jOver(one, jDot(sv, e2)), pu = jScaled(jTimes(jTimes(jDot(sv, e1), lu), pv), -1);
  const L = jDot(suu, n), M = jDot(suv, n), N = jDot(svv, n);
  const aa = jTimes(L, jSquared(lu)), ab = jTimes(lu, jPlus(jTimes(L, pu), jTimes(M, pv))), bb = jPlus(jPlus(jTimes(L, jSquared(pu)), jScaled(jTimes(M, jTimes(pu, pv)), 2)), jTimes(N, jSquared(pv)));
  return jPlus(jScaled(jPlus(aa, bb), side / 2), jRoot(jPlus(jSquared(jScaled(jMinus(aa, bb), 0.5)), jSquared(ab))));
}

/** The tightest radius of a face on one side, hollow or bulging as seen from outside, between two bounds within `share` of each
 *  other unless the work runs out. With `above` it is enough to know that it is no tighter than that. `null` radii: it does not bend that way. Null where the
 *  face has no exact form. */
export function tightest(net: FaceNet, side: "hollow" | "bulging", share: number, work: number, above?: number): { readonly radius: readonly [number, number] | null; readonly at: Vec3 | null; readonly work: number } | null {
  const face = surfaceOver(net), where = face && trimOf(net), sign = side === "hollow" ? 1 : -1;
  if (!face || !where || net.offset !== null) return null;
  const bend = (box: Box, order: BendOrder): Jet => {
    const round = roundBends(net, box[1]!);
    if (round) { const both = round.map((x) => (sign === 1 ? x : negated(x))) as [Iv, Iv]; return { v: [Math.max(both[0][0], both[1][0]), Math.max(both[0][1], both[1][1])], d: [] }; }
    const all = face.at(...(boxJets(box) as [Jet, Jet]), order).bends!.map((b) => bendOver(b, sign));
    return all.length === 1 ? all[0]! : { v: all.map((x) => x.v).reduce(hull), d: [] };
  };
  const know = (box: Box): Known => { const here = bend(box, "over"), mid = bend(point(box), "here").v, all = here.d.length ? centred(box, here, mid) : here.v; return { upper: Math.max(0, all[1]), lower: Math.max(0, mid[0]), halve: here.d.length ? steepest(box, [here]) : undefined }; };
  const b = largest(face.cells, { within: FLAT, share, under: above && 1 / above }, work, know, where, net.domain.map(([a, c]) => 1 / (c - a || 1)));
  if (b.upper <= 2 * FLAT) return { radius: null, at: null, work: b.boxes };
  return { radius: [1 / b.upper, b.lower > FLAT ? 1 / b.lower : Infinity], at: b.at && spot(face.at(...(boxJets(b.at.map(exactly)) as [Jet, Jet])).s), work: b.boxes };
}
