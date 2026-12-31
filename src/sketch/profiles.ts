// Profiles: the closed regions of a solved sketch, as upstream's crates/sketch/src/profiles.rs finds them (its lines,
// arcs and circles; NuoCAD has no free-form curves). Non-construction curves are cut where they cross or touch each
// other and where one's end lies on another (a T-junction), and the pieces form a planar graph whose vertices are
// coincident points and those cuts; dangling chains are pruned, the faces are traced with the face on the left, and
// each bounded face is a profile whose holes are the outlines of the components directly inside it. A piece both of
// whose sides are one face (a line bridging a ring to the rectangle round it) bounds nothing and is dropped. Pieces on
// top of each other between the same two vertices are one boundary, named by the earliest (upstream's
// `without_overlaps`). A circle that meets other curves at fewer than two points is a loop of its own, and the curves
// it touches are not cut there. Every piece is named by the curve it is part of, so a curve cut into pieces names
// several segments, of one profile or of several. Curve ends that nearly meet are one corner first (profile-joins.ts:
// 1e-4 mm apart, or up to 1e-3 mm where each lies on the other curve), and the curves are made to meet there.

import type { Profile, ProfileLoop, ProfileSegment, Vec2 } from "../kernel/types.js";
import { arcAngles, coincidentGroups, pointById, type SketchCurve, type SketchModel } from "./model.js";
import { JOIN_TOL, joinEnds, TANGENT_JOIN_TOL, type Carrier as JoinCarrier, type CurveEnd, type Joins } from "./profile-joins.js";
import { freeBox, freeBulge, freeLeaving, freeMeetsCircle, freeMeetsFree, freeMeetsLine, freeNearest, freePolyline, freeSelfCrossings, freeSub, type FreeCurve } from "./profiles-freeform.js";
import { splinePieces } from "./spline.js";
import { ellipseQuarters } from "./ellipse.js";

export type { Profile, ProfileLoop, ProfileSegment };

/** Chord tolerance (mm) for the polylines used to compare areas and test containment. */
const SAG = 0.01;
/** How near (mm) a crossing, or a curve's end, must lie to a curve to cut it there (upstream's `MERGE_TOL * 10` for
 *  crossings); a line within it of a circle's radius, or circles within it of touching, touch at one point. */
const ON = 1e-5;
/** How near (mm) two points must lie to be one vertex (upstream's `MERGE_TOL`). */
const MERGE = 1e-6;
const TAU = 2 * Math.PI;

interface Edge {
  readonly curveId: string;
  readonly u: string; // vertex at the piece's start
  readonly v: string; // vertex at the piece's end
  /** Polyline from u to v. */
  readonly poly: Vec2[];
  readonly seg: (forward: boolean) => ProfileSegment;
  /** The circle an arc piece lies on, and its middle; absent for a line. */
  readonly round?: { readonly center: Vec2; readonly r: number; readonly mid: Vec2 };
  /** A free-form piece's middle, to tell pieces on one path apart. */
  readonly free?: { readonly mid: Vec2 };
  /** The area between an arc piece and its chord, left of it run forward (0 for a line): faces sum their exact area
   *  from their chords and these. */
  readonly bulge: number;
  /** The curve it is a piece of, and where on it the piece starts and ends (a line's fractions, an arc's angles past
   *  its start). */
  readonly carrier: Carrier;
  readonly t0: number;
  readonly t1: number;
}

interface HalfEdge {
  readonly edge: Edge;
  readonly forward: boolean;
  readonly from: string;
  readonly to: string;
  /** The tangent's direction leaving `from`. */
  readonly angle: number;
  /** Signed curvature leaving `from`: positive turning left (a counter-clockwise arc), 0 for a line. */
  readonly bend: number;
  /** The piece's chord (mm): how far its bend has to cross back a neighbour leaving along nearly its tangent. */
  readonly chord: number;
}

/** A curve to cut: a line from `a` to `b`, or a circle's arc from `a0` counter-clockwise through `sweep` (a whole circle:
 *  2π and no ends). `cuts` are where other curves cut it: the parameter (a line's fraction, an arc's angle past `a0`),
 *  the vertex there, and the curve that cut it. */
interface Carrier {
  readonly id: string;
  readonly line?: { readonly a: Vec2; readonly b: Vec2 };
  readonly round?: { readonly c: Vec2; readonly r: number; readonly a0: number; readonly sweep: number };
  /** A free-form curve (profiles-freeform.ts): its parameter runs from 0 to its piece count. */
  readonly free?: FreeCurve;
  /** The sketch curve it is part of, when that is not `id`: a spline that crosses itself is one carrier per stretch
   *  between its crossings (`<curve>#<n>`), each a piece of the spline. */
  readonly curveId?: string;
  readonly ends: readonly [string, string] | null;
  readonly box: Box;
  readonly cuts: { at: number; v: string; by: string }[];
  /** The vertices it is cut at, each once (several curves may cut it at one place). */
  readonly cutAt: Set<string>;
  /** A whole circle's cuts the early stop holds back until it is cut at two places (`sure`): one met at fewer stays
   *  whole and cuts nothing. */
  pending: number;
  sure: boolean;
}

export interface ProfileResult {
  readonly profiles: readonly Profile[];
  /** Why there are none: the sketch is too large to trace, or the tracer failed. */
  readonly error?: string;
  /** A line and an arc that touch along a stretch were taken as one there (settledOverlaps), so there may be regions that
   *  were not found before that (`apart`). */
  readonly touches?: true;
}

/** The most curve pairs the crossing search compares: past it a sketch reports that it is too large to trace, rather
 *  than holding the worker. Pairs whose boxes are apart, and circles and arcs whose circles cannot meet (concentric
 *  rings), cost nothing. */
export const PROFILE_WORK = 4_000_000;

/** The most times one spline may cross itself before the sketch is too large to find its profiles: each crossing splits
 *  it in two more curves, compared pairwise. */
export const MAX_SELF_CROSSINGS = 1000;

/** The most pieces the cut curves may make (upstream profiles.rs MAX_EDGES): crossings, not pairs, set the cost of
 *  tracing, so a grid of crossing lines well inside PROFILE_WORK is refused here rather than holding the worker. */
export const MAX_PIECES = 50_000;

const tooManyPieces = `the sketch is too large to find its profiles (its curves cut each other into more than ${MAX_PIECES} pieces)`;

/** The vertices profile finding puts points at: one per coincidence group, and groups (or crossings) at one place, within
 *  MERGE, are one vertex too, as the coincident constraints that would tie them would make them. `pos` looks a point up
 *  (loose-end markers pass a map's; model.ts's pointById scans the list). */
export interface ProfileVertices {
  /** The vertex of a sketch point. */
  readonly vertex: (pid: string) => string;
  /** The vertex at `pos`, a new one named `id` when none is there yet. */
  readonly vertexAt: (pos: Vec2, id: string) => string;
  /** Where each vertex is. */
  readonly at: Map<string, Vec2>;
  readonly grid: Map<string, string[]>;
  readonly cell: (x: number) => number;
}

export function profileVertices(m: SketchModel, pos: (pid: string) => Vec2 = (pid) => pointById(m, pid).pos): ProfileVertices {
  const groups = coincidentGroups(m);
  const at = new Map<string, Vec2>();
  const grid = new Map<string, string[]>();
  const cell = (x: number) => Math.floor(x / (MERGE * 100));
  const vertexAt = (p: Vec2, id: string): string => {
    const cx = cell(p[0]), cy = cell(p[1]);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const w of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(at.get(w)!, p) < MERGE) return w;
      }
    }
    at.set(id, p);
    const key = `${cx},${cy}`;
    grid.set(key, [...(grid.get(key) ?? []), id]);
    return id;
  };
  const vertexOf = new Map<string, string>();
  const vertex = (pid: string): string => {
    const g = groups.get(pid) ?? pid;
    let id = vertexOf.get(g);
    if (!id) vertexOf.set(g, (id = vertexAt(pos(pid), g)));
    return id;
  };
  return { vertex, vertexAt, at, grid, cell };
}

/** Both ends of each line and arc among `curves`, at their vertices, as profile-joins.ts joins them: a curve whose ends
 *  are one vertex has none to join, and a line too short to have a direction joins without a carrier. */
export function curveEnds(curves: readonly SketchCurve[], vertex: (pid: string) => string, pos: (pid: string) => Vec2): CurveEnd[] {
  const ends: CurveEnd[] = [];
  for (const c of curves) {
    // Splines and ellipses join no ends (upstream joins lines and arcs); a spline's end in a corner they form joins it.
    if (c.type !== "line" && c.type !== "arc") continue;
    const u = vertex(c.start), v = vertex(c.end);
    if (u === v) continue;
    let carrier: JoinCarrier | null;
    if (c.type === "line") {
      const a = pos(c.start), b = pos(c.end);
      carrier = dist(a, b) > MERGE ? { kind: "line", a, b } : null;
    } else {
      const ctr = pos(c.center);
      carrier = { kind: "circle", c: ctr, r: dist(pos(c.start), ctr) };
    }
    ends.push({ vertex: u, curve: c.id, carrier, other: v }, { vertex: v, curve: c.id, carrier, other: u });
  }
  return ends;
}

/** `apart`: a line's and an arc's pieces that touch along a stretch stay two (settledOverlaps), as every profile was found
 *  before they could be one: a step recorded then keeps the regions it was made of. */
