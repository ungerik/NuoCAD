// What timeline.delete and timeline.move_to_group do to the design (src/ops/commands/history.ts defines them). Both look
// at the design as it comes out before they let a change stay, and name what it costs where they refuse it.

import { GROUP_COMMAND, ROOT_COMPONENT } from "../../log/document.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, disabled, fail, ok, type Result } from "../errors.js";
import { featureByKey, featuresOf, groupOf, usedBy, type Feature } from "../timeline.js";
import { withContext, type AgentHost } from "./host.js";
import { harmOf, impactOf, type Side } from "./impact.js";

const named = (f: Feature) => ({ feature: f.id, name: f.name });
const list = (names: readonly string[], most = 8) => `${names.slice(0, most).join(", ")}${names.length > most ? ` and ${names.length - most} more` : ""}`;

function featuresNamed(h: AgentHost, id: string, keys: readonly string[], features: readonly Feature[]): Result<Feature[]> {
  const out: Feature[] = [];
  for (const [i, key] of keys.entries()) {
    const f = featureByKey(features, h.now().folded, key);
    if ("error" in f) return fail(badParams(id, `/features/${i}`, `a feature of the timeline, by its step id or its name: ${f.error}`, key));
    if (!out.includes(f)) out.push(f);
  }
  return ok(out);
}

export interface DeleteParams {
  readonly features: string[];
  readonly dependents?: "refuse" | "delete" | "keep_failing";
}

