// @vitest-environment happy-dom
// Asking the user, and hearing what they do (docs/plans/2026-12-18-agent-views.md, step V12), in the app: the `user` tool
// (src/mcp/user.ts) through the tab's endpoint (src/ui/agent/ask.ts, events.ts) over the app's store, and the card
// (src/ui/viewport/AgentAsk.tsx) as a person uses it.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userTools, withUserAnswer, type AskAnswer, type UserEventsPage } from "../src/mcp/user.js";
import { defineTool, wrapTools, type ToolResult } from "../src/mcp/tool.js";
import type { ToolContext } from "../src/mcp/context.js";
import { answerAsk, askBlocked, declineAsk, setAskNote, setAskValue, slideAskValue, startAsking, tabUserEndpoint, useAgentAsk } from "../src/ui/agent/ask.js";
import { agentActs, SETTLE_MS, startUserFeed } from "../src/ui/agent/events.js";
import { AgentAsk, askedPicks } from "../src/ui/viewport/AgentAsk.js";
import { useSelectMode } from "../src/ui/viewport/selectMode.js";
import { forCommands, selectionNow } from "../src/ui/agent/selection.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = () => useStore.getState();
const open = () => useAgentAsk.getState().open;
let ends: (() => void)[] = [];
let told = 0;

/** A call of the `user` tool by MCP session `session`. */
const user = (id: string, params: Record<string, unknown> = {}, session: string | null = "a"): Promise<ToolResult> => userTools(tabUserEndpoint())[0]!.handler({ id, params }, { session } as unknown as ToolContext);
const answerOf = (r: ToolResult) => r.structured as AskAnswer;
const refusalOf = (r: ToolResult) => (r.structured as { error: { code: string; what: string; recovery: string; context: Record<string, unknown> } }).error;
const eventsOf = (r: ToolResult) => r.structured as UserEventsPage;
const settled = () => new Promise((r) => setTimeout(r, SETTLE_MS + 50));

/** A 20 × 10 × 5 box whose length is the parameter `len`, and its step. */
async function box(): Promise<string> {
  await mutated({ op: "execute", id: "parameters.add", params: { name: "len", expression: "20 mm" } }, "a parameter");
  return (await mutated({ op: "execute", id: "solid.box", params: { length: "len", width: 10, height: 5 } }, "a box")).feature;
}
const heightOf = () => store().snapshot!.state.bodies[0]!.measures.bbox.max[2] - store().snapshot!.state.bodies[0]!.measures.bbox.min[2];
const bodyName = () => store().snapshot!.bodies[0]!.name;

beforeEach(async () => {
  await connected();
  told = 0;
  ends = [startUserFeed(() => void told++), startAsking()];
  useSelectMode.setState({ mode: "faces", off: new Set() });
});
afterEach(async () => {
  for (const end of ends.reverse()) end();
  await store().settled();
  document.body.innerHTML = "";
});

