// The debug window's Export as a calls file (src/bridge/callsExport.ts, docs/plans/2026-12-18-agent-views.md V4): an
// agent's session, made through the real tools and kept by the tap as the agent got it, becomes a calls file that
// records again (bun scripts/project.ts record), its pictures' label tables checked by the software renderer.

import { describe, expect, it } from "vitest";
import { callsFileOf } from "../src/bridge/callsExport.js";
import { Tap } from "../src/bridge/tap.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { callToolResult } from "../src/mcp/dispatch.js";
import { callTool } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { viewTools } from "../src/mcp/view.js";
import { recordCalls, type RecordedCall, type RecordedRead } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { headlessViewEndpoint } from "../src/view/headless.js";
import { kernel, solver } from "./support.js";

/** A session of an agent over the tools nuocad-mcp serves, every call kept by `tap` as the relay keeps them. */
function agent(tap: Tap, session: string) {
  const runtime = new CadRuntime(kernel, solver);
  // The session as the relay names it; a getter's value (revision) must stay live, so the context is not spread.
  const ctx = Object.assign(Object.create(toolContext(runtime)) as ToolContext, { session });
  const tools = [
    ...nuocadTools(),
    ...viewTools(
      headlessViewEndpoint(async () => {
        const r = await ctx.request({ kind: "snapshot" });
        if (r.kind !== "snapshot") throw new Error(r.kind);
        return r.snapshot;
      }),
    ),
  ];
  return {
    ctx,
    async call(name: string, args: Record<string, unknown>) {
      const c = tap.begin(session, "tools/call", name, args);
      const reply = callToolResult(await callTool(tools, name, args, ctx));
      tap.end(c, { result: reply });
      return reply.structuredContent as Record<string, unknown>;
    },
  };
}

