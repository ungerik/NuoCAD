// sketch.group.open: the contents of a group edited in place, as one step. The group opens, its curves are edited one call
// after another while everything else is held where it is, and it closes on the shape they then have.
//
// Adapted from solidcraft crates/sketch/src/group.rs (open_group, close_group) and crates/engine/src/cmd/sketch_group.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). Upstream's group
// stays open until another command closes it; here no state is left between steps, so the edits come with the call, and a
// replay runs them again on the group as it then stands. Upstream drops held constraints a turn broke; here that is asked for.

import { closeGroup, openGroup, type OpenGroup } from "../sketch/groups.js";
import { constraintName, constraintRefs, curvePoints, dist, isDimension, mergePoints, pointById, radiusOf, type Created, type SketchModel } from "../sketch/model.js";
import type { Solve, SolveReport } from "../sketch/solver.js";
import type { SketchEdit, SketchEditCommand } from "./sketchops.js";
import { substituteRefs } from "./refs.js";

/** Most edits one call makes in a group. */
export const MAX_GROUP_EDITS = 100;

/** The edits a group's contents take: those that draw, change and hold planar curves of the sketch by what they name. An
 *  offset's copies can't be members, and what reads the model or works on the whole sketch has no place inside a group. */
export const GROUP_EDITS = [
  "sketch.line", "sketch.line.midpoint", "sketch.point",
  "sketch.rectangle.two_point", "sketch.rectangle.center", "sketch.rectangle.three_point", "sketch.rectangle.rounded", "sketch.rectangle.edge_center",
  "sketch.circle.center", "sketch.circle.two_point", "sketch.circle.three_point", "sketch.circle.tangent",
  "sketch.arc.three_point", "sketch.arc.center_point", "sketch.arc.tangent",
  "sketch.polygon.inscribed", "sketch.polygon.circumscribed", "sketch.polygon.edge",
  "sketch.ellipse", "sketch.conic", "sketch.blend_curve",
  "sketch.slot.center_to_center", "sketch.slot.overall", "sketch.slot.center_point", "sketch.slot.arc",
  "sketch.spline.fit_point", "sketch.spline.control_point", "sketch.spline.fit_tolerance", "sketch.spline.reverse", "sketch.spline.handles", "sketch.spline.edit",
  "sketch.constraint.horizontal_vertical", "sketch.constraint.coincident", "sketch.constraint.tangent", "sketch.constraint.equal",
  "sketch.constraint.parallel", "sketch.constraint.perpendicular", "sketch.constraint.concentric", "sketch.constraint.collinear",
  "sketch.constraint.curvature", "sketch.constraint.midpoint", "sketch.constraint.symmetry", "sketch.constraint.polygon",
  "sketch.dimension", "sketch.toggle_driven", "sketch.toggle_diameter", "sketch.dimension_tolerance",
  "sketch.construction", "sketch.line_type", "sketch.delete", "sketch.trim", "sketch.break", "sketch.extend", "sketch.fillet",
  "sketch.chamfer.equal_distance", "sketch.chamfer.two_distance", "sketch.chamfer.distance_angle",
  "sketch.merge_lines", "sketch.detach_point", "sketch.move_points", "sketch.move", "sketch.mirror", "sketch.transform",
  "sketch.pattern.rectangular", "sketch.pattern.circular",
] as const satisfies readonly SketchEditCommand[];
export type GroupEditCommand = (typeof GROUP_EDITS)[number];

/** The edits that turn something over when their call does not say what it is to be: within a group it has to. */
export const SAYS_WHICH: Readonly<Record<string, string>> = { "sketch.construction": "value", "sketch.toggle_driven": "driven" };

export interface GroupEditCall { readonly command: GroupEditCommand; readonly params: Readonly<Record<string, unknown>> }

/** What the group's edits ask of the operations layer (sketchops.ts). */
export interface GroupEditor {
  readonly solve: Solve;
  readonly apply: (command: SketchEditCommand, params: Record<string, unknown>, m: SketchModel, solve: Solve) => SketchEdit;
  readonly settle: (m: SketchModel, edit: SketchEdit, solve: Solve) => SolveReport;
  /** Why an edit that solved, or did not, can't stay; null where it can. */
  readonly refusal: (before: SketchModel, after: SketchModel, edit: SketchEdit, report: SolveReport, solve: Solve) => string | null;
}

/** What one edit did, as its own step would answer. */
export interface GroupEditRow { readonly index: number; readonly command: string; readonly created: Created; readonly constraint?: string; readonly dof: number; readonly answer?: Readonly<Record<string, unknown>> }

