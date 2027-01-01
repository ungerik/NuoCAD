// @vitest-environment happy-dom
// File › Export STEP… in the app (src/ui/stepFile.ts exportStep): the file it made and could not save yet (the picker
// refused for want of a recent click) is kept for the next Export STEP of the same design only, never handed to a
// design opened since.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { openFile, setFileIO } from "../src/ui/file";
import { exportStep } from "../src/ui/stepFile";
import { start } from "../src/ui/actions";
import type { SaveMeshState } from "../src/ui/meshExport";
import { DEFAULT_PREFS, prefs, restorePrefs } from "../src/ui/prefs";
import { AppBar } from "../src/ui/shell/AppBar";
import { useStore } from "../src/ui/store";
import { kernel } from "./support";
import { connected, mutated } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  setFileIO(null);
  restorePrefs(DEFAULT_PREFS, new Set());
});

/** The log of a design of one body, Block, 40 × 30 × `height`. */
async function blockLog(height: number): Promise<Uint8Array> {
  const rt = await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: height, name: "Block" } }, "Block");
  const log = rt.handle({ kind: "log" });
  if (log.kind !== "log") throw new Error(log.kind);
  return new TextEncoder().encode(log.log);
}

describe("File › Export STEP…", () => {
  // Value: protects=the STEP file made for one design is saved for that design only: a copy of the file changed
  // elsewhere, opened under the same name, has the same step ids, revision and bodies, and still gets a file of its own;
  // fails_when=the cache is keyed on the design's revision, step ids, bodies and name alone, and the second design
  // saves the first one's file; why_new=the 2026-12-20 outside review; seam=exportStep's kept file over openFile;
  // no_claim=what the picker shows.
  it("makes the file again for a design opened since the last one was kept", async () => {
    const low = await blockLog(10);
    const lowText = new TextDecoder().decode(low);
    expect(lowText).toContain('"distance":10');
    const high = new TextEncoder().encode(lowText.replace('"distance":10', '"distance":25'));
    let saved: Uint8Array | null = null;
    let refuse = true;
    setFileIO({
      pick: async () => null,
      save: async (name, bytes) => {
        if (refuse) throw Object.assign(new Error("no recent click"), { name: "NotAllowedError" });
        saved = bytes;
        return { name, handle: null };
      },
      confirm: () => true,
    });
    await connected();
    expect(await openFile({ name: "part.jsonl", bytes: low })).toBe(true);
    await exportStep();
    expect(saved).toBeNull();
    expect(await openFile({ name: "part.jsonl", bytes: high })).toBe(true);
    refuse = false;
    await exportStep();
    expect(saved).not.toBeNull();
    const [shape] = kernel.take({ op: "readStep", file: saved!, up: "z", frame: "file" }).shapes;
    expect(Math.round(kernel.take({ op: "measure", body: shape!.body }).volume_mm3!)).toBe(40 * 30 * 25);
  });

  // Value: protects=upstream file_menu_exports_only_the_visible_bodies_while_ticked (toolbar.rs at 0b976da3, #34582): off
  // by default, a tick that leaves the menu open and stays as last ticked; ticked, STEP leaves hidden bodies out, picked
  // ones too, the status line says so, and Save as mesh starts with the shown bodies; fails_when=a hidden body is
  // written while the tick is on, or left out while it is off; why_new=solidcraft port at 0b976da3; seam=the rendered
  // File menu, exportStep and start over an in-process runtime.
  it("writes only the visible bodies while Visible bodies only is ticked", async () => {
    await connected();
    for (const [name, x] of [["Shown", 0], ["Hidden", 10]] as const) await mutated({ op: "execute", id: "solid.box", params: { name, length: 2, width: 3, height: 4, corner: [x, 0, 0] } }, name);
    useStore.getState().toggleBody("Hidden");
    expect([...useStore.getState().hiddenBodies]).toEqual(["Hidden"]);
    let bytes = new Uint8Array();
    setFileIO({ pick: async () => null, save: async (name, b) => ((bytes = new Uint8Array(b)), { name, handle: null }), confirm: () => true });
    const exported = async () => {
      bytes = new Uint8Array();
      await exportStep();
      return [new TextDecoder().decode(bytes).match(/MANIFOLD_SOLID_BREP\(/gu)?.length ?? 0, useStore.getState().status?.text.includes("(visible bodies only)")];
    };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(createElement(AppBar)));
    act(() => host.querySelector<HTMLButtonElement>("button.file")!.click());
    const tick = () => [...document.querySelectorAll<HTMLElement>("[role=menuitemcheckbox]")].find((x) => x.textContent!.includes("Visible bodies only"))!;
    const click = () => act(() => tick().click());
    expect(tick().getAttribute("aria-checked")).toBe("false");
    expect(await exported()).toEqual([2, false]);
    click();
    expect([tick().getAttribute("aria-checked"), prefs().export_visible_only]).toEqual(["true", true]);
    expect(await exported()).toEqual([1, true]);
    await start("file.save_mesh");
    expect((useStore.getState().dialog as SaveMeshState).bodies).toBe("visible");
    useStore.getState().openDialog(null);
    // A hidden body picked in the browser is left out too, and an export of nothing says why.
    useStore.getState().select({ kind: "body", body: "Hidden" });
    expect(await exported()).toEqual([0, false]);
    expect(useStore.getState().status?.text).toContain("every body to export is hidden");
    await start("file.save_mesh");
    expect((useStore.getState().dialog as SaveMeshState).bodies).toBe("visible");
    useStore.getState().openDialog(null);
    click();
    expect(await exported()).toEqual([1, false]);
    useStore.getState().select(null);
    expect(await exported()).toEqual([2, false]);
    act(() => root.unmount());
  });
});
