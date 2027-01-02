// The registry's read path through DesignOps (docs/plans/2026-11-21-agent-interface.md, stage 1, criteria 1 and 4):
// read(id, params) looks a command up, refuses an unknown id with the nearest and a mutation at /id, validates against
// the definition's schema, resolves the sketch reference, and answers; execute refuses a read; listCommands lists the
// new reads; the overlay carries the generated schemas.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { DEFINITIONS, REGISTRY } from "../src/ops/commands/index.js";
import { badParams, ok } from "../src/ops/errors.js";
import { defineCommand, type AnyCommandDef } from "../src/ops/registry.js";
import { bodyRef, object, optional, sketchRef, text, toJsonSchema, validate } from "../src/ops/schema.js";
import { registryTakesExpressions, withExpressionsJson } from "../src/ops/exprFields.js";
import { bracket, box, kernel, meta, must, refused, solver } from "./support.js";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("read(id, params)", () => {
  // Value: protects=read answers the four registry reads, an unknown id is UnknownCommand naming the nearest, a mutating
  // id is BadParams at /id, and reads append nothing; fails_when=read falls through to execute (a mutation without meta),
  // or a typo is answered as BadParams without the nearest id; why_new=read is new; seam=DesignOps.read;
  // no_claim=what each read answers (tests/sketch-inspect.test.ts).
  it("answers the four reads and refuses the rest", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { name: "Plate" });
    const revision = ops.getState().revision;
    expect(must(ops.read("inspect.measure", { body: "Plate" }))).toMatchObject({ bodies: [{ name: "Plate" }] });
    const sketchId = ops.foldedSteps()[0]!.stepId;
    expect(must(ops.read("sketch.export_dxf", { sketch: sketchId }))).toMatchObject({ entities: 4 });
    expect(must(ops.read("sketch.solve", { sketch: sketchId }))).toMatchObject({ status: "solved", profiles: 1 });
    expect(must(ops.read("sketch.inspect", { sketch: sketchId }))).toMatchObject({ open: false, finished: true });
    const typo = refused(ops.read("sketch.lin", {}), "UnknownCommand");
    expect(typo.fix).toBe("did you mean sketch.line?");
    expect(refused(ops.read("sketch.line", {}), "BadParams").context).toMatchObject({ pointer: "/id", got: "sketch.line" });
    expect(refused(ops.read("", {}), "BadParams").context["pointer"]).toBe("/id");
    expect(ops.getState().revision).toBe(revision);
  });

  // Value: protects=the registry's reads are refused by execute with the generic text and listed once each;
  // fails_when=execute runs a read as a mutation, or a read is listed twice (once from KEYS, once from the registry);
  // why_new=the registry is new; seam=execute, listCommands; no_claim=the MCP tool list (stage 4).
  it("keeps reads out of execute and lists each once", () => {
    const ops = new DesignOps(kernel, solver);
    for (const id of ["sketch.inspect", "sketch.solve", "inspect.measure", "sketch.export_dxf"]) {
      const e = refused(ops.execute(id, {}, meta(ops, "a read through execute")), "BadParams");
      expect(e.context).toMatchObject({ pointer: "/", expected: "a read: call read(id, params); it takes no meta" });
    }
    const ids = ops.listCommands().map((c) => c.id);
    // The file-io commands are the host's to run, so the ops list none of them; a step that makes its own
    // (file.insert_step) and a step that amends one (component.apply_link_update, .break_link) are the ops' to run.
    for (const d of DEFINITIONS) expect(ids.filter((id) => id === d.id), d.id).toHaveLength(d.effects === "read-only" || d.effects === "mutating" ? 1 : 0);
    expect(ops.listCommands().find((c) => c.id === "sketch.solve")).toEqual({ id: "sketch.solve", method: "ops.sketch.solve", toolName: "sketch_solve" });
  });

  // Value: protects=a definition without ownChecks has its params refused by its schema alone, at the pointer of the bad
  // key, and its sketch reference resolved by step id or name with the open sketch as the default, an unknown one
  // refused with the sketches on the path (criteria 3 and 13); fails_when=read() skips validate or resolveReferences, an
  // unknown sketch is answered with another one, or the candidates leave out a sketch on the path; why_new=reference
  // resolution is new, and the four stage 1 reads all keep their own checks (#23's for sketch.inspect and sketch.solve),
  // so a test definition drives the pipeline; seam=DesignOps.read; no_claim=sketch names that differ in case only.
  it("validates params by schema and resolves the sketch reference", () => {
    const registry = REGISTRY as Map<string, AnyCommandDef>;
    const probe = defineCommand({
      id: "sketch.probe",
      effects: "read-only",
      summary: "A test read: answers the sketch reference as the pipeline resolved it.",
      params: object({ sketch: optional(sketchRef()) }),
      result: object({ sketch: text() }),
      read: (p) => ok({ sketch: p.sketch! }),
    });
    registry.set(probe.id, probe);
    try {
      const ops = new DesignOps(kernel, solver);
      const noSketch = refused(ops.read("sketch.probe", {}), "UnresolvedReference");
      expect(noSketch.context).toEqual({ ref: null, step: "", candidates: [] });
      expect(noSketch.what).toBe("no sketch is open, and the call names none"); // not "null names no sketch"
      const { sketch } = bracket(ops);
      expect(refused(ops.read("sketch.probe", { skech: "x" }), "BadParams").context).toMatchObject({ pointer: "/skech", expected: "absent: sketch.probe takes sketch" });
      expect(refused(ops.read("sketch.probe", { sketch: 7 }), "BadParams").context["pointer"]).toBe("/sketch");
      for (const params of [{}, { sketch: "Bracket" }, { sketch: sketch.feature }]) expect(must(ops.read("sketch.probe", params))).toEqual({ sketch: sketch.feature });
      expect(refused(ops.read("sketch.probe", { sketch: "nope" }), "UnresolvedReference").context).toEqual({ ref: "nope", step: "nope", candidates: ["Bracket"] });
      must(ops.sketch.finish({}, meta(ops, "done")));
      expect(refused(ops.read("sketch.probe", {}), "UnresolvedReference").context["candidates"]).toEqual(["Bracket"]);
    } finally {
      registry.delete(probe.id);
    }
  });

  // Value: protects=a definition's cross-field check runs after its schema and before its read; fails_when=read() calls
  // only validate and resolveReferences (the check is declared and never enforced); why_new=code review of stage 1;
  // seam=DesignOps.read, over a test definition (the four stage 1 reads keep their own checks); no_claim=which
  // definitions carry a check (none yet).
  it("runs a definition's check before its read", () => {
    const ops = new DesignOps(kernel, solver);
    bracket(ops);
    const registry = REGISTRY as Map<string, AnyCommandDef>;
    const checked = defineCommand({
      id: "sketch.probe",
      effects: "read-only",
      summary: "A test read with a rule its schema cannot say.",
      params: object({ sketch: optional(sketchRef()) }),
      result: object({ sketch: text() }),
      check: (p) => (p.sketch === "Bracket" ? badParams("sketch.probe", "/sketch", "a rule the schema cannot say", p.sketch) : null),
      read: (p) => ok({ sketch: p.sketch! }),
    });
    registry.set(checked.id, checked);
    try {
      expect(refused(ops.read("sketch.probe", { sketch: "Bracket" }), "BadParams").what).toContain("a rule the schema cannot say");
      must(ops.read("sketch.probe", {}));
    } finally {
      registry.delete(checked.id);
    }
  });

  // Value: protects=a definition's body reference is checked against the bodies before its read runs: an unknown name is
  // UnresolvedReference saying it names no body and listing the bodies, none built says to build one first, a known
  // name and an absent one reach the read unchanged; fails_when=resolveReferences skips body-ref keys (the read runs on a
  // body that does not exist) or the "bodies" wording of unresolvedReference falls back to the roles text;
  // why_new=inspect.measure keeps its own checks in stage 1, so no definition reaches this branch yet and stage 2 moves
  // the body-taking commands onto it; seam=DesignOps.read over a test definition, as the sketch reference test above;
  // no_claim=bodies renamed after the reference was written.
  it("resolves a body reference against the bodies", () => {
    const registry = REGISTRY as Map<string, AnyCommandDef>;
    const probe = defineCommand({
      id: "inspect.probe",
      effects: "read-only",
      summary: "A test read: answers the body reference as the pipeline passed it.",
      params: object({ body: optional(bodyRef()) }),
      result: object({ body: text() }),
      read: (p) => ok({ body: p.body ?? "(all)" }),
    });
    registry.set(probe.id, probe);
    try {
      const ops = new DesignOps(kernel, solver);
      const none = refused(ops.read("inspect.probe", { body: "Plate" }), "UnresolvedReference");
      expect([none.what, none.fix, none.context["candidates"]]).toEqual(['"Plate" names no body', "build a body first", []]);
      box(ops, { name: "Plate" });
      const typo = refused(ops.read("inspect.probe", { body: "Plat" }), "UnresolvedReference");
      expect([typo.what, typo.fix, typo.context["candidates"]]).toEqual(['"Plat" names no body', "use one of the bodies Plate", ["Plate"]]);
      expect(must(ops.read("inspect.probe", { body: "Plate" }))).toEqual({ body: "Plate" });
      expect(must(ops.read("inspect.probe", {}))).toEqual({ body: "(all)" });
    } finally {
      registry.delete(probe.id);
    }
  });

  // Value: protects=sketch.export_dxf through read(id, params) refuses params that are not an object, as the
  // schema-validated reads do, while absent params still mean {}; fails_when=5 or [] export the open sketch;
  // why_new=code review of stage 1 (export_dxf became reachable through the generic read); seam=DesignOps.read;
  // no_claim=the option checks of dxfops.ts.
  it("refuses export_dxf params that are not an object", () => {
    const ops = new DesignOps(kernel, solver);
    bracket(ops);
    for (const params of [5, [], "x", true]) expect(refused(ops.read("sketch.export_dxf", params), "BadParams").context).toMatchObject({ pointer: "/" });
    must(ops.read("sketch.export_dxf", undefined));
    must(ops.read("sketch.export_dxf", {}));
  });

  // Value: protects=every read takes absent params (undefined or null) as {}, so the generic read tool of the MCP server
  // may leave them out or send null; fails_when=a read refuses undefined or null (sketch.inspect, sketch.solve and
  // inspect.measure refused null while sketch.export_dxf took it) or answers otherwise than with {}; why_new=review note
  // of PR #29 (only sketch.export_dxf took absent params) and /code-review (null still split the reads); seam=
  // DesignOps.read; no_claim=none.
  it("takes absent params as {} for every read", () => {
    const ops = new DesignOps(kernel, solver);
    bracket(ops);
    for (const d of DEFINITIONS.filter((x) => x.effects === "read-only")) {
      // A read with a required param (sketch.drawing_bounds' text) refuses {} as it refuses absent params.
      // A read that times itself (inspect.clearance's ms) is compared without its timings.
      const untimed = (r: ReturnType<typeof ops.read>) => (r.ok && r.value && typeof r.value === "object" && "ms" in r.value ? { ...r, value: { ...r.value, ms: 0, elapsed_ms: 0 } } : r);
      const empty = untimed(ops.read(d.id, {}));
      expect(untimed(ops.read(d.id)), d.id).toEqual(empty);
      expect(untimed(ops.read(d.id, null)), d.id).toEqual(empty);
      // file.save_mesh, file.export_step, inspect.silhouette and inspect.center_of_mass need a body, and sketch.drawing_bounds / sketch.sweep /
      // inspect.gap / inspect.distance_to_body / inspect.section.measure / inspect.parameter_sweep / inspect.parameter_variants / file.stl_to_step, component.metadata (its component, required upstream), occurrence.properties,
      // parameters.users / expr.evaluate, inspect.compare_picture and the appearance reads that take a target or a look
      // (or a material or an engineering card, material.inspect and .properties.*) have required params, and inspect.compare needs a design of two bodies to go without: each refuses {} as absent.
      if (![
        "sketch.drawing_bounds",
        "file.save_mesh",
        "file.export_step",
        "inspect.gap",
        "inspect.edges",
        "inspect.where_used",
        "sketch.constrainer",
        "inspect.distance_to_body",
        "timeline.dependents",
        "model.faces",
        "model.edges",
        "model.select",
        "model.mesh",
        "inspect.tolerance_stack",
        "inspect.classify_points",
        "inspect.face_kernel_info",
        "inspect.sweep_clearance",
        "file.package",
        "sketch.chain",
        "sketch.loose_ends",
        "sketch.references",
        "inspect.parameter_sweep",
        "inspect.parameter_variants",
        "sketch.sweep",
        "file.stl_to_step",
        "file.export_face_dxf",
        "file.verify_export",
        "edit.try",
        "timeline.roll_to",
        "timeline.compare_saved",
        "browser.find",
        "browser.show_hidden_at",
        "view.normal_to",
        "view.navigate",
        "inspect.control_net",
        "inspect.curvature_comb",
        "timeline.inspect",
        "timeline.export_script",
        "sketch.copy",
        "solid.loft.handles",
        "component.copies",
        "component.metadata",
        "occurrence.properties",
        "parameters.users",
        "expr.evaluate",
        "appearance.chain",
        "appearance.copy",
        "appearance.paint",
        "appearance.favorite",
        "inspect.silhouette",
        "inspect.compare_picture",
        "inspect.compare",
        "inspect.compare_designs",
        "inspect.section.measure",
        "inspect.center_of_mass",
        "material.inspect",
        "material.properties.validate",
        "material.properties.directional",
      ].includes(d.id)) must(empty);
    }
  });
});

