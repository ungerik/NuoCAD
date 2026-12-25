// @vitest-environment happy-dom
// The timeline's marks (src/ui/shell/Timeline.tsx): the feature open for editing, and the one last edited.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { editFeature } from "../src/ui/shell/Browser.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const box = async (name: string) => (await mutated({ op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 10, name } }, name)).feature;

describe("the timeline's marks", () => {
  // Value: protects=upstream #33061 (timeline.rs the_feature_open_for_editing_is_marked_and_the_last_one_edited_stays_marked
  // and the_last_edited_mark_stays_in_its_own_design): the feature whose window is open is marked, once it closes the
  // same one is marked finely, a sketch being drawn on counts, and another design starts without a mark; fails_when=the
  // mark goes with the window, both marks show at once, or a step of the next design with the same id is marked;
  // why_new=solidcraft port at 0b976da3; seam=the store's lastEdited and Timeline's markup.
  it("show the feature open for editing, and the last one edited once it closes", async () => {
    await connected();
    const first = await box("First"), second = await box("Second");
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root!.render(createElement(Timeline)));
    const marks = () => [...host.querySelectorAll<HTMLElement>(".tlitem")].map((x) => ["editing", "recent"].filter((c) => x.classList.contains(c)).join("+"));
    expect(marks()).toEqual(["", ""]);

    await act(() => editFeature(first!));
    expect(marks()).toEqual(["editing", ""]);
    expect(host.querySelector('[aria-current="step"]')).toBe(host.querySelectorAll(".tlitem")[0]);
    act(() => useStore.getState().openDialog(null));
    expect(marks()).toEqual(["recent", ""]);
    await act(() => editFeature(second!));
    expect(marks()).toEqual(["", "editing"]);
    act(() => useStore.getState().openDialog(null));

    await act(async () => void (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")));
    expect(marks()).toEqual(["", "", "editing"]);
    await act(async () => void (await mutated({ op: "sketch.finish", params: {} }, "done")));
    expect(marks()).toEqual(["", "", "recent"]);

    // Another design, begun with that sketch open again: its steps have the same ids, and nobody edited one of them.
    await act(() => editFeature(useStore.getState().snapshot!.sketches[0]!.stepId));
    expect(marks()).toEqual(["", "", "editing"]);
    await act(async () => void (await useStore.getState().replaceDocument({ kind: "new" })));
    expect(useStore.getState().lastEdited).toBeNull();
    await act(async () => void (await box("Other")));
    expect(marks()).toEqual([""]);
  });
});
