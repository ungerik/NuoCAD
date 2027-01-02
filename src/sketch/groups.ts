// Groups of sketch curves that keep their shape while they move, turn and, with a free scale, grow as one. Ported from
// solidcraft's crates/sketch/src/group.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md): make_group, capture, inside, ungroup, release, open_group, close_group and prune_groups.
//
// A group's place is the two points of a construction line of its own, the axis: its start is the group's origin. Every
// member point is held at the place it had in that frame, `origin + u·d + v·perp(d)` with `d` from the axis's start to its
// end, and every member circle's radius at its share of the axis's length. The constraints wholly inside the group are kept
// but not solved while it exists (`held`). A group is open only within one step (groupEdit.ts): none stays open in a sketch.
// Not ported: text, and groups copied by a pattern.

import type { Vec2 } from "../kernel/types.js";
import { constraintError, SMOOTH_FACTOR, toleranceOf, type Miss } from "./constraint-error.js";
import { addConstraint, addLineAt, constraintName, constraintRefs, curvePoints, dist, fresh, isAngle, isDimension, lineEnds, MODEL_RANGE_MM, ORIGIN, pointById, radiusOf, type ConstraintKind, type SketchConstraint, type SketchLine, type SketchModel } from "./model.js";
import { guidesOf } from "./splineHandles.js";

/** Whether a group keeps its size, or only its proportions, which one length dimension then sizes. */
export type GroupScale = "fixed" | "free";

export interface SketchGroup {
  readonly id: string;
  readonly name?: string;
  /** The member curves, by id. */
  curves: string[];
  /** The group's own construction line, from its origin. */
  readonly axis: string;
  readonly scale: GroupScale;
  /** The axis's length when the shape was captured, in mm. */
  length: number;
  /** Each member point and its place in the group's frame, in lengths of the axis. */
  points: [string, Vec2][];
  /** Each member circle or ellipse and its radius in lengths of the axis. */
  radii: [string, number][];
  /** The constraints wholly inside it, kept but not solved while it exists. */
  held: string[];
  /** Members that are points on none of its curves (a pattern's). */
  loose?: string[];
  /** Whether the constraints it holds are drawn. */
  readonly show_held?: true;
}

/** Most characters in a group's name. */
export const MAX_GROUP_NAME = 200;

const label = (g: SketchGroup): string => g.name ?? g.id;
export const groupsOf = (m: SketchModel): readonly SketchGroup[] => m.groups ?? [];

/** Every constraint some group holds: kept, and out of every solve. */
export function heldByGroups(m: SketchModel): Set<string> {
  return new Set(groupsOf(m).flatMap((g) => g.held));
}

/** The constraints that tie a group to something outside it, or have a place of their own, whatever they name. */
const TIES: ReadonlySet<ConstraintKind["kind"]> = new Set(["fix", "offset_distance", "pattern_point", "pattern_radius"]);

/** What a constraint may name to lie wholly inside a group: its curves and points, and its axis. */
interface Reach {
  readonly curves: ReadonlySet<string>;
  readonly points: ReadonlySet<string>;
  readonly axis: ReadonlySet<string>;
}

function reachOf(m: SketchModel, curves: readonly string[], loose: readonly string[], axis: string): Reach {
  const of = new Set(curves), line = m.curves.find((c) => c.id === axis);
  return { curves: of, points: new Set([...m.curves.filter((c) => of.has(c.id)).flatMap(curvePoints), ...loose]), axis: new Set([axis, ...(line ? curvePoints(line) : [])]) };
}

function inside(r: Reach, k: ConstraintKind): boolean {
  if (TIES.has(k.kind)) return false;
  const { points, curves } = constraintRefs(k);
  return (points.some((p) => r.points.has(p)) || curves.some((c) => r.curves.has(c))) && points.every((p) => r.points.has(p) || r.axis.has(p)) && curves.every((c) => r.curves.has(c) || r.axis.has(c));
}