describe("a session exported as a calls file", () => {
  it("names a pattern's copy by the call that made the pattern", async () => {
    const tap = new Tap();
    const a = agent(tap, "s1");
    const run = (id: string, params: Record<string, unknown>, intent: string) => a.call("execute", { id, params, intent, expected_revision: a.ctx.revision });
    await run("solid.box", { length: 10, width: 10, height: 10, name: "Post" }, "a post");
    const row = (await run("solid.pattern.rectangular", { bodies: ["Post"], dir1: [1, 0, 0], count1: 3, spacing1: 20 }, "three posts"))["feature"] as string;
    await run("solid.fillet", { edges: [{ step: row, role: `${row}~3:+x|${row}~3:+z` }], radius: 1 }, "round the third one");
    const file = callsFileOf(tap.list(), "s1", "2026-12-25");
    expect(file.calls.at(-1)).toMatchObject({ call: { params: { edges: [{ step: "$1", role: "$1~3:+x|$1~3:+z" }] } } });
    const recorded = recordCalls(kernel, solver, file);
    if (!recorded.ok) throw new Error(recorded.what);
    expect(recorded.log).toMatch(/~3:\+x\|/);
  });

  it("records again, its step ids as references and its pictures checked", async () => {
    const tap = new Tap();
    const a = agent(tap, "s1");
    const run = (id: string, params: Record<string, unknown>, intent: string) => a.call("execute", { id, params, intent, expected_revision: a.ctx.revision });
    const sketch = (await run("sketch.create", { plane: "XY" }, "the plate's sketch"))["feature"] as string;
    await run("sketch.rectangle.two_point", { sketch, p0: [0, 0], p1: [40, 30] }, "its outline");
    await run("sketch.finish", { sketch }, "done");
    const plate = (await run("solid.extrude", { distance: 12, name: "Plate" }, "the plate"))["feature"] as string;
    await a.call("screenshot", { view: "iso", labels: "faces" });
    await a.call("amend", { step_id: plate, params: { distance: 20 }, current_names: true, intent: "thicker", expected_revision: a.ctx.revision });
    await a.call("get_state", {});
    await a.call("view", { id: "view.fit", params: { refs: [{ step: plate, role: "top" }] } });
    await a.call("screenshot", { labels: "faces" });
    await a.call("read", { id: "inspect.measure", params: {} });
    await a.call("view", { id: "view.highlight", params: { refs: ["Plate"] } });
    await run("solid.extrude", { distance: 0, name: "Flat" }, "nothing to extrude");

    const file = callsFileOf(tap.list(), "s1", "2026-12-20T00:00:00.000Z");
    const calls = file.calls as readonly (RecordedCall & RecordedRead)[];
    // The step ids the agent got are references to the calls that made them.
    expect(calls[1]!.call).toEqual({ op: "execute", id: "sketch.rectangle.two_point", params: { sketch: "$0", p0: [0, 0], p1: [40, 30] } });
    expect(calls[5]!.call).toEqual({ op: "amend", stepId: "$3", params: { distance: 20 }, current_names: true });
    expect(calls[6]!.params).toEqual({ refs: [{ step: "$3", role: "top" }] });
    // A picture's expect names its faces by tag and ref, not by pixel; every picture is given the camera it was taken
    // from, a standard view's too (it starts from the session's camera, the user's in a tab).
    expect(calls[4]).toMatchObject({ read: "view.render", params: { labels: "faces", camera: { target: expect.any(Array) } } });
    expect(calls[4]!.params).not.toHaveProperty("view");
    expect(calls[4]!.expect!["labelled"]).toContainEqual({ label: "F3", kind: "face", body: "Plate", index: 5, ref: { step: "$3", index: 5, role: "top" } });
    expect(JSON.stringify(calls[4]!.expect)).not.toContain("pixel");
    expect(calls[7]!.params).toMatchObject({ labels: "faces", camera: { target: expect.any(Array) } });
    expect(calls[8]).toMatchObject({ read: "inspect.measure", expect: { bodies: [{ name: "Plate" }] } });
    expect(calls[9]).toMatchObject({ intent: "nothing to extrude", refused: "BadParams" });
    expect(calls).toHaveLength(10);
    expect(file.description).toContain("Left out: get_state, view view.highlight.");

    const recorded = recordCalls(kernel, solver, file);
    expect(recorded).toMatchObject({ ok: true });
  });

  it("leaves out what reads the app, the user's view, a batch naming its own steps and calls with no reply", async () => {
    const tap = new Tap();
    const a = agent(tap, "s1");
    await a.call("screenshot", { source: "viewport" });
    await a.call("view", { id: "view.fit", params: { target: "user" } });
    await a.call("batch", { steps: [{ id: "sketch.create", params: { plane: "XY" } }, { id: "sketch.finish", params: { sketch: "$0" } }], intent: "a sketch", expected_revision: a.ctx.revision });
    const broken = tap.begin("s1", "tools/call", "execute", { id: "sketch.create", params: {}, intent: "lost" });
    tap.end(broken, { error: { code: -32001, message: "the tab went away" } });
    tap.end(tap.begin("s1", "resources/read", "nuocad://selection", {}), { result: {} });
    // The tab answers read's selection.get from its own store (mcp/view.ts withSelection): a recording's runtime has no
    // such read, so the selection is left out whichever tool asked for it.
    tap.end(tap.begin("s1", "tools/call", "read", { id: "selection.get" }), { result: { structuredContent: { count: 0, items: [], dialog: null } } });
    tap.end(tap.begin("s2", "tools/call", "read", { id: "inspect.measure" }), { result: { structuredContent: { value: { bodies: [] }, revision: 0 } } });
    const file = callsFileOf(tap.list(), "s1", "now");
    expect(file.calls).toEqual([]);
    expect(file.description).toContain("Left out: view.render of the user's view, view.fit of the user's view, batch naming its own steps, execute (no reply), nuocad://selection, selection.get.");
    // Every session: the other session's read is in.
    expect(callsFileOf(tap.list(), null, "now").calls).toEqual([{ intent: "inspect.measure", read: "inspect.measure", params: {}, expect: { bodies: [] } }]);
  });

  // Value: protects=the export maps retract and resolve, names a step id deep in a reply as $n.<path>, keeps a refused
  // read's code (Internal when none) without expect, trims an expect past 4 KB to its scalars, keeps only what a pixel pick met, and counts repeats;
  // fails_when=a mapping drops weaken or the conflict key, learn() skips nested ids, a huge reply lands whole in the
  // file, or refusals lose their code; why_new=the session test above makes none of these replies; seam=none;
  // no_claim=that such a file records again (replies are hand-made tap entries, not the tools').
  it("maps retract and resolve, names a nested step id by its path, keeps refusals, and trims a large expect", () => {
    const tap = new Tap();
    const id = (c: string) => `01JF${"0".repeat(21)}${c}`;
    const done = (target: string, params: unknown, result: unknown) => tap.end(tap.begin("s1", "tools/call", target, params), { result });
    done("execute", { id: "sketch.line", params: { sketch: "x" }, intent: "a line" }, { structuredContent: { feature: id("A"), created: { curves: [id("B")] } } });
    done("execute", { id: "sketch.fillet", params: { curve: id("B") } }, { structuredContent: { feature: id("C") } });
    done("retract", { step_id: id("A"), weaken: true }, { structuredContent: {} });
    done("resolve", { conflict_key: "k1", choice: "keep" }, { structuredContent: {} });
    done("read", { id: "inspect.measure", params: { bodies: [id("C")] } }, { isError: true, structuredContent: { error: { code: "BadParams", what: "no" } } });
    done("read", { id: "inspect.measure" }, { isError: true, structuredContent: {} });
    const value = { name: "Plate", count: 3, ok: true, none: null, faces: Array.from({ length: 600 }, (_, i) => ({ index: i })) };
    done("read", { id: "inspect.measure" }, { structuredContent: { value, revision: 4 } });
    done("get_state", {}, { structuredContent: {} });
    done("get_state", {}, { structuredContent: {} });
    // A pixel pick keeps what it met, not where: the file replays the picture's camera rounded, so the ray moves a hair.
    const hit = { body: "Plate", face: 5, face_ref: { step: id("C"), role: "top" }, point: [20.000013, 15, 12], normal: [0, 0, 1], depth: 88.000021 };
    done("view", { id: "view.pick", params: { pixels: [[10, 10], [0, 0]] } }, { structuredContent: { frame: "model", hits: [hit, null], width: 960, height: 600 } });
    done("view", { id: "view.pick", params: { rays: [{ origin: [20, 15, 100], dir: [0, 0, -1] }] } }, { structuredContent: { frame: "rays", hits: [hit] } });

    const file = callsFileOf(tap.list(), "s1", "now");
    expect(file.calls).toEqual([
      { intent: "a line", call: { op: "execute", id: "sketch.line", params: { sketch: "x" } } },
      { intent: "execute", call: { op: "execute", id: "sketch.fillet", params: { curve: "$0.created.curves.0" } } },
      { intent: "retract", call: { op: "retract", stepId: "$0", weaken: true } },
      { intent: "resolve", call: { op: "resolve", conflictKey: "k1", choice: "keep" } },
      { intent: "inspect.measure", read: "inspect.measure", params: { bodies: ["$1"] }, refused: "BadParams" },
      { intent: "inspect.measure", read: "inspect.measure", params: {}, refused: "Internal" },
      { intent: "inspect.measure", read: "inspect.measure", params: {}, expect: { name: "Plate", count: 3, ok: true, none: null } },
      { intent: "view.pick", read: "view.pick", params: { pixels: [[10, 10], [0, 0]] }, expect: { frame: "model", hits: [{ body: "Plate", face: 5, face_ref: { step: "$1", role: "top" } }, null] } },
      { intent: "view.pick", read: "view.pick", params: { rays: [{ origin: [20, 15, 100], dir: [0, 0, -1] }] }, expect: { frame: "rays", hits: [{ ...hit, face_ref: { step: "$1", role: "top" } }] } },
    ]);
    expect(file.description).toContain("9 calls. Left out: get_state ×2.");
  });
});
