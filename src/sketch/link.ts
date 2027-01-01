// Linked reference geometry in a sketch, ported from solidcraft's crates/sketch/src/link.rs (LinkKind, LinkGeom, layout,
// add_link, update_link, break_link, link_geometry_present, saved_halves, sketch_axis_geom, sketch_axis_line): curves and
// points that Project, Intersect and Include 3D Geometry bring into a sketch from model edges, faces, bodies, other
// sketches and the origin, and the sketch's own x and y axes as constraints and dimensions name them. The sketch keeps
// the link (what it refers to) and the geometry it produced; resolving a reference against the design is the ops layer's
// (src/ops/projectedGeometry.ts), which hands the geometry here. Linked points are fixed and linked circles keep their radius
// (kernel/sketch/src/solidcraft_adapter.rs), so the solver treats them as constants; they bound profiles and take constraints and
// dimensions like any curve. Upstream's conics, ellipses, splines and 3D wires are not ported: a source that gives
// one is refused before it gets here. A text (text.ts) holds its outlines by a link too, one that reads nothing of the design.

import type { Vec2, Vec3 } from "../kernel/types.js";
import { placeLinkedWires, wireById, wirePolyline, wiresOf, type SketchWire } from "./wire.js";
import { exactValid, MAX_PIECES, type WireExact } from "./wireGeom.js";
import { addPoint, constraintRefs, curvePoints, dist, fresh, MAX_ENTITIES, radiusInRange, MODEL_RANGE_MM, type SketchArc, type SketchCircle, type SketchCurve, type SketchLine, type SketchLink, type SketchModel, type SketchPoint } from "./model.js";

/** Points of one link closer than this are merged into one point (upstream MERGE_TOL). */
export const MERGE_TOL = 1e-7;
/** Most entities one link may produce (upstream MAX_LINK_ENTITIES, at NuoCAD's sketch bound). */
export const MAX_LINK_ENTITIES = MAX_ENTITIES;

export type LinkKind = SketchLink["kind"];

/** How the warning of a Finish Sketch starts whose sketch follows a body as it was before a later step (Replayer
 *  staleOutlines); the app shows that warning in the status line. */
export const OUTLINE_BEFORE = "this sketch uses the body as it was before";

/** Geometry a link produces, in sketch coordinates (upstream LinkGeom, reduced to the curves the sketch has). */
export type LinkGeom =
  | { readonly kind: "point"; readonly p: Vec2 }
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  /** Counter-clockwise about `c` from `a` to `b`. */
  | { readonly kind: "arc"; readonly c: Vec2; readonly a: Vec2; readonly b: Vec2 }
  /** One curve in space, in the sketch's component's coordinates, by its exact pieces end to end (ops/spaceCurves.ts). */
  | { readonly kind: "wire"; readonly exact: readonly WireExact[] }
  /** A plane a 3D point is held on, in the same coordinates: no geometry of the sketch. */
  | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 };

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
    // Not on the sketch's plane, so nothing of this layout.
    case "wire":
    case "plane": return false;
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
  /** Its 3D curves. */
  readonly wires: readonly string[];
}

/** The links of a sketch (none when it has never held one). */
export function linksOf(m: SketchModel): readonly SketchLink[] {
  return m.links ?? [];
}

/** The curves and points link `id` made, in creation order. */
export function linkParts(m: SketchModel, id: string): LinkMade {
  return { link: id, curves: m.curves.filter((c) => c.link === id).map((c) => c.id), points: m.points.filter((p) => p.link === id).map((p) => p.id), wires: wiresOf(m).filter((w) => w.link === id).map((w) => w.id) };
}

/** Marks links `ids` as reference geometry to draw against (SketchLink.reference), or takes the mark off. */
export function markReference(m: SketchModel, ids: readonly string[], on: boolean): void {
  if (!ids.length) return;
  m.links = linksOf(m).map((l) => {
    if (!ids.includes(l.id)) return l;
    const { reference: _was, ...rest } = l;
    void _was;
    return on ? { ...rest, reference: true as const } : rest;
  });
}

