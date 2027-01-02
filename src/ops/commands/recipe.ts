// timeline.inspect, timeline.edit, timeline.rename, timeline.export_script, timeline.paste and body.rename: upstream's ids
// (crates/engine/src/cmd/edit.rs, clipboard.rs, script.rs and browser.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd), with
// interfaces of NuoCAD's own (docs/plans/2027-01-01-shared-agent-operations.md). Upstream's timeline.copy puts features on a
// clipboard, timeline.add lands one written down and timeline.redefine puts a whole definition in place of another: here a
// recipe is a value an agent holds, which timeline.paste lands, and timeline.edit takes values or a whole definition.
// What they do to the design: ../agent/recipe.ts.

import { MAX_ID_CHARS, MAX_INTENT_CHARS, RENAME_COMMAND, ROOT_COMPONENT } from "../../log/document.js";
import { impactShape } from "../agent/impact.js";
import { featuresAsked, recipeOf, stepRecord } from "../agent/recipe.js";
import { RECIPE_FORMAT } from "../agent/recipeFormat.js";
import { componentNameOf } from "../occurrences.js";
import { badParams, fail, ok } from "../errors.js";
import { evaluateField, exprFields } from "../exprFields.js";
import { extensionSchema } from "../paramops.js";
import { noValue } from "../parameters.js";
import { parameterValues } from "../replay.js";
import { defineCommand } from "../registry.js";
import { anyObject, array, count, describe, flag, integer, literal, nullable, number, object, oneOf, openObject, optional, point3, record, string, text } from "../schema.js";
import { makerStep } from "../roles.js";
import { featuresOf, groupOf, usedBy } from "../timeline.js";

const key = (d = "a feature of the timeline, by its step id or its name") => text(MAX_ID_CHARS, d);
const MAX = 1000, MAX_STEPS = 100_000;
const named = object({ feature: string("its step id"), name: string("its name in the timeline") });
const mutation = { revision: integer("the design's revision after the change"), feature: string("the step the change was made to, or the first it made"), warnings: array(string(), {}, "what the steps warned of") };

const recipeStep = object({
  step: text(MAX_ID_CHARS, "its id in the design it came from: other steps of the recipe name it by that"),
  command: text(MAX_ID_CHARS),
  params: anyObject("its values, expressions as texts, as timeline.edit and amend take them; the bodies it names (`targets`, `target`, `tools`, `bodies`, `body`) stay as they were exported, the copy's are changed with timeline.edit"),
  intent: optional(text(MAX_INTENT_CHARS)),
  decided: optional(anyObject("what it settled when it landed: the ids of its curves, the bodies and faces it took. Leave it as it is")),
  owner: optional(text(MAX_ID_CHARS, "the step that made it")),
  local: optional(text(MAX_ID_CHARS)),
  suppressed: optional(literal(true)),
});
const uses = array(object({ step: text(MAX_ID_CHARS), command: text(MAX_ID_CHARS), name: text(MAX_ID_CHARS), body: optional(text(MAX_ID_CHARS, "the body it made")) }), { max: MAX_STEPS }, "the steps outside it that it builds on");
const recipe = describe(object({
  format: literal(RECIPE_FORMAT),
  features: array(object({ feature: text(MAX_ID_CHARS), name: text(MAX_ID_CHARS) }), { max: MAX_STEPS }),
  steps: array(recipeStep, { min: 1, max: MAX_STEPS }, "in the order they are built"),
  parameters: array(object({ name: text(MAX_ID_CHARS), expression: text(4000), unit: optional(text(40)), comment: optional(text(4000)) }), { max: 10_000 }, "the parameters its values read, and those these read"),
  driven: array(object({ name: text(MAX_ID_CHARS), sketch: text(MAX_ID_CHARS), constraint: text(MAX_ID_CHARS) }), { max: 10_000 }, "its dimensions that have a parameter's name"),
  uses,
  files: array(text(200), { max: 1000 }, "the design's files its steps read"),
}), "what timeline.export_script answered, changed or not");

