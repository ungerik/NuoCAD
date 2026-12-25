// @vitest-environment happy-dom
// The Chamfer dialog (upstream dialogs.rs Kind::Chamfer at b01cd951) through the app's store over an in-process runtime:
// opening with edges selected, the three chamfer types, what an edit sends, Edit Feature, and the timeline's item.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { growCall } from "../src/runtime/runtime.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { ChamferDialog } from "../src/ui/dialogs/ChamferDialog.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { chamferCall, chamferFields } from "../src/ui/dialogs/calls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { dialogFields } from "../src/ui/track.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Chamfer = Extract<Dialog, { kind: "chamfer" }>;
const dialog = (): Chamfer => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("chamfer");
  return d as Chamfer;
};
const volume = () => useStore.getState().snapshot!.state.bodies.find((b) => b.name === "Plate")!.measures.volume_mm3;
const PLATE_V = 60 * 40 * 20;

async function plate(): Promise<string> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "plate sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [60, 40] } }, "plate rect");
  await mutated({ op: "sketch.finish", params: {} }, "finish sketch");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "extrude plate")).feature;
}

describe("the Chamfer dialog", () => {
  it("opens with the selected edges, chamfers them, and edits the step it made", async () => {
    await connected();
    expect(disabledReason("solid.chamfer")).toBe("no body to chamfer yet");
    const step = await plate();
    expect(disabledReason("solid.chamfer")).toBeNull();
    const index = useStore.getState().snapshot!.bodies[0]!.edges.findIndex((e) => e.ref?.role === "side:l1|top");
    expect(index).toBeGreaterThanOrEqual(0);
    useStore.getState().select({ kind: "edge", body: "Plate", index });
    await start("solid.chamfer");
    expect(dialog()).toMatchObject({ size: "equal", distance: "1 mm", flip: false, edges: [{ ref: { step, role: "side:l1|top" } }] });

    useStore.getState().patchDialog({ size: "two", distance: "2", distance2: "5 mm" });
    const call = chamferCall(dialog()) as OpCall;
    expect(call).toEqual({ op: "execute", id: "solid.chamfer", params: { edges: [{ step, role: "side:l1|top" }], distance: 2, distance2: 5 } });
    const made = await mutated(call, "break the edge");
    expect(volume()).toBeCloseTo(PLATE_V - 300, 6);
    expect(featureList(useStore.getState().snapshot!).at(-1)).toMatchObject({ command: "solid.chamfer", icon: "chamfer", name: "Chamfer1" });

    // Edit Feature shows what the step holds; another type clears the size it leaves.
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ editing: made.feature, size: "two", distance: "2 mm", distance2: "5 mm", flip: false });
    useStore.getState().patchDialog({ size: "angle", angle: "45", flip: true });
    await mutated(chamferCall(dialog()) as OpCall, "by angle");
    expect(volume()).toBeCloseTo(PLATE_V - 120, 6);
    expect(useStore.getState().snapshot!.steps.find((s) => s.stepId === made.feature)!.params).toEqual({ edges: [{ step, role: "side:l1|top" }], distance: 2, angle: 45, flip: true });
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ size: "angle", angle: "45 deg", flip: true });
  });

  it("cuts on OK and closes, and stays open with the reason when the chamfer does not fit", async () => {
    const step = await plate();
    const index = useStore.getState().snapshot!.bodies[0]!.edges.findIndex((e) => e.ref?.role === "side:l1|top");
    useStore.getState().select({ kind: "edge", body: "Plate", index });
    await act(() => start("solid.chamfer"));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
      expect(done()).toBe(true);
    };
    const press = () => act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
    try {
      act(() => root.render(createElement(DialogDock)));
      act(() => useStore.getState().patchDialog({ distance: "25" }));
      press();
      await until(() => !useStore.getState().busy && (host.textContent ?? "").includes("does not fit"));
      expect(dialog()).toMatchObject({ distance: "25" });

      act(() => useStore.getState().patchDialog({ distance: "2" }));
      press();
      await until(() => useStore.getState().dialog === null && !useStore.getState().busy);
      expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ command: "solid.chamfer", params: { edges: [{ step, role: "side:l1|top" }], distance: 2 } });
      expect(volume()).toBeCloseTo(PLATE_V - 120, 6);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("keeps a chamfer of every edge as one until its edges are changed", async () => {
    const step = await plate();
    const made = await mutated({ op: "execute", id: "solid.chamfer", params: { edges: { all: step }, distance: "1 mm + 1 mm" } }, "every edge");
    await editFeature(made.feature);
    expect(dialog()).toMatchObject({ all: step, edges: [], distance: "1 mm + 1 mm" });
    expect(chamferCall(dialog())).toMatchObject({ op: "amend", params: { edges: { all: step }, distance: "1 mm + 1 mm" } });
    useStore.getState().patchDialog({ edges: [] });
    expect(chamferCall(dialog())).toBe("select edges first");
  });

  it("chooses the corners where three edges can meet, and an older chamfer's stay flat until they are changed", async () => {
    await connected();
    const pick = (role: string) => ({ body: "Plate", index: 0, ref: { step: "E1", role }, label: role });
    const three = [pick("a|b"), pick("b|c"), pick("a|c")];
    const params = (d: Chamfer) => (chamferCall(d) as { params: Record<string, unknown> }).params;
    const fresh: Chamfer = { kind: "chamfer", edges: three, size: "equal", distance: "2", distance2: "3", angle: "45", flip: false, corner: "mitre" };
    expect(params(fresh)).not.toHaveProperty("corner");
    expect(params({ ...fresh, corner: "chamfer" })).toMatchObject({ corner: "chamfer" });
    // Two distances meet in a point whatever Corners said before.
    expect(params({ ...fresh, corner: "chamfer", size: "two" })).not.toHaveProperty("corner");
    const shown = (d: Chamfer) => /aria-label="Corners"[^>]*>/.exec(renderToStaticMarkup(createElement(ChamferDialog, { d })))?.[0];
    expect(shown({ ...fresh, edges: three.slice(1) })).toBeUndefined();
    expect(shown(fresh)).not.toContain("disabled");
    expect(shown({ ...fresh, size: "angle" })).toContain("disabled");
    expect(shown({ ...fresh, edges: [], all: "E1" })).toBeDefined();
    // Editing: only a change is sent, and one that says nothing of its corners since all were flat is shown as flat.
    const edit = (p: Record<string, unknown>, flat?: boolean): Chamfer => ({ kind: "chamfer", edges: three, editing: "C1", ...chamferFields({ distance: 2, ...p }, flat) });
    expect(edit({}, true).corner).toBe("chamfer");
    expect(params(edit({}, true))).not.toHaveProperty("corner");
    expect(params({ ...edit({}, true), corner: "mitre" })).toMatchObject({ corner: "mitre" });
    expect(shown({ ...edit({ distance2: 3 }, true) })).not.toContain("disabled");
    expect(params(edit({ distance2: 3 }, true))).not.toHaveProperty("corner");
    expect(params(edit({}))).not.toHaveProperty("corner");
    expect(params({ ...edit({ corner: "chamfer" }), size: "two" })).toMatchObject({ corner: "mitre", distance2: 1 });
  });

  it("says what a field needs, and shows only the fields its type uses", async () => {
    await connected();
    const d: Chamfer = { kind: "chamfer", edges: [{ body: "Plate", index: 0, ref: { step: "E1", role: "a|b" }, label: "a|b" }], size: "equal", distance: "1 mm", distance2: "0", angle: "180", flip: true, corner: "mitre" };
    // The hidden fields hold nothing back, and an equal chamfer has no side to flip.
    expect(chamferCall(d)).toEqual({ op: "execute", id: "solid.chamfer", params: { edges: [{ step: "E1", role: "a|b" }], distance: 1 } });
    expect(chamferCall({ ...d, distance: "0" })).toContain("Distance must be a positive length");
    expect(chamferCall({ ...d, size: "two" })).toContain("Distance 2 must be a positive length");
    expect(chamferCall({ ...d, size: "angle" })).toContain("less than 180");
    expect(chamferCall({ ...d, edges: [] })).toBe("select edges first");
    const labels = (size: Chamfer["size"]) => [...renderToStaticMarkup(createElement(ChamferDialog, { d: { ...d, size } })).matchAll(/class="lbl">([^<]+)</g)].map((m) => m[1]);
    expect(labels("equal")).toEqual(["Edges", "Chamfer Type", "Distance"]);
    expect(labels("two")).toEqual(["Edges", "Chamfer Type", "Distance", "Distance 2", "Flip"]);
    expect(labels("angle")).toEqual(["Edges", "Chamfer Type", "Distance", "Angle", "Flip"]);
  });

  it("shows its card in a replay, and grows there with its slope", () => {
    const params = { edges: [{ step: "E1", role: "a|b" }], distance: 4, distance2: 2, flip: true };
    const card = dialogOf({ op: "execute", id: "solid.chamfer", params })!;
    expect(dialogFields(card)).toEqual([["Chamfer Type", "Two Distances"], ["Distance", "4 mm"], ["Distance 2", "2 mm"], ["Flip", "yes"], ["Edges", "Edge 1"]]);
    const entry = (p: Record<string, unknown>) => ({ kind: "op", command: "solid.chamfer", params: p }) as unknown as Parameters<typeof growCall>[0];
    expect(growCall(entry(params), 0.5)).toEqual({ op: "execute", id: "solid.chamfer", params: { ...params, distance: 2, distance2: 1 } });
    expect(growCall(entry({ edges: { all: "E1" }, distance: 4, angle: 30 }), 0.5)).toEqual({ op: "execute", id: "solid.chamfer", params: { edges: { all: "E1" }, distance: 2, angle: 30 } });
    expect(growCall(entry({ ...params, distance2: "w" }), 0.5)).toBeNull();
  });
});
