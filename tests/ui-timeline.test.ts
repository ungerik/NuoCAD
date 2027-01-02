// @vitest-environment happy-dom
// The timeline's marks (src/ui/shell/Timeline.tsx): the feature open for editing, and the one last edited.

import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { editFeature } from "../src/ui/shell/Browser.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { featureList } from "../src/ui/shell/features.js";
import { featureMenuItems } from "../src/ui/shell/itemMenus.js";
import { RolledBackNotice } from "../src/ui/viewport/RolledBackNotice.js";
import { makeAlsoExports, ROLLED_BACK } from "../src/project/alsoExport.js";
import { setFileIO } from "../src/ui/file.js";
import { exportStep } from "../src/ui/stepFile.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setFileIO(null);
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

describe("the history marker in the timeline", () => {
  const shown = async () => {
    await connected();
    const made = [await box("First"), await box("Second"), await box("Third")] as string[];
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root!.render(createElement(Fragment, null, createElement(Timeline), createElement(RolledBackNotice))));
    const items = () => [...host.querySelectorAll<HTMLElement>(".tlitem")];
    const button = (name: string) => host.querySelector<HTMLButtonElement>(`.play[aria-label="${name}"]`)!;
    const click = (b: HTMLElement) => act(async () => (b.click(), await useStore.getState().settled()));
    /** The items in front of the marker and the faded ones. */
    const marks = () => [...host.querySelector(".strip")!.children].map((x) => (x.classList.contains("tlmarker") ? "|" : x.classList.contains("rolled-back") ? "-" : "+")).join("");
    const bodies = () => useStore.getState().snapshot!.state.bodies.map((b) => b.name);
    const menu = (i: number) => featureMenuItems(featureList(useStore.getState().snapshot!)[i]!).flatMap((x) => (typeof x === "object" && "label" in x ? [x] : []));
    return { made, host, items, button, click, marks, bodies, menu };
  };

  it("goes back, forward, to the start and to the end with the four buttons, and says so over the view", async () => {
    const { host, button, click, marks, bodies } = await shown();
    const off = () => ["Roll back to the start", "Step back one feature", "Step forward one feature", "Roll forward to the end"].map((n) => button(n).disabled);
    expect(marks()).toBe("+++|");
    expect(off()).toEqual([false, false, true, true]);
    expect(host.querySelector("[role=status]")).toBeNull();
    await click(button("Step back one feature"));
    expect(marks()).toBe("++|-");
    expect(bodies()).toEqual(["First", "Second"]);
    expect(off()).toEqual([false, false, false, false]);
    expect(host.querySelector("[role=status]")!.textContent).toContain("1 of 3 features is left out");
    expect(useStore.getState().status?.text).toContain("History rolled back");
    await click(button("Roll back to the start"));
    expect(marks()).toBe("|---");
    expect(off()).toEqual([true, true, false, false]);
    await click(button("Step forward one feature"));
    expect(marks()).toBe("+|--");
    await click(host.querySelector<HTMLElement>("[role=status] button")!);
    expect(marks()).toBe("+++|");
    expect(host.querySelector("[role=status]")).toBeNull();
    // A feature put in while rolled back is drawn in front of the marker; while a sketch is open, nothing rolls.
    await click(button("Step back one feature"));
    await act(async () => void (await box("Between")));
    expect(marks()).toBe("+++|-");
    await act(async () => void (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")));
    expect(off()).toEqual([true, true, true, true]);
  });

  it("rolls once to where the marker is dropped, and not at all on Escape", async () => {
    const { host, items, marks, made } = await shown();
    const layOut = () => items().forEach((el, i) => (el.getBoundingClientRect = () => ({ left: i * 40, width: 30 }) as DOMRect));
    const pointer = (type: string, x: number, on: EventTarget = window) => act(async () => void on.dispatchEvent(new MouseEvent(type, { clientX: x, button: 0, bubbles: true })));
    const undo = () => useStore.getState().snapshot!.state.rolledBack?.position ?? null;
    await pointer("pointerdown", 130, host.querySelector(".tlmarker")!);
    layOut();
    await pointer("pointermove", 60);
    expect(marks()).toBe("++|-");
    await pointer("pointermove", 20);
    expect(marks()).toBe("+|--");
    expect(undo()).toBeNull();
    await pointer("pointerup", 20);
    await act(async () => void (await useStore.getState().settled()));
    expect(marks()).toBe("+|--");
    expect(undo()).toBe(1);
    await act(async () => void (await useStore.getState().mutate({ op: "undo" } as never, "undo")));
    expect(marks()).toBe("+++|");
    await pointer("pointerdown", 130, host.querySelector(".tlmarker")!);
    layOut();
    await pointer("pointermove", 20);
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(marks()).toBe("+++|");
    expect(made).toHaveLength(3);
  });

  it("rolls to a feature and deletes what is behind the marker from the menu", async () => {
    const { marks, menu, bodies } = await shown();
    expect(menu(0).some((x) => /after Marker/.test(x.label))).toBe(false);
    const pick = async (i: number, label: string) => act(async () => (menu(i).find((x) => x.label === label)!.run!(), await new Promise((r) => setTimeout(r, 0)), await useStore.getState().settled()));
    await pick(1, "Roll History Marker Here");
    expect(marks()).toBe("++|-");
    // The one behind it alone: Delete does that.
    expect(menu(2).some((x) => /after Marker/.test(x.label))).toBe(false);
    await pick(0, "Roll History Marker Here");
    expect(menu(0).some((x) => /after Marker/.test(x.label))).toBe(false);
    await pick(2, "Delete 2 Features after Marker");
    expect(marks()).toBe("+|");
    expect(bodies()).toEqual(["First"]);
  });

  it("rolls to a feature behind the marker when it is opened for editing", async () => {
    const { made, marks, click, button } = await shown();
    await click(button("Roll back to the start"));
    await act(() => editFeature(made[1]!));
    expect(marks()).toBe("++|-");
    expect(useStore.getState().dialog).toMatchObject({ editing: made[1] });
  });

  it("asks before a STEP export and writes no file beside a save while rolled back", async () => {
    const { click, button } = await shown();
    const asked: string[] = [];
    await click(button("Step back one feature"));
    setFileIO({ confirm: (text: string) => (asked.push(text), false) } as never);
    await exportStep();
    expect(asked).toEqual([expect.stringContaining("leaves out 1 of 3 features")]);
    const state = useStore.getState().snapshot!.state;
    expect(await makeAlsoExports(["step"], "a.nuocad", state, () => Promise.reject(new Error("read")))).toEqual([{ format: "step", name: "a.step", error: ROLLED_BACK }]);
  });
});
