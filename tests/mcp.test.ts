// nuocad/mcp, the tools layer (docs/plans/2026-11-22-mcp-library.md): NuoCAD's tools called through the context as an
// agent harness without MCP calls them, over a runtime in process and over a RuntimeClient on a port; the picks,
// prefixes and overrides a host sets; wrappers; a host tool beside NuoCAD's; and the compact renderer.

import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import { loadCadRuntime, RuntimeClient, type Transport } from "../src/lib/index.js";
import { answer, callTool, defaultInstructions, defineTool, DEFAULT_TOOLS, listTools, nuocadResources, nuocadTools, refusal, renderCompact, toolContext, wrapTools, type Pushed, type RuntimeEndpoint, type Tool, type ToolContext, type ToolResult } from "../src/lib/mcp.js";
import { serveRuntime, type WorkerScope } from "../src/lib/worker.js";
import { MAX_PROSE } from "../src/ops/requirement-params.js";

/** A 40 × 30 × 20 box, as an agent builds it through execute. */
async function buildBox(tools: Tool[], ctx: ToolContext, prefix = ""): Promise<ToolResult> {
  const steps: [string, Record<string, unknown>, string][] = [
    ["sketch.create", { plane: "XY" }, "a sketch"],
    ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }, "the outline"],
    ["sketch.finish", {}, "done sketching"],
    ["solid.extrude", { distance: 20, name: "Box" }, "thickness"],
  ];
  let last: ToolResult | null = null;
  for (const [id, params, intent] of steps) {
    last = await callTool(tools, `${prefix}execute`, { id, params, intent, expected_revision: ctx.revision }, ctx);
    if (last.isError) throw new Error(`${id}: ${last.text}`);
  }
  return last!;
}

function volumeOf(r: ToolResult): number {
  const v = (r.structured as { value: { bodies: { measures: { volume_mm3: number } }[] } }).value;
  return v.bodies[0]!.measures.volume_mm3;
}

