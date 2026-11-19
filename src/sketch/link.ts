// Linked reference geometry in a sketch, ported from solidcraft's crates/sketch/src/link.rs (LinkKind, LinkGeom, layout,
// add_link, update_link, break_link, link_geometry_present, saved_halves): curves and points that Project, Intersect and
// Include 3D Geometry bring into a sketch from model edges, faces, bodies, other sketches and the origin. The sketch keeps
// the link (what it refers to) and the geometry it produced; resolving a reference against the design is the ops layer's
// (src/ops/links.ts), which hands the geometry here. Linked points are fixed and linked circles keep their radius
// (planegcs.ts pins them), so the solver treats them as constants; they bound profiles and take constraints and
// dimensions like any curve. Upstream's conics, ellipses, splines, 3D wires and text are not ported: a source that gives
// one is refused before it gets here.

import type { Vec2 } from "../kernel/types.js";
import { addPoint, curveById, dist, fresh, MAX_ENTITIES, radiusInRange, MODEL_RANGE_MM, type SketchArc, type SketchCircle, type SketchCurve, type SketchLine, type SketchLink, type SketchModel, type SketchPoint } from "./model.js";

/** Points of one link closer than this are merged into one point (upstream MERGE_TOL). */
export const MERGE_TOL = 1e-7;
/** Most entities one link may produce (upstream MAX_LINK_ENTITIES, at NuoCAD's sketch bound). */
export const MAX_LINK_ENTITIES = MAX_ENTITIES;

export type LinkKind = SketchLink["kind"];

/** Geometry a link produces, in sketch coordinates (upstream LinkGeom, reduced to the curves the sketch has). */
export type LinkGeom =
  | { readonly kind: "point"; readonly p: Vec2 }
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  /** Counter-clockwise about `c` from `a` to `b`. */
  | { readonly kind: "arc"; readonly c: Vec2; readonly a: Vec2; readonly b: Vec2 };

type LCurve =
  | { readonly kind: "line"; readonly a: number; readonly b: number }
  | { readonly kind: "circle"; readonly c: number; readonly r: number }
  | { readonly kind: "arc"; readonly c: number; readonly a: number; readonly b: number };

/** Link geometry as merged points plus curves over them (indices into `pts`) and points on their own. */
interface Layout {
  pts: Vec2[];
  lone: number[];
  curves: LCurve[];
}

const inRange = (p: Vec2) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= MODEL_RANGE_MM && Math.abs(p[1]) <= MODEL_RANGE_MM;

/** Whether `g` is geometry a sketch can hold (upstream LinkGeom::finite). */
function finite(g: LinkGeom): boolean {
  switch (g.kind) {
    case "point": return inRange(g.p);
    case "line": return inRange(g.a) && inRange(g.b) && dist(g.a, g.b) > MERGE_TOL;
    case "circle": return inRange(g.c) && radiusInRange(g.r);
    case "arc": return inRange(g.c) && inRange(g.a) && inRange(g.b) && dist(g.c, g.a) > 1e-9 && dist(g.a, g.b) > MERGE_TOL;
  }
}

/** Upstream layout: points within MERGE_TOL merged, a line twice (a face seen edge-on) kept once, an arc's end put on its
 *  circle, points a curve uses not on their own; a face seen edge-on (straight pieces along one line) one line end to end,
 *  except for a section, whose pieces on one line with a gap between them stay apart (#14282). */
