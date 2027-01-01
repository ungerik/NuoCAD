// The view commands for agents through the MCP tools (docs/plans/2027-01-01-agent-command-interfaces.md): what `read` gives
// is what `view`, `screenshot` and `execute` take, and a saved view whose target changed is not looked from unasked.

import { expect, it } from "vitest";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { viewTools } from "../src/mcp/view.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { axes } from "../src/view/orbit.js";
import { orbitCamera } from "../src/view/cameras.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import { expectClose, kernel, solver } from "./support.js";

type Said = Record<string, any>;

function agent() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime), tools = [...nuocadTools(), ...viewTools(headlessViewEndpoint(() => snapshotOf(ctx)))];
  const call = async (tool: string, args: Said) => (await callTool(tools, tool, args, ctx)) as { structured: Said; text: string; isError?: boolean };
  const good = async (tool: string, args: Said) => {
    const r = await call(tool, args);
    expect(r.isError, r.text).toBeFalsy();
    return r.structured;
  };
  const revision = async () => (await good("get_state", {}))["revision"] as number;
  return {
    call, good,
    run: async (id: string, params: Said) => good("execute", { id, params, intent: id, expected_revision: await revision() }),
    read: async (id: string, params: Said = {}) => (await good("read", { id, params }))["value"] as Said,
    view: (id: string, params: Said = {}) => call("view", { id, params }),
  };
}
const back = (camera: Said) => axes(orbitCamera(camera as never)).back;

it("finds a hidden face, looks at it square, saves the view and comes back to it while it holds", async () => {
  const a = agent();
  const inner = (await a.run("solid.box", { corner: [0, 0, 0], length: 20, width: 20, height: 20, name: "Inner" }))["feature"] as string;
  await a.run("solid.box", { corner: [-10, -40, -10], length: 40, width: 10, height: 40, name: "Wall" });
  const behind = await a.read("browser.show_hidden_at", { origin: [10, -100, 10], direction: [0, 1, 0] });
  expect(behind["hidden"]).toEqual(["Inner"]);
  const face = { ...behind["hits"][1].enter.face, body: "Inner" };
  const square = await a.read("view.normal_to", { target: face });
  const shown = await a.good("screenshot", { camera: square["camera"], isolate: ["Inner"], labels: "faces" });
  expect(shown["labelled"]).toMatchObject([{ body: "Inner" }]);
  await a.run("view.save", { name: "The hidden face", camera: square["camera"], targets: [face] });
  await a.view("view.apply", { view: "iso" });
  const again = await a.view("view.apply", { saved: "The hidden face" });
  expect(again.structured).toMatchObject({ target: "agent", camera: { target: square["camera"].target, distance: expect.closeTo(square["camera"].distance, 3) }, saved: { name: "The hidden face", status: "current" } });
  expect((await a.view("view.state")).structured["agent"].camera).toEqual(again.structured["camera"]);

  // The box moves along: so does the view.
  await a.run("solid.move", { bodies: ["Inner"], translate: [0, 0, 100] });
  const moved = await a.view("view.apply", { saved: "The hidden face" });
  expect(moved.structured["saved"].status).toBe("moved");
  expectClose(moved.structured["camera"].target[2], 110);
  expect(moved.text).toMatch(/has moved/);

  // It grows: the view is refused, with what changed, and taken only when asked for.
  const state = await a.good("get_state", {});
  await a.good("amend", { step_id: inner, params: { length: 30 }, intent: "longer", expected_revision: state["revision"] });
  const stale = await a.view("view.apply", { saved: "The hidden face" });
  expect(stale.isError).toBe(true);
  expect(stale.structured["error"]).toMatchObject({ code: "UnresolvedReference", context: { pointer: "/params/saved", targets: [{ status: "changed" }] } });
  expect((await a.view("view.state")).structured["agent"].camera).toEqual(moved.structured["camera"]);
  const used = await a.view("view.apply", { saved: "The hidden face", stale: "use" });
  expect(used.structured).toMatchObject({ camera: { target: square["camera"].target }, saved: { status: "stale" } });

  for (const [params, pointer] of [[{ saved: "Nothing" }, "/params/saved"], [{ saved: "" }, "/params/saved"], [{ saved: "The hidden face", view: "iso" }, "/params"], [{ saved: "The hidden face", stale: true }, "/params/stale"]] as const) {
    const r = await a.view("view.apply", params);
    expect(r.structured["error"].context.pointer).toBe(pointer);
  }
});

it("turns the standard views of pictures, the view tool and Home with the design's frame, and edit.try leaves them", async () => {
  const a = agent();
  await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Part" });
  const before = back((await a.view("view.apply", { view: "front" })).structured["camera"]);
  expect(before.map((v) => Math.round(v) + 0)).toEqual([0, -1, 0]);
  const tried = await a.read("edit.try", { id: "view.frame", params: { front: [1, 0, 0], top: [0, 0, 1] } });
  expect(tried).toMatchObject({ would: "land", harm: false, impact: { bodies: [] } });
  expect(back((await a.view("view.apply", { view: "front" })).structured["camera"]).map((v) => Math.round(v) + 0)).toEqual([0, -1, 0]);
  await a.run("view.frame", { front: [1, 0, 0], top: [0, 0, 1] });
  expect(back((await a.view("view.apply", { view: "front" })).structured["camera"]).map((v) => Math.round(v) + 0)).toEqual([1, 0, 0]);
  expect(back((await a.good("screenshot", { view: "right" }))["camera"]).map((v) => Math.round(v) + 0)).toEqual([0, 1, 0]);
  const home = back((await a.view("view.home")).structured["camera"]);
  expect(home.every((v) => v > 0.5)).toBe(true);
});

it("finds a body by part of its name, and says whether an earlier continuity check still holds for it", async () => {
  const a = agent();
  const step = (await a.run("solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Left bracket" }))["feature"] as string;
  await a.run("solid.box", { corner: [0, 50, 0], length: 5, width: 5, height: 5, name: "Peg" });
  const revision = (await a.good("get_state", {}))["revision"] as number;
  const found = await a.read("browser.find", { text: "brack", kinds: ["body"] });
  expect(found).toMatchObject({ total: 1, incomplete: false, found: [{ kind: "body", name: "Left bracket", ref: { body: "Left bracket" } }] });
  // The reference it gives is what the next read takes.
  const checked = await a.read("inspect.continuity", found["found"][0].ref);
  const kept = await a.read("view.status_details", found["found"][0].ref);
  expect(kept["evaluations"]).toMatchObject([{ evaluation: checked["evaluation"], status: "applies", bodies: [{ body: "Left bracket", status: "same", summary: { sharp: checked["summary"].sharp } }] }]);
  expect((await a.good("get_state", {}))["revision"]).toBe(revision);
  await a.good("amend", { step_id: step, params: { height: 12 }, intent: "higher", expected_revision: revision });
  expect((await a.read("view.status_details", { evaluation: checked["evaluation"] }))["evaluations"]).toMatchObject([{ status: "outdated" }]);
  const unknown = await a.call("read", { id: "view.status_details", params: { evaluation: "continuity-99" } });
  expect(unknown.structured["error"].context.candidates).toEqual([checked["evaluation"]]);
  expect((await a.call("read", { id: "browser.find", params: {} })).structured["error"].context.pointer).toMatch(/text$/);
});
