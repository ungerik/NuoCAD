// Extensions through the op layer (steps E2 and E3 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, as the MCP
// library plan needs them): a command registered at run time, an extension step whose builder generates ordinary steps
// landed as one unit, its rebuild by difference, the lock on the steps it owns, its reads, and a log holding it saved
// and opened again. And `batch` (docs/cad-api.md §5), which lands several steps as one change the same way.

import { beforeAll, describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, valueChanges, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY, registerExtension, registryCount } from "../src/ops/commands/index.js";
import { defineCommand, length, object } from "../src/lib/sdk.js";
import { ANALYSE, AREA, PLATE, registerFixture } from "./extension-fixture.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

beforeAll(() => registerFixture());

function volumes(ops: PilotCadOps): Record<string, number> {
  return Object.fromEntries(ops.getState().bodies.map((b) => [b.name, b.measures.volume_mm3!]));
}

function plate(ops: PilotCadOps, values: Record<string, unknown> = { width: 40, depth: 30, thickness: 5 }): OpResult {
  return must(ops.execute(PLATE, values, meta(ops, "a plate")));
}

describe("registering an extension", () => {
  // Value: protects=an extension's commands join the one registry at run time (step, read, external) with its version,
  // the counter moves, and a malformed extension or a taken id registers nothing; fails_when=registration skips the
  // id grammar or effect rules (a step without a builder lands as a step that builds nothing), or half an extension
  // registers before one of its commands is refused; why_new=registration is new; seam=registerExtension.
  it("adds its commands to the registry, and refuses a malformed one whole", () => {
    expect(REGISTRY.get(PLATE)).toMatchObject({ effects: "mutating", extension: { id: "test.nuocad.plate", version: "1.0.0" } });
    expect(REGISTRY.get(AREA)?.effects).toBe("read-only");
    expect(REGISTRY.get(ANALYSE)?.effects).toBe("external");
    expect(loadableCommands().has(PLATE)).toBe(true);
    expect(loadableCommands().has(AREA)).toBe(false);
    const count = registryCount();
    const step = (id: string, extra: object = {}) => defineCommand({ id, effects: "mutating", summary: "s", params: object({ a: length() }), result: object({}), build: () => [], ...extra });
    expect(() => registerExtension({ id: "Bad Id", version: "1.0.0", commands: [step("Bad Id/x")] })).toThrow(/reverse-domain/);
    expect(() => registerExtension({ id: "test.other", version: "1", commands: [step("test.other/x")] })).toThrow(/semantic version/);
    expect(() => registerExtension({ id: "test.other", version: "1.0.0", commands: [step("sketch.line")] })).toThrow(/is not test.other\/<name>/);
    expect(() => registerExtension({ id: "test.other", version: "1.0.0", commands: [step("test.other/ok"), step("test.other/x", { build: undefined })] })).toThrow(/build function/);
    expect(() => registerExtension({ id: "test.nuocad.plate", version: "2.0.0", commands: [step("test.nuocad.plate/y")] })).toThrow(/registered already/);
    expect(REGISTRY.has("test.other/ok")).toBe(false);
    expect(registryCount()).toBe(count);
    registerExtension({ id: "test.other", version: "1.0.0", commands: [step("test.other/ok")] });
    expect(registryCount()).toBe(count + 1);
  });
});