export function findProfiles(m: SketchModel, opts: { readonly work?: number; readonly apart?: boolean } = {}): ProfileResult {
  const curves = m.curves.filter((c) => !c.construction);
  // Points at the same place are one vertex, as the coincident constraints that tie them would make them; so are the
  // cuts where curves cross.
  const { vertex, vertexAt, at, grid, cell } = profileVertices(m);
  let crossings = 0;
  const crossing = (pos: Vec2) => vertexAt(pos, `#x${++crossings}`);

  // Ends of lines and arcs that lie close together are one corner (profile-joins.ts): each joined vertex is its corner's
  // root, at the corner, and the curves ending there are made to meet at it.
  const joins = joinedEnds(m, curves, vertex, at, grid, cell);
  const corner = (pid: string): { v: string; pos: Vec2 } => {
    const v = joins.root(vertex(pid));
    return { v, pos: joins.corners.get(v) ?? pointById(m, pid).pos };
  };

  // `left`: the crossing work (a spline's self-crossing search spends from it too). `cuts`: a bound on the places curves
  // are cut at (each starts a piece; twice the cap, for circles a lonely partner leaves whole), so a grid far past
  // MAX_PIECES stops comparing early. Curves that only share ends, or meet one another at one place, count once per
  // curve and place, and cuts on or by a whole circle count once it is cut at two places.
  const work = { left: opts.work ?? PROFILE_WORK, cuts: 2 * MAX_PIECES };
  const carriers: Carrier[] = [];
  for (const c of curves) {
    if (c.type === "line") {
      const { v: u, pos: a } = corner(c.start), { v, pos: b } = corner(c.end);
      if (u === v) continue; // a line whose ends are tied: no boundary
      carriers.push({ id: c.id, line: { a, b }, ends: [u, v], box: grown(boxOf([a, b])), cuts: [], cutAt: new Set(), pending: 0, sure: false });
    } else if (c.type === "spline") {
      const pieces = splinePieces(m, c);
      if (!pieces.length) continue;
      // Its ends take part in a joined corner as the lines and arcs ending there do.
      const ends = c.periodic ? null : ([corner(c.points[0]!).v, corner(c.points.at(-1)!).v] as const);
      // A spline whose ends are tied is a closed loop, as a whole circle is.
      const closed = !ends || ends[0] === ends[1];
      const free: FreeCurve = { pieces, closed };
      const selfs = freeSelfCrossings(free, work, MAX_SELF_CROSSINGS);
      if (!selfs) return { profiles: [], error: `the sketch is too large to find its profiles (spline ${c.id} crosses itself more than ${MAX_SELF_CROSSINGS} times, or its search passes the work cap)` };
      if (!selfs.length) {
        carriers.push({ id: c.id, free, ends: closed ? null : ends, box: grown(freeBox(free)), cuts: [], cutAt: new Set(), pending: 0, sure: false });
        continue;
      }
      // A spline that crosses itself is cut there before anything else: each stretch between crossings is a curve of its
      // own (a loop when it starts and ends at one crossing), so a figure-eight is two regions, not one face that
      // crosses itself. Lines and arcs cannot cross themselves.
      const n = pieces.length;
      const cutsAt = selfs
        .flatMap((x) => {
          const v = crossing(x.p);
          return [{ at: x.u, v }, { at: x.v, v }];
        })
        .sort((a, b) => a.at - b.at)
        .filter((x, i, all) => i === 0 || x.at - all[i - 1]!.at > 1e-9)
        // On a closed curve, a cut just short of its end is the first cut, round again.
        .filter((x, _, all) => !closed || x === all[0] || all[0]!.at + n - x.at > 1e-9);
      const stops = closed ? [...cutsAt, { at: cutsAt[0]!.at + n, v: cutsAt[0]!.v }] : [{ at: 0, v: ends![0] }, ...cutsAt, { at: n, v: ends![1] }];
      for (let i = 0; i + 1 < stops.length; i++) {
        const s0 = stops[i]!, s1 = stops[i + 1]!;
        if (s1.at - s0.at < 1e-9) continue;
        const sub = freeSub(free, s0.at, s1.at, true);
        const loop = s0.v === s1.v;
        const part: FreeCurve = { pieces: sub.pieces, closed: loop };
        // A loop keeps its crossing as a cut, so a curve that also crosses it joins the graph at that vertex.
        carriers.push({ id: `${c.id}#${i}`, curveId: c.id, free: part, ends: loop ? null : [s0.v, s1.v], box: grown(freeBox(part)), cuts: loop ? [{ at: 0, v: s0.v, by: c.id }] : [], cutAt: new Set(loop ? [s0.v] : []), pending: 0, sure: false });
      }
    } else if (c.type === "ellipse") {
      // Four exact rational quarters (upstream exact_segs), a closed loop as a whole circle is.
      const free: FreeCurve = { ...ellipseQuarters(m, c), closed: true };
      carriers.push({ id: c.id, free, ends: null, box: grown(freeBox(free)), cuts: [], cutAt: new Set(), pending: 0, sure: false });
    } else if (c.type === "circle") {
      const ctr = pointById(m, c.center).pos;
      carriers.push({ id: c.id, round: { c: ctr, r: c.r, a0: 0, sweep: TAU }, ends: null, box: roundBox(ctr, c.r), cuts: [], cutAt: new Set(), pending: 0, sure: false });
    } else {
      const ctr = pointById(m, c.center).pos, s = pointById(m, c.start).pos;
      const r = dist(s, ctr);
      let [a0, a1] = arcAngles(m, c);
      const { v: u, pos: ps } = corner(c.start), { v, pos: pe } = corner(c.end);
      // An end joined into a corner moves round its circle to the corner (a turn of at most a join's length).
      const turn = (th: number, p: Vec2) => th + wrapPi(Math.atan2(p[1] - ctr[1], p[0] - ctr[0]) - th);
      if (joins.corners.has(u)) a0 = turn(a0, ps);
      if (joins.corners.has(v)) a1 = turn(a1, pe);
      if (u !== v && !(a1 > a0)) continue; // an arc shorter than the joins that moved its ends: a point
      // An arc whose ends are tied is a whole circle.
      carriers.push({ id: c.id, round: { c: ctr, r, a0, sweep: u === v ? TAU : a1 - a0 }, ends: u === v ? null : [u, v], box: roundBox(ctr, r), cuts: [], cutAt: new Set(), pending: 0, sure: false });
    }
  }

  // Cut every pair of curves where they meet.
  try {
    for (let i = 0; i < carriers.length; i++) {
      for (let j = i + 1; j < carriers.length; j++) cutPair(carriers[i]!, carriers[j]!, at, crossing, work);
    }
  } catch (e) {
    if (e instanceof TooManyCuts) return { profiles: [], error: tooManyPieces };
    if (e instanceof OutOfWork) return { profiles: [], error: `the sketch is too large to find its profiles (more than ${opts.work ?? PROFILE_WORK} units of crossing work: a curve pair, and each spline or ellipse piece, one)` };
    throw e;
  }
  // A whole circle met at fewer than two points stays a loop, and does not cut what it touches. Its cuts dropped, another
  // circle may be met at fewer than two (the middle ball of a snowman), so this runs until none is left.
  // A worklist: a circle that turns lonely sends only the circles it cut to be counted again.
  const lonely = new Set<string>();
  const byId = new Map(carriers.map((k) => [k.id, k]));
  const queue = carriers.filter((k) => !k.ends);
  for (let k = queue.pop(); k; k = queue.pop()) {
    if (lonely.has(k.id) || new Set(k.cuts.filter((x) => !lonely.has(x.by)).map((x) => x.v)).size >= 2) continue;
    lonely.add(k.id);
    for (const x of k.cuts) {
      const other = byId.get(x.by);
      if (other && !other.ends && !lonely.has(other.id)) queue.push(other);
    }
  }
  for (const k of carriers) {
    const cuts = k.cuts.filter((x) => !lonely.has(x.by) && !lonely.has(k.id)).sort((a, b) => a.at - b.at);
    k.cuts.length = 0;
    const seen = new Set<string>();
    for (const x of cuts) if (!seen.has(x.v)) seen.add(x.v), k.cuts.push(x);
  }
  const pieces = carriers.reduce((n, k) => n + (lonely.has(k.id) ? 0 : k.cuts.length + (k.ends ? 1 : 0)), 0);
  if (pieces > MAX_PIECES) return { profiles: [], error: tooManyPieces };

  const edges: Edge[] = [];
  const loops: { curveId: string; key: string; poly: Vec2[]; seg: ProfileSegment & { kind: "circle" | "bezier" }; area?: number }[] = [];
  const loopOf = (k: Carrier) => {
    if (k.free) {
      const n = k.free.pieces.length, at = freePolyline(k.free, 0, 0)[0]!;
      const curveId = k.curveId ?? k.id;
      loops.push({ curveId, key: k.id, poly: freePolyline(k.free, 0, n), seg: { kind: "bezier", from: at, to: at, ...freeSub(k.free, 0, n, true), curveId }, area: freeBulge(k.free, 0, n) });
      return;
    }
    const { c, r } = k.round!;
    loops.push({ curveId: k.id, key: k.id, poly: arcPoly(c, r, 0, TAU), seg: { kind: "circle", center: c, r, curveId: k.id }, area: Math.PI * r * r });
  };
  for (const k of carriers) {
    if (lonely.has(k.id)) {
      loopOf(k);
      continue;
    }
    const last = k.line ? 1 : k.free ? k.free.pieces.length : k.round!.sweep;
    const stops = k.ends ? [{ at: 0, v: k.ends[0] }, ...k.cuts, { at: last, v: k.ends[1] }] : [...k.cuts, { at: k.cuts[0]!.at + period(k), v: k.cuts[0]!.v }];
    for (let n = 0; n + 1 < stops.length; n++) if (stops[n]!.v !== stops[n + 1]!.v) edges.push(piece(k, stops[n]!, stops[n + 1]!, at));
  }

  const whole = withoutHairlines(edges, at);
  const settled = opts.apart ? { live: withoutOverlaps(whole, () => false).live, touches: false } : settledOverlaps(whole);
  let live = settled.live;
  let faces: { halves: HalfEdge[]; poly: Vec2[]; area: number }[];
  for (;;) {
    live = withoutDanglers(live);
    faces = traceFaces(live);
    // A piece with the same face on both sides (a bridge between two outlines) bounds nothing: drop it and trace again.
    const bridges = new Set<Edge>();
    for (const f of faces) {
      const seen = new Set<Edge>();
      for (const h of f.halves) seen.has(h.edge) ? bridges.add(h.edge) : seen.add(h.edge);
    }
    if (bridges.size) {
      live = live.filter((e) => !bridges.has(e));
      continue;
    }
    // Pieces of one curve that only each other meet (where a pruned or bridging curve cut it) are one piece again; a
    // circle whose pieces close round it so is a loop of its own, and what it touched may dangle now.
    const joined = rejoined(live, at);
    joined.closed.forEach(loopOf);
    if (joined.edges.length === live.length) break;
    live = joined.edges;
  }

  // Connected components: an outline is a hole only of a region of another component.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    // Path compression: every vertex on the way points at the root, so a component of many vertices is not walked
    // again for each of them.
    for (let y = x; y !== r; ) {
      const next = parent.get(y)!;
      parent.set(y, r);
      y = next;
    }
    return r;
  };
  for (const e of live) {
    const a = find(e.u), b = find(e.v);
    if (a !== b) parent.set(a, b);
  }

  /** `probe`: a point inside the outline, to test which region holds it (not a point of its boundary, which may touch
   *  the region's). */
  interface Outline { loop: ProfileLoop; poly: Vec2[]; area: number; comp: string; probe: Vec2 }
  interface Region extends Outline { holes: Outline[] }
  const regions: Region[] = [];
  const outlines: Outline[] = [];
  for (const f of faces) {
    const loop: ProfileLoop = { segments: f.halves.map((x) => x.edge.seg(x.forward)) };
    const comp = find(f.halves[0]!.from);
    // Counter-clockwise faces are bounded regions; a component's clockwise face is its outline seen from outside.
    if (f.area > 1e-12) regions.push({ loop, poly: f.poly, area: f.area, comp, probe: f.poly[0]!, holes: [] });
    else if (f.area < -1e-12) outlines.push({ loop, poly: f.poly, area: -f.area, comp, probe: interiorPoint(f.poly, []) ?? f.poly[0]! });
  }
  for (const l of loops) {
    const comp = `#loop:${l.key}`;
    if (l.seg.kind === "bezier") {
      // A closed free-form curve on its own: counter-clockwise as a region, clockwise as a hole.
      const ccw = (l.area ?? 0) >= 0, area = Math.abs(l.area ?? 0);
      const back = reversedSegment(l.seg);
      const [region, hole] = ccw ? [l.seg, back] : [back, l.seg];
      const poly = ccw ? l.poly : [...l.poly].reverse();
      const probe = interiorPoint(poly, []) ?? poly[0]!;
      regions.push({ loop: { segments: [region] }, poly, area, comp, probe, holes: [] });
      outlines.push({ loop: { segments: [hole] }, poly: [...poly].reverse(), area, comp, probe });
      continue;
    }
    const area = Math.PI * l.seg.r * l.seg.r;
    regions.push({ loop: { segments: [l.seg] }, poly: l.poly, area, comp, probe: l.seg.center, holes: [] });
    outlines.push({ loop: { segments: [l.seg] }, poly: [...l.poly].reverse(), area, comp, probe: l.seg.center });
  }
  // An outline is a hole of the smallest region of another component that contains it.
  // A loop drawn twice on top of itself is no hole of its copy (#10521).
  for (const o of outlines) {
    const holder = regions.filter((r) => r.area > o.area && r.comp !== o.comp && inside(o.probe, r.poly) && !sameLoop(r, o)).sort((a, b) => a.area - b.area)[0];
    if (holder) holder.holes.push(o);
  }
  // A loop drawn twice is one hole of the region round it, the one listed first (upstream without_repeated_loops); a hole
  // inside a hole of the same region belongs to the inner region only.
  for (const r of regions) r.holes = r.holes.filter((h, i) => !r.holes.slice(0, i).some((g) => sameLoop(g, h)));
  for (const r of regions) r.holes = r.holes.filter((h) => !r.holes.some((g) => g !== h && g.area > h.area && inside(h.probe, g.poly)));
  const profiles = regions
    .map((r) => ({ outer: r.loop, holes: r.holes.map((h) => h.loop), area: r.area - r.holes.reduce((s, h) => s + h.area, 0), at: centroid(r.poly) }))
    .sort((a, b) => b.area - a.area || firstId(a).localeCompare(firstId(b)) || a.at[0] - b.at[0] || a.at[1] - b.at[1])
    .map(({ outer, holes, area }) => ({ outer, holes, area }));
  return { profiles, ...(settled.touches ? { touches: true as const } : {}) };
}

