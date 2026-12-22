// @vitest-environment happy-dom
// Plane at Angle rendered (src/ui/dialogs/PlaneDialogs.tsx): what the window says while its OK is off. The calls its
// fields send are in tests/ui-construction-planes.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { useStore } from "../src/ui/store.js";
import { connected } from "./ui-support.js";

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
