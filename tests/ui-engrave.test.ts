// The Engrave dialog (NuoCAD's own solid.engrave), through the app's store over an in-process runtime: the command sits
// after Emboss in SOLID › CREATE with its own icon, the dialog opens on the last unused sketch with every drawn curve and a
// V bit, the tool's fields go into the call as its shape takes them, the cross-section picture and the width follow the
// tool, and Edit Feature opens the step again.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { engraveCall } from "../src/ui/dialogs/calls.js";
import { ToolSectionPicture } from "../src/ui/dialogs/Dialogs.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { COMMANDS, IMPLEMENTED, label, panelCommands } from "../src/ui/commands.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

/** A block 40 × 30 × 10 and a sketch on its top with a line (l1) and a construction line (l2). */
async function blockPath(): Promise<{ block: string; path: string }> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
  const path = (await mutated({ op: "sketch.create", params: { plane: { face: { step: block, role: "top" } } } }, "the groove's sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 15], [35, 15]] } }, "the groove");
  await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [35, 5]], construction: true } }, "a guide");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return { block, path };
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("engrave");
  return d as Extract<Dialog, { kind: "engrave" }>;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;

describe("the Engrave dialog", () => {
  // Value: protects=Engrave is listed after Emboss in SOLID › CREATE with its own icon although upstream has no such
  // command, opens on the last unused sketch with every drawn curve (the key left out) and a 90° V 0.5 mm deep, OK cuts
  // the groove, and the timeline lists the step; fails_when=the own command is missing from the toolbar, the dialog
  // sends an empty curve list, or the step has no feature row; why_new=new command; seam=commands.ts withOwn, actions
  // start, calls engraveCall, features.ts; no_claim=the canvas clicks (Viewport's picks are covered by other dialogs).
  it("is listed after Emboss, opens with a V bit and every drawn curve, and cuts", async () => {
    const { path } = await blockPath();
    expect(label("solid.engrave")).toBe("Engrave");
    expect(IMPLEMENTED.has("solid.engrave")).toBe(true);
    const ids = COMMANDS.map((c) => c.id);
    expect(ids.indexOf("solid.engrave")).toBe(ids.indexOf("solid.emboss") + 1);
    expect(COMMANDS.find((c) => c.id === "solid.engrave")).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: "engrave" });
    expect(panelCommands("SOLID", "CREATE").map((c) => c.id)).toContain("solid.engrave");
    expect(disabledReason("solid.engrave")).toBeNull();
    await start("solid.engrave");
    expect(dialog()).toMatchObject({ sketch: path, curves: [], face: null, shape: "v", angle: "90 deg", tip: "", depth: "0.5 mm" });
    const call = engraveCall(dialog());
    expect(call).toEqual({ op: "execute", id: "solid.engrave", params: { sketch: path, tool: { shape: "v", angle: 90, depth: 0.5 } } });
    const r = await mutated(call as OpCall, "engrave");
    expect(r.width).toBeCloseTo(1, 12);
    // A V 0.5 deep and 1 wide along 30 mm, with a cone at the two ends.
    expect(12000 - volume("Block")).toBeCloseTo(0.25 * 30 + (Math.PI * 0.25 * 0.5) / 3, 6);
    const snap = useStore.getState().snapshot!;
    expect(featureList(snap).map((f) => [f.name, f.icon]).at(-1)).toEqual(["Engrave1", "engrave"]);
  });

  // Value: protects=each tool shape's fields go into the call as the command takes them (a ball's and a flat end's
  // diameter, a V's tip, picked curves and the face by its step and role), a bad field says why instead of sending, the
  // cross-section picture and its label follow the tool, and Edit Feature opens the step with what it holds and OK amends
  // it, clearing what was emptied; fails_when=a field maps to the wrong key, a picked face or curve is lost, or an edit
  // keeps curves that were cleared; why_new=new dialog; seam=calls engraveCall, Dialogs ToolSectionPicture, Browser
  // editFeature; no_claim=preview rendering.
  it("sends each tool's fields, the curves and the face, and edits them", async () => {
    const { block, path } = await blockPath();
    await start("solid.engrave");
    const s = useStore.getState();
    s.patchDialog({ angle: "200" });
    expect(engraveCall(dialog())).toMatch(/Angle must be the V's included angle, from 10 to 170/);
    s.patchDialog({ angle: "60 deg", tip: "-1" });
    expect(engraveCall(dialog())).toMatch(/Tip Diameter/);
    s.patchDialog({ tip: "0.2 mm", curves: ["l1"], face: { ref: { step: block, role: "top" }, label: "top" } });
    expect((engraveCall(dialog()) as Extract<OpCall, { op: "execute" }>).params).toEqual({ sketch: path, curves: ["l1"], face: { step: block, role: "top" }, tool: { shape: "v", angle: 60, depth: 0.5, tip_diameter: 0.2 } });
    s.patchDialog({ shape: "ball", diameter: "nope" });
    expect(engraveCall(dialog())).toMatch(/Diameter must be/);
    s.patchDialog({ diameter: "2 mm", depth: "1" });
    const call = engraveCall(dialog()) as Extract<OpCall, { op: "execute" }>;
    expect(call.params["tool"]).toEqual({ shape: "ball", diameter: 2, depth: 1 });
    const picture = renderToStaticMarkup(createElement(ToolSectionPicture, { tool: { shape: "ball", diameter: 2, depth: 1 } }));
    expect(picture).toContain('aria-label="the groove&#x27;s cross-section: 2.00 mm wide at the face, 1 mm deep"');
    expect(picture).toMatch(/<path d="M[^"]+Z"/);
    expect(renderToStaticMarkup(createElement(ToolSectionPicture, { tool: null }))).toContain("not complete");
    const r = await mutated(call, "a ball groove");
    // A half disc of radius 1 along 30 mm, and a hemisphere split over the two ends.
    expect(12000 - volume("Block")).toBeCloseTo((Math.PI / 2) * 30 + (2 / 3) * Math.PI, 6);
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, sketch: path, shape: "ball", diameter: "2 mm", depth: "1 mm", curves: ["l1"], face: { ref: { step: block, role: "top" } } });
    useStore.getState().patchDialog({ shape: "flat", curves: [], face: null });
    const amend = engraveCall(dialog()) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toEqual({ curves: null, face: null, tool: { shape: "flat", diameter: 2, depth: 1 } });
    await mutated(amend, "a flat end instead");
    expect(12000 - volume("Block")).toBeCloseTo(2 * 30 + Math.PI, 6);
    const step = useStore.getState().snapshot!.steps.find((x) => x.stepId === r.feature)!;
    expect(step.params).not.toHaveProperty("curves");
  });

  // Value: protects=Engrave says why it cannot start with no body; fails_when=it opens a dialog that can only fail;
  // why_new=new command; seam=actions disabledReason; no_claim=none.
  it("needs a body", async () => {
    await connected();
    expect(disabledReason("solid.engrave")).toBe("no body to engrave yet");
  });
});