/** The curves `ids` with every curve of the patterns they belong to and the lines of their splines' tangent handles, and
 *  those patterns' points on no curve. */
function withPatterns(m: SketchModel, ids: readonly string[]): { curves: string[]; loose: string[]; relations: string[] } {
  const all = new Set(m.curves.map((c) => c.id)), curves = new Set(ids), points = new Set<string>(), relations = new Set<string>();
  for (let before = -1; before !== curves.size; ) {
    before = curves.size;
    for (const p of m.patterns ?? []) {
      const own = [...p.entities, ...p.instances.flatMap((i) => i.curves)];
      if (!own.some((id) => curves.has(id))) continue;
      for (const id of own) (all.has(id) ? curves : points).add(id);
      for (const i of p.instances) {
        for (const [, q] of i.points) points.add(q);
        for (const id of i.constraints) relations.add(id);
      }
      // A centre that is a point of its own goes round with them.
      const centre = p.kind.type === "circular" ? m.points.find((q) => q.id === (p.kind as { center: string }).center) : undefined;
      if (centre && centre.id !== ORIGIN && !centre.fixed && !m.curves.some((c) => curvePoints(c).includes(centre.id))) points.add(centre.id);
    }
  }
  for (const c of m.curves) if (c.type === "spline" && c.handles && curves.has(c.id)) for (const id of guidesOf(m, c)) curves.add(id);
  const on = new Set(m.curves.filter((c) => curves.has(c.id)).flatMap(curvePoints));
  const elsewhere = new Set(m.curves.filter((c) => !curves.has(c.id)).flatMap(curvePoints));
  return { curves: [...curves], loose: [...points].filter((p) => !on.has(p) && !elsewhere.has(p)), relations: [...relations] };
}

/** Why curve `id` cannot be a member, or null. */
function memberRefusal(m: SketchModel, id: string, own?: string): string | null {
  const c = m.curves.find((x) => x.id === id);
  if (!c) return `unknown sketch curve ${id}`;
  const g = groupsOf(m).find((x) => x.id !== own && (x.axis === id || x.curves.includes(id)));
  if (g) return g.axis === id ? `\`${id}\` is the axis of group ${label(g)}` : `\`${id}\` is already part of group ${label(g)}`;
  if (c.link !== undefined) return `\`${id}\` is projected from the model: break the link before making a group of it`;
  if ((m.offsets ?? []).some((o) => o.outputs.includes(id))) return `\`${id}\` is the output of an offset: delete the offset's distance before making a group of it`;
  return null;
}

/** The box round curves, with the extents of circles and ellipses. */
function boxOf(m: SketchModel, curves: ReadonlySet<string>): { lo: Vec2; hi: Vec2 } {
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  const grow = (p: Vec2, r: number) => ([0, 1] as const).forEach((i) => ((lo[i] = Math.min(lo[i], p[i] - r)), (hi[i] = Math.max(hi[i], p[i] + r))));
  for (const c of m.curves) {
    if (!curves.has(c.id)) continue;
    for (const p of curvePoints(c)) grow(pointById(m, p).pos, 0);
    if (c.type === "circle") grow(pointById(m, c.center).pos, c.r);
    if (c.type === "ellipse") grow(pointById(m, c.center).pos, Math.max(c.r, dist(pointById(m, c.center).pos, pointById(m, c.major).pos)));
  }
  return { lo, hi };
}

/** 1, 2 or 5 times a power of ten, the nearest to `l`. */
function tidy(l: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(l)));
  return [1, 2, 5, 10].map((k) => k * p).reduce((a, b) => (Math.abs(b - l) < Math.abs(a - l) ? b : a));
}

const axisOf = (m: SketchModel, g: Pick<SketchGroup, "axis">): SketchLine | undefined => m.curves.find((c): c is SketchLine => c.id === g.axis && c.type === "line");