/** The piece of curve `k` from one stop on it to another: from the curve's end, or from the foot of a cut on it. It
 *  starts and ends exactly at its vertices' positions (`at`), so pieces meeting at a vertex close a loop exactly, as
 *  upstream's loops close (an arc's end may lie a solver's residual off its circle, a cut's vertex a hair off the curve). */
function piece(k: Carrier, from: { at: number; v: string }, to: { at: number; v: string }, at: ReadonlyMap<string, Vec2>): Edge {
  const { at: t0, v: u } = from, { at: t1, v } = to, id = k.curveId ?? k.id;
  const base = { curveId: id, u, v, carrier: k, t0, t1 };
  if (k.free) {
    const fc = k.free, poly = freePolyline(fc, t0, t1);
    poly[0] = at.get(u) ?? poly[0]!;
    poly[poly.length - 1] = at.get(v) ?? poly.at(-1)!;
    const fw = freeSub(fc, t0, t1, true), bw = freeSub(fc, t0, t1, false);
    const s = poly[0]!, e = poly.at(-1)!;
    return { ...base, poly, bulge: freeBulge(fc, t0, t1), free: { mid: freePolyline(fc, (t0 + t1) / 2, (t0 + t1) / 2)[0]! }, seg: (f) => ({ kind: "bezier", from: f ? s : e, to: f ? e : s, ...(f ? fw : bw), curveId: id }) };
  }
  if (k.line) {
    const a = at.get(u)!, b = at.get(v)!;
    return { ...base, poly: [a, b], bulge: 0, seg: (f) => ({ kind: "line", from: f ? a : b, to: f ? b : a, curveId: id }) };
  }
  const { c, r, a0 } = k.round!;
  const poly = arcPoly(c, r, a0 + t0, a0 + t1);
  poly[0] = at.get(u)!;
  poly[poly.length - 1] = at.get(v)!;
  const s = poly[0]!, e = poly.at(-1)!;
  const tm = a0 + (t0 + t1) / 2, mid: Vec2 = [c[0] + r * Math.cos(tm), c[1] + r * Math.sin(tm)];
  const sweep = t1 - t0, bulge = ((r * r) / 2) * (sweep - Math.sin(sweep));
  return { ...base, poly, round: { center: c, r, mid }, bulge, seg: (f) => ({ kind: "arc", from: f ? s : e, to: f ? e : s, center: c, mid, ccw: f, curveId: id }) };
}

/**
 * Edges without hairline pairs (upstream island_loops, #14520): a piece no longer than the join tolerance that runs
 * beside another piece between the same two vertices is a point, and its ends become one vertex (a split next to where a
 * curve touches an arc leaves such pairs, and the hairline face they close hides the profile around them). A short piece
 * with no such partner is a gap the sketch keeps open, so it stays. The vertex kept is a curve's end where one is, and
 * the pieces ending at the other are made to end there.
 */
function withoutHairlines(edges: readonly Edge[], at: Map<string, Vec2>): Edge[] {
  // Contracting a pair can make another (a piece that ran beside the contracted one now ends where its partner does).
  for (let live = [...edges]; ; ) {
    const next = contractHairlines(live, at);
    if (next.length === live.length) return live;
    live = next;
  }
}

function contractHairlines(edges: readonly Edge[], at: Map<string, Vec2>): Edge[] {
  const pair = (e: Edge) => (e.u < e.v ? `${e.u}|${e.v}` : `${e.v}|${e.u}`);
  const between = new Map<string, number>();
  for (const e of edges) between.set(pair(e), (between.get(pair(e)) ?? 0) + 1);
  const into = new Map<string, string>();
  const find = (x: string): string => (into.has(x) ? find(into.get(x)!) : x);
  // A free-form piece's length is its polyline's.
  const length = (e: Edge) => (e.carrier.line ? dist(e.poly[0]!, e.poly.at(-1)!) : e.carrier.round ? e.carrier.round.r * Math.abs(e.t1 - e.t0) : e.poly.reduce((sum, p, i) => sum + (i ? dist(e.poly[i - 1]!, p) : 0), 0));
  const short = (e: Edge) => length(e) <= JOIN_TOL;
  const kept = edges.filter((e) => {
    if (e.u === e.v || between.get(pair(e))! < 2 || !short(e)) return true;
    const a = find(e.u), b = find(e.v);
    if (a !== b) b.startsWith("#x") ? into.set(b, a) : into.set(a, b);
    return false;
  });
  if (!into.size) return [...edges];
  return kept.flatMap((e) => {
    const u = find(e.u), v = find(e.v);
    if (u === e.u && v === e.v) return [e];
    // A line piece whose ends became one vertex bounds nothing.
    if (u === v && e.carrier.line) return [];
    return [piece(e.carrier, { at: e.t0, v: u }, { at: e.t1, v }, at)];
  });
}

/** Pieces of one curve joined again where nothing else meets them: at a vertex with two edges, both of one curve, one
 *  ending where the other starts. Pieces that close round a whole circle so are not an edge but the circle, `closed`. */
function rejoined(edges: readonly Edge[], pos: ReadonlyMap<string, Vec2>): { edges: Edge[]; closed: Carrier[] } {
  const live = new Set(edges);
  const at = new Map<string, Set<Edge>>();
  const link = (e: Edge) => {
    for (const w of [e.u, e.v]) {
      let list = at.get(w);
      if (!list) at.set(w, (list = new Set()));
      list.add(e);
    }
  };
  const unlink = (e: Edge) => {
    live.delete(e);
    for (const w of [e.u, e.v]) at.get(w)?.delete(e);
  };
  edges.forEach(link);
  const closed: Carrier[] = [];
  const queue = [...at.keys()];
  while (queue.length) {
    const w = queue.pop()!;
    const list = at.get(w);
    if (!list || list.size !== 2) continue;
    const [x, y] = [...list] as [Edge, Edge];
    if (x.carrier !== y.carrier) continue;
    const [first, second] = x.v === w && y.u === w ? [x, y] : y.v === w && x.u === w ? [y, x] : [null, null];
    if (!first || !second) continue;
    unlink(first), unlink(second);
    if (first.u === second.v) {
      // Pieces closing round a whole circle are the circle; a line's pieces back at their start bound nothing.
      if (first.carrier.round) closed.push(first.carrier);
      queue.push(first.u);
      continue;
    }
    // Round a whole circle the second piece's angles follow the first's past a full turn.
    const shift = second.t0 < first.t1 - 1e-9 ? period(first.carrier) : 0;
    const merged = piece(first.carrier, { at: first.t0, v: first.u }, { at: second.t1 + shift, v: second.v }, pos);
    live.add(merged);
    link(merged);
    queue.push(merged.u, merged.v);
  }
  return { edges: [...live], closed };
}

/** How far apart (radians) two tangents leaving a vertex may be and still be one direction, which their curvature then
 *  orders (upstream's TANGENT_ANGLE_TOL: curves the solver holds tangent differ by about 1e-7). */
