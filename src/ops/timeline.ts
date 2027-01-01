// The design's features as the timeline lists them, for the commands that suppress, reorder and try them (timeline.*) and
// for document.inspect. Adapted from solidcraft crates/engine/src/cmd/edit.rs (suppress, reorder_many, check_reorder,
// ahead_of_what_they_use, dependents, compute_all) at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md).
//
// Upstream's feature is one record; NuoCAD's log holds a sketch as its sketch.create, its edits and its finish, and an
// import or an extension's step as its owner and the steps that owner generated. A feature is named by its own step, and
// these functions find the steps that go with it.

import { bodiesOwner } from "../log/stepOrder.js";
import { reordered, type Folded, type FoldedStep } from "../log/document.js";
import { REGISTRY } from "./commands/index.js";
import { FEATURE_COMMANDS, featureNamesOf, type ReplayState, type StepResult } from "./replay.js";
import { makerStep } from "./roles.js";

/** A feature of the timeline: its step, its name, and the step that stands for it in the log. */
export interface Feature {
  readonly id: string;
  readonly name: string;
  readonly step: FoldedStep;
}

/** Whether a step is a feature of its own: one the timeline names, or a builder's (an import, an extension's step); not
 *  one a builder generated, whose owner stands for it. */
export function isFeature(s: FoldedStep): boolean {
  return s.owner === undefined && (FEATURE_COMMANDS.has(s.command) || REGISTRY.get(s.command)?.build !== undefined);
}

/** The design's features in the order they are built, the suppressed ones too. */
export function featuresOf(state: Pick<ReplayState, "deletedSteps" | "steps">, folded: Folded): Feature[] {
  const names = featureNamesOf(folded, state.deletedSteps, goneOf(state, folded));
  const gone = goneOf(state, folded);
  return folded.steps.flatMap((s) => {
    if (!isFeature(s) || gone.has(s.stepId) || state.deletedSteps.has(s.stepId)) return [];
    const own = typeof s.params["name"] === "string" ? s.params["name"] : undefined;
    return [{ id: s.stepId, name: names.get(s.stepId) ?? own ?? s.stepId, step: s }];
  });
}

/** The steps that are out of the design for good: retracted ones, but for those only suppressed. */
function goneOf(state: Pick<ReplayState, "steps">, folded: Folded): ReadonlySet<string> {
  return new Set(state.steps.flatMap((r) => (r.status === "retracted" && !folded.suppressed?.has(r.stepId) ? [r.stepId] : [])));
}

/** The feature a key names: its step id, or its name, or why there is none. */
export function featureByKey(features: readonly Feature[], folded: Folded, key: string): Feature | { readonly error: string } {
  const byId = features.find((f) => f.id === key);
  if (byId) return byId;
  const named = features.filter((f) => f.name === key);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) return { error: `${named.length} features are named ${key}: give the step id (${named.map((f) => f.id).join(", ")})` };
  // A step that belongs to a feature is answered with the feature to name instead.
  const step = folded.steps.find((s) => s.stepId === key);
  const of = step && features.find((f) => f.id !== key && groupOf(folded, f.id).has(key));
  if (of) return { error: `step ${key} (${step.command}) is part of ${of.name}: name that feature, ${of.id}` };
  if (step) return { error: `step ${key} (${step.command}) is no feature of the timeline` };
  return { error: `no feature ${key}` };
}

/** The steps of one feature: its own, and those its step generated or that hold the further pieces of a split; of a
 *  sketch also its edits. */
export function groupOf(folded: Folded, id: string): Set<string> {
  const out = new Set([id]);
  for (const s of folded.steps) {
    if (out.has(s.stepId)) continue;
    const owner = bodiesOwner(s);
    if ((owner !== undefined && out.has(owner)) || (!isFeature(s) && typeof s.params["sketch"] === "string" && s.command.startsWith("sketch.") && out.has(s.params["sketch"]))) out.add(s.stepId);
  }
  return out;
}

/** The steps a suppressed feature leaves out: those that do not go with it by themselves (a sketch's edits do). */
export function suppressedSteps(folded: Folded, ids: readonly string[]): string[] {
  const all = new Set(ids.flatMap((id) => [...groupOf(folded, id)]));
  return folded.steps.filter((s) => all.has(s.stepId) && (ids.includes(s.stepId) || bodiesOwner(s) !== undefined)).map((s) => s.stepId);
}

/** A feature that worked in `before` and does not in `after`, with why. */
export interface Broken {
  readonly feature: string;
  readonly name: string;
  readonly error: string;
}

const failing = (r: StepResult | undefined) => r !== undefined && r.status !== "ok" && r.status !== "retracted";

