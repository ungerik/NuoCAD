// @vitest-environment happy-dom
// The Move/Copy window as it is drawn: its fields typed into, its boxes ticked and its OK pressed, over an in-process
// runtime (tests/ui-body-motion.test.ts tests the calls the fields make).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const store = () => useStore.getState();
/** Waits, a render at a time, for the runtime's answer to reach the store. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
  expect(done()).toBe(true);
}
function shown(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(DialogDock)));
  return host;
}
function type(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the Move/Copy window", () => {
  it("previews what is typed, lands a copy on OK, and shows it again under the body's new name", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "a block")).feature;
    await act(() => start("solid.move"));
    const host = shown();
    const copy = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(store().dialogError).toMatch(/type a distance/);
    type(host.querySelector<HTMLInputElement>('input[type="text"]')!, "15");
    await until(() => store().preview !== null);
    act(() => copy().click());
    act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
    await until(() => store().dialog === null && !store().busy);
    expect(store().snapshot!.state.bodies.map((b) => b.name)).toEqual(["Block", "Block (2)"]);
    const step = store().snapshot!.steps.at(-1)!.stepId;
    await mutated({ op: "amend", stepId: block, params: { name: "Base" } }, "rename the block");
    await act(() => editFeature(step));
    expect(store().dialog).toMatchObject({ bodies: ["Base"], copy: true, x: "15 mm" });
    expect(copy().disabled).toBe(true); // a copy stays one
  });

  it("lists the axis of a turn that names none", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "a block");
    const turn = await mutated({ op: "execute", id: "solid.move", params: { bodies: ["Block"], angle: 90 } }, "a turn");
    await act(() => editFeature(turn.feature));
    const axis = shown().querySelector<HTMLSelectElement>("select")!;
    expect(axis.selectedOptions[0]!.textContent).toBe("Component Z");
  });
});