const TANGENT_ANGLE = 1e-6;

/** Whether two pieces leaving one vertex `angle` radians apart, with curvatures `dk` apart and the shorter `reach` mm long,
 *  leave it the same way, so that their curvature orders them (upstream leave_same_way, #16566): their tangents are
 *  within TANGENT_ANGLE, or the bend crosses them back within TANGENT_JOIN_TOL of the vertex and within both pieces. An
 *  end joined that far along a tangent tilts an arc's tangent by about that over its radius. */
function sameWay(angle: number, dk: number, reach: number): boolean {
  return Math.abs(angle) <= Math.max(TANGENT_ANGLE, Math.abs(dk) * Math.min(Math.max(reach, 0), TANGENT_JOIN_TOL) * 0.5);
}

/** The direction a piece leaves its start (or, run backward, its end) and how it bends there. */
function leaving(e: Edge, forward: boolean): { angle: number; bend: number } {
  const k = e.carrier;
  if (k.free) return freeLeaving(k.free, forward ? e.t0 : e.t1, forward);
  if (k.line) {
    const [a, b] = forward ? [e.poly[0]!, e.poly.at(-1)!] : [e.poly.at(-1)!, e.poly[0]!];
    return { angle: Math.atan2(b[1] - a[1], b[0] - a[0]), bend: 0 };
  }
  const { r, a0 } = k.round!;
  const th = a0 + (forward ? e.t0 : e.t1);
  // Counter-clockwise along the circle forward, clockwise backward.
  return forward ? { angle: Math.atan2(Math.cos(th), -Math.sin(th)), bend: 1 / r } : { angle: Math.atan2(-Math.cos(th), Math.sin(th)), bend: -1 / r };
}

/**
 * The pieces leaving one vertex, counter-clockwise. Pieces leaving along one tangent are ordered by how they bend
 * (upstream leave_same_way): the one turning left more lies further counter-clockwise; equal ones by direction, then
 * curve, so tracing is deterministic. The order starts after the widest gap between directions, so no fixed angle (atan2's seam at -x)
 * splits pieces whose tangents differ by solver noise; a gap that wide is far above TANGENT_ANGLE for any vertex.
 */
function aroundVertex(list: readonly HalfEdge[]): HalfEdge[] {
  const raw = [...list].sort((a, b) => a.angle - b.angle);
  let cut = 0;
  let widest = raw[0]!.angle + 2 * Math.PI - raw.at(-1)!.angle;
  for (let i = 1; i < raw.length; i++) {
    const gap = raw[i]!.angle - raw[i - 1]!.angle;
    if (gap > widest) (widest = gap), (cut = i);
  }
  const turned = raw.map((h, i) => ({ h, angle: i < cut ? h.angle + 2 * Math.PI : h.angle, group: 0 }));
  turned.sort((a, b) => a.angle - b.angle);
  // One direction is a run whose neighbours leave the same way (sameWay; a comparator with the tolerance in it would not
  // be transitive, and ids would reorder nearly parallel lines); inside it by bend, then angle, then curve and direction.
  turned.forEach((x, i) => {
    const prev = turned[i - 1];
    x.group = !prev ? 0 : sameWay(x.angle - prev.angle, x.h.bend - prev.h.bend, Math.min(x.h.chord, prev.h.chord)) ? prev.group : prev.group + 1;
  });
  turned.sort((a, b) => a.group - b.group || a.h.bend - b.h.bend || a.angle - b.angle || a.h.edge.curveId.localeCompare(b.h.edge.curveId) || Number(a.h.forward) - Number(b.h.forward));
  return turned.map((x) => x.h);
}

/** Edges without dangling chains: a vertex with one edge bounds no region. */
function withoutDanglers(edges: readonly Edge[]): Edge[] {
  let live = [...edges];
  for (;;) {
    const degree = new Map<string, number>();
    for (const e of live) degree.set(e.u, (degree.get(e.u) ?? 0) + 1), degree.set(e.v, (degree.get(e.v) ?? 0) + 1);
    const next = live.filter((e) => degree.get(e.u)! > 1 && degree.get(e.v)! > 1);
    if (next.length === live.length) return live;
    live = next;
  }
}

/** The faces of the graph: from each half-edge, turn to the next edge clockwise from the way back, keeping the face on
 *  the left. */
function traceFaces(live: readonly Edge[]): { halves: HalfEdge[]; poly: Vec2[]; area: number }[] {
  const out = new Map<string, HalfEdge[]>();
  const halves: HalfEdge[] = [];
  for (const e of live) {
    for (const forward of [true, false]) {
      const h: HalfEdge = { edge: e, forward, from: forward ? e.u : e.v, to: forward ? e.v : e.u, ...leaving(e, forward), chord: dist(e.poly[0]!, e.poly.at(-1)!) };
      halves.push(h);
      const list = out.get(h.from) ?? [];
      list.push(h);
      out.set(h.from, list);
    }
  }
  for (const [v, list] of out) out.set(v, aroundVertex(list));
  const used = new Set<HalfEdge>();
  const faces: { halves: HalfEdge[]; poly: Vec2[]; area: number }[] = [];
  for (const start of halves) {
    if (used.has(start)) continue;
    const face: HalfEdge[] = [];
    let h = start;
    for (let guard = 0; guard <= halves.length && !used.has(h); guard++) {
      used.add(h);
      face.push(h);
      const around = out.get(h.to)!;
      const back = around.find((x) => x.edge === h.edge && x.forward !== h.forward)!;
      const i = around.indexOf(back);
      h = around[(i - 1 + around.length) % around.length]!;
    }
    const poly = face.flatMap((x) => (x.forward ? x.edge.poly : [...x.edge.poly].reverse()).slice(0, -1));
    // Exact: each piece's chord (the shoelace term) and, for an arc, the segment between it and its chord.
    const area = face.reduce((sum, x) => {
      const a = x.edge.poly[0]!, b = x.edge.poly.at(-1)!;
      return sum + ((a[0] * b[1] - b[0] * a[1]) / 2 + x.edge.bulge) * (x.forward ? 1 : -1);
    }, 0);
    faces.push({ halves: face, poly, area });
  }
  return faces;
}

/**
 * Of edges lying on top of each other between the same two vertices, the first in sketch order (upstream's
 * `without_overlaps`): two lines between the same vertices run along one path, and so do two arcs on one circle
 * through the same middle (not the two halves of a circle). Kept both, they would bound a sliver of no area and the
 * regions on both sides would merge. A line and an arc are one path only where they touch (touchesAlong) and `joins` allows
 * it for the arc's piece (settledOverlaps). `twins`: each piece left out, with the one that stands for it.
 */
function withoutOverlaps(edges: readonly Edge[], joins: (arc: Edge) => boolean): { live: Edge[]; twins: ReadonlyMap<Edge, Edge> } {
  const tol = 1e-6;
  const samePath = (a: Edge, b: Edge): boolean => {
    if (a.free || b.free) return !!a.free && !!b.free && Math.hypot(a.free.mid[0] - b.free.mid[0], a.free.mid[1] - b.free.mid[1]) <= 2 * tol;
    if (!a.round && !b.round) return true;
    if (!a.round || !b.round) return a.round ? joins(a) && touchesAlong(b, a) : joins(b) && touchesAlong(a, b);
    const d = (x: Vec2, y: Vec2) => Math.hypot(x[0] - y[0], x[1] - y[1]);
    return d(a.round.center, b.round.center) + Math.abs(a.round.r - b.round.r) <= tol && d(a.round.mid, b.round.mid) <= 2 * tol;
  };
  const between = new Map<string, Edge[]>(), twins = new Map<Edge, Edge>();
  const live = edges.filter((e) => {
    const key = e.u < e.v ? `${e.u}|${e.v}` : `${e.v}|${e.u}`;
    const list = between.get(key) ?? [];
    const twin = list.find((f) => samePath(f, e));
    if (twin) {
      twins.set(e, twin);
      return false;
    }
    list.push(e);
    between.set(key, list);
    return true;
  });
  return { live, twins };
}

/**
 * Whether a line's piece and an arc's between the same two vertices are one path (upstream touches_along, #38069): they
 * stay within twice ON of each other, and the turns at their two ends disagree on which side of the line the arc runs.
 *
 * A line that starts on a side a hair from where a circle touches it lies on both and cuts both there. At the touch the
 * circle runs along the side, and where the line starts it has left it, so the turns at the two vertices disagree and the
 * walk round the circle's region finds no way through. Where both ends agree the arc bounds a region with the line,
 * however thin.
 */
function touchesAlong(line: Edge, arc: Edge): boolean {
  if (line.u === line.v || !line.carrier.line || !arc.round) return false;
  const a = line.poly[0]!, b = line.poly.at(-1)!, chord = dist(a, b);
  if (!(chord > 0)) return false;
  const off = Math.abs((arc.round.mid[0] - a[0]) * (b[1] - a[1]) - (arc.round.mid[1] - a[1]) * (b[0] - a[0])) / chord;
  if (off > 2 * ON) return false;
  // How far the arc turns off the line at either end, towards the side it bows to.
  const same = line.u === arc.u;
  const start = leaving(arc, same), end = leaving(arc, !same), along = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const bows = (turn: number) => {
    const angle = wrapPi(turn) * -Math.sign(start.bend);
    return angle > 0 && !sameWay(angle, start.bend, chord);
  };
  return bows(start.angle - along) !== bows(along - (end.angle + Math.PI));
}

/** How wide (mm) a region is that a joined touch may take away: a sliver beside the line's piece where the arc's gave way
 *  to it (upstream's LOBE_WIDTH). */
const LOBE_WIDTH = 2e-5;
/** How many groups of touches settledOverlaps tries to join (upstream MAX_JOIN_TRIES): with one bad touch among many, about
 *  two for each halving. The touches left when it is reached stay apart. */
const MAX_JOIN_TRIES = 100;

/**
 * withoutOverlaps, where joining a line and an arc that touch along a piece takes no region away (upstream
 * settled_overlaps, #38069): each region found with the two pieces apart is still there, whole or in parts.
 *
 * The piece that stays stands for both, and that can lead the walk astray at its ends, where a second line starts a hair
 * before the touch or the rest of the circle leaves over the side by less than the join tolerance. So the touches are
 * joined together where that loses nothing; where it does, they are halved until those that lose a region are found, and
 * only these stay apart. `touches`: some were joined.
 */