/** Takes features out of the design, with what the call says becomes of those that build on them. */
export function deleteFeatures(h: AgentHost, p: DeleteParams, meta: Meta): Result<OpResult> {
  const id = "timeline.delete", before = h.now(), mode = p.dependents ?? "refuse";
  if (before.state.openSketch) return fail(disabled(id, `sketch ${before.state.openSketch} is being edited`, "sketch.finish"));
  const features = featuresOf(before.state, before.folded), asked = featuresNamed(h, id, p.features, features);
  if (!asked.ok) return asked;
  const askedIds = new Set(asked.value.map((f) => f.id));
  const ids = new Set(before.folded.steps.map((s) => s.stepId)), names = new Map(features.flatMap((f) => [...groupOf(before.folded, f.id)].map((s) => [s, f] as const)));
  const wasOk = new Set(before.state.steps.filter((s) => s.status === "ok").map((s) => s.stepId));
  const removedBy = (now: Side) => new Set(before.folded.steps.filter((s) => now.folded.retracted.has(s.stepId) && !now.folded.suppressed?.has(s.stepId) && !(before.folded.retracted.has(s.stepId) && !before.folded.suppressed?.has(s.stepId))).map((s) => s.stepId));
  /** What of `gone` each feature uses, by name. */
  const usesOf = (gone: ReadonlySet<string>): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const s of before.folded.steps) {
      const f = names.get(s.stepId);
      // A name is a person's text, also where it reads like a step's id.
      const { name: _name, ...params } = s.params;
      void _name;
      if (f) for (const u of usedBy({ ...s, params }, ids)) if (gone.has(u) && names.get(u) !== f) out.set(f.id, [...new Set([...(out.get(f.id) ?? []), names.get(u)?.name ?? u])]);
    }
    return out;
  };
  /** The features that were not built before (suppressed, or failing already) and name something deleted, or one another that
   *  does: nothing fails newly with them, so no impact shows them. */
  const unbuilt = (now: Side): { feature: Feature; used: string[]; why: string }[] => {
    const gone = removedBy(now), out = new Map<string, { feature: Feature; used: string[]; why: string }>();
    for (let size = -1; size !== out.size; ) {
      size = out.size;
      for (const [id, used] of usesOf(gone)) {
        const f = names.get(id)!;
        if (out.has(id) || wasOk.has(id) || removedBy(now).has(id)) continue;
        out.set(id, { feature: f, used, why: before.folded.suppressed?.has(id) ? "suppressed" : (before.state.steps.find((s) => s.stepId === id)?.error ?? "failed already") });
        for (const s of groupOf(before.folded, id)) gone.add(s);
      }
    }
    return [...out.values()];
  };
  return h.unit(meta, (next) => {
    const gone = (step: string) => h.now().state.steps.find((s) => s.stepId === step)?.status === "retracted" && !h.now().folded.suppressed?.has(step);
    /** The latest first: what builds on a feature goes before it. */
    const order = new Map(before.folded.steps.map((s, i) => [s.stepId, i]));
    const followed: { feature: string; name: string; because: string }[] = [], steps: { step: string; command: string; because: string }[] = [];
    for (const f of [...asked.value].sort((a, b) => order.get(b.id)! - order.get(a.id)!)) {
      if (gone(f.id)) continue;
      const r = h.retract(f.id, next(`Delete ${f.name}: ${meta.intent}`));
      if (!r.ok) return r;
    }
    // One at a time, the earliest first: a later one may work again once the one before it is out of the way.
    for (let left = before.folded.steps.length; mode === "delete" && left > 0; left--) {
      const now = h.now(), impact = impactOf(before, now, h.replayer());
      const first = [...impact.features.breaking.map((b) => ({ id: b.feature, name: b.name, error: b.error, command: null as string | null })), ...impact.features.other_steps_breaking.map((s) => ({ id: s.step, name: s.command, error: s.error, command: s.command as string | null }))].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))[0];
      if (!first) break;
      const r = h.retract(first.id, next(`Delete ${first.name}, which built on what was deleted`));
      if (!r.ok) return fail(withContext(r.error, { dependent: first.id, dependent_error: first.error }));
      if (first.command === null) followed.push({ feature: first.id, name: first.name, because: first.error });
      else steps.push({ step: first.id, command: first.command, because: first.error });
    }
    for (const u of mode === "delete" ? unbuilt(h.now()).reverse() : []) {
      const r = h.retract(u.feature.id, next(`Delete ${u.feature.name}, which used what was deleted`));
      if (!r.ok) return fail(withContext(r.error, { dependent: u.feature.id, dependent_error: u.why }));
      followed.push({ feature: u.feature.id, name: u.feature.name, because: `it was not built (${u.why}) and uses ${list(u.used)}, which is deleted` });
    }
    const now = h.now(), impact = impactOf(before, now, h.replayer()), idle = unbuilt(now);
    const byCascade = new Set(followed.map((f) => f.feature));
    const went = impact.features.removed.filter((f) => !askedIds.has(f.feature) && !byCascade.has(f.feature)).map((f) => ({ ...f, because: "it goes with what was deleted" }));
    const alsoDeleted = [...followed, ...went];
    if (mode === "refuse" && (harmOf(impact) || went.length || idle.length)) {
      const lost = [...impact.features.breaking.map((b) => `${b.name} would fail (${b.error})`), ...went.map((f) => `${f.name} would go with it`), ...idle.map((u) => `${u.feature.name}, not built now (${u.why}), uses ${list(u.used, 3)}`), ...impact.features.other_steps_breaking.map((s) => `${s.command} ${s.step} would fail (${s.error})`), ...impact.conflicts.opened.map((c) => `${c.reference} would be lost`), ...impact.joints.flatMap((j) => (j.after === "open" || j.after === "broken" ? [`joint ${j.name} would be ${j.after}`] : [])), ...impact.requirements.filter((r) => r.after && r.after !== "pass" && r.after !== "inert").map((r) => `requirement ${r.step} would be ${r.after}`)];
      return fail(withContext(badParams(id, "/dependents", `"delete" (they go too) or "keep_failing" (they stay, unbuilt): with "refuse" nothing may build on what is deleted, and here ${list([...new Set(lost)], 5)}`, mode), { impact, also_deleted: went, unbuilt: idle.map((u) => ({ ...named(u.feature), used: u.used, why: u.why })) }));
    }
    const failing = new Set(impact.features.breaking.map((b) => b.feature)), uses = usesOf(removedBy(now));
    const survivors = featuresOf(now.state, now.folded).flatMap((f) => (uses.has(f.id) && wasOk.has(f.id) && !failing.has(f.id) ? [{ ...named(f), used: uses.get(f.id)! }] : []));
    return ok({ ...h.reply(meta, before.state, asked.value[0]!.id), deleted: asked.value.map(named), also_deleted: alsoDeleted, also_deleted_steps: steps, survivors, unbuilt: idle.map((u) => ({ ...named(u.feature), used: u.used, why: u.why })), impact } as unknown as OpResult);
  });
}

