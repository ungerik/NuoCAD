// @vitest-environment happy-dom
// File > Open… of a solidcraft design in the app (src/ui/file.ts openFile, src/ui/importReport.ts,
// src/ui/dialogs/ImportReportWindow.tsx): the runtime converts it beside the open design, which stays until the new one is
// there; the new one has no file, so Save cannot write over the .sc; what was left out is shown. The picker is a stand-in
// (setFileIO). The conversion itself is tests/solidcraft-import.test.ts.

import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { strToU8 } from "fflate";
import { ImportReportWindow } from "../src/ui/dialogs/ImportReportWindow";
import { openDesign, openFile, saveDesign, setFileIO, type PickedFile } from "../src/ui/file";
import { reportText, useImportReport } from "../src/ui/importReport";
import { useStore } from "../src/ui/store";
import { connected, mutated } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = import.meta.dirname;
const bracket = () => new Uint8Array(fs.readFileSync(path.resolve(ROOT, "fixtures/solidcraft/bracket.sc")));
const box = (id: number, name: string) => ({ id, type: "box", name: `Box${id}`, corner: [0, 0, 0], length: "10", width: "10", height: "10", operation: "new_body", body_names: [name], suppressed: false });
const withCone = () => strToU8(JSON.stringify({ format: "solidcraft/102", name: "made", params: [], features: [box(1, "A"), { id: 2, type: "cone", name: "Tip", body_names: ["Tip"], operation: "new_body" }] }));

let mounted: { root: Root; el: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) act(() => mounted!.root.unmount()), mounted.el.remove(), (mounted = null);
  setFileIO(null);
  useImportReport.setState({ shown: null });
});

const picks = (file: PickedFile, confirm = true) => {
  const saved: { name: string; handle: unknown }[] = [];
  setFileIO({ pick: async () => file, save: async (name: string, _bytes: Uint8Array, handle: unknown) => (saved.push({ name, handle: handle ?? null }), null), confirm: () => confirm });
  return saved;
};
const bodies = () => useStore.getState().snapshot!.state.bodies.map((b) => b.name);

describe("File > Open… of a solidcraft design", () => {
  it("opens it as a new design without a file, and says how much came over", async () => {
    await connected();
    const handle = { name: "bracket.sc" } as never;
    const saved = picks({ name: "bracket.sc", bytes: bracket(), handle });
    expect(await openDesign()).toBe(true);
    const s = useStore.getState();
    expect(bodies().sort()).toEqual(["Block", "Bracket"]);
    expect(s.doc).toMatchObject({ name: "bracket", handle: null });
    expect(s.status).toMatchObject({ text: expect.stringMatching(/^Opened bracket\.sc, .*7/), error: false });
    expect(useImportReport.getState().shown, "nothing was left out").toBeNull();
    await saveDesign();
    expect(saved, "Save asks for a place of its own").toEqual([{ name: "bracket.nuocad", handle: null }]);
  });

  it("shows what was left out until it is closed", async () => {
    await connected();
    picks({ name: "made.sc", bytes: withCone() });
    expect(await openDesign()).toBe(true);
    expect(bodies()).toEqual(["A"]);
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    mounted = { root, el };
    act(() => root.render(createElement(ImportReportWindow)));
    const window = () => el.querySelector('[role="dialog"]');
    expect(window()?.textContent).toContain("1 of the 2 features of made.sc");
    expect(window()?.textContent).toContain("Tip cone: NuoCAD has no cone yet");
    const { file, report } = useImportReport.getState().shown!;
    expect(reportText(file, report)).toBe("made.sc: 1 of 2 solidcraft features converted (document format 102)\n\nLeft out:\n- Tip (cone): NuoCAD has no cone yet");
    act(() => void dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    expect(window()).toBeNull();
  });

  it("leaves the open design alone when the file is refused", async () => {
    await connected();
    await mutated({ op: "execute", id: "component.create", params: { name: "Mine" } }, "work");
    const before = useStore.getState().snapshot!.state.revision;
    expect(await openFile({ name: "cut.sc", bytes: bracket().subarray(0, 20_000) })).toBe(false);
    const s = useStore.getState();
    expect(s.status).toMatchObject({ text: expect.stringContaining("cut.sc"), error: true });
    expect(s.snapshot!.state.revision).toBe(before);
    expect(s.snapshot!.state.components!.map((c) => c.name)).toEqual(["Mine"]);
  });

  it("asks again when the design was changed while the file was picked", async () => {
    await connected();
    const asked: string[] = [];
    setFileIO({
      pick: async () => (await mutated({ op: "execute", id: "component.create", params: { name: "Mine" } }, "work"), { name: "made.sc", bytes: withCone() }),
      save: async () => null,
      confirm: (what: string) => (asked.push(what), false),
    });
    expect(await openDesign()).toBe(false);
    expect(asked).toHaveLength(1);
    expect(useStore.getState().snapshot!.state.components!.map((c) => c.name)).toEqual(["Mine"]);
  });

  it("writes no design over a solidcraft file picked in the browser's Save dialog", async () => {
    await connected();
    const w = globalThis as { showSaveFilePicker?: unknown };
    let written = 0;
    const pickedAs = (name: string) => (w.showSaveFilePicker = async () => ({ name, createWritable: async () => ({ write: async () => void written++, close: async () => {} }) }));
    try {
      pickedAs("Bracket.SC");
      await saveDesign();
      expect(written).toBe(0);
      expect(useStore.getState().status).toMatchObject({ text: expect.stringContaining("choose another name"), error: true });
      pickedAs("bracket.nuocad");
      await saveDesign();
      expect(written).toBe(1);
    } finally {
      delete w.showSaveFilePicker;
    }
  });

  it("closes the report of the design before when another is opened", async () => {
    await connected();
    expect(await openFile({ name: "made.sc", bytes: withCone() })).toBe(true);
    expect(useImportReport.getState().shown).not.toBeNull();
    expect(await openFile({ name: "plate.nuocad", bytes: new Uint8Array(fs.readFileSync(path.resolve(ROOT, "sessions/plate.nuocad"))) })).toBe(true);
    expect(useImportReport.getState().shown).toBeNull();
  });
});
