// Lines merged, a shared point taken apart, a curve taken out of a group of equal or parallel ones, and the chain a curve
// is in: ported from solidcraft's crates/engine/src/cmd/sketch_merge_lines.rs (merge) and sketch.rs (detach_point,
// find_mirrored_curve, unlink_curve_group) and crates/sketch/src/model.rs (chain). Each changes the sketch it is given and
// throws a RangeError, in upstream's words, for what it cannot do.

import type { Vec2 } from "../kernel/types.js";
import { exactPieces, curveLength, pointAlongFrom } from "./arcWalk.js";
import {
  refuseEndless,
  addConstraint,
  addPoint,
  coincidentGroups,
  constraintRefs,
  curveById,
  curveEnds,
  curvePoints,
  dist,
  lineEnds,
  mapConstraintRefs,
  pointById,
  pointIsProtected,
  reflect,
  renameCurve,
  type ConstraintKind,
  type SketchCurve,
  type SketchLine,
  type SketchModel,
} from "./model.js";
import { ellipseAxisLines } from "./ellipse.js";
import { renameStrayOwnPoints, replaceCurve } from "./modify.js";
import { offsetOf, pruneOffsets, releaseOffsetsFollowing } from "./offset.js";

/** How far (mm) from one straight line, and from end to end, lines that merge may be (upstream ON_LINE). */
const ON_LINE = 1e-6;
/** Most lines one merge takes (upstream MAX_LINES). */
export const MAX_MERGED_LINES = 1000;

/** The curves joined to `curve` end to end, itself first, then in sketch order (upstream Sketch::chain): through shared
 *  ends and ends a Coincident ties, at a branch every curve that meets there; an ellipse takes its axis lines along. */
export function curveChain(m: SketchModel, curve: string): string[] {
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  // The places a curve is joined at: its ends, and the ellipse it is an axis of.
  const at = new Map<string, string[]>(), joined = new Map<string, string[]>();
  const join = (c: string, place: string) => {
    at.set(c, [...(at.get(c) ?? []), place]);
    joined.set(place, [...(joined.get(place) ?? []), c]);
  };
  for (const c of m.curves) {
    for (const p of curveEnds(c) ?? []) join(c.id, root(p));
    if (c.type !== "ellipse") continue;
    const { major, minor } = ellipseAxisLines(m, c);
    for (const x of [c.id, major, minor]) if (x !== undefined) join(x, `ellipse ${c.id}`);
  }
  const seen = new Set([curveById(m, curve).id]), queue = [curve];
  while (queue.length) for (const p of at.get(queue.pop()!) ?? []) for (const next of joined.get(p)!) if (!seen.has(next)) (seen.add(next), queue.push(next));
  return [curve, ...m.curves.filter((c) => c.id !== curve && seen.has(c.id)).map((c) => c.id)];
}

/** Why line `id` may not take part in a merge, or null. */
function unmergeable(m: SketchModel, id: string): string | null {
  const c = m.curves.find((x) => x.id === id);
  if (!c) return `unknown curve \`${id}\``;
  if (c.type !== "line") return `\`${id}\` is not a line: only straight lines merge`;
  if (c.link !== undefined) return `\`${id}\` is projected from other geometry, which sets its ends: break its link first`;
  if (offsetOf(m, id)) return `\`${id}\` is an offset, and its ends follow its source curves: delete its distance (sketch.delete) or the copy first`;
  const pattern = (m.patterns ?? []).find((p) => p.entities.includes(id) || p.instances.some((i) => i.curves.includes(id)) || (p.kind.type === "rectangular" && (p.kind.direction === id || p.kind.direction2 === id)));
  return pattern ? `\`${id}\` belongs to pattern ${pattern.id}, whose copies follow it` : null;
}

/**
 * Lines `ids` merged into the first (upstream merge): joined end to end on one straight line, the first keeps its id and
 * its direction and runs from one outer end of the run to the other, the others go. What held the pieces' direction holds
 * the merged line, what held their length goes, and a point between pieces that another curve or a constraint still uses
 * stays on the merged line. A feature that named a line that went follows the merged one (SketchModel.splits).
 */
