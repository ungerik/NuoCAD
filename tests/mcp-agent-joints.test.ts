// Joints, poses and dragging for agents through the MCP tools (docs/plans/2027-01-01-agent-command-interfaces.md): joined by
// what a read names, tried, done at the revision that was tried, refused when the design moved since, undone as one.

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
    run: async (id: string, params: Said) => good("execute", { id, params, intent: id, expected_revision: await revision() }),
    read: async (id: string, params: Said = {}) => (await good("read", { id, params }))["value"] as Said,
  };
}

/** A grounded base with a bore, and an arm with one, far from it. */
async function bored() {
  const a = agent();
  const bore = async (name: string, x: number) => {
    await a.run("component.create", { name, parent: "root" });
    await a.run("solid.box", { corner: [x, 0, 0], length: 40, width: 20, height: 5, name });
    await a.run("solid.cylinder", { diameter: 8, height: 5, base: [x + 10, 10, 0], operation: "cut", targets: [name] });
  };
  await bore("Base", 0);
  await bore("Arm", 100);
  await a.run("component.activate", { component: "root" });
  const rim = async (component: string, top: boolean) => {
    const edges = (await a.read("model.edges", { body: component }))["edges"] as Said[];
    return edges.find((e) => e["curve"] === "circle" && Math.abs(e["mid"][2] - (top ? 5 : 0)) < 1e-6)!["edge"];
  };
  return { a, hinge: { kind: "revolute", name: "Hinge", a: { occurrence: "Base:1", on: await rim("Base", true) }, b: { occurrence: "Arm:1", on: await rim("Arm", false) }, bring: "b", limits: [[-90, 90]] } };
}

it("joins two bores that a read named, drives the hinge to its limit, and one undo puts the parts back", async () => {
  const { a, hinge } = await bored(), before = await a.revision();
  const tried = await a.read("edit.try", { id: "joint.create", params: hinge });
  expect(tried).toMatchObject({ would: "land" });
  expect(await a.revision()).toBe(before);
  expect(await a.run("joint.create", hinge)).toMatchObject({ name: "Hinge", moved: [{ name: "Arm:1" }], freedom: expect.arrayContaining([expect.objectContaining({ name: "Arm:1", before: 6, after: 1 })]) });
  const made = await a.revision();
  const drag = { occurrence: "Arm:1", rotate: { origin: [10, 10, 5], axis: [0, 0, 1], angle: 120 } };
  const done = await a.run("occurrence.drag", drag);
  expect(done).toMatchObject({ reached: false, held_by: [{ name: "Hinge", limit: { value: "turn", at: 90 } }] });
  expect(done["left"].deg).toBeCloseTo(30, 4);
  expect((await a.read("joint.list"))["joints"][0]).toMatchObject({ state: "holds", values: [{ name: "turn", unit: "deg", at_limit: "to" }] });
  await a.run("edit.undo", {});
  expect((await a.read("joint.list"))["joints"][0]["values"][0]["value"]).toBe(0);
  expect(await a.revision()).toBeGreaterThan(made);
});

it("refuses a drag worked out for a design that moved since, and says what a move would open", async () => {
  const { a, hinge } = await bored();
  await a.run("joint.create", hinge);
  const then = await a.revision();
  await a.run("solid.box", { corner: [0, 50, 0], length: 5, width: 5, height: 5, name: "New" });
  const stale = await a.call("execute", { id: "occurrence.drag", params: { occurrence: "Arm:1", rotate: { origin: [10, 10, 5], axis: [0, 0, 1], angle: 10 } }, intent: "turn it", expected_revision: then });
  expect(stale.isError).toBe(true);
  expect(stale.text).toContain("Conflict");
  const off = await a.call("execute", { id: "occurrence.move", params: { occurrence: "Arm:1", translate: [0, 0, 9] }, intent: "lift it", expected_revision: await a.revision() });
  expect(off.isError).toBe(true);
  expect(off.text).toMatch(/Hinge.*occurrence\.drag/s);
});

it("keeps a pose by a joint value, lets parts go, and finds what an edit opened", async () => {
  const { a, hinge } = await bored();
  await a.run("joint.create", hinge);
  await a.run("component.capture_position", { name: "Square", values: [{ joint: "Hinge", values: [90] }] });
  expect((await a.read("joint.list"))["joints"][0]["values"][0]["value"]).toBe(0);
  await a.run("component.apply_position", { name: "Square" });
  expect((await a.read("joint.list"))["joints"][0]["values"][0]["value"]).toBeCloseTo(90, 6);
  await a.run("joint.rigid_group", { occurrences: ["Base:1", "Arm:1"] });
  const held = await a.call("execute", { id: "occurrence.drag", params: { occurrence: "Arm:1", translate: [0, 5, 0] }, intent: "pull", expected_revision: await a.revision() });
  expect(held.isError).toBe(true);
  const free = await a.run("component.unlock", { component: "root", occurrences: ["Arm:1"] });
  expect(free["released"]).toHaveLength(1);
  expect((await a.read("joint.list"))["joints"].map((j: Said) => j["name"])).toEqual(["Hinge"]);
  const described = JSON.stringify(await a.good("describe_command", { id: "occurrence.drag" }));
  expect(described).toContain("collisions, which it does not look at");
});