export const timelineInspect = defineCommand({
  id: "timeline.inspect",
  effects: "read-only",
  summary: "What features are made of: every value with its expression and number, the steps behind a feature, what it builds on, what builds on it, its bodies and its state; to change one with timeline.edit.",
  params: object({ features: optional(array(key(), { min: 1, max: MAX }, "default: all, a page at a time")), limit: optional(count(1, 500, "features a page; default 100")), offset: optional(count(0, 1_000_000)) }),
  result: object({
    revision: integer("the design's revision"),
    total: integer("the features asked for, all pages"),
    features: array(object({
      feature: string("its step id"),
      name: string("its name in the timeline"),
      position: integer("its place in the timeline, from 0"),
      command: string("the command it came from: describe_command says what each value is"),
      component: string("the component it is in, \"root\" for the design"),
      component_name: string(),
      status: string("ok, suppressed, or why it is not built: failed, conflict, skipped"),
      error: optional(string()),
      warning: optional(string()),
      group: optional(string("the name of its group in the timeline")),
      definition: anyObject("its values as they are recorded: what timeline.edit changes"),
      inputs: array(object({ value: string("which one, as timeline.edit's `set` names it"), step: string("the step that holds it: the feature's, or an edit of its sketch"), expression: string(), is: nullable(number(), "what it comes to, in mm or degrees; null: it does not"), says: optional(string("of a text: its words")), error: optional(string()) }), {}, "the values given as expressions"),
      steps: array(object({ step: string(), command: string() }), {}, "the steps behind it: a sketch's edits, an import's bodies"),
      uses: array(named, {}, "the features it builds on"),
      used_by: array(named, {}, "the features that build on it"),
      bodies: array(string(), {}, "the bodies it made that are still there"),
    })),
    next_offset: optional(integer()),
  }),
  supported: ["any feature, a suppressed or failed one too", "the values of a sketch's dimensions among `inputs`, each with the step that timeline.edit takes"],
  rejected: [],
  read: (p, doc) => {
    const asked = featuresAsked(doc, "timeline.inspect", p.features);
    if (!asked.ok) return asked;
    const all = featuresOf(doc.state, doc.folded), stored = new Map(doc.stored().steps.map((s) => [s.stepId, s])), ids = new Set(stored.keys());
    const owner = new Map(all.flatMap((f) => [...groupOf(doc.folded, f.id)].map((s) => [s, f] as const))), status = new Map(doc.state.steps.map((s) => [s.stepId, s]));
    const builds = new Map(all.map((f) => [f.id, new Set([...groupOf(doc.folded, f.id)].flatMap((s) => [...usedBy(stored.get(s)!, ids)].flatMap((u) => (owner.has(u) && owner.get(u)!.id !== f.id ? [owner.get(u)!.id] : []))))]));
    const place = new Map(all.map((f, i) => [f.id, i])), name = (id: string) => ({ feature: id, name: all[place.get(id)!]!.name });
    const values = parameterValues(doc.state), from = p.offset ?? 0, page = asked.value.slice(from, from + (p.limit ?? 100));
    return ok({
      revision: doc.revision,
      total: asked.value.length,
      features: page.map((f) => {
        const group = [...groupOf(doc.folded, f.id)], own = stored.get(f.id)!, home = doc.state.stepComponent.get(f.id) ?? own.component ?? ROOT_COMPONENT, r = status.get(f.id), bad = group.map((s) => status.get(s)).find((s) => s && s.status !== "ok" && s.status !== "retracted") ?? r;
        return {
          feature: f.id,
          name: f.name,
          position: place.get(f.id)!,
          command: own.command,
          component: home,
          component_name: componentNameOf(doc.state, home),
          status: doc.folded.suppressed?.has(f.id) ? "suppressed" : (bad?.status ?? "ok"),
          ...(bad?.error !== undefined ? { error: bad.error } : {}),
          ...(r?.warning !== undefined ? { warning: r.warning } : {}),
          ...[...(doc.folded.groups?.values() ?? [])].filter((g) => g.steps.has(f.id)).map((g) => ({ group: g.name }))[0],
          definition: stepRecord(own, doc.folded).params,
          inputs: group.flatMap((s) => {
            const st = stored.get(s)!;
            return exprFields(st.command, st.params, extensionSchema).map((x) => {
              const v = evaluateField(x.text, x.kind, (n) => values.values.get(n) ?? noValue(values, n), x.variable);
              return { value: x.pointer.slice(1).replace(/\//g, "."), step: s, expression: x.text, is: v.ok && typeof v.value === "number" ? v.value : null, ...(v.ok && typeof v.value === "object" && "words" in v.value ? { says: v.value.words } : {}), ...(v.ok ? {} : { error: v.error }) };
            });
          }),
          steps: group.map((s) => ({ step: s, command: stored.get(s)!.command })),
          uses: [...builds.get(f.id)!].sort((a, b) => place.get(a)! - place.get(b)!).map(name),
          used_by: all.filter((x) => builds.get(x.id)!.has(f.id)).map((x) => name(x.id)),
          bodies: [...doc.state.bodies].filter(([, b]) => group.includes(makerStep(b.maker))).map(([n]) => n),
        };
      }),
      ...(from + page.length < asked.value.length ? { next_offset: from + page.length } : {}),
    });
  },
});

export const timelineExportScript = defineCommand({
  id: "timeline.export_script",
  effects: "read-only",
  summary: "Features as a recipe: their steps, expressions and parameters as data, to keep, change and land again with timeline.paste, here or in another design.",
  params: object({
    features: optional(array(key(), { min: 1, max: MAX }, "default: every feature")),
    build_on: optional(oneOf(["list", "include"], "the features these build on, and those that made the bodies they change: \"include\" brings them in too, so the recipe stands on its own; \"list\" (the default) names them in `uses`")),
  }),
  result: object({ revision: integer("the design's revision"), recipe }),
  supported: ["everything a feature holds: a sketch with its curves, constraints and dimensions, picks by step and role, expressions, the parameters they read"],
  rejected: ["components and placements: component.extract gives a component as a design of its own", "joints, views, looks and materials"],
  read: (p, doc) => {
    const asked = featuresAsked(doc, "timeline.export_script", p.features);
    if (!asked.ok) return asked;
    if (!asked.value.length) return fail(badParams("timeline.export_script", "/features", "features: the design has none", p.features));
    const r = recipeOf({ state: doc.state, folded: doc.folded, stored: doc.stored(), answered: doc.answered() }, "timeline.export_script", asked.value, p.build_on === "include");
    return r.ok ? ok({ revision: doc.revision, recipe: r.value as never }) : r;
  },
});

export const timelinePaste = defineCommand({
  id: "timeline.paste",
  effects: "mutating",
  runs: "others",
  summary: "Copies features, or lands a recipe from timeline.export_script: the steps under ids and names of their own, moved if asked, at a place in the timeline; all of it builds, or nothing stays.",
  params: object({
    features: optional(array(key(), { min: 1, max: MAX }, "features of this design to copy, in one call")),
    recipe: optional(recipe),
    uses: optional(record(text(MAX_ID_CHARS), MAX_STEPS, "for what the recipe builds on and does not hold: its step id there, and the step or feature here that takes its place")),
    parameters: optional(oneOf(["refuse", "keep_ours", "rename"], "where a parameter of the recipe has another expression here: refuse (default), keep_ours (the copies follow this design's) or rename (the recipe's comes in under a name of its own)")),
    component: optional(key("the component they go in, by id or name, \"root\" for the design; default the active one")),
    translate: optional(point3("how far the copies stand from the originals, mm in the world")),
    before: optional(key("the feature they go before; default the end")),
    after: optional(key("the feature they go after")),
  }),
  result: openObject({
    ...mutation,
    features: array(object({ feature: string(), name: string(), from: string("the original's step id") }), {}, "the copies"),
    steps: record(string(), MAX_STEPS, "each step of the recipe: the id of its copy"),
    bodies: record(string(), MAX_STEPS, "each body of the originals: what its copy is called"),
    parameters: object({ added: array(string()), renamed: record(string(), MAX_STEPS), kept_ours: array(string()) }),
    impact: impactShape,
  }),
  supported: ["references among the copied features go to the copies, all others stay", "a feature that changes a body not copied with it changes that body again", "a recipe of this or another design, its steps and values changed first if need be"],
  rejected: ["components and placements (component.paste_new, occurrence.copy)", "`translate` of a step that stands by itself at a place, other than a sketch, a basic solid or a hole, of a sketch with 3D curves or tied to the design's origin, of what takes its shape from something not copied, and, where the copy turns, of a bevel of two sizes"],
  check: (p) => {
    if ((p.features === undefined) === (p.recipe === undefined)) return badParams("timeline.paste", "/features", "exactly one of `features` and `recipe`", p.features);
    if (p.features && p.uses) return badParams("timeline.paste", "/uses", "only with `recipe`", p.uses);
    return p.before !== undefined && p.after !== undefined ? badParams("timeline.paste", "/after", "absent with `before`", p.after) : null;
  },
});

export const timelineEdit = defineCommand({
  id: "timeline.edit",
  effects: "mutating",
  runs: "others",
  summary: "Changes values of one or more features, or puts a whole new definition in a feature's place, as one change: its id, its place and what refers to it stay, and nothing stays where it breaks another.",
  params: object({
    edits: array(object({
      feature: key("a feature by its step id or name, or any step by its id, as a dimension of a sketch (timeline.inspect lists them)"),
      set: optional(anyObject("the values to change, others stay: {\"distance\": \"2 * wall\"}; a nested one with dots: {\"plane.offset\": 8}; null takes one out")),
      definition: optional(anyObject("all its values anew: one that is not here goes")),
    }), { min: 1, max: MAX }, "done in this order"),
    allow_errors: optional(flag("make the change also where another feature then fails or a reference, joint or requirement no longer holds; default false")),
  }),
  result: openObject({ ...mutation, edited: array(object({ feature: string(), name: string(), changed: array(string(), {}, "the values that are otherwise now") })), impact: impactShape }),
  supported: ["every value amend takes, expressions too", "several features that only fit together changed in one call"],
  rejected: ["another command in the feature's place: timeline.delete it and make the other, with `before` or timeline.reorder_many", "what amend does not change: parameters (parameters.change), looks, materials, placements"],
  check: (p) => {
    const i = p.edits.findIndex((e) => (e.set === undefined) === (e.definition === undefined));
    return i < 0 ? null : badParams("timeline.edit", `/edits/${i}`, "exactly one of `set` and `definition`", p.edits[i]);
  },
});

export const timelineRename = defineCommand({
  id: RENAME_COMMAND,
  effects: "mutating",
  runs: "entry",
  summary: "Gives features names of their own in the timeline, which calls may name them by.",
  params: object({ names: array(object({ feature: key(), name: text(200, "a name no other feature has") }), { min: 1, max: MAX }, "features and the names they are to have, all at once: two may swap theirs") }),
  logged: object({ names: record(text(MAX_ID_CHARS), MAX_STEPS) }),
  result: openObject({ ...mutation, renamed: array(object({ feature: string(), was: string(), name: string() })) }),
  supported: ["every feature; a sketch, plane, axis or point takes the name as its own, which references by name then use"],
  rejected: ["a body's name: body.rename"],
});

export const bodyRename = defineCommand({
  id: "body.rename",
  effects: "mutating",
  runs: "others",
  summary: "Gives a body another name; every feature, requirement and look that refers to it stays on it.",
  params: object({ body: key("the body, by its name"), name: text(MAX_ID_CHARS, "a name no other body has") }),
  result: openObject({ ...mutation, body: string("its name now"), was: string(), maker: string("the step that made it, which the name does not change") }),
  supported: ["a body of any step that names what it makes: solids, surfaces, imports, pieces of a split, one copy of a pattern"],
  rejected: ["one placement of a body: occurrence names are component.rename's"],
});
