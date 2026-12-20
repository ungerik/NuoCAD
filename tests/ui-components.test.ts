// @vitest-environment happy-dom
// Browser component tree and component UI actions (step C1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { disabledReason, showComponentProperties, start } from "../src/ui/actions";
import { Browser } from "../src/ui/shell/Browser";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { useStore } from "../src/ui/store";
import { connected, mutated, sketchOnXY } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; el: HTMLElement } | null = null;
function render(fn: () => ReturnType<typeof createElement>): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(fn()));
  mounted = { root, el };
  return el;
}

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted.el.remove();
    mounted = null;
  }
});

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const store = () => useStore.getState();

describe("Browser component tree (C1)", () => {
  it("renders nested components with scoped folders, clickable radio activation, inline rename and delete", async () => {
    await connected();

    // Build a root body, then create two components (one nested) with a body in the first.
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "root rect");
    await mutated({ op: "sketch.finish", params: {} }, "finish root");
    await mutated({ op: "solid.extrude", params: { distance: 5, name: "RootBody" } }, "root extrude");

    const c1 = await mutated({ op: "execute", id: "component.create", params: { name: "Arm" } }, "create arm");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "arm sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "arm rect");
    await mutated({ op: "sketch.finish", params: {} }, "finish arm");
    await mutated({ op: "solid.extrude", params: { distance: 10, name: "ArmBody" } }, "arm extrude");

    await mutated({ op: "execute", id: "component.create", params: { name: "Wrist" } }, "create wrist");

    const el = render(() => createElement(Browser));
    const rowByLabel = (label: string) => [...el.querySelectorAll(".brow")].find((r) => r.querySelector(".label")?.textContent === label) as HTMLElement | undefined;

    expect(rowByLabel("RootBody")).toBeTruthy();
    expect(rowByLabel("Arm")).toBeTruthy();
    expect(rowByLabel("ArmBody")).toBeTruthy();
    expect(rowByLabel("Wrist")).toBeTruthy();

    // Wrist is active right now; clicking Arm's radio button activates Arm.
    expect(store().snapshot?.state.activeComponent).not.toBe(c1.component);
    const armRadio = rowByLabel("Arm")!.querySelector(".radio") as HTMLElement;
    expect(armRadio.tagName).toBe("BUTTON");
    expect(armRadio.getAttribute("role")).toBe("radio");
    expect(armRadio.getAttribute("aria-checked")).toBe("false");
    expect(armRadio.getAttribute("aria-label")).toBe("Activate component");
    act(() => armRadio.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await until(() => store().snapshot?.state.activeComponent === c1.component, "Arm active");
    const activeRadio = rowByLabel("Arm")!.querySelector(".radio")!;
    expect(activeRadio.getAttribute("aria-checked")).toBe("true");
    expect(activeRadio.getAttribute("aria-label")).toBe("Active component");

    // component.activate.parent returns to root.
    await start("component.activate.parent");
    await until(() => store().snapshot?.state.activeComponent === undefined, "root active");

    // Right-click Arm -> Rename -> inline rename.
    act(() => rowByLabel("Arm")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })));
    const menuItems = [...document.querySelectorAll(".menu .row")] as HTMLElement[];
    act(() => menuItems.find((m) => m.textContent?.includes("Rename"))!.click());
    const input = el.querySelector('input[aria-label="Component name"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = "UpperArm";
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await until(() => store().snapshot?.state.components?.some((c) => c.name === "UpperArm") === true, "UpperArm renamed");
    expect(rowByLabel("UpperArm")).toBeTruthy();

    // Right-click Wrist -> Delete.
    act(() => rowByLabel("Wrist")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })));
    const delItems = [...document.querySelectorAll(".menu .row")] as HTMLElement[];
    act(() => delItems.find((m) => m.textContent?.includes("Delete"))!.click());
    await until(() => !store().snapshot?.state.components?.some((c) => c.name === "Wrist"), "Wrist deleted");
    expect(rowByLabel("Wrist")).toBeUndefined();
  });

  it("supports toolbar/S-box component.create and component.from_bodies actions", async () => {
    await connected();
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [15, 15] } }, "rect");
    await mutated({ op: "sketch.finish", params: {} }, "finish");
    await mutated({ op: "solid.extrude", params: { distance: 5, name: "Plate" } }, "extrude");

    await start("component.from_bodies");
    await until(() => store().snapshot?.state.components?.some((c) => c.name === "Plate") === true, "Plate component");
    expect(store().snapshot?.state.bodies.find((b) => b.name === "Plate")?.component).toBeTruthy();

    await start("component.create");
    await until(() => (store().snapshot?.state.components?.length ?? 0) === 2, "second component created");
  });

  it("renders interactive child Origin rows (O, X, Y, Z, XY, XZ, YZ) and supports Move to Component context menu on Sketches and Features", async () => {
    await connected();
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [12, 12] } }, "rect");
    await mutated({ op: "sketch.finish", params: {} }, "finish");
    await mutated({ op: "solid.extrude", params: { distance: 6, name: "Block" } }, "extrude");

    const c1 = await mutated({ op: "execute", id: "component.create", params: { name: "Bucket", activate: false } }, "create bucket");
    const el = render(() => createElement(Browser));
    const rowsByLabel = (label: string) => [...el.querySelectorAll(".brow")].filter((r) => r.querySelector(".label")?.textContent === label) as HTMLElement[];

    // Expand Bucket's Origin folder (the second Origin row in the tree) and verify O/X/Y/Z/XY/XZ/YZ are present and clickable.
    const origins = rowsByLabel("Origin");
    expect(origins.length).toBe(2);
    act(() => (origins[1]!.querySelector('[title="Expand"]') as HTMLElement).click());
    expect(rowsByLabel("O").length).toBe(1);
    expect(rowsByLabel("X").length).toBe(1);
    expect(rowsByLabel("XY").length).toBe(1);
    act(() => rowsByLabel("XY")[0]!.click());
    await until(() => store().selection.length === 1, "XY plane selected");
    expect(store().selection).toEqual([{ kind: "plane", name: "XY" }]);

    // Expand root Features folder, multi-select Sketch1 + Extrude1, right-click -> Move to Bucket.
    act(() => (rowsByLabel("Features")[0]!.querySelector('[title="Expand"]') as HTMLElement).click());
    const skRow = rowsByLabel("Sketch1")[0]!;
    const exRow = rowsByLabel("Extrude1")[0]!;
    act(() => skRow.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    act(() => exRow.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })));
    act(() => exRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 })));
    const items = [...document.querySelectorAll(".menu .row")] as HTMLElement[];
    const moveItem = items.find((m) => m.textContent?.includes("Move to Bucket"));
    expect(moveItem).toBeTruthy();
    act(() => moveItem!.click());

    await until(() => store().snapshot?.bodies.find((b) => b.name === "Block")?.component === c1.component, "Block moved to Bucket");
    expect(store().snapshot?.sketches[0]?.component).toBe(c1.component);
  });

  it("keeps body tools enabled in an empty component and shows component properties via showComponentProperties", async () => {
    await connected();
    await sketchOnXY();
    // While sketching, component tree mutations report disabled.
    expect(disabledReason("component.create")).toMatch(/finish the open sketch/);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "rect");
    await mutated({ op: "sketch.finish", params: {} }, "finish");
    await mutated({ op: "solid.extrude", params: { distance: 5, name: "RootBlock" } }, "extrude");

    // In root with 1 body: fillet is enabled, combine needs 2 bodies.
    expect(disabledReason("solid.fillet")).toBeNull();
    expect(disabledReason("solid.combine")).toMatch(/two bodies/);

    // A fresh empty child component: fillet, emboss and engrave stay enabled, since a step may name a body or sketch of
    // any component (step A2, decision 40 of docs/plans/2026-11-18-extensions-mesh-assemblies.md).
    const c = await mutated({ op: "execute", id: "component.create", params: { name: "EmptyChild" } }, "create empty");
    expect(disabledReason("solid.fillet")).toBeNull();
    expect(disabledReason("solid.emboss")).toBeNull();
    expect(disabledReason("solid.engrave")).toBeNull();
    expect(disabledReason("component.activate.parent")).toBeNull();

    // showComponentProperties reports mass properties in the status toast.
    await showComponentProperties("root");
    expect(store().status?.text).toMatch(/1 body/);
    await showComponentProperties(c.component!);
    expect(store().status?.text).toMatch(/0 bodies/);
  });

  // Value: protects=Hole and Combine stay enabled in a component whose bodies are all elsewhere (two in the root), and the
  // Engrave dialog's Sketch list offers a finished sketch of another component (the root's, beside the child's own);
  // fails_when=disabledReason counts only the active component's bodies again, or the dialog filters sketches by the
  // active component; why_new=the test above covers fillet, emboss and engrave with one body, not hole or combine, and
  // nothing renders the Engrave dialog's sketch list across components; seam=none; no_claim=that OK lands the engrave
  // (cross-component.test.ts engraves across components through the ops).
  it("enables hole and combine on other components' bodies and lists every component's finished sketch in Engrave", async () => {
    await connected();
    for (const [name, x] of [["Left", 0], ["Right", 30]] as const) {
      await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name} sketch`);
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 0], p1: [x + 20, 10] } }, `${name} rect`);
      await mutated({ op: "sketch.finish", params: {} }, `${name} finish`);
      await mutated({ op: "solid.extrude", params: { distance: 5, name } }, `${name} extrude`);
    }
    const rootSketch = store().snapshot!.sketches[0]!.stepId;
    await mutated({ op: "execute", id: "component.create", params: { name: "Tools" } }, "create tools");
    const childSketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "child sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[2, 2], [18, 2]] } }, "child line");
    await mutated({ op: "sketch.finish", params: {} }, "child finish");
    const snap = store().snapshot!;
    expect(snap.state.activeComponent).toBeTruthy();
    expect(snap.bodies.every((b) => b.component === undefined)).toBe(true);
    expect(snap.sketches.find((k) => k.stepId === rootSketch)!.component).toBeUndefined();

    expect(disabledReason("solid.hole")).toBeNull();
    expect(disabledReason("solid.combine")).toBeNull();

    await start("solid.engrave");
    expect(store().dialog?.kind).toBe("engrave");
    const el = render(() => createElement(DialogDock));
    const options = [...(el.querySelector('select[aria-label="Sketch"]') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(expect.arrayContaining([rootSketch, childSketch]));
  });
});