/** The group's frame as it stands: its origin and the vector along its axis. */
function frameOf(m: SketchModel, g: Pick<SketchGroup, "axis">): { o: Vec2; d: Vec2; length: number } | null {
  const line = axisOf(m, g);
  if (!line) return null;
  const o = pointById(m, line.start).pos, x = pointById(m, line.end).pos, d: Vec2 = [x[0] - o[0], x[1] - o[1]], length = Math.hypot(d[0], d[1]);
  return length > 1e-9 ? { o, d, length } : null;
}

const placeIn = ({ o, d, length }: { o: Vec2; d: Vec2; length: number }, p: Vec2): Vec2 => {
  const r: Vec2 = [p[0] - o[0], p[1] - o[1]], l2 = length * length;
  return [(r[0] * d[0] + r[1] * d[1]) / l2, (r[1] * d[0] - r[0] * d[1]) / l2];
};

export interface MakeGroup {
  readonly curves: readonly string[];
  readonly scale: GroupScale;
  /** The point the group's origin goes on; absent: the middle of its curves. */
  readonly origin?: string;
  readonly name?: string;
  readonly show?: boolean;
}

/** Upstream make_group: curves held in the shape they have, about a new construction line from `origin` along sketch +X. */
export function makeGroup(m: SketchModel, g: MakeGroup): { group: string; axis: string; origin: string; held: string[] } {
  const named = [...new Set(g.curves)];
  for (const id of named) {
    const why = memberRefusal(m, id);
    if (why) throw new RangeError(why);
  }
  const { curves, loose, relations } = withPatterns(m, named), of = new Set(curves);
  for (const id of curves) {
    const why = memberRefusal(m, id);
    if (why) throw new RangeError(why);
  }
  const name = groupName(g.name);
  const points = [...new Set([...m.curves.filter((c) => of.has(c.id)).flatMap(curvePoints), ...loose])];
  const { lo, hi } = boxOf(m, of), diagonal = dist(lo, hi);
  if (!(Number.isFinite(diagonal) && diagonal > 1e-6)) throw new RangeError("the curves have no size to make a group of");
  const at: Vec2 = g.origin !== undefined ? pointById(m, g.origin).pos : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  const length = tidy(Math.max(diagonal / 2, ...points.map((p) => dist(pointById(m, p).pos, at))));
  if (![at[0], at[1], at[0] + length].every((x) => Math.abs(x) <= MODEL_RANGE_MM)) throw new RangeError("the group's axis would lie out of range");
  const axis = addLineAt(m, { pos: [at[0], at[1]] }, { pos: [at[0] + length, at[1]] });
  axis.construction = true;
  if (g.origin !== undefined && !points.includes(g.origin)) addConstraint(m, { kind: "coincident", a: axis.start, b: g.origin });
  const made = captured(m, { id: fresh(m, "grp"), ...(name ? { name } : {}), axis: axis.id, scale: g.scale, ...(g.show ? { show_held: true as const } : {}) }, { curves, loose, relations });
  m.groups = [...groupsOf(m), made];
  return { group: made.id, axis: axis.id, origin: axis.start, held: [...made.held] };
}

function groupName(given: string | undefined): string | undefined {
  const name = given?.trim();
  if (name && (name.length > MAX_GROUP_NAME || /\p{Cc}/u.test(name))) throw new RangeError(`a group's name has at most ${MAX_GROUP_NAME} characters, and no control characters`);
  return name || undefined;
}

/** A group with the shape its curves have now about its axis, holding every constraint that lies wholly inside it. */
function captured(m: SketchModel, own: Pick<SketchGroup, "id" | "name" | "axis" | "scale" | "show_held">, { curves, loose, relations }: { curves: readonly string[]; loose: readonly string[]; relations: readonly string[] }): SketchGroup {
  const frame = frameOf(m, own);
  if (!frame) throw new RangeError(`group ${own.name ?? own.id} has lost its axis: make a new group`);
  const of = new Set(curves), reach = reachOf(m, curves, loose, own.axis), ties = new Set(relations);
  const points = [...new Set([...m.curves.filter((c) => of.has(c.id)).flatMap(curvePoints), ...loose])];
  return {
    ...own,
    curves: [...curves],
    length: frame.length,
    points: points.map((p): [string, Vec2] => [p, placeIn(frame, pointById(m, p).pos)]),
    radii: m.curves.flatMap((c): [string, number][] => (of.has(c.id) && (c.type === "circle" || c.type === "ellipse") ? [[c.id, c.r / frame.length]] : [])),
    held: m.constraints.filter((k) => !k.driven && (ties.has(k.id) || inside(reach, k.kind))).map((k) => k.id),
    ...(loose.length ? { loose: [...loose] } : {}),
  };
}