/** Marks links `ids` as frozen (SketchLink.frozen), or takes the mark off. */
export function markFrozen(m: SketchModel, ids: readonly string[], on: boolean): void {
  if (!linksOf(m).some((l) => ids.includes(l.id) && (l.frozen === true) !== on)) return;
  m.links = linksOf(m).map((l) => {
    if (!ids.includes(l.id)) return l;
    const { frozen: _was, ...rest } = l;
    void _was;
    return on ? { ...rest, frozen: true as const } : rest;
  });
}

/** The links whose geometry is there to draw against. */
export function referenceLinks(m: { readonly links?: readonly SketchLink[] }): ReadonlySet<string> {
  return new Set((m.links ?? []).filter((l) => l.reference).map((l) => l.id));
}

/** The curves a feature that names none takes (an engrave, a trim by a sketch): what is not construction geometry, without
 *  what is there to draw against (SketchLink.reference) unless that is all there is, as an extrude takes its profiles
 *  (profiles.ts takenProfiles). */
export function featureCurves(m: { readonly curves: readonly SketchCurve[]; readonly links?: readonly SketchLink[] }): SketchCurve[] {
  const all = m.curves.filter((c) => !c.construction);
  const reference = referenceLinks(m);
  const own = all.filter((c) => c.link === undefined || !reference.has(c.link));
  return own.length ? own : all;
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

/** Links 3D curves into the sketch, each by its exact pieces in the sketch's component's coordinates. */
export function addWireLink(m: SketchModel, kind: LinkKind, source: unknown, geom: readonly LinkGeom[], ref: number): LinkMade {
  const curves = geom.flatMap((g) => (g.kind === "wire" ? [g.exact] : []));
  if (!curves.length) throw new RangeError("the reference gives no 3D curve");
  const id = freshLink(m);
  m.links = [...linksOf(m), { id, kind, source: structuredClone(source), ref }];
  placeLinkedWires(m, id, curves, () => fresh(m, "w"));
  return linkParts(m, id);
}

/** Half length of the line a sketch axis link produces (upstream SKETCH_AXIS_HALF). */
export const SKETCH_AXIS_HALF = 100;

/** The source a sketch axis link records (upstream LinkSource::SketchAxis): `x` or `y`, the sketch's own axes, in
 *  whatever plane the sketch is on. */
export interface SketchAxisSource {
  readonly sketch_axis: "x" | "y";
}

/** Upstream sketch_axis_geom: the line of sketch axis `name` (`x` or `y`) in sketch coordinates; null for any other name. */
export function sketchAxisGeom(name: unknown): LinkGeom | null {
  if (name !== "x" && name !== "y") return null;
  const u: Vec2 = name === "x" ? [1, 0] : [0, 1];
  return { kind: "line", a: [-u[0] * SKETCH_AXIS_HALF, -u[1] * SKETCH_AXIS_HALF], b: [u[0] * SKETCH_AXIS_HALF, u[1] * SKETCH_AXIS_HALF] };
}

/** The axis a link's source names, when it is a sketch axis link; null for any other source. */
export function sketchAxisOf(l: SketchLink): "x" | "y" | null {
  const s = l.source as Partial<SketchAxisSource> | null;
  return s !== null && typeof s === "object" && (s.sketch_axis === "x" || s.sketch_axis === "y") ? s.sketch_axis : null;
}

/** Upstream sketch_axis_curve: the line of sketch axis `name` when the sketch already has one. */
export function sketchAxisCurve(m: SketchModel, name: "x" | "y"): string | null {
  for (const l of linksOf(m)) {
    if (sketchAxisOf(l) !== name) continue;
    const c = m.curves.find((k) => k.link === l.id && k.type === "line");
    if (c) return c.id;
  }
  return null;
}

/**
 * Upstream sketch_axis_line: the line of sketch axis `name` (`x` or `y`) that constraints and dimensions refer to, a
 * linked construction line on the axis (it stays there and is left out of profiles), shared by every reference to that
 * axis and added on first use; null when `name` is not a sketch axis. Its geometry depends on nothing outside the sketch,
 * so a replay places it as recorded (its link's `ref` is -1: no reference of the step made it).
 */
export function sketchAxisLine(m: SketchModel, name: unknown): string | null {
  const geom = sketchAxisGeom(name);
  if (!geom) return null;
  const have = sketchAxisCurve(m, name as "x" | "y");
  if (have) return have;
  const made = addLink(m, "project", { sketch_axis: name as "x" | "y" } satisfies SketchAxisSource, [geom], -1);
  for (const id of made.curves) {
    const i = m.curves.findIndex((c) => c.id === id);
    m.curves[i] = { ...m.curves[i]!, construction: true };
  }
  const line = made.curves[0];
  if (line === undefined) throw new RangeError(`sketch ${String(name)} axis`);
  return line;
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
  if (m.wires) m.wires = m.wires.map((w) => (w.link === id ? withoutLink(w) : w));
  m.links = linksOf(m).filter((l) => l.id !== id);
}

function withoutLink<C extends { readonly link?: string }>(c: C): C {
  const { link, ...rest } = c;
  void link;
  return rest as C;
}

/** Where Break Link left what it freed, as its step records it: the freed points' positions and circles' radii, and the 3D
 *  curves' pieces (absent without any). */
export interface Freed {
  readonly points: Readonly<Record<string, Vec2>>;
  readonly radii: Readonly<Record<string, number>>;
  readonly wires?: Readonly<Record<string, readonly WireExact[]>>;
}

/** The links a link command names (upstream named_links): `link`, `links` and the links of the curves and points in
 *  `entities`, each once. Throws for a name that is no link, for an entity that is not linked and for none at all. */
export function namedLinks(m: SketchModel, p: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  const text = (v: unknown, what: string): string => {
    if (typeof v !== "string" || !v) throw new RangeError(`${what} must be an id`);
    return v;
  };
  if (p["link"] !== undefined) ids.add(text(p["link"], "link"));
  const list = p["links"], es = p["entities"];
  if (list !== undefined) {
    if (!Array.isArray(list) || !list.length) throw new RangeError("links must list link ids");
    list.forEach((v, i) => ids.add(text(v, `links[${i}]`)));
  }
  for (const id of ids) if (!linksOf(m).some((l) => l.id === id)) throw new RangeError(`no link ${id}`);
  if (es !== undefined) {
    if (!Array.isArray(es) || !es.length) throw new RangeError("entities must list linked curves or points");
    for (const [i, v] of es.entries()) {
      const id = text(v, `entities[${i}]`);
      const of = linkedThing(m, id);
      if (of === undefined) throw new RangeError(`unknown sketch entity ${id}`);
      if (of.link === undefined) throw new RangeError(`${id} is not linked geometry`);
      ids.add(of.link);
    }
  }
  if (!ids.size) throw new RangeError("give link (a link id) or entities (linked curves or points)");
  return [...ids];
}

/** A curve, a point or a 3D curve of the sketch, by id. */
function linkedThing(m: SketchModel, id: string): { readonly link?: string } | undefined {
  return m.curves.find((c) => c.id === id) ?? m.points.find((q) => q.id === id) ?? wireById(m, id);
}

/** What a step that frees, removes or freezes links names in its params, read without checking: the link ids, and the
 *  entities whose links it means (`owner`: the link of an entity). */
export function linksMeant(p: Record<string, unknown>, owner: (entity: string) => string | undefined): Set<string> {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const ids = [p["link"], ...list(p["links"]), ...list(p["entities"]).map((e) => (typeof e === "string" ? owner(e) : undefined))];
  return new Set(ids.filter((x): x is string => typeof x === "string"));
}

/** The points and circles a sketch.break_link step frees, and the free points held on those (its `link`, or the links of its `entities`), as the sketch is
 *  before it; none when the params name nothing linked (the step then fails on them). */
export function freedBy(m: SketchModel, p: Record<string, unknown>): { points: string[]; circles: string[]; wires: string[] } {
  const links = linksMeant(p, (id) => linkedThing(m, id)?.link);
  // With them the free points held on them: recorded apart, the two would meet half way once the source has moved.
  const points = new Set(m.points.filter((q) => q.link !== undefined && links.has(q.link)).map((q) => q.id));
  const own = new Set(m.points.filter((q) => q.link === undefined && !q.fixed).map((q) => q.id));
  for (let before = -1; before !== points.size;) {
    before = points.size;
    for (const { kind: k } of m.constraints) {
      if (k.kind !== "coincident") continue;
      if (points.has(k.a) && own.has(k.b)) points.add(k.b);
      else if (points.has(k.b) && own.has(k.a)) points.add(k.a);
    }
  }
  return { wires: wiresOf(m).filter((w) => w.link !== undefined && links.has(w.link)).map((w) => w.id), points: [...points], circles: m.curves.filter((c) => c.type === "circle" && c.link !== undefined && links.has(c.link)).map((c) => c.id) };
}

/** One link's geometry as a Freeze Link step records it: what the link's curves and points are, under their ids. */
export interface LinkShape {
  readonly link: string;
  readonly points: readonly SketchPoint[];
  readonly curves: readonly SketchCurve[];
  /** Its 3D curves, without their polylines; absent without any. */
  readonly wires?: readonly Omit<SketchWire, "pts">[];
}

/** The geometry of links `ids` in `m` now. */
export function linkShapes(m: SketchModel, ids: readonly string[]): LinkShape[] {
  return ids.map((link) => {
    const wires = wiresOf(m).filter((w) => w.link === link).map(({ pts: _pts, ...w }) => w);
    return structuredClone({ link, points: m.points.filter((q) => q.link === link), curves: m.curves.filter((c) => c.link === link), ...(wires.length ? { wires } : {}) });
  });
}

/** A recorded list of link shapes, when it has that form (a log written by hand may carry anything). */
export function areLinkShapes(v: unknown): v is LinkShape[] {
  const at = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === "number" && Number.isFinite(n));
  const text = (x: unknown) => typeof x === "string" && x.length > 0;
  return Array.isArray(v) && v.every((s) => {
    const { link, points, curves, wires } = (s ?? {}) as { link?: unknown; points?: unknown; curves?: unknown; wires?: unknown };
    if (wires !== undefined && !(Array.isArray(wires) && wires.every((w) => text((w as SketchWire | null)?.id) && w.link === link && arePieces(w.exact)))) return false;
    if (!text(link) || !Array.isArray(points) || !Array.isArray(curves)) return false;
    const known = new Set(points.map((q) => (q as SketchPoint | null)?.id));
    if (!points.every((q) => text((q as SketchPoint | null)?.id) && at(q.pos) && q.link === link)) return false;
    return curves.every((c: SketchCurve | null) => text(c?.id) && c!.link === link && (c!.type === "line" || c!.type === "arc" || (c!.type === "circle" && radiusInRange(c!.r))) && curvePoints(c!).every((q) => known.has(q)));
  });
}

