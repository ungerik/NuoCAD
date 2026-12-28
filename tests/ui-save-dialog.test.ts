// @vitest-environment happy-dom
// The Save dialog in a page (src/ui/dialogs/SaveDialog.tsx): what it offers after a save ran into another design.

import { act, createElement, forwardRef, useImperativeHandle } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { opfsLocator, StorageError, StorageRegistry, type SaveOptions, type StorageBackend } from "../src/storage/index.js";

/** What the picture of a preview does; how long each waited for images. */
let picture: () => Uint8Array | null = () => null;
const waits: (number | undefined)[] = [];
vi.mock("../src/ui/viewport/PreviewViewport", () => ({
  PreviewViewport: forwardRef((_props: object, ref) => {
    useImperativeHandle(ref, () => ({ capturePng: async (_w: number, _h: number, ms?: number) => (waits.push(ms), picture()), getCamera: () => null, fitView: () => undefined }));
    return null;
  }),
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const { SaveDialog } = await import("../src/ui/dialogs/SaveDialog.js");
const { OPFS_BACKEND_ID, setStorageRegistry, useStorageUI } = await import("../src/ui/storage.js");
const { useStore } = await import("../src/ui/store.js");

let root: Root;
let hangs = false;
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
  waits.splice(0);
  picture = () => null;
  hangs = false;
  const registry = new StorageRegistry();
  registry.register({
    id: OPFS_BACKEND_ID,
    label: "Browser",
    capabilities: {},
    save: async (loc: { displayPath: string }, _p: unknown, o?: SaveOptions) => {
      saves.push({ path: loc.displayPath, force: o?.force === true });
      if (hangs) await new Promise(() => undefined);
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

describe("Design name", () => {
  it("moves the path made from it along, but none the user typed", async () => {
    const paths = () => [...document.querySelectorAll<HTMLInputElement>(".save-modal input")].map((i) => i.value);
    await click("Dropbox");
    await typeName("bracket", "bracket two");
    expect(paths()).toContain("/bracket two.nuocad");
    await typeName("/bracket two.nuocad", "/parts/mine.nuocad");
    await typeName("bracket two", "bracket three");
    expect(paths()).toContain("/parts/mine.nuocad");
  });
});

describe("Reload Latest", () => {
  it("is offered only where the design is from, and asks before unsaved changes go", async () => {
    await click("Save");
    expect(button("Reload Latest")).toBeNull(); // another design's place
    await act(async () => useStorageUI.getState().setCurrentSaved({ locator: opfsLocator("bracket", "directory"), revisionToken: "1" }));
    await act(async () => useStore.getState().setDoc({ ...useStore.getState().doc, changed: true }));
    await click("Save");
    const asked = vi.fn(() => false);
    vi.stubGlobal("confirm", asked);
    await click("Reload Latest");
    expect(asked).toHaveBeenCalledOnce();
    expect(document.querySelector(".save-modal")).not.toBeNull();
    expect(useStore.getState().doc.changed).toBe(true);
  });
});

describe("a design opened by another client while the picture is taken", () => {
  it("is not written to the place chosen for the one before, nor given its screenshot", async () => {
    picture = () => (useStore.setState({ designs: useStore.getState().designs + 1 }), new Uint8Array(1));
    await click("Save");
    expect(saves).toEqual([]);
    expect(document.querySelector(".storage-error")!.textContent).toContain("another design was opened meanwhile, so nothing was written");
    const shot = [...document.querySelectorAll<HTMLButtonElement>(".save-modal button")].find((b) => /screenshot/i.test(b.textContent ?? ""))!;
    await act(async () => (shot.click(), await new Promise((r) => setTimeout(r, 20))));
    expect(document.querySelector(".storage-error")!.textContent).toContain("so no picture was taken");
    // A Save's file picker cannot wait for images; a screenshot can.
    expect(waits).toEqual([undefined, 5000]);
  });
});

describe("a save that doesn't end", () => {
  it("is cancelled by Cancel, which leaves the dialog open, and then closes it", async () => {
    hangs = true;
    await click("Save");
    expect(button("Saving…")).not.toBeNull();
    await click("Cancel");
    expect(document.querySelector(".storage-error")!.textContent).toContain("cancelled");
    expect(button("Save")).not.toBeNull();
    await click("Cancel");
    expect(document.querySelector(".save-modal")).toBeNull();
  });
});