export interface EditGroup {
  readonly name?: string;
  readonly scale?: GroupScale;
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
  readonly show?: boolean;
}

/** What an edit of a group did to it, by id. */
export interface EditedGroup {
  readonly group: string;
  readonly curves: string[];
  readonly held: string[];
  readonly restored: string[];
  readonly dropped: string[];
  readonly added: string[];
}

/** Changes group `id` (upstream edit_group): its name, its scale and which curves it has. Its axis stays, so what is
 *  constrained to it stays too; its shape is captured again from where its curves are. */
export function changeGroup(m: SketchModel, id: string, p: EditGroup): EditedGroup {
  const g = groupsOf(m).find((x) => x.id === id);
  if (!g) throw new RangeError(`unknown sketch group \`${id}\``);
  const { show_held: shown, name: called, ...rest } = g;
  const name = p.name === undefined ? called : groupName(p.name), show = p.show ?? shown === true;
  const own = { id, ...(name ? { name } : {}), axis: g.axis, scale: p.scale ?? g.scale, ...(show ? { show_held: true as const } : {}) };
  const put = (next: SketchGroup, more: Partial<EditedGroup> = {}): EditedGroup => {
    setGroups(m, groupsOf(m).map((x) => (x.id === id ? next : x)));
    return { group: id, curves: [...next.curves], held: [...next.held], restored: [], dropped: [], added: [], ...more };
  };
  if (p.scale === undefined && !p.add?.length && !p.remove?.length) return put({ ...rest, ...own });
  grownDimensions(m, g);
  const was = new Set(g.curves), left = new Set(p.remove ?? []);
  for (const c of left) if (!was.has(c)) throw new RangeError(`\`${c}\` is not part of group ${label(g)}`);
  for (const c of p.add ?? []) {
    const why = was.has(c) ? `\`${c}\` is part of the group already` : memberRefusal(m, c, id);
    if (why) throw new RangeError(why);
  }
  const named = [...new Set([...g.curves.filter((c) => !left.has(c)), ...(p.add ?? [])])];
  if (!named.length) throw new RangeError("that would leave the group with no curve: ungroup it instead");
  const taken = withPatterns(m, named);
  for (const c of taken.curves) {
    const why = left.has(c) ? `\`${c}\` belongs to a pattern the group has the rest of: take the whole pattern out` : memberRefusal(m, c, id);
    if (why) throw new RangeError(why);
  }
  const next = captured(m, own, taken), holds = new Set(next.held);
  return put(next, { ...release(m, g.held.filter((k) => !holds.has(k))), added: next.curves.filter((c) => !was.has(c)) });
}

/** A free group that grew since its shape was captured: the dimensions it holds grow with it. */
function grownDimensions(m: SketchModel, g: SketchGroup): void {
  const growth = (frameOf(m, g)?.length ?? g.length) / g.length;
  if (g.scale !== "free" || Math.abs(growth - 1) <= 1e-9) return;
  const held = new Set(g.held);
  m.constraints = m.constraints.map((c) => (held.has(c.id) && isDimension(c.kind) && !isAngle(c.kind) ? scaledDimension(c, growth) : c));
}

/** Whether a constraint holds as the geometry stands; false where it names what is gone. */
function holdsNow(m: SketchModel, c: SketchConstraint, tolerance: number): boolean {
  try {
    return constraintError(m, c) <= (c.kind.kind === "smooth" ? SMOOTH_FACTOR : 1) * tolerance;
  } catch {
    return false;
  }
}

