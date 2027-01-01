// sketch.replace: a sketch's contents give way to a copy of another sketch's, and the new curves and points take over the
// ids of the old ones they stand for, so that what names those (an extrude's side face, a path, a projection) finds them.
//
// Adapted from solidcraft crates/engine/src/cmd/sketch_clipboard.rs (replace, paste_clip) at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). Upstream gives new
// ids, or the source's own ones unchecked; here the caller says which stands for which, or the place does, and patterns,
// offsets and groups come along as what they are.

import type { Vec2 } from "../kernel/types.js";
import { breakLink, linksOf, sketchAxisOf } from "./link.js";
import { groupsOf, type SketchGroup } from "./groups.js";
import { constraintRefs, curveEnds, curvePoints, idTaken, isAngle, isDimension, mapConstraintRefs, ORIGIN, renameCurve, resolvePoint, type SketchConstraint, type SketchCurve, type SketchLink, type SketchModel, type SketchPoint } from "./model.js";
import type { OffsetChain } from "./offset.js";
import type { SketchPattern } from "./pattern.js";

/** How an old curve or point finds the new one that stands for it where the caller names none. */
export type ReplaceMatch = "place" | "id" | "none";

/** How near (mm) a curve or point has to be to count as the one that was there. */
export const SAME_PLACE = 1e-4;

/** A sketch's contents to put into another: free of what it read from the design. */
export interface SketchClip {
  /** The sketch they are of. */
  readonly sketch: string;
  readonly name: string;
  readonly model: SketchModel;
  /** What followed the design in the source and is ordinary geometry here; `reference`: an outline to draw against, which
   *  comes as construction geometry so that it bounds no profile. */
  readonly unlinked: readonly { readonly curves: readonly string[]; readonly points: readonly string[]; readonly reference: boolean }[];
  /** An amend's: the ids an earlier run gave the source's entities. */
  readonly ids?: Readonly<Record<string, string>>;
}

/** What a replacement did (SketchDecision.replaced). */
export interface Replaced {
  readonly name: string;
  /** Each of the source's points, curves and constraints, and the id it has here. */
  readonly ids: Readonly<Record<string, string>>;
  readonly groups?: readonly SketchGroup[];
}

/** `m`'s contents as a clip, or why they can't be one. */
export function clipOf(sketch: string, name: string, m: SketchModel): SketchClip | { readonly error: string } {
  if (m.wires?.length) return { error: `${name} has 3D curves (${m.wires.slice(0, 3).map((w) => w.id).join(", ")}${m.wires.length > 3 ? ", …" : ""}), which a replacement does not take: they are not in the sketch's plane` };
  if (!m.curves.length && m.points.length < 2) return { error: `${name} is empty` };
  const model = structuredClone(m), unlinked: SketchClip["unlinked"][number][] = [];
  for (const l of [...linksOf(model)]) {
    // A sketch axis's line depends on nothing outside the sketch: it stays one.
    if (sketchAxisOf(l)) continue;
    const curves = model.curves.filter((c) => c.link === l.id).map((c) => c.id), points = model.points.filter((p) => p.link === l.id).map((p) => p.id);
    breakLink(model, l.id);
    if (l.reference) for (const c of model.curves) if (curves.includes(c.id)) c.construction = true;
    unlinked.push({ curves, points, reference: l.reference === true });
  }
  delete model.splits, delete model.view;
  return { sketch, name, model, unlinked };
}

/** Takes everything out of `m` but its origin, its id counters, its options and the record of its cuts. */
export function clearContents(m: SketchModel): void {
  m.points = m.points.filter((p) => p.id === ORIGIN);
  m.curves = [];
  m.constraints = [];
  delete m.links, delete m.patterns, delete m.offsets, delete m.groups, delete m.wires, delete m.wireConstraints;
}