function settledOverlaps(edges: readonly Edge[]): { live: Edge[]; touches: boolean } {
  let joined = withoutOverlaps(edges, () => true);
  const touchesOf = (twins: ReadonlyMap<Edge, Edge>) => [...twins].filter(([e, k]) => !e.free && !k.free && !e.round !== !k.round);
  // An arc that runs along the line from end to end, cut where it touches it, closes a flat region with it: it touches
  // nothing in passing, so it stays apart.
  const along = new Map<Carrier, number>();
  for (const [e, k] of touchesOf(joined.twins)) for (const x of [e, k]) if (x.round) along.set(x.carrier, (along.get(x.carrier) ?? 0) + 1);
  const flat = new Set([...along].filter(([k, n]) => edges.filter((e) => e.carrier === k).length === n).map(([k]) => k));
  const passes = (arc: Edge) => !flat.has(arc.carrier);
  if (flat.size) joined = withoutOverlaps(edges, passes);
  const touching = touchesOf(joined.twins).map(([e]) => e);
  if (!touching.length) return { live: joined.live, touches: false };
  // Pieces that meet at a vertex belong to one touch.
  const parent = new Map<string, string>();
  const find = (v: string): string => {
    let r = v;
    while (parent.has(r)) r = parent.get(r)!;
    return r;
  };
  for (const e of touching) {
    const a = find(e.u), b = find(e.v);
    if (a !== b) parent.set(a, b);
  }
  // The regions, each with its pieces run its way round, its area and its perimeter.
  const regions = (live: readonly Edge[]) =>
    traceFaces(withoutDanglers(live)).flatMap(({ halves, area }) => {
      const perimeter = halves.reduce((s, h) => s + (h.edge.round ? h.edge.round.r * Math.abs(h.edge.t1 - h.edge.t0) : dist(h.edge.poly[0]!, h.edge.poly.at(-1)!)), 0);
      return area > 1e-9 || (area > 0 && (2 * area) / Math.max(perimeter, 1e-12) > MERGE) ? [{ halves, area, perimeter }] : [];
    });
  let settled = withoutOverlaps(edges, () => false);
  const apart = regions(settled.live);
  // Whether a region is lost: it is there where the regions on the same side of its pieces make up its area, no less and
  // (stricter than upstream, whose walk leaves a region out where this one runs it into its neighbour) no more. One
  // thinner than LOBE_WIDTH is the sliver between the two pieces, not part of the drawing.
  const loses = ({ live, twins }: ReturnType<typeof withoutOverlaps>): boolean => {
    const found = regions(live);
    const at = new Map<Edge, { f?: number; b?: number }>();
    found.forEach((r, i) => r.halves.forEach((h) => at.set(h.edge, { ...at.get(h.edge), [h.forward ? "f" : "b"]: i })));
    return apart.some(({ halves, area, perimeter }) => {
      if (2 * area < LOBE_WIDTH * perimeter) return false;
      const beside = new Set<number>();
      for (const h of halves) {
        // The piece that stands for this one, run the same way.
        const k = twins.get(h.edge) ?? h.edge;
        const i = at.get(k)?.[h.forward === (k.u === h.edge.u) ? "f" : "b"];
        if (i !== undefined) beside.add(i);
      }
      const there = [...beside].reduce((s, i) => s + found[i]!.area, 0);
      return 2 * Math.abs(area - there) >= LOBE_WIDTH * perimeter;
    });
  };
  const done = new Set<string>();
  const groups = [[...new Set(touching.map((e) => find(e.u)))]];
  for (let tries = 0; groups.length && tries < MAX_JOIN_TRIES; tries++) {
    const group = groups.pop()!;
    const all = withoutOverlaps(edges, (arc) => passes(arc) && (done.has(find(arc.u)) || group.includes(find(arc.u))));
    if (!loses(all)) {
      group.forEach((g) => done.add(g));
      settled = all;
    } else if (group.length > 1) {
      const half = Math.floor(group.length / 2);
      groups.push(group.slice(half), group.slice(0, half));
    }
  }
  return { live: settled.live, touches: done.size > 0 };
}

/**
 * Whether two loops bound the same region, within 1e-7 of their size (upstream without_repeated_loops' same_region): of
 * nearly equal area, each piece of one lying on a piece of the other, the same way round or not.
 */
function sameLoop(a: { loop: ProfileLoop; area: number }, b: { loop: ProfileLoop; area: number }): boolean {
  const size = a.loop.segments.reduce((s, x) => s + (x.kind === "circle" ? TAU * x.r : dist(x.from, x.to)), 0);
  const tol = 1e-7 * (1 + size);
  if (Math.abs(a.area - b.area) > tol * (1 + size) || a.loop.segments.length !== b.loop.segments.length) return false;
  const near = (p: Vec2, q: Vec2) => dist(p, q) <= tol;
  const same = (x: ProfileSegment, y: ProfileSegment): boolean => {
    if (x.kind === "circle" || y.kind === "circle") return x.kind === "circle" && y.kind === "circle" && near(x.center, y.center) && Math.abs(x.r - y.r) <= tol;
    const ends = (near(x.from, y.from) && near(x.to, y.to)) || (near(x.from, y.to) && near(x.to, y.from));
    if (x.kind === "line" || y.kind === "line") return x.kind === y.kind && ends;
    // Free-form pieces: the same control points, either way round.
    if (x.kind === "bezier" || y.kind === "bezier") {
      if (x.kind !== "bezier" || y.kind !== "bezier" || !ends) return false;
      const px = x.pieces.flat(), py = y.pieces.flat();
      return px.length === py.length && (px.every((p, i) => near(p, py[i]!)) || px.every((p, i) => near(p, py[py.length - 1 - i]!)));
    }
    return ends && near(x.center, y.center) && near(x.mid, y.mid);
  };
  return a.loop.segments.every((x) => b.loop.segments.some((y) => same(x, y)));
}

/**
 * The profiles of the drawn geometry only (upstream find_drawn_profiles): reference curves a Project or an Include made
 * are left out, an Intersect's section curves count as drawn. `found` (the sketch's own profiles) when the sketch has no
 * such reference curve.
 */
export function drawnProfiles(m: SketchModel, found: ProfileResult, apart = false): readonly Profile[] {
  const sections = new Set((m.links ?? []).filter((l) => l.kind === "intersect").map((l) => l.id));
  const reference = (c: SketchCurve) => c.link !== undefined && !sections.has(c.link);
  if (!m.curves.some((c) => !c.construction && reference(c))) return found.profiles;
  return findProfiles({ ...m, curves: m.curves.map((c) => (reference(c) ? { ...c, construction: true } : c)) }, { apart }).profiles;
}

/**
 * What "every profile" means (upstream select_profiles' All): the profiles of what was drawn (drawnProfiles), so
 * projected reference geometry (a face's outline) counts only when the drawn curves alone make no profile. `found`'s own
 * list when nothing is left out.
 */
export function takenProfiles(m: SketchModel, found: ProfileResult, apart = false): readonly Profile[] {
  const drawn = drawnProfiles(m, found, apart);
  return drawn.length ? drawn : found.profiles;
}

/**
 * The profiles of `found` an extrude naming no profiles takes (the sketch view's `material`): the default rule
 * (nestedMaterial) over takenProfiles. Where projected curves are left out the default's regions are the drawn
 * geometry's, so a profile of `found` counts when its material lies in one of them. Null when that is every profile.
 */
export function defaultMaterial(m: SketchModel, found: ProfileResult): ReadonlySet<Profile> | null {
  const taken = takenProfiles(m, found);
  const nested = nestedMaterial(taken);
  if (taken === found.profiles) return nested && new Set(nested);
  const regions = (nested ?? taken).map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline) }));
  const material = found.profiles.filter((p) => {
    const q = interiorPoint(loopPolyline(p.outer), p.holes.map(loopPolyline));
    return q !== null && regions.some((r) => inside(q, r.outer) && !r.holes.some((h) => inside(q, h)));
  });
  return material.length === found.profiles.length ? null : new Set(material);
}

/** A loop's curves, each once and sorted, when the loop runs along each of them whole (from one of its ends to the
 *  other, or a whole circle), as upstream's whole_curve_boundaries certifies; null when a curve is cut or free-form. */
function wholeCurves(m: SketchModel, l: ProfileLoop): string[] | null {
  const ids: string[] = [];
  for (const s of l.segments) {
    const c = m.curves.find((x) => x.id === s.curveId);
    if (!c || ids.includes(s.curveId)) return null;
    if (s.kind === "line" || s.kind === "arc") {
      if (c.type !== s.kind) return null;
      const a = pointById(m, c.start).pos, b = pointById(m, c.end).pos;
      const at = (p: Vec2, q: Vec2) => dist(p, q) <= 1e-6;
      if (!((at(s.from, a) && at(s.to, b)) || (at(s.from, b) && at(s.to, a)))) return null;
    } else if (s.kind !== "circle") return null;
    ids.push(s.curveId);
  }
  return ids.sort();
}

/**
 * A projected outline and its inward offset (upstream has_projected_rim, 1dd68b6210, #32645): the sketch has exactly two
 * profiles, a rim and its centre; the rim's outer loop is projected curves, whole, and its one hole is a closed offset
 * of them, whole. A separate projection, an outward offset or a pad drawn on a face is no rim.
 */
export function hasProjectedRim(m: SketchModel, found: ProfileResult): boolean {
  const offsets = m.offsets ?? [], links = m.links ?? [];
  if (!offsets.length || !links.length || found.profiles.length !== 2) return false;
  const rim = found.profiles.find((p) => p.holes.length);
  if (!rim || rim.holes.length !== 1) return false;
  const outer = wholeCurves(m, rim.outer), inner = wholeCurves(m, rim.holes[0]!);
  if (!outer || !inner) return false;
  const projections = new Set(links.filter((l) => l.kind === "project").map((l) => l.id));
  const projected = m.curves.filter((c) => c.link !== undefined && projections.has(c.link) && outer.includes(c.id)).length;
  return (
    projected === outer.length &&
    offsets.some((o) => o.closed && o.sources.length === outer.length && o.outputs.length === inner.length && o.sources.every((x) => outer.includes(x.curve)) && o.outputs.every((id) => inner.includes(id)))
  );
}

/** A closed loop of drawn curves that crosses itself, and where (crossingLoops). */
export interface CrossingLoop {
  /** The ids of the loop's curves, in sketch order. */
  readonly curves: readonly string[];
  /** The pairs of its curves that cross, by id, each pair and the list in sketch order. */
  readonly crossings: readonly (readonly [string, string])[];
}

