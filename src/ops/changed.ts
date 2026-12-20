// The change report on every mutation result (docs/plans/2026-11-21-agent-interface.md, stage 1, part 1c): what an
// entry changed, as a diff of the document before and after it. An edit that moves points the agent did not name, splits
// a region or breaks a later step answers `ok` like any other; the report says what moved, so the agent can decide.
// Computed once, in PilotCadOps.appendEntry, for every entry that lands; no command computes its own.

import type { Vec2 } from "../kernel/types.js";
import type { Entry } from "../log/document.js";
import { dist } from "../sketch/model.js";
import type { Replayer, ReplayState, SketchState, StepStatus } from "./replay.js";
import { constraintRows, type ConstraintRow } from "./rows.js";
import { isSketchDecision } from "./sketchops.js";
import { changedKeys } from "./metadata.js";
import type { RequirementStatus } from "./requirements.js";

/** A length that changed by more than this (mm) moved; an area by more than this (mm²) changed. */
export const MOVED_MM = 1e-6;
/** Rows one list of the report holds (its sketches, bodies and steps, and each list of a sketch row); the rest are
 *  counted. */
export const CHANGED_LIMIT = 20;

export interface SketchChange {
  readonly id: string;
  /** "created" or "removed": the sketch is on one side only, and the row has no other field. */
  readonly change: "created" | "changed" | "removed";
  /** Points in both, moved more than MOVED_MM, largest move first (rounded to MOVED_MM), then by id. */
  readonly moved?: { point: string; from: Vec2; to: Vec2 }[];
  readonly moved_omitted?: number;
  /** Circles and ellipses in both whose radius (an ellipse's minor radius; its major one moves a point) changed more
   *  than MOVED_MM, ordered as `moved`. */
  readonly resized?: { curve: string; from: number; to: number }[];
  readonly resized_omitted?: number;
  /** Ids in the sketch before and gone after, in the sketch's order; each list at most CHANGED_LIMIT. */
  readonly deleted?: { points: string[]; curves: string[]; constraints: string[] };
  /** How many deleted ids the three lists leave out, together. */
  readonly deleted_omitted?: number;
  /** Constraints this entry created that its params did not ask for (ties to points it landed on, what a line
   *  inferred): only on an op entry whose recorded decision lists them as incidental. */
  readonly inferred?: ConstraintRow[];
  /** When they differ; null where the sketch does not solve (as sketch.inspect and sketch.solve report it). */
  readonly dof?: { before: number | null; after: number | null };
  /** When the count differs, or the total area by more than MOVED_MM. */
  readonly profiles?: { before: number; after: number; area_before: number; area_after: number };
}

export interface BodyChange {
  readonly name: string;
  readonly change: "created" | "changed" | "removed";
  /** Null on a side where the body is a surface body (it encloses no volume). */
  readonly volume_mm3: { before?: number | null; after?: number | null };
  readonly faces: { before?: number; after?: number };
  readonly edges: { before?: number; after?: number };
}

export interface StepChange {
  readonly step: string;
  readonly command: string;
  readonly before: StepStatus;
  readonly after: StepStatus;
  readonly error?: string;
}