/** Lets constraints drive again that hold as the geometry stands, and removes the others. */
function release(m: SketchModel, ids: readonly string[]): { restored: string[]; dropped: string[] } {
  const restored: string[] = [], dropped: string[] = [], tolerance = toleranceOf(m);
  for (const id of ids) {
    const c = m.constraints.find((k) => k.id === id);
    if (c) (holdsNow(m, c, tolerance) ? restored : dropped).push(id);
  }
  const gone = new Set(dropped);
  m.constraints = m.constraints.filter((k) => !gone.has(k.id));
  return { restored, dropped };
}

/** A driving length `factor` times as long as its step set it. */
export function scaledDimension(c: SketchConstraint, factor: number): SketchConstraint {
  return isDimension(c.kind) ? { ...c, kind: { ...c.kind, value: c.kind.value * factor }, scaled: (c.scaled ?? 1) * factor } : c;
}

/** Upstream ungroup: plain geometry again, its axis left as a construction line. The held constraints drive again where they
 *  hold, a group grown since first scaling its dimensions; the others go. */
export function ungroup(m: SketchModel, id: string): { curves: string[]; restored: string[]; dropped: string[] } {
  const g = groupsOf(m).find((x) => x.id === id);
  if (!g) throw new RangeError(`unknown sketch group \`${id}\``);
  grownDimensions(m, g);
  setGroups(m, groupsOf(m).filter((x) => x !== g));
  return { curves: [...g.curves], ...release(m, g.held) };
}

/** A group open for editing, and what it must leave as it finds it. */
export interface OpenGroup {
  readonly group: SketchGroup;
  /** Its place among the sketch's groups. */
  readonly at: number;
  /** Its held constraints that drive again, those of them now read against the axis, and those that no longer hold. */
  readonly restored: string[];
  readonly converted: { id: string; was: string; now: string }[];
  readonly broken: { id: string; kind: string }[];
  /** Constraints that drove wholly inside it when it was closed, as a free group's one size: they stay out of it. */
  readonly driving: ReadonlySet<string>;
  /** What is not the group's, its axis included: the curves, and the points, with those the two share. */
  readonly outside: { readonly curves: ReadonlySet<string>; readonly points: ReadonlySet<string> };
}

/** Upstream direction_on_axis: a direction in the sketch that a turned group no longer has, as the line's direction to the
 *  group's axis where both lie now: Parallel, Perpendicular or an angle. */
function onAxis(m: SketchModel, c: SketchConstraint, axis: string, tolerance: number): ConstraintKind | null {
  const k = c.kind;
  if ((k.kind !== "horizontal" && k.kind !== "vertical" && k.kind !== "line_angle") || k.curve === axis) return null;
  const way = (id: string): Vec2 | null => {
    const l = m.curves.find((x) => x.id === id);
    if (l?.type !== "line") return null;
    const [a, b] = lineEnds(m, l);
    return [b[0] - a[0], b[1] - a[1]];
  };
  const u = way(k.curve), w = way(axis);
  if (!u || !w) return null;
  const theta = Math.atan2(Math.abs(u[0] * w[1] - u[1] * w[0]), u[0] * w[0] + u[1] * w[1]);
  const as: ConstraintKind[] = [{ kind: "parallel", a: k.curve, b: axis }, { kind: "perpendicular", a: k.curve, b: axis }];
  for (const value of [theta, Math.PI - theta]) if (value > 0 && value < Math.PI) as.push({ kind: "angle", a: k.curve, b: axis, value }, { kind: "angle", a: k.curve, b: axis, value, flip: true });
  return as.find((kind) => holdsNow(m, { ...c, kind }, tolerance)) ?? null;
}

/** Upstream open_group: the group out of the sketch until it is closed again, its curves plain ones, its held constraints
 *  driving where they hold. */