function layout(geom: readonly LinkGeom[], kind: LinkKind): Layout {
  if (geom.length > MAX_LINK_ENTITIES) throw new RangeError(`a link makes at most ${MAX_LINK_ENTITIES} entities`);
  const l: Layout = { pts: [], lone: [], curves: [] };
  const pt = (p: Vec2): number => {
    const i = l.pts.findIndex((q) => dist(p, q) <= MERGE_TOL);
    if (i >= 0) return i;
    l.pts.push([p[0], p[1]]);
    return l.pts.length - 1;
  };
  const sameLine = (a: number, b: number) => l.curves.some((k) => k.kind === "line" && ((k.a === a && k.b === b) || (k.a === b && k.b === a)));
  for (const g of geom) {
    if (!finite(g)) continue;
    switch (g.kind) {
      case "point": {
        const i = pt(g.p);
        if (!l.lone.includes(i)) l.lone.push(i);
        break;
      }
      case "line": {
        const a = pt(g.a), b = pt(g.b);
        if (a !== b && !sameLine(a, b)) l.curves.push({ kind: "line", a, b });
        break;
      }
      case "circle":
        l.curves.push({ kind: "circle", c: pt(g.c), r: g.r });
        break;
      case "arc": {
        const r = dist(g.c, g.a), d = [g.b[0] - g.c[0], g.b[1] - g.c[1]] as const, len = Math.hypot(d[0], d[1]) || 1;
        const c = pt(g.c), a = pt(g.a), b = pt([g.c[0] + (d[0] / len) * r, g.c[1] + (d[1] / len) * r]);
        if (a !== b && c !== a) l.curves.push({ kind: "arc", c, a, b });
        break;
      }
    }
  }
  const used = new Set(l.curves.flatMap(curveIndices));
  l.lone = l.lone.filter((i) => !used.has(i));
  if (kind !== "intersect" && !l.lone.length && l.curves.length > 1 && flat(l)) {
    const [a, b] = extent(l.pts);
    return { pts: [a, b], lone: [], curves: [{ kind: "line", a: 0, b: 1 }] };
  }
  return l;
}

function curveIndices(c: LCurve): number[] {
  return c.kind === "line" ? [c.a, c.b] : c.kind === "circle" ? [c.c] : [c.c, c.a, c.b];
}

/** The two points farthest apart. */
function extent(pts: readonly Vec2[]): [Vec2, Vec2] {
  const farthest = (from: Vec2) => pts.reduce((best, p) => (dist(p, from) > dist(best, from) ? p : best), from);
  const a = farthest(pts[0] ?? [0, 0]);
  return [a, farthest(a)];
}

/** Straight pieces along one line: a face seen edge-on, whose outline encloses nothing. */
function flat(l: Layout): boolean {
  if (!l.curves.every((c) => c.kind === "line")) return false;
  const [a, b] = extent(l.pts);
  const len = dist(a, b);
  if (!(len > 0)) return true;
  const d: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const tol = Math.max(MERGE_TOL, 1e-9 * len);
  return l.pts.every((p) => Math.abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) <= tol);
}

/** What one link made: its id, its curves and points (upstream link_curves, link_points), in creation order. */
export interface LinkMade {
  readonly link: string;
  readonly curves: readonly string[];
  readonly points: readonly string[];
}

/** The links of a sketch (none when it has never held one). */
export function linksOf(m: SketchModel): readonly SketchLink[] {
  return m.links ?? [];
}

/** The curves and points link `id` made, in creation order. */
export function linkParts(m: SketchModel, id: string): LinkMade {
  return { link: id, curves: m.curves.filter((c) => c.link === id).map((c) => c.id), points: m.points.filter((p) => p.link === id).map((p) => p.id) };
}

/** A curve that is linked reference geometry. */
export function isLinkedCurve(c: SketchCurve): boolean {
  return c.link !== undefined;
}

/**
 * Upstream add_link: the link and its geometry, every point fixed and owned by the link, curves under fresh ids (`l`,
 * `c`, `a`), points under fresh `p` ids. `ref`: the index of the reference in the step's params that made it, so a replay
 * re-reads the right one. Throws when the geometry is nothing the sketch can hold.
 */
export function addLink(m: SketchModel, kind: LinkKind, source: unknown, geom: readonly LinkGeom[], ref: number): LinkMade {
  const lay = layout(geom, kind);
  if (!lay.curves.length && !lay.lone.length) throw new RangeError("the reference projects to nothing on this sketch plane");
  if (m.points.length + m.curves.length + m.constraints.length + lay.pts.length + lay.curves.length >= MAX_ENTITIES) throw new RangeError(`a sketch holds at most ${MAX_ENTITIES} entities`);
  const id = freshLink(m);
  m.links = [...linksOf(m), { id, kind, source: structuredClone(source), ref }];
  const made: (string | undefined)[] = lay.pts.map(() => undefined);
  const point = (i: number): string => {
    let p = made[i];
    if (p === undefined) {
      p = addPoint(m, lay.pts[i]!, undefined, true).id;
      // addPoint makes a plain fixed point: it is the link's.
      m.points[m.points.length - 1] = { ...m.points[m.points.length - 1]!, link: id };
      made[i] = p;
    }
    return p;
  };
  for (const c of lay.curves) {
    switch (c.kind) {
      case "line": {
        const l: SketchLine = { id: fresh(m, "l"), type: "line", start: point(c.a), end: point(c.b), construction: false, link: id };
        m.curves.push(l);
        break;
      }
      case "circle": {
        const k: SketchCircle = { id: fresh(m, "c"), type: "circle", center: point(c.c), r: c.r, construction: false, link: id };
        m.curves.push(k);
        break;
      }
      case "arc": {
        const a: SketchArc = { id: fresh(m, "a"), type: "arc", center: point(c.c), start: point(c.a), end: point(c.b), reversed: false, construction: false, link: id };
        m.curves.push(a);
        break;
      }
    }
  }
  for (const i of lay.lone) point(i);
  return linkParts(m, id);
}