/** Puts links back as recorded, however their sources moved since: what a link still has under the recorded ids moves and
 *  keeps its construction switch, what it lacks comes back, and what the record does not have goes, with the constraints on
 *  it. */
export function placeLinkShapes(m: SketchModel, shapes: readonly LinkShape[]): void {
  for (const s of shapes) {
    if (!linksOf(m).some((l) => l.id === s.link)) continue;
    const held = s.wires ?? [];
    if (held.length || wiresOf(m).some((w) => w.link === s.link)) {
      // Under the recorded ids, whatever the link gives now.
      m.wires = wiresOf(m).filter((w) => w.link !== s.link || held.some((h) => h.id === w.id));
      placeLinkedWires(m, s.link, held.map((w) => w.exact!), (i) => held[i]!.id);
    }
    const points = new Map(s.points.map((q) => [q.id, q])), curves = new Map(s.curves.map((c) => [c.id, c]));
    const taken = new Set([...m.points, ...m.curves].filter((x) => x.link !== s.link).map((x) => x.id));
    const now = new Map(m.curves.map((c) => [c.id, c]));
    m.points = m.points.filter((q) => q.link !== s.link || points.has(q.id)).map((q) => (q.link === s.link ? { ...q, pos: [...points.get(q.id)!.pos] as Vec2 } : q));
    m.points.push(...structuredClone(s.points.filter((q) => !taken.has(q.id) && !m.points.some((x) => x.id === q.id))));
    m.curves = m.curves.filter((c) => c.link !== s.link || curves.has(c.id)).map((c) => (c.link === s.link ? { ...structuredClone(curves.get(c.id)!), construction: c.construction } : c));
    m.curves.push(...structuredClone(s.curves.filter((c) => !taken.has(c.id) && !now.has(c.id))));
  }
  const ids = new Set([...m.points.map((q) => q.id), ...m.curves.map((c) => c.id)]);
  m.constraints = m.constraints.filter((k) => {
    const r = constraintRefs(k.kind);
    return [...r.points, ...r.curves].every((x) => ids.has(x));
  });
}