describe("user.ask", () => {
  it("waits while the user picks, and answers the picks with the refs a command takes", async () => {
    await box();
    const asked = user("user.ask", { prompt: "Which face gets the holes?", pick: { kinds: ["face"], max: 1 } });
    await expect.poll(() => open()?.prompt).toBe("Which face gets the holes?");
    // Only faces can be clicked while it is open.
    expect([...useSelectMode.getState().off].sort()).toEqual(["datums", "edges", "vertices"]);
    expect(askBlocked(open()!)).toBe("select it on the model first");
    store().select({ kind: "edge", body: bodyName(), index: 0 });
    expect(askBlocked(open()!)).not.toBeNull();
    store().select({ kind: "face", body: bodyName(), index: 1 });
    expect(askBlocked(open()!)).toBeNull();
    setAskNote("  the big one ");
    await answerAsk();
    const a = answerOf(await asked);
    expect(a).toMatchObject({ state: "answered", note: "the big one", revision: store().snapshot!.state.revision });
    // By its role alone: a command refuses a ref with the number too.
    expect(a.picked).toEqual([expect.objectContaining({ kind: "face", index: 1, ref: { step: expect.any(String), role: expect.any(String) } })]);
    await mutated({ op: "execute", id: "sketch.create", params: { plane: { face: a.picked![0]!.ref } } } as never, "a sketch on the picked face");
    expect(open()).toBeNull();
    // The filters are the user's again.
    expect(useSelectMode.getState().off.size).toBe(0);
  });

  it("previews a feature's value as it moves, and lands it on Done as one undo step", async () => {
    const step = await box();
    const before = store().snapshot!.state.revision;
    const asked = user("user.ask", { prompt: "How high?", values: [{ step, param: "height", label: "Height", min: 2, max: 40 }, { step, param: "width" }] });
    await expect.poll(() => open()?.fields.length).toBe(2);
    expect(open()!.fields[0]).toMatchObject({ label: "Height", kind: "length", was: 5, from: 2, to: 40 });
    setAskValue(0, "50");
    expect(askBlocked(open()!)).toBe("a value is out of range or no number");
    setAskValue(0, "12.5 mm");
    await expect.poll(() => store().preview?.snapshot.bodies.length).toBe(1);
    expect(store().snapshot!.state.revision).toBe(before);
    await answerAsk();
    const a = answerOf(await asked);
    expect(a.values).toEqual([
      { step, param: "height", label: "Height", unit: "mm", value: 12.5, was: 5 },
      expect.objectContaining({ step, param: "width", value: 10, was: 10 }),
    ]);
    expect(a.picked).toBeUndefined();
    expect(heightOf()).toBeCloseTo(12.5, 6);
    await expect.poll(() => store().preview).toBeNull();
    await store().mutate({ op: "undo" }, "undo");
    expect(heightOf()).toBeCloseTo(5, 6);
  });

  it("sets parameters by name, and a sketch dimension by its step", async () => {
    await box();
    const asked = user("user.ask", { prompt: "How long?", values: [{ parameter: "len" }] });
    await expect.poll(() => open()?.fields[0]?.was).toBe(20);
    setAskValue(0, "33");
    await answerAsk();
    expect(answerOf(await asked).values).toEqual([{ parameter: "len", label: "len", unit: "mm", value: 33, was: 20 }]);
    const len = ((await store().read("parameters.list", {})) as { value: { parameters: { expression: string; value: number }[] } }).value.parameters[0]!;
    expect(len).toMatchObject({ value: 33, expression: "33 mm" });

    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const line = await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [30, 0]] } } as never, "a line");
    const dim = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: [line.created!.curves[0]!], value: 30 } } as never, "its length");
    const next = user("user.ask", { prompt: "How long is the slot?", values: [{ step: dim.feature, param: "value" }] });
    await expect.poll(() => open()?.fields[0]).toMatchObject({ was: 30, kind: "length" });
    setAskValue(0, "42");
    await answerAsk();
    expect(answerOf(await next).state).toBe("answered");
    expect(store().snapshot!.steps.find((s) => s.stepId === dim.feature)!.params["value"]).toBe(42);

    // A shape drawn at typed sizes holds its dimensions by role.
    const drawn = await mutated({ op: "sketch.edit", command: "sketch.draw.dimensioned", params: { command: "sketch.rectangle.two_point", params: { p0: [40, 40], p1: [60, 50] }, dimensions: { width: 20, height: 10 } } } as never, "a rectangle");
    const size = user("user.ask", { prompt: "How big?", values: [{ step: drawn.feature, param: "dimensions/height" }] });
    await expect.poll(() => open()?.fields[0]).toMatchObject({ was: 10, kind: "length", label: "Sketch1 · Height" });
    setAskValue(0, "14");
    await answerAsk();
    expect(answerOf(await size).state).toBe("answered");
    expect(store().snapshot!.steps.find((s) => s.stepId === drawn.feature)!.params["dimensions"]).toEqual({ width: 20, height: 14 });
  });

  it("lands on the edits still under way: the rest of a list, and what the value was when asked", async () => {
    const box1 = await box();
    const body = bodyName();
    const step = (await mutated({ op: "execute", id: "solid.move", params: { bodies: [body], translate: [1, 2, 3] } } as never, "a move")).feature;
    expect(box1).not.toBe(step);
    const asked = user("user.ask", { prompt: "How far?", values: [{ step, param: "translate/0" }] });
    await expect.poll(() => open()?.fields[0]?.was).toBe(1);
    setAskValue(0, "10");
    const other = store().mutate({ op: "amend", stepId: step, params: { translate: [5, 20, 3] } }, "elsewhere");
    await answerAsk();
    await other;
    expect(store().snapshot!.steps.find((s) => s.stepId === step)!.params["translate"]).toEqual([10, 20, 3]);
    expect(answerOf(await asked).values).toEqual([expect.objectContaining({ value: 10, was: 1 })]);
  });

  it("answers what a value that reads another comes to, and keeps it to its limits", async () => {
    await box();
    await mutated({ op: "execute", id: "parameters.add", params: { name: "span", expression: "len * 2" } }, "a parameter");
    const asked = user("user.ask", { prompt: "How long?", values: [{ parameter: "len" }, { parameter: "span", max: 45 }] });
    await expect.poll(() => open()?.fields[1]?.was).toBe(40);
    setAskValue(0, "30");
    await answerAsk();
    expect(open()!.error).toBe("span would be 60 mm: at most 45 mm");
    setAskValue(0, "21");
    await expect.poll(() => askBlocked(open()!)).toBeNull();
    await answerAsk();
    expect(answerOf(await asked).values).toEqual([expect.objectContaining({ parameter: "len", value: 21, was: 20 }), expect.objectContaining({ parameter: "span", value: 42, was: 40 })]);
    const span = ((await store().read("parameters.list", {})) as { value: { parameters: { name: string; expression: string }[] } }).value.parameters.find((p) => p.name === "span")!;
    expect(span.expression).toBe("len * 2");
  });

  it("sets a value the user fixed though the design has it by a formula, and answers what the design holds", async () => {
    await box();
    await mutated({ op: "execute", id: "parameters.add", params: { name: "span", expression: "=len * 2" } }, "a parameter");
    const ask = async (set: () => void) => {
      const asked = user("user.ask", { prompt: "How long?", values: [{ parameter: "len" }, { parameter: "span" }] });
      await expect.poll(() => open()?.fields.length).toBe(2);
      set();
      await answerAsk();
      return answerOf(await asked).values!.map((v) => v.value);
    };
    // Only len: span follows its formula, given with a leading "=".
    expect(await ask(() => setAskValue(0, "21"))).toEqual([21, 42]);
    // Both, while another edit makes span come to just what the user typed.
    let other: Promise<unknown> | null = null;
    expect(await ask(() => {
      setAskValue(0, "30");
      setAskValue(1, "44");
      other = store().mutate({ op: "execute", id: "parameters.change", params: { name: "len", expression: "22 mm" } }, "elsewhere");
    })).toEqual([30, 44]);
    await other;
    const rows = ((await store().read("parameters.list", {})) as { value: { parameters: { value: number }[] } }).value.parameters;
    expect(rows.map((p) => p.value)).toEqual([30, 44]);
  });

  it("shows the design's values again after a Done that was refused while the design moved on", async () => {
    const step = await box();
    const asked = user("user.ask", { prompt: "How big?", values: [{ step, param: "height" }, { step, param: "width" }] });
    await expect.poll(() => open()).not.toBeNull();
    setAskValue(0, "0");
    const dryRun = store().dryRun;
    try {
      // The other edit lands while the values are tried.
      useStore.setState({ dryRun: async (call) => {
        const seen = await dryRun(call);
        await mutated({ op: "amend", stepId: step, params: { width: 33 } }, "elsewhere");
        return seen;
      } });
      await answerAsk();
    } finally {
      useStore.setState({ dryRun });
    }
    expect(open()?.error).toEqual(expect.any(String));
    await expect.poll(() => open()?.fields[1]?.was).toBe(33);
    declineAsk();
    await asked;
  });

  it("answers only the picks made for it, also when a dialog opens and takes others while the values land", async () => {
    await box();
    await mutated({ op: "execute", id: "parameters.add", params: { name: "free", expression: "1 mm" } }, "a parameter no body reads");
    const asked = user("user.ask", { prompt: "Which face?", pick: { kinds: ["face"], max: 1 }, values: [{ parameter: "free" }] });
    await expect.poll(() => open()).not.toBeNull();
    store().select({ kind: "face", body: bodyName(), index: 1 });
    setAskValue(0, "2");
    const done = answerAsk();
    store().openDialog({ kind: "measure", items: [{ kind: "face", body: bodyName(), index: 3 }] } as never);
    await done;
    expect(answerOf(await asked).picked).toHaveLength(1);
    store().openDialog(null);
  });

  it("gives no ref for a face whose name another body has too, as a command would take the other", async () => {
    const ids: string[] = [];
    const run = async (id: string, params: object) => (ids.push((await mutated({ op: "execute", id, params } as never, id)).feature), store().snapshot!.bodies);
    await run("solid.box", { length: 40, width: 40, height: 10, name: "Plate" });
    await run("solid.cylinder", { radius: 4, height: 30, name: "Pin" });
    const [plate, pin] = store().snapshot!.bodies.map((b) => b.name);
    await run("solid.combine", { target: plate, tools: [pin], operation: "cut", keep_tools: true });
    await run("solid.move", { bodies: [plate, pin], translate: [5, 0, 0] });
    const sels = store().snapshot!.bodies.flatMap((b) => b.faces.map((_, index) => ({ kind: "face" as const, body: b.name, index })));
    const named = forCommands(sels).flatMap((x) => (x.ref ? [JSON.stringify(x.ref)] : []));
    expect(new Set(named).size).toBe(named.length);
    expect(named.length).toBeLessThan(sels.length);
  });

  it("lands no value that breaks another step, and says which", async () => {
    await box();
    const revision = store().snapshot!.state.revision;
    const asked = user("user.ask", { prompt: "How long?", values: [{ parameter: "len" }] });
    await expect.poll(() => open()).not.toBeNull();
    setAskValue(0, "-5");
    await expect.poll(() => askBlocked(open()!)).toContain("would fail");
    await answerAsk();
    expect(store().snapshot!.state.revision).toBe(revision);
    expect(open()).not.toBeNull();
    declineAsk();
    await asked;
  });

  it("answers the picks as they were at Done, also when the user selects on while the values land", async () => {
    await box();
    await mutated({ op: "execute", id: "parameters.add", params: { name: "free", expression: "1 mm" } }, "a parameter no body reads");
    const asked = user("user.ask", { prompt: "Which face, and how much?", pick: { kinds: ["face"], max: 1 }, values: [{ parameter: "free" }] });
    await expect.poll(() => open()).not.toBeNull();
    store().select({ kind: "face", body: bodyName(), index: 1 });
    const role = selectionNow().items[0]!.ref as { role: string };
    setAskValue(0, "2");
    const done = answerAsk();
    store().select({ kind: "face", body: bodyName(), index: 2 });
    await done;
    expect(answerOf(await asked).picked).toEqual([expect.objectContaining({ ref: expect.objectContaining({ role: role.role }) })]);
  });

  it("takes a placed component for a component, switches a sketch's filters on, and leaves no pick out unsaid", async () => {
    await box();
    useSelectMode.setState({ mode: "faces", off: new Set(["sketch", "sketch_curves", "sketch_points"]) });
    await user("user.ask", { prompt: "Which curve?", pick: { kinds: ["sketch_curve"] }, wait_s: 0 });
    expect(useSelectMode.getState()).toMatchObject({ mode: "sketch" });
    expect([...useSelectMode.getState().off]).toEqual(["sketch_points"]);
    declineAsk();
    expect([...useSelectMode.getState().off].sort()).toEqual(["sketch", "sketch_curves", "sketch_points"]);
    await user("user.answer");

    const component = (await mutated({ op: "execute", id: "component.create", params: { name: "Part" } } as never, "a component")).component!;
    const place = store().snapshot!.state.occurrences!.find((o) => o.component === component)!;
    const asked = user("user.ask", { prompt: "Which component?", pick: { kinds: ["component"], max: 1 } });
    await expect.poll(() => open()).not.toBeNull();
    store().select({ kind: "occurrence", path: [place.id] });
    await answerAsk();
    expect(answerOf(await asked).picked).toEqual([expect.objectContaining({ kind: "occurrence", component })]);

    await user("user.ask", { prompt: "Which?", pick: {}, wait_s: 0 });
    useStore.setState({ selection: Array.from({ length: 65 }, (_, index) => ({ kind: "edge", body: "none", index })) });
    expect(askBlocked(open()!)).toBe("select at most 64: 65 are selected");
    await user("user.withdraw");
  });

  it("shows no request once Agent access went off, and lets the newer of two overlapping ones stand", async () => {
    await box();
    const values = [{ parameter: "len" }];
    const older = user("user.ask", { prompt: "Older?", values });
    const newer = user("user.ask", { prompt: "Newer?", pick: {} });
    expect(refusalOf(await older)).toMatchObject({ code: "Busy", what: expect.stringContaining("a newer request") });
    expect(open()?.prompt).toBe("Newer?");
    declineAsk();
    await newer;
    const late = user("user.ask", { prompt: "Too late?", values });
    ends.pop()!();
    expect(refusalOf(await late).code).toBe("Unavailable");
    expect(open()).toBeNull();
  });

  it("leaves the preview to a dialog that opens over it", async () => {
    const step = await box();
    const asked = user("user.ask", { prompt: "How high?", values: [{ step, param: "height" }] });
    await expect.poll(() => open()).not.toBeNull();
    setAskValue(0, "9");
    await expect.poll(() => store().preview).not.toBeNull();
    store().openDialog({ kind: "measure" } as never);
    store().requestPreview({ op: "execute", id: "solid.box", params: { length: 1, width: 1, height: 1 } });
    await expect.poll(() => store().preview).not.toBeNull();
    declineAsk();
    await asked;
    expect(store().preview).not.toBeNull();
    store().openDialog(null);
  });

  it("lets the slider reach limits and steps finer than the box writes", async () => {
    const step = await box();
    await user("user.ask", { prompt: "How high?", values: [{ step, param: "height", min: 10 / 3, max: 20 / 3 }], wait_s: 0 });
    slideAskValue(0, 10 / 3);
    expect(open()!.fields[0]!.text).toBe(`${10 / 3}`);
    expect(askBlocked(open()!)).toBeNull();
    slideAskValue(0, 4.00049);
    expect(open()!.fields[0]!.text).toBe("4");
    await user("user.withdraw");
  });

  it("says why a value can't be built, and lands nothing", async () => {
    const step = await box();
    const revision = store().snapshot!.state.revision;
    const asked = user("user.ask", { prompt: "How high?", values: [{ step, param: "height" }] });
    await expect.poll(() => open()).not.toBeNull();
    // Answered before any preview came back.
    setAskValue(0, "0");
    await answerAsk();
    expect(open()?.error).toEqual(expect.any(String));
    expect(store().snapshot!.state.revision).toBe(revision);
    declineAsk();
    const r = await asked;
    expect(answerOf(r).state).toBe("declined");
    expect(r.text).toContain("Don't ask the same again");
  });

  it("answers waiting when the wait ends, and the answer later, also by its id to another session", async () => {
    await box();
    const first = answerOf(await user("user.ask", { prompt: "Which body?", pick: { kinds: ["body"] }, wait_s: 0 }));
    expect(first).toMatchObject({ state: "waiting", ask: expect.stringMatching(/^ask-/) });
    expect(useSelectMode.getState().mode).toBe("bodies");
    const waiting = user("user.answer", {});
    store().select({ kind: "body", body: bodyName() });
    await answerAsk();
    expect(answerOf(await waiting)).toMatchObject({ ask: first.ask, state: "answered" });
    expect(answerOf(await user("user.answer", { ask: first.ask }, "b"))).toMatchObject({ state: "answered" });
    expect(refusalOf(await user("user.answer", {}, "c")).what).toContain("asked the user nothing");
  });

  it("keeps one request open: a session's newer one takes the place of its own, another session's is Busy", async () => {
    await box();
    const one = answerOf(await user("user.ask", { prompt: "One?", pick: {}, wait_s: 0 }));
    const busy = refusalOf(await user("user.ask", { prompt: "Mine?", pick: {}, wait_s: 0 }, "b"));
    expect(busy).toMatchObject({ code: "Busy", recovery: expect.stringContaining(one.ask) });
    const two = answerOf(await user("user.ask", { prompt: "Two?", pick: {}, wait_s: 0 }));
    expect(answerOf(await user("user.answer", { ask: one.ask }))).toMatchObject({ state: "withdrawn" });
    expect(answerOf(await user("user.withdraw", { ask: two.ask }, "b")).state).toBe("withdrawn");
    expect(open()).toBeNull();
  });

  it("closes when what it asks about is gone, and follows the design until the user touches a value", async () => {
    const step = await box();
    const asked = user("user.ask", { prompt: "How high?", values: [{ step, param: "height" }] });
    await expect.poll(() => open()?.fields[0]?.was).toBe(5);
    await mutated({ op: "amend", stepId: step, params: { height: 8 } }, "higher");
    await expect.poll(() => open()?.fields[0]?.was).toBe(8);
    await mutated({ op: "retract", stepId: step }, "gone");
    expect(answerOf(await asked)).toMatchObject({ state: "closed", why: expect.stringContaining("no step") });

    const next = user("user.ask", { prompt: "Which plane?", pick: { kinds: ["plane"] } });
    await expect.poll(() => open()).not.toBeNull();
    await store().replaceDocument({ kind: "new" });
    expect(answerOf(await next)).toMatchObject({ state: "closed", why: "another design was opened" });
  });

  it("refuses what can't be asked, naming the param", async () => {
    const step = await box();
    const pointer = async (params: Record<string, unknown>) => refusalOf(await user("user.ask", params)).context["pointer"];
    expect(await pointer({ prompt: "" })).toBe("/params/prompt");
    expect(await pointer({ prompt: "What now?" })).toBe("/params");
    expect(await pointer({ prompt: "x", pick: { kinds: ["wall"] } })).toBe("/params/pick/kinds");
    expect(await pointer({ prompt: "x", pick: { min: 3, max: 2 } })).toBe("/params/pick/max");
    expect(await pointer({ prompt: "x", values: [{ parameter: "len" }, { step, param: "height" }] })).toBe("/params/values");
    expect(await pointer({ prompt: "x", values: [{ parameter: "nope" }] })).toBe("/params/values/0");
    expect(await pointer({ prompt: "x", values: [{ step, param: "colour" }] })).toBe("/params/values/0");
    expect(await pointer({ prompt: "x", pick: {}, wait_s: 600 })).toBe("/params/wait_s");
    expect(open()).toBeNull();
  });

  it("is Unavailable without the app", async () => {
    const r = await userTools(null)[0]!.handler({ id: "user.ask", params: { prompt: "x", pick: {} } }, {} as ToolContext);
    expect(refusalOf(r)).toMatchObject({ code: "Unavailable", recovery: expect.stringContaining("in the chat") });
  });

  it("notes a settled request on the session's other replies until it is read", async () => {
    await box();
    const endpoint = tabUserEndpoint();
    const [other] = wrapTools([defineTool({ name: "other", title: "t", description: "d", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, handler: async () => ({ structured: {}, text: "ok" }) })], withUserAnswer(endpoint));
    const notes = async (session: string) => (await other!.handler({}, { session } as unknown as ToolContext)).notes ?? [];
    const { ask } = answerOf(await user("user.ask", { prompt: "Which?", pick: {}, wait_s: 0 }));
    expect(await notes("a")).toEqual([]);
    declineAsk();
    expect(await notes("a")).toEqual([expect.stringContaining(ask)]);
    expect(await notes("b")).toEqual([]);
    await user("user.answer");
    expect(await notes("a")).toEqual([]);
  });
});