export interface GroupEdited {
  readonly group: string;
  readonly axis: string;
  readonly edits: readonly GroupEditRow[];
  readonly curves: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly held: readonly string[];
  readonly converted: OpenGroup["converted"];
  readonly dropped: readonly { readonly id: string; readonly kind: string }[];
  /** The degrees of freedom left inside, with everything else held. */
  readonly free: number;
  readonly moved: { readonly mm: number; readonly entity?: string };
}

/** Everything outside the open group as it stands, and why an edit may not leave it otherwise. */
function keeper(m: SketchModel, open: OpenGroup, stays: (m: SketchModel, point: string) => string) {
  const own = new Set([...open.restored, ...open.converted.map((c) => c.id)]);
  const curves = new Map(m.curves.flatMap((c) => (open.outside.curves.has(c.id) ? [[c.id, JSON.stringify("r" in c ? { ...c, r: 0 } : c)] as const] : [])));
  const radii = new Map(m.curves.flatMap((c) => (open.outside.curves.has(c.id) && "r" in c ? [[c.id, c.r] as const] : [])));
  const points = new Map(m.points.flatMap((p) => (open.outside.points.has(p.id) ? [[p.id, p.pos] as const] : [])));
  const ties = new Map(m.constraints.flatMap((c) => (own.has(c.id) ? [] : [[c.id, JSON.stringify(c)] as const])));
  const label = open.group.name ?? open.group.id;
  /** `named`: the entities the edit itself names, as a delete may take a constraint by its id. */
  return (now: SketchModel, named: ReadonlySet<string>): string | null => {
    const at = new Map(now.points.map((p) => [p.id, p.pos])), is = new Map(now.curves.map((c) => [c.id, c])), left = new Map(now.constraints.map((c) => [c.id, c]));
    for (const [id, was] of curves) {
      const c = is.get(id);
      if (!c) return `\`${id}\` is outside group ${label} and would go: edit it in a step of its own`;
      if (JSON.stringify("r" in c ? { ...c, r: 0 } : c) !== was || ("r" in c && Math.abs(c.r - radii.get(id)!) > 1e-9)) return `\`${id}\` is outside group ${label} and would change: edit it in a step of its own`;
    }
    for (const [id, was] of points) {
      const p = at.get(id);
      if (!p) return `\`${id}\` is outside group ${label} and would go: what is outside stays as it is`;
      if (dist(p, was) > 1e-7) return stays(now, id);
    }
    for (const [id, was] of ties) {
      const c = left.get(id);
      if (c ? JSON.stringify(c) === was : named.has(id)) continue;
      const was_ = JSON.parse(was) as SketchModel["constraints"][number], r = constraintRefs(was_.kind);
      return `\`${id}\` (${constraintName(was_.kind)}) ties ${[...r.points, ...r.curves].join(" and ")} and would be ${c ? "changed" : "lost"}: what ties the group to the rest of the sketch is kept unless an edit deletes it by its id`;
    }
    return null;
  };
}

/** The ids an edit names: every string in its params. */
function namedIn(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => namedIn(x, out));
  else if (v !== null && typeof v === "object") Object.values(v).forEach((x) => namedIn(x, out));
  return out;
}