export function mergeLines(m: SketchModel, ids: readonly string[]): { line: string; removed: string[] } {
  const run = [...new Set(ids)];
  for (const id of run) {
    const why = unmergeable(m, id);
    if (why) throw new RangeError(why);
  }
  refuseEndless(m, run, "it has no ends to merge");
  if (run.length < 2) throw new RangeError("`curves` must name at least two lines to merge");
  const kept = run[0]!, line = (id: string) => curveById(m, id) as SketchLine;
  if (run.some((id) => line(id).construction !== line(kept).construction)) throw new RangeError("some of these lines are construction lines and some are not: make them one kind first");
  const [origin, far] = lineEnds(m, line(kept));
  const length = dist(origin, far);
  if (!(length > ON_LINE)) throw new RangeError(`\`${kept}\` has no length`);
  const dir: Vec2 = [(far[0] - origin[0]) / length, (far[1] - origin[1]) / length];
  const along = (q: Vec2) => (q[0] - origin[0]) * dir[0] + (q[1] - origin[1]) * dir[1];
  const across = (q: Vec2) => (q[1] - origin[1]) * dir[0] - (q[0] - origin[0]) * dir[1];
  const reversed = new Set<string>();
  const pieces = run.map((id) => {
    const l = line(id), [a, b] = lineEnds(m, l);
    if (Math.abs(across(a)) > ON_LINE || Math.abs(across(b)) > ON_LINE) throw new RangeError("these lines don't lie on one straight line");
    const ta = along(a), tb = along(b);
    if (ta > tb) reversed.add(id);
    return ta <= tb ? { lo: ta, hi: tb, pLo: l.start, pHi: l.end } : { lo: tb, hi: ta, pLo: l.end, pHi: l.start };
  }).sort((x, y) => x.lo - y.lo);
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  const joints: [string, string][] = [];
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1]!, next = pieces[i]!;
    if (root(prev.pHi) !== root(next.pLo) || next.hi <= prev.hi || Math.abs(next.lo - prev.hi) > ON_LINE) {
      throw new RangeError("these lines don't join end to end: each must start where another ends, with nothing overlapping");
    }
    joints.push([prev.pHi, next.pLo]);
  }
  const lo = pieces[0]!.pLo, hi = pieces.at(-1)!.pHi;
  const inRun = new Set(run), gone = run.slice(1);
  // An offset of any of the pieces followed a chain that is no more: its copies stay where they are.
  releaseOffsetsFollowing(m, inRun);

  // What held the pieces, said of the kept line.
  const rep = new Map(joints.map(([p, q]) => [q, p]));
  const point = (p: string) => rep.get(p) ?? p, curve = (c: string) => (inRun.has(c) ? kept : c);
  const distinct = (v: readonly string[]) => new Set(v).size === v.length;
  const seen = new Set<string>();
  m.constraints = m.constraints.flatMap((k) => {
    let kind: ConstraintKind = k.kind;
    if ((kind.kind === "midpoint" || kind.kind === "point_along") && inRun.has(kind.curve)) kind = { kind: "point_on_curve", point: kind.point, curve: kept };
    else if (kind.kind === "length" && inRun.has(kind.curve)) return [];
    else if (kind.kind === "equal" && (inRun.has(kind.a) || inRun.has(kind.b))) return [];
    // An angle measured along a piece drawn the other way is half a turn off on the kept line.
    else if (kind.kind === "angle" && reversed.has(kind.a) !== reversed.has(kind.b)) {
      const { flip, ...rest } = kind;
      kind = flip ? rest : { ...rest, flip: true };
    } else if (kind.kind === "line_angle" && reversed.has(kind.curve)) {
      const turn = 2 * Math.PI;
      kind = { ...kind, value: ((((kind.value + turn) % turn) + turn) % turn) - Math.PI };
    }
    kind = mapConstraintRefs(kind, point, curve);
    if (kind.kind === "point_on_curve" && kind.curve === kept && (kind.point === lo || kind.point === hi)) return [];
    const r = constraintRefs(kind);
    if (!distinct(r.points) || !distinct(r.curves)) return [];
    // What every piece had (each one horizontal) is now said of the kept line more than once.
    if (r.curves.includes(kept)) {
      const said = JSON.stringify(kind);
      if (seen.has(said)) return [];
      seen.add(said);
    }
    return [kind === k.kind ? k : { ...k, kind }];
  });
  replaceCurve(m, kept, { ...line(kept), start: lo, end: hi });
  m.curves = m.curves.map((c) => (inRun.has(c.id) || !curvePoints(c).some((p) => rep.has(p)) ? c : renameCurve(c, c.id, point)));
  const used = (p: string) => m.curves.some((c) => !inRun.has(c.id) && curvePoints(c).includes(p)) || m.constraints.some((k) => constraintRefs(k.kind).points.includes(p));
  const stay = joints.map(([p]) => p).filter(used);
  m.curves = m.curves.filter((c) => !gone.includes(c.id));
  for (const p of stay) {
    if (!m.constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === p && k.kind.curve === kept)) addConstraint(m, { kind: "point_on_curve", point: p, curve: kept });
  }
  const loose = new Set(joints.flat().filter((p) => !stay.includes(p) && p !== lo && p !== hi && !used(p)));
  m.points = m.points.filter((q) => !loose.has(q.id));
  renameStrayOwnPoints(m, kept);
  m.splits = [...(m.splits ?? []), ...gone.map((id) => ({ curve: id, pieces: [kept] }))];
  pruneOffsets(m);
  return { line: kept, removed: gone };
}