export function openGroup(m: SketchModel, id: string): OpenGroup {
  const g = groupsOf(m).find((x) => x.id === id);
  if (!g) throw new RangeError(`unknown sketch group \`${id}\`${groupsOf(m).length ? `: the sketch has ${groupsOf(m).map((x) => x.id).join(", ")}` : ": the sketch has none"}`);
  const frame = frameOf(m, g);
  if (!frame) throw new RangeError(`group ${label(g)} has lost its axis`);
  const growth = frame.length / g.length, held = new Set(g.held);
  if (g.scale === "free" && Math.abs(growth - 1) > 1e-9) m.constraints = m.constraints.map((c) => (held.has(c.id) && isDimension(c.kind) && !isAngle(c.kind) ? scaledDimension(c, growth) : c));
  const reach = reachOf(m, g.curves, g.loose ?? [], g.axis), tolerance = toleranceOf(m);
  const driving = new Set(m.constraints.flatMap((c) => (!held.has(c.id) && inside(reach, c.kind) ? [c.id] : [])));
  const restored: string[] = [], converted: OpenGroup["converted"] = [], broken: OpenGroup["broken"] = [];
  m.constraints = m.constraints.flatMap((c) => {
    if (!held.has(c.id)) return [c];
    if (holdsNow(m, c, tolerance)) return restored.push(c.id), [c];
    const kind = onAxis(m, c, g.axis, tolerance);
    if (!kind) return broken.push({ id: c.id, kind: constraintName(c.kind) }), [];
    const now = { ...c, kind };
    converted.push({ id: c.id, was: constraintName(c.kind), now: constraintName(kind) });
    return [now];
  });
  const members = new Set(g.curves), others = m.curves.filter((c) => !members.has(c.id)), shared = new Set(others.flatMap(curvePoints));
  const at = groupsOf(m).indexOf(g);
  setGroups(m, groupsOf(m).filter((x) => x !== g));
  return { group: g, at, restored, converted, broken, driving, outside: { curves: new Set(others.map((c) => c.id)), points: new Set(m.points.flatMap((p) => (!reach.points.has(p.id) || shared.has(p.id) ? [p.id] : []))) } };
}

/** Upstream close_group: the group again, in the shape its curves have now about its axis, which did not move; curves and
 *  points drawn while it was open join it, and what lies wholly inside is held again. */
export function closeGroup(m: SketchModel, { group: g, at, driving, outside }: OpenGroup): { curves: string[]; added: string[]; removed: string[]; held: string[] } {
  const frame = frameOf(m, g);
  if (!frame) throw new RangeError(`group ${label(g)} has lost its axis`);
  const was = new Set(g.curves), there = new Set(m.curves.map((c) => c.id));
  const old = g.curves.filter((c) => there.has(c)), added = m.curves.flatMap((c) => (outside.curves.has(c.id) || was.has(c.id) ? [] : [c.id]));
  if (!old.length && !added.length) throw new RangeError(`that leaves group ${label(g)} without a curve: delete the group's curves with sketch.delete instead`);
  for (const id of added) {
    const why = memberRefusal(m, id);
    if (why) throw new RangeError(`${why}, so it can't be drawn inside group ${label(g)}`);
  }
  const { curves, loose: patterned, relations } = withPatterns(m, [...old, ...added]), of = new Set(curves);
  const spans = curves.find((c) => outside.curves.has(c));
  if (spans) throw new RangeError(`\`${spans}\` is outside group ${label(g)}, and a pattern would span both`);
  const on = new Set(m.curves.flatMap(curvePoints));
  // A point drawn on no curve joins too.
  const loose = [...new Set([...(g.loose ?? []).filter((p) => m.points.some((q) => q.id === p)), ...patterned, ...m.points.flatMap((p) => (outside.points.has(p.id) || on.has(p.id) ? [] : [p.id]))])].filter((p) => !on.has(p));
  const reach = reachOf(m, curves, loose, g.axis), ties = new Set(relations);
  const held = m.constraints.filter((k) => !k.driven && !driving.has(k.id) && (ties.has(k.id) || inside(reach, k.kind))).map((k) => k.id);
  const { loose: _was, ...kept } = g;
  setGroups(m, [...groupsOf(m).slice(0, at), {
    ...kept,
    curves,
    length: frame.length,
    points: [...reach.points].map((p): [string, Vec2] => [p, placeIn(frame, pointById(m, p).pos)]),
    radii: m.curves.flatMap((c): [string, number][] => (of.has(c.id) && (c.type === "circle" || c.type === "ellipse") ? [[c.id, c.r / frame.length]] : [])),
    held,
    ...(loose.length ? { loose } : {}),
  }, ...groupsOf(m).slice(at)]);
  return { curves, added, removed: g.curves.filter((c) => !there.has(c)), held };
}