/** Loops of more curves than this are not checked (every pair of their curves is tried; upstream MAX_CROSSING_LOOP_CURVES). */
const MAX_CROSSING_LOOP_CURVES = 1000;
/** How near a crossing must lie to both curves, away from their ends (upstream ENDPOINT_JOIN_TOL, MERGE_TOL × 100). */
const ENDPOINT_JOIN_TOL = 1e-4;

/** A line or an arc as upstream's Shape: a round runs counter-clockwise from `start` through `sweep` radians. */
type Shape = { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 } | { readonly kind: "round"; readonly c: Vec2; readonly r: number; readonly start: number; readonly sweep: number };

/** Whether `p` lies on the shape's inside, away from its ends by `tol` (upstream Shape::param_on). */
function onInside(s: Shape, p: Vec2, tol: number): boolean {
  if (s.kind === "line") {
    const d: Vec2 = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
    const l2 = d[0] * d[0] + d[1] * d[1];
    if (l2 < 1e-24) return false;
    const t = ((p[0] - s.a[0]) * d[0] + (p[1] - s.a[1]) * d[1]) / l2;
    const len = Math.sqrt(l2);
    return dist([s.a[0] + d[0] * t, s.a[1] + d[1] * t], p) <= tol && t * len > tol && (1 - t) * len > tol;
  }
  if (Math.abs(dist(p, s.c) - s.r) > tol) return false;
  const off = (((Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.start) % TAU) + TAU) % TAU;
  const angTol = tol / Math.max(s.r, 1e-12);
  if (s.sweep >= TAU - 1e-12) return true;
  return off > angTol && off < s.sweep - angTol;
}

/** Where two shapes meet as circles and unbounded lines (upstream shape::intersections; the caller keeps those on both). */
function shapeCrossings(x: Shape, y: Shape): Vec2[] {
  if (x.kind === "line" && y.kind === "line") {
    const r: Vec2 = [x.b[0] - x.a[0], x.b[1] - x.a[1]], q: Vec2 = [y.b[0] - y.a[0], y.b[1] - y.a[1]];
    const den = r[0] * q[1] - r[1] * q[0];
    if (Math.abs(den) < 1e-12 * Math.hypot(...r) * Math.hypot(...q)) return [];
    const t = ((y.a[0] - x.a[0]) * q[1] - (y.a[1] - x.a[1]) * q[0]) / den;
    return [[x.a[0] + r[0] * t, x.a[1] + r[1] * t]];
  }
  if (x.kind === "round" && y.kind === "round") {
    const dv: Vec2 = [y.c[0] - x.c[0], y.c[1] - x.c[1]];
    const d = Math.hypot(...dv);
    if (d < 1e-12 || d > x.r + y.r || d < Math.abs(x.r - y.r)) return [];
    const a = (x.r * x.r - y.r * y.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, x.r * x.r - a * a));
    const m: Vec2 = [x.c[0] + (dv[0] * a) / d, x.c[1] + (dv[1] * a) / d], n: Vec2 = [-dv[1] / d, dv[0] / d];
    return [[m[0] + n[0] * h, m[1] + n[1] * h], [m[0] - n[0] * h, m[1] - n[1] * h]];
  }
  const [l, c] = x.kind === "line" ? [x, y as Shape & { kind: "round" }] : [y as Shape & { kind: "line" }, x];
  const d: Vec2 = [l.b[0] - l.a[0], l.b[1] - l.a[1]], f: Vec2 = [l.a[0] - c.c[0], l.a[1] - c.c[1]];
  const qa = d[0] * d[0] + d[1] * d[1], qb = 2 * (f[0] * d[0] + f[1] * d[1]), qc = f[0] * f[0] + f[1] * f[1] - c.r * c.r;
  const disc = qb * qb - 4 * qa * qc;
  if (qa < 1e-24 || disc < 0) return [];
  const sq = Math.sqrt(disc);
  return [(-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa)].map((t): Vec2 => [l.a[0] + d[0] * t, l.a[1] + d[1] * t]);
}

/** Whether two shapes are tangent within `tol` (upstream curves_tangent_within): a line at the radius from a round's
 *  centre, or rounds touching inside or out. Two lines never are. */
function tangentWithin(x: Shape, y: Shape, tol: number): boolean {
  if (x.kind === "line" && y.kind === "line") return false;
  if (x.kind === "round" && y.kind === "round") {
    const d = dist(x.c, y.c);
    return Math.abs(d - (x.r + y.r)) <= tol || Math.abs(d - Math.abs(x.r - y.r)) <= tol;
  }
  const [l, c] = x.kind === "line" ? [x, y as Shape & { kind: "round" }] : [y as Shape & { kind: "line" }, x];
  const len = dist(l.a, l.b);
  if (!(len > 0)) return false;
  const sd = Math.abs(((c.c[0] - l.a[0]) * -(l.b[1] - l.a[1]) + (c.c[1] - l.a[1]) * (l.b[0] - l.a[0])) / len);
  return Math.abs(sd - c.r) <= tol;
}

/**
 * The closed loops of drawn lines and arcs that cross themselves (upstream crossing_loops, f29a1ae335, #29849): loops in
 * which each end of a curve is the end of exactly one other curve (the same point, or one a Coincident holds on it), and
 * two of whose curves cross away from their ends. Such a loop bounds several regions where one was drawn, and "every
 * profile" takes each of them. A loop that only touches itself is not one: a corner on another of its curves, two
 * corners at one point (that end then meets more than one other end), or a curve tangent to another. Construction and
 * linked curves, circles and free-form curves are left out.
 */
export function crossingLoops(m: SketchModel): CrossingLoop[] {
  const corner = coincidentGroups(m);
  const pieces: { id: string; shape: Shape; a: string; b: string }[] = [];
  for (const c of m.curves) {
    if (c.construction || c.link !== undefined || (c.type !== "line" && c.type !== "arc")) continue;
    const s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
    let shape: Shape;
    if (c.type === "line") shape = { kind: "line", a: s, b: e };
    else {
      const [a0, a1] = arcAngles(m, c);
      shape = { kind: "round", c: pointById(m, c.center).pos, r: dist(pointById(m, c.center).pos, s), start: a0, sweep: a1 - a0 };
    }
    pieces.push({ id: c.id, shape, a: corner.get(c.start) ?? c.start, b: corner.get(c.end) ?? c.end });
  }
  const degree = new Map<string, number>(), firstAt = new Map<string, number>();
  const loopOf = pieces.map((_, k) => k);
  const find = (k: number): number => {
    while (loopOf[k] !== k) k = loopOf[k] = loopOf[loopOf[k]!]!;
    return k;
  };
  pieces.forEach(({ a, b }, k) => {
    for (const c of [a, b]) {
      degree.set(c, (degree.get(c) ?? 0) + 1);
      const other = firstAt.get(c);
      if (other === undefined) firstAt.set(c, k);
      else loopOf[find(other)] = find(k);
    }
  });
  const loops = new Map<number, number[]>();
  pieces.forEach((_, k) => loops.set(find(k), [...(loops.get(find(k)) ?? []), k]));
  const out: CrossingLoop[] = [];
  for (const members of [...loops.values()].sort((x, y) => x[0]! - y[0]!)) {
    const closed = members.every((k) => pieces[k]!.a !== pieces[k]!.b && degree.get(pieces[k]!.a) === 2 && degree.get(pieces[k]!.b) === 2);
    if (!closed || members.length < 2 || members.length > MAX_CROSSING_LOOP_CURVES) continue;
    const crossings: [string, string][] = [];
    members.forEach((x, i) => {
      for (const y of members.slice(i + 1)) {
        const px = pieces[x]!.shape, py = pieces[y]!.shape;
        if (!tangentWithin(px, py, ENDPOINT_JOIN_TOL) && shapeCrossings(px, py).some((p) => onInside(px, p, ENDPOINT_JOIN_TOL) && onInside(py, p, ENDPOINT_JOIN_TOL))) crossings.push([pieces[x]!.id, pieces[y]!.id]);
      }
    });
    if (crossings.length) out.push({ curves: members.map((k) => pieces[k]!.id), crossings });
  }
  return out;
}

/**
 * The loops of crossingLoops that bound more than one of the profiles "every profile" takes (takenProfiles), with how
 * many: what upstream's crossing_loop_notes (f29a1ae335, #29849) says of a feature that takes every profile.
 */
export function crossingRegions(m: SketchModel, found: ProfileResult): { readonly crossings: CrossingLoop["crossings"]; readonly regions: number }[] {
  const loops = crossingLoops(m);
  if (!loops.length) return [];
  const taken = takenProfiles(m, found).map(outerCurves);
  return loops
    .map((l) => ({ crossings: l.crossings, regions: taken.filter((ids) => ids.length && ids.every((id) => l.curves.includes(id))).length }))
    .filter((l) => l.regions > 1);
}

/** Upstream's words for one of crossingRegions: the sketch, the crossing curves, how many regions and the feature. */
export function crossingNote(sketch: string, feature: string, verb: string, l: ReturnType<typeof crossingRegions>[number]): string {
  return `the outline of \`${sketch}\` crosses itself (${l.crossings.map(([a, b]) => `\`${a}\` and \`${b}\``).join(", ")} cross), so it bounds ${l.regions} regions and \`${feature}\` ${verb} each of them`;
}

/** Profiles past this many are taken whole, as upstream's default_extrude_profiles takes them. */
const NESTING_LIMIT = 10_000;

/**
 * The profiles even-odd nesting makes material (upstream default_extrude_profiles, #5172): a loop inside an outline is
 * its hole and a loop inside that hole is material again, so the number of profiles holding a profile's material in one
 * of their holes is its depth, and an even depth is material. Null when that is every profile (nothing is nested), so
 * the caller keeps taking them all.
 */
export function nestedMaterial(profiles: readonly Profile[]): Profile[] | null {
  if (profiles.length > NESTING_LIMIT || profiles.every((p) => !p.holes.length)) return null;
  const holes = profiles.map((p) => p.holes.map(loopPolyline));
  const material = profiles.filter((p, i) => {
    const probe = interiorPoint(loopPolyline(p.outer), holes[i]!);
    return !probe || holes.filter((hs) => hs.some((h) => inside(probe, h))).length % 2 === 0;
  });
  return material.length === profiles.length ? null : material;
}

