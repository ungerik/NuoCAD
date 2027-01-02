// What a change does to a design, for an agent to read before the change lands (edit.try) or with its result
// (timeline.delete, file.revert_saved): the bodies with their measures before and after, the features it breaks, mends or
// takes out, the references it leaves open, the requirements it moves and the sketches whose freedom it changes. Worked
// out from two states alone, so it says the same of a trial and of the change that lands.

import type { Folded } from "../../log/document.js";
import type { Measures } from "../../kernel/types.js";
import { withContext } from "./host.js";
import { worldOf, type Scene } from "../entities.js";
import { jointScene, jointsNow, statusOf } from "../joints/model.js";
import { badParams, type ErrorBase } from "../errors.js";
import { bodyChanges, requirementChanges } from "../changed.js";
import type { Replayer, ReplayState } from "../replay.js";
import { array, integer, nullable, number, object, oneOf, optional, point3, string, type Infer } from "../schema.js";
import { featuresOf, groupOf, newlyBroken } from "../timeline.js";

/** Rows one list holds; the rest are counted. */
export const IMPACT_LIMIT = 50;

export const measuresShape = object({
  volume_mm3: nullable(number("null: a surface body, which encloses none")),
  area_mm2: number(),
  center_of_mass: nullable(point3(), "null for a surface body"),
  bbox: object({ min: point3(), max: point3() }, "its box, in its component's coordinates"),
  faces: integer(),
  edges: integer(),
});
export const brokenFeature = object({ feature: string("its step id"), name: string("its name in the timeline"), error: string("why it is not built") });
export const namedFeature = object({ feature: string("its step id"), name: string("its name in the timeline") });
const omitted = (of: string) => optional(integer(`how many more ${of} there are than listed`));

export const impactShape = object({
  bodies: array(object({
    body: string("its name; after the change where that has it, else before"),
    maker: string("the step that made it: its identity, which a rename keeps"),
    component: string("the component it is in, by id"),
    change: oneOf(["created", "changed", "removed"]),
    before: nullable(measuresShape, "null: it was not there"),
    after: nullable(measuresShape, "null: it is gone"),
  }), {}, "the bodies created, removed, or built as another shape"),
  bodies_omitted: omitted("bodies"),
  bodies_unchanged: integer("how many bodies stay as they are"),
  features: object({
    added: array(namedFeature),
    removed: array(namedFeature, {}, "features that are in the design before and not after"),
    breaking: array(brokenFeature, {}, "features that work before and fail after"),
    mended: array(namedFeature, {}, "features that fail before and work after"),
    other_steps_breaking: array(object({ step: string(), command: string(), error: string() }), {}, "steps that are no feature (a look, a placement, a canvas) and fail only after"),
  }),
  conflicts: object({
    opened: array(object({ conflict_key: string("what resolve takes"), step: string("the step whose reference is lost"), reference: string("what it named"), candidates: array(string(), {}, "the names that step offers now") })),
    ended: array(string(), {}, "conflict keys that no longer stand"),
  }),
  requirements: array(object({ step: string(), before: optional(string("absent: it is new")), after: optional(string("absent: it is gone")) }), {}, "the requirements whose verdict changes"),
  sketches: array(object({
    sketch: string("its step id"),
    change: oneOf(["created", "changed", "removed"]),
    free_before: nullable(integer(), "its degrees of freedom; null where it was not there or does not solve"),
    free_after: nullable(integer()),
    points_moved: integer("how many of its points stand elsewhere"),
    largest_move_mm: number("how far the one that moves most goes, in the sketch's plane"),
  }), {}, "the sketches that change"),
  sketches_omitted: omitted("sketches"),
  placements: array(object({ occurrence: string("the placement's id"), component: string(), change: oneOf(["created", "moved", "removed"]), moved_mm: optional(number("how far its origin goes, within what it is placed in")) }), {}, "the placements that change"),
  placements_omitted: omitted("placements"),
  joints: array(object({
    joint: string("its id"),
    name: string(),
    before: optional(oneOf(["holds", "open", "broken", "rolled_back"], "absent: it is new")),
    after: optional(oneOf(["holds", "open", "broken", "rolled_back"], "absent: it is deleted")),
    why: optional(string("where it does not hold after")),
  }), {}, "the joints that are new or deleted, and those whose parts the change moves apart or together. A change leaves an open joint open until joint.solve closes it"),
});
export type Impact = Infer<typeof impactShape>;