export interface Changed {
  /** Sketches whose content differs between the document before and after this entry; at most CHANGED_LIMIT, the rest
   *  counted in `sketches_omitted`. */
  readonly sketches?: SketchChange[];
  readonly sketches_omitted?: number;
  /** Bodies created, removed, or rebuilt as another shape, in bodyChanges' order; at most CHANGED_LIMIT, the rest
   *  counted (and not measured) in `bodies_omitted`. */
  readonly bodies?: BodyChange[];
  readonly bodies_omitted?: number;
  /** Steps in the state before and after, other than this entry's own, whose status differs (stepChanges), in path
   *  order; at most CHANGED_LIMIT, the rest counted in `steps_omitted`. */
  readonly steps?: StepChange[];
  readonly steps_omitted?: number;
  /** An extension step's amend: which of its values changed, each a JSON Pointer below the values with what it was and
   *  is (the steps it generated are reported through the fields above). At most 100. */
  readonly values?: readonly { readonly path: string; readonly from?: unknown; readonly to?: unknown }[];
  /** The design properties whose values differ (metadata.ts), by key, sorted: what a document.metadata.set or .remove
   *  changed (upstream's `changed` and `removed`), and what an undo, a redo or a retract of one changes back. */
  readonly metadata?: readonly string[];
  /** The components whose part properties or free properties differ (partprops.ts), by component id, each with the keys
   *  that differ (`properties.<name>` for a free one), sorted: what a component.metadata.set changed, and what an undo, a
   *  redo or a retract of one changes back. A component made or deleted is not listed. At most CHANGED_LIMIT components,
   *  the rest counted in `part_properties_omitted`. */
  readonly part_properties?: Readonly<Record<string, readonly string[]>>;
  readonly part_properties_omitted?: number;
  /** Requirements whose status differs (requirements.ts): new, gone, or moved between pass, fail, conflict, unknown and
   *  inert, in the order made; at most CHANGED_LIMIT, the rest counted in `requirements_omitted`. */
  readonly requirements?: readonly RequirementChange[];
  readonly requirements_omitted?: number;
}

export interface RequirementChange {
  readonly step: string;
  /** Absent: the requirement is new (or back, after an undo); `after` absent: it is gone (retracted or undone). */
  readonly before?: RequirementStatus;
  readonly after?: RequirementStatus;
}

/** The requirements whose status differs between two states. */
export function requirementChanges(before: Pick<ReplayState, "requirements">, after: Pick<ReplayState, "requirements">): RequirementChange[] {
  const was = new Map(before.requirements.map((v) => [v.step, v.status]));
  const out: RequirementChange[] = [];
  for (const v of after.requirements) {
    const b = was.get(v.step);
    if (b !== v.status) out.push({ step: v.step, ...(b ? { before: b } : {}), after: v.status });
    was.delete(v.step);
  }
  for (const [step, b] of was) out.push({ step, before: b });
  return out;
}

/** The entry's own step: an op's step, or the target of an amend or a retract (sketch.cancel's too). Undo, redo and a
 *  resolution have none. */
export function ownStep(entry: Entry): string | null {
  return entry.kind === "op" || entry.kind === "amend" || entry.kind === "retract" || entry.kind === "requirement" ? entry.stepId : null;
}

/** The bodies an entry created, removed or rebuilt as another shape (a body whose handle differs), in the order of the
 *  bodies after it, then those removed. The one rule: an OpResult's created_bodies, changed_bodies and removed_bodies
 *  and its change report's bodies both come from it. */
export function bodyChanges(before: Pick<ReplayState, "bodies">, after: Pick<ReplayState, "bodies">): Map<string, "created" | "changed" | "removed"> {
  const out = new Map<string, "created" | "changed" | "removed">();
  for (const name of new Set([...after.bodies.keys(), ...before.bodies.keys()])) {
    const b = before.bodies.get(name), a = after.bodies.get(name);
    if (b && a && b.body === a.body) continue;
    out.set(name, !b ? "created" : !a ? "removed" : "changed");
  }
  return out;
}

/** The steps in `before` and `after`, other than `entry`'s own, whose status differs, in the order of `after`'s path. A
 *  step on one side only is not listed. The change report cuts this list; the steps_broke notice counts all of it. */
export function stepChanges(before: Pick<ReplayState, "steps">, after: Pick<ReplayState, "steps">, entry: Entry): StepChange[] {
  const own = ownStep(entry);
  const was = new Map(before.steps.map((s) => [s.stepId, s]));
  const steps: StepChange[] = [];
  for (const s of after.steps) {
    const b = was.get(s.stepId);
    if (!b || s.stepId === own || b.status === s.status) continue;
    steps.push({ step: s.stepId, command: s.command, before: b.status, after: s.status, ...(s.error ? { error: s.error } : {}) });
  }
  return steps;
}