describe("user.events", () => {
  const all = async (params: Record<string, unknown> = {}) => eventsOf(await user("user.events", params)).events;

  it("tells a selection once the user pauses, and none that a rebuild or an agent made", async () => {
    await box();
    await all();
    store().select({ kind: "face", body: bodyName(), index: 0 });
    store().select({ kind: "face", body: bodyName(), index: 1 });
    expect(await all()).toEqual([]);
    const [e, ...rest] = await all({ wait_s: 5 });
    expect(rest).toEqual([]);
    expect(e).toMatchObject({ kind: "selection", data: { count: 1, items: [{ kind: "face", index: 1 }] } });
    await agentActs(async () => store().select({ kind: "body", body: bodyName() }));
    await settled();
    expect(await all()).toEqual([]);
    expect(told).toBeGreaterThan(0);
  });

  it("tells a change with the values it set, an undo with those it took back, and an answered request", async () => {
    const step = await box();
    await all();
    await mutated({ op: "amend", stepId: step, params: { height: 7 } }, "set Box1's Height to 7 mm");
    await store().mutate({ op: "undo" }, "undo");
    await mutated({ op: "execute", id: "parameters.change", params: { name: "len", expression: "25 mm" } }, "change parameter len");
    await expect.poll(async () => (await all({ since: "", kinds: ["change"] })).length).toBe(5);
    const [, , amended, undone, changed] = await all({ since: "" , kinds: ["change"] });
    expect(amended!.data).toMatchObject({ command: "amend", step, values: [{ step, param: "height", value: 7, was: 5 }] });
    expect(undone!.data).toMatchObject({ command: "edit.undo", values: [{ step, param: "height", value: 5, was: 7 }] });
    expect(undone!.data).not.toHaveProperty("step");
    expect(changed!.data).toMatchObject({ command: "parameters.change", values: [{ parameter: "len", value: 25, was: 20 }] });

    const { cursor } = eventsOf(await user("user.events", { since: "" }));
    const { ask } = answerOf(await user("user.ask", { prompt: "How high?", values: [{ step, param: "height" }], wait_s: 0 }));
    setAskValue(0, "9");
    await answerAsk();
    await expect.poll(async () => (await all({ since: cursor })).map((e) => e.kind)).toEqual(["change", "answer"]);
    const [landed, answered] = await all({ since: cursor });
    expect(landed!.data).toMatchObject({ ask, values: [{ value: 9, was: 5 }] });
    expect(answered!.data).toMatchObject({ ask, state: "answered" });
  });

  it("reads on by cursor, says when events are gone, and keeps a place per session", async () => {
    await box();
    await expect.poll(async () => (await all({ since: "" })).length).toBe(2);
    const page = eventsOf(await user("user.events", { since: "" }));
    expect(page).toMatchObject({ truncated: false, more: false });
    expect(eventsOf(await user("user.events", { since: page.cursor })).events).toEqual([]);
    expect(eventsOf(await user("user.events", {}, "b")).events).toHaveLength(2);
    expect(eventsOf(await user("user.events", {}, "b")).events).toEqual([]);
    // Another page's feed: what is here is told from its start, with the gap.
    expect(eventsOf(await user("user.events", { since: "00000000:7" }))).toMatchObject({ truncated: true, events: [{ kind: "change" }, { kind: "change" }] });
    expect(refusalOf(await user("user.events", { since: "yesterday" })).context["pointer"]).toBe("/params/since");
  });

  it("tells that the user opened another design, and no selection it took along", async () => {
    await box();
    store().select({ kind: "face", body: bodyName(), index: 1 });
    await settled();
    await all();
    await store().replaceDocument({ kind: "new" });
    await settled();
    expect((await all()).map((e) => e.kind)).toEqual(["design"]);
    await store().replaceDocument({ kind: "new" }, true);
    await settled();
    expect(await all()).toEqual([]);
  });

  it("goes on telling selections in the next design, also when nothing was selected as it opened", async () => {
    await store().replaceDocument({ kind: "new" });
    await box();
    store().select({ kind: "body", body: bodyName() });
    await settled();
    expect(eventsOf(await user("user.events", { kinds: ["selection"] })).events.map((e) => e.data["count"])).toEqual([1]);
  });

  it("tells the user's change that lands while an agent acts, and not what the agent took back", async () => {
    const step = await box();
    await all();
    const mine = store().mutate({ op: "amend", stepId: step, params: { height: 7 } }, "the user's");
    await agentActs(async () => void store().mutate({ op: "amend", stepId: step, params: { width: 11 } }, "the agent's"));
    await mine;
    await expect.poll(async () => (await all({ since: "", kinds: ["change"] })).at(-1)?.data).toMatchObject({ does: "the user's", values: [{ param: "height", value: 7 }] });
    await all();
    const { ask } = answerOf(await user("user.ask", { prompt: "Which?", pick: {}, wait_s: 0 }));
    await user("user.withdraw", { ask });
    await settled();
    expect(await all()).toEqual([]);
  });

  it("tells the change of a Done that lands while an agent acts", async () => {
    const step = await box();
    await user("user.ask", { prompt: "How high?", values: [{ step, param: "height" }], wait_s: 0 });
    await all();
    setAskValue(0, "9");
    const done = answerAsk();
    await Promise.all([done, agentActs(async () => void (await done))]);
    await expect.poll(async () => (await all({ since: "" })).slice(-2).map((e) => e.kind)).toEqual(["change", "answer"]);
    const [landed] = (await all({ since: "" })).slice(-2);
    expect(landed!.data).toMatchObject({ ask: expect.any(String), values: [{ param: "height", value: 9 }] });
    await user("user.answer");
  });

  it("names the values of one change it leaves out, and the kinds of all that is selected", async () => {
    await box();
    await all();
    const names = Array.from({ length: 205 }, (_, i) => `p${i}`);
    await mutated({ op: "execute", id: "parameters.import", params: { text: `name,unit,expression\n${names.map((n, i) => `${n},${i ? "mm" : "text"},${i ? i + 1 : "x".repeat(3000)}`).join("\n")}` } } as never, "a table");
    const [e] = await all({ wait_s: 5 });
    expect(e!.data["values"]).toHaveLength(32);
    expect((e!.data["values"] as { value: string }[])[0]!.value).toHaveLength(201);
    expect(e!.data["values_left_out"]).toHaveLength(173);
    expect(e!.data["values_left_out"]).toContainEqual({ parameter: "p204" });
    useStore.setState({ selection: [...Array.from({ length: 64 }, (_, index) => ({ kind: "edge" as const, body: "none", index })), { kind: "body", body: bodyName() }] });
    const [s] = await all({ wait_s: 5 });
    expect(s!.data).toMatchObject({ count: 65, kinds: ["edge", "body"] });
    expect(s!.data["items"]).toHaveLength(64);
  });
});

