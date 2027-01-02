// edit.try and the commands that rework the history for an agent: timeline.delete, timeline.roll_to and
// timeline.move_to_group. Their ids are upstream's (crates/engine/src/cmd/edit.rs and crates/engine/src/cmd/browser.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd), their interfaces NuoCAD's own (docs/plans/2027-01-01-agent-command-interfaces.md):
// upstream's act on the selection and a marker in the history, these on features named in the call, and each says what a
// change does before it stays. What they do to the design: ../agent/history.ts.

import { MAX_ID_CHARS, GROUP_COMMAND } from "../../log/document.js";
import type { TrialCall } from "../agent/host.js";
import { stepsAfter } from "../agent/history.js";
import { brokenFeature, harmOf, impactOf, impactShape, measuresOf, measuresShape, namedFeature } from "../agent/impact.js";
import { compareResults, resultsOf, savedResults } from "../agent/saved.js";
import { deviationShape } from "../agent/snapshot.js";
import { DESIGN_ASSET } from "../assets.js";
import { badParams, conflict, fail, ok, type ErrorBase } from "../errors.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, count, flag, integer, literal, nullable, object, oneOf, openObject, optional, string, text } from "../schema.js";
import { designFingerprint } from "../exportStamp.js";
import { featureByKey, featuresOf, groupOf } from "../timeline.js";

const FEATURE = "a feature of the timeline, by its step id or its name";
const key = (description = FEATURE) => text(MAX_ID_CHARS, description);
const MAX_FEATURES = 1000;

const refusal = openObject({ code: string(), what: string("why it is refused"), recovery: string("what would do"), context: anyObject("what the refusal names, a `pointer` into the params among it") });
const trialStep = object({ id: text(MAX_ID_CHARS, "a command that changes the design"), params: optional(anyObject("the command's params")), intent: optional(text(2000)) });