export const measuresOf = (m: Measures): Infer<typeof measuresShape> => ({
  volume_mm3: m.volume_mm3,
  area_mm2: m.area_mm2,
  center_of_mass: m.center_of_mass && [...m.center_of_mass] as [number, number, number],
  bbox: { min: [...m.bbox.min] as [number, number, number], max: [...m.bbox.max] as [number, number, number] },
  faces: m.faces,
  edges: m.edges,
});

export interface Side {
  readonly state: ReplayState;
  readonly folded: Folded;
}

const failing = (status: string | undefined) => status !== undefined && status !== "ok" && status !== "retracted";
const freeOf = (s: ReplayState["sketches"] extends ReadonlyMap<string, infer V> ? V | undefined : never): number | null => (s && s.report.solver !== "error" && s.report.dof >= 0 ? s.report.dof : null);

/** What changes from `before` to `after`. */
export function impactOf(before: Side, after: Side, replayer: Scene["replayer"]): Impact {
  const measure: Replayer["measure"] = (body) => replayer.measure(body);
  // By maker, so that a rename alone reads as no removal and no creation.
  const makers = new Map([...before.state.bodies].map(([name, b]) => [b.maker, name]));
  const rows: Impact["bodies"] = [], changes = bodyChanges(before.state, after.state);
  const taken = new Set<string>();
  for (const [name, b] of after.state.bodies) {
    const was = makers.get(b.maker), old = was === undefined ? undefined : before.state.bodies.get(was);
    taken.add(b.maker);
    if (old && old.body === b.body) continue;
    rows.push({ body: name, maker: b.maker, component: b.component, change: old ? "changed" : "created", before: null, after: null });
  }
  for (const [name] of changes) {
    const b = before.state.bodies.get(name);
    if (b && !taken.has(b.maker)) rows.push({ body: name, maker: b.maker, component: b.component, change: "removed", before: null, after: null });
  }
  const bodies = rows.slice(0, IMPACT_LIMIT).map((r) => {
    const old = makers.get(r.maker), was = old === undefined ? undefined : before.state.bodies.get(old), is = r.change === "removed" ? undefined : after.state.bodies.get(r.body);
    return { ...r, before: was ? measuresOf(measure(was.body)) : null, after: is ? measuresOf(measure(is.body)) : null };
  });

  const had = featuresOf(before.state, before.folded), has = featuresOf(after.state, after.folded);
  const hadIds = new Set(had.map((f) => f.id)), hasIds = new Set(has.map((f) => f.id));
  const named = (f: { id: string; name: string }) => ({ feature: f.id, name: f.name });
  const breaking = newlyBroken(has.filter((f) => hadIds.has(f.id)), after.folded, before.state, after.state).map((b) => ({ ...b }));
  const added = has.filter((f) => !hadIds.has(f.id));
  // A feature that is new and fails is breaking too: nothing else would say so.
  for (const f of newlyBroken(added, after.folded, before.state, after.state)) breaking.push({ ...f });
  const was = new Map(before.state.steps.map((s) => [s.stepId, s.status])), is = new Map(after.state.steps.map((s) => [s.stepId, s]));
  const worst = (folded: Folded, id: string, status: (step: string) => string | undefined) => [...groupOf(folded, id)].some((s) => failing(status(s)));
  const mended = had.filter((f) => hasIds.has(f.id) && worst(before.folded, f.id, (s) => was.get(s)) && !worst(after.folded, f.id, (s) => is.get(s)?.status));
  const inFeature = new Set(has.flatMap((f) => [...groupOf(after.folded, f.id)]));
  const others = after.state.steps.filter((s) => !inFeature.has(s.stepId) && failing(s.status) && !failing(was.get(s.stepId)));

  const open = new Set(before.state.conflicts.map((c) => c.conflictKey)), still = new Set(after.state.conflicts.map((c) => c.conflictKey));
  const sketches = sketchRows(before.state, after.state);
  const placements = placementRows(before.state, after.state);
  const over = <T>(list: readonly T[]) => (list.length > IMPACT_LIMIT ? list.length - IMPACT_LIMIT : undefined);
  const more = (key: string, n: number | undefined) => (n === undefined ? {} : { [key]: n });
  return {
    bodies,
    ...more("bodies_omitted", over(rows)),
    bodies_unchanged: [...after.state.bodies.values()].filter((b) => before.state.bodies.get(makers.get(b.maker) ?? "")?.body === b.body).length,
    features: {
      added: added.map(named),
      removed: had.filter((f) => !hasIds.has(f.id)).map(named),
      breaking,
      mended: mended.map(named),
      other_steps_breaking: others.slice(0, IMPACT_LIMIT).map((s) => ({ step: s.stepId, command: s.command, error: s.error ?? `is ${s.status}` })),
    },
    conflicts: {
      opened: after.state.conflicts.filter((c) => !open.has(c.conflictKey)).slice(0, IMPACT_LIMIT).map((c) => ({ conflict_key: c.conflictKey, step: c.ownerStep, reference: c.phrase, candidates: c.candidates.slice(0, 20) })),
      ended: [...open].filter((k) => !still.has(k)),
    },
    requirements: requirementChanges(before.state, after.state).map((r) => ({ ...r })),
    sketches: sketches.slice(0, IMPACT_LIMIT),
    ...more("sketches_omitted", over(sketches)),
    placements: placements.slice(0, IMPACT_LIMIT),
    ...more("placements_omitted", over(placements)),
    joints: jointRows(before, after, replayer),
  };
}