function setGroups(m: SketchModel, groups: readonly SketchGroup[]): void {
  if (groups.length) m.groups = [...groups];
  else delete m.groups;
}

/** Drops from the groups what the sketch no longer has (upstream prune_groups): a group whose axis went is ungrouped, and one
 *  with no curve left goes with its axis. Run before every solve, as prunePatterns. */
export function pruneGroups(m: SketchModel): void {
  if (!m.groups?.length) return;
  const curves = new Map(m.curves.map((c) => [c.id, c])), points = new Map(m.points.map((p) => [p.id, p])), cons = new Map(m.constraints.map((c) => [c.id, c]));
  const kept: SketchGroup[] = [], loose: string[] = [], axes: SketchLine[] = [];
  for (const g of m.groups) {
    const frame = frameOf(m, g), line = axisOf(m, g);
    if (!frame || !line) {
      loose.push(...g.held);
      continue;
    }
    const left = g.curves.filter((c) => curves.has(c));
    if (!left.length) {
      axes.push(line);
      loose.push(...g.held);
      continue;
    }
    const own = new Set([...left.flatMap((c) => curvePoints(curves.get(c)!)), ...(g.loose ?? [])].filter((p) => points.has(p)));
    const known = new Set(g.points.map(([p]) => p)), held = g.held.filter((k) => cons.has(k));
    if (left.length === g.curves.length && held.length === g.held.length && own.size === known.size && [...own].every((p) => known.has(p))) {
      kept.push(g);
      continue;
    }
    // A closed group that lost members holds only what is still wholly inside it.
    const reach = reachOf(m, left, g.loose ?? [], g.axis), stays = (k: string) => TIES.has(cons.get(k)!.kind.kind) || inside(reach, cons.get(k)!.kind);
    loose.push(...held.filter((k) => !stays(k)));
    const members = new Set(left);
    kept.push({
      ...g,
      curves: left,
      points: [...g.points.filter(([p]) => own.has(p)), ...[...own].filter((p) => !known.has(p)).map((p): [string, Vec2] => [p, placeIn(frame, points.get(p)!.pos)])],
      radii: g.radii.filter(([c]) => members.has(c)),
      held: held.filter(stays),
    });
  }
  setGroups(m, kept);
  for (const line of axes) {
    m.curves = m.curves.filter((c) => c.id !== line.id);
    const used = new Set(m.curves.flatMap(curvePoints)), gone = new Set([line.start, line.end].filter((p) => p !== ORIGIN && !used.has(p)));
    m.points = m.points.filter((p) => !gone.has(p.id));
    m.constraints = m.constraints.filter((k) => {
      const r = constraintRefs(k.kind);
      return !r.curves.includes(line.id) && !r.points.some((p) => gone.has(p));
    });
  }
  if (loose.length) release(m, loose);
}

/** The groups as a request to the solver has them, without the ids of `out`. */
export function requestGroups(m: SketchModel): { axis: string; length?: number; points: [string, [number, number]][]; radii: [string, number][] }[] {
  return groupsOf(m).flatMap((g) => {
    const line = axisOf(m, g);
    if (!line) return [];
    return [{ axis: g.axis, ...(g.scale === "fixed" ? { length: g.length } : {}), points: g.points.filter(([p]) => p !== line.start && p !== line.end).map(([p, [u, v]]) => [p, [u, v]] as [string, [number, number]]), radii: g.radii.map(([c, r]) => [c, r] as [string, number]) }];
  });
}