export const editTry = defineCommand({
  id: "edit.try",
  own: true,
  effects: "read-only",
  summary: "Runs a change on a copy of the design and says whether it would land and what it would do to bodies, features, references, requirements and sketches; the design stays as it is.",
  params: object({
    id: optional(text(MAX_ID_CHARS, "a command to run, as execute takes it, with `params`")),
    params: optional(anyObject("the command's params, or with `amend` the step's")),
    steps: optional(array(trialStep, { min: 1, max: 200 }, "several commands as one change, as batch takes them (`$0` names what step 0 made)")),
    amend: optional(key("a step to change the params of, as amend takes it, by its id")),
    current_names: optional(flag("with amend: read body and edge names as they are now")),
    retract: optional(key("a step to take out, as retract takes it, by its id")),
    weaken: optional(object({ reason: text(2000) }, "with retract of a requirement that is not met")),
    resolve: optional(text(1000, "a conflict to answer, by its key, with `choice`")),
    choice: optional(anyObject("with resolve: {retract: true} or {rebind: {step, role}}")),
    expected_revision: optional(count(0, Number.MAX_SAFE_INTEGER, "refuse the trial when the design is not at this revision")),
  }),
  result: object({
    revision: integer("the revision it was tried on: give it as expected_revision when applying"),
    document_id: string("the design it was tried on"),
    would: oneOf(["land", "land_unbuilt", "refuse"], "what the call would do now; land_unbuilt: it lands as a step that builds nothing, which `impact` explains"),
    error: optional(refusal),
    file_warnings: optional(array(string(), {}, "what the MCP server left out or changed of a file the call names")),
    harm: flag("whether it breaks a feature or another step, leaves a reference open or fails a requirement"),
    result: optional(anyObject("what the call would answer. Ids of steps it makes are made anew when it lands")),
    impact: impactShape,
    apply: object({ tool: oneOf(["execute", "batch", "amend", "retract", "resolve"]), arguments: anyObject("the call that applies it; add your intent") }, "how to make this change"),
  }),
  supported: ["a command, several as one change, an amend, a retract or a resolve", "files a command names, as execute reads them", "expected_revision"],
  rejected: ["undo and redo: document.inspect with history says what they do", "a checkpoint, which builds nothing", "commands that write files or leave the design as it is"],
  check: (p) => {
    const ways = (["id", "steps", "amend", "retract", "resolve"] as const).filter((k) => p[k] !== undefined);
    if (ways.length !== 1) return badParams("edit.try", "/id", "exactly one of `id`, `steps`, `amend`, `retract` and `resolve`", ways);
    const way = ways[0]!;
    const only = (k: "params" | "current_names" | "weaken" | "choice", ...of: string[]): ErrorBase | null => (p[k] !== undefined && !of.includes(way) ? badParams("edit.try", `/${k}`, `absent with ${way}: it goes with ${of.join(" or ")}`, p[k]) : null);
    if (way === "resolve" && p.choice === undefined) return badParams("edit.try", "/choice", "the answer: {retract: true} or {rebind: {step, role}}", undefined);
    if (way === "amend" && p.params === undefined) return badParams("edit.try", "/params", "the params to change", undefined);
    return only("params", "id", "amend") ?? only("current_names", "amend") ?? only("weaken", "retract") ?? only("choice", "resolve");
  },
  read: (p, doc) => {
    if (p.expected_revision !== undefined && p.expected_revision !== doc.revision) return fail(conflict(p.expected_revision, doc.revision, [], 0));
    const call: TrialCall = p.id !== undefined ? { tool: "execute", id: p.id, params: p.params ?? {} }
      : p.steps ? { tool: "batch", steps: p.steps.map((s) => ({ command: s.id, ...(s.params ? { params: s.params } : {}), ...(s.intent ? { intent: s.intent } : {}) })) }
      : p.amend !== undefined ? { tool: "amend", step_id: p.amend, params: p.params ?? {}, ...(p.current_names !== undefined ? { current_names: p.current_names } : {}) }
      : p.retract !== undefined ? { tool: "retract", step_id: p.retract, ...(p.weaken ? { weaken: p.weaken } : {}) }
      : { tool: "resolve", conflict_key: p.resolve!, choice: p.choice! };
    const { tool, ...args } = call;
    const sent = call.tool === "batch" ? { steps: p.steps!.map((s) => ({ ...s })) } : args;
    return doc.aside((copy) => {
      const before = copy.now(), r = copy.call(call), impact = impactOf(before, copy.now(), doc.replayer);
      const { operationId: _id, revision: _revision, head: _head, ...answer } = r.ok ? (structuredClone(r.value) as unknown as Record<string, unknown>) : {};
      void _id, void _revision, void _head;
      return ok({
        revision: doc.revision,
        document_id: doc.documentId,
        would: !r.ok ? ("refuse" as const) : r.value.evaluation.status === "ok" || r.value.evaluation.status === "retracted" ? ("land" as const) : ("land_unbuilt" as const),
        ...(r.ok ? { result: answer } : { error: { code: r.error.code, what: r.error.what, recovery: r.error.recovery, context: structuredClone(r.error.context) as Record<string, unknown> } }),
        harm: harmOf(impact),
        impact,
        apply: { tool, arguments: { ...structuredClone(sent), expected_revision: doc.revision, expected_document: doc.documentId } as Record<string, unknown> },
      });
    });
  },
});

const mutation = {
  revision: integer("the design's revision after the change"),
  feature: string("the step or entry the change is known by"),
  warnings: array(string()),
};
const because = object({ feature: string("its step id"), name: string(), because: string() });

export const timelineDelete = defineCommand({
  id: "timeline.delete",
  effects: "mutating",
  runs: "others",
  summary: "Deletes features as one undo step. What builds on them decides: refused (the default, naming each), deleted too, or kept though it fails.",
  params: object({
    features: array(key(), { min: 1, max: MAX_FEATURES }, "the features to delete"),
    dependents: optional(oneOf(["refuse", "delete", "keep_failing"], "what becomes of features that fail without them, and of suppressed or failing ones that name them. \"refuse\" (default): nothing is deleted, and the refusal holds the whole impact; \"delete\": they go too, one after the other until nothing fails; \"keep_failing\": they stay, unbuilt, for an amend or resolve")),
  }),
  result: openObject({
    ...mutation,
    deleted: array(namedFeature, {}, "the features asked for"),
    also_deleted: array(because, {}, "those that went with them, each with why"),
    also_deleted_steps: array(object({ step: string(), command: string(), because: string() }), {}, "steps that are no feature (a look, a canvas) and went too"),
    survivors: array(object({ feature: string(), name: string(), used: array(string(), {}, "what it used that is gone") }), {}, "features that used something deleted and are built all the same: look at whether that is meant"),
    unbuilt: array(object({ feature: string(), name: string(), used: array(string(), {}, "what it uses that is gone"), why: string("suppressed, or why it failed before") }), {}, "with \"keep_failing\": features that were not built before either and use something deleted, so they can't be built again as they are"),
    impact: impactShape,
  }),
  supported: ["features by step id or name; a sketch with its edits, an import with its bodies", "edit.try with the same params says what it does without doing it", "one undo brings all of it back"],
  rejected: ["upstream's delete of the selection", "groups: name the features of one (document.inspect lists them)", "a step that is no feature: retract takes it out", "a requirement left failing: it is listed in `impact`, and retract with a reason takes it out"],
});

