// @vitest-environment happy-dom
// The app bar's Undo and Redo tooltips name the change each would take back or bring back (upstream a9de4af40e, ui-egui
// toolbar.rs model_history_tip, "UI: name the next model Undo and Redo actions", #24634), from what the runtime's
// snapshot says Undo and Redo would change next (src/runtime/protocol.ts Snapshot.undoRedo).

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { AppBar, historyTip } from "../src/ui/shell/AppBar.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

const tips = () => {
  const next = useStore.getState().snapshot!.undoRedo;
  return [historyTip("Undo (Ctrl+Z)", next?.undo), historyTip("Redo (Ctrl+Y)", next?.redo)];
};

describe("the Undo and Redo tooltips", () => {
  // Value: protects=upstream a9de4af40e: Undo's and Redo's tooltips are "Undo (Ctrl+Z)\n<label>" and
  // "Redo (Ctrl+Y)\n<label>", the label the command's own (an amend upstream's Edit Feature, a retract its Delete), the
  // plain text with nothing to undo or redo; the redo side names what the last undo took back, and a change of several
  // entries is named by its last; fails_when=the tooltip names the step before the head, the redo side names the
  // undone step's neighbour, an unnamed change is guessed, or the snapshot carries no undoRedo; why_new=solidcraft
  // port at b01cd951; seam=the runtime's snapshot over an in-process runtime, historyTip, AppBar's markup.
  it("name the next step, and stay plain when there is none", async () => {
    await connected();
    expect(tips()).toEqual(["Undo (Ctrl+Z)", "Redo (Ctrl+Y)"]);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(tips()).toEqual(["Undo (Ctrl+Z)\nCreate Sketch", "Redo (Ctrl+Y)"]);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const block = await mutated({ op: "solid.extrude", params: { distance: 5, name: "Block" } }, "a block");
    expect(tips()[0]).toBe("Undo (Ctrl+Z)\nExtrude");
    await mutated({ op: "amend", stepId: block.feature, params: { distance: 8 } }, "taller");
    expect(tips()[0]).toBe("Undo (Ctrl+Z)\nEdit Feature");
    await mutated({ op: "undo" }, "undo");
    expect(tips()).toEqual(["Undo (Ctrl+Z)\nExtrude", "Redo (Ctrl+Y)\nEdit Feature"]);
    await mutated({ op: "undo" }, "undo");
    expect(tips()).toEqual(["Undo (Ctrl+Z)\nFinish Sketch", "Redo (Ctrl+Y)\nExtrude"]);
    await mutated({ op: "redo" }, "redo");
    expect(tips()).toEqual(["Undo (Ctrl+Z)\nExtrude", "Redo (Ctrl+Y)\nEdit Feature"]);
    await mutated({ op: "retract", stepId: block.feature }, "the block goes");
    expect(tips()).toEqual(["Undo (Ctrl+Z)\nDelete", "Redo (Ctrl+Y)"]); // a new change: nothing to redo

    // The rendered buttons carry it.
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    act(() => root.render(createElement(AppBar)));
    const buttons = [...el.querySelectorAll<HTMLButtonElement>(".iconbtn")].map((b) => b.title);
    act(() => root.unmount());
    el.remove();
    expect(buttons).toEqual(["Undo (Ctrl+Z)\nDelete", "Redo (Ctrl+Y)"]);
  });

  // Value: protects=upstream's "do not guess an unnamed action": a conflict's resolution or a command the catalogue does
  // not name leaves the plain tooltip; fails_when=an id or an intent shows as the label; why_new=solidcraft port at
  // b01cd951; seam=historyTip.
  it("do not guess an unnamed change", () => {
    expect(historyTip("Undo (Ctrl+Z)", { kind: "resolution", command: null, intent: "keep the edge" })).toBe("Undo (Ctrl+Z)");
    expect(historyTip("Undo (Ctrl+Z)", { kind: "op", command: "no.such.command", intent: "?" })).toBe("Undo (Ctrl+Z)");
    expect(historyTip("Undo (Ctrl+Z)", undefined)).toBe("Undo (Ctrl+Z)");
  });
});