describe("nuocadTools over a runtime in process", () => {
  // Value: protects=the default tools as values: every input schema is JSON Schema 2020-12 that ajv compiles, each tool
  // answers once through the context (as a harness without MCP calls it), an agent builds a box with execute and
  // measures it with read, and the revision it must send follows its own changes; fails_when=a schema is malformed, a
  // tool's handler drifts from the protocol (a read answered without its revision, a mutation without the operationId),
  // or ctx.revision lags; why_new=the tools layer is new; seam=callTool; no_claim=the MCP wire format (nuocad/mcp/server).
  it("builds and measures a box through execute and read", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const tools = nuocadTools();
    // file and external come only with handlers for their commands.
    expect(tools.map((t) => t.name)).toEqual(DEFAULT_TOOLS.filter((t) => t !== "file" && t !== "external"));
    const ajv = new Ajv2020({ strict: false });
    for (const t of await listTools(tools, ctx)) {
      expect(() => ajv.compile(t.inputSchema), t.name).not.toThrow();
      expect(t.description.length, t.name).toBeGreaterThan(20);
    }
    const extruded = await buildBox(tools, ctx);
    expect(extruded.structured).toMatchObject({ revision: 4, created_bodies: ["Box"], operationId: expect.stringMatching(/^mcp-/) });
    expect(ctx.revision).toBe(4);
    const measured = await callTool(tools, "read", { id: "inspect.measure", params: { body: "Box" } }, ctx);
    expect(measured.isError).toBeUndefined();
    expect(measured.structured).toMatchObject({ revision: 4 });
    expect(volumeOf(measured)).toBeCloseTo(40 * 30 * 20, 6);
    expect(measured.text).toContain("volume_mm3: 24000");

    const state = await callTool(tools, "get_state", {}, ctx);
    const steps = (state.structured as { steps: { stepId: string; command: string }[] }).steps;
    expect(steps.map((s) => s.command)).toEqual(["sketch.create", "sketch.rectangle.two_point", "sketch.finish", "solid.extrude"]);
    const extrudeStep = steps[3]!.stepId;
    const amended = await callTool(tools, "amend", { step_id: extrudeStep, params: { distance: 10 }, intent: "thinner", expected_revision: 4 }, ctx);
    expect(amended.isError, amended.text).toBeUndefined();
    expect(volumeOf(await callTool(tools, "read", { id: "inspect.measure" }, ctx))).toBeCloseTo(40 * 30 * 10, 6);
    // An agent is told when a name it gives keeps the body the step recorded, and can take the one that has it now.
    const block = async (name: string, x: number) => ((await callTool(tools, "execute", { id: "solid.box", params: { length: 10, width: 10, height: 10, corner: [x, 100, 0], name }, intent: name, expected_revision: ctx.revision }, ctx)).structured as { feature: string }).feature;
    const a = await block("A", 0), b = await block("B", 30);
    const cut = ((await callTool(tools, "execute", { id: "solid.box", params: { length: 60, width: 2, height: 2, corner: [-5, 104, 4], operation: "cut", targets: ["A"] }, intent: "a slot", expected_revision: ctx.revision }, ctx)).structured as { feature: string }).feature;
    const amend = async (step_id: string, params: object, more: object = {}) => (await callTool(tools, "amend", { step_id, params, ...more, intent: "an edit", expected_revision: ctx.revision }, ctx)).structured as { warnings: string[]; changed_bodies: string[] };
    await amend(a, { name: "C" });
    await amend(b, { name: "A" });
    expect((await amend(cut, { targets: ["A"] })).warnings).toEqual([expect.stringContaining("current_names: true")]);
    const revision = ctx.revision;
    const wrong = await callTool(tools, "amend", { step_id: cut, params: { targets: ["A"] }, current_names: "true", intent: "a text", expected_revision: revision }, ctx);
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("/current_names");
    expect(ctx.revision).toBe(revision);
    expect(await amend(cut, { targets: ["A"] }, { current_names: true })).toMatchObject({ warnings: [], changed_bodies: expect.arrayContaining(["A", "C"]) });
    for (const step_id of [cut, a, b]) expect((await callTool(tools, "retract", { step_id, intent: "gone", expected_revision: ctx.revision }, ctx)).isError).toBeUndefined();
    const retracted = await callTool(tools, "retract", { step_id: extrudeStep, intent: "no body after all", expected_revision: ctx.revision }, ctx);
    expect(retracted.isError, retracted.text).toBeUndefined();
    expect((await callTool(tools, "read", { id: "inspect.measure" }, ctx)).structured).toMatchObject({ value: { bodies: [] } });
    const conflict = await callTool(tools, "resolve", { conflict_key: "none", choice: { retract: true }, intent: "x", expected_revision: ctx.revision }, ctx);
    expect(conflict.isError).toBe(true);

    const listed = await callTool(tools, "list_commands", { filter: ["inspect.*"] }, ctx);
    expect(listed.structured).toEqual({ commands: expect.arrayContaining([expect.objectContaining({ id: "inspect.measure", effects: "read-only" }), expect.objectContaining({ id: "inspect.center_of_mass", effects: "read-only" }), expect.objectContaining({ id: "inspect.clearance", effects: "read-only" }), expect.objectContaining({ id: "inspect.gap", effects: "read-only" }), expect.objectContaining({ id: "inspect.edges", effects: "read-only" }), expect.objectContaining({ id: "inspect.interference", effects: "read-only" }), expect.objectContaining({ id: "inspect.silhouette", effects: "read-only" }), expect.objectContaining({ id: "inspect.compare_picture", effects: "read-only" }), expect.objectContaining({ id: "inspect.compare", effects: "read-only" }), expect.objectContaining({ id: "inspect.compare_designs", effects: "read-only" }), expect.objectContaining({ id: "inspect.failure_report", effects: "read-only" }), expect.objectContaining({ id: "inspect.distance_to_body", effects: "read-only" }), expect.objectContaining({ id: "inspect.parameter_sweep", effects: "read-only" }), expect.objectContaining({ id: "inspect.parameter_variants", effects: "read-only" }), ...["inspect.section", "inspect.section.save", "inspect.section.show", "inspect.section.rename", "inspect.section.delete"].map((id) => expect.objectContaining({ id })), expect.objectContaining({ id: "inspect.section.list", effects: "read-only" }), expect.objectContaining({ id: "inspect.section.measure", effects: "read-only" })]) });
    expect((listed.structured as { commands: unknown[] }).commands).toHaveLength(35);
    expect(listed.text).toContain("| id | effects | signature | summary |");
    const described = await callTool(tools, "describe_command", { id: "sketch.solve" }, ctx);
    expect(described.structured).toMatchObject({ id: "sketch.solve", registered: true });
    expect(described.text).toContain("call through read");
  });

  // Value: protects=refusals as tool errors that teach the next call: a stale revision is a Conflict, a command sent to
  // the wrong tool names the tool that takes it, a typo names the nearest id, missing meta is BadParams at its pointer,
  // an unknown tool and a throwing handler come back as errors, never as a throw; fails_when=execute runs a read, a
  // refusal throws out of callTool (a harness or server crashes), or the wrong-tool message names a tool the list does
  // not have; why_new=the tools layer is new; seam=callTool; no_claim=the runtime's own refusals (tests/registry.test.ts).
  it("answers wrong calls with refusals that say what to do", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const tools = nuocadTools({ prefix: "cad_" });
    const wrongTool = await callTool(tools, "cad_execute", { id: "inspect.measure", intent: "measure", expected_revision: 0 }, ctx);
    expect(wrongTool).toMatchObject({ isError: true, structured: { error: { code: "BadParams", context: { pointer: "/id" } } } });
    expect(wrongTool.text).toContain("call cad_read");
    expect((await callTool(tools, "cad_read", { id: "solid.extrude" }, ctx)).text).toContain("call cad_execute");
    const typo = await callTool(tools, "cad_read", { id: "inspect.measur" }, ctx);
    expect(typo.structured).toMatchObject({ error: { code: "UnknownCommand", fix: "did you mean inspect.measure?" } });
    expect((await callTool(tools, "cad_execute", { id: "sketch.create", params: { plane: "XY" }, expected_revision: 0 }, ctx)).structured).toMatchObject({ error: { context: { pointer: "/intent" } } });
    await callTool(tools, "cad_execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);
    const stale = await callTool(tools, "cad_execute", { id: "sketch.cancel", params: {}, intent: "stale", expected_revision: 0 }, ctx);
    expect(stale.structured).toMatchObject({ error: { code: "Conflict" } });
    expect((await callTool(tools, "nope", {}, ctx)).isError).toBe(true);
    expect((await callTool(tools, "cad_read", "not an object", ctx)).isError).toBe(true);
    const throwing = defineTool({ name: "boom", description: "throws", inputSchema: { type: "object" }, annotations: {}, handler: () => Promise.reject(new Error("kaput")) });
    expect(await callTool([throwing], "boom", {}, ctx)).toMatchObject({ isError: true, structured: { error: { code: "Internal", what: "boom failed: kaput" } } });
  });

  // Value: protects=a sent operationId is the mutation's, so a retry after a lost answer returns the committed result
  // and lands nothing twice (open decision 3 of the agent-interface plan: minted when absent, the caller's when sent);
  // fails_when=the tools or the runtime mint a new id over the caller's (the retry is a second step, or a Conflict);
  // why_new=Mutation.operationId is new; seam=callTool; no_claim=get_operation.
  it("keeps a caller's operationId, so a retry is answered with the committed result", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const tools = nuocadTools();
    const call = { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0, operationId: "op-1" };
    const first = await callTool(tools, "execute", call, ctx);
    const again = await callTool(tools, "execute", call, ctx);
    expect(first.structured).toMatchObject({ revision: 1, operationId: "op-1" });
    expect(again.structured).toMatchObject({ revision: 1, operationId: "op-1" });
    expect(runtime.ops.getState().steps).toHaveLength(1);
  });

  // Value: protects=the retract tool carries `weaken` to the runtime: an agent retracts a requirement that is not met only
  // with why, and the log keeps the reason; fails_when=the handler or its input schema drops `weaken`, so a failing
  // requirement can never be retracted through MCP; why_new=the retract tool gained `weaken` (R4 of
  // docs/plans/2026-12-16-clearance-requirements.md); seam=none; no_claim=amend's `weaken` (a param of the amend itself).
  it("retracts a requirement that is not met only with weaken, and keeps the reason", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const tools = nuocadTools();
    // The tool states the op layer's limit on a reason as a literal (its entry loads no op layer): they must agree.
    const schema = tools.find((t) => t.name === "retract")!.inputSchema as { properties: { weaken: { properties: { reason: { maxLength: number } } } } };
    expect(schema.properties.weaken.properties.reason.maxLength).toBe(MAX_PROSE);
    await buildBox(tools, ctx);
    const steps: [string, Record<string, unknown>][] = [
      ["sketch.create", { plane: "XY" }],
      ["sketch.rectangle.two_point", { p0: [42, 0], p1: [60, 30] }],
      ["sketch.finish", {}],
      ["solid.extrude", { distance: 20, name: "Pin" }],
      // 2 mm apart, 5 required: the requirement fails.
      ["requirement.clearance", { prose: "the pin clears the box", a: "Box", b: "Pin", min_mm: 5 }],
    ];
    for (const [id, params] of steps) {
      const r = await callTool(tools, "execute", { id, params, intent: id, expected_revision: ctx.revision }, ctx);
      expect(r.isError, r.text).toBeUndefined();
    }
    const req = runtime.ops.getState().requirement_rows![0]!;
    expect(req.status).toBe("fail");
    const bare = await callTool(tools, "retract", { step_id: req.step, intent: "away", expected_revision: ctx.revision }, ctx);
    expect(bare).toMatchObject({ isError: true, structured: { error: { code: "BadParams", context: { pointer: "/weaken" } } } });
    const why = await callTool(tools, "retract", { step_id: req.step, weaken: { reason: "the pin moves in the next revision" }, intent: "away, with why", expected_revision: ctx.revision }, ctx);
    expect(why.isError, why.text).toBeUndefined();
    expect(runtime.ops.getState().requirement_rows).toBeUndefined();
    expect(runtime.ops.entries().at(-1)!.entry).toMatchObject({ kind: "retract", stepId: req.step, weaken: { reason: "the pin moves in the next revision", while: "fail" } });
  });
});