describe("the request card", () => {
  it("shows the question, what is picked and the values, and Done and Decline answer it", async () => {
    const step = await box();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(AgentAsk)));
    expect(host.textContent).toBe("");
    const asked = user("user.ask", { prompt: "Which face, and how high?", pick: { kinds: ["face"], max: 1 }, values: [{ step, param: "height", label: "Height" }] });
    await act(async () => void (await expect.poll(() => open()).not.toBeNull()));
    const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
    expect(host.textContent).toContain("Which face, and how high?");
    expect(host.textContent).toContain("Select a face");
    expect(button("Done").disabled).toBe(true);
    await act(async () => store().select({ kind: "face", body: bodyName(), index: 0 }));
    expect(button("Done").disabled).toBe(false);
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Height"]')!;
    expect(field.value).toBe("5");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "6");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      button("Done").click();
      await expect.poll(() => open()).toBeNull();
    });
    expect(answerOf(await asked)).toMatchObject({ state: "answered", picked: [{ kind: "face" }], values: [{ value: 6 }] });
    expect(host.textContent).toBe("");
    act(() => root.unmount());
  });

  it("keeps Enter and Delete on its buttons from the app, whose keys would edit or delete the feature picked", async () => {
    await box();
    const host = document.body.appendChild(document.createElement("div")), root = createRoot(host), heard: string[] = [];
    const key = (e: KeyboardEvent) => void heard.push(e.key);
    addEventListener("keydown", key);
    try {
      await act(async () => root.render(createElement(AgentAsk)));
      await act(async () => void (await user("user.ask", { prompt: "Which feature?", pick: { kinds: ["feature"] }, wait_s: 0 })));
      const decline = host.querySelector(".ask-btn")!;
      for (const k of ["Enter", "Delete", "Backspace", "Escape"]) decline.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      expect(heard).toEqual(["Escape"]);
      await act(async () => void (await user("user.withdraw")));
    } finally {
      removeEventListener("keydown", key);
      await act(async () => root.unmount());
    }
  });

  it("says what to select in words", () => {
    expect(askedPicks({ kinds: ["face"], min: 1, max: 1 })).toBe("a face");
    expect(askedPicks({ kinds: ["edge", "vertex"], min: 1, max: null })).toBe("one or more edges or corners");
    expect(askedPicks({ kinds: ["body"], min: 2, max: 2 })).toBe("2 bodies");
    expect(askedPicks({ kinds: null, min: 1, max: 3 })).toBe("1 to 3 items");
  });
});