/** What `entry` changed between the replay states `before` and `after`. */
export function diffStates(before: ReplayState, after: ReplayState, entry: Entry, replayer: Pick<Replayer, "profiles" | "measure">): Changed {
  const sketches: SketchChange[] = [];
  for (const [id, a] of after.sketches) {
    const b = before.sketches.get(id);
    if (!b) sketches.push({ id, change: "created" });
    else if (b.hash !== a.hash) {
      const row = sketchChange(b, a, entry, replayer);
      if (Object.keys(row).length > 2) sketches.push(row); // a finish changes the hash and nothing listed here
    }
  }
  for (const id of before.sketches.keys()) if (!after.sketches.has(id)) sketches.push({ id, change: "removed" });

  const bodies: BodyChange[] = [];
  const measured = (body: { body: unknown } | undefined) => (body ? replayer.measure(body.body as never) : undefined);
  const side = (m: ReturnType<typeof measured>, key: "volume_mm3" | "faces" | "edges", when: "before" | "after") => (m ? { [when]: m[key] } : {});
  // Only the bodies listed are measured: an early edit in a long chain rebuilds every body after it.
  const changedBodies = [...bodyChanges(before, after)];
  for (const [name, change] of changedBodies.slice(0, CHANGED_LIMIT)) {
    const mb = measured(before.bodies.get(name)), ma = measured(after.bodies.get(name));
    bodies.push({
      name,
      change,
      volume_mm3: { ...side(mb, "volume_mm3", "before"), ...side(ma, "volume_mm3", "after") },
      faces: { ...side(mb, "faces", "before"), ...side(ma, "faces", "after") },
      edges: { ...side(mb, "edges", "before"), ...side(ma, "edges", "after") },
    });
  }

  const steps = stepChanges(before, after, entry);
  const metadata = changedKeys(before.metadata, after.metadata);
  // A component's id is a step id the log may hold as `__proto__`: a record without a prototype keeps every one.
  const part_properties: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  let partPropertiesChanged = 0;
  for (const [id, a] of after.components) {
    const b = before.components.get(id);
    if (!b) continue;
    const keys = [...changedKeys(b.metadata, a.metadata), ...changedKeys(b.properties, a.properties).map((k) => `properties.${k}`)];
    if (keys.length && ++partPropertiesChanged <= CHANGED_LIMIT) part_properties[id] = keys.sort();
  }
  const requirements = requirementChanges(before, after);
  const omitted = (key: string, n: number) => (n > CHANGED_LIMIT ? { [key]: n - CHANGED_LIMIT } : {});
  return {
    ...(sketches.length ? { sketches: sketches.slice(0, CHANGED_LIMIT), ...omitted("sketches_omitted", sketches.length) } : {}),
    ...(bodies.length ? { bodies, ...omitted("bodies_omitted", changedBodies.length) } : {}),
    ...(steps.length ? { steps: steps.slice(0, CHANGED_LIMIT), ...omitted("steps_omitted", steps.length) } : {}),
    ...(metadata.length ? { metadata } : {}),
    ...(partPropertiesChanged ? { part_properties, ...omitted("part_properties_omitted", partPropertiesChanged) } : {}),
    ...(requirements.length ? { requirements: requirements.slice(0, CHANGED_LIMIT), ...omitted("requirements_omitted", requirements.length) } : {}),
  };
}