/** A fresh link id (`j1`…), counted like any id of the sketch. */
function freshLink(m: SketchModel): string {
  for (;;) {
    const id = fresh(m, "j");
    if (!linksOf(m).some((l) => l.id === id)) return id;
  }
}

/**
 * Upstream break_link: linked geometry becomes normal sketch geometry. The link goes; its curves and points stay where
 * they are, the points free again and the circles free to change size.
 */
export function breakLink(m: SketchModel, id: string): void {
  if (!linksOf(m).some((l) => l.id === id)) throw new RangeError(`no link ${id}`);
  m.curves = m.curves.map((c) => (c.link === id ? withoutLink(c) : c));
  m.points = m.points.map((p) => (p.link === id ? { id: p.id, pos: p.pos, fixed: false } : p));
  m.links = linksOf(m).filter((l) => l.id !== id);
}

function withoutLink<C extends SketchCurve>(c: C): C {
  const { link, ...rest } = c;
  void link;
  return rest as C;
}

/** Upstream prune_links: links that no longer own a curve or a point (a delete took them all) go. */
export function pruneLinks(m: SketchModel): void {
  if (!m.links?.length) return;
  m.links = m.links.filter((l) => m.curves.some((c) => c.link === l.id) || m.points.some((p) => p.link === l.id));
}

/**
 * Upstream link_geometry_present (and, with `points`, link_geometry_or_points_present): whether all of `geom` is linked
 * into the sketch already, so linking it again would lay a second copy over the first. Lines match with either end
 * first, circles by centre and radius, arcs by centre and ends; a point on its own counts only with `points`, and only
 * against a linked point on its own.
 */
export function geometryPresent(m: SketchModel, geom: readonly LinkGeom[], kind: LinkKind, points: boolean): boolean {
  let lay: Layout;
  try {
    lay = layout(geom, kind);
  } catch {
    return false;
  }
  if (!lay.curves.length && !lay.lone.length) return false;
  if (!points && (!lay.curves.length || lay.lone.length)) return false;
  const at = (id: string) => m.points.find((p) => p.id === id)?.pos;
  const near = (i: number, q: Vec2 | undefined) => q !== undefined && dist(lay.pts[i]!, q) <= MERGE_TOL;
  const linked = m.curves.filter(isLinkedCurve);
  const present = (c: LCurve) =>
    linked.some((k) => {
      if (c.kind === "line" && k.type === "line") return (near(c.a, at(k.start)) && near(c.b, at(k.end))) || (near(c.a, at(k.end)) && near(c.b, at(k.start)));
      if (c.kind === "circle" && k.type === "circle") return near(c.c, at(k.center)) && Math.abs(c.r - k.r) <= MERGE_TOL;
      if (c.kind === "arc" && k.type === "arc") return near(c.c, at(k.center)) && near(c.a, at(k.start)) && near(c.b, at(k.end));
      return false;
    });
  if (!lay.curves.every(present)) return false;
  const onCurves = new Set(linked.flatMap((k) => (k.type === "line" ? [k.start, k.end] : k.type === "circle" ? [k.center] : [k.center, k.start, k.end])));
  return lay.lone.every((i) => m.points.some((p) => p.link !== undefined && !onCurves.has(p.id) && near(i, p.pos)));
}