export const timelineMoveToGroup = defineCommand({
  id: GROUP_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Puts features into a named group of the timeline. Where others stand between them it asks first: reorder the history, which changes what is built on what, or keep the order.",
  params: object({
    features: array(key(), { min: 1, max: MAX_FEATURES }, "the features"),
    group: optional(nullable(key("a group by its id, or by its name"), "absent: a new one, called `name`; null: takes the features out of their groups")),
    name: optional(text(200, "the new group's name, or the group's new name")),
    order: optional(oneOf(["refuse", "reorder", "keep"], "where other features stand between the group's: \"refuse\" (default) changes nothing and says what a reorder would move and do; \"reorder\" moves them together where nothing breaks; \"keep\" groups them where they are")),
  }),
  logged: object({ steps: array(key("a step"), { min: 1, max: 1_000_000 }), group: nullable(key("the group's id")), name: optional(text(200)) }),
  result: openObject({
    ...mutation,
    group: nullable(string("the group's id")),
    name: optional(string()),
    members: array(string(), {}, "the group's features in the order they are built, by step id"),
    contiguous: optional(flag("whether nothing else stands between them")),
    evaluation_order: oneOf(["unchanged", "changed"], "whether the design is now built in another order"),
    moved: optional(object({ features: array(string()), from: integer("the place in the timeline of the group's first feature before"), to: integer("the place the moved ones start at now") })),
    impact: optional(impactShape),
  }),
  supported: ["a new group, one there is, or none (null)", "a group's new name", "a group in document.inspect, with its features"],
  rejected: ["groups inside groups", "a group as a thing to suppress or delete: name its features"],
  check: (p) => (p.group === null && p.name !== undefined ? badParams(GROUP_COMMAND, "/name", "absent with group: null, which leaves no group to name", p.name) : null),
});