describe("picking, changing and extending the tools", () => {
  // Value: protects=a pick of commands holds at every door (the plan's "What `commands` limits holds at every door"):
  // execute refuses a command outside it as unknown with the nearest inside, list_commands and the commands resource
  // given the pick hold none outside,
  // describe_command refuses it, execute's description names only the commands inside, and amend refuses a step of a
  // command outside; fails_when=one door forgets the pick (an agent reaches solid.extrude through describe or amend);
  // why_new=picking is new; seam=callTool, listTools; no_claim=batch (not built yet).
  it("limits every tool to the commands picked", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const all = nuocadTools();
    await buildBox(all, ctx);
    const tools = nuocadTools({ commands: ["sketch.*"] });
    const extrude = await callTool(tools, "execute", { id: "solid.extrude", params: { distance: 5 }, intent: "x", expected_revision: ctx.revision }, ctx);
    expect(extrude.structured).toMatchObject({ error: { code: "UnknownCommand" } });
    expect((extrude.structured as { error: { fix: string } }).error.fix).toMatch(/^did you mean sketch\./);
    const listed = (await callTool(tools, "list_commands", {}, ctx)).structured as { commands: { id: string }[] };
    expect(listed.commands.length).toBeGreaterThan(5);
    expect(listed.commands.filter((c) => !c.id.startsWith("sketch."))).toEqual([]);
    // The commands resource, given the same pick, lists what list_commands lists (a client reads it as the catalogue).
    const catalogue = nuocadResources({ commands: ["sketch.*"] }).find((r) => r.name === "commands")!;
    expect((await catalogue.read("nuocad://commands", {}, ctx)) as { json: { commands: { id: string }[] } }).toEqual({ json: { commands: listed.commands } });
    expect((await callTool(tools, "describe_command", { id: "solid.extrude" }, ctx)).isError).toBe(true);
    expect((await callTool(tools, "read", { id: "inspect.measure" }, ctx)).isError).toBe(true);
    const described = await listTools(tools, ctx);
    expect(described.find((t) => t.name === "execute")!.description).not.toContain("solid.extrude");
    const state = (await callTool(tools, "get_state", {}, ctx)).structured as { steps: { stepId: string; command: string }[] };
    const extrudeStep = state.steps.find((s) => s.command === "solid.extrude")!.stepId;
    expect((await callTool(tools, "amend", { step_id: extrudeStep, params: { distance: 1 }, intent: "x", expected_revision: ctx.revision }, ctx)).structured).toMatchObject({ error: { context: { pointer: "/step_id" } } });
    expect((await callTool(tools, "retract", { step_id: extrudeStep, intent: "x", expected_revision: ctx.revision }, ctx)).isError).toBe(true);
    // A typo inside the pick is answered with the nearest id inside it, not the nearest of all commands.
    const typo = await callTool(tools, "describe_command", { id: "sketch.inspect.measure" }, ctx);
    expect((typo.structured as { error: { code: string; fix: string } }).error).toMatchObject({ code: "UnknownCommand", fix: expect.stringMatching(/^did you mean sketch\./) });
    // A conflict of a step outside the pick cannot be resolved either: retracting it through resolve is a retract.
    await callTool(all, "execute", { id: "solid.fillet", params: { edges: [{ step: extrudeStep, role: "side:l1|side:l2" }], radius: 2 }, intent: "a corner", expected_revision: ctx.revision }, ctx);
    const filleted = await ctx.state();
    const filletStep = filleted.ok ? filleted.value.steps.find((s) => s.command === "solid.fillet")!.stepId : null;
    await callTool(all, "retract", { step_id: extrudeStep, intent: "orphan the corner", expected_revision: ctx.revision }, ctx);
    const conflicts = ((await callTool(all, "get_state", {}, ctx)).structured as { conflicts: { conflictKey: string; ownerStep: string }[] }).conflicts;
    expect(conflicts).toMatchObject([{ ownerStep: filletStep }]);
    const resolve = await callTool(tools, "resolve", { conflict_key: conflicts[0]!.conflictKey, choice: { retract: true }, intent: "x", expected_revision: ctx.revision }, ctx);
    expect(resolve.structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/conflict_key" } } });
    expect(((await callTool(all, "get_state", {}, ctx)).structured as { conflicts: unknown[] }).conflicts).toHaveLength(1);
  });

  // Value: protects=the agent's params reach the command whatever keys they hold, `code` and `recovery` included;
  // fails_when=params that look like an error value are answered as the tool's refusal (the agent's own params echoed
  // as the error) and the command never runs; why_new=code review of the MCP library branch (finding 5); seam=callTool.
  it("passes params with error-like keys to the command", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const r = await callTool(nuocadTools(), "execute", { id: "sketch.create", params: { plane: "XY", code: "A1", recovery: "x" }, intent: "a sketch", expected_revision: 0 }, ctx);
    expect(r.structured).toMatchObject({ error: { code: "BadParams" } });
    expect((r.structured as { error: { context: { pointer: string } } }).error.context.pointer).toMatch(/^\/(code|recovery)$/);
  });

  // Value: protects=the revision a context offers follows a document its own request replaced (New, Open), and its
  // mutations build no snapshot; dispose ends the session it opened over a CadRuntime; fails_when=ctx.meta keeps the old
  // document's revision after a New (every host-tool mutation a Conflict), tool calls mesh every body, or a context
  // leaves its session behind; why_new=code review (findings 2, 6 and 8); seam=toolContext over a CadRuntime.
  it("follows a replaced document, builds no snapshots, and ends its session", async () => {
    const runtime = await loadCadRuntime();
    const snapshot = vi.spyOn(runtime, "snapshot");
    const disconnect = vi.spyOn(runtime, "disconnect");
    const ctx = toolContext(runtime);
    const tools = nuocadTools();
    await buildBox(tools, ctx);
    expect(snapshot).not.toHaveBeenCalled();
    expect(ctx.revision).toBe(4);
    const fresh = await ctx.request({ kind: "new" });
    expect(fresh.kind).toBe("snapshot");
    expect(ctx.revision).toBe(0);
    const r = await ctx.execute("sketch.create", { plane: "XY" }, ctx.meta("after New"));
    expect(r.ok && r.value.revision).toBe(1);
    ctx.dispose();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  // Value: protects=the revision a context offers after another client replaced the document (the user's New or Open
  // in the app beside the agent) drops to the new document's, while within one document a late push of an older
  // revision never moves it back; and a commands.changed push makes the next list ask the runtime again;
  // fails_when=the context keeps the highest revision across documents (after the user's New every agent mutation is a
  // Conflict until the new design passes the old count), takes every push as is (a late push makes the agent's next call
  // stale), or keeps a command list a registration made stale; why_new=only the context's own New and a push within one
  // document were covered; seam=an endpoint over a CadRuntime session whose pushes the test can add to;
  // no_claim=registrations at run time (step E2), stood in for by the pushed commands.changed.
  it("follows another client's New, ignores a late push of an older revision, and drops its command list on commands.changed", async () => {
    const runtime = await loadCadRuntime();
    const listeners = new Set<(p: Pushed) => void>();
    const push = (p: Pushed): void => listeners.forEach((l) => l(p));
    const session = runtime.connect(push);
    let listed = 0;
    const endpoint: RuntimeEndpoint = {
      request: async (req) => {
        if (req.kind === "commands") listed++;
        return runtime.handle(req, session);
      },
      onPush: (l) => (listeners.add(l), () => void listeners.delete(l)),
    };
    const ctx = toolContext(endpoint);
    const tools = nuocadTools();
    await buildBox(tools, ctx);
    expect(ctx.revision).toBe(4);
    const ui = runtime.connect();
    expect(runtime.handle({ kind: "new" }, ui).kind).toBe("snapshot");
    expect(ctx.revision).toBe(0);
    const first = await callTool(tools, "execute", { id: "sketch.create", params: { plane: "XY" }, intent: "after the user's New", expected_revision: ctx.revision }, ctx);
    expect(first.isError, first.text).toBeUndefined();
    expect(ctx.revision).toBe(1);
    push({ kind: "revision", revision: 0, document: runtime.changeKey.document }); // late: from before the sketch
    expect(ctx.revision).toBe(1);

    expect(listed).toBe(1);
    await callTool(tools, "list_commands", {}, ctx);
    expect(listed).toBe(1);
    push({ kind: "commands.changed", registry: 99 });
    await callTool(tools, "list_commands", {}, ctx);
    expect(listed).toBe(2);
    ctx.dispose();
  });

  // Value: protects=what a host changes shows where a client looks (a prefix, a rename, a description edited from the
  // default, an exclusion), the instructions name the renamed tools, and an override that tells an auto-approving client
  // less than the truth throws when the list is built (principle 4); fails_when=an override marks execute read-only or
  // drops a hint silently, or two tools end up with one name; why_new=overrides are new; seam=nuocadTools, listTools.
  it("renames, re-describes and leaves out tools, and refuses a looser annotation", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({
      prefix: "cad_",
      exclude: ["retract", "resolve"],
      override: { execute: { description: (d) => `${d}\nPrefer whole millimetres.` }, get_state: { name: "design_state", annotations: { openWorldHint: false } } },
    });
    const listed = await listTools(tools, ctx);
    expect(listed.map((t) => t.name)).toEqual(["cad_read", "cad_execute", "cad_batch", "cad_list_commands", "cad_describe_command", "design_state", "cad_get_history", "cad_get_operation", "cad_amend"]);
    expect(listed.find((t) => t.name === "cad_execute")!.description).toMatch(/solid\.extrude.*\nPrefer whole millimetres\.$/s);
    expect(listed.find((t) => t.name === "cad_read")!.annotations).toMatchObject({ readOnlyHint: true });
    expect(defaultInstructions({ prefix: "cad_", override: { get_state: { name: "design_state" } } })).toContain("design_state");
    expect(() => nuocadTools({ override: { execute: { annotations: { readOnlyHint: true } } } })).toThrow(/readOnlyHint.*never looser/);
    expect(() => nuocadTools({ override: { read: { annotations: { openWorldHint: true } } } })).not.toThrow(); // stricter
    expect(() => nuocadTools({ override: { read: { name: "execute" } } })).toThrow("two tools are named execute");
    expect(() => defineTool({ name: "has space", description: "", inputSchema: { type: "object" }, annotations: {}, handler: async () => answer(null) })).toThrow(/tool name/);
  });

  // Value: protects=wrappers run outermost first around every tool, may change the arguments, and may refuse without
  // calling the tool, the refusal reaching the caller as a tool error; fails_when=wrappers run in reverse order, a
  // refusing wrapper still runs the handler (the design changes though the host refused), or wrapping drops a tool's
  // name or annotations; why_new=wrapTools is new; seam=callTool.
  it("runs wrappers outermost first, and lets one refuse", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const order: string[] = [];
    const tools = wrapTools(
      nuocadTools(),
      async (call, next) => {
        order.push(`outer ${call.tool.name}`);
        if (call.tool.name === "execute" && call.args["id"] === "solid.fillet") return refusal({ code: "Disabled", what: "fillets need approval", recovery: "ask the user", sideEffects: "none", context: {} });
        return next(call);
      },
      async (call, next) => {
        order.push(`inner ${call.tool.name}`);
        return next({ ...call, args: { ...call.args, intent: `[agent] ${String(call.args["intent"])}` } });
      },
    );
    expect(tools.find((t) => t.name === "read")!.annotations).toMatchObject({ readOnlyHint: true });
    await callTool(tools, "execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);
    expect(order).toEqual(["outer execute", "inner execute"]);
    expect(runtime.ops.getState().steps[0]!.intent).toBe("[agent] a sketch");
    const refused = await callTool(tools, "execute", { id: "solid.fillet", params: {}, intent: "round", expected_revision: 1 }, ctx);
    expect(refused).toMatchObject({ isError: true, structured: { error: { code: "Disabled" } } });
    expect(order).toEqual(["outer execute", "inner execute", "outer execute"]);
  });

  // Value: protects=a host tool beside NuoCAD's runs through the same runtime and context: it reads and executes, and
  // the revision its meta carries is the one NuoCAD's tools moved last; fails_when=a host tool gets another context
  // or ctx.meta carries a stale revision (its first mutation after an agent's is a Conflict); why_new=defineTool is new.
  it("runs a host's tool through the same runtime", async () => {
    const runtime = await loadCadRuntime();
    const ctx = toolContext(runtime);
    const plate = defineTool({
      name: "plate",
      description: "A rectangular plate from a width, a depth and a thickness, in mm.",
      inputSchema: { type: "object", properties: { width: { type: "number" }, depth: { type: "number" }, thickness: { type: "number" } }, required: ["width", "depth", "thickness"] },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      async handler(args, c) {
        const run = async (id: string, params: Record<string, unknown>) => c.execute(id, params, c.meta(`plate: ${id}`));
        for (const [id, params] of [["sketch.create", { plane: "XY" }], ["sketch.rectangle.two_point", { p0: [0, 0], p1: [args["width"], args["depth"]] }], ["sketch.finish", {}], ["solid.extrude", { distance: args["thickness"], name: "Plate" }]] as const) {
          const r = await run(id, params as Record<string, unknown>);
          if (!r.ok) return refusal(r.error);
        }
        const m = await c.read("inspect.measure", { body: "Plate" });
        return m.ok ? answer(m.value) : refusal(m.error);
      },
    });
    const tools = [...nuocadTools(), plate];
    await callTool(tools, "execute", { id: "sketch.create", params: { plane: "XZ" }, intent: "an agent's sketch first", expected_revision: 0 }, ctx);
    await callTool(tools, "execute", { id: "sketch.cancel", params: {}, intent: "not that one", expected_revision: 1 }, ctx);
    const made = await callTool(tools, "plate", { width: 50, depth: 20, thickness: 4 }, ctx);
    expect(made.isError, made.text).toBeUndefined();
    expect(volumeOf(made)).toBeCloseTo(50 * 20 * 4, 6);
  });
});

