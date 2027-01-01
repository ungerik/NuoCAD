// The sketch commands made for agents through the MCP tools (docs/plans/2027-01-01-agent-command-interfaces.md): what a read
// offers is sent as it stands, a tried change is made at the revision it was tried at, and the features on a sketch follow.

import { expect, it } from "vitest";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { kernel, solver } from "./support.js";

type Said = Record<string, any>;

function agent() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime), tools = nuocadTools();
  const call = async (tool: string, args: Said) => (await callTool(tools, tool, args, ctx)) as { structured: Said; text: string; isError?: boolean };
  const good = async (tool: string, args: Said) => { const r = await call(tool, args); expect(r.isError, r.text).toBeFalsy(); return r.structured; };
  const revision = async () => (await good("get_state", {}))["revision"] as number;
  return {
    call, good, revision,
    run: async (id: string, params: Said = {}) => good("execute", { id, params, intent: id, expected_revision: await revision() }),
    read: async (id: string, params: Said = {}) => (await good("read", { id, params }))["value"] as Said,
  };
}

it("makes a roughly drawn profile a sized one, each step shown before it is made, and the shaft on it follows", async () => {
  const a = agent();
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Shaft" }))["feature"] as string;
  const axis = (await a.run("sketch.line", { points: [[0, 0], [60, 0]], construction: true, connect: false }))["created"].curves[0] as string;
  const sides = (await a.run("sketch.line", { points: [[0, 0], [0, 8], [60, 8.2], [60, 0.004]], connect: false }))["created"].curves as string[];
  await a.run("sketch.line", { points: [[60, 0.004], [0, 0]], connect: false });
  const revision = await a.revision();
  // What is loose is tied, but only after a look at it.
  const ties = { id: "sketch.loose_ends.tie", params: {} };
  const tried = await a.read("edit.try", ties);
  expect(tried).toMatchObject({ would: "land", revision });
  expect(await a.revision()).toBe(revision);
  expect((await a.good("execute", { ...ties, intent: "tie", expected_revision: revision }))["tied"].length).toBe(tried["result"].tied.length);
  expect((await a.call("execute", { ...ties, intent: "tie", expected_revision: revision })).structured["error"]).toMatchObject({ code: "Conflict" });
  // The top is nearly parallel to the axis: the read says so first, and its call is sent as it stands.
  const options = (await a.read("sketch.constrainer", { entities: [axis, sides[1]] }))["options"] as Said[];
  const best = options.find((o) => o["type"] === "parallel")!;
  expect(best["effect"]).toBe("adds");
  await a.good("execute", { ...best["call"], intent: "along the axis", expected_revision: await a.revision() });
  expect(await a.run("sketch.auto_constrain_from_datum", { datum: "origin" })).toMatchObject({ dof: 0 });
  const shown = (await a.read("sketch.inspect"))["constraints"] as Said[];
  expect(shown.some((c) => c["type"] === "parallel")).toBe(true);
  await a.run("sketch.finish");
  await a.run("solid.revolve", { sketch, axis: { sketch, curve: axis }, name: "Shaft" });
  const volume = async () => (await a.read("inspect.measure", { body: "Shaft" }))["bodies"][0].measures.volume_mm3 as number;
  const before = await volume(), at = await a.revision();
  // Shown or not, the body stays as it is, and a finished sketch is not opened where nothing is to change.
  const same = await a.run("sketch.loose_ends.tie", { sketch: "Shaft" });
  expect(same).toMatchObject({ feature: "", tied: [] });
  expect(await a.revision()).toBe(at);
  expect(await volume()).toBe(before);
});

it("describes the commands, and refuses what it cannot do without changing the design", async () => {
  const a = agent();
  await a.run("sketch.create", { plane: "XY" });
  const l = (await a.run("sketch.line", { points: [[0, 0], [10, 0]] }))["created"].curves[0] as string;
  for (const id of ["sketch.toggle_diameter", "sketch.loose_ends.tie", "sketch.auto_constrain_from_datum", "sketch.constrainer"]) expect((await a.good("describe_command", { id }))["id"] ?? id).toBe(id);
  const at = await a.revision();
  for (const [id, params] of [["sketch.toggle_diameter", { constraint: "nope", diameter: true }], ["sketch.loose_ends.tie", { points: [`${l}.start`, "nope"] }], ["sketch.auto_constrain_from_datum", { datum: l }]] as const) {
    expect((await a.call("execute", { id, params, intent: "no", expected_revision: at })).structured["error"], id).toMatchObject({ code: "BadParams" });
  }
  expect((await a.call("read", { id: "sketch.constrainer", params: { entities: ["nope"] } })).structured["error"]).toMatchObject({ code: "BadParams" });
  expect(await a.revision()).toBe(at);
});