export const timelineRollTo = defineCommand({
  id: "timeline.roll_to",
  effects: "read-only",
  summary: "Builds the design up to a point of its history, on a copy, and says what it holds there, where it first fails, and what any other read answers there; the design and its head stay.",
  params: object({
    after: optional(key("build up to and with this feature")),
    before: optional(key("build up to this feature, without it")),
    position: optional(count(0, 1_000_000, "build this many features (0: none)")),
    first_failure: optional(literal(true, "build up to the first feature that fails, without it")),
    read: optional(object({ id: text(MAX_ID_CHARS, "a read-only command"), params: optional(anyObject("its params")) }, "a read to answer there, as the read tool takes it")),
  }),
  result: object({
    revision: integer("the design's revision, which stays"),
    head: integer("where its history stands, which stays"),
    position: integer("how many features are built, in the timeline's order"),
    features: integer("how many the timeline has"),
    last: nullable(namedFeature, "the last feature built; null: none"),
    next: nullable(namedFeature, "the first not built; null: it is built whole"),
    bodies: array(object({ body: string("its name there"), maker: string("the step that made it"), component: string(), last_changed_by: string("the step that last built it"), measures: measuresShape })),
    failed: array(brokenFeature, {}, "the features up to there that are not built"),
    first_failure: nullable(object({ feature: string(), name: string(), position: integer("its place in the timeline"), error: string() }), "the first feature of the whole timeline that is not built; null: every one is"),
    read: optional(object({ id: string(), ok: flag(), value: optional(anyObject("its answer")), error: optional(refusal) })),
  }),
  supported: ["after, before, position or first_failure", "suppressed features, which count as places and stay left out", "parameters with the values they have now, wherever the history sets them"],
  rejected: ["a marker that stays in the history: nothing is rolled back for the others who work on the design", "a feature in the middle of a sketch's edits: a sketch counts as it is now"],
  check: (p) => {
    const ways = (["after", "before", "position", "first_failure"] as const).filter((k) => p[k] !== undefined);
    return ways.length === 1 ? null : badParams("timeline.roll_to", "/after", "exactly one of `after`, `before`, `position` and `first_failure`", ways);
  },
  read: (p, doc) => {
    const ID = "timeline.roll_to", features = featuresOf(doc.state, doc.folded), status = new Map(doc.state.steps.map((s) => [s.stepId, s]));
    const failure = (f: (typeof features)[number], of = status, folded = doc.folded) => (folded.suppressed?.has(f.id) ? undefined : [...groupOf(folded, f.id)].map((s) => of.get(s)).find((s) => s !== undefined && s.status !== "ok" && s.status !== "retracted"));
    const firstAt = features.findIndex((f) => failure(f) !== undefined);
    let slot: number;
    if (p.position !== undefined) {
      if (p.position > features.length) return fail(badParams(ID, "/position", `0 to ${features.length}, the features of the timeline`, p.position));
      slot = p.position;
    } else if (p.first_failure) slot = firstAt < 0 ? features.length : firstAt;
    else {
      const k = p.after !== undefined ? "after" : "before", f = featureByKey(features, doc.folded, p[k]!);
      if ("error" in f) return fail(badParams(ID, `/${k}`, `${FEATURE}: ${f.error}`, p[k]));
      slot = features.indexOf(f) + (k === "after" ? 1 : 0);
    }
    const named = (f: (typeof features)[number] | undefined) => (f ? { feature: f.id, name: f.name } : null);
    return doc.aside((copy) => {
      const out = stepsAfter(doc, new Set(features.slice(0, slot).map((f) => f.id)), features[slot]?.id ?? null);
      if (out.length) copy.leaveOut(out);
      const { state, folded } = copy.now(), is = new Map(state.steps.map((s) => [s.stepId, s]));
      const answer = p.read ? copy.read(p.read.id, p.read.params ?? {}) : undefined;
      return ok({
        revision: doc.revision,
        head: doc.head,
        position: slot,
        features: features.length,
        last: named(features[slot - 1]),
        next: named(features[slot]),
        bodies: [...state.bodies].map(([body, b]) => ({ body, maker: b.maker, component: b.component, last_changed_by: b.step, measures: measuresOf(doc.replayer.measure(b.body)) })),
        failed: features.slice(0, slot).flatMap((f) => {
          const bad = failure(f, is, folded);
          return bad ? [{ feature: f.id, name: f.name, error: bad.error ?? `is ${bad.status}` }] : [];
        }),
        first_failure: firstAt < 0 ? null : { feature: features[firstAt]!.id, name: features[firstAt]!.name, position: firstAt, error: failure(features[firstAt]!)!.error ?? `is ${failure(features[firstAt]!)!.status}` },
        ...(answer ? { read: { id: p.read!.id, ok: answer.ok, ...(answer.ok ? { value: structuredClone(answer.value) as Record<string, unknown> } : { error: { code: answer.error.code, what: answer.error.what, recovery: answer.error.recovery, context: structuredClone(answer.error.context) as Record<string, unknown> } }) } } : {}),
      });
    });
  },
});


const designFile = (description: string) => text(1000, description);
const isDesign = (id: string, v: string | undefined): ErrorBase | null => (v === undefined || DESIGN_ASSET.test(v) ? null : badParams(id, "/design", "a design file (.nuocad, or a .jsonl log): a path the MCP server may read, which it makes an asset of, assets/<sha256>.nuocad", v));
const nullableMeasures = nullable(measuresShape);

export const timelineResults = defineCommand({
  id: "timeline.results",
  own: true,
  effects: "read-only",
  summary: "What the design's bodies come out as now, for file.save to keep with the file: each with its measures and, when asked, its exact shape, and the history they came of.",
  params: object({ shapes: optional(flag("true: each exact body's shape too, as a STEP file in base64; default false")) }),
  result: object({
    format: string(),
    revision: integer(),
    history: string("the fingerprint of the history that leads to it, SHA-256"),
    failed: array(string(), {}, "the steps that are not built"),
    bodies: array(object({ maker: string("the step that made it"), body: string(), component: string(), step: string("the step that last built it"), measures: measuresShape, shape: optional(string("base64")) })),
  }),
  supported: ["measures of every body", "shapes of exact bodies"],
  rejected: ["a mesh body's shape, which its own file holds"],
  read: (p, doc) => ok(resultsOf(doc, p.shapes === true) as never),
});