/** What sketch.detach_point takes beside the curve and the point. */
export interface DetachBy {
  /** How far the curve's own point moves from where it was. */
  readonly offset?: Vec2;
  /** Without an offset: how far along the curve it moves, at most half the curve's length. */
  readonly distance?: number;
  /** Only this Coincident goes, when the point is held by several. */
  readonly constraint?: string;
}

/**
 * Point `p` of `curve` taken apart from what shares it (upstream detach_point): the curve gets a point of its own there
 * when another curve uses the point (or it is held in place), and the mirrored corner on the other side of a Symmetry
 * comes apart alike; else the Coincidents on it go. Returns the curve's point and the Coincidents that went.
 */
export function detachPoint(m: SketchModel, curve: string, p: string, by: DetachBy): { point: string; detached: string[] } {
  const c = curveById(m, curve);
  if (!curvePoints(c).includes(p)) throw new RangeError(`curve \`${curve}\` does not use point \`${p}\``);
  if (c.link !== undefined) throw new RangeError("cannot detach a projected or linked curve; break its link first");
  if (offsetOf(m, curve)) throw new RangeError(`\`${curve}\` is an offset's copy, whose ends follow its source: delete its distance first`);
  if ((m.patterns ?? []).some((x) => x.entities.includes(curve) || x.instances.some((i) => i.curves.includes(curve)))) throw new RangeError(`\`${curve}\` belongs to a pattern, whose copies follow it`);
  const at = pointById(m, p).pos;
  const offset: Vec2 = by.offset ?? (by.distance !== undefined ? alongFrom(m, c, p, by.distance) : [0, 0]);
  const to: Vec2 = [at[0] + offset[0], at[1] + offset[1]];
  const users = (q: string) => m.curves.filter((x) => curvePoints(x).includes(q)).length;
  const ties = m.constraints.filter((k) => k.kind.kind === "coincident" && (k.kind.a === p || k.kind.b === p) && (by.constraint === undefined || by.constraint === k.id)).map((k) => k.id);
  if (users(p) > 1 || pointIsProtected(m, p)) {
    const own = giveOwnPoint(m, curve, p, to);
    separateMirrored(m, curve, p, own, users);
    return { point: own, detached: [] };
  }
  if (!ties.length) throw new RangeError("that point is not shared with another curve or coincident constraint");
  m.constraints = m.constraints.filter((k) => !ties.includes(k.id));
  movePoint(m, p, to);
  return { point: p, detached: ties };
}

function movePoint(m: SketchModel, id: string, pos: Vec2): void {
  m.points = m.points.map((q) => (q.id === id ? { ...q, pos } : q));
}

/** Curve `curve` on a new point at `pos` in place of `p`, and the id it has. A point named by the curve's role
 *  (`l1.end`) is renamed, so that name follows the curve. */
function giveOwnPoint(m: SketchModel, curve: string, p: string, pos: Vec2): string {
  const own = addPoint(m, pos).id;
  m.curves = m.curves.map((c) => (c.id === curve ? renameCurve(c, c.id, (q) => (q === p ? own : q)) : c));
  renameStrayOwnPoints(m, curve);
  return own;
}