/** A link's curve as layout terms over its own points (indices into `points`). */
function currentLayout(m: SketchModel, id: string): { curves: SketchCurve[]; points: SketchPoint[] } {
  return { curves: m.curves.filter((c) => c.link === id), points: m.points.filter((p) => p.link === id) };
}

/**
 * Upstream saved_halves (#17175, #18297): a whole circle the link holds as arcs that close into one circle is given back
 * as those arcs, split where they were, so a link saved with a circle's two halves keeps both halves (and what names
 * them) when its source now reads as one circle.
 */
function savedHalves(m: SketchModel, id: string, geom: readonly LinkGeom[]): LinkGeom[] | null {
  const pos = (p: string) => m.points.find((q) => q.id === p)!.pos;
  const groups: { center: string; c: Vec2; r: number; arcs: [Vec2, Vec2][]; sweep: number }[] = [];
  for (const k of m.curves) {
    if (k.link !== id || k.type !== "arc") continue;
    const c = pos(k.center), a = pos(k.start), b = pos(k.end);
    const r = dist(c, a);
    let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - Math.atan2(a[1] - c[1], a[0] - c[0]);
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const g = groups.find((x) => x.center === k.center && Math.abs(x.r - r) <= 1e-6 * (1 + r));
    if (g) g.arcs.push([a, b]), (g.sweep += sweep);
    else groups.push({ center: k.center, c, r, arcs: [[a, b]], sweep });
  }
  const whole = groups.filter((g) => g.arcs.length >= 2 && Math.abs(g.sweep - 2 * Math.PI) <= 1e-6);
  if (!whole.length) return null;
  const circles = geom.flatMap((g, i) => (g.kind === "circle" ? [i] : []));
  const pieces = new Map<number, LinkGeom[]>();
  for (const g of whole) {
    const tol = 1e-6 * (1 + g.r);
    const free = circles.filter((i) => !pieces.has(i)).map((i) => ({ i, g: geom[i] as Extract<LinkGeom, { kind: "circle" }> }));
    const sameCentre = free.filter((x) => dist(x.g.c, g.c) <= tol).sort((x, y) => Math.abs(x.g.r - g.r) - Math.abs(y.g.r - g.r));
    const sameSize = free.filter((x) => Math.abs(x.g.r - g.r) <= tol);
    const at = sameCentre[0] ?? (sameSize.length === 1 ? sameSize[0] : geom.length === 1 && whole.length === 1 ? free[0] : undefined);
    if (!at) continue;
    const { c, r } = at.g;
    const on = (p: Vec2): Vec2 => {
      const d = [p[0] - g.c[0], p[1] - g.c[1]], l = Math.hypot(d[0]!, d[1]!) || 1;
      return [c[0] + (d[0]! / l) * r, c[1] + (d[1]! / l) * r];
    };
    pieces.set(at.i, g.arcs.map(([a, b]) => ({ kind: "arc", c, a: on(a), b: on(b) })));
  }
  if (!pieces.size) return null;
  return geom.flatMap((g, i) => pieces.get(i) ?? [g]);
}

/**
 * Upstream update_link, for the shape it had: when the newly read geometry is the same shape as the link's (the same
 * curve kinds on the same shared points, in any order and either way round for a line), its points move and its circles
 * take their new radii, every id kept, so constraints and dimensions on them, and the construction switch, survive
 * (#17751). A shape that changed is refused (RangeError): upstream rebuilds the link then, which NuoCAD does not port
 * yet; the step that made it fails, and an amend of it projects again.
 */