export interface GroupParams {
  readonly features: string[];
  readonly group?: string | null;
  readonly name?: string;
  readonly order?: "refuse" | "reorder" | "keep";
}

/** The timeline's groups as the agent reads them: each with its features in order, and whether nothing stands between them. */
export function groupsOf(h: { readonly state: Parameters<typeof featuresOf>[0]; readonly folded: Parameters<typeof featuresOf>[1] }): { group: string; name: string; features: string[]; contiguous: boolean }[] {
  const features = featuresOf(h.state, h.folded);
  return [...(h.folded.groups ?? [])].flatMap(([group, g]) => {
    const at = features.flatMap((f, i) => (g.steps.has(f.id) ? [i] : []));
    return at.length ? [{ group, name: g.name, features: at.map((i) => features[i]!.id), contiguous: at.at(-1)! - at[0]! === at.length - 1 }] : [];
  });
}

/** Puts features into a named group of the timeline. A group reads as one stretch of the history, so where others stand
 *  between its features they have to move: that changes what is built on what, and is done only when asked for. */
export function moveToGroup(h: AgentHost, p: GroupParams, meta: Meta): Result<OpResult> {
  const id = GROUP_COMMAND, before = h.now(), mode = p.order ?? "refuse";
  if (before.state.openSketch) return fail(disabled(id, `sketch ${before.state.openSketch} is being edited`, "sketch.finish"));
  const features = featuresOf(before.state, before.folded), asked = featuresNamed(h, id, p.features, features);
  if (!asked.ok) return asked;
  const groups = groupsOf(before);
  let to: string | null = null, fresh = false;
  if (p.group === undefined) (to = h.mintStep()), (fresh = true);
  else if (p.group !== null) {
    const hit = groups.find((g) => g.group === p.group) ?? (groups.filter((g) => g.name === p.group).length === 1 ? groups.find((g) => g.name === p.group) : undefined);
    if (!hit) return fail(badParams(id, "/group", `a group of the timeline by its id, or by its name where one has it (${list(groups.map((g) => `${g.name}: ${g.group}`)) || "there is none"}); absent makes a new one, null takes the features out of theirs`, p.group));
    to = hit.group;
  }
  if (fresh && p.name === undefined) return fail(badParams(id, "/name", "the new group's name (or `group`: one there is)", undefined));
  if (p.name !== undefined && groups.some((g) => g.name === p.name && g.group !== to)) return fail(badParams(id, "/name", `a name no other group has (${list(groups.map((g) => g.name))})`, p.name));
  const ids = new Set(asked.value.map((f) => f.id)), held = new Set(groups.find((g) => g.group === to)?.features);
  const members = features.filter((f) => ids.has(f.id) || held.has(f.id)).map((f) => f.id);
  const at = features.flatMap((f, i) => (members.includes(f.id) ? [i] : []));
  const apart = to !== null && at.at(-1)! - at[0]! !== at.length - 1;
  const between = apart ? features.slice(at[0]!, at.at(-1)! + 1).filter((f) => !members.includes(f.id)) : [];
  const same = to === null ? asked.value.every((f) => !groups.some((g) => g.features.includes(f.id))) : asked.value.every((f) => held.has(f.id)) && (p.name === undefined || groups.find((g) => g.group === to)?.name === p.name);
  const said = (r: OpResult, moved: { features: string[]; from: number; to: number } | null) => {
    const now = h.now(), g = groupsOf(now).find((x) => x.group === to);
    return ok({ ...r, group: to, ...(g ? { name: g.name, members: g.features, contiguous: g.contiguous } : { members: [] }), evaluation_order: moved ? "changed" : "unchanged", ...(moved ? { moved, impact: impactOf(before, now, h.replayer()) } : {}) } as unknown as OpResult);
  };
  if (same && !(apart && mode === "reorder")) {
    const r = h.unchanged(meta);
    return r.ok ? said(r.value, null) : r;
  }
  return h.unit(meta, (next) => {
    let moved: { features: string[]; from: number; to: number } | null = null;
    if (apart && mode !== "keep") {
      // Together at the last of them, where all they use is already built; else at the first, where nothing between them
      // builds on the later ones.
      const last = features[at.at(-1)!]!, first = features[at[0]!]!;
      const ways = [{ features: members.filter((m) => m !== last.id), place: { before: last.id } }, { features: members.filter((m) => m !== first.id), place: { after: first.id } }];
      const why: string[] = [];
      for (const way of ways) {
        const tried = h.unit(next(), (inner) => h.execute("timeline.reorder_many", { features: way.features, ...way.place }, inner("Bring the group's features together")));
        if (!tried.ok) {
          why.push(tried.error.what);
          continue;
        }
        moved = { features: way.features, from: at[0]!, to: featuresOf(h.now().state, h.now().folded).findIndex((f) => f.id === way.features[0]) };
        break;
      }
      const proposal = { members, between: between.map(named), ...(moved ? { moved, impact: impactOf(before, h.now(), h.replayer()) } : { cannot: why }) };
      if (!moved) return fail(withContext(badParams(id, "/order", `"keep", which groups them where they are: ${list(between.map((f) => f.name))} ${between.length === 1 ? "stands" : "stand"} between them, and bringing them together breaks the design (${why.join("; ")})`, mode), proposal));
      if (mode === "refuse") return fail(withContext(badParams(id, "/order", `"reorder" or "keep": ${list(between.map((f) => f.name))} ${between.length === 1 ? "stands" : "stand"} between the group's features. "reorder" moves ${list(moved.features.map((m) => features.find((f) => f.id === m)!.name))} in the history, so that they are built in another order, and nothing fails; "keep" leaves the order as it is`, mode), proposal));
    }
    const stepId = h.mintStep(), steps = asked.value.flatMap((f) => [...groupOf(h.now().folded, f.id)]);
    const r = h.appendOp(id, { steps, group: to, ...(p.name !== undefined ? { name: p.name } : {}) }, next(), stepId, ROOT_COMPONENT);
    if (!r.ok) return r;
    return said(h.reply(meta, before.state, stepId), moved);
  });
}

/** For timeline.roll_to: the steps that are not there yet when the design is built up to just before the feature `next`
 *  (null: all of it). Parameters hold for the whole design, so they stay, and so does what belongs to a feature before. */
export function stepsAfter(side: { readonly state: Parameters<typeof featuresOf>[0]; readonly folded: Parameters<typeof featuresOf>[1] }, kept: ReadonlySet<string>, nextFeature: string | null): string[] {
  if (nextFeature === null) return [];
  const mine = new Set([...kept].flatMap((f) => [...groupOf(side.folded, f)]));
  const at = side.folded.steps.findIndex((s) => s.stepId === nextFeature);
  return side.folded.steps.slice(at).filter((s) => !mine.has(s.stepId) && !s.command.startsWith("parameters.") && !side.folded.retracted.has(s.stepId)).map((s) => s.stepId);
}

