// @vitest-environment happy-dom
// The Emboss dialog rendered, as upstream's feature windows take OK (crates/ui-egui/src/op_auto.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223, T-4536): the boolean its preview needs is built ahead, OK lands that build
// rather than running the boolean again, and OK pressed while the build of the current fields is still out waits for it.
// NuoCAD's preview is that build (cadops AHEAD_COMMANDS; tests/emboss.test.ts pins the core). With a body hidden, the
// dialog's call names the shown bodies as its targets (upstream scope_targets; tests/ui-emboss.test.ts pins embossCall).

import type { Kernel, KernelRequest } from "../src/kernel/kernel.js";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { start } from "../src/ui/actions.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";
import { kernel } from "./support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  useStore.setState({ hiddenBodies: new Set() });
  vi.restoreAllMocks();
});

/** Block 40 × 30 × 10, Other 10 × 10 × 10 beside it, and a 10 × 10 logo in a sketch on the block's top; the Emboss
 *  dialog open on the logo and rendered. `booleans`: the kernel's booleans from here on, by the request that ran them
 *  ("mutate" is OK's). */
async function open(): Promise<{ host: HTMLElement; booleans: Record<string, number> }> {
  const rt = await connected();
  useStore.setState({ hiddenBodies: new Set() });
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "Other's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [60, 0], p1: [70, 10] } }, "its outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: 10, name: "Other", operation: "new" } }, "Other");
  await mutated({ op: "sketch.create", params: { plane: { face: { step: block, role: "top" } } } }, "the logo's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [15, 15] } }, "the logo");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await act(() => start("solid.emboss"));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(DialogDock)));
  const booleans: Record<string, number> = {};
  let running = "";
  const handle = rt.handle.bind(rt);
  rt.handle = (req) => {
    running = (req as { kind: string }).kind;
    try {
      return handle(req);
    } finally {
      running = "";
    }
  };
  const real = kernel.run.bind(kernel);
  vi.spyOn(kernel, "run").mockImplementation(((request: KernelRequest) => {
    if (request.op === "boolean") booleans[running] = (booleans[running] ?? 0) + 1;
    return real(request);
  }) as Kernel["run"]);
  return { host, booleans };
}

/** Lets the in-process runtime answer until `done` holds (or a second passes). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise<void>((r) => setTimeout(r, 5)));
  expect(done()).toBe(true);
}

const okButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>("button.ok")!;
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3;

describe("Emboss OK", () => {
  // Value: protects=T-4536: OK after the preview of the same fields lands the preview's build (its step id) and the kernel
  // runs no boolean for OK; fails_when=OK builds the emboss again, or lands under another step than the preview showed;
  // why_new=new port; seam=Dialogs.tsx EmbossDialog and useApply over the runtime's preview and mutate, cadops mintStep;
  // no_claim=the worker thread (the in-process runtime answers on a later tick, as a worker would).
  it("lands the build its preview made", async () => {
    const { host, booleans } = await open();
    await until(() => useStore.getState().preview !== null);
    expect(booleans["preview"]).toBe(1);
    const seen = useStore.getState().preview!.snapshot.result.feature;
    act(() => okButton(host).click());
    await until(() => useStore.getState().dialog === null && !useStore.getState().busy);
    expect(booleans["mutate"]).toBeUndefined();
    // The closing dialog asks no preview at the new revision: that would build the emboss again on top of itself.
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    expect(booleans["preview"]).toBe(1);
    expect(useStore.getState().snapshot!.steps.at(-1)).toMatchObject({ stepId: seen, command: "solid.emboss" });
    expect(volume("Block")).toBeCloseTo(12000 + 100, 6);
  });

  // Value: protects=upstream hold_ok (ok_waiting): OK pressed straight after a field changes waits for the build of the
  // new fields, then lands it without building again; and with Other hidden the rendered dialog's call names the shown
  // Block as its target (scope_targets); fails_when=OK lands what an older preview showed, is lost, builds again, or a
  // hidden body is named; why_new=new port; seam=Dialogs.tsx useApply waiting, EmbossDialog's shownScope;
  // no_claim=QUIET_MS and stopping a stale build (not ported, TODOS.md).
  it("waits for the build of the current fields when OK comes first", async () => {
    const { host, booleans } = await open();
    act(() => useStore.getState().toggleBody("Other"));
    await until(() => useStore.getState().preview !== null);
    act(() => useStore.getState().patchDialog({ depth: "3" }));
    act(() => okButton(host).click());
    expect(okButton(host).classList.contains("waiting")).toBe(true);
    const revision = useStore.getState().snapshot!.state.revision;
    expect(useStore.getState().dialog).not.toBeNull();
    // The preview of depth 3 comes in, and OK applies then.
    await until(() => useStore.getState().dialog === null && !useStore.getState().busy);
    expect(useStore.getState().snapshot!.state.revision).toBeGreaterThan(revision);
    const step = useStore.getState().snapshot!.steps.at(-1)!;
    expect(step).toMatchObject({ command: "solid.emboss", params: { depth: 3, targets: ["Block"] } });
    expect(booleans["mutate"]).toBeUndefined();
    expect(volume("Block")).toBeCloseTo(12000 + 300, 6);
    expect(volume("Other")).toBeCloseTo(1000, 6);
  });
});
