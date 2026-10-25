// Profiles: the closed regions of a solved sketch, as upstream's crates/sketch/src/profiles.rs finds them, reduced
// to curves that meet only at their ends. Non-construction lines, arcs and circles form a planar graph whose
// vertices are coincident points; dangling chains are pruned, the faces are traced with the face on the left, and
// each bounded face is a profile whose holes are the outlines of the components directly inside it. Curves on top
// of each other between the same two vertices are one boundary, named by the earliest (upstream's
// `without_overlaps`). Curves that cross away from their ends are not split (upstream splits them): such a sketch has
// no profiles, and `profileError` says which curves cross. A curve lying partly along another always ends on its
// interior: where that end joins anything it is such a crossing (a T-junction), and where it joins nothing the curve
// dangles and is pruned.

import type { Profile, ProfileLoop, ProfileSegment, Vec2 } from "../kernel/types.js";
import { arcAngles, coincidentGroups, lineEnds, pointById, type SketchModel } from "./model.js";

export type { Profile, ProfileLoop, ProfileSegment };

/** Chord tolerance (mm) for the polylines used to compare areas and test containment and crossings. */
const SAG = 0.01;

interface Edge {
  readonly curveId: string;
  readonly u: string; // vertex at the curve's start
  readonly v: string; // vertex at the curve's end
  /** Polyline from u to v. */
  readonly poly: Vec2[];
  readonly seg: (forward: boolean) => ProfileSegment;
  /** The circle an arc lies on, and its middle; absent for a line. */
  readonly round?: { readonly center: Vec2; readonly r: number; readonly mid: Vec2 };
}

interface HalfEdge {
  readonly edge: Edge;
  readonly forward: boolean;
  readonly from: string;
  readonly to: string;
  /** Direction leaving `from`. */
  readonly angle: number;
}

export interface ProfileResult {
  readonly profiles: readonly Profile[];
  /** Why there are none (or fewer than drawn): curves that cross away from their ends. */
  readonly error?: string;
}

/** The most segment pairs the crossing test compares (each costs a few flops): past it a sketch reports that it is too
 *  large to trace, rather than holding the worker for seconds. Pairs of circles and arcs whose circles cannot meet
 *  cost nothing. */
export const PROFILE_WORK = 4_000_000;