describe("a read's reply and its published schema", () => {
  // Value: protects=every registry read's real reply fits the result schema the overlay publishes for it (closed objects,
  // additionalProperties false), including the constraint kinds whose rows carry extra fields (inside, circles);
  // fails_when=a report gains or renames a field and its definition's schema does not follow, so a schema-validating client
  // rejects a correct reply (the /ship outside review found inside and circles missing); why_new=the tests only compiled
  // the schemas; seam=DesignOps.read and validate; no_claim=fields no sketch here produces (patterns, offsets).
  it("fits every read's real reply, circle distances included", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { name: "Plate" });
    must(ops.sketch.create({ plane: "XY", name: "Rings" }, meta(ops, "a sketch of circles")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a ring")));
    must(ops.sketch.circleCenter({ center: [15, 0], radius: 8 }, meta(ops, "a crossing ring")));
    must(ops.sketch.point({ point: [3, 3] }, meta(ops, "a point inside")));
    must(ops.sketch.line({ points: [[-20, 30], [20, 30]] }, meta(ops, "a line above")));
    must(ops.sketch.arcCenterPoint({ center: [40, 0], start: [45, 0], end: [40, 5] }, meta(ops, "an arc")));
    must(ops.sketch.dimension({ entities: ["p1", "c1"], value: 5 }, meta(ops, "the point inside the ring")));
    must(ops.sketch.dimension({ entities: ["l1", "c1"], value: 18 }, meta(ops, "the line above the ring")));
    must(ops.sketch.dimension({ entities: ["c1", "c2"], value: 3 }, meta(ops, "the rings' overlap")));
    const replies: [string, unknown][] = [
      ["sketch.inspect", must(ops.read("sketch.inspect", {}))],
      ["sketch.solve", must(ops.read("sketch.solve", {}))],
      ["inspect.measure", must(ops.read("inspect.measure", {}))],
      ["sketch.export_dxf", must(ops.read("sketch.export_dxf", {}))],
      ["file.save_mesh", must(ops.read("file.save_mesh", {}))],
      ["file.save_mesh", must(ops.read("file.save_mesh", { ascii: true, units: "in", quality: "fine" }))],
    ];
    const rows = (replies[0]![1] as { constraints: Record<string, unknown>[] }).constraints;
    expect(rows.some((k) => k["inside"] === true) && rows.some((k) => k["circles"] === "crossing")).toBe(true);
    for (const [id, reply] of replies) expect(validate(id, REGISTRY.get(id)!.result, reply), id).toBeNull();
  });
});