/** What `ids` are in `m` now, as a Break Link step records them. */
export function freedAt(m: SketchModel, ids: { points: readonly string[]; circles: readonly string[]; wires?: readonly string[] }): Freed {
  const points: Record<string, Vec2> = {}, radii: Record<string, number> = {};
  for (const id of ids.points) {
    const q = m.points.find((x) => x.id === id);
    if (q) points[id] = [q.pos[0], q.pos[1]];
  }
  for (const id of ids.circles) {
    const c = m.curves.find((x) => x.id === id);
    if (c?.type === "circle") radii[id] = c.r;
  }
  const wires = Object.fromEntries((ids.wires ?? []).flatMap((id) => (wireById(m, id)?.exact ? [[id, structuredClone(wireById(m, id)!.exact!)]] : [])));
  return { points, radii, ...(Object.keys(wires).length ? { wires } : {}) };
}

/** Recorded pieces of a 3D curve (a log written by hand may carry anything). */
function arePieces(v: unknown): v is WireExact[] {
  return Array.isArray(v) && v.length > 0 && v.length <= MAX_PIECES && v.every((e) => exactValid(e as WireExact));
}

/** A recorded Freed, when it has that shape (a log written by hand may carry anything). */
export function isFreed(v: unknown): v is Freed {
  if (v === null || typeof v !== "object") return false;
  const { points, radii, wires } = v as { points?: unknown; radii?: unknown; wires?: unknown };
  const record = (r: unknown, ok: (x: unknown) => boolean) => r !== null && typeof r === "object" && !Array.isArray(r) && Object.values(r).every(ok);
  return (wires === undefined || record(wires, arePieces)) && record(points, (x) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === "number" && Number.isFinite(n))) && record(radii, (x) => radiusInRange(x as number));
}