export function followLink(m: SketchModel, id: string, read: readonly LinkGeom[], what: string): void {
  const link = linksOf(m).find((l) => l.id === id);
  if (!link) throw new RangeError(`no link ${id}`);
  const geom = savedHalves(m, id, read) ?? read;
  const fresh = layout(geom, link.kind);
  const cur = currentLayout(m, id);
  const changed = () => new RangeError(`the ${what} changed shape since it was projected (${fresh.curves.length} curve${fresh.curves.length === 1 ? "" : "s"} and ${fresh.lone.length} point${fresh.lone.length === 1 ? "" : "s"} where the link has ${cur.curves.length} and ${cur.points.length - new Set(cur.curves.flatMap(pointsOfCurve)).size}): amend this step to project it again, or retract it`);
  if (fresh.curves.length !== cur.curves.length) throw changed();
  const pos = new Map(cur.points.map((p) => [p.id, p.pos] as const));
  const cost = (c: SketchCurve, f: LCurve, swap: boolean): number => {
    const qs = curveIndices(f);
    const order = swap && c.type === "line" ? [qs[1]!, qs[0]!] : qs;
    return pointsOfCurve(c).reduce((s, p, k) => s + dist(pos.get(p)!, fresh.pts[order[k]!]!), 0) + (c.type === "circle" && f.kind === "circle" ? Math.abs(c.r - f.r) : 0);
  };
  /** The points and curves under a pairing of the link's curves with fresh ones, each line either way round as the shared
   *  points agree (the cheaper way when nothing decides); null when the pairing does not keep the points shared as they
   *  are (another shape). */
  const pointsUnder = (pairing: readonly number[]): Map<string, number> | null => {
    const map = new Map<string, number>(), used = new Set<number>();
    const fits = (p: string, i: number) => (map.has(p) ? map.get(p) === i : !used.has(i));
    for (const [k, c] of cur.curves.entries()) {
      const f = fresh.curves[pairing[k]!]!;
      if (f.kind !== c.type) return null;
      const qs = curveIndices(f), ps = pointsOfCurve(c);
      const ways = c.type === "line" ? (cost(c, f, true) < cost(c, f, false) ? [[qs[1]!, qs[0]!], qs] : [qs, [qs[1]!, qs[0]!]]) : [qs];
      const way = ways.find((o) => ps.every((p, j) => fits(p, o[j]!)));
      if (!way) return null;
      ps.forEach((p, j) => (map.set(p, way[j]!), used.add(way[j]!)));
    }
    return map;
  };
  // In the order the curves were made, when the kinds line up; else each to the nearest fresh curve of its kind.
  const inOrder = cur.curves.map((_, k) => k);
  const nearest = ((): number[] | null => {
    const taken = new Set<number>(), out: number[] = [];
    for (const c of cur.curves) {
      let best = -1, bestCost = Infinity;
      fresh.curves.forEach((f, i) => {
        if (taken.has(i) || f.kind !== c.type) return;
        const d = Math.min(cost(c, f, false), cost(c, f, true));
        if (d < bestCost) (bestCost = d), (best = i);
      });
      if (best < 0) return null;
      taken.add(best);
      out.push(best);
    }
    return out;
  })();
  let pairing: readonly number[] = inOrder;
  let map = pointsUnder(inOrder);
  if (!map && nearest) (pairing = nearest), (map = pointsUnder(nearest));
  if (!map) throw changed();
  const matched = new Map(cur.curves.map((c, k) => [c.id, pairing[k]!] as const));
  // Points on their own: each to the nearest fresh point on its own.
  const curvePts = new Set(cur.curves.flatMap(pointsOfCurve));
  const lone = cur.points.filter((p) => !curvePts.has(p.id));
  if (lone.length !== fresh.lone.length) throw changed();
  const freeLone = [...fresh.lone];
  for (const p of lone) {
    let best = -1;
    freeLone.forEach((i, k) => {
      if (best < 0 || dist(fresh.pts[i]!, p.pos) < dist(fresh.pts[freeLone[best]!]!, p.pos)) best = k;
    });
    if (best < 0) throw changed();
    map.set(p.id, freeLone[best]!);
    freeLone.splice(best, 1);
  }
  m.points = m.points.map((p) => (map.has(p.id) ? { ...p, pos: [...fresh.pts[map.get(p.id)!]!] as unknown as Vec2 } : p));
  m.curves = m.curves.map((c) => {
    if (c.link !== id || c.type !== "circle") return c;
    const f = fresh.curves[matched.get(c.id)!];
    return f?.kind === "circle" ? { ...c, r: f.r } : c;
  });
}

function pointsOfCurve(c: SketchCurve): string[] {
  return c.type === "line" ? [c.start, c.end] : c.type === "circle" ? [c.center] : [c.center, c.start, c.end];
}

/** The link curve `id`, when it is one. */
export function linkedCurve(m: SketchModel, id: string): SketchCurve | null {
  const c = m.curves.find((x) => x.id === id);
  return c && isLinkedCurve(c) ? curveById(m, id) : null;
}