export const timelineCompareSaved = defineCommand({
  id: "timeline.compare_saved",
  own: true,
  effects: "read-only",
  summary: "The bodies a file was saved with beside those the history gives when it is built again from nothing: the same, different, or missing on either side.",
  params: object({ design: optional(designFile("the design file, saved with file.save and `results`; default the open design's own file")) }),
  result: object({
    revision: integer("the open design's revision"),
    saved: object({ revision: integer("the revision the results are of"), nuocad: optional(string("the version that built them")), with_shapes: flag("whether the save holds shapes, which timeline.use_rebuilt can take") }),
    of: oneOf(["this_state", "earlier_state"], "whether the results are of the design as it is now; of an earlier state, they are compared with that state built again"),
    bodies: array(object({
      body: string("its name"),
      maker: string("the step that made it, which names it for timeline.use_rebuilt"),
      status: oneOf(["same", "differs", "missing_in_rebuilt", "missing_in_saved"]),
      saved: nullableMeasures,
      rebuilt: nullableMeasures,
      has_shape: flag("whether the save holds its shape"),
      why: optional(string("for one missing in the rebuilt design: why its step is not built")),
    })),
    newly_failing: array(string(), {}, "steps that are not built now and were when it was saved"),
    agree: flag("whether every body is the same and no step fails newly"),
    compared_by: literal("measures", "volume, area, box, and the numbers of faces and edges, to 1e-6: equal measures are strong evidence of an equal shape and no proof of one"),
  }),
  supported: ["bodies missing on either side", "results of an earlier state of this design"],
  rejected: ["a file whose history is another design's", "a file saved without results"],
  check: (p) => isDesign("timeline.compare_saved", p.design),
  read: (p, doc) => {
    const ID = "timeline.compare_saved", bytes = p.design === undefined ? undefined : doc.designBytes(p.design);
    if (!bytes) return fail(badParams(ID, "/design", "the design file to compare with: none is known here", p.design));
    const saved = savedResults(bytes);
    if ("error" in saved) return fail(badParams(ID, "/design", `a design file saved with its results: ${saved.error}`, p.design));
    const now = doc.logAt({}, "", "now");
    if (!now.ok) return now;
    const current = designFingerprint(now.value.log.path()) === saved.history;
    let state = doc.state, measured: ReadonlyMap<string, ReturnType<typeof doc.replayer.measure>>;
    if (current) {
      const again = doc.rebuilt();
      state = again.state;
      measured = again.bodies;
    } else {
      const then = saved.revision <= now.value.log.revision ? doc.logAt({ revision: saved.revision }, "", "saved") : null;
      if (!then?.ok || designFingerprint(then.value.log.path()) !== saved.history) return fail(badParams(ID, "/design", "a file of this design: its results are of a history this design does not have", p.design));
      const built = doc.designAt({ revision: saved.revision }, "", "saved");
      if (!built.ok) return built;
      state = built.value.state;
      measured = new Map([...state.bodies].map(([name, b]) => [name, doc.replayer.measure(b.body)]));
    }
    const rows = compareResults(saved, state, measured), had = new Set(saved.failed);
    const failing = state.steps.filter((s) => s.status !== "ok" && s.status !== "retracted" && !had.has(s.stepId)).map((s) => s.stepId);
    return ok({
      revision: doc.revision,
      saved: { revision: saved.revision, ...(saved.nuocad !== undefined ? { nuocad: saved.nuocad } : {}), with_shapes: saved.bodies.some((b) => b.shape !== undefined) },
      of: current ? ("this_state" as const) : ("earlier_state" as const),
      bodies: rows.map(({ why, ...r }) => ({ ...r, saved: r.saved && measuresOf(r.saved), rebuilt: r.rebuilt && measuresOf(r.rebuilt), ...(why ? { why } : {}) })),
      newly_failing: failing,
      agree: failing.length === 0 && rows.every((r) => r.status === "same"),
      compared_by: "measures" as const,
    });
  },
});

