// inspect.interference (upstream crates/engine/src/cmd/interference.rs, registered in crates/engine/src/cmd/joints.rs, and
// crates/engine/src/schema/interference.rs at 0d753a903ace19a2d8c0ddee6f98d845df70b223; behaviour re-implemented from
// reading, see ATTRIBUTION.md): the pairs of bodies that share volume, how much, and whether each overlap is meant to be
// there. Its parameters, defaults, refusals and result fields are upstream's.
//
// Where NuoCAD differs:
// - Pairs are pruned by their boxes, then by their exact distance (a pair apart is cleared without a boolean), and the
//   rest intersected one after another on the calling thread (`threads` 0); upstream also prunes by display meshes and
//   runs pairs in parallel. `tessellate_ms` is 0: nothing is meshed.
// - `exclude_pairs` leaves pairs out as upstream's; a reason (`[a, b, reason]`) is not kept for the rest of the session,
//   as a read writes nothing: assembly.intended_contact.add saves a pair in the design (upstream #32248, at b01cd951,
//   past this file's pin), and `param_warnings` says so. An overlap's intent comes from the design: a saved intended
//   contact ("declared (reason)"), else a Combine that takes both bodies ("combined by <step>").
// - `pairs_below_threshold` (upstream #32798, at b01cd951): the pairs whose shared volume is above 0 but at or below the
//   threshold, left out of `count`.
// - Bodies are checked as the world shows them (worldBodies, step A1): a component's body once per place, moved there,
//   a further place named "Block (Bracket:2)" as upstream's world names; `a_part` and `b_part` say where each stands
//   (`path` by occurrence name; `path_ids` stays empty, NuoCAD's occurrence ids being text). `skip_within` is
//   upstream's. No envelopes or library threads yet: `envelopes` and `ignore_thread_engagement` change nothing, and a
//   side of `exclude_pairs` names a body (an occurrence is refused as upstream refuses a name that is neither).

import { badParams, fail, ok, unresolvedReference, type ErrorBase } from "../errors.js";
import { boxesMeet, OPEN_BODY_NOT_CHECKED } from "../clearance.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, count, flag, integer, literal, nullable, number, object, oneOf, optional, point3, string, text, union, type Infer, type Schema } from "../schema.js";
import { KernelFailure, type Vec3 } from "../../kernel/types.js";
import { partPlace, skipKeepsPair, worldBodies } from "../worldBodies.js";

const ID = "inspect.interference";
/** Upstream's budget: the default under the 300 s an MCP client waits for a tool, and the most a call may ask for. */
export const DEFAULT_BUDGET_S = 240;
export const MAX_BUDGET_S = 86_400;
/** Most pairs `exclude_pairs` may list (upstream MAX_EXCLUDED). */
const MAX_EXCLUDED = 100_000;
/** Most pairs listed under `slowest`. */
const SLOWEST = 8;

/** The note of a call whose scope holds no pair of solid bodies (upstream #34511). */
const NOTHING_CHECKED = 'no pair of solid bodies was left to check, so nothing was checked for interference and `count: 0` does not mean the bodies are clear: name a second body in `bodies`, or give the others in `against` ("*": the rest of the design)';

const names = (description: string) => array(text(), { max: 20_000 }, description);