/** Runs `edits` in group `id`. Throws a RangeError that names the edit in the way; the caller restores the sketch then. */
export function editGroup(m: SketchModel, id: string, edits: readonly GroupEditCall[], broken: "refuse" | "drop", by: GroupEditor): GroupEdited {
  const start = structuredClone(m), open = openGroup(m, id), label = open.group.name ?? id;
  if (open.broken.length && broken !== "drop") throw new RangeError(`group ${label} was turned or scaled since it was made, and ${open.broken.map((b) => `\`${b.id}\` (${b.kind})`).join(", ")} no longer ${open.broken.length === 1 ? "holds" : "hold"} inside it: send broken: "drop" to go on without ${open.broken.length === 1 ? "it" : "them"}`);
  const hold = { hold: [...open.outside.points], holdRadii: m.curves.flatMap((c) => (open.outside.curves.has(c.id) && "r" in c ? [c.id] : [])) };
  /** Solves with everything outside held where it is, beside what an edit holds for a try. */
  const held: Solve = (x, o) => {
    const there = new Set(x.points.map((p) => p.id)), rest = { ...o };
    delete rest.solved;
    return by.solve(x, { ...rest, hold: [...new Set([...hold.hold.filter((p) => there.has(p)), ...(o?.hold ?? [])])], holdRadii: [...new Set([...hold.holdRadii.filter((c) => x.curves.some((k) => k.id === c)), ...(o?.holdRadii ?? [])])] });
  };
  let report = held(m);
  if (report.status !== "ok") throw new RangeError(`the sketch does not solve with what is outside group ${label} held where it is: ${report.reason ?? `${report.conflicting.join(", ") || "its constraints"} conflict`}`);
  const stays = (x: SketchModel, p: string) => `\`${p}\` ${x.curves.some((c) => !open.outside.curves.has(c.id) && curvePoints(c).includes(p)) ? `is shared with ${x.curves.filter((c) => open.outside.curves.has(c.id) && curvePoints(c).includes(p)).map((c) => `\`${c.id}\``).join(" and ")}, which is` : "is"} outside group ${label}: what is outside stays where it is`;
  const keeps = keeper(m, open, stays), rows: GroupEditRow[] = [], results: Record<string, unknown>[] = [], dropped = [...open.broken];
  edits.forEach((e, index) => {
    const no = (why: string) => new RangeError(`edits[${index}] (${e.command}): ${why}`);
    let params: Record<string, unknown>;
    try {
      params = substituteRefs(e.params, results) as Record<string, unknown>;
    } catch (x) {
      throw no(x instanceof Error ? x.message : String(x));
    }
    const before = structuredClone(m), dof = report.dof;
    const run = (p: Record<string, unknown>): { edit: SketchEdit; why: string | null } => {
      try {
        const edit = by.apply(e.command, p, m, held);
        report = by.settle(m, edit, held);
        return { edit, why: by.refusal(before, m, edit, report, held) };
      } catch (x) {
        if (x instanceof RangeError) throw no(x.message);
        throw x;
      }
    };
    let { edit, why } = run(params);
    const added = edit.constraint === undefined ? undefined : m.constraints.find((c) => c.id === edit.constraint);
    if (!why && added && !added.driven && report.dof >= dof && (isDimension(added.kind) || params["if_redundant"] === "refuse")) {
      if (isDimension(added.kind) && params["if_redundant"] === "driven") {
        back(m, before);
        const { value: _v, if_redundant: _r, ...rest } = params;
        ({ edit, why } = run({ ...rest, driven: true }));
      } else why = isDimension(added.kind) ? "that dimension is already determined by other constraints: add it with driven: true to show it" : "it is already determined by other constraints";
    }
    if (why) throw no(why);
    // Two ends made one where both are the group's; a point outside stays its own, held on by the constraint.
    const pair = edit.mergeAfterSolve;
    if (pair && report.dof < dof && !open.outside.points.has(pair.survive) && !open.outside.points.has(pair.remove)) mergePoints(m, pair.survive, pair.remove);
    const answer = edit.reply?.(m), stuck = e.command === "sketch.move_points" && (answer?.["moved"] as { point: string | null; reached: boolean }[]).find((x) => !x.reached && x.point !== null && open.outside.points.has(x.point));
    const wrong = stuck ? stays(before, stuck.point!) : keeps(m, namedIn(params));
    if (wrong) throw no(wrong);
    const there = new Set([...m.points, ...m.curves, ...m.constraints].map((x) => x.id)), now = (ids: readonly string[]) => ids.filter((x) => there.has(x));
    dropped.push(...before.constraints.flatMap((c) => (there.has(c.id) || edit.mergeAfterSolve ? [] : [{ id: c.id, kind: constraintName(c.kind) }])));
    const created: Created = { points: now(edit.created.points), curves: now(edit.created.curves), constraints: now(edit.created.constraints), dimensions: now(edit.created.dimensions) };
    const row: GroupEditRow = { index, command: e.command, created, ...(edit.constraint !== undefined && there.has(edit.constraint) ? { constraint: edit.constraint } : {}), dof: report.dof, ...(answer ? { answer } : {}) };
    rows.push(row);
    results.push({ ...answer, ...row });
  });
  const closed = closeGroup(m, open);
  return { group: id, axis: open.group.axis, edits: rows, ...closed, converted: open.converted, dropped, free: report.dof, moved: farthestOf(start, m, open.group.curves) };
}

/** The farthest a point or a radius of the group's own curves went. */
function farthestOf(before: SketchModel, after: SketchModel, curves: readonly string[]): GroupEdited["moved"] {
  const own = new Set(curves), at = new Map(after.points.map((p) => [p.id, p.pos])), is = new Map(after.curves.map((c) => [c.id, c]));
  let mm = 0, entity: string | undefined;
  const take = (d: number, id: string) => { if (d > mm) [mm, entity] = [d, id]; };
  for (const c of before.curves) {
    if (!own.has(c.id)) continue;
    for (const p of curvePoints(c)) { const q = at.get(p); if (q) take(dist(pointById(before, p).pos, q), p); }
    const now = is.get(c.id);
    if (now && "r" in c && "r" in now) take(Math.abs(radiusOf(after, now) - radiusOf(before, c)), c.id);
  }
  return mm < 1e-9 ? { mm: 0 } : { mm, entity: entity! };
}

/** The sketch as it was. */
function back(m: SketchModel, was: SketchModel): void {
  for (const key of Object.keys(m) as (keyof SketchModel)[]) if (!(key in was)) delete m[key];
  Object.assign(m, structuredClone(was));
}
