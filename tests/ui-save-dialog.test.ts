// @vitest-environment happy-dom
// The Save dialog in a page (src/ui/dialogs/SaveDialog.tsx): what it offers after a save ran into another design.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageError, StorageRegistry, type SaveOptions, type StorageBackend } from "../src/storage/index.js";

vi.mock("../src/ui/viewport/PreviewViewport", () => ({ PreviewViewport: () => null }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const { SaveDialog } = await import("../src/ui/dialogs/SaveDialog.js");
const { OPFS_BACKEND_ID, setStorageRegistry, useStorageUI } = await import("../src/ui/storage.js");
const { useStore } = await import("../src/ui/store.js");

let root: Root;
const saves: { readonly path: string; readonly force: boolean }[] = [];

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".save-modal button")].find((b) => b.textContent === text) ?? null;
const click = (text: string) => act(async () => (button(text)!.click(), await new Promise((r) => setTimeout(r, 20))));
const typeName = (from: string, to: string) => act(async () => {
  const input = [...document.querySelectorAll<HTMLInputElement>(".save-modal input")].find((i) => i.value === from)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, to);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(async () => {
  saves.splice(0);
  const registry = new StorageRegistry();
  registry.register({
    id: OPFS_BACKEND_ID,
    label: "Browser",
    capabilities: {},
    save: async (loc: { displayPath: string }, _p: unknown, o?: SaveOptions) => {
      saves.push({ path: loc.displayPath, force: o?.force === true });
      throw new StorageError("Conflict", `There is already a design at ${loc.displayPath}`);
    },
  } as unknown as StorageBackend, { isDefault: true });
  setStorageRegistry(registry);
  useStore.setState({ fetchLog: async () => ({ ok: true, log: "", assets: {}, revision: 0 }) as never });
  useStore.getState().setDoc({ ...useStore.getState().doc, name: "bracket" });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(createElement(SaveDialog)));
  await act(async () => useStorageUI.getState().openSaveDialog(OPFS_BACKEND_ID));
});
afterEach(async () => {
  await act(async () => (useStorageUI.getState().closeStorageDialog(), root.unmount()));
  setStorageRegistry(null);
});

describe("Force Overwrite", () => {
  it("is offered for the place the save ran into another design, and for no other", async () => {
    expect(button("Force Overwrite")).toBeNull();
    await click("Save");
    expect(button("Force Overwrite")).not.toBeNull();
    await typeName("bracket", "bracket two");
    expect(button("Force Overwrite")).toBeNull();
    await click("Save");
    expect(button("Force Overwrite")).not.toBeNull();
    await click("Force Overwrite");
    expect(saves.map((s) => s.force)).toEqual([false, false, true]);
    expect(saves[1]!.path).toContain("bracket two");
    expect(saves[2]!.path).toBe(saves[1]!.path);
  });
});
