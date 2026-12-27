// The `ui` tool (src/mcp/ui.ts, docs/plans/2026-12-18-agent-views.md step V8): its params checked before anything
// reaches the app, its refusal where no tab is reachable, an endpoint's refusal passed on; a calls file's input steps
// exported from the debug window and refused by the headless recorder; a read's tolerance. The input itself, in the
// real app, is tests/browser-input.test.ts.

import { describe, expect, it } from "vitest";
import { callsFileOf } from "../src/bridge/callsExport.js";
import { Tap } from "../src/bridge/tap.js";
import { toolContext } from "../src/mcp/context.js";
import { callTool } from "../src/mcp/tool.js";
import { uiInput, uiTools, UiRefused, type UiEndpoint, type UiInput } from "../src/mcp/ui.js";
import { departure, recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { kernel, solver } from "./support.js";

const ctx = () => toolContext(new CadRuntime(kernel, solver));
const errorOf = (r: { structured: unknown }) => (r.structured as { error: { code: string; context: Record<string, unknown>; what: string; fix?: string } }).error;

describe("the ui tool's params", () => {
  it("takes the three kinds of point and fills in the defaults", () => {
    expect(uiInput("ui.click", { at: { x: 10, y: 20 } })).toEqual({ id: "ui.click", at: { x: 10, y: 20 }, button: "left", double: false, hold: false, shift: false, ctrl: false, alt: false, meta: false });
    expect(uiInput("ui.click", { at: { x: 10, y: 20 }, hold: true })).toMatchObject({ id: "ui.click", hold: true, double: false });
    expect(uiInput("ui.click", { at: { world: [1, 2, 3] }, button: "right", shift: true })).toMatchObject({ at: { world: [1, 2, 3] }, button: "right", shift: true });
    expect(uiInput("ui.drag", { from: { sketch: [0, 0] }, to: { sketch: [5, 5] }, via: [{ x: 1, y: 1 }] })).toMatchObject({ id: "ui.drag", via: [{ x: 1, y: 1 }], steps: 8 });
    expect(uiInput("ui.key", { key: "Escape", ctrl: true })).toMatchObject({ id: "ui.key", key: "Escape", ctrl: true });
    expect(uiInput("ui.text", { text: "12.5" })).toEqual({ id: "ui.text", text: "12.5" });
    expect(uiInput("ui.intent", { command: "sketch.line" })).toEqual({ id: "ui.intent", command: "sketch.line" });
  });

  it.each([
    ["ui.scroll", {}, "/id"],
    ["ui.click", {}, "/params/at"],
    ["ui.click", { at: { x: 1 } }, "/params/at"],
    ["ui.click", { at: { sketch: [1, 2, 3] } }, "/params/at"],
    ["ui.click", { at: { x: 1, y: 2 }, button: "fourth" }, "/params/button"],
    ["ui.click", { at: { x: 1, y: 2 }, shift: "yes" }, "/params/shift"],
    ["ui.click", { at: { x: 1, y: 2 }, key: "a" }, "/params/key"],
    ["ui.click", { at: { x: 1, y: 2 }, hold: 600 }, "/params/hold"],
    ["ui.click", { at: { x: 1, y: 2 }, hold: true, double: true }, "/params/hold"],
    ["ui.drag", { from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, steps: 0 }, "/params/steps"],
    ["ui.drag", { from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, via: [{ x: 1 }] }, "/params/via/0"],
    ["ui.key", { key: "" }, "/params/key"],
    ["ui.text", { text: "" }, "/params/text"],
    ["ui.intent", {}, "/params/command"],
  ])("refuses %s %j at %s", (id, params, pointer) => {
    const r = uiInput(id, params);
    expect("structured" in r).toBe(true);
    expect(errorOf(r as { structured: unknown })).toMatchObject({ code: "BadParams", context: { pointer } });
  });
});

describe("the ui tool", () => {
  it("is listed without a tab, and answers Unavailable", async () => {
    const r = await callTool(uiTools(null), "ui", { id: "ui.key", params: { key: "Escape" } }, ctx());
    expect(r.isError).toBe(true);
    expect(errorOf(r)).toMatchObject({ code: "Unavailable", context: { id: "ui.key" } });
  });

  it("passes the endpoint's answer on, and its refusal with the fix", async () => {
    const seen: UiInput[] = [];
    const endpoint: UiEndpoint = {
      async input(i) {
        seen.push(i);
        if (i.id === "ui.text") throw new UiRefused("Disabled", "the user does not let the agent use the mouse and keyboard", "ask the user", "Preferences › Compute & MCP › MCP & Agent access");
        return { points: [{ x: 5, y: 6 }], target: "canvas", tool: "sketch.line", dialog: null, selected: 0, revision: 3 };
      },
    };
    const ok = await callTool(uiTools(endpoint), "ui", { id: "ui.click", params: { at: { x: 5, y: 6 } } }, ctx());
    expect(ok.isError).toBeFalsy();
    expect(ok.text).toBe("ui.click at (5, 6) on canvas.\nNow: tool sketch.line, dialog none, 0 selected, revision 3.");
    const no = await callTool(uiTools(endpoint), "ui", { id: "ui.text", params: { text: "x" } }, ctx());
    expect(errorOf(no)).toMatchObject({ code: "Disabled", fix: "Preferences › Compute & MCP › MCP & Agent access" });
    expect(seen.map((i) => i.id)).toEqual(["ui.click", "ui.text"]);
  });
});

describe("input steps in calls files", () => {
  it("are exported from the debug window, refused input left out", () => {
    const tap = new Tap();
    const end = (target: string, params: unknown, result: unknown) => tap.end(tap.begin("s", "tools/call", target, params), { result });
    end("execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch" }, { content: [], structuredContent: { feature: "01MA9V2EZHDCZPBSZ2TNE9KJ58" } });
    end("ui", { id: "ui.click", params: { at: { sketch: [0, 0] } } }, { content: [], structuredContent: { points: [] } });
    end("ui", { id: "ui.key", params: { key: "a" } }, { content: [], structuredContent: { error: { code: "Disabled" } }, isError: true });
    const file = callsFileOf(tap.list(), "s", "now");
    expect(file.calls).toEqual([
      { intent: "a sketch", call: { op: "execute", id: "sketch.create", params: { plane: "XY" } } },
      { intent: "ui.click", input: "ui.click", params: { at: { sketch: [0, 0] } } },
    ]);
    expect(file.description).toContain("ui ui.key (refused Disabled)");
    expect(file.description).toContain("tests/sessions/browser/");
  });

  it("are refused by the headless recorder, which names the browser lane", () => {
    const r = recordCalls(kernel, solver, { description: "x", calls: [{ intent: "a sketch", call: { op: "sketch.create", params: { plane: "XY" } } }, { intent: "click", input: "ui.click", params: { at: { x: 1, y: 1 } } }] });
    expect(r).toEqual({ ok: false, what: "call 1 is an input step (ui.click): a calls file with input replays in the app, in the browser lane (tests/browser-input.test.ts)" });
  });

  it("a read's tolerance lets a number lie that far from the expected one", () => {
    expect(departure({ at: [40, 30] }, { at: [40.00000000000004, 30] })).toBe("/at/0: expected 40, got 40.00000000000004");
    expect(departure({ at: [40, 30] }, { at: [40.00000000000004, 30] }, "", 1e-9)).toBeNull();
    expect(departure({ at: [40, 30] }, { at: [40.1, 30] }, "", 1e-9)).toBe("/at/0: expected 40, got 40.1");
  });
});
