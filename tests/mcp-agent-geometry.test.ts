// The geometry analyses for agents through the MCP tools (docs/plans/2027-01-01-agent-command-interfaces.md): what a read names
// is what the next change takes, a proposal is judged before it lands, and a refusal says what to send instead.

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

it("finds corners too tight for the cutter, widens them, and proves the fillet it has then", async () => {
  const a = agent();
  await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });
  await a.run("solid.box", { corner: [10, 8, 5], length: 20, width: 14, height: 15, operation: "cut", targets: ["Block"] });
  const upright = ((await a.read("model.edges", { body: "Block" }))["edges"] as Said[]).filter((e) => Math.abs(e["mid"][2] - 12.5) < 1e-6).map((e) => e["edge"]);
  await a.run("solid.fillet", { edges: upright, radius: 3 });
  const revision = await a.revision(), tight = await a.read("inspect.curvature_map", { min_radius: 4, side: "hollow" });
  const failing = (tight["faces"] as Said[]).filter((f) => f["verdict"] === "fails");
  expect(failing).toHaveLength(4);
  // The face that fails names the feature that made it.
  const feature = failing[0]!["face"].step as string;
  await a.good("amend", { step_id: feature, params: { radius: 4.5 }, intent: "room for an 8 mm cutter", expected_revision: revision });
  expect(await a.read("inspect.curvature_map", { min_radius: 4, side: "hollow" })).toMatchObject({ passes: true });
  const proof = await a.read("document.certify_geometry", { features: [feature] });
  expect(proof).toMatchObject({ all_proven: true });
  expect((proof["claims"] as Said[]).filter((c) => c["kind"] === "blend_radius").map((c) => c["nominal"])).toEqual([4.5, 4.5, 4.5, 4.5]);
  // Reads leave the design where it was.
  expect(await a.revision()).toBe(revision + 1);
});

it("looks at how sections would be joined, and lofts them as they are", async () => {
  const a = agent(), sketches: string[] = [];
  for (const [z, x, y] of [[0, 1, 0], [30, Math.cos(0.5), Math.sin(0.5)]] as const) {
    sketches.push((await a.run("sketch.create", { plane: { origin: [0, 0, z], x_dir: [x, y, 0], y_dir: [-y, x, 0] } }))["feature"]);
    await a.run("sketch.rectangle.two_point", { p0: [-10, -10], p1: [10, 10] });
    await a.run("sketch.finish", {});
  }
  const sections = sketches.map((sketch) => ({ sketch })), plan = await a.read("solid.loft.handles", { sections });
  expect(plan["twist"][0].mean_deg).toBeCloseTo((0.5 * 180) / Math.PI, 6);
  const loft = (await a.run("solid.loft", { sections, name: "Tower" }))["feature"];
  expect((await a.read("solid.loft.handles", { feature: loft }))["lines"]).toEqual(plan["lines"]);
});

it("says what a read would take when it can't use what it was given", async () => {
  const a = agent();
  await a.run("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Box" });
  const edge = ((await a.read("model.edges", { body: "Box" }))["edges"] as Said[])[0]!["edge"];
  const both = await a.call("read", { id: "inspect.draft", params: { pull: edge } });
  expect(both.isError).toBe(true);
  expect(both.text).toContain("either");
  const none = await a.call("read", { id: "solid.loft.handles", params: {} });
  expect(none.isError).toBe(true);
  expect(none.text).toContain("sections");
  const shown = await a.good("describe_command", { id: "document.certify_geometry" });
  expect(JSON.stringify(shown)).toContain("not_covered");
});

it("names the body that keeps a tool from a face, and the face is free once that body is moved", async () => {
  const a = agent();
  await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });
  const roof = (await a.run("solid.box", { corner: [-5, 10, 30], length: 50, width: 10, height: 4, name: "Roof" }))["feature"] as string;
  const top = ((await a.read("model.faces", { body: "Block" }))["faces"] as Said[]).find((f) => f["plane_normal"]?.[2] > 0.9)!["index"];
  const revision = await a.revision(), look = async () => (await a.read("inspect.accessibility", { bodies: ["Block"], tool: { diameter: 4 } }))["faces"].find((f: Said) => f["index"] === top) as Said;
  const shut = await look();
  expect(shut["status"]).toBe("partly");
  expect(shut["regions"].filter((r: Said) => r["why"] === "blocked").flatMap((r: Said) => r["blockers"].map((b: Said) => b["body"]))).toContain("Roof");
  await a.good("amend", { step_id: roof, params: { corner: [-5, 60, 30] }, intent: "out of the way", expected_revision: revision });
  expect(await look()).toMatchObject({ status: "reachable", blocked: 0 });
  const refused = await a.call("read", { id: "inspect.accessibility", params: { obstacles: ["Nope"] } });
  expect(refused.structured["error"].code).toBe("UnresolvedReference");
  expect(await a.revision()).toBe(revision + 1);
});