describe("an extension step", () => {
  // Value: protects=an extension step lands its builder's steps as ordinary owned steps and itself last, records which
  // local name got which step id, builds the plate (40 × 30 × 5), and one undo takes all five entries back while redo
  // brings them; fails_when=generated steps are not owned, the step is replayed as a failed one, or undo takes only the
  // last entry (the user's undo leaves a half-built plate); why_new=extension steps are new; seam=PilotCadOps.execute.
  it("lands its generated steps and itself as one change that undoes as one", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = plate(ops);
    expect(Object.keys(r.generated!)).toEqual(["sketch", "outline", "finish", "body"]);
    expect(r.evaluation.status).toBe("ok");
    expectClose(volumes(ops)["Plate"]!, 40 * 30 * 5);
    const steps = ops.foldedSteps();
    expect(steps.map((s) => s.command)).toEqual(["sketch.create", "sketch.rectangle.two_point", "sketch.finish", "solid.extrude", PLATE]);
    const entries = ops.entries();
    expect(new Set(entries.map((e) => e.entry.unit))).toEqual(new Set([r.operationId]));
    expect(entries.slice(0, 4).map((e) => e.entry.kind === "op" && [e.entry.owner, e.entry.local])).toEqual(Object.keys(r.generated!).map((l) => [r.feature, l]));
    must(ops.undo(meta(ops, "take the plate back")));
    expect(ops.foldedSteps()).toEqual([]);
    must(ops.redo(meta(ops, "and again")));
    expectClose(volumes(ops)["Plate"]!, 40 * 30 * 5);
  });

  // Value: protects=an amend of the extension step rebuilds by difference: a changed generated step is amended in place
  // (same step id, so a later step that names it keeps its reference), a new one lands, a vanished one is retracted,
  // and `changed.values` names the values that moved; the whole rebuild undoes as one; fails_when=every generated step
  // is retracted and landed again (ids change, references break), a step that did not change gets an amend, or
  // changed.values is missing; why_new=rebuild is new; seam=PilotCadOps.amend.
  it("rebuilds by difference when its values change", () => {
    const ops = new PilotCadOps(kernel, solver);
    const first = plate(ops);
    const before = ops.entries().length;
    const r = must(ops.amend(first.feature, { depth: 20 }, meta(ops, "a shallower plate")));
    expect(r.generated).toEqual(first.generated);
    // Only the outline changed: one amend of it, then the step's own amend.
    expect(ops.entries().slice(before).map((e) => [e.entry.kind, "stepId" in e.entry ? e.entry.stepId : ""])).toEqual([["amend", first.generated!["outline"]], ["amend", first.feature]]);
    expect(r.changed?.values).toEqual([{ path: "/depth", from: 30, to: 20 }]);
    expectClose(volumes(ops)["Plate"]!, 40 * 20 * 5);

    const lug = must(ops.amend(first.feature, { lug: 8 }, meta(ops, "a lug")));
    expect(Object.keys(lug.generated!)).toEqual(["sketch", "outline", "finish", "body", "lug-sketch", "lug-outline", "lug-finish", "lug-body"]);
    expectClose(volumes(ops)["Lug"]!, 8 * 8 * 8);
    must(ops.amend(first.feature, { lug: null }, meta(ops, "no lug after all")));
    expect(volumes(ops)["Lug"]).toBeUndefined();
    expect(ops.getState().steps.filter((s) => s.status === "retracted").map((s) => s.stepId).sort()).toEqual(["lug-sketch", "lug-outline", "lug-finish", "lug-body"].map((l) => lug.generated![l]!).sort());
    must(ops.undo(meta(ops, "the lug back")));
    expectClose(volumes(ops)["Lug"]!, 8 * 8 * 8);
  });

  // Value: protects=the steps an extension step owns are locked: an amend or retract of one is refused naming its
  // owner, while a retract of the extension step takes them all with it; fails_when=an agent edits a generated step
  // directly (the extension's next rebuild overwrites it silently), or retracting the extension step leaves its plate;
  // why_new=the lock is new; seam=PilotCadOps.amend, retract.
  it("locks the steps it owns, and takes them along when retracted", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = plate(ops);
    const body = r.generated!["body"]!;
    expect(refused(ops.amend(body, { distance: 9 }, meta(ops, "thicker by hand")), "Disabled").what).toContain(`extension step ${r.feature}`);
    refused(ops.retract(body, meta(ops, "no body")), "Disabled");
    must(ops.retract(r.feature, meta(ops, "no plate")));
    expect(ops.getState().bodies).toEqual([]);
    expect(ops.getState().steps.every((s) => s.status === "retracted")).toBe(true);
    must(ops.undo(meta(ops, "the plate back")));
    expectClose(volumes(ops)["Plate"]!, 40 * 30 * 5);
  });

  // Value: protects=an extension step whose values or generated steps are refused lands nothing (schema refusal at the
  // pointer, a generated step that does not build rolls the unit back, revision unchanged); fails_when=a half-landed
  // plate stays after a refusal, or the revision moved; why_new=units and rollback are new; seam=PilotCadOps.execute.
  it("lands nothing when its values or a generated step are refused", () => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.execute(PLATE, { width: 40, depth: 30 }, meta(ops, "no thickness")), "BadParams").context["pointer"]).toBe("/thickness");
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch left open")));
    const revision = ops.getState().revision;
    const e = refused(ops.execute(PLATE, { width: 40, depth: 30, thickness: 5 }, meta(ops, "a plate while a sketch is open")), "Disabled");
    expect(e.what).toContain("its step sketch (sketch.create)");
    expect(ops.getState().revision).toBe(revision);
    expect(ops.entries()).toHaveLength(1);
  });

  // Value: protects=an amend of an extension step whose rebuild is refused part way lands nothing: the generated step it
  // already amended is put back, the revision and the log are as before, and the values refused by the schema name the
  // amended step; fails_when=the rollback misses entries a rebuild appended before the refusal (a plate 20 deep while
  // its step still says 30), or the revision moves; why_new=only an extension step's first landing was refused, never a
  // rebuild; seam=PilotCadOps.amend; no_claim=none beyond protects (the open sketch stands in for any later refusal).
  it("puts a rebuild refused part way back as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const first = plate(ops);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch left open")));
    const revision = ops.getState().revision;
    const count = ops.entries().length;
    // The outline's amend lands first (depth), then the lug's sketch is refused: the open sketch is being edited.
    const e = refused(ops.amend(first.feature, { depth: 20, lug: 8 }, meta(ops, "shallower, with a lug")), "Disabled");
    expect(e.what).toContain("its step lug-sketch (sketch.create)");
    expect(ops.getState().revision).toBe(revision);
    expect(ops.entries()).toHaveLength(count);
    expect(ops.foldedSteps().find((s) => s.stepId === first.generated!["outline"])!.params["p1"]).toEqual([40, 30]);
    expect(ops.foldedSteps().find((s) => s.stepId === first.feature)!.params["depth"]).toBe(30);
    expectClose(volumes(ops)["Plate"]!, 40 * 30 * 5);
    expect(volumes(ops)["Lug"]).toBeUndefined();
    expect(refused(ops.amend(first.feature, { thickness: -1 }, meta(ops, "a negative plate")), "BadParams").context).toMatchObject({ pointer: "/thickness", amend: first.feature });
    // The same rebuild without the refused part lands, as the first entries after the refusal.
    must(ops.amend(first.feature, { depth: 20 }, meta(ops, "shallower")));
    expect(ops.entries()).toHaveLength(count + 2);
    expectClose(volumes(ops)["Plate"]!, 40 * 20 * 5);
  });

  // Value: protects=a builder reads only the steps on the path before its extension step (BuildContext), on an amend
  // as when it first lands: not the steps it generated, and not the steps made after it; fails_when=buildSteps hands
  // the builder every live step, so a builder that reads its context rebuilds differently on each amend or depends on
  // later geometry; why_new=the fixture's builder ignores its context; seam=registerExtension (a second test
  // extension); no_claim=none beyond protects.
  it("shows its builder the steps before it, on an amend too", () => {
    const seen: string[][] = [];
    registerExtension({ id: "test.context", version: "1.0.0", commands: [defineCommand({
      id: "test.context/mark", effects: "mutating", summary: "A sketch that records what its builder saw.", params: object({ a: length() }), result: object({}),
      build: (_v, ctx) => {
        seen.push(ctx.steps.map((s) => s.stepId));
        return [{ local: "s", command: "sketch.create", params: { plane: "XY" } }, { local: "f", command: "sketch.finish", params: {} }];
      },
    })] });
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("sketch.create", { plane: "XY" }, meta(ops, "the person's sketch")));
    must(ops.execute("sketch.finish", {}, meta(ops, "done")));
    const before = ops.foldedSteps().map((s) => s.stepId);
    const mark = must(ops.execute("test.context/mark", { a: 1 }, meta(ops, "a mark")));
    must(ops.execute("sketch.create", { plane: "XZ" }, meta(ops, "a later sketch")));
    must(ops.execute("sketch.finish", {}, meta(ops, "done")));
    seen.length = 0;
    must(ops.amend(mark.feature, { a: 2 }, meta(ops, "another mark")));
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s).toEqual(before);
  });

  // Value: protects=a builder may not generate a design property step: the extension step is refused naming it and
  // nothing lands (a property step is no feature, so a rebuild's amend of it would be refused and the extension could
  // never be amended); fails_when=the builder check lets document.metadata.set through; why_new=adversarial review of the
  // design properties port; seam=cadops.ts buildSteps; no_claim=extensions reading the properties (a read is allowed).
  it("refuses a builder that generates a design property step", () => {
    registerExtension({ id: "test.props", version: "1.0.0", commands: [defineCommand({
      id: "test.props/tag", effects: "mutating", summary: "Tags the design's project.", params: object({ a: length() }), result: object({}),
      build: () => [{ local: "p", command: "document.metadata.set", params: { key: "project", value: "Tagged" } }],
    })] });
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.execute("test.props/tag", { a: 1 }, meta(ops, "tag")), "EvaluationFailed").what).toContain("which is no NuoCAD step it may generate");
    expect(ops.getState().revision).toBe(0);
    expect(must(ops.read("document.metadata")) as { metadata: object }).toMatchObject({ metadata: {} });
  });

  // Value: protects=a builder may not generate a requirement or an intended contact either: they are no features, so an
  // amend of the extension could not rebuild them (a requirement's amend takes other keys, a contact's is refused);
  // fails_when=the builder check lets requirement.* or assembly.intended_contact.* through; why_new=outside review of the
  // clearance branch (C6); seam=cadops.ts buildSteps; no_claim=reading requirements from a builder (allowed).
  it.each([
    ["requirement.rationale", "rationale", { prose: "keep the walls printable" }],
    ["assembly.intended_contact.add", "contact", { a: "A", b: "B", reason: "a press fit" }],
  ])("refuses a builder that generates %s", (command, name, params) => {
    const id = `test.${name}/add`;
    registerExtension({ id: `test.${name}`, version: "1.0.0", commands: [defineCommand({
      id, effects: "mutating", summary: "Adds a step that is no feature.", params: object({ a: length() }), result: object({}),
      build: () => [{ local: "r", command, params }],
    })] });
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.execute(id, { a: 1 }, meta(ops, "add")), "EvaluationFailed").what).toContain("which is no NuoCAD step it may generate");
    expect(ops.getState().revision).toBe(0);
  });

  // A replay shares a sketch's model with what the replayer remembers of the step, so a read that tries something on the
  // very sketch it was handed must not reach the design (nor any later replay of it).
  it("hands a read sketches of its own to try things on", () => {
    const id = "test.probe/shift";
    registerExtension({ id: "test.probe", version: "1.0.0", commands: [defineCommand({
      id, effects: "read-only", summary: "Moves every point of every sketch it is handed.", params: object({}), result: object({}),
      read: (_p, doc) => {
        for (const s of [...doc.state.sketches.values()]) s.model.points.forEach((p, i) => void (p.pos = [i, 1000]));
        return { ok: true, value: {} };
      },
    })] });
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("sketch.create", { plane: "XY" }, meta(ops, "sketch")));
    must(ops.execute("sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }, meta(ops, "outline")));
    must(ops.read(id));
    must(ops.execute("sketch.finish", {}, meta(ops, "finish")));
    must(ops.read(id));
    must(ops.execute("solid.extrude", { distance: 5, name: "Plate" }, meta(ops, "extrude")));
    expectClose(volumes(ops)["Plate"]!, 40 * 30 * 5);
  });

  // Value: protects=an extension's read answers from the document (here a plate step's values) through read(id), and a
  // log holding an extension step saves and opens again building the same plate without running the builder;
  // fails_when=read ignores registered reads, the loader refuses the extension command or the unit/owner fields, or
  // opening runs the builder (a different extension version would change an opened design); why_new=extension reads
  // and units in files are new; seam=parseLog, PilotCadOps.fromEntries.
  it("answers its reads, and opens from a saved log as it was built", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = plate(ops);
    expect(must(ops.read(AREA, { step: r.feature }))).toEqual({ area_mm2: 1200 });
    expect(refused(ops.execute(ANALYSE, { step: r.feature }, meta(ops, "analyse")), "BadParams").context["expected"]).toContain("external tool");
    const text = serializeLog(ops.entries(), "2026-11-23T00:00:00.000Z");
    const parsed = parseLog(text, loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    const opened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expectClose(volumes(opened)["Plate"]!, 40 * 30 * 5);
    must(opened.undo(meta(opened, "undo after open")));
    expect(opened.foldedSteps()).toEqual([]);
    const tampered = text.replace('"thickness":5', '"thickness":-5');
    expect(parseLog(tampered, loadableCommands(), loadedParamsError)).toMatchObject({ ok: false });
    // Value (extended): protects=the loader holds a file's unit and ownership fields to their shape: owner and local
    // both or neither, unit a string; fails_when=a file with an owner but no local opens (its step escapes the lock on
    // owned steps, or folds with half an owner), or a unit of another type is taken; why_new=only a params value was
    // tampered; seam=parseLog; no_claim=none beyond protects.
    const halfOwned = text.replace(',"local":"sketch"', "");
    expect(halfOwned).not.toBe(text);
    expect(parseLog(halfOwned, loadableCommands(), loadedParamsError)).toMatchObject({ ok: false, error: { what: expect.stringContaining("owner and local") } });
    const unitless = text.replace(`"unit":"${r.operationId}"`, '"unit":7');
    expect(unitless).not.toBe(text);
    expect(parseLog(unitless, loadableCommands(), loadedParamsError)).toMatchObject({ ok: false, error: { what: expect.stringContaining("unit") } });
  });
});

