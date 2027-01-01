// @vitest-environment happy-dom
// The Compare Designs dialog (src/ui/compareDesigns.ts, src/ui/dialogs/CompareDesignsDialog.tsx) over
// inspect.compare_designs, through the app's store over an in-process runtime.

import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { newProject, writeProject } from "../src/project/container.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { BY_ID, COMMAND_HELP, panelCommands } from "../src/ui/commands.js";
import { compareDesignsParams, designGroups, designsOverlay, historyOptions, newCompareDesignsDialog, pickDesign, runCompareDesigns } from "../src/ui/compareDesigns.js";
import { CompareDesignsDialog } from "../src/ui/dialogs/CompareDesignsDialog.js";
import { setFileIO, type FileIO } from "../src/ui/file.js";
import { useStore, type CompareDesignsState } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const box = (name: string, height: number, x = 0) => mutated({ op: "execute", id: "solid.box", params: { corner: [x, 0, 0], length: 10, width: 10, height, name } }, name);
const revision = () => useStore.getState().snapshot!.state.revision;
const saved = (at: number) => useStore.getState().setDoc({ name: "Part", savedRevision: at, project: null, handle: null });
const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("compareDesigns");
  return d as CompareDesignsState;
};
const ran = async (d: CompareDesignsState) => {
  const r = await runCompareDesigns(d);
  if ("error" in r) throw new Error(r.error);
  return r;
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

/** The open dialog on the page, following the store. */
async function mounted(strict = false): Promise<HTMLElement> {
  const Open = () => {
    const d = useStore((s) => s.dialog);
    return d?.kind === "compareDesigns" ? createElement(CompareDesignsDialog, { d }) : null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(strict ? createElement(StrictMode, null, createElement(Open)) : createElement(Open)));
  return host;
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
/** Waits until `done`, letting React follow. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(done()).toBe(true);
};

describe("Compare Designs dialog", () => {
  it("sits in SOLID › INSPECT after Compare Bodies, with help", () => {
    expect(BY_ID.get("inspect.compare_designs")).toMatchObject({ label: "Compare Designs", tab: "SOLID", panel: "INSPECT", icon: "compare_designs" });
    const ids = panelCommands("SOLID", "INSPECT").map((c) => c.id);
    expect(ids.indexOf("inspect.compare_designs")).toBe(ids.indexOf("inspect.compare") + 1);
    expect(COMMAND_HELP["inspect.compare_designs"]).toContain("added, removed or changed");
  });

  it("opens on what changed since the last save, and refuses one design with itself", async () => {
    await connected();
    await box("A", 10);
    saved(revision());
    expect(newCompareDesignsDialog({ savedRevision: revision() }, revision()).a).toEqual({ from: "revision", revision: revision() - 1 });
    await box("B", 10, 50);
    expect(disabledReason("inspect.compare_designs")).toBeNull();
    await start("inspect.compare_designs");
    expect(dialog()).toMatchObject({ a: { from: "saved" }, b: { from: "now" }, tolerance: "0.01" });
    const at = useStore.getState().doc.savedRevision;
    expect(compareDesignsParams(dialog(), at)).toEqual({ a: { revision: at }, b: {}, tolerance: 0.01, evidence: true });
    expect(compareDesignsParams({ ...dialog(), a: { from: "now" } }, at)).toContain("the same design");
    expect(compareDesignsParams({ ...dialog(), tolerance: "0" }, at)).toContain("0.001 to 10 mm");
  });

  it("lists what became of each body and draws what differs, one body alone when picked", async () => {
    await connected();
    const a = await box("A", 10);
    await box("B", 10, 50);
    const before = revision();
    await mutated({ op: "amend", stepId: a.feature!, params: { height: 12, name: "Base" } }, "taller");
    await box("C", 5, 100);
    const { result, revision: at } = await ran({ kind: "compareDesigns", a: { from: "revision", revision: before }, b: { from: "now" }, tolerance: "0.01", body: null });
    expect(designGroups(result).map((g) => [g.label, g.severity, g.rows.map((r) => `${r.label}: ${r.value}`)])).toEqual([
      ["Added", "success", ["C: 500 mm³"]],
      ["Changed", "normal", ["A → Base: 1000 mm³ → 1200 mm³"]],
      ["Steps added", "normal", ["Box C: "]],
      ["Steps changed", "normal", ["Box Base: 2 values"]],
    ]);
    const changed = designGroups(result)[1]!.rows[0]!;
    expect(changed.help).toContain("surfaces up to 2 mm apart");
    expect(at).toBe(revision());
    const all = designsOverlay(result, at, null);
    expect(all.meshes.map((m) => m.tone).sort()).toEqual(["error", "success", "success"]);
    expect(designsOverlay(result, at, "added C").meshes).toHaveLength(1);
    expect(designsOverlay(result, at, changed.body!).meshes.map((m) => m.tone)).toEqual(["error", "success"]);
    const options = historyOptions(await useStore.getState().history());
    expect(options[0]![1]).toBe(`${revision()} · Box: C`);
    expect(options[1]![1]).toBe(`${revision() - 1} · Edit Box: taller`);
    expect(options.at(-1)![0]).toBe("0");
    const of = { at: "", operationId: "x", onPath: true }, moves = historyOptions([{ ...of, index: 0, revision: 1, kind: "head", to: -1, intent: "undone" }, { ...of, index: 1, revision: 2, kind: "head", to: 0, from: 1, intent: "as saved" }]).map(([, text]) => text);
    expect(moves.slice(0, 2)).toEqual([expect.stringMatching(/^2 · (?!Undo or redo).+: as saved$/), "1 · Undo or redo: undone"]);
  });

  it("shows a removed body and an added one of the same name apart", async () => {
    await connected();
    await box("Plate", 10);
    const boss = await box("Boss", 12, 5);
    const before = revision();
    await mutated({ op: "execute", id: "solid.combine", params: { target: "Plate", tools: ["Boss"], operation: "join" } }, "one part");
    await mutated({ op: "amend", stepId: boss.feature!, params: { name: "Old" } }, "rename");
    await box("Boss", 5, 50);
    const { result, revision: at } = await ran({ kind: "compareDesigns", a: { from: "revision", revision: before }, b: { from: "now" }, tolerance: "0.01", body: null });
    const [added, removed] = designGroups(result).slice(0, 2).map((g) => g.rows[0]!);
    expect([added!.label, removed!.label]).toEqual(["Boss", "Boss"]);
    expect(designsOverlay(result, at, added!.body!).meshes.map((m) => m.tone)).toEqual(["success"]);
    expect(designsOverlay(result, at, removed!.body!).meshes.map((m) => m.tone)).toEqual(["error"]);
  });

  it("takes a choice in React's strict mode, which the app's page runs in", async () => {
    await connected();
    await box("A", 10);
    await start("inspect.compare_designs");
    const host = await mounted(true);
    const second = host.querySelector<HTMLSelectElement>('select[aria-label="Second"]')!;
    await act(async () => {
      second.value = "revision";
      second.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(dialog().b.from).toBe("revision");
  });

  it("shows no answer to what is no longer asked, and says why it cannot compute", async () => {
    await connected();
    await box("A", 10);
    await start("inspect.compare_designs");
    act(() => useStore.getState().patchDialog({ a: { from: "revision", revision: 0 } }));
    const host = await mounted();
    const compute = () => [...host.querySelectorAll("button")].find((b) => /^(Compute|Comparing)/.test(b.textContent!))!;
    // The tolerance changes while the comparison runs.
    act(() => compute().click());
    expect(compute().disabled).toBe(true);
    act(() => useStore.getState().patchDialog({ tolerance: "0.5" }));
    await until(() => !compute().disabled);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(useStore.getState().overlay).toBeNull();
    await act(async () => compute().click());
    await until(() => host.querySelector('[role="status"]') !== null);
    expect(host.querySelector('[role="status"]')!.textContent).toContain("1 added");
    act(() => useStore.getState().patchDialog({ tolerance: "0" }));
    await act(async () => compute().click());
    await until(() => useStore.getState().dialogError !== null);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(compute().disabled).toBe(false);
  });

  it("lets a picked file go when another choice replaces it, or when it comes after the dialog closed", async () => {
    await connected();
    await box("A", 10);
    const log = await useStore.getState().fetchLog();
    if (!log.ok) throw new Error(log.error.what);
    const bytes = writeProject(newProject(log.log));
    const held = async (asset: string) => (await useStore.getState().read("inspect.compare_designs", { a: { file: asset } })).ok;
    let answer: (() => void) | null = null;
    setFileIO({ pick: async () => ({ name: "sent.nuocad", bytes, handle: null }) } as unknown as FileIO);
    const added: string[] = [], { addAsset } = useStore.getState();
    useStore.setState({ addAsset: async (...a: Parameters<typeof addAsset>) => {
      const r = await addAsset(...a);
      if (r.ok) added.push(r.value.asset);
      return r;
    } });
    try {
      await start("inspect.compare_designs");
      const host = await mounted();
      const choose = async (from: string) => act(async () => {
        const first = host.querySelector<HTMLSelectElement>('select[aria-label="First"]')!;
        first.value = from;
        first.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await choose("file");
      await until(() => dialog().a.from === "file");
      const asset = added[0]!;
      expect(await held(asset)).toBe(true);
      await choose("now");
      expect(dialog().a).toEqual({ from: "now" });
      await until(() => true);
      expect(await held(asset)).toBe(false);
      // The picker is still open as the dialog closes.
      const opened = new Promise<void>((r) => (answer = r));
      setFileIO({ pick: async () => (await opened, { name: "sent.nuocad", bytes, handle: null }) } as unknown as FileIO);
      await choose("file");
      act(() => root!.unmount());
      root = null;
      answer!();
      for (let k = 0; k < 100 && added.length < 2; k++) await new Promise((r) => setTimeout(r, 20));
      expect(added).toHaveLength(2);
      await new Promise((r) => setTimeout(r, 50));
      expect(await held(added[1]!)).toBe(false);
    } finally {
      useStore.setState({ addAsset });
      setFileIO(null);
    }
  });

  it("compares with a picked file, and lets it go when it closes", async () => {
    await connected();
    await box("A", 10);
    const log = await useStore.getState().fetchLog();
    if (!log.ok) throw new Error(log.error.what);
    const bytes = writeProject(newProject(log.log));
    await box("B", 10, 50);
    let given: Uint8Array = bytes;
    setFileIO({ pick: async () => ({ name: "sent.nuocad", bytes: given, handle: null }) } as unknown as FileIO);
    try {
      await start("inspect.compare_designs");
      const host = await mounted();
      const first = host.querySelector<HTMLSelectElement>('select[aria-label="First"]')!;
      const choose = async (from: string) => act(async () => {
        first.value = from;
        first.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await choose("file");
      await until(() => dialog().a.from === "file");
      const asset = (dialog().a as { asset: string }).asset;
      await act(async () => button(host, "Compute").click());
      await until(() => host.querySelector('[role="status"]') !== null);
      expect(host.querySelector('[role="status"]')!.textContent).toBe("1 added; 1 unchanged (tolerance 0.0100 mm)");
      expect(useStore.getState().overlay!.meshes).toHaveLength(1);
      await act(async () => button(host, "B").click());
      expect(dialog().body).toBe("added B");
      // A file that is no design is said, and the one chosen stays.
      given = new TextEncoder().encode("ISO-10303-21;\n");
      await act(async () => button(host, "Another file").click());
      await until(() => useStore.getState().dialogError !== null);
      expect(useStore.getState().dialogError).toContain("sent.nuocad");
      expect(dialog().a).toMatchObject({ from: "file", asset });
      // A dialog opened while the picker was open gets no message of the file.
      let answer!: () => void;
      const opened = new Promise<void>((r) => (answer = r));
      setFileIO({ pick: async () => (await opened, { name: "sent.nuocad", bytes: given, handle: null }) } as unknown as FileIO);
      act(() => useStore.getState().setDialogError(null));
      const picking = pickDesign(), d = dialog();
      act(() => useStore.getState().openDialog({ ...d }));
      answer();
      await act(async () => void (await picking));
      expect(useStore.getState().dialogError).toBeNull();
      // An edit takes the result back.
      await act(async () => void (await box("C", 10, 100)));
      expect(host.querySelector('[role="status"]')).toBeNull();
      expect(useStore.getState().overlay).toBeNull();
      act(() => root!.unmount());
      root = null;
      await until(() => true);
      const left = await useStore.getState().read("inspect.compare_designs", { a: { file: asset } });
      expect(left.ok).toBe(false);
    } finally {
      setFileIO(null);
    }
  });
});
