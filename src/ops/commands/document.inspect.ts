// document.inspect, document.revision and document.units (upstream crates/engine/src/cmd/inspect.rs `inspect` and
// `revision`, crates/engine/src/cmd/browser.rs `document_units` at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): what the open design holds, in one answer; whether it
// changed; and the unit its lengths are shown in.

import { DESIGN_UNITS, ROOT_COMPONENT } from "../../log/document.js";
import { groupsOf } from "../agent/history.js";
import { ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { FEATURE_KIND_NAMES } from "../replay.js";
import { anyObject, array, count, flag, integer, literal, nullable, object, oneOf, openObject, optional, string, union } from "../schema.js";
import { featuresOf, groupOf } from "../timeline.js";

const undoRows = array(object({ label: string("the command, or `amend`, `retract` or `resolution` of one"), intent: string("why, as the call said"), entries: integer("how many entries of the log one undo takes back") }));

export const documentInspect = defineCommand({
  id: "document.inspect",
  effects: "read-only",
  summary: "What the open design holds: its units, parameters, bodies and timeline with every failure, and what Undo and Redo would do.",
  params: object({
    measure: optional(flag("true: each body with its measures; default false")),
    sketch_counts: optional(flag("true: each sketch with its plane and its numbers of points and constraints")),
    history: optional(flag("true: what edit.undo and edit.redo would take back and bring back, next first")),
    timeline: optional(union([flag(), literal("summary")], "true, false or \"summary\"", "true (default), \"summary\" (only what is not as it should be beside id, name and type) or false (left out)")),
    bodies: optional(union([flag(), literal("names")], "true, false or \"names\"", "true (default), \"names\" or false (left out)")),
    limit: optional(count(1, 1_000_000, "at most this many bodies and this many features")),
    offset: optional(count(0, 1_000_000, "skip this many of each first")),
  }),
  result: object({
    document_id: string("the open design's identity, as document.revision gives it"),
    revision: integer("as expected_revision takes it"),
    name: string("the design's name"),
    units: oneOf(DESIGN_UNITS, "the unit lengths are shown in; every number of a call and an answer is in mm"),
    active_component: string("the component new steps go into, by id"),
    open_sketch: nullable(string(), "the sketch being edited, by step id"),
    components: integer("how many components there are beside the design"),
    parameters: integer("how many parameters it has"),
    conflicts: integer("how many references wait for resolve"),
    bodies: optional(array(union([string(), openObject({ name: string(), feature: string("the step that last built it"), component: string("the component it is in"), solid: flag("false: a surface body"), measures: optional(anyObject("volume_mm3, area_mm2, bbox, center_of_mass, faces and edges")) })], "a name or a body", "a name, or a body"))),
    bodies_total: optional(integer()),
    bodies_truncated: optional(flag()),
    timeline: optional(array(openObject({
      id: string("its step id"),
      name: string("its name in the timeline"),
      type: string("what it is (Sketch, Extrude, Hole, …)"),
      command: optional(string("the command that made it")),
      status: optional(oneOf(["ok", "failed", "conflict", "skipped", "suppressed", "rolled_back"], "rolled_back: behind the history marker, so not there now")),
      component: optional(string("the component it belongs to, where that is not the design itself")),
      error: optional(string("why it is not built")),
      warning: optional(string("what it warns of")),
      suppressed: optional(literal(true)),
      rolled_back: optional(literal(true)),
      plane: optional(anyObject("a sketch's plane: origin, x and y")),
      points: optional(integer("a sketch's points")),
      constraints: optional(integer("a sketch's constraints")),
    }))),
    groups: optional(array(object({ group: string("its id, as timeline.move_to_group takes it"), name: string(), features: array(string(), {}, "its features, by step id, in their order"), contiguous: flag("whether nothing else stands between them") }), {}, "with the timeline: its named groups; absent when it has none")),
    timeline_total: optional(integer()),
    timeline_truncated: optional(flag()),
    offset: optional(integer()),
    truncated: optional(flag("there is more of either")),
    undo_history: optional(undoRows),
    redo_history: optional(undoRows),
  }),
  supported: ["measure, sketch_counts, history", "timeline as summary, bodies as names", "limit and offset"],
  rejected: ["a body's visible: hiding is the view's (view.status, view.visibility), not the design's", "joints (joint.list has them)", "drawings (not ported)"],
  read: (p, doc) => {
    const { state, folded } = doc;
    const offset = p.offset ?? 0, paged = p.limit !== undefined || p.offset !== undefined;
    const page = <T>(all: readonly T[]) => all.slice(offset, p.limit === undefined ? undefined : offset + p.limit);
    const names = [...state.bodies.keys()], shownBodies = page(names);
    const bodies = p.bodies === false ? undefined : shownBodies.map((name) => {
      if (p.bodies === "names") return name;
      const b = state.bodies.get(name)!, m = doc.replayer.measure(b.body);
      return { name, feature: b.step, component: b.component, solid: m.closed, ...(p.measure ? { measures: structuredClone(m) as unknown as Record<string, unknown> } : {}) };
    });
    const features = featuresOf(state, folded), rows = page(features);
    const results = new Map(state.steps.map((s) => [s.stepId, s]));
    const brief = p.timeline === "summary";
    const timeline = p.timeline === false ? undefined : rows.map((f) => {
      const own = results.get(f.id), back = folded.rolledBack?.has(f.id) === true, off = folded.suppressed?.has(f.id) === true, asleep = back ? folded.rolledBack!.get(f.id)! : off;
      // A feature is as its worst step is: a sketch fails with one of its edits, an import with one of its bodies.
      const bad = off ? undefined : [...groupOf(folded, f.id)].map((id) => results.get(id)).find((r) => r !== undefined && r.status !== "ok" && r.status !== "retracted");
      const sketch = p.sketch_counts ? state.sketches.get(f.id) : undefined;
      const component = state.stepComponent.get(f.id) ?? f.step.component ?? ROOT_COMPONENT;
      return {
        id: f.id,
        name: f.name,
        type: FEATURE_KIND_NAMES[f.step.command] ?? f.step.command,
        ...(brief ? {} : { command: f.step.command, status: back ? ("rolled_back" as const) : off ? ("suppressed" as const) : ((bad?.status ?? "ok") as "ok" | "failed" | "conflict" | "skipped") }),
        ...(!brief && component !== ROOT_COMPONENT ? { component } : {}),
        ...(bad ? { error: bad.error ?? `is ${bad.status}` } : {}),
        ...(own?.warning ? { warning: own.warning } : {}),
        ...(asleep ? { suppressed: true as const } : {}),
        ...(back ? { rolled_back: true as const } : {}),
        ...(sketch ? { plane: structuredClone(sketch.frame) as unknown as Record<string, unknown>, points: sketch.model.points.length, constraints: sketch.model.constraints.length } : {}),
      };
    });
    const more = (all: number) => offset + (p.limit ?? all) < all;
    const groups = timeline ? groupsOf(doc) : [];
    const history = p.history ? doc.undoable() : undefined;
    return ok({
      document_id: doc.documentId,
      revision: doc.revision,
      name: state.rootName,
      units: folded.units ?? "mm",
      active_component: doc.activeComponent,
      open_sketch: state.openSketch,
      components: state.components.size,
      parameters: state.parameters.params.length,
      conflicts: state.conflicts.length,
      ...(bodies ? { bodies, ...(paged ? { bodies_total: names.length, bodies_truncated: more(names.length) } : {}) } : {}),
      ...(timeline ? { timeline, ...(paged ? { timeline_total: features.length, timeline_truncated: more(features.length) } : {}) } : {}),
      ...(groups.length ? { groups } : {}),
      ...(paged ? { offset, truncated: (bodies !== undefined && more(names.length)) || (timeline !== undefined && more(features.length)) } : {}),
      ...(history ? { undo_history: history.undo.map((r) => ({ ...r })), redo_history: history.redo.map((r) => ({ ...r })) } : {}),
    });
  },
});

export const documentRevision = defineCommand({
  id: "document.revision",
  effects: "read-only",
  summary: "Which design is open and at which revision, to see whether anything changed without reading it all.",
  params: object({}),
  result: object({
    document_id: string("the open design's identity: new whenever a design is opened or started, also the same file"),
    revision: integer("moves with every change, undo and redo, never with a selection or a view; expected_revision takes it"),
  }),
  supported: ["what expected_revision checks"],
  rejected: ["a counter shared by all designs of a run: it starts anew with each, so compare document_id too"],
  read: (_p, doc) => ok({ document_id: doc.documentId, revision: doc.revision }),
});

export const documentUnits = defineCommand({
  id: "document.units",
  effects: "mutating",
  runs: "entry",
  summary: "Sets the unit the design's lengths are shown in. No size changes: every number of a call stays in mm, and a bare number in an expression too.",
  params: object({ units: oneOf(DESIGN_UNITS, "mm, cm, m, in or ft") }),
  result: openObject({ revision: integer("the design's revision after it"), units: oneOf(DESIGN_UNITS), was: oneOf(DESIGN_UNITS, "the unit before") }),
  supported: ["document.inspect names it, and sketch.export_dxf with units: design follows it"],
  rejected: ["the app's own readouts, which stay in mm", "a bare number read in the design's unit: NuoCAD reads it in mm whatever the unit, so nothing has to be rewritten; write `1 in` for an inch"],
});
