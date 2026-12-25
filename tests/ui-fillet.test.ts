// @vitest-environment happy-dom
// The Fillet dialog's Full round (upstream #36400, crates/ui-egui/src/dialogs_dense.rs at 0b976da3) through the app's store
// over an in-process runtime: Type in the card, what it sends, Edit Feature, and changing one type into the other.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { filletCall, FULL_ROUND_TIP } from "../src/ui/dialogs/calls.js";
import { faceMadeSince, picksFace } from "../src/ui/dialogs/shellCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { dialogFields, eventShapeOk, type TrackEvent } from "../src/ui/track.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Fillet = Extract<Dialog, { kind: "fillet" }>;
const dialog = (): Fillet => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("fillet");
  return d as Fillet;
};
const bodyNow = () => useStore.getState().snapshot!.bodies.find((b) => b.name === "Bar")!;
const volume = () => useStore.getState().snapshot!.state.bodies.find((b) => b.name === "Bar")!.measures.volume_mm3;
const FULL = 40 * 6 * 10 - 2 * (1 - Math.PI / 4) * 9 * 10;
const SIDES = ["side:l1", "side:l2", "side:l3"];

/** A bar 40 × 6 × 10 with its two long sides and the end between them selected; its extrude. */
async function bar(): Promise<string> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "bar sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 6] } }, "bar rect");
  await mutated({ op: "sketch.finish", params: {} }, "finish sketch");
  const step = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Bar" } }, "extrude bar")).feature;
  for (const [k, role] of SIDES.entries()) useStore.getState().select({ kind: "face", body: "Bar", index: bodyNow().faces.findIndex((f) => f.ref?.role === role) }, k ? "toggle" : "replace");
  return step;
}

describe("the Fillet dialog's Full round", () => {
  it("takes the three selected faces once Type says so, and hides the radius", async () => {
    const step = await bar();
    await act(() => start("solid.fillet"));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const labels = () => [...host.querySelectorAll(".lbl")].map((l) => l.textContent);
    try {
      act(() => root.render(createElement(DialogDock)));
      expect(labels()).toEqual(expect.arrayContaining(["Edges", "Type", "Radius"]));
      expect(filletCall(dialog())).toBe("select edges first");
      const type = host.querySelector<HTMLSelectElement>('select[aria-label="Type"]')!;
      act(() => {
        type.value = "full_round";
        type.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(labels()).toContain("Faces");
      expect(labels()).not.toContain("Radius");
      expect(host.textContent).toContain(FULL_ROUND_TIP);
      expect(filletCall(dialog())).toEqual({ op: "solid.fillet", params: { type: "full_round", faces: SIDES.map((role) => ({ step, role })) } });
      act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
      for (let i = 0; i < 200 && useStore.getState().dialog; i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
      expect(useStore.getState().dialog).toBeNull();
      expect(volume()).toBeCloseTo(FULL, 6);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("opens again with its faces, and becomes a round of edges and back", async () => {
    const step = await bar();
    const faces = SIDES.map((role) => ({ step, role }));
    const made = await mutated({ op: "solid.fillet", params: { type: "full_round", faces } }, "round the end");
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ editing: made.feature, type: "full_round", faces: faces.map((ref) => ({ ref })) });
    expect(filletCall({ ...dialog(), faces: dialog().faces!.slice(1) })).toBe(FULL_ROUND_TIP);

    const edge = { step, role: "side:l4|top" };
    useStore.getState().patchDialog({ type: "constant", edges: [{ body: "Bar", index: 0, ref: edge, label: "edge" }], radius: "1" });
    await mutated(filletCall(dialog()) as OpCall, "one edge");
    expect(useStore.getState().snapshot!.steps.find((s) => s.stepId === made.feature)!.params).toEqual({ edges: [edge], radius: 1 });
    expect(volume()).toBeCloseTo(2400 - (1 - Math.PI / 4) * 6, 6);

    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ radius: "1 mm", edges: [{ ref: edge }] });
    useStore.getState().patchDialog({ type: "full_round", edges: [], faces: faces.map((ref, index) => ({ body: "Bar", index, ref, label: ref.role })) });
    await mutated(filletCall(dialog()) as OpCall, "the whole end");
    expect(volume()).toBeCloseTo(FULL, 6);
  });

  it("finds its faces on the rounded body, and takes them by the names they have there", async () => {
    const step = await bar();
    const made = (await mutated({ op: "solid.fillet", params: { type: "full_round", faces: SIDES.map((role) => ({ step, role })) } }, "round the end")).feature;
    await editFeature(made);
    const view = bodyNow(), face = (role: string) => view.faces.find((f) => f.ref?.role === role)!.ref!;
    expect(face("side:l1").step).toBe(made);
    // The sides stay lit; the end is the round now.
    expect(view.faces.filter((f) => dialog().faces!.some((p) => picksFace(p, view.name, f.ref, view.maker))).map((f) => f.ref!.role).sort()).toEqual(["side:l1", "side:l3"]);
    const snap = useStore.getState().snapshot!;
    expect(faceMadeSince(made, snap, view, face("side:l4"))).toBeNull();
    expect(faceMadeSince(made, snap, view, view.faces.find((f) => f.ref!.role!.startsWith(`${made}:`))!.ref!)).toBe("by");
    // The other end, all three faces as the rounded body names them.
    const faces = ["side:l1", "side:l4", "side:l3"].map((role, index) => ({ body: "Bar", index, ref: { step: face(role).step, role }, label: role }));
    await mutated(filletCall({ ...dialog(), faces }) as OpCall, "the other end");
    expect(useStore.getState().snapshot!.steps.find((s) => s.stepId === made)!.params["faces"]).toEqual(faces.map((f) => ({ step, role: f.ref.role })));
    expect(volume()).toBeCloseTo(FULL, 6);
  });

  it("shows its type and faces on a replay's card", () => {
    const params = { type: "full_round" as const, faces: SIDES.map((role) => ({ step: "E1", role })) };
    const card = dialogOf({ op: "solid.fillet", params })!;
    expect(dialogFields(card)).toEqual([["Type", "Full round"], ["Faces", "Face 1, Face 2, Face 3"]]);
    const kept = (dialog: unknown) => eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog } as unknown as TrackEvent);
    expect([card, { ...card, type: "chord" }, { ...card, faces: [{}] }, { ...card, faces: "all" }].map(kept)).toEqual([true, false, false, false]);
  });
});
