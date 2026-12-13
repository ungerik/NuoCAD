// The Emboss dialog (ui-egui dialogs.rs Kind::Emboss and tool_definitions.rs Kind::Emboss at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223), through the app's store over an in-process runtime: the dialog opens from the
// command with the last unused sketch's profile, a face pick fills Target Face, the empty placement fields stay out of the
// call, and Edit Feature opens the step again.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { embossCall } from "../src/ui/dialogs/calls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { label } from "../src/ui/commands.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

/** Upstream's block_logo as the UI's calls build it: Block, 40 × 30 × 10, and a 10 × 10 square on its top. */
async function blockLogo(): Promise<{ block: string; logo: string }> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
  const logo = (await mutated({ op: "sketch.create", params: { plane: { face: { step: block, role: "top" } } } }, "the logo's sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [15, 15] } }, "the logo");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return { block, logo };
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("emboss");
  return d as Extract<Dialog, { kind: "emboss" }>;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3;

describe("the Emboss dialog", () => {
  // Value: protects=Emboss opens from SOLID › CREATE as upstream's dialog does (Depth 1 mm, Type Emboss, empty Offset X,
  // Offset Y and Angle, the sketch's only profile picked), OK sends the default profiles as the default and leaves the
  // empty placement fields out, and the timeline lists the step; fails_when=the dialog starts on no sketch, sends empty
  // fields as zeros, or the step has no feature row; why_new=new command; seam=actions start, calls embossCall,
  // features.ts; no_claim=the canvas clicks (Viewport's pickAt is covered by other dialogs' tests).
  it("opens with upstream's defaults and raises the profile", async () => {
    const { logo } = await blockLogo();
    expect(label("solid.emboss")).toBe("Emboss");
    expect(disabledReason("solid.emboss")).toBeNull();
    await start("solid.emboss");
    expect(dialog()).toMatchObject({ sketch: logo, depth: "1 mm", mode: "emboss", offsetX: "", offsetY: "", angle: "", face: null });
    expect(dialog().profiles).toHaveLength(1);
    const call = embossCall(dialog());
    expect(call).toEqual({ op: "execute", id: "solid.emboss", params: { sketch: logo, depth: 1, mode: "emboss" } });
    await mutated(call as OpCall, "emboss 1 mm");
    expect(volume("Block")).toBeCloseTo(12000 + 100, 6);
    const snap = useStore.getState().snapshot!;
    expect(featureList(snap).map((f) => [f.name, f.icon]).at(-1)).toEqual(["Emboss1", "emboss"]);
  });

  // Value: protects=Target Face, Type and the placement fields go into the call (the face by its step and role, the angle
  // in degrees), a bad field says why instead of sending, and Edit Feature opens the step with what it holds and OK
  // amends it, clearing what was emptied; fails_when=a picked face is lost, a field is sent unparsed, or an edit keeps an
  // offset that was cleared; why_new=new dialog; seam=calls embossCall, Browser editFeature; no_claim=preview rendering.
  it("sends the face, the type and the placement, and edits them", async () => {
    const { block, logo } = await blockLogo();
    await start("solid.emboss");
    const s = useStore.getState();
    s.patchDialog({ angle: "a lot" });
    expect(embossCall(dialog())).toMatch(/Angle must be an angle/);
    s.patchDialog({ face: { ref: { step: block, role: "top" }, label: "top" }, mode: "deboss", depth: "2", offsetX: "10 mm", offsetY: "5", angle: "90 deg" });
    const call = embossCall(dialog()) as Extract<OpCall, { op: "execute" }>;
    expect(call.params).toEqual({ sketch: logo, depth: 2, mode: "deboss", offset_x: 10, offset_y: 5, angle: 90, face: { step: block, role: "top" } });
    const r = await mutated(call, "deboss 2 mm");
    expect(volume("Block")).toBeCloseTo(12000 - 200, 6);
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, depth: "2 mm", mode: "deboss", offsetX: "10 mm", offsetY: "5 mm", angle: "90 deg", face: { ref: { step: block, role: "top" } } });
    useStore.getState().patchDialog({ mode: "emboss", offsetX: "", offsetY: "", angle: "" });
    const amend = embossCall(dialog()) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toMatchObject({ mode: "emboss", offset_x: null, offset_y: null, angle: null, face: { step: block, role: "top" } });
    await mutated(amend, "raise it instead");
    expect(volume("Block")).toBeCloseTo(12000 + 200, 6);
    const step = useStore.getState().snapshot!.steps.find((x) => x.stepId === r.feature)!;
    expect(step.params).not.toHaveProperty("offset_x");
  });

  // Value: protects=Emboss says why it cannot start with no body; fails_when=it opens a dialog that can only fail;
  // why_new=new command; seam=actions disabledReason; no_claim=none.
  it("needs a body", async () => {
    await connected();
    expect(disabledReason("solid.emboss")).toBe("no body to emboss yet");
  });
});