describe("batch", () => {
  // Value: protects=a batch lands its steps in order as one change, a step names what an earlier one made ($0), the
  // result lists each step's, and one undo takes the batch back; fails_when=references are not substituted, results
  // are lost, or undo takes one step; why_new=batch is new; seam=PilotCadOps.batch.
  it("lands its steps as one change, with references to earlier steps", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = must(ops.batch([
      { command: "sketch.create", params: { plane: "XY", name: "Base" }, intent: "a sketch" },
      { command: "sketch.rectangle.two_point", params: { sketch: "$0", p0: [0, 0], p1: [20, 10] } },
      { command: "sketch.finish", params: { sketch: "$0" } },
      { command: "solid.extrude", params: { sketch: "$0", distance: 3, name: "Base" } },
    ], meta(ops, "a base in one call")));
    expect(r.batch).toHaveLength(4);
    expect(r.batch![1]!.feature).not.toBe(r.batch![0]!.feature);
    expect(r.revision).toBe(4);
    expect(ops.entries()[0]!.entry.intent).toBe("a sketch");
    expect(ops.entries()[1]!.entry.intent).toBe("a base in one call");
    expectClose(volumes(ops)["Base"]!, 20 * 10 * 3);
    must(ops.undo(meta(ops, "undo the batch")));
    expect(ops.foldedSteps()).toEqual([]);
  });

  // Value: protects=the batch's abort rule (docs/cad-api.md §5): a refused or unbuildable step rolls back every step
  // before it, the revision is unchanged, and the refusal names index, command, completed and rolled_back; malformed
  // steps (undo, a read, an unknown id, a forward reference) are refused before anything runs; a retry with the same
  // operationId answers the committed result; fails_when=a partial batch stays, or a retried batch lands twice;
  // why_new=batch is new; seam=PilotCadOps.batch.
  it("rolls back on the first step that fails, and refuses steps a batch cannot hold", () => {
    const ops = new PilotCadOps(kernel, solver);
    const e = refused(ops.batch([
      { command: "sketch.create", params: { plane: "XY" } },
      { command: "sketch.finish", params: {} },
      { command: "solid.extrude", params: { distance: 3 } },
    ], meta(ops, "an extrude of an empty sketch")), "EvaluationFailed");
    expect(e.context).toMatchObject({ index: 2, command: "solid.extrude", completed: 2, rolled_back: true });
    expect(e.sideEffects).toBe("none");
    expect(ops.getState().revision).toBe(0);
    expect(ops.entries()).toEqual([]);
    const m = meta(ops, "bad");
    expect(refused(ops.batch([{ command: "edit.undo" }], m), "BadParams").context["pointer"]).toBe("/steps/0/command");
    expect(refused(ops.batch([{ command: "inspect.measure" }], meta(ops, "a read")), "BadParams").context["pointer"]).toBe("/steps/0/command");
    refused(ops.batch([{ command: "sketch.lin" }], meta(ops, "a typo")), "UnknownCommand");
    expect(refused(ops.batch([{ command: "sketch.create", params: { plane: "XY", name: "$1" } }], meta(ops, "a forward reference")), "BadParams").context["pointer"]).toBe("/steps/0/params");
    refused(ops.batch([], meta(ops, "nothing")), "BadParams");
    const call = meta(ops, "one sketch");
    const first = must(ops.batch([{ command: "sketch.create", params: { plane: "XY" } }], call));
    expect(must(ops.batch([{ command: "sketch.create", params: { plane: "XY" } }], call))).toEqual(first);
    expect(ops.entries()).toHaveLength(1);
  });

  // Value: protects=a batch refused and rolled back can be sent again under the same operationId, landing every step: the
  // rollback forgets the results and entries its steps committed (`<operationId>#<n>`); fails_when=a step's committed
  // result outlives the rollback (the retry's first steps are answered from it and land nothing, so the batch builds on
  // a sketch that is not there) or its entry's operationId stays spent (the retry is refused as a reused operationId);
  // why_new=the rollback test sends no retry, and its batch's operationId is fresh; seam=PilotCadOps.batch;
  // no_claim=the MCP batch tool's mapping (tests/mcp-extensions.test.ts covers it).
  it("lands a batch sent again under its operationId after a rollback", () => {
    const ops = new PilotCadOps(kernel, solver);
    const tile = (distance: number) => [
      { command: "sketch.create", params: { plane: "XY" } },
      { command: "sketch.rectangle.two_point", params: { sketch: "$0", p0: [0, 0], p1: [10, 10] } },
      { command: "sketch.finish", params: { sketch: "$0" } },
      { command: "solid.extrude", params: { sketch: "$0", distance, name: "Tile" } },
    ];
    const call = { intent: "a tile", expected_revision: 0, operationId: "tile" };
    expect(refused(ops.batch(tile(0), call), "BadParams").context).toMatchObject({ index: 3, completed: 3, rolled_back: true });
    expect(ops.getOperation("tile#0")).toEqual({ status: "unknown" });
    const r = must(ops.batch(tile(2), call));
    expect(r.revision).toBe(4);
    expect(ops.entries().map((e) => e.entry.operationId)).toEqual(["tile#0", "tile#1", "tile#2", "tile#3"]);
    expectClose(volumes(ops)["Tile"]!, 10 * 10 * 2);
  });

  // Value: protects=a batch's own operationId stays spent once its result is no longer kept (the design opened again
  // from its log): get_operation answers committed at the batch's last revision, and a resend under it is refused, so
  // an agent that lost the answer never lands the batch twice; fails_when=only the entries' own ids
  // (`<operationId>#<n>`) are found, so the batch reads as unknown, which get_operation's description says may be sent
  // again; why_new=every batch test keeps the runtime that ran it; seam=PilotCadOps.fromEntries; no_claim=none beyond
  // protects.
  it("keeps a batch's operationId spent after the design is opened again", () => {
    const ops = new PilotCadOps(kernel, solver);
    const steps = [{ command: "sketch.create", params: { plane: "XY" } }, { command: "sketch.finish", params: {} }];
    must(ops.batch(steps, { intent: "a sketch", expected_revision: 0, operationId: "tile" }));
    const parsed = parseLog(serializeLog(ops.entries(), "2026-11-23T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    const opened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expect(opened.getOperation("tile")).toEqual({ status: "committed", revision: 2 });
    expect(refused(opened.batch(steps, { intent: "a sketch", expected_revision: 2, operationId: "tile" }), "BadParams").context["pointer"]).toBe("/operationId");
  });

  // Value: protects=an extension step inside a batch shares the batch's unit, so the batch still undoes as one;
  // fails_when=the inner unit replaces the outer one; why_new=nested units are new; seam=PilotCadOps.batch.
  it("holds an extension step in the same unit", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = must(ops.batch([{ command: PLATE, params: { width: 10, depth: 10, thickness: 1 } }], meta(ops, "a plate in a batch")));
    expect(new Set(ops.entries().map((e) => e.entry.unit))).toEqual(new Set([r.operationId]));
    must(ops.undo(meta(ops, "undo")));
    expect(ops.foldedSteps()).toEqual([]);
  });
});

describe("valueChanges", () => {
  it("lists changed leaves as JSON Pointers", () => {
    expect(valueChanges({ a: 1, s: [{ c: 2 }, { c: 3 }], x: "k" }, { a: 1, s: [{ c: 2 }, { c: 4 }], y: true })).toEqual([
      { path: "/s/1/c", from: 3, to: 4 },
      { path: "/x", from: "k" },
      { path: "/y", to: true },
    ]);
  });
});