export const timelineUseRebuilt = defineCommand({
  id: "timeline.use_rebuilt",
  effects: "mutating",
  runs: "others",
  summary: "Chooses, body by body, between what the history gives now and what the file was saved with; timeline.compare_saved shows both. One undo step.",
  params: object({
    use: oneOf(["rebuilt", "saved"], "\"rebuilt\": the history's own bodies, in place of any taken from a save before; \"saved\": the shapes of the save, kept as imports that say where they came from"),
    bodies: optional(array(key("a body, by name or by the step that made it"), { min: 1, max: 1000 }, "which; needed with saved, default with rebuilt every one taken from a save")),
    design: optional(designFile("with saved: the design file, saved with `results: \"shapes\"`; default the open design's own file")),
  }),
  result: openObject({
    ...mutation,
    use: oneOf(["rebuilt", "saved"]),
    adopted: array(openObject({ body: string("its name now"), maker: string("the step that made the history's body"), step: optional(string("with saved: the step that holds the saved shape")), was: optional(string("with saved: how the two differed")) })),
    rebuilt_already: array(string(), {}, "with rebuilt: the named bodies that were the history's own"),
    not_carried: array(string(), {}, "with saved: a material or look that could not be given to the saved shape"),
    impact: impactShape,
  }),
  supported: ["a body the history no longer builds, brought back from the save", "going back to the history's body", "only results of exactly this state of the design"],
  rejected: ["a choice for all without a look at each: `bodies` names them", "references to faces of a body replaced by its saved shape: they stay with the history's body, and `impact` lists those left open", "a mesh body"],
  check: (p) => isDesign("timeline.use_rebuilt", p.design) ?? (p.design !== undefined && p.use !== "saved" ? badParams("timeline.use_rebuilt", "/design", "absent unless use is saved", p.design) : null),
});

const logRow = object({ revision: integer("the revision it made"), change: string("the command, or the amend, retract or resolution of one"), intent: string() });

export const fileRevertSaved = defineCommand({
  id: "file.revert_saved",
  effects: "mutating",
  runs: "others",
  summary: "Goes back to the design as its file holds it, or to one of its own revisions, and says what that sets aside. Nothing is lost: the answer names the call that brings it back.",
  params: object({
    design: optional(designFile("the design file to go back to; default the open design's own file, unless `revision` is given alone")),
    revision: optional(count(0, Number.MAX_SAFE_INTEGER, "the revision to go back to: of this design, or with `design` of that file")),
  }),
  result: openObject({
    revision: integer("the design's revision after it: going back is a change too"),
    at: object({ design: optional(string()), revision: integer("the revision it is now as") }),
    already_there: flag("true: it was so already, and nothing changed"),
    shares_history: oneOf(["whole", "part", "none"], "how much of the file's history this design has: part where both went on from the same steps, none for a design of another origin"),
    set_aside: array(logRow, {}, "the changes the design no longer has, earliest first"),
    set_aside_count: integer(),
    brought_back: array(logRow, {}, "the changes it has again, or from the file"),
    brought_back_count: integer(),
    impact: impactShape,
    recover: optional(object({ tool: literal("execute"), id: string(), params: anyObject("") }, "the call that brings back what was set aside, now or after further changes")),
  }),
  supported: ["edit.try with the same params: what it would set aside, without doing it", "a file another program changed since", "a stale revision, refused", "undo and redo"],
  rejected: ["changes of the view and of the section on show, which are no part of the design"],
  check: (p) => isDesign("file.revert_saved", p.design),
});

export const bodyRemoveHistory = defineCommand({
  id: "body.remove_history",
  effects: "mutating",
  runs: "others",
  summary: "Keeps a body's exact shape as a body of its own that reads nothing of its history, with where it came from and what it no longer follows; the original stays as it is.",
  params: object({
    body: key("the body, by name"),
    name: optional(text(MAX_ID_CHARS, "the copy's name; default the body's with \" copy\"")),
    component: optional(key("the component the copy goes into, by id, or \"root\"; default the body's own. It keeps its coordinates there")),
  }),
  result: openObject({
    ...mutation,
    body: string("the copy's name"),
    component: string(),
    measures: measuresShape,
    deviation: deviationShape,
    provenance: object({ body: string(), maker: string("the step that made the original"), step: string("the step that last built it"), revision: integer("the revision it was copied at") }),
    no_longer_reads: object({
      features: array(namedFeature, {}, "the features the original is built by"),
      parameters: array(string(), {}, "the parameters their values read"),
      files: array(string(), {}, "the files they read, by asset"),
      other_steps: array(object({ step: string(), command: string() }), {}, "other steps they build on"),
    }, "what changes the original and no longer the copy"),
    stays_with_original: object({ features: array(namedFeature), requirements: array(string()) }, "what builds on or checks the original, and goes on doing so"),
  }),
  supported: ["solids and surface bodies, with their material and looks", "the copy's faces and edges as references for later steps", "the step's `provenance`, which the file keeps"],
  rejected: ["a mesh body: its triangles have no history to remove", "upstream's replacement of the body in place: the parametric original is kept; timeline.delete or solid.remove takes it out when that is meant"],
});