export function findProfiles(m: SketchModel, opts: { readonly work?: number } = {}): ProfileResult {
  const groups = coincidentGroups(m);
  const curves = m.curves.filter((c) => !c.construction);
  // Points at the same place are one vertex, as the coincident constraints that tie them would make them.
  const vertexOf = new Map<string, string>();
  const reps: { id: string; pos: Vec2 }[] = [];
  const vertex = (pid: string): string => {
    const known = vertexOf.get(pid);
    if (known) return known;
    const g = groups.get(pid) ?? pid;
    const pos = pointById(m, pid).pos;
    const hit = reps.find((r) => r.id === g || Math.hypot(r.pos[0] - pos[0], r.pos[1] - pos[1]) < 1e-6);
    const id = hit ? hit.id : (reps.push({ id: g, pos }), g);
    vertexOf.set(pid, id);
    return id;
  };
  const edges: Edge[] = [];
  const loops: { curveId: string; poly: Vec2[]; seg: ProfileSegment }[] = [];
  for (const c of curves) {
    if (c.type === "line") {
      const [a, b] = lineEnds(m, c);
      const u = vertex(c.start), v = vertex(c.end);
      if (u === v) continue; // a line whose ends are tied: no boundary
      edges.push({ curveId: c.id, u, v, poly: [a, b], seg: (f) => ({ kind: "line", from: f ? a : b, to: f ? b : a, curveId: c.id }) });
    } else if (c.type === "circle") {
      const ctr = pointById(m, c.center).pos;
      loops.push({ curveId: c.id, poly: arcPoly(ctr, c.r, 0, 2 * Math.PI), seg: { kind: "circle", center: ctr, r: c.r, curveId: c.id } });
    } else {
      const ctr = pointById(m, c.center).pos, s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
      const r = Math.hypot(s[0] - ctr[0], s[1] - ctr[1]);
      const [a0, a1] = arcAngles(m, c);
      const am = (a0 + a1) / 2, mid: Vec2 = [ctr[0] + r * Math.cos(am), ctr[1] + r * Math.sin(am)];
      const u = vertex(c.start), v = vertex(c.end);
      const poly = arcPoly(ctr, r, a0, a1);
      if (u === v) {
        loops.push({ curveId: c.id, poly, seg: { kind: "circle", center: ctr, r, curveId: c.id } });
        continue;
      }
      edges.push({ curveId: c.id, u, v, poly, round: { center: ctr, r, mid }, seg: (f) => ({ kind: "arc", from: f ? s : e, to: f ? e : s, center: ctr, mid, ccw: f, curveId: c.id }) });
    }
  }
  const kept = withoutOverlaps(edges);
  const at = new Map(reps.map((r) => [r.id, r.pos]));
  let crossing: [string, string] | null;
  try {
    crossing = findCrossing(
      [
        ...kept.map((e) => ({ id: e.curveId, poly: e.poly, ends: [e.u, e.v], ...(e.round ? { round: { c: e.round.center, r: e.round.r } } : {}) })),
        ...loops.map((l) => ({ id: l.curveId, poly: l.poly, ends: [] as string[], round: l.seg.kind === "circle" ? { c: l.seg.center, r: l.seg.r } : undefined })),
      ],
      at,
      { left: opts.work ?? PROFILE_WORK },
    );
  } catch (e) {
    if (e instanceof OutOfWork) return { profiles: [], error: `the sketch is too large to find its profiles (more than ${opts.work ?? PROFILE_WORK} segment pairs to compare)` };
    throw e;
  }
  if (crossing) return { profiles: [], error: `curves ${crossing[0]} and ${crossing[1]} cross; profiles are found only where curves meet at their ends (splitting crossing curves is not ported)` };

  // Prune dangling chains: a vertex with one edge bounds no region.
  let live = kept;
  for (;;) {
    const degree = new Map<string, number>();
    for (const e of live) degree.set(e.u, (degree.get(e.u) ?? 0) + 1), degree.set(e.v, (degree.get(e.v) ?? 0) + 1);
    const next = live.filter((e) => degree.get(e.u)! > 1 && degree.get(e.v)! > 1);
    if (next.length === live.length) break;
    live = next;
  }

  // Trace faces: from each half-edge, turn to the next edge clockwise from the way back, keeping the face on the left.
  const out = new Map<string, HalfEdge[]>();
  const halves: HalfEdge[] = [];
  for (const e of live) {
    for (const forward of [true, false]) {
      const poly = forward ? e.poly : [...e.poly].reverse();
      const h: HalfEdge = { edge: e, forward, from: forward ? e.u : e.v, to: forward ? e.v : e.u, angle: Math.atan2(poly[1]![1] - poly[0]![1], poly[1]![0] - poly[0]![0]) };
      halves.push(h);
      const list = out.get(h.from) ?? [];
      list.push(h);
      out.set(h.from, list);
    }
  }
  // Equal directions out of one vertex (curves that start out tangent) are ordered by curve, so tracing is deterministic.
  for (const list of out.values()) list.sort((a, b) => a.angle - b.angle || a.edge.curveId.localeCompare(b.edge.curveId) || Number(a.forward) - Number(b.forward));
  const used = new Set<HalfEdge>();
  const faces: { halves: HalfEdge[]; poly: Vec2[]; area: number }[] = [];
  for (const start of halves) {
    if (used.has(start)) continue;
    const face: HalfEdge[] = [];
    let h = start;
    for (let guard = 0; guard <= halves.length && !used.has(h); guard++) {
      used.add(h);
      face.push(h);
      const back = out.get(h.to)!.find((x) => x.edge === h.edge && x.forward !== h.forward)!;
      const around = out.get(h.to)!;
      const i = around.indexOf(back);
      h = around[(i - 1 + around.length) % around.length]!;
    }
    const poly = face.flatMap((x) => (x.forward ? x.edge.poly : [...x.edge.poly].reverse()).slice(0, -1));
    faces.push({ halves: face, poly, area: signedArea(poly) });
  }

  interface Region { loop: ProfileLoop; poly: Vec2[]; area: number; holes: { loop: ProfileLoop; poly: Vec2[]; area: number }[] }
  const regions: Region[] = [];
  const outlines: { loop: ProfileLoop; poly: Vec2[]; area: number }[] = [];
  for (const f of faces) {
    const loop: ProfileLoop = { segments: f.halves.map((x) => x.edge.seg(x.forward)) };
    // Counter-clockwise faces are bounded regions; a component's clockwise face is its outline seen from outside.
    if (f.area > 1e-12) regions.push({ loop, poly: f.poly, area: f.area, holes: [] });
    else if (f.area < -1e-12) outlines.push({ loop, poly: f.poly, area: -f.area });
  }
  for (const l of loops) {
    const area = Math.abs(signedArea(l.poly));
    regions.push({ loop: { segments: [l.seg] }, poly: l.poly, area, holes: [] });
    outlines.push({ loop: { segments: [l.seg] }, poly: [...l.poly].reverse(), area });
  }
  // An outline is a hole of the smallest region of another component that contains it.
  for (const o of outlines) {
    const probe = o.poly[0]!;
    const own = new Set(o.loop.segments.map((s) => s.curveId));
    const holder = regions
      .filter((r) => r.area > o.area && !r.loop.segments.some((s) => own.has(s.curveId)) && inside(probe, r.poly))
      .sort((a, b) => a.area - b.area)[0];
    if (holder) holder.holes.push(o);
  }
  // A hole inside a hole of the same region belongs to the inner region only.
  for (const r of regions) r.holes = r.holes.filter((h) => !r.holes.some((g) => g !== h && g.area > h.area && inside(h.poly[0]!, g.poly)));
  const profiles = regions
    .map((r) => ({ outer: r.loop, holes: r.holes.map((h) => h.loop), area: r.area - r.holes.reduce((s, h) => s + h.area, 0) }))
    .sort((a, b) => b.area - a.area || firstId(a).localeCompare(firstId(b)));
  return { profiles };
}

