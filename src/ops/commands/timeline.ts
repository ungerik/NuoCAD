// The commands on the whole timeline: timeline.suppress, timeline.reorder_many, timeline.dependents and
// timeline.compute_all (upstream crates/engine/src/cmd/edit.rs and crates/engine/src/schema/edit.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// NuoCAD's log is never edited in place, so a suppression and a move in the history are entries of their own, which the
// fold applies (src/log/document.ts isFoldOp): one call, one undo step. cadops.ts runs the two that change the design;
// src/ops/timeline.ts says what a feature is.

import { MAX_ID_CHARS } from "../../log/document.js";
import type { Measures } from "../../kernel/types.js";
import { badParams, fail, ok, type ErrorBase } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, nullable, object, openObject, optional, string, text } from "../schema.js";
import { featureByKey, featuresOf, groupOf, newlyBroken } from "../timeline.js";

/** The most features one call names (upstream 10 000, as MAX_LIST). */
export const MAX_FEATURES = 10_000;

const FEATURE = "a feature of the timeline, by its step id or its name";
const key = (description = FEATURE) => text(MAX_ID_CHARS, description);
const brokenRow = object({ feature: string("its step id"), name: string("its name in the timeline"), error: string("why it fails now") });
const warningRow = object({ feature: string("its step id"), name: string("its name in the timeline"), warning: nullable(string(), "what it warns of now; null: it no longer warns") });

/** What the log holds of each: step ids alone, so neither a rename nor a later order changes what it says. */
const steps = array(key("a step"), { min: 1, max: 1_000_000 });

const mutation = {
  revision: integer("the design's revision after the change"),
  feature: string("the entry the change added to the log"),
  warnings: array(string(), {}, "what the steps warned of, and open conflicts elsewhere"),
};

export const timelineSuppress = defineCommand({
  id: "timeline.suppress",
  effects: "mutating",
  runs: "entry",
  summary: "Leaves features out of what is built, without deleting them, or brings them back: one undo step however many.",
  params: object({
    feature: optional(key()),
    features: optional(array(key(), { min: 1, max: MAX_FEATURES }, "several features")),
    suppressed: optional(flag("true leaves them out, false brings them back; default the other way round from now: all are left out unless all already are")),
  }),
  logged: object({ steps, suppressed: flag() }),
  result: openObject({
    ...mutation,
    features: array(string(), {}, "the features, by step id"),
    suppressed: flag("whether they are left out now"),
    failing: array(brokenRow, {}, "the features that worked before and fail now: they build on what was left out"),
    warned: array(warningRow, {}, "the features whose warning the change gave, changed or ended"),
  }),
  supported: ["feature, features, or both", "a sketch with its edits, an import with its bodies, an extension's step with the steps it made"],
  rejected: ["groups of the timeline: name the features of one (document.inspect lists them)", "joints (joint.delete takes them away)", "a step that is no feature: a parameter, a component, a look"],
  check: (p) => (p.feature === undefined && p.features === undefined ? badParams("timeline.suppress", "/feature", "`feature` or `features`: what to suppress", undefined) : null),
});

const places = ["position", "after", "before"] as const;
const onePlace = (p: { position?: number; after?: string; before?: string }): ErrorBase | null =>
  places.filter((k) => p[k] !== undefined).length === 1 ? null : badParams("timeline.reorder_many", "/position", "exactly one of `position`, `after` and `before`", places.filter((k) => p[k] !== undefined));

export const timelineReorderMany = defineCommand({
  id: "timeline.reorder_many",
  effects: "mutating",
  runs: "entry",
  summary: "Moves features to another place in the history, keeping their order among themselves; refused when one that worked would fail or would stand before what it uses, unless allow_errors.",
  params: object({
    features: array(key(), { min: 1, max: MAX_FEATURES }, "the features to move"),
    position: optional(count(0, 1_000_000, "the place in the timeline as it is now, 0 for before the first feature")),
    after: optional(key("the feature they go after")),
    before: optional(key("the feature they go before")),
    allow_errors: optional(flag("move them even so, and list what broke; default false")),
  }),
  logged: object({ steps, before: nullable(key("the step they go before")) }),
  result: openObject({
    ...mutation,
    features: array(string(), {}, "the features moved, by step id, in their order"),
    position: integer("the place they went to, in the timeline as it was"),
    reordered: flag("false: they were there already, and nothing was added to the log"),
    broken: optional(array(brokenRow, {}, "with allow_errors: the features the move broke")),
    warned: array(warningRow, {}, "the features whose warning the move gave, changed or ended"),
  }),
  supported: ["position, after or before", "a sketch with its edits, an import with its bodies", "allow_errors"],
  rejected: ["active: a feature moved beside one behind the history marker is behind it, and in front otherwise", "a step that is no feature"],
  check: onePlace,
});