/** The cuts whose pieces are all still there under their ids: a feature that lists the curve goes on listing them. */
export function keepSplits(m: SketchModel): void {
  if (!m.splits) return;
  const has = new Set(m.curves.map((c) => c.id)), kept = m.splits.filter((s) => s.pieces.every((p) => has.has(p)) && s.pieces.length > 0);
  if (kept.length) m.splits = kept;
  else delete m.splits;
}

const near = (a: Vec2, b: Vec2) => Math.abs(a[0] - b[0]) <= SAME_PLACE && Math.abs(a[1] - b[1]) <= SAME_PLACE;
type Places = ReadonlyMap<string, Vec2>;
const placesOf = (m: SketchModel): Places => new Map(m.points.map((p) => [p.id, p.pos]));

/** The mean of the points a curve is defined by: where it is, for telling curves apart and how far one went. */
export function middleOf(c: SketchCurve, at: Places): Vec2 {
  const ends = c.type === "arc" ? [c.start, c.end] : c.type === "ellipse" ? [c.center] : c.type === "spline" ? c.points : curvePoints(c);
  const sum = ends.reduce<[number, number]>((s, p) => { const q = at.get(p)!; return [s[0] + q[0], s[1] + q[1]]; }, [0, 0]);
  return [sum[0] / ends.length, sum[1] / ends.length];
}

/** Whether two curves are the same one drawn twice; "turned": a line from the other end. */
export function sameCurve(a: SketchCurve, inA: Places, b: SketchCurve, inB: Places): boolean | "turned" {
  const on = (p: string, q: string) => near(inA.get(p)!, inB.get(q)!);
  if (a.type === "line" && b.type === "line") return on(a.start, b.start) && on(a.end, b.end) ? true : on(a.start, b.end) && on(a.end, b.start) ? "turned" : false;
  if (a.type === "circle" && b.type === "circle") return on(a.center, b.center) && Math.abs(a.r - b.r) <= SAME_PLACE;
  if (a.type === "arc" && b.type === "arc") return on(a.center, b.center) && on(a.start, b.start) && on(a.end, b.end);
  if (a.type === "ellipse" && b.type === "ellipse") return on(a.center, b.center) && on(a.major, b.major) && Math.abs(a.r - b.r) <= SAME_PLACE;
  if (a.type === "spline" && b.type === "spline") {
    return a.points.length === b.points.length && a.control === b.control && a.periodic === b.periodic && a.degree === b.degree && JSON.stringify(a.weights) === JSON.stringify(b.weights)
      && a.points.every((p, i) => on(p, b.points[i]!)) && (a.handles?.length ?? 0) === (b.handles?.length ?? 0) && (a.handles ?? []).every((p, i) => on(p, b.handles![i]!));
  }
  return false;
}

/** Things by where they are, to find those at a place without looking at each. */
class ByPlace<T> {
  private readonly cells = new Map<string, T[]>();
  private cell(v: number): number { return Math.round(v / (SAME_PLACE * 16)); }
  add(at: Vec2, x: T): void {
    const key = `${this.cell(at[0])} ${this.cell(at[1])}`, held = this.cells.get(key);
    if (held) held.push(x);
    else this.cells.set(key, [x]);
  }
  around(at: Vec2): T[] {
    const [x, y] = [this.cell(at[0]), this.cell(at[1])], out: T[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(this.cells.get(`${x + i} ${y + j}`) ?? []));
    return out;
  }
}

/** The points of two curves of one kind that stand for one another. */
function pairedPoints(was: SketchCurve, is: SketchCurve, turned: boolean): [string, string][] {
  if (was.type !== is.type) {
    // An open curve that became one of another kind keeps its ends.
    const a = curveEnds(was), b = curveEnds(is);
    return a && b ? [[a[0], b[0]], [a[1], b[1]]] : [];
  }
  if (was.type === "line" && is.type === "line") return turned ? [[was.start, is.end], [was.end, is.start]] : [[was.start, is.start], [was.end, is.end]];
  if (was.type === "arc" && is.type === "arc") return [[was.center, is.center], [was.start, is.start], [was.end, is.end]];
  if (was.type === "spline" && is.type === "spline" && was.points.length !== is.points.length) return [[was.points[0]!, is.points[0]!], [was.points[was.points.length - 1]!, is.points[is.points.length - 1]!]];
  const a = curvePoints(was), b = curvePoints(is);
  return a.length === b.length ? a.map((p, i) => [p, b[i]!]) : [];
}