/** A worker's scope and a client's transport in process (tests/library.test.ts has the same). */
function channel(): { scope: WorkerScope; transport: Transport; toWorker(data: unknown): void } {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const toWorker = (data: unknown): void => {
    for (const l of listeners) l({ data } as MessageEvent);
  };
  const transport: Transport = { postMessage: (data) => queueMicrotask(() => toWorker(data)), onmessage: null };
  const scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })), addEventListener: (_t, l) => void listeners.push(l) };
  return { scope, transport, toWorker };
}

describe("the tools over a runtime in a worker", () => {
  // Value: protects=principle 3 (the tools reach a runtime only through the protocol): the same tools over a
  // RuntimeClient on a MessagePort (a server beside the UI, Studio's case) build and measure a box, and the revision the
  // context offers follows a change the UI made (the pushed revision), so the agent's next call is not stale;
  // fails_when=a tool reaches past the protocol, or the context ignores pushes (every agent call after a UI edit is a
  // Conflict); why_new=further clients and the tools layer are new; seam=serveRuntime, RuntimeClient over a port.
  it("serves an agent beside the UI over a port", async () => {
    const { scope, transport, toWorker } = channel();
    const ui = new RuntimeClient(transport);
    const served = serveRuntime({}, {}, scope);
    const { port1, port2 } = new MessageChannel();
    toWorker({ nuocad: 1, kind: "connect", port: port2 });
    await served;
    const agent = new RuntimeClient(port1);
    try {
      await Promise.all([ui.ready, agent.ready]);
      const ctx = toolContext(agent);
      const tools = nuocadTools();
      await buildBox(tools, ctx);
      expect(volumeOf(await callTool(tools, "read", { id: "inspect.measure" }, ctx))).toBeCloseTo(24000, 6);
      const ui0 = await ui.request({ kind: "snapshot" });
      if (ui0.kind !== "snapshot") throw new Error("no snapshot");
      expect(ui0.snapshot.state.revision).toBe(4);
      const pushed = new Promise((r) => ctx.onPush(r));
      await ui.request({ kind: "mutate", mutation: { call: { op: "undo" }, intent: "the user undoes the extrude", expectedRevision: 4 } });
      expect(await pushed).toMatchObject({ kind: "revision", revision: 5 });
      expect(ctx.revision).toBe(5);
      const again = await callTool(tools, "execute", { id: "edit.redo", params: {}, intent: "put it back", expected_revision: ctx.revision }, ctx);
      expect(again.isError, again.text).toBeUndefined();
      await agent.close();
      expect(await agent.request({ kind: "state" })).toMatchObject({ kind: "failed" });
    } finally {
      port1.close();
    }
  });

  // Value: protects=a RuntimeClient on a MessagePort whose other end closes (the window reloaded, the worker died)
  // answers its waiting request as failed; fails_when=only the error event, which a MessagePort never fires, ends the
  // waiting, so every agent call hangs; why_new=code review (finding 4); seam=RuntimeClient over a MessageChannel.
  it("fails the waiting requests when the port closes", async () => {
    const { port1, port2 } = new MessageChannel();
    const client = new RuntimeClient(port1);
    port2.postMessage({ nuocad: 1, kind: "ready" });
    await client.ready;
    const waiting = client.request({ kind: "state" }); // nobody answers it
    port2.close();
    expect(await waiting).toMatchObject({ kind: "failed", error: { what: expect.stringMatching(/port closed/) } });
  });
});

