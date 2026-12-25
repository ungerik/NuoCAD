// @vitest-environment happy-dom
// The Mirror dialog's Operation as upstream sets it (crates/ui-egui/src/preview.rs decide_mirror_operation and
// mirror_operation_picked at solidcraft b01cd9515700fedc2f2bc2051b472dc93859d65e): Join when the image touches or overlaps
// its body, New Body when it stands apart, once for each pick of bodies and plane, so a choice made by hand stays; and
// an OK pressed before the preview has said sets the same operation, and shows it before the next OK applies it (#17377,
// #34434 at 0b976da3).

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions.js";
import type { MirrorBodiesState } from "../src/ui/dialogs/bodyMotion.js";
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

/** A 10 mm block at the origin, and the Mirror dialog open on it and rendered. */
async function open(): Promise<HTMLElement> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block");
  await act(() => start("solid.mirror"));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(DialogDock)));
  return host;
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
  expect(done()).toBe(true);
}

const store = () => useStore.getState();
const pick = (x: number) => act(() => store().patchDialog({ plane: { value: { origin: [x, 0, 0], normal: [1, 0, 0] }, label: `x = ${x}` } }));
const dialog = () => store().dialog as MirrorBodiesState;
const operation = (host: HTMLElement) => [...host.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "join"))!;
/** Until the preview of what the dialog shows now is in. */
const settled = () => until(() => dialog().decidedFor?.includes(JSON.stringify(dialog().plane!.value)) === true && store().preview !== null && store().previewFor!.includes('"combine":true') === dialog().combine);
const choose = (host: HTMLElement, value: string) =>
  act(() => {
    const s = operation(host);
    s.value = value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
const ok = (host: HTMLElement) => act(() => host.querySelector<HTMLButtonElement>("button.ok")!.click());
const landed = () => until(() => store().dialog === null && !store().busy);
const bodies = () => store().snapshot!.state.bodies.map((b) => b.name);

describe("the Mirror dialog's Operation", () => {
  it("starts on Join where the image meets its body and on New Body where it does not", async () => {
    const host = await open();
    expect(operation(host).value).toBe("new");
    pick(10);
    await settled();
    expect(operation(host).value).toBe("join");
    pick(30);
    await settled();
    expect(operation(host).value).toBe("new");
    pick(7);
    await settled();
    expect(operation(host).value).toBe("join");
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Block"]);
  });

  it("keeps a choice made by hand until the plane changes", async () => {
    const host = await open();
    pick(10);
    await settled();
    choose(host, "new");
    await settled();
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    expect(operation(host).value).toBe("new");
    pick(30);
    await settled();
    pick(10);
    await settled();
    expect(operation(host).value).toBe("join");
    choose(host, "new");
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Block", "Block (2)"]);
  });

  it("keeps a choice made by hand while an agent renames the body", async () => {
    const host = await open();
    pick(10);
    await settled();
    choose(host, "new");
    await settled();
    const block = store().snapshot!.state.bodies.find((b) => b.name === "Block")!.step;
    await act(async () => void (await mutated({ op: "amend", stepId: block, params: { name: "Brick" } }, "another name")));
    await settled();
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    expect(dialog()).toMatchObject({ bodies: ["Brick"], combine: false });
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Brick", "Brick (2)"]);
  });

  // Value: protects=upstream preview.rs a_mirror_ok_applies_the_operation_its_row_shows (#34434): an OK pressed before
  // the preview is in sets the row to Join, applies nothing and says why, and the next OK applies that Join; the same the
  // other way round, from Join to New Body; New Body picked by hand is applied at the first OK; fails_when=OK applies an
  // operation the row did not show, or the note stays for other picks; why_new=solidcraft port at 0b976da3; seam=the
  // rendered window over an in-process runtime.
  it("shows the operation an early OK sets before applying it", async () => {
    const host = await open();
    const note = () => host.querySelector('.hint[role="status"]')?.textContent ?? null;
    const steps = store().snapshot!.steps.length;
    pick(10);
    ok(host);
    await until(() => note() !== null);
    expect(note()).toBe("The copy touches its body, so the operation is now Join. Press OK again to apply it, or pick New Body.");
    expect(operation(host).value).toBe("join");
    expect([store().dialog?.kind, store().snapshot!.steps.length]).toEqual(["mirrorBodies", steps]);
    // Another plane, the row still on Join: the image stands apart.
    pick(30);
    expect(note()).toBeNull();
    ok(host);
    await until(() => note() !== null);
    expect(note()).toBe("The copy is apart from its body, so the operation is now New Body. Press OK again to apply it.");
    expect(operation(host).value).toBe("new");
    expect(store().snapshot!.steps.length).toBe(steps);
    pick(10);
    ok(host);
    await until(() => note()?.includes("now Join") === true);
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Block"]);
    expect(store().snapshot!.steps.at(-1)).toMatchObject({ command: "solid.mirror", params: { combine: true } });
  });

  it("applies New Body picked by hand at the first OK", async () => {
    const host = await open();
    pick(10);
    choose(host, "new");
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Block", "Block (2)"]);
  });

  it("is not set again when a mirror is edited", async () => {
    const host = await open();
    pick(10);
    await settled();
    choose(host, "new");
    ok(host);
    await landed();
    const step = store().snapshot!.steps.at(-1)!.stepId;
    await act(() => editFeature(step));
    await until(() => store().preview !== null);
    expect(dialog()).toMatchObject({ editing: step, combine: false });
    expect(operation(host).disabled).toBe(true);
    pick(5);
    ok(host);
    await landed();
    expect(bodies()).toEqual(["Block", "Block (2)"]);
  });
});