function jointRows(before: Side, after: Side, replayer: Scene["replayer"]): Impact["joints"] {
  if (!before.folded.joints && !after.folded.joints) return [];
  const of = (side: Side) => { const doc = { ...side, replayer }, s = jointScene(doc, worldOf(doc)); return new Map(jointsNow(s).map((n) => [n.joint.id, { name: n.joint.name, ...statusOf(s, n) }])); };
  const was = of(before), is = of(after);
  return [...new Set([...was.keys(), ...is.keys()])].flatMap((joint) => {
    const b = was.get(joint), a = is.get(joint);
    return b?.state === a?.state ? [] : [{ joint, name: (a ?? b)!.name, ...(b ? { before: b.state } : {}), ...(a ? { after: a.state } : {}), ...(a && "why" in a ? { why: a.why } : {}) }];
  });
}

function sketchRows(before: ReplayState, after: ReplayState): Impact["sketches"] {
  const out: Impact["sketches"] = [];
  for (const id of new Set([...before.sketches.keys(), ...after.sketches.keys()])) {
    const b = before.sketches.get(id), a = after.sketches.get(id);
    if (b && a && b.model === a.model) continue;
    const at = new Map(b?.model.points.map((p) => [p.id, p.pos]));
    let moved = 0, largest = 0;
    for (const p of b && a ? a.model.points : []) {
      const from = at.get(p.id);
      const d = from ? Math.hypot(p.pos[0] - from[0], p.pos[1] - from[1]) : 0;
      if (d > 1e-6) (moved += 1), (largest = Math.max(largest, d));
    }
    const same = b && a && moved === 0 && freeOf(b) === freeOf(a) && b.model.points.length === a.model.points.length && JSON.stringify([b.model.curves, b.model.constraints]) === JSON.stringify([a.model.curves, a.model.constraints]);
    if (!same) out.push({ sketch: id, change: !b ? "created" : !a ? "removed" : "changed", free_before: freeOf(b), free_after: freeOf(a), points_moved: moved, largest_move_mm: largest });
  }
  return out;
}

function placementRows(before: ReplayState, after: ReplayState): Impact["placements"] {
  const out: Impact["placements"] = [];
  for (const [id, a] of after.occurrences) {
    const b = before.occurrences.get(id);
    if (!b) out.push({ occurrence: id, component: a.component, change: "created" });
    else if (b.parent !== a.parent || b.transform.some((x, i) => Math.abs(x - a.transform[i]!) > 1e-9)) out.push({ occurrence: id, component: a.component, change: "moved", moved_mm: Math.hypot(...[3, 7, 11].map((i) => a.transform[i]! - b.transform[i]!)) });
  }
  for (const [id, b] of before.occurrences) if (!after.occurrences.has(id)) out.push({ occurrence: id, component: b.component, change: "removed" });
  return out;
}

/** Whether a change leaves something worse than it was: what an agent looks at before it applies one. */
export const harmOf = (i: Impact): boolean => i.features.breaking.length > 0 || i.features.other_steps_breaking.length > 0 || i.conflicts.opened.length > 0 || i.joints.some((j) => j.after === "open" || j.after === "broken") || i.requirements.some((r) => r.after !== undefined && r.after !== "pass" && r.after !== "inert" && r.after !== r.before);

/** The refusal of a change that breaks something of the design; `does`: what the call does all the same with allow_errors. */
export function harmRefused(id: string, impact: Impact, does: string, given: boolean | undefined): ErrorBase {
  const broken = impact.features.breaking.map((b) => `${b.name} (${b.error})`);
  return withContext(badParams(id, "/allow_errors", `true, which ${does} all the same: with it ${broken.length ? `${broken.slice(0, 5).join(", ")} would fail` : "a reference, a joint or a requirement would no longer hold"}`, given), { impact });
}
