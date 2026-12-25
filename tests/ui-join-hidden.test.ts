// @vitest-environment happy-dom
// A Join with no Target Bodies picked reaches hidden bodies too (ui-egui dialogs_targets.rs hidden_joined_note,
// crates/engine/src/cmd/features.rs show_joined at solidcraft 0b976da3, #28521): the Extrude window names them, and the
// joined body stays in the view.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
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
const box = (name: string, size: number, height: number, z: number) =>
  mutated({ op: "execute", id: "solid.box", params: { corner: [-size / 2, -size / 2, z], length: size, width: size, height, name } }, name);
/** A 4 mm square on XY at x = `x`. */
async function square(x: number): Promise<void> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x - 2, -2], p1: [x + 2, 2] } }, "a square");
  await mutated({ op: "sketch.finish", params: {} }, "done");
}
/** Plate (z -12..-7), hidden, under Base (z 0..10). */
async function plateUnderBase(): Promise<void> {
  await connected();
  await box("Plate", 30, 5, -12);
  await box("Base", 10, 10, 0);
  store().toggleBody("Plate");
  expect([...store().hiddenBodies]).toEqual(["Plate"]);
}
const bodies = () => store().snapshot!.state.bodies.map((b) => b.name);
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
  expect(done()).toBe(true);
}

describe("a Join that reaches a hidden body", () => {
  // Value: protects=upstream an_extrude_join_names_the_hidden_bodies_it_takes_in: the window says "Also joins hidden
  // bodies: Plate" once the preview of its fields is in, and nothing when the Join reaches only shown bodies or cuts;
  // after OK the joined body is shown; fails_when=the row is missing, stays for other fields, or Base vanishes from the
  // view into the hidden Plate; why_new=solidcraft port at 0b976da3; seam=the rendered window over an in-process runtime.
  it("is named in the Extrude window, and the joined body is shown", async () => {
    await plateUnderBase();
    await square(4);
    await act(() => start("solid.extrude"));
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root!.render(createElement(DialogDock)));
    const note = () => host.querySelector('.hint.warn[role="status"]')?.textContent ?? null;
    const answered = (distance: string) => until(() => store().preview !== null && (store().previewFor ?? "").includes(`"distance":${distance}`) && !host.querySelector("button.ok:disabled"));
    act(() => store().patchDialog({ operation: "join", direction: "symmetric", distance: "4 mm" }));
    await answered("4");
    expect(note()).toBeNull();
    act(() => store().patchDialog({ distance: "30 mm" }));
    expect(note()).toBeNull(); // not before the preview of these fields is in
    await answered("30");
    expect(note()).toBe("Also joins hidden bodies: Plate");
    act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
    await until(() => store().dialog === null && !store().busy);
    expect(bodies()).toEqual(["Plate"]);
    expect([...store().hiddenBodies]).toEqual([]);
  });

  // Value: protects=upstream a_join_into_a_hidden_body_alone_leaves_it_hidden, a_combine_join_of_a_shown_tool_into_a_
  // hidden_target_shows_the_result, and that a cut's vanished tool shows nothing; fails_when=any change to a hidden body
  // shows it; why_new=solidcraft port at 0b976da3; seam=the store's hidden bodies after a mutation.
  it("leaves a hidden body hidden unless it took in a shown one", async () => {
    await plateUnderBase();
    await square(12);
    await mutated({ op: "solid.extrude", params: { distance: 10, direction: "negative", operation: "join" } }, "a pin beside Base");
    expect(bodies()).toEqual(["Plate", "Base"]);
    expect([...store().hiddenBodies]).toEqual(["Plate"]);
    await box("Tool", 4, 12, -14);
    await mutated({ op: "solid.combine", params: { target: "Plate", tools: ["Tool"], operation: "cut" } }, "a cut");
    expect([bodies(), [...store().hiddenBodies]]).toEqual([["Plate", "Base"], ["Plate"]]);
    await box("Lug", 6, 12, -14);
    await mutated({ op: "solid.combine", params: { target: "Plate", tools: ["Lug"], operation: "join" } }, "a join");
    expect([bodies(), [...store().hiddenBodies]]).toEqual([["Plate", "Base"], []]);
  });
});