describe("the catalogue overlay", () => {
  // Value: protects=the overlay's entries for the registry's commands carry the schemas, effects and variants of their
  // definitions, marked registry and not authored (criterion 4); fails_when=the overlay is not regenerated after a
  // definition changes, or a registry entry keeps a hand-written schema; why_new=the registry is new; seam=the overlay
  // file; no_claim=that --check fails on a hand edit (scripts/tests/run.sh asserts that).
  it("carries the generated fields of every definition", () => {
    const overlay = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/cad-catalogue.overlay.json"), "utf8")) as { entries: Record<string, Record<string, unknown>> };
    // NuoCAD's own reads (inspect.gap, requirement.list, sketch.sweep) have no upstream id, so the overlay, keyed by
    // upstream's ids, holds none: the docs may name them because the port-docs allowlist does.
    const upstream = new Set((JSON.parse(fs.readFileSync(path.join(ROOT, "docs/generated/solidcraft-commands.json"), "utf8")) as { commands: { id: string }[] }).commands.map((c) => c.id));
    const allowlist = fs.readFileSync(path.join(ROOT, "scripts/port-docs-allowlist.txt"), "utf8");
    for (const d of DEFINITIONS) {
      if (d.own || !upstream.has(d.id)) {
        expect(upstream.has(d.id), `${d.id} is marked own, not upstream`).toBe(false);
        expect(overlay.entries[d.id], d.id).toBeUndefined();
        expect(allowlist, `${d.id} is NuoCAD's own: scripts/port-docs-allowlist.txt lists it`).toMatch(new RegExp(`^${d.id.replace(/\./g, "\\.")} #`, "m"));
        continue;
      }
      expect(overlay.entries[d.id], d.id).toMatchObject({
        effects: d.effects,
        registry: true,
        authored: false,
        // A builder command's and a read's numbers also take an expression (step P1).
        paramsSchema: registryTakesExpressions(d) ? withExpressionsJson(toJsonSchema(d.params)) : toJsonSchema(d.params),
        resultSchema: toJsonSchema(d.result),
        supportedVariants: [...(d.supported ?? [])],
        rejectedModes: [...(d.rejected ?? [])],
      });
    }
  });
});