/** How far each group's members are from the places it holds them at, in mm. */
export function groupMisses(m: SketchModel): Miss[] {
  return groupsOf(m).map((g) => {
    const frame = frameOf(m, g);
    if (!frame) return { id: g.id, kind: "group", error: NaN };
    const { o, d, length } = frame;
    const errors = [
      ...(g.scale === "fixed" ? [Math.abs(length - g.length)] : []),
      ...g.points.map(([p, [u, v]]) => dist(pointById(m, p).pos, [o[0] + u * d[0] - v * d[1], o[1] + u * d[1] + v * d[0]])),
      ...g.radii.map(([c, r]) => Math.abs(radiusOf(m, m.curves.find((x) => x.id === c)!) - r * length)),
    ];
    return { id: g.id, kind: "group", error: errors.reduce((a, b) => (a >= b ? a : b), 0) };
  });
}

/** `ids` with every curve of each group one of them belongs to or is a point of, and its axis (upstream with_groups): moved,
 *  they move as one. `groups`: those groups. */
export function withGroups(m: SketchModel, ids: readonly string[]): { ids: string[]; groups: SketchGroup[] } {
  const named = new Set(ids);
  const groups = groupsOf(m).filter((g) => named.has(g.axis) || g.curves.some((c) => named.has(c)) || g.points.some(([p]) => named.has(p)) || [...reachOf(m, [], [], g.axis).axis].some((p) => named.has(p)));
  for (const g of groups) for (const id of [...g.curves, ...(g.loose ?? []), g.axis]) named.add(id);
  return { ids: [...named], groups };
}

/** What an edit must leave alone of the groups it finds: read before it, checked after it (upstream GroupGuard and
 *  refuse_members). A member changes only with its whole group, and nothing may drive wholly inside one. Null without
 *  groups. `open`: the group the edit itself opens, which it may change. */
export function groupGuard(m: SketchModel, open?: string): ((after: SketchModel, deletes: boolean) => void) | null {
  if (!m.groups?.length) return null;
  const shape = (x: SketchModel, id: string) => {
    const c = x.curves.find((k) => k.id === id);
    if (!c) return null;
    const { construction: _c, ...rest } = c;
    return JSON.stringify("r" in rest ? { ...rest, r: 0 } : rest);
  };
  const were = groupsOf(m).filter((g) => g.id !== open).map((g) => ({ id: g.id, label: label(g), curves: g.curves.map((c) => [c, shape(m, c)] as const) }));
  const drove = new Set(m.constraints.flatMap((c) => (c.driven ? [] : [c.id])));
  return (after, deletes) => {
    for (const w of were) {
      if (!groupsOf(after).some((g) => g.id === w.id)) continue;
      const changed = w.curves.find(([c, was]) => {
        const now = shape(after, c);
        return now === null ? !deletes : now !== was;
      });
      if (changed) throw new RangeError(`\`${changed[0]}\` is part of group ${w.label}, which keeps its shape: edit it with sketch.group.open, or ungroup it first`);
    }
    for (const g of groupsOf(after)) {
      if (!were.some((w) => w.id === g.id)) continue;
      const reach = reachOf(after, g.curves, g.loose ?? [], g.axis), held = new Set(g.held);
      const locks = after.constraints.find((c) => !c.driven && !drove.has(c.id) && !held.has(c.id) && inside(reach, c.kind) && !(g.scale === "free" && isDimension(c.kind) && !isAngle(c.kind)));
      if (locks) throw new RangeError(`\`${locks.id}\` would lie wholly inside group ${label(g)}, which keeps its shape: constrain its axis \`${g.axis}\` to something outside it, edit it with sketch.group.open, or ungroup it first`);
    }
  };
}