/** Upstream break_link keeps the geometry where it was: what a replayed Break Link freed goes back where it recorded,
 *  however an earlier amend moved its source since. */
export function placeFreed(m: SketchModel, f: Freed): void {
  m.points = m.points.map((q) => (Object.hasOwn(f.points, q.id) && q.link === undefined ? { ...q, pos: [f.points[q.id]![0], f.points[q.id]![1]] as Vec2 } : q));
  m.curves = m.curves.map((c) => (c.type === "circle" && c.link === undefined && Object.hasOwn(f.radii, c.id) ? { ...c, r: f.radii[c.id]! } : c));
  const wires = f.wires;
  if (wires && m.wires) {
    m.wires = m.wires.map((w) => {
      if (w.link !== undefined || !Object.hasOwn(wires, w.id)) return w;
      const exact = structuredClone(wires[w.id]!) as WireExact[];
      return { ...w, exact, pts: wirePolyline({ fit: [], exact }) };
    });
  }
}

/** Upstream prune_links: links that no longer own a curve or a point (a delete took them all) go. */
export function pruneLinks(m: SketchModel): void {
  if (!m.links?.length) return;
  m.links = m.links.filter((l) => m.curves.some((c) => c.link === l.id) || m.points.some((p) => p.link === l.id) || wiresOf(m).some((w) => w.link === l.id));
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
  if (!lay.curves.every((c) => linkedCurveOn(m, lay, c) !== undefined)) return false;
  const onCurves = new Set(m.curves.filter(isLinkedCurve).flatMap(curvePoints));
  return lay.lone.every((i) => m.points.some((p) => p.link !== undefined && !onCurves.has(p.id) && dist(lay.pts[i]!, p.pos) <= MERGE_TOL));
}