export const timelineDependents = defineCommand({
  id: "timeline.dependents",
  effects: "read-only",
  summary: "What deleting a feature would do to the others, tried on a copy: which go with it and which would fail.",
  params: object({ feature: key() }),
  result: object({
    feature: string("the feature's step id"),
    name: string("its name"),
    deleted_with_it: array(object({ feature: string(), name: string() }), {}, "the features that go with it"),
    would_fail: array(brokenRow, {}, "the features that work now and would fail"),
    lost_canvases: optional(array(string(), {}, "the canvases whose picture would lose its place, by step id")),
  }),
  supported: ["a feature by step id or name, a suppressed one too"],
  rejected: [],
  read: (p, doc) => {
    const features = featuresOf(doc.state, doc.folded);
    const f = featureByKey(features, doc.folded, p.feature);
    if ("error" in f) return fail(badParams("timeline.dependents", "/feature", `${FEATURE}: ${f.error}`, p.feature));
    const gone = groupOf(doc.folded, f.id), after = doc.without(gone);
    const was = new Map(doc.state.steps.map((s) => [s.stepId, s.status])), is = new Map(after.steps.map((s) => [s.stepId, s.status]));
    const others = features.filter((x) => x.id !== f.id);
    const withIt = others.filter((x) => gone.has(x.id) || (is.get(x.id) === "retracted" && was.get(x.id) !== "retracted"));
    const canvases = doc.folded.steps.filter((s) => s.command === "canvas.insert" && was.get(s.stepId) === "ok" && is.get(s.stepId) !== "ok").map((s) => s.stepId);
    return ok({
      feature: f.id,
      name: f.name,
      deleted_with_it: withIt.map((x) => ({ feature: x.id, name: x.name })),
      would_fail: newlyBroken(others, doc.folded, doc.state, after, new Set(withIt.map((x) => x.id))).map((b) => ({ ...b })),
      ...(canvases.length ? { lost_canvases: canvases } : {}),
    });
  },
});

/** How far a body measured again may be from the one kept: the kernel gives the same numbers for the same requests. */
const SAME = 1e-6;
const near = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) <= SAME * Math.max(1, Math.abs(a), Math.abs(b)));

export const timelineComputeAll = defineCommand({
  id: "timeline.compute_all",
  effects: "read-only",
  summary: "Builds the whole design again from nothing, using no kept result, and says how many features failed and whether it came out as it is shown.",
  params: object({}),
  result: object({
    features: integer("the features of the timeline, the suppressed ones too"),
    errors: integer("how many of them fail"),
    failed: array(brokenRow, {}, "those that fail"),
    ms: integer("how long it took"),
    same: flag("whether every step and body came out as the design shows them"),
    differs: array(object({ name: string("the step id or the body's name"), was: string("as shown"), now: string("as built from nothing") }), {}, "what came out otherwise"),
  }),
  supported: ["a build that reads nothing of an earlier one", "a history rolled back: what is in front of the marker is built"],
  rejected: ["replacing what is shown: NuoCAD's results are kept by what they are made from, so a kept one is what a new build gives; `differs` says where that did not hold"],
  read: (_p, doc) => {
    const { ms, state, bodies } = doc.rebuilt();
    const features = featuresOf(doc.state, doc.folded);
    const status = new Map(state.steps.map((s) => [s.stepId, s]));
    const failed = features.flatMap((f) => {
      const bad = [...groupOf(doc.folded, f.id)].map((id) => status.get(id)).find((s) => s !== undefined && s.status !== "ok" && s.status !== "retracted");
      return bad ? [{ feature: f.id, name: f.name, error: bad.error ?? `is ${bad.status}` }] : [];
    });
    const differs: { name: string; was: string; now: string }[] = [];
    for (const s of doc.state.steps) {
      const now = status.get(s.stepId)?.status ?? "missing";
      if (now !== s.status) differs.push({ name: s.stepId, was: s.status, now });
    }
    const shape = (m: Measures) => `${m.faces} faces, ${m.edges} edges, ${m.area_mm2} mm², ${m.volume_mm3 === null ? "a surface" : `${m.volume_mm3} mm³`}, from (${m.bbox.min.join(", ")}) to (${m.bbox.max.join(", ")})`;
    const placed = (a: Measures, b: Measures) => (["min", "max"] as const).every((k) => a.bbox[k].every((x, i) => near(x, b.bbox[k][i]!)));
    const shown = new Map([...doc.state.bodies].map(([name, b]) => [name, doc.replayer.measure(b.body)]));
    for (const name of new Set([...shown.keys(), ...bodies.keys()])) {
      const a = shown.get(name), b = bodies.get(name);
      if (a && b && a.faces === b.faces && a.edges === b.edges && near(a.volume_mm3, b.volume_mm3) && near(a.area_mm2, b.area_mm2) && placed(a, b)) continue;
      differs.push({ name, was: a ? shape(a) : "no body", now: b ? shape(b) : "no body" });
    }
    return ok({ features: features.length, errors: failed.length, failed, ms: Math.round(ms), same: differs.length === 0, differs });
  },
});