/** `[a, b]` or `[a, b, reason]`: a reason is text that is not blank. */
const excluded: Schema<[string, string] | [string, string, string]> = {
  kind: "array",
  optional: false,
  description: "[a, b]: a pair left out; [a, b, reason]: an overlap that is meant to be there, and why",
  check: (v, at) => {
    const ok2 = Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every((x) => typeof x === "string") && (v.length === 2 || (v[2] as string).trim() !== "");
    return ok2 ? null : { pointer: at, expected: "a pair, [a, b], or a pair and why it may overlap, [a, b, reason]", got: v };
  },
  json: () => ({ type: "array", "x-kind": "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "string", minLength: 1 }], minItems: 2, maxItems: 3 }),
};

const params = object({
  bodies: optional(nullable(names("the bodies to check, by name (default: all, but those in `against`)"))),
  against: optional(nullable(union([names("only pairs with one body in `bodies` and the other here"), literal("*", "every body: `bodies` against the rest of the design")], 'a list of body names or "*"'))),
  skip_within: optional(nullable(oneOf(["occurrence", "component"], "pairs of bodies of one placement (occurrence), or of one component placed in the design and what it holds (component), are skipped"))),
  budget_s: optional(nullable(number(`seconds (default ${DEFAULT_BUDGET_S}, above 0, at most ${MAX_BUDGET_S}): pairs not finished by then are listed in unchecked`))),
  exclude_pairs: optional(nullable(array(excluded, { max: MAX_EXCLUDED }, "pairs left out, such as a pin in its hole"))),
  limit: optional(nullable(count(0, 1e9, "list only this many overlaps, the largest first (0: none, for the totals); `count` and total_volume_mm3 stay those of them all"))),
  envelopes: optional(nullable(flag("component envelopes checked instead of the bodies inside them; NuoCAD has no component envelopes yet, so it changes nothing"))),
  ignore_thread_engagement: optional(nullable(flag("leave a threaded part seated in a tapped hole of its own thread out; NuoCAD has no library threads yet, so it changes nothing"))),
});

const place = object({ component: string('the component the body is in ("" at the top level)'), path: array(string(), {}, "the placements from the design down to the body, by occurrence name"), path_ids: array(integer(), {}, "always empty: NuoCAD's occurrence ids are text, and `path` names them") });
const box = object({ min: point3(), max: point3() });
const hit = object({
  a: string(),
  b: string(),
  volume_mm3: number(),
  area_mm2: number(),
  bbox: box,
  center: point3(),
  a_part: place,
  b_part: place,
  intent: string('"unintended" (a mistake to fix: move, resize or combine the bodies), or "intended: " and why'),
});
const notChecked = object({ a: string(), b: nullable(string()), reason: string(), distance_mm: optional(number()), a_part: place, b_part: nullable(place) });

const result = object({
  interferences: array(hit),
  count: integer("0 is not \"no overlap\" while `unchecked` lists pairs"),
  total_volume_mm3: optional(number("with `limit`: the volume of every overlap together, listed or not")),
  omitted: optional(integer("with `limit`: how many overlaps the list leaves out")),
  note: optional(string("no pair of solid bodies was left to check, so `count: 0` does not mean the bodies are clear")),
  thread_engagements: array(object({}), { max: 0 }, "always empty: NuoCAD has no library threads"),
  thread_hand_mismatches: array(object({}), { max: 0 }, "always empty: NuoCAD has no library threads"),
  checked: integer("the bodies checked (with `against`, those of `bodies`)"),
  unchecked: array(notChecked),
  truncated: flag(),
  skipped_pairs: integer(),
  pairs_candidate: integer("the pairs in scope whose boxes overlap"),
  pairs_cleared: integer("of those, apart on their exact faces: no boolean"),
  pairs_intersected: integer(),
  pairs_below_threshold: integer("pairs with a measured volume above 0 but at or below 1e-9 × max(size, 1 mm)³ (size: the first body's box diagonal), left out of count"),
  pairs_not_checked: integer(),
  pairs_excluded: integer(),
  budget_s: number(),
  budget_exceeded: flag(),
  threads: integer("worker threads; 0: on the calling thread"),
  boolean_ms: number(),
  tessellate_ms: number(),
  slowest: array(object({ a: string(), b: string(), ms: number(), boolean_ms: number(), tessellate_ms: number() })),
  ms: number(),
  param_warnings: array(string()),
});

export type InterferenceParams = Infer<typeof params>;
export type InterferenceResult = Infer<typeof result>;

const round = (ms: number) => Math.round(ms * 1000) / 1000;

/** Why the overlap of the bodies made by `a` and `b` (maker steps) is meant to be there, from the design; null: it is not.
 *  A Combine on the path that takes both (as its target and a tool, or two tools) joins, cuts or keeps that overlap.
 *  `declared` gives the reason a pair of makers is saved with as an intended contact (assembly.intended_contact.add),
 *  which counts first, as upstream's. `firsts`: both bodies are first placements. Upstream matches a saved contact by
 *  world name, which only a first placement carries, and a Combine by the body's own name too, which every placement
 *  of it carries (interference.rs Intents::why): a copy that runs into another is not the contact that was saved. */
export function intentOf(doc: Pick<ReadContext, "folded" | "state">, a: string, b: string, declared?: (a: string, b: string) => string | null, firsts = true): string {
  const reason = firsts ? (declared?.(a, b) ?? null) : null;
  if (reason !== null) return `intended: declared (${reason})`;
  // Only a Combine that built: one that failed left both bodies as they were, so their overlap is not its doing.
  const built = new Map(doc.state.steps.filter((x) => x.status === "ok").map((x) => [x.stepId, x]));
  for (const s of doc.folded.steps) {
    const result = built.get(s.stepId);
    if (s.command !== "solid.combine" || doc.folded.retracted.has(s.stepId) || !result) continue;
    const d = s.decided as { target?: unknown; tools?: unknown } | undefined;
    // The tools it names, and those it took from the steps it lists (`tool_features`).
    const makers = [d?.target, ...(Array.isArray(d?.tools) ? d.tools : []), ...(result.taken ?? []).flatMap((x) => x.bodies.map((b) => b.maker))].filter((m): m is string => typeof m === "string");
    if (makers.includes(a) && makers.includes(b)) return `intended: combined by ${s.stepId}`;
  }
  return "unintended";
}

/** inspect.interference over a document. `declared` gives the reason a saved intended contact gives a pair of makers. */
export function interference(p: InterferenceParams, doc: ReadContext, declared?: (a: string, b: string) => string | null) {
  const started = performance.now();
  const budgetS = p.budget_s ?? DEFAULT_BUDGET_S;
  if (!(budgetS > 0 && budgetS <= MAX_BUDGET_S)) return fail(badParams(ID, "/budget_s", `a number of seconds above 0, at most ${MAX_BUDGET_S}`, p.budget_s));
  // Every body where the world shows it: a component placed twice brings its bodies twice.
  const world = worldBodies(doc.state, doc.replayer);
  const all = [...world.keys()];
  const unknownAt = (list: readonly string[], key: string): ErrorBase | null => {
    const k = list.findIndex((n) => !world.has(n));
    return k < 0 ? null : { ...unresolvedReference(list[k], list[k]!, all, "bodies"), context: { pointer: `/${key}/${k}`, ref: list[k], candidates: all } };
  };
  const want = p.bodies ?? [];
  const againstList = p.against === "*" || p.against == null ? null : p.against;
  for (const [list, key] of [[want, "bodies"], [againstList ?? [], "against"]] as const) {
    const bad = unknownAt(list, key);
    if (bad) return fail(bad);
  }
  // "*" with `bodies`: every body is a partner; "*" alone pairs every body, as no `against` does.
  const against: string[] | null = p.against === "*" && want.length ? all : againstList;
  const inAgainst = (n: string) => against?.includes(n) ?? false;
  const isSubject = (n: string) => (want.length ? want.includes(n) : !inAgainst(n));
  const taken = all.filter((n) => isSubject(n) || inAgainst(n));
  const warnings: string[] = [];
  const exclusions = (p.exclude_pairs ?? []).map((e, k) => ({ e, k }));
  for (const { e, k } of exclusions) {
    for (const [side, at] of [[e[0], 0], [e[1], 1]] as const) {
      if (!world.has(side)) return fail(badParams(ID, `/exclude_pairs/${k}/${at}`, `a body's name (one of ${all.join(", ") || "no bodies"}): ${JSON.stringify(side)} is neither a body nor an occurrence`, side));
    }
  }
  if (exclusions.some(({ e }) => e.length === 3)) warnings.push("exclude_pairs: a reason is not kept for later calls (a read writes nothing); save the pair with assembly.intended_contact.add, which the design keeps");
  const leftOut = (a: string, b: string) => exclusions.some(({ e }) => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a));

  const bodyOf = (n: string) => world.get(n)!;
  const boxOf = (n: string) => doc.replayer.measure(bodyOf(n).body).bbox;
  const place = (n: string) => partPlace(doc.state, world.get(n));
  const inScope = (a: string, b: string) =>
    (against === null || (isSubject(a) && inAgainst(b)) || (isSubject(b) && inAgainst(a))) && skipKeepsPair(p.skip_within, bodyOf(a).path, bodyOf(b).path);
  const solid = new Map(taken.map((n) => [n, doc.replayer.measure(bodyOf(n).body).closed]));
  let candidates: [string, string][] = [];
  // Whether the scope holds a pair of solid bodies at all, near or far: without one, no overlap was looked for.
  let paired = false;
  for (let i = 0; i < taken.length; i++) for (let j = i + 1; j < taken.length; j++) {
    const a = taken[i]!, b = taken[j]!;
    if (!inScope(a, b)) continue;
    paired ||= solid.get(a)! && solid.get(b)!;
    if (boxesMeet(boxOf(a), boxOf(b), 1e-6)) candidates.push([a, b]);
  }
  const before = candidates.length;
  candidates = candidates.filter(([a, b]) => !leftOut(a, b));
  const excludedCount = before - candidates.length;

  const hits: Infer<typeof hit>[] = [];
  const unchecked: Infer<typeof notChecked>[] = [];
  const slowest: { a: string; b: string; ms: number; boolean_ms: number; tessellate_ms: number }[] = [];
  let cleared = 0, intersected = 0, notCheckedCount = 0, booleanMs = 0, below = 0;
  for (const [a, b] of candidates) {
    if ((performance.now() - started) / 1000 > budgetS) {
      unchecked.push({ a, b, reason: `not checked: the time budget of ${budgetS} s ran out (budget_s)`, a_part: place(a), b_part: place(b) });
      notCheckedCount++;
      continue;
    }
    const A = bodyOf(a).body, B = bodyOf(b).body;
    let touching: boolean;
    let distance: number | undefined;
    let inside = false;
    try {
      const d = doc.replayer.distanceBetween(A, B);
      if (!Number.isFinite(d.distance)) throw new KernelFailure("distance", "the kernel gave no finite distance", `${a} and ${b}`);
      touching = d.inner || d.distance <= 1e-6;
      inside = d.inner;
      distance = d.inner ? 0 : d.distance;
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      unchecked.push({ a, b, reason: `not checked: the distance could not be measured: ${e.detail}`, a_part: place(a), b_part: place(b) });
      notCheckedCount++;
      continue;
    }
    if (!touching) {
      cleared++;
      continue;
    }
    if (!doc.replayer.measure(A).closed || !doc.replayer.measure(B).closed) {
      unchecked.push({ a, b, reason: OPEN_BODY_NOT_CHECKED, distance_mm: distance, a_part: place(a), b_part: place(b) });
      notCheckedCount++;
      continue;
    }
    const t0 = performance.now();
    let shared;
    try {
      shared = doc.replayer.overlapOf(A, B);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      unchecked.push({ a, b, reason: `not checked: the boolean failed: ${e.detail}`, distance_mm: distance, a_part: place(a), b_part: place(b) });
      notCheckedCount++;
      continue;
    }
    const ms = performance.now() - t0;
    intersected++;
    booleanMs += ms;
    slowest.push({ a, b, ms: round(ms), boolean_ms: round(ms), tessellate_ms: 0 });
    // Upstream's threshold: a shared volume counts above 1e-9 of the first body's size cubed (its box diagonal, 1 at
    // least), so a contact's numerical sliver does not.
    const m = boxOf(a);
    const size = Math.max(Math.hypot(m.max[0] - m.min[0], m.max[1] - m.min[1], m.max[2] - m.min[2]), 1);
    if ((shared && !Number.isFinite(shared.volume_mm3)) || (!shared && inside)) {
      // The kernel gave no volume for the shared part, or found one body inside the other and no intersection.
      unchecked.push({ a, b, reason: shared ? "not checked: the kernel gave no finite volume for the overlap" : "not checked: one body lies inside the other, but their intersection came out empty", distance_mm: distance, a_part: place(a), b_part: place(b) });
      notCheckedCount++;
      continue;
    }
    if (!shared || !(shared.volume_mm3 > 0)) continue;
    if (!(shared.volume_mm3 > 1e-9 * size ** 3)) {
      below++;
      continue;
    }
    hits.push({ a, b, volume_mm3: shared.volume_mm3, area_mm2: shared.area_mm2, bbox: shared.bbox, center: shared.center as Vec3, a_part: place(a), b_part: place(b), intent: intentOf(doc, bodyOf(a).maker, bodyOf(b).maker, declared, a === bodyOf(a).source && b === bodyOf(b).source) });
  }
  slowest.sort((x, y) => y.ms - x.ms);
  const listed = p.limit == null ? hits : [...hits].sort((x, y) => y.volume_mm3 - x.volume_mm3).slice(0, p.limit);
  return ok({
    interferences: listed,
    count: hits.length,
    ...(p.limit == null ? {} : { total_volume_mm3: hits.reduce((sum, h) => sum + h.volume_mm3, 0), omitted: hits.length - listed.length }),
    ...(paired ? {} : { note: NOTHING_CHECKED }),
    thread_engagements: [] as Record<string, never>[],
    thread_hand_mismatches: [] as Record<string, never>[],
    checked: against !== null ? taken.filter(isSubject).length : taken.length,
    unchecked,
    truncated: false,
    skipped_pairs: 0,
    pairs_candidate: candidates.length,
    pairs_cleared: cleared,
    pairs_intersected: intersected,
    pairs_below_threshold: below,
    pairs_not_checked: notCheckedCount,
    pairs_excluded: excludedCount,
    budget_s: budgetS,
    budget_exceeded: notCheckedCount > 0 && unchecked.some((u) => u.reason.startsWith("not checked: the time budget")),
    threads: 0,
    boolean_ms: round(booleanMs),
    tessellate_ms: 0,
    slowest: slowest.slice(0, SLOWEST),
    ms: round(performance.now() - started),
    param_warnings: warnings,
  });
}

export const inspectInterference = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "The pairs of bodies that share volume: each overlap's volume, area, box and centre, and whether it is meant to be there (a Combine takes both, or the design declares it); pairs that could not be checked are listed.",
  params,
  result,
  supported: [
    "bodies, against (a list or \"*\")",
    "budget_s (pairs past it are listed as not checked)",
    "limit (the largest overlaps only, with the totals of them all)",
    "exclude_pairs ([a, b] or [a, b, reason]: left out of this call)",
    "every placement of a component's bodies, by world name (\"Block (Bracket:2)\" for a further place), and skip_within",
    "envelopes, ignore_thread_engagement (taken; no envelopes, no threads yet)",
  ],
  rejected: ["an occurrence in exclude_pairs (a side names a body)", "a reason in exclude_pairs kept for later calls (assembly.intended_contact.add saves the pair in the design)"],
  read: (p, doc) => interference(p, doc, (a, b) => doc.state.contacts.find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a))?.reason ?? null),
});