/** The corners that mirror point `p` of `curve`, now the point `own`, come apart as it did, and stay its mirror images. */
function separateMirrored(m: SketchModel, curve: string, p: string, own: string, users: (q: string) => number): void {
  const seen = new Set([curve]), queue: [string, string, string][] = [[curve, p, own]];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [cur, was, now] = next;
    const images = m.constraints.flatMap((k) => (k.kind.kind === "symmetric" && (k.kind.a === was || k.kind.b === was) ? [{ id: k.id, other: k.kind.a === was ? k.kind.b : k.kind.a, line: k.kind.curve }] : []));
    for (const { id, other, line } of images) {
      const [a, b] = lineEnds(m, curveById(m, line));
      if (dist(a, b) < 1e-12) continue;
      const mirrored = mirroredCurve(m, cur, now, other, line, seen);
      if (mirrored === undefined) continue;
      seen.add(mirrored);
      const pos = reflect(a, b, pointById(m, now).pos);
      if (users(other) > 1 || pointIsProtected(m, other)) {
        const apart = giveOwnPoint(m, mirrored, other, pos);
        addConstraint(m, { kind: "symmetric", a: now, b: apart, curve: line });
        queue.push([mirrored, other, apart]);
      } else {
        movePoint(m, other, pos);
        m.constraints = m.constraints.map((k) => (k.id === id ? { ...k, kind: { kind: "symmetric", a: now, b: other, curve: line } } : k));
      }
    }
  }
}

/** The curve that ends at `other` as the mirror image of `cur` about `line`: of its kind, each of its other points
 *  symmetric to one of `cur`'s or within 0.01 mm of its image (upstream find_mirrored_curve). */
function mirroredCurve(m: SketchModel, cur: string, own: string, other: string, line: string, seen: ReadonlySet<string>): string | undefined {
  const [a, b] = lineEnds(m, curveById(m, line));
  const c = curveById(m, cur), rest = curvePoints(c).filter((q) => q !== own);
  const tied = (x: string, y: string) => x === y || m.constraints.some(({ kind: k }) => k.kind === "symmetric" && k.curve === line && ((k.a === x && k.b === y) || (k.a === y && k.b === x)));
  return m.curves.find((x) => {
    if (x.type !== c.type || seen.has(x.id) || x.link !== undefined || !curvePoints(x).includes(other) || offsetOf(m, x.id)) return false;
    const theirs = curvePoints(x).filter((q) => q !== other);
    return theirs.length === rest.length && rest.every((q) => theirs.some((y) => tied(q, y) || dist(pointById(m, y).pos, reflect(a, b, pointById(m, q).pos)) <= 1e-2));
  })?.id;
}

/** How far the end `p` of `c` moves when it goes `distance` mm along the curve, at most half its length (upstream
 *  real_curve_detach_offset). A point that is no end of the curve (a centre, a spline's inner point) stays where it is. */
function alongFrom(m: SketchModel, c: SketchCurve, p: string, distance: number): Vec2 {
  const pieces = exactPieces(m, c), at = pointById(m, p).pos;
  const ends = c.type === "circle" || c.type === "ellipse" ? [] : c.type === "spline" ? [c.points[0], c.points.at(-1)] : [c.start, c.end];
  if (!ends.includes(p)) return [0, 0];
  const total = curveLength(pieces);
  if (!(total > 1e-12)) return [distance, 0];
  const q = pointAlongFrom(pieces, p !== ends[0], Math.min(distance, total / 2));
  return [q[0] - at[0], q[1] - at[1]];
}

/** Takes `curve` out of the group of curves held equal or parallel (upstream unlink_curve_group): the constraints on it
 *  go, and the parts of the group it held together are held to one another again. */
export function unlinkCurveGroup(m: SketchModel, curve: string, kind: "equal" | "parallel"): { removed: string[]; added: string[] } {
  curveById(m, curve);
  const near = new Map<string, string[]>(), incident: string[] = [];
  const link = (a: string, b: string) => near.set(a, [...(near.get(a) ?? []), b]);
  for (const k of m.constraints) {
    if (k.driven || k.kind.kind !== kind) continue;
    const { a, b } = k.kind;
    link(a, b), link(b, a);
    if (a === curve || b === curve) incident.push(k.id);
  }
  if (!incident.length) throw new RangeError(`curve \`${curve}\` has no ${kind} constraint`);
  // The parts left without the curve, each by the first of its curves reached.
  const seen = new Set([curve]), heads: string[] = [];
  for (const first of near.get(curve)!) {
    if (seen.has(first)) continue;
    heads.push(first);
    seen.add(first);
    const queue = [first];
    while (queue.length) for (const y of near.get(queue.shift()!)!) if (!seen.has(y)) (seen.add(y), queue.push(y));
  }
  m.constraints = m.constraints.filter((k) => !incident.includes(k.id));
  const added = heads.slice(1).map((other) => addConstraint(m, { kind, a: heads[0]!, b: other }).id);
  return { removed: incident, added };
}