/** A point of a region's material (inside `outer`, outside every hole): the middle of the widest stretch a scanline
 *  across it finds, the scanline placed off any vertex a sketch is likely to have. Null for a region too thin to find. */
export function interiorPoint(outer: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2 | null {
  return widestMiddle(Math.min(...outer.map((p) => p[1])), Math.max(...outer.map((p) => p[1])), (y) => {
    const xs: number[] = [];
    for (const poly of [outer, ...holes]) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i]!, b = poly[j]!;
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    return xs;
  });
}

/** The middle of the widest stretch between the outlines (`cross`: where they cross a height), from height `lo` to `hi`. */
function widestMiddle(lo: number, hi: number, cross: (y: number) => number[]): Vec2 | null {
  for (const f of [0.5 + 1e-3 * Math.SQRT2, 0.25 + 1e-3 * Math.SQRT1_2, 0.75 - 1e-3 * Math.SQRT2]) {
    const y = lo + (hi - lo) * f;
    const xs = cross(y).sort((a, b) => a - b);
    let best: Vec2 | null = null;
    for (let i = 0, w = 0; i + 1 < xs.length; i += 2) if (xs[i + 1]! - xs[i]! > w) (w = xs[i + 1]! - xs[i]!), (best = [(xs[i]! + xs[i + 1]!) / 2, y]);
    if (best) return best;
  }
  return null;
}

/** A loop's polyline (sketch coordinates), for display and tests. */
export function loopPolyline(loop: ProfileLoop): Vec2[] {
  const pts: Vec2[] = [];
  for (const s of loop.segments) {
    if (s.kind === "line") pts.push(s.from);
    else if (s.kind === "bezier") pts.push(...freePolyline({ pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false }, 0, s.pieces.length).slice(0, -1));
    else if (s.kind === "circle") pts.push(...arcPoly(s.center, s.r, 0, 2 * Math.PI).slice(0, -1));
    else {
      const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]), [a0, a1] = loopArcAngles(s);
      pts.push(...arcPoly(s.center, r, a0, a1).slice(0, -1));
    }
  }
  return pts;
}

/** The angles an arc of a loop starts and ends at, in the way it runs. */
function loopArcAngles(s: Extract<ProfileLoop["segments"][number], { kind: "arc" }>): [number, number] {
  const a0 = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
  let a1 = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
  if (s.ccw) while (a1 <= a0) a1 += 2 * Math.PI;
  else while (a1 >= a0) a1 -= 2 * Math.PI;
  return [a0, a1];
}

function firstId(p: Profile): string {
  return p.outer.segments.map((s) => s.curveId).sort()[0] ?? "";
}

function arcPoly(c: Vec2, r: number, a0: number, a1: number): Vec2[] {
  const sweep = a1 - a0;
  const step = r > SAG ? 2 * Math.acos(1 - SAG / r) : Math.PI / 4;
  const n = Math.max(4, Math.min(720, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-3))));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sweep * i) / n;
    pts.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  return pts;
}

export function signedArea(poly: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Whether `p` lies inside the polygon `poly`. */
export function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

/** What runs up or down all the way, from height `y0` to `y1`, and where it is at a height between them. */
interface Run {
  readonly y0: number;
  readonly y1: number;
  readonly x: (y: number) => number;
}

/** A loop's lines and arcs as they are, its free-form curves as their polylines. A polyline of an arc lies up to SAG off
 *  it, more than a sliver of a profile may be wide. */
function loopRuns(loop: ProfileLoop): Run[] {
  const runs: Run[] = [];
  const line = (a: Vec2, b: Vec2) => runs.push({ y0: a[1], y1: b[1], x: (y) => ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0] });
  /** An arc, cut at the top and the bottom of its circle: `y0` and `y1` are the heights of its ends. */
  const arc = (c: Vec2, r: number, a0: number, a1: number, y0: number, y1: number) => {
    const way = Math.sign(a1 - a0), cuts = [a0];
    for (let k = Math.ceil((Math.min(a0, a1) - Math.PI / 2) / Math.PI); Math.PI / 2 + k * Math.PI < Math.max(a0, a1); k++) cuts.push(Math.PI / 2 + k * Math.PI);
    cuts.push(a1);
    cuts.sort((a, b) => (a - b) * way);
    cuts.slice(1).forEach((b, i) => {
      const a = cuts[i]!, height = (n: number) => (n === 0 ? y0 : n === cuts.length - 1 ? y1 : c[1] + r * Math.sign(Math.sin(cuts[n]!)));
      const side = Math.sign(Math.cos((a + b) / 2));
      runs.push({ y0: height(i), y1: height(i + 1), x: (y) => c[0] + side * Math.sqrt(Math.max(0, r * r - (y - c[1]) ** 2)) });
    });
  };
  for (const s of loop.segments) {
    if (s.kind === "line") line(s.from, s.to);
    else if (s.kind === "circle") arc(s.center, s.r, 0, 2 * Math.PI, s.center[1], s.center[1]);
    else if (s.kind === "bezier") {
      const pts = freePolyline({ pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false }, 0, s.pieces.length);
      for (let i = 1; i < pts.length; i++) line(pts[i - 1]!, pts[i]!);
    } else {
      const [a0, a1] = loopArcAngles(s);
      arc(s.center, Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]), a0, a1, s.from[1], s.to[1]);
    }
  }
  return runs;
}

/** Where `runs` cross the height `y`. */
const crossings = (runs: readonly Run[], y: number): number[] => runs.flatMap(({ y0, y1, x }) => (y0 > y !== y1 > y ? [x(y)] : []));

/** `inside` for a loop itself (loopRuns). */
export function insideLoop(loop: ProfileLoop): (p: Vec2) => boolean {
  const runs = loopRuns(loop);
  return (p) => crossings(runs, p[1]).filter((x) => p[0] < x).length % 2 === 1;
}

/** `interiorPoint` for a profile itself (loopRuns). */
export function pointInside(p: Pick<Profile, "outer" | "holes">): Vec2 | null {
  const outer = loopRuns(p.outer), runs = [...outer, ...p.holes.flatMap(loopRuns)];
  return widestMiddle(Math.min(...outer.map((r) => Math.min(r.y0, r.y1))), Math.max(...outer.map((r) => Math.max(r.y0, r.y1))), (y) => crossings(runs, y));
}

/** The joins of the profile curves' ends (profile-joins.ts), with the vertex grid moved to match: a joined vertex is
 *  its corner's root, at the corner. */
function joinedEnds(m: SketchModel, curves: readonly SketchCurve[], vertex: (pid: string) => string, at: Map<string, Vec2>, grid: Map<string, string[]>, cell: (x: number) => number): Joins {
  const ends = curveEnds(curves, vertex, (pid) => pointById(m, pid).pos);
  const joins = joinEnds(ends, (v) => at.get(v)!, 16 * MAX_PIECES);
  if (!joins) return { root: (v) => v, corners: new Map() };
  const key = (p: Vec2) => `${cell(p[0])},${cell(p[1])}`;
  const unlist = (v: string) => {
    const k = key(at.get(v)!);
    grid.set(k, (grid.get(k) ?? []).filter((w) => w !== v));
  };
  for (const v of new Set(ends.map((e) => e.vertex))) if (joins.root(v) !== v) unlist(v);
  for (const [r, p] of joins.corners) {
    unlist(r);
    at.set(r, p);
    grid.set(key(p), [...(grid.get(key(p)) ?? []), r]);
  }
  return joins;
}

const wrapPi = (a: number) => a - TAU * Math.round(a / TAU);

class OutOfWork extends Error {}
class TooManyCuts extends Error {}