const PREFIX: Readonly<Record<SketchCurve["type"], string>> = { line: "l", circle: "c", arc: "a", spline: "s", ellipse: "e" };
const OWN = /^(.+)\.(start|end|center|major|p\d+|h\d+|fix)$/;

export interface Replacement {
  readonly replaced: Replaced;
  /** The old curves and points that go on under their ids, and what of the source each now is. */
  readonly kept: readonly { readonly id: string; readonly from: string }[];
  /** The old curves, points and dimensions whose ids are gone. */
  readonly removed: readonly string[];
}

/**
 * Empties `m` and puts the clip's contents into it. `map`: old id → the source's id that takes it over. Throws a RangeError
 * that names what does not fit; the caller restores the sketch then.
 */
export function replaceContents(m: SketchModel, clip: SketchClip, match: ReplaceMatch, map: readonly { readonly id: string; readonly from: string }[]): Replacement {
  const old: SketchModel = { ...m }, from = structuredClone(clip.model), wasAt = placesOf(old), isAt = placesOf(from);
  const oldCurves = new Map(old.curves.map((c) => [c.id, c])), newCurves = new Map(from.curves.map((c) => [c.id, c]));
  const oldConstraints = new Map(old.constraints.map((c) => [c.id, c])), newConstraints = new Map(from.constraints.map((c) => [c.id, c]));
  const oldIds = new Set([...wasAt.keys(), ...oldCurves.keys(), ...oldConstraints.keys(), ...(old.patterns ?? []).map((p) => p.id), ...groupsOf(old).map((g) => g.id), ...linksOf(old).map((l) => l.id), ...(old.wires ?? []).map((w) => w.id), ...(old.wireConstraints ?? []).map((w) => w.id)]);
  /** The source's id → the id here; the origin is the origin. */
  const ids = new Map<string, string>([[ORIGIN, ORIGIN]]), taken = new Set<string>([ORIGIN]), turned = new Set<string>();
  const give = (source: string, id: string): boolean => {
    if (ids.has(source) || taken.has(id)) return false;
    ids.set(source, id), taken.add(id);
    return true;
  };
  const pairs: [SketchCurve, SketchCurve, boolean][] = [];
  const pair = (was: SketchCurve, is: SketchCurve, turn?: boolean) => {
    // A line drawn from the other end is turned round, so that its start stays its start.
    let round = turn ?? false;
    if (turn === undefined && was.type === "line" && is.type === "line") {
      const [a, b, c, d] = [wasAt.get(was.start)!, wasAt.get(was.end)!, isAt.get(is.start)!, isAt.get(is.end)!], sq = (p: Vec2, q: Vec2) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
      round = sq(a, d) + sq(b, c) < sq(a, c) + sq(b, d);
    }
    pairs.push([was, is, round]);
    if (round) turned.add(is.id);
  };

  const kindOf = (x: SketchModel, curves: ReadonlyMap<string, SketchCurve>, constraints: ReadonlyMap<string, SketchConstraint>, id: string) => (curves.has(id) ? "curve" : constraints.has(id) ? "constraint" : x.points.some((p) => p.id === id) ? "point" : null);
  for (const { id: named, from: of } of map) {
    // A point may be named by its curve, as `l4.start`.
    const id = resolvePoint(old, named) ?? named, source = resolvePoint(from, of) ?? of;
    const a = kindOf(old, oldCurves, oldConstraints, id), b = kindOf(from, newCurves, newConstraints, source);
    if (!a) throw new RangeError(`map: \`${id}\` is no curve, point or constraint of the sketch to replace`);
    if (!b) throw new RangeError(`map: \`${source}\` is no curve, point or constraint of ${clip.name}`);
    if (a !== b) throw new RangeError(`map: \`${id}\` is a ${a} and \`${source}\` of ${clip.name} a ${b}`);
    if (id === ORIGIN || source === ORIGIN) throw new RangeError("map: the origin stays the origin, and is not mapped");
    if (!give(source, id)) throw new RangeError(`map: ${taken.has(id) ? `\`${id}\`` : `\`${source}\``} is given twice`);
    if (a === "curve") pair(oldCurves.get(id)!, newCurves.get(source)!);
  }
  if (match === "id") {
    for (const c of from.curves) if (oldCurves.has(c.id) && give(c.id, c.id)) pair(oldCurves.get(c.id)!, c);
    for (const p of from.points) if (wasAt.has(p.id)) give(p.id, p.id);
  } else if (match === "place") {
    const there = new ByPlace<SketchCurve>();
    for (const c of old.curves) if (!taken.has(c.id)) there.add(middleOf(c, wasAt), c);
    for (const c of from.curves) {
      if (ids.has(c.id)) continue;
      for (const was of there.around(middleOf(c, isAt))) {
        const same = !taken.has(was.id) && sameCurve(was, wasAt, c, isAt);
        if (!same || !give(c.id, was.id)) continue;
        pair(was, c, same === "turned");
        break;
      }
    }
  }
  let settled = 0;
  const settle = () => { for (; settled < pairs.length; settled++) for (const [p, q] of pairedPoints(...pairs[settled]!)) give(q, p); };
  settle();
  if (match === "place") {
    const there = new ByPlace<SketchPoint>();
    for (const p of old.points) if (!taken.has(p.id)) there.add(p.pos, p);
    for (const p of from.points) if (!ids.has(p.id)) {
      const was = there.around(p.pos).find((q) => !taken.has(q.id) && near(q.pos, p.pos));
      if (was) give(p.id, was.id);
    }
    // A curve between two points that stand for the ends of an old one of its kind is that one, if it is the only such.
    const key = (c: SketchCurve, a: string, b: string) => `${c.type} ${a < b ? `${a} ${b}` : `${b} ${a}`}`;
    for (let last = -1; last !== pairs.length; ) {
      last = pairs.length;
      const between = (curves: readonly SketchCurve[], free: (c: SketchCurve) => boolean, here: (p: string) => string | undefined) => {
        const out = new Map<string, SketchCurve[]>();
        for (const c of curves) {
          const e = free(c) ? curveEnds(c) : null, a = e && here(e[0]), b = e && here(e[1]);
          if (a && b) out.set(key(c, a, b), [...(out.get(key(c, a, b)) ?? []), c]);
        }
        return out;
      };
      const olds = between(old.curves, (c) => !taken.has(c.id), (p) => p);
      for (const [k, [c, twin]] of between(from.curves, (c) => !ids.has(c.id), (p) => ids.get(p))) {
        const [was, other] = olds.get(k) ?? [];
        if (was && c && !other && !twin && give(c.id, was.id)) pair(was, c, curveEnds(was)![0] !== ids.get(curveEnds(c)![0]));
      }
      settle();
    }
  }

  // Everything else gets an id the sketch never had, past its counters; an amend gives those of its earlier run again.
  clearContents(m);
  const prior = clip.ids ?? {};
  const mint = (source: string, prefix: string, wanted?: string): string => {
    const held = ids.get(source);
    if (held !== undefined) return held;
    const free = (id: string | undefined): id is string => id !== undefined && !taken.has(id) && !oldIds.has(id) && !idTaken(m, id);
    for (const id of [Object.hasOwn(prior, source) ? prior[source] : undefined, wanted]) if (free(id) && give(source, id)) return count(id), id;
    for (let n = (m.counters[prefix] ?? 0) + 1; ; n++) {
      if (!Number.isSafeInteger(n)) throw new RangeError(`the ${prefix} id counter is out of range`);
      m.counters[prefix] = n;
      if (free(`${prefix}${n}`) && give(source, `${prefix}${n}`)) return `${prefix}${n}`;
    }
  };
  const count = (id: string) => {
    const n = /^([a-z]+)([1-9]\d{0,8})$/.exec(id);
    if (n) m.counters[n[1]!] = Math.max(m.counters[n[1]!] ?? 0, Number(n[2]));
  };
  for (const c of from.curves) mint(c.id, PREFIX[c.type]);
  for (const p of from.points) {
    const own = OWN.exec(p.id), of = own && newCurves.has(own[1]!) ? ids.get(own[1]!) : undefined;
    mint(p.id, "p", of === undefined ? undefined : `${of}.${own![2]}`);
  }
  const point = (id: string) => ids.get(id) ?? id;
  const roles = (from.offsets ?? []).flatMap((o) => o.roles ?? []);
  for (const r of roles) mint(r.output, PREFIX[r.kind]);
  // A constraint that says what one of the old ones said goes on under its id: a parameter that reads it still does.
  const says = (k: SketchConstraint, named: (id: string) => string) => { const { value: _v, ...rest } = mapConstraintRefs(k.kind, named, named) as Record<string, unknown>; void _v; return JSON.stringify(rest); };
  const said = new Map<string, string[]>();
  for (const k of old.constraints) if (!taken.has(k.id)) said.set(says(k, (x) => x), [...(said.get(says(k, (x) => x)) ?? []), k.id]);
  for (const k of from.constraints) {
    const same = match === "none" || ids.has(k.id) ? undefined : said.get(says(k, point))?.find((id) => !taken.has(id));
    if (same !== undefined) give(k.id, same);
    const own = OWN.exec(k.id);
    mint(k.id, "k", own && ids.has(own[1]!) ? `${ids.get(own[1]!)}.${own[2]}` : undefined);
  }
  for (const l of linksOf(from)) mint(l.id, "j");
  for (const p of from.patterns ?? []) mint(p.id, "pat");
  for (const g of groupsOf(from)) mint(g.id, "grp");

  // A line something reads the direction of stays as it was drawn.
  const directed = new Set([
    ...from.constraints.flatMap((k) => (isAngle(k.kind) || k.kind.kind === "pattern_point" ? constraintRefs(k.kind).curves : [])),
    ...(from.offsets ?? []).flatMap((o) => [...o.sources.map((s) => s.curve), ...o.outputs]), ...groupsOf(from).map((g) => g.axis), ...(from.patterns ?? []).flatMap((p) => p.entities),
  ]);
  const id = point, link = <T extends { readonly link?: string }>(x: T): T => (x.link === undefined ? x : { ...x, link: id(x.link) });
  m.points = [...m.points, ...from.points.filter((p) => p.id !== ORIGIN).map((p) => link({ ...p, id: id(p.id) }))];
  m.curves = from.curves.map((c) => { const k = link(renameCurve(c, id(c.id), id)); return k.type === "line" && turned.has(c.id) && !directed.has(c.id) ? { ...k, start: k.end, end: k.start } : k; });
  // Its value is what it came to: `scaled` is how that differs from what its own step says, which is not here.
  m.constraints = from.constraints.map(({ scaled: _s, ...k }) => (void _s, { ...k, id: id(k.id), kind: mapConstraintRefs(k.kind, id, id) }));
  if (from.links?.length) m.links = from.links.map((l): SketchLink => ({ ...l, id: id(l.id) }));
  if (from.patterns?.length) m.patterns = from.patterns.map((p) => renamedPattern(p, id));
  if (from.offsets?.length) m.offsets = from.offsets.map((o) => renamedOffset(o, id));
  if (from.groups?.length) m.groups = from.groups.map((g) => ({ ...g, id: id(g.id), curves: g.curves.map(id), axis: id(g.axis), points: g.points.map(([p, v]): [string, Vec2] => [id(p), v]), radii: g.radii.map(([c, r]): [string, number] => [id(c), r]), held: g.held.map(id), ...(g.loose ? { loose: g.loose.map(id) } : {}) }));
  keepSplits(m);

  const here = new Set([...m.points, ...m.curves, ...m.constraints].map((x) => x.id)), entities = [...newCurves.keys(), ...from.points.map((p) => p.id).filter((p) => p !== ORIGIN)];
  return {
    replaced: { name: clip.name, ids: Object.fromEntries([...ids].filter(([source]) => source !== ORIGIN)), ...(m.groups ? { groups: structuredClone(m.groups) } : {}) },
    kept: entities.flatMap((source) => (oldCurves.has(ids.get(source)!) || wasAt.has(ids.get(source)!) ? [{ id: ids.get(source)!, from: source }] : [])),
    removed: [...old.curves.map((c) => c.id), ...old.points.map((p) => p.id), ...old.constraints.flatMap((k) => (isDimension(k.kind) ? [k.id] : []))].filter((x) => x !== ORIGIN && !here.has(x)),
  };
}

/** A pattern record with its entity ids passed through `id`. */
export function renamedPattern(p: SketchPattern, id: (x: string) => string): SketchPattern {
  const k = p.kind;
  const kind = k.type === "circular" ? { ...k, center: id(k.center) } : { ...k, direction: k.direction === null ? null : id(k.direction), direction2: k.direction2 === null ? null : id(k.direction2) };
  return { ...p, id: id(p.id), entities: p.entities.map(id), kind, instances: p.instances.map((i) => ({ ...i, curves: i.curves.map(id), points: i.points.map(([a, b]) => [id(a), id(b)] as const), constraints: i.constraints.map(id) })) };
}

/** An offset association with its ids passed through `id`. */
export function renamedOffset(o: OffsetChain, id: (x: string) => string): OffsetChain {
  return { ...o, sources: o.sources.map((s) => ({ ...s, curve: id(s.curve) })), outputs: o.outputs.map(id), ...(o.roles ? { roles: o.roles.map((r) => ({ ...r, output: id(r.output), start: id(r.start), end: id(r.end) })) } : {}), ...(o.leftOut ? { leftOut: o.leftOut.map(id) } : {}) };
}

/** Sets dimensions of `m` by the source's ids: lengths in mm, angles in radians. */
export function setValues(m: SketchModel, values: readonly { readonly dimension: string; readonly value: number; readonly angle: boolean }[], ids: Readonly<Record<string, string>>, name: string): void {
  for (const v of values) {
    const at = Object.hasOwn(ids, v.dimension) ? m.constraints.findIndex((k) => k.id === ids[v.dimension]) : -1, k = m.constraints[at];
    if (!k || !isDimension(k.kind)) throw new RangeError(`values: \`${v.dimension}\` is no dimension of ${name} (${Object.entries(ids).filter(([, id]) => m.constraints.some((c) => c.id === id && isDimension(c.kind) && !c.driven)).map(([source]) => source).slice(0, 12).join(", ") || "it has no driving ones"})`);
    if (k.driven) throw new RangeError(`values: \`${v.dimension}\` is a reference dimension of ${name}, which only measures`);
    if (isAngle(k.kind) !== v.angle) throw new RangeError(`values: \`${v.dimension}\` of ${name} is ${v.angle ? "a length: give `length`" : "an angle: give `angle`"}`);
    const { scaled: _s, ...plain } = k;
    void _s;
    m.constraints[at] = { ...plain, kind: { ...k.kind, value: v.angle ? v.value : Math.abs(v.value) } as SketchConstraint["kind"] };
  }
}