function sketchChange(b: Readonly<SketchState>, a: Readonly<SketchState>, entry: Entry, replayer: Pick<Replayer, "profiles">): SketchChange & { -readonly [K in keyof SketchChange]: SketchChange[K] } {
  const row: { -readonly [K in keyof SketchChange]: SketchChange[K] } = { id: a.stepId, change: "changed" };
  const was = new Map(b.model.points.map((p) => [p.id, p.pos]));
  const moved = a.model.points.flatMap((p) => {
    const from = was.get(p.id);
    const d = from ? dist(from, p.pos) : 0;
    return from && d > MOVED_MM ? [{ point: p.id, from: [from[0], from[1]] as Vec2, to: [p.pos[0], p.pos[1]] as Vec2, d }] : [];
  });
  const [m, mOmitted] = largestFirst(moved, (x) => x.point);
  if (m.length) {
    row.moved = m.map(({ point, from, to }) => ({ point, from, to }));
    if (mOmitted) row.moved_omitted = mOmitted;
  }
  // A radius is a scalar no point carries, so a circle's or an ellipse's (minor) radius shows here or nowhere.
  const radii = new Map(b.model.curves.flatMap((c) => (c.type === "circle" || c.type === "ellipse" ? [[c.id, c.r] as const] : [])));
  const resized = a.model.curves.flatMap((c) => {
    const from = c.type === "circle" || c.type === "ellipse" ? radii.get(c.id) : undefined;
    return (c.type === "circle" || c.type === "ellipse") && from !== undefined && Math.abs(from - c.r) > MOVED_MM ? [{ curve: c.id, from, to: c.r, d: Math.abs(from - c.r) }] : [];
  });
  const [r, rOmitted] = largestFirst(resized, (x) => x.curve);
  if (r.length) {
    row.resized = r.map(({ curve, from, to }) => ({ curve, from, to }));
    if (rOmitted) row.resized_omitted = rOmitted;
  }
  const gone = <T extends { id: string }>(xs: readonly T[], ys: readonly T[]) => {
    const now = new Set(ys.map((y) => y.id));
    return xs.filter((x) => !now.has(x.id)).map((x) => x.id);
  };
  const all = { points: gone(b.model.points, a.model.points), curves: gone(b.model.curves, a.model.curves), constraints: gone(b.model.constraints, a.model.constraints) };
  if (all.points.length || all.curves.length || all.constraints.length) {
    row.deleted = { points: all.points.slice(0, CHANGED_LIMIT), curves: all.curves.slice(0, CHANGED_LIMIT), constraints: all.constraints.slice(0, CHANGED_LIMIT) };
    const omitted = [all.points, all.curves, all.constraints].reduce((n, xs) => n + Math.max(0, xs.length - CHANGED_LIMIT), 0);
    if (omitted) row.deleted_omitted = omitted;
  }
  const decision = entry.kind === "op" && entry.params["sketch"] === a.stepId ? entry.decided?.["sketch"] : undefined;
  if (isSketchDecision(decision) && decision.incidental?.length) {
    const inferred = constraintRows(a.model.constraints, decision.incidental, a.report.redundant, CHANGED_LIMIT);
    if (inferred.length) row.inferred = inferred;
  }
  const dofOf = (r: SketchState["report"]) => (r.status === "ok" && r.dof >= 0 ? r.dof : null);
  if (dofOf(b.report) !== dofOf(a.report)) row.dof = { before: dofOf(b.report), after: dofOf(a.report) };
  const pb = replayer.profiles(b).profiles, pa = replayer.profiles(a).profiles;
  const area = (ps: typeof pa) => ps.reduce((s, p) => s + p.area, 0);
  const [ab, aa] = [area(pb), area(pa)];
  if (pb.length !== pa.length || Math.abs(ab - aa) > MOVED_MM) row.profiles = { before: pb.length, after: pa.length, area_before: ab, area_after: aa };
  return row;
}

/** The first CHANGED_LIMIT rows by `d` rounded to MOVED_MM, largest first, then by key as strings compare; and how many
 *  were left out. */
function largestFirst<T extends { d: number }>(rows: T[], key: (r: T) => string): [T[], number] {
  const round = (d: number) => Math.round(d / MOVED_MM);
  rows.sort((x, y) => round(y.d) - round(x.d) || (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
  return [rows.slice(0, CHANGED_LIMIT), Math.max(0, rows.length - CHANGED_LIMIT)];
}