describe("renderCompact", () => {
  // Value: protects=the text a model reads beside the JSON: empty fields dropped, numbers rounded to 1e-6 and tiny ones to
  // 0, like rows as one table, long lists cut with a count; fails_when=noise (nulls, empty lists, float tails) reaches
  // the model, or a long list is sent whole; why_new=the renderer is new; seam=none; no_claim=token counts.
  it("drops empty fields, rounds numbers, tabulates like rows and cuts long lists", () => {
    const text = renderCompact({
      revision: 3,
      name: null,
      created: [],
      center: [1.00000000049, 2e-12, -3.1415926535],
      bodies: [{ name: "Box", volume: 24000.0000000001, note: null }, { name: "Lid", volume: 1.5 }],
      ids: Array.from({ length: 25 }, (_, i) => `p${i}`),
    });
    expect(text).toBe(
      [
        "revision: 3",
        "center: [1, 0, -3.141593]",
        "bodies: 2 items",
        "  | name | volume |",
        "  | Box | 24000 |",
        "  | Lid | 1.5 |",
        `ids: [${Array.from({ length: 20 }, (_, i) => `p${i}`).join(", ")}, … 5 more]`,
      ].join("\n"),
    );
    const rows = renderCompact({ steps: Array.from({ length: 23 }, (_, i) => ({ id: `s${i}`, nested: { a: i } })) });
    expect(rows.split("\n").at(-1)).toBe("  … 3 more");
  });
});