type Box = readonly [number, number, number, number];
const boxOf = (poly: readonly Vec2[]): Box => poly.reduce<Box>((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const grown = (b: Box): Box => [b[0] - ON, b[1] - ON, b[2] + ON, b[3] + ON];
const roundBox = (c: Vec2, r: number): Box => grown([c[0] - r, c[1] - r, c[0] + r, c[1] + r]);
const apart = (a: Box, b: Box) => a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3];
const dist = (x: Vec2, y: Vec2) => Math.hypot(x[0] - y[0], x[1] - y[1]);

function centroid(poly: readonly Vec2[]): Vec2 {
  let x = 0, y = 0;
  for (const p of poly) (x += p[0]), (y += p[1]);
  return [x / Math.max(1, poly.length), y / Math.max(1, poly.length)];
}

/** Cuts two curves where they meet: each one's ends that lie on the other, and the points where they cross or touch.
 *  A crossing within ON of an end of either curve is that end, so a curve stopping just short of another, or just
 *  past it, ends on it. */
function cutPair(a: Carrier, b: Carrier, at: ReadonlyMap<string, Vec2>, crossing: (p: Vec2) => string, work: { left: number; cuts: number }): void {
  if (apart(a.box, b.box)) return;
  if (a.round && b.round) {
    const d = dist(a.round.c, b.round.c);
    if (d > a.round.r + b.round.r + ON || d < Math.abs(a.round.r - b.round.r) - ON) return;
  }
  // A free-form curve costs its pieces (its crossings are searched sample by sample), so a sketch of long splines is
  // refused as too large rather than holding the worker.
  if ((work.left -= 1 + (a.free?.pieces.length ?? 0) + (b.free?.pieces.length ?? 0)) < 0) throw new OutOfWork();
  const found = new Set<string>();
  for (const [k, other] of [[a, b], [b, a]] as const) for (const v of k.ends ?? []) if (paramOn(other, at.get(v)!) !== null) found.add(v);
  const ends = [...(a.ends ?? []), ...(b.ends ?? [])];
  // An end of either curve lying on both, within 100 ON of a crossing, is where they meet (upstream island_loops' near
  // ends): curves meeting along one tangent at a joined corner touch up to 1e-4 mm along it, and cut there they would
  // leave a sliver between the corner and the touch.
  const onBoth = (v: string) => paramOn(a, at.get(v)!) !== null && paramOn(b, at.get(v)!) !== null;
  for (const p of meetPoints(a, b)) {
    if (paramOn(a, p) === null || paramOn(b, p) === null) continue;
    found.add(ends.find((v) => dist(at.get(v)!, p) <= ON) ?? ends.find((v) => dist(at.get(v)!, p) <= 100 * ON && onBoth(v)) ?? crossing(p));
  }
  for (const v of found) {
    const p = at.get(v)!;
    for (const [k, other] of [[a, b], [b, a]] as const) {
      if (k.ends?.includes(v)) continue;
      k.cuts.push({ at: paramOf(k, p), v, by: other.id });
      if (k.cutAt.has(v)) continue;
      k.cutAt.add(v);
      // A cut on or by a whole circle counts once that circle is cut at two places: one met at fewer cuts nothing.
      const circle = !k.ends ? k : !other.ends ? other : null;
      if (!circle || circle.sure) spend(work, 1);
      else circle.pending++;
      if (!k.ends && !k.sure && k.cutAt.size >= 2) (k.sure = true), spend(work, k.pending), (k.pending = 0);
    }
  }
}

function spend(work: { cuts: number }, n: number): void {
  if ((work.cuts -= n) < 0) throw new TooManyCuts();
}

/** Where the curves' carriers (a line's infinite line, an arc's circle) meet: none, one where they touch, or two. */
function meetPoints(a: Carrier, b: Carrier): Vec2[] {
  if (a.free || b.free) {
    const [f, o] = a.free ? [a.free, b] : [b.free!, a];
    if (o.free) return freeMeetsFree(f, o.free);
    if (o.line) return freeMeetsLine(f, o.line.a, o.line.b, ON);
    return freeMeetsCircle(f, o.round!.c, o.round!.r, ON);
  }
  if (a.line && b.line) {
    const r: Vec2 = [a.line.b[0] - a.line.a[0], a.line.b[1] - a.line.a[1]], s: Vec2 = [b.line.b[0] - b.line.a[0], b.line.b[1] - b.line.a[1]];
    const den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) <= 1e-12 * Math.hypot(...r) * Math.hypot(...s)) return []; // parallel: their ends on each other cut them
    const t = ((b.line.a[0] - a.line.a[0]) * s[1] - (b.line.a[1] - a.line.a[1]) * s[0]) / den;
    return [[a.line.a[0] + r[0] * t, a.line.a[1] + r[1] * t]];
  }
  if (a.line || b.line) {
    const { a: p, b: q } = (a.line ?? b.line)!, { c, r } = (a.round ?? b.round)!;
    const len = dist(p, q);
    const d: Vec2 = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
    const along = (c[0] - p[0]) * d[0] + (c[1] - p[1]) * d[1];
    const foot: Vec2 = [p[0] + d[0] * along, p[1] + d[1] * along];
    const off = dist(foot, c);
    if (off > r + ON) return [];
    if (Math.abs(off - r) <= ON) return [foot]; // a tangent touch
    const half = Math.sqrt((r - off) * (r + off));
    return [[foot[0] - d[0] * half, foot[1] - d[1] * half], [foot[0] + d[0] * half, foot[1] + d[1] * half]];
  }
  // Two circles, from the larger along the line of centres (upstream intersections_within, which factors d² - r² so a
  // small circle crossing a huge one keeps its precision).
  const [small, large] = a.round!.r <= b.round!.r ? [a.round!, b.round!] : [b.round!, a.round!];
  const d = dist(small.c, large.c);
  if (d < 1e-12) return []; // concentric: arcs of one circle cut each other by their ends
  const u: Vec2 = [(small.c[0] - large.c[0]) / d, (small.c[1] - large.c[1]) / d];
  const along = ((d - small.r) * (d + small.r) + large.r * large.r) / (2 * d);
  const foot: Vec2 = [large.c[0] + u[0] * along, large.c[1] + u[1] * along];
  if (Math.abs(d - (large.r + small.r)) <= ON || Math.abs(d - (large.r - small.r)) <= ON) return [[large.c[0] + u[0] * large.r, large.c[1] + u[1] * large.r]];
  const h = Math.sqrt(Math.max(0, (large.r - along) * (large.r + along)));
  return [[foot[0] + u[1] * h, foot[1] - u[0] * h], [foot[0] - u[1] * h, foot[1] + u[0] * h]];
}

/** The parameter of `p` on the curve (a line's fraction from its start, an arc's angle past its start), within its
 *  span, when `p` lies within ON of the curve; else null. */
function paramOn(k: Carrier, p: Vec2): number | null {
  if (k.free) {
    const { u, d } = freeNearest(k.free, p);
    return d <= ON ? u : null;
  }
  if (k.line) {
    const { a, b } = k.line, len = dist(a, b);
    const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len);
    if (t < -ON / len || t > 1 + ON / len) return null;
    const tc = Math.min(1, Math.max(0, t));
    return dist(p, [a[0] + (b[0] - a[0]) * tc, a[1] + (b[1] - a[1]) * tc]) <= ON ? tc : null;
  }
  const { c, r, sweep } = k.round!;
  if (Math.abs(dist(p, c) - r) > ON) return null;
  const th = angleOn(k, p);
  if (sweep >= TAU) return th;
  if (th <= sweep + ON / r) return Math.min(th, sweep);
  return th >= TAU - ON / r ? 0 : null;
}

/** The parameter of a point known to lie on the curve: its projection, held inside the curve's span. */
function paramOf(k: Carrier, p: Vec2): number {
  if (k.free) return freeNearest(k.free, p).u;
  if (k.line) {
    const { a, b } = k.line, len = dist(a, b);
    return Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (len * len)));
  }
  const th = angleOn(k, p), { sweep } = k.round!;
  return sweep >= TAU || th <= sweep ? th : th - sweep < TAU - th ? sweep : 0;
}

/** How far round a closed curve's parameter runs: a circle's 2π, a closed free-form curve's piece count. */
function period(k: Carrier): number {
  return k.free ? k.free.pieces.length : TAU;
}

/** A free-form segment run the other way. */
function reversedSegment(s: ProfileSegment & { kind: "bezier" }): ProfileSegment {
  return { ...s, from: s.to, to: s.from, pieces: [...s.pieces].reverse().map((p) => [...p].reverse()), ...(s.weights ? { weights: [...s.weights].reverse().map((w) => [...w].reverse()) } : {}) };
}

function angleOn(k: Carrier, p: Vec2): number {
  const { c, a0 } = k.round!;
  const th = (Math.atan2(p[1] - c[1], p[0] - c[0]) - a0) % TAU;
  return th < 0 ? th + TAU : th;
}

/** A pick naming one profile of a sketch: the curves of its outer loop, or a point of its material. */
export type ProfilePick = { readonly curves: readonly string[] } | { readonly point: Vec2 };

/** The curves of a profile's outer loop, in loop order: a curve cut into pieces is named once for each. */
export function outerCurves(p: Profile): string[] {
  return p.outer.segments.map((s) => s.curveId);
}

/**
 * The profile a `{curves}` pick names, by index (upstream profile_by_curves): the one whose outer loop is made of the
 * listed curves and no others, each listed curve or a piece of it lying on the loop; order and repeats do not matter.
 * Where several match, the one whose loop has exactly the listed pieces (a curve listed twice for two pieces) wins;
 * otherwise the pick is ambiguous (both halves of a disc cut by a line), never a guess.
 */
export function profileByCurves(outers: readonly (readonly string[])[], ids: readonly string[]): { index: number } | { missing: true } | { several: number } {
  const want = [...new Set(ids)].sort().join("\u0000");
  const hits = outers.flatMap((o, i) => ([...new Set(o)].sort().join("\u0000") === want ? [i] : []));
  if (!ids.length || !hits.length) return { missing: true };
  if (hits.length === 1) return { index: hits[0]! };
  const exact = [...ids].sort().join("\u0000");
  const same = hits.filter((i) => [...outers[i]!].sort().join("\u0000") === exact);
  return same.length === 1 ? { index: same[0]! } : { several: hits.length };
}

/** A profile as polylines, for containment: its outer loop, its holes and its area. */
export interface RegionOutline {
  readonly outer: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly area: number;
}

/** The innermost profile whose material holds `p` (upstream profile_at_point), by index; -1 when none does. */
export function profileAtPoint(regions: readonly RegionOutline[], p: Vec2): number {
  let best = -1;
  regions.forEach((r, i) => {
    if (inside(p, r.outer) && !r.holes.some((h) => inside(p, h)) && (best < 0 || r.area < regions[best]!.area)) best = i;
  });
  return best;
}

/** Each profile's own pick: its outer curves where they name it alone (profileByCurves), else a point of its material
 *  (both halves of a disc cut by a line are bounded by the same two curves). `shapes`, the profiles' polylines when the
 *  caller has them, else made for the profiles that need a point. */
export function namingPicks(profiles: readonly Profile[], shapes?: readonly RegionOutline[]): ProfilePick[] {
  const outers = profiles.map(outerCurves);
  const count = (keys: string[]) => keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>());
  const sets = outers.map((o) => [...new Set(o)].sort().join("\u0000")), exact = outers.map((o) => [...o].sort().join("\u0000"));
  const bySet = count(sets), byExact = count(exact);
  let regions = shapes;
  return outers.map((o, i) => {
    if (bySet.get(sets[i]!) === 1 || byExact.get(exact[i]!) === 1) return { curves: o };
    regions ??= profiles.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    const q = pointIn(regions, i);
    return q ? { point: q } : { curves: o };
  });
}

/** A point that names region `i` (profileAtPoint): the middle of its widest scanline stretch, rounded where that still
 *  names it; for a region too thin for the scanlines, a point just inside one of its longest sides (the outer loop runs
 *  counter-clockwise, so its inside is on the left). Null when none names it. */
function pointIn(regions: readonly RegionOutline[], i: number): Vec2 | null {
  const { outer, holes } = regions[i]!;
  const tries: Vec2[] = [];
  const q = interiorPoint(outer, holes);
  if (q) tries.push([Math.round(q[0] * 1e6) / 1e6, Math.round(q[1] * 1e6) / 1e6], q);
  const sides = outer.map((a, k) => [a, outer[(k + 1) % outer.length]!] as const).sort((x, y) => dist(y[0], y[1]) - dist(x[0], x[1]));
  for (const [a, b] of sides.slice(0, 8)) {
    const len = dist(a, b);
    if (!(len > 0)) continue;
    for (const d of [1e-3, 1e-5]) tries.push([(a[0] + b[0]) / 2 - ((b[1] - a[1]) / len) * d, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / len) * d]);
  }
  return tries.find((t) => profileAtPoint(regions, t) === i) ?? null;
}

/** A pick's identity, to compare picks: its curves in any order, or its point. */
export function pickKey(p: ProfilePick): string {
  return "curves" in p ? `curves:${[...p.curves].sort().join(",")}` : `point:${p.point[0]},${p.point[1]}`;
}