/** The first linked curve lying on `c` of `lay` (upstream linked_curve_on). */
function linkedCurveOn(m: SketchModel, lay: Layout, c: LCurve): SketchCurve | undefined {
  const at = (id: string) => m.points.find((p) => p.id === id)?.pos;
  const near = (i: number, q: Vec2 | undefined) => q !== undefined && dist(lay.pts[i]!, q) <= MERGE_TOL;
  return m.curves.filter(isLinkedCurve).find((k) => {
    if (c.kind === "line" && k.type === "line") return (near(c.a, at(k.start)) && near(c.b, at(k.end))) || (near(c.a, at(k.end)) && near(c.b, at(k.start)));
    if (c.kind === "circle" && k.type === "circle") return near(c.c, at(k.center)) && Math.abs(c.r - k.r) <= MERGE_TOL;
    if (c.kind === "arc" && k.type === "arc") return near(c.c, at(k.center)) && near(c.a, at(k.start)) && near(c.b, at(k.end));
    return false;
  });
}

/** Upstream links_showing: the links whose curves already show the curves of `geom`, each once in the order first met, so
 *  a refusal can say where the geometry is. Points on their own name no link. */
export function linksShowing(m: SketchModel, geom: readonly LinkGeom[], kind: LinkKind): string[] {
  let lay: Layout;
  try {
    lay = layout(geom, kind);
  } catch {
    return [];
  }
  return [...new Set(lay.curves.flatMap((c) => linkedCurveOn(m, lay, c)?.link ?? []))];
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
export function followLink(m: SketchModel, id: string, read: readonly LinkGeom[]): void {
  const link = linksOf(m).find((l) => l.id === id);
  if (!link) throw new RangeError(`no link ${id}`);
  const wires = read.flatMap((g) => (g.kind === "wire" ? [g.exact] : []));
  if (wires.length) return void placeLinkedWires(m, id, wires, (i) => rebuiltId(m, id, "w", i));
  const geom = savedHalves(m, id, read) ?? read;
  const fresh = layout(geom, link.kind);
  const cur = currentLayout(m, id);
  // Another shape: the link is rebuilt (upstream rebuild_link).
  const changed = () => rebuildLink(m, id, fresh);
  if (fresh.curves.length !== cur.curves.length) return changed();
  const pos = new Map(cur.points.map((p) => [p.id, p.pos] as const));
  const cost = (c: SketchCurve, f: LCurve, swap: boolean): number => {
    const qs = curveIndices(f);
    const order = swap && c.type === "line" ? [qs[1]!, qs[0]!] : qs;
    return curvePoints(c).reduce((s, p, k) => s + dist(pos.get(p)!, fresh.pts[order[k]!]!), 0) + (c.type === "circle" && f.kind === "circle" ? Math.abs(c.r - f.r) : 0);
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
      const qs = curveIndices(f), ps = curvePoints(c);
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
  if (!map) return changed();
  const matched = new Map(cur.curves.map((c, k) => [c.id, pairing[k]!] as const));
  // Points on their own: each to the nearest fresh point on its own.
  const curvePts = new Set(cur.curves.flatMap(curvePoints));
  const lone = cur.points.filter((p) => !curvePts.has(p.id));
  if (lone.length !== fresh.lone.length) return changed();
  const freeLone = [...fresh.lone];
  for (const p of lone) {
    let best = -1;
    freeLone.forEach((i, k) => {
      if (best < 0 || dist(fresh.pts[i]!, p.pos) < dist(fresh.pts[freeLone[best]!]!, p.pos)) best = k;
    });
    if (best < 0) return changed();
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

/**
 * Upstream rebuild_link, for a link whose source changed shape (a face that gained a hole or lost an edge, a section
 * that splits): each fresh curve takes the nearest curve of its kind the link had, and keeps its id, its construction
 * switch and the ids of its points, so what later steps draw on it and constrain to it stays; a curve with no counterpart
 * is new, named after the link and its place in the geometry read (rebuiltId: `j1.c2`), so a later step's ids never move
 * it, and one the source lost goes. New curves are construction when all the link's curves were.
 */
function rebuildLink(m: SketchModel, id: string, fresh: Layout): void {
  const old = currentLayout(m, id);
  const pos = new Map(old.points.map((p) => [p.id, p.pos] as const));
  const construction = old.curves.length > 0 && old.curves.every((c) => c.construction);
  const cost = (c: SketchCurve, f: LCurve, swap: boolean) => {
    const qs = curveIndices(f);
    const order = swap && c.type === "line" ? [qs[1]!, qs[0]!] : qs;
    return curvePoints(c).reduce((s, p, k) => s + dist(pos.get(p)!, fresh.pts[order[k]!]!), 0) + (c.type === "circle" && f.kind === "circle" ? Math.abs(c.r - f.r) : 0);
  };
  // Nearest pairs first, each curve once.
  const pairs: { c: SketchCurve; f: number; d: number; swap: boolean }[] = [];
  for (const c of old.curves) {
    fresh.curves.forEach((f, i) => {
      if (f.kind !== c.type) return;
      const a = cost(c, f, false), b = cost(c, f, true);
      pairs.push({ c, f: i, d: Math.min(a, b), swap: b < a });
    });
  }
  pairs.sort((x, y) => x.d - y.d);
  const byFresh = new Map<number, { c: SketchCurve; swap: boolean }>(), taken = new Set<string>();
  for (const p of pairs) {
    if (byFresh.has(p.f) || taken.has(p.c.id)) continue;
    byFresh.set(p.f, p);
    taken.add(p.c.id);
  }
  // Each fresh point the id of the old point its curve held there, where that is one point; else a new one.
  const pointOf = new Map<number, string>(), reused = new Set<string>();
  for (const [i, { c, swap }] of byFresh) {
    const qs = curveIndices(fresh.curves[i]!);
    const order = swap && c.type === "line" ? [qs[1]!, qs[0]!] : qs;
    curvePoints(c).forEach((p, k) => {
      const q = order[k]!;
      if (!pointOf.has(q) && !reused.has(p)) (pointOf.set(q, p), reused.add(p));
    });
  }
  const curvePts = new Set(old.curves.flatMap(curvePoints));
  const lone = old.points.filter((p) => !curvePts.has(p.id));
  for (const i of fresh.lone) {
    const near = lone.filter((p) => !reused.has(p.id)).sort((a, b) => dist(a.pos, fresh.pts[i]!) - dist(b.pos, fresh.pts[i]!))[0];
    if (near && !pointOf.has(i)) (pointOf.set(i, near.id), reused.add(near.id));
  }
  const used = new Set([...fresh.curves.flatMap(curveIndices), ...fresh.lone]);
  // The link's points: the kept ones moved, the rest gone; then the new ones.
  m.points = m.points.filter((p) => p.link !== id || reused.has(p.id)).map((p) => {
    if (p.link !== id) return p;
    const i = [...pointOf].find(([, pid]) => pid === p.id)![0];
    return { ...p, pos: [fresh.pts[i]![0], fresh.pts[i]![1]] as Vec2 };
  });
  const point = (i: number): string => {
    let pid = pointOf.get(i);
    if (pid === undefined) {
      pid = addPoint(m, fresh.pts[i]!, rebuiltId(m, id, "p", i), true).id;
      m.points[m.points.length - 1] = { ...m.points[m.points.length - 1]!, link: id };
      pointOf.set(i, pid);
    }
    return pid;
  };
  const kept = new Map<string, SketchCurve>();
  const added: SketchCurve[] = [];
  fresh.curves.forEach((f, i) => {
    const was = byFresh.get(i)?.c;
    const base = { construction: was?.construction ?? construction, link: id };
    const curve: SketchCurve =
      f.kind === "line" ? { id: was?.id ?? rebuiltId(m, id, "l", i), type: "line", start: point(f.a), end: point(f.b), ...base }
      : f.kind === "circle" ? { id: was?.id ?? rebuiltId(m, id, "c", i), type: "circle", center: point(f.c), r: f.r, ...base }
      : { id: was?.id ?? rebuiltId(m, id, "a", i), type: "arc", center: point(f.c), start: point(f.a), end: point(f.b), reversed: false, ...base };
    if (was) kept.set(was.id, curve);
    else added.push(curve);
  });
  for (const i of used) point(i);
  m.curves = [...m.curves.flatMap((c) => (c.link !== id ? [c] : kept.has(c.id) ? [kept.get(c.id)!] : [])), ...added];
  // What held a curve or point the source lost goes with it (none of the sketch's earlier steps refers to the link).
  const ids = new Set([...m.points.map((p) => p.id), ...m.curves.map((c) => c.id)]);
  m.constraints = m.constraints.filter((k) => {
    const r = constraintRefs(k.kind);
    return [...r.points, ...r.curves].every((x) => ids.has(x));
  });
}

/**
 * The id of a piece a rebuild adds: named after its link and its place in the newly read geometry (`j1.c2`, `j1.p5`), never
 * from the sketch's counters. A rebuild runs on replay and is recorded nowhere, and the counters move whenever a later step
 * mints, so a counted id would change under what later steps draw on it. A curve's own points are `<curve>.<role>` under a
 * curve id that starts l, c, a, s or e, never a link's j; an id taken anyway (an earlier rebuild of the same link left it)
 * is passed over (`j1.c2.2`).
 */
function rebuiltId(m: SketchModel, link: string, prefix: string, index: number): string {
  const base = `${link}.${prefix}${index + 1}`;
  const taken = (x: string) => m.points.some((p) => p.id === x) || m.curves.some((c) => c.id === x) || m.constraints.some((c) => c.id === x) || wireById(m, x) !== undefined;
  if (!taken(base)) return base;
  for (let k = 2; ; k++) if (!taken(`${base}.${k}`)) return `${base}.${k}`;
}


/** The linked points a step's new curves and constraints build on, where they are as it lands; none when it builds on
 *  none. */
export function anchorsOf(m: SketchModel, made: readonly string[], curves: readonly SketchCurve[], constraints: readonly { readonly kind: Parameters<typeof constraintRefs>[0] }[]): Record<string, Vec2> | null {
  const linked = new Map(m.points.filter((p) => p.link !== undefined && !made.includes(p.id)).map((p) => [p.id, p.pos] as const));
  if (!linked.size) return null;
  const out: Record<string, Vec2> = {};
  const take = (id: string) => {
    const at = linked.get(id);
    if (at) out[id] = [at[0], at[1]];
  };
  for (const c of curves) for (const p of curvePoints(c)) take(p);
  for (const k of constraints) {
    const r = constraintRefs(k.kind);
    for (const p of r.points) take(p);
    for (const id of r.curves) {
      const c = m.curves.find((x) => x.id === id);
      if (c?.link !== undefined) for (const p of curvePoints(c)) take(p);
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * A step replayed after the linked points it built on moved (`anchors`: where they were when it landed): when they all
 * moved by one offset, its own new points (`placed`, the free ones) move by it too, so what it drew keeps its side of the
 * reference geometry and the solve starts from there (upstream refresh: "the rest of the sketch follows it as the
 * evaluation solves it, keeping the stored sides and turns"). Anchors that moved apart (a face that grew) leave the points
 * to the solve.
 */
export function followAnchors(m: SketchModel, anchors: Readonly<Record<string, Vec2>> | undefined, placed: readonly string[]): void {
  if (!anchors) return;
  const shifts: Vec2[] = [];
  for (const [id, was] of Object.entries(anchors)) {
    const p = m.points.find((q) => q.id === id);
    if (p) shifts.push([p.pos[0] - was[0], p.pos[1] - was[1]]);
  }
  if (!shifts.length) return;
  const [d] = shifts;
  const scale = Math.max(1, ...m.points.map((p) => Math.hypot(p.pos[0], p.pos[1])));
  if (!shifts.every((s) => dist(s, d!) <= 1e-9 * scale) || Math.hypot(d![0], d![1]) <= 1e-12 * scale) return;
  const move = new Set(placed);
  m.points = m.points.map((p) => (move.has(p.id) && !p.fixed && p.link === undefined ? { ...p, pos: [p.pos[0] + d![0], p.pos[1] + d![1]] as Vec2 } : p));
}

