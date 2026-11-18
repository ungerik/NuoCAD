// The UI of package 5's constraint commands: the Sketch Report window (ui-egui sketch_report.rs), which opens
// sketch.inspect of the open sketch in a window that follows edits, and the Polygon tool (sketch_tools.rs). Drives the
// store through an in-process CadRuntime, as tests/ui.test.ts does.

import { describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { AGENT_ONLY, IMPLEMENTED, searchCommands } from "../src/ui/commands.js";
import { reportRows } from "../src/ui/dialogs/reportRows.js";
import { endTool, preselectionCall, startTool, toolEscape, useTool } from "../src/ui/sketch/tools.js";
import { useStore } from "../src/ui/store.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { kernel, solver } from "./support.js";

function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { kind: "ready" } }));
  return t;
}

async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, sketchReport: null, selection: [], busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<void> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
}

describe("the Sketch Report window", () => {
  // Value: protects=a person reads DOF and what is not fully constrained without an agent; fails_when=Inspect stays
  // disabled in a sketch, opens on another sketch, the rows miss the free line, or closing appends an entry;
  // why_new=sketch.inspect is new; seam=actions.start → store.inspectSketch → the runtime's sketch.inspect;
  // no_claim=the React rendering (reportRows is what it shows).
  it("opens on the open sketch, lists what is not fully constrained and follows edits (upstream the_ribbon_button_opens_a_report_that_follows_the_sketch)", async () => {
    const rt = await connected();
    expect(IMPLEMENTED.has("sketch.inspect")).toBe(true);
    expect(disabledReason("sketch.inspect")).toBe("no sketch is being edited");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]], connect: false } }, "a free line");
    expect(disabledReason("sketch.inspect")).toBeNull();
    await start("sketch.inspect");
    expect(useStore.getState().sketchReport).toBe(rt.ops.getState().activeSketch);
    // A window of its own: a sketch tool starting keeps it open (upstream draws it beside the dialogs).
    await start("sketch.line");
    expect(useStore.getState().sketchReport).toBe(rt.ops.getState().activeSketch);
    endTool();
    let r = await useStore.getState().inspectSketch(rt.ops.getState().activeSketch!);
    if (!r.ok) throw new Error(r.error.what);
    let rows = reportRows(r.value);
    expect(rows.rows).toContainEqual(["Degrees of freedom", "4"]);
    expect(rows.rows).toContainEqual(["Curves", "1"]);
    expect(rows.loose).toContainEqual(["Curve", "l1 (line)"]);
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 0], [10, 10]] } }, "a second line");
    r = await useStore.getState().inspectSketch(rt.ops.getState().activeSketch!);
    if (!r.ok) throw new Error(r.error.what);
    rows = reportRows(r.value);
    expect(rows.rows).toContainEqual(["Curves", "2"]);
    const revision = rt.ops.getState().revision;
    useStore.setState({ sketchReport: null });
    expect(rt.ops.getState().revision).toBe(revision);
  });

  // Value: protects=sketch.solve stays off the UI (upstream workspace.rs AGENT_ONLY): sketches solve on every edit;
  // fails_when=the S box offers it; why_new=sketch.solve is new; seam=commands.ts AGENT_ONLY; no_claim=the toolbar.
  it("keeps Solve Sketch for agents", () => {
    expect(AGENT_ONLY.has("sketch.solve")).toBe(true);
    expect(searchCommands("solve", () => true, []).map((c) => c.id)).not.toContain("sketch.solve");
  });
});

describe("the Polygon tool", () => {
  // Value: protects=a person makes a polygon regular by clicking its lines and right-clicking, or with the lines
  // selected first; fails_when=the tool applies after two picks, right-click drops the picks, or a selection of points
  // is taken; why_new=sketch.constraint.polygon is new; seam=TOOLS kind pick n 0, toolEscape, preselectionCall;
  // no_claim=hit-testing (geom.ts pickSketch, shared with every pick tool).
  it("applies the picked lines on right-click, and a selection of three or more lines at once", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [11, 1], [10, 9], [-1, 10]], closed: true } }, "a rough quadrilateral");
    expect(IMPLEMENTED.has("sketch.constraint.polygon")).toBe(true);
    const sel = ["l1", "l2", "l3", "l4"].map((id) => ({ kind: "skcurve", id }));
    expect(preselectionCall("sketch.constraint.polygon", sel)).toEqual({ op: "sketch.edit", command: "sketch.constraint.polygon", params: { lines: ["l1", "l2", "l3", "l4"] } });
    expect(preselectionCall("sketch.constraint.polygon", sel.slice(0, 2))).toBeNull();
    expect(preselectionCall("sketch.constraint.polygon", [...sel.slice(0, 3), { kind: "skpoint", id: "p1" }])).toBeNull();
    startTool("sketch.constraint.polygon");
    useTool.setState({ picks: ["l1", "l2", "l3", "l4"] });
    const before = rt.ops.getState().revision;
    toolEscape(); // right-click
    await useStore.getState().settled();
    expect(rt.ops.getState().revision).toBe(before + 1);
    expect(useStore.getState().tool).toBe("sketch.constraint.polygon"); // the tool stays for the next polygon
    expect(rt.ops.sketches().at(-1)!.curves.some((c) => c.type === "circle" && c.construction)).toBe(true);
    toolEscape(); // nothing picked: the tool ends
    expect(useStore.getState().tool).toBeNull();
  });
});