/**
 * Of edges lying on top of each other between the same two vertices, the first in sketch order (upstream's
 * `without_overlaps`): two lines between the same vertices run along one path, and so do two arcs on one circle
 * through the same middle (not the two halves of a circle). A line and an arc never do. Kept both, they would bound
 * a sliver of no area and the regions on both sides would merge.
 */
function withoutOverlaps(edges: readonly Edge[]): Edge[] {
  const tol = 1e-6;
  const samePath = (a: Edge, b: Edge): boolean => {
    if (!a.round || !b.round) return !a.round && !b.round;
    const d = (x: Vec2, y: Vec2) => Math.hypot(x[0] - y[0], x[1] - y[1]);
    return d(a.round.center, b.round.center) + Math.abs(a.round.r - b.round.r) <= tol && d(a.round.mid, b.round.mid) <= 2 * tol;
  };
  const between = new Map<string, Edge[]>();
  return edges.filter((e) => {
    const key = e.u < e.v ? `${e.u}|${e.v}` : `${e.v}|${e.u}`;
    const list = between.get(key) ?? [];
    if (list.some((f) => samePath(f, e))) return false;
    list.push(e);
    between.set(key, list);
    return true;
  });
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
function interiorPoint(outer: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2 | null {
  const lo = Math.min(...outer.map((p) => p[1])), hi = Math.max(...outer.map((p) => p[1]));
  for (const f of [0.5 + 1e-3 * Math.SQRT2, 0.25 + 1e-3 * Math.SQRT1_2, 0.75 - 1e-3 * Math.SQRT2]) {
    const y = lo + (hi - lo) * f;
    const xs: number[] = [];
    for (const poly of [outer, ...holes]) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i]!, b = poly[j]!;
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    xs.sort((a, b) => a - b);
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
    else if (s.kind === "circle") pts.push(...arcPoly(s.center, s.r, 0, 2 * Math.PI).slice(0, -1));
    else {
      const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
      let a0 = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
      let a1 = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
      if (s.ccw) while (a1 <= a0) a1 += 2 * Math.PI;
      else while (a1 >= a0) a1 -= 2 * Math.PI;
      pts.push(...arcPoly(s.center, r, a0, a1).slice(0, -1));
    }
  }
  return pts;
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

function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

class OutOfWork extends Error {}

type Box = readonly [number, number, number, number];
const boxOf = (poly: readonly Vec2[]): Box => poly.reduce<Box>((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const apart = (a: Box, b: Box) => a[0] > b[2] + 1e-9 || b[0] > a[2] + 1e-9 || a[1] > b[3] + 1e-9 || b[1] > a[3] + 1e-9;

/** The first two curves whose polylines cross or touch away from the vertices they share. Two circles or arcs whose
 *  circles cannot meet (apart, or one inside the other: concentric rings) are passed over without comparing segments. */
function findCrossing(items: { id: string; poly: Vec2[]; ends: string[]; round?: { c: Vec2; r: number } | undefined }[], at: ReadonlyMap<string, Vec2>, work: { left: number }): [string, string] | null {
  const boxes = items.map((it) => boxOf(it.poly));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (apart(boxes[i]!, boxes[j]!)) continue;
      const ri = items[i]!.round, rj = items[j]!.round;
      if (ri && rj) {
        const d = Math.hypot(ri.c[0] - rj.c[0], ri.c[1] - rj.c[1]);
        if (d > ri.r + rj.r + 1e-6 || d < Math.abs(ri.r - rj.r) - 1e-6) continue;
      }
      const shared = items[i]!.ends.filter((e) => items[j]!.ends.includes(e)).map((e) => at.get(e)!);
      // A curve's own ends (a circle has none): one landing on the other curve's interior is a T-junction.
      const ends = [items[i]!, items[j]!].flatMap((it) => (it.ends.length ? [it.poly[0]!, it.poly.at(-1)!] : []));
      if (polylinesCross(items[i]!.poly, items[j]!.poly, ends, shared, work)) return [items[i]!.id, items[j]!.id];
    }
  }
  return null;
}

/**
 * Whether two curves' polylines cross in a way that splits regions: a transversal crossing, or one curve's end on the
 * other's interior (a T-junction, which upstream splits and this port does not). Contact at the vertices the curves
 * share is their joint; two interiors only touching (a line tangent to a circle) splits nothing.
 */
function polylinesCross(p: Vec2[], q: Vec2[], ends: readonly Vec2[], shared: readonly Vec2[], work: { left: number }): boolean {
  const near = (x: Vec2, y: Vec2) => Math.hypot(x[0] - y[0], x[1] - y[1]) < 1e-6;
  const qBox = boxOf(q);
  for (let i = 0; i + 1 < p.length; i++) {
    const pBox = boxOf([p[i]!, p[i + 1]!]);
    if (apart(pBox, qBox)) continue; // only segments near the other curve are compared
    for (let j = 0; j + 1 < q.length; j++) {
      if (apart(pBox, boxOf([q[j]!, q[j + 1]!]))) continue;
      if (--work.left < 0) throw new OutOfWork();
      const hit = segmentHit(p[i]!, p[i + 1]!, q[j]!, q[j + 1]!);
      if (!hit || shared.some((v) => near(hit.at, v))) continue;
      const inside = (t: number) => t > 1e-9 && t < 1 - 1e-9;
      if (inside(hit.t) && inside(hit.u)) return true;
      if (ends.some((e) => near(hit.at, e))) return true;
    }
  }
  return false;
}

function segmentHit(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { at: Vec2; t: number; u: number } | null {
  const r: Vec2 = [b[0] - a[0], b[1] - a[1]], s: Vec2 = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-15) return null; // parallel: overlapping collinear curves are left to the kernel
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  return { at: [a[0] + r[0] * t, a[1] + r[1] * t], t, u };
}