/** The features of `features` that worked in `before` and fail in `after`; `except`: those a change was made to. */
export function newlyBroken(features: readonly Feature[], folded: Folded, before: ReplayState, after: ReplayState, except: ReadonlySet<string> = new Set()): Broken[] {
  const was = new Map(before.steps.map((s) => [s.stepId, s])), is = new Map(after.steps.map((s) => [s.stepId, s]));
  const out: Broken[] = [];
  for (const f of features) {
    if (except.has(f.id)) continue;
    const bad = [...groupOf(folded, f.id)].find((id) => failing(is.get(id)) && !failing(was.get(id)));
    if (bad !== undefined) out.push({ feature: f.id, name: f.name, error: is.get(bad)!.error ?? `would be ${is.get(bad)!.status}` });
  }
  return out;
}

/** The features whose warning a change gave, changed or ended: the warning now, null where it ended. */
export function warningChanges(features: readonly Feature[], before: ReplayState, after: ReplayState): { feature: string; name: string; warning: string | null }[] {
  const was = new Map(before.steps.map((s) => [s.stepId, s.warning])), is = new Map(after.steps.map((s) => [s.stepId, s]));
  return features.flatMap((f) => {
    const now = is.get(f.id);
    if (now === undefined || now.status === "retracted" || now.warning === was.get(f.id)) return [];
    return [{ feature: f.id, name: f.name, warning: now.warning ?? null }];
  });
}

/** The ids of the steps a step builds on by name of step: every step id in its params, and its makers as it recorded them. */
export function usedBy(s: FoldedStep, ids: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 12) return;
    if (typeof v === "string") {
      const id = ids.has(v) ? v : makerStep(v);
      if (id !== s.stepId && ids.has(id)) out.add(id);
    } else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v !== null && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(s.params, 0);
  walk(s.decided, 0);
  if (s.component !== undefined) walk(s.component, 0);
  return out;
}

/** The features an order puts ahead of ones they use, each with those (upstream ahead_of_what_they_use): only where the new
 *  order does it, so a design saved with one can still be changed in other ways. */
export function aheadOfWhatTheyUse(features: readonly Feature[], folded: Folded, after: readonly FoldedStep[]): { user: Feature; used: string[] }[] {
  const ids = new Set(folded.steps.map((s) => s.stepId));
  const was = new Map(folded.steps.map((s, i) => [s.stepId, i])), now = new Map(after.map((s, i) => [s.stepId, i]));
  const featureOf = new Map<string, Feature>();
  for (const f of features) for (const id of groupOf(folded, f.id)) featureOf.set(id, f);
  const out = new Map<string, { user: Feature; used: Set<string> }>();
  for (const s of folded.steps) {
    const user = featureOf.get(s.stepId);
    // A suppressed step uses what it used: it comes back to this order.
    if (!user || (folded.retracted.has(s.stepId) && !folded.suppressed?.has(s.stepId))) continue;
    for (const id of usedBy(s, ids)) {
      if (!(was.get(id)! < was.get(s.stepId)! && now.get(id)! > now.get(s.stepId)!)) continue;
      const used = featureOf.get(id);
      if (used === user) continue;
      const row = out.get(user.id) ?? { user, used: new Set<string>() };
      row.used.add(used?.name ?? `${folded.steps[was.get(id)!]!.command} ${id}`);
      out.set(user.id, row);
    }
  }
  return [...out.values()].map((r) => ({ user: r.user, used: [...r.used] }));
}

/** "A, B and C". */
export const andList = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`);

/** The steps to move and the one they go before (null: the end), for moving `ids` to the slot `place`: a place in the
 *  timeline, or a feature they go before or after. The steps in between two features that are none (a parameter, a
 *  component) stay before the later one, and go before all its steps: an import's own step stands after those it made. */
export function moveOf(features: readonly Feature[], folded: Folded, ids: ReadonlySet<string>, place: { position: number } | { after: string } | { before: string }): { steps: string[]; before: string | null; position: number } {
  const slot = "position" in place ? Math.min(place.position, features.length) : features.findIndex((f) => f.id === ("after" in place ? place.after : place.before)) + ("after" in place ? 1 : 0);
  const steps = new Set([...ids].flatMap((id) => [...groupOf(folded, id)]));
  const next = features.slice(slot).find((f) => !ids.has(f.id));
  const group = next && groupOf(folded, next.id);
  return { steps: folded.steps.filter((s) => steps.has(s.stepId)).map((s) => s.stepId), before: group ? folded.steps.find((s) => group.has(s.stepId))!.stepId : null, position: slot };
}

/** Whether the move changes the order at all. */
export const movesNothing = (folded: Folded, steps: readonly string[], before: string | null): boolean => {
  const now = reordered(folded.steps, new Set(steps), before);
  return now.every((s, i) => s === folded.steps[i]);
};
