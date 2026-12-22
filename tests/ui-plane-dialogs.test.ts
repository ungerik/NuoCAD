// @vitest-environment happy-dom
// Plane at Angle rendered (src/ui/dialogs/PlaneDialogs.tsx): what the window says while its OK is off. The calls its
// fields send are in tests/ui-construction-planes.test.ts. And the timeline's own menu, which deletes a plane as the browser
// and the Delete key do.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { useStore } from "../src/ui/store.js";
import { Browser, editFeature } from "../src/ui/shell/Browser.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const state = () => useStore.getState();

describe("the Plane at Angle window", () => {
  it("says why OK is off once an axis is picked, with a plane or without", async () => {
    await connected();
    await act(() => start("construct.plane.at_angle"));
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(DialogDock)));
    const ok = () => host.querySelector<HTMLButtonElement>("button.ok")!.disabled;
    // Nothing picked: the empty inputs say what is missing.
    expect([ok(), state().dialogError]).toEqual([true, null]);
    act(() => state().patchDialog({ axis: { ref: "X", label: "X axis" }, angle: "" }));
    expect(ok()).toBe(true);
    expect(state().dialogError).toMatch(/^Angle must be/);
    act(() => state().patchDialog({ angle: "30", directionOnly: true }));
    expect(ok()).toBe(true);
    expect(state().dialogError).toMatch(/^pick a plane/);
    act(() => state().patchDialog({ directionOnly: false }));
    expect([ok(), state().dialogError]).toEqual([false, null]);
  });
});

describe("a construction plane's timeline menu", () => {
  it("does not delete the plane under the open sketch", async () => {
    await connected();
    const p = (await mutated({ op: "execute", id: "construct.plane.offset", params: { base: "XY", offset: 5, name: "Shelf" } }, "a plane")).feature;
    await mutated({ op: "sketch.create", params: { plane: p } }, "a sketch");
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(Timeline)));
    act(() => void host.querySelector(".tlitem")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const del = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((x) => x.textContent?.startsWith("Delete"))!;
    await act(async () => del.click());
    expect(state().status).toMatchObject({ text: "Delete: the open sketch lies on Shelf. Finish the sketch first" });
    expect(state().snapshot!.planes!.map((x) => x.id)).toEqual([p]);
  });
});

describe("a construction plane's browser row while a plane dialog is open", () => {
  it("goes into the dialog, but not as the base of the plane being edited", async () => {
    await connected();
    const plane = async (base: string, name: string) =>
      (await mutated({ op: "execute", id: "construct.plane.offset", params: { base, offset: 5, name } }, name)).feature;
    const low = await plane("XY", "Low"), side = await plane("XZ", "Side"), high = await plane(low, "High");
    await act(() => editFeature(high));
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(Browser)));
    const row = (name: string) => [...host.querySelectorAll<HTMLElement>(".brow")].find((x) => x.querySelector(".label")?.textContent === name)!;
    const base = () => (state().dialog as { base?: { ref: unknown } }).base?.ref;
    expect(base()).toBe(low);
    act(() => row("High").click());
    expect(base()).toBe(low);
    act(() => row("Side").click());
    expect(base()).toBe(side);
    expect(state().selection.some((x) => x.kind === "cplane" && x.step === side)).toBe(false);
  });
});
