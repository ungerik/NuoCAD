// @vitest-environment happy-dom
// Autosave and recovery (src/ui/autosave.ts): unsaved changes are kept beside the design's file, the copy goes with a
// Save or another design, and what a page that is gone left is offered, recovered and discarded, by the person and by an
// agent. The browser's IndexedDB is a stand-in that stores as it does (structured clones, all of a write or nothing).

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assetName, newProject } from "../src/project/container";
import { writeFolder } from "../src/storage/folder";
import { nuocadTools } from "../src/mcp/tools";
import { ago, copyWritten, offerRecovery, recoverDesign, startAutosave, useRecovery } from "../src/ui/autosave";
import { CadRuntime } from "../src/runtime/runtime";
import { appRecoveryHandlers } from "../src/ui/agent/recovery";
import { RecoveryWindow } from "../src/ui/dialogs/RecoveryWindow";
import { newDesign, saveCommand, saveDesign, setFileIO, type FileIO } from "../src/ui/file";
import type { CopyStore, KeptCopy, KeptDesign } from "../src/ui/keptCopies";
import { pruneLinkHandles, setLinkHandles, TAB } from "../src/ui/linkHandles";
import { configurePrefsStorage, setPref } from "../src/ui/prefs";
import { useStorageUI, type FolderPlace } from "../src/ui/storage";
import { openRevision, unsaved, useStore } from "../src/ui/store";
import { memoryFolder } from "./folder-support";
import { connected, mutated } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The store, with what each write put in and the pages that live. */
class Copies implements CopyStore {
  readonly copies = new Map<string, KeptCopy>();
  readonly designs = new Map<string, { manifest: KeptDesign["manifest"]; log: string; files: Map<string, Uint8Array> }>();
  readonly live = new Set([TAB]);
  readonly puts: string[][] = [];
  full = false;
  /** Runs before a write lands. */
  writing: (() => Promise<unknown> | void) | null = null;
  /** Copies can't be deleted. */
  stuck = false;
  async list() {
    return [...this.copies.values()];
  }
  async read(id: string) {
    const design = this.designs.get(id), copy = this.copies.get(id);
    return design && copy ? { ...design, copy } : null;
  }
  async write(copy: KeptCopy, design: Pick<KeptDesign, "manifest" | "log">, put: ReadonlyMap<string, Uint8Array>, drop: readonly string[]) {
    if (this.full) throw new Error("the disk is full");
    const { writing } = this;
    this.writing = null;
    await writing?.();
    const files = new Map(this.designs.get(copy.id)?.files);
    for (const [n, b] of put) files.set(n, structuredClone(b));
    for (const n of drop) files.delete(n);
    this.puts.push([...put.keys()]);
    const kept = structuredClone(copy);
    this.copies.set(copy.id, kept);
    this.designs.set(copy.id, { ...structuredClone(design), files });
  }
  async remove(id: string) {
    if (this.stuck) throw new Error("the database is busy");
    this.copies.delete(id);
    this.designs.delete(id);
  }
  async livePages() {
    return this.live;
  }
  /** The page crashes: its copies are those of a page that is gone. */
  crash(): void {
    for (const [id, c] of [...this.copies]) this.copies.set(id, { ...c, page: "gone" });
  }
}

let kept: Copies;
let stop: () => void;
let agrees = true;
const questions: string[] = [];
const io: FileIO = {
  pick: async () => null,
  save: async (name) => ({ name, handle: null }),
  confirm: (text) => (questions.push(text), agrees),
};
const state = () => useStore.getState();
const box = () => mutated({ op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 10 } }, "a box");

beforeEach(async () => {
  configurePrefsStorage({ storage: null });
  setPref("keep_unsaved_in_browser", true);
  setFileIO(io);
  agrees = true;
  questions.length = 0;
  await connected();
  state().setDoc({ name: "Untitled", savedRevision: 0, project: null, handle: null });
  kept = new Copies();
  stop = startAutosave(kept);
});
afterEach(() => {
  stop();
  setFileIO(null);
  setLinkHandles(null);
  vi.useRealTimers();
});

/** The page crashed with a box unsaved, and a new one started. */
async function afterCrash(doc: Partial<ReturnType<typeof state>["doc"]> = {}): Promise<KeptCopy> {
  await box();
  state().setDoc({ ...state().doc, name: "Bracket", ...doc });
  await copyWritten();
  stop();
  kept.crash();
  await connected();
  state().setDoc({ name: "Untitled", savedRevision: 0, project: null, handle: null });
  stop = startAutosave(kept);
  await offerRecovery();
  return useRecovery.getState().copies[0]!;
}

describe("the copy", () => {
  it("is written by itself soon after a change, and a design with nothing unsaved has none", async () => {
    await copyWritten();
    expect(kept.copies.size).toBe(0);
    await box();
    expect(kept.copies.size, "not at every change").toBe(0);
    await vi.waitFor(() => expect(kept.copies.size).toBe(1), 3000);
    const [c] = kept.copies.values();
    expect(c).toMatchObject({ page: TAB, name: "Untitled", place: null, revision: openRevision(state()), savedRevision: 0 });
    expect(kept.designs.get(c!.id)!.log).toContain("solid.box");
  });

  it("follows the design in place, writing only the files that changed", async () => {
    const asset = `assets/${"a".repeat(64)}.png`;
    const files = new Map([[asset, new Uint8Array([1])], ["audio.jsonl", new Uint8Array([2])], ["old.txt", new Uint8Array([3])]]);
    await box();
    state().setDoc({ ...state().doc, project: { ...newProject(""), files } });
    await copyWritten();
    await box();
    const next = new Map([[asset, new Uint8Array([1])], ["audio.jsonl", new Uint8Array([4])]]);
    state().setDoc({ ...state().doc, project: { ...newProject(""), files: next }, changed: true });
    await copyWritten();
    expect(kept.puts).toEqual([[asset, "audio.jsonl", "old.txt"], ["audio.jsonl"]]);
    expect(kept.copies.size).toBe(1);
    const [d] = kept.designs.values();
    expect([...d!.files]).toEqual([[asset, new Uint8Array([1])], ["audio.jsonl", new Uint8Array([4])]]);
  });

  it("goes with a Save, with another design, and with the setting off", async () => {
    await box();
    await copyWritten();
    expect(kept.copies.size).toBe(1);
    expect(await saveDesign()).toBe(true);
    await copyWritten();
    expect(kept.copies.size, "saved").toBe(0);
    await box();
    await copyWritten();
    expect(kept.copies.size).toBe(1);
    expect(await newDesign()).toBe(true);
    await copyWritten();
    expect(kept.copies.size, "given up").toBe(0);
    await box();
    await copyWritten();
    setPref("keep_unsaved_in_browser", false);
    await copyWritten();
    expect(kept.copies.size, "off").toBe(0);
  });

  it("goes too when the design is saved while its first copy is being written", async () => {
    await box();
    kept.writing = () => saveDesign();
    await copyWritten();
    expect(unsaved(state())).toBe(false);
    await vi.waitFor(() => expect(kept.copies.size).toBe(0), 3000);
  });

  it("is written whole again when the browser dropped it", async () => {
    const asset = `assets/${"a".repeat(64)}.png`;
    await box();
    state().setDoc({ ...state().doc, project: { ...newProject(""), files: new Map([[asset, new Uint8Array([1])]]) } });
    await copyWritten();
    kept.copies.clear();
    kept.designs.clear();
    await box();
    await copyWritten();
    expect([...kept.designs.values()].map((d) => [...d.files.keys()])).toEqual([[asset]]);
  });

  it("says once that it could not be written, and is written when it can be", async () => {
    kept.full = true;
    await box();
    await copyWritten();
    expect(state().status).toMatchObject({ error: true, text: expect.stringContaining("the disk is full") });
    state().say("something else");
    await copyWritten();
    expect(state().status?.text).toBe("something else");
    kept.full = false;
    await copyWritten();
    expect(kept.copies.size).toBe(1);
  });

  it("waits before it tries again where the browser's storage stopped working", async () => {
    await box();
    await copyWritten();
    let asked = 0;
    kept.list = async () => (asked++, Promise.reject(new Error("the connection is lost")));
    await box();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await copyWritten();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toBe(1);
    expect(state().status?.text).toContain("Save the design to keep them");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toBe(2);
  });

  it("keeps the design without a file handle that can't be stored", async () => {
    await box();
    state().setDoc({ ...state().doc, handle: { name: "part.nuocad", getFile: () => undefined } });
    await copyWritten();
    expect([...kept.copies.values()]).toMatchObject([{ place: null }]);
  });

  it("does not hold up a person's change or count as one", async () => {
    await box();
    const writing = copyWritten();
    expect(state().busy).toBe(false);
    await writing;
  });
});

describe("recovering", () => {
  it("offers what a page that is gone left, not an open tab's, and opens it unsaved", async () => {
    const c = await afterCrash({ changed: true });
    expect(useRecovery.getState().open).toBe(true);
    const r = await recoverDesign(c.id);
    expect(r).toEqual({ name: "Bracket", revision: c.revision, warnings: [] });
    expect(state().snapshot!.bodies).toHaveLength(1);
    expect(state().doc.name).toBe("Bracket");
    expect(unsaved(state())).toBe(true);
    expect([...kept.copies.values()].map((x) => [x.page, x.name]), "a copy of this page's in place of the old one").toEqual([[TAB, "Bracket"]]);
    await offerRecovery();
    expect(useRecovery.getState().copies, "this page's own is not offered").toEqual([]);
    kept.copies.set("other-1", { ...c, id: "other-1", page: "other" });
    kept.live.add("other");
    await offerRecovery();
    expect(useRecovery.getState().copies).toEqual([]);
  });

  it("stays unsaved when only something beside the log was changed", async () => {
    await box();
    const at = openRevision(state());
    const c = await afterCrash({ savedRevision: at + 1, changed: true });
    expect(c.revision).toBe(c.savedRevision);
    await recoverDesign(c.id);
    expect(unsaved(state())).toBe(true);
  });

  it("does not replace a change that an agent made after the question", async () => {
    const c = await afterCrash();
    const { replaceDocument } = state();
    useStore.setState({
      replaceDocument: async (...a) => {
        await box();
        return replaceDocument(...a);
      },
    });
    try {
      expect(await recoverDesign(c.id)).toEqual({ error: expect.stringContaining("changed meanwhile") });
    } finally {
      useStore.setState({ replaceDocument });
    }
    expect(state().doc.name).toBe("Untitled");
    expect(state().snapshot!.bodies).toHaveLength(1);
    expect(kept.copies.has(c.id)).toBe(true);
  });

  it("does not offer the copy of a tab that opened while the copies were being looked for", async () => {
    const c = await afterCrash();
    const other = { ...c, id: "other-1", page: "other" };
    const { list, livePages } = kept;
    const opens = () => (kept.live.add("other"), void kept.copies.set(other.id, other));
    // Between the two questions, whichever comes first.
    let asked = 0;
    kept.list = async () => (asked++ && opens(), list.call(kept));
    kept.livePages = async () => (asked++ && opens(), new Set(await livePages.call(kept)));
    await offerRecovery();
    expect(useRecovery.getState().copies.map((x) => x.id)).toEqual([c.id]);
  });

  it("asks before it replaces unsaved changes, and keeps both when refused", async () => {
    const c = await afterCrash();
    await box();
    agrees = false;
    expect(await recoverDesign(c.id)).toBeNull();
    expect(questions).toHaveLength(1);
    expect(state().doc.name).toBe("Untitled");
    expect(kept.copies.has(c.id)).toBe(true);
  });

  it("keeps the old copy when the new one can't be written", async () => {
    const c = await afterCrash();
    kept.full = true;
    expect(await recoverDesign(c.id)).toMatchObject({ name: "Bracket" });
    expect(kept.copies.has(c.id)).toBe(true);
    kept.full = false;
    await copyWritten();
    expect([...kept.copies.values()].map((x) => x.page), "until it can").toEqual([TAB]);
  });

  it("keeps the old copy until the design is saved while no new ones are kept", async () => {
    const c = await afterCrash();
    setPref("keep_unsaved_in_browser", false);
    expect(await recoverDesign(c.id)).toMatchObject({ name: "Bracket" });
    expect([...kept.copies.keys()]).toEqual([c.id]);
    expect(await saveDesign()).toBe(true);
    await vi.waitFor(() => expect(kept.copies.size, "at once, as the page may be closed next").toBe(0), { timeout: 300, interval: 10 });
  });

  it("keeps the old copy through a replay while no new ones are kept", async () => {
    const c = await afterCrash();
    setPref("keep_unsaved_in_browser", false);
    await recoverDesign(c.id);
    expect(await state().beginReplay()).toMatchObject({ ok: true });
    await state().endReplay();
    expect([state().replay, openRevision(state()), unsaved(state())]).toEqual([null, 1, true]);
    await copyWritten();
    expect([...kept.copies.keys()]).toEqual([c.id]);
  });

  it("keeps the copy when a replay could not be ended, which the next picture of the design does", async () => {
    await box();
    await copyWritten();
    await state().beginReplay();
    const failing = vi.spyOn(CadRuntime.prototype, "snapshot").mockImplementation(() => {
      throw new Error("not drawn");
    });
    await state().endReplay();
    failing.mockRestore();
    await copyWritten();
    expect([state().replay !== null, openRevision(state()), unsaved(state()), kept.copies.size], "the design stays locked").toEqual([true, 1, true, 1]);
    expect(await state().beginReplay(), "no other one starts from its steps").toMatchObject({ ok: false });
    await state().endReplay();
    expect([state().replay, openRevision(state())]).toEqual([null, 1]);
    await box();
    await copyWritten();
    expect([...kept.copies.values()].map((c) => c.revision)).toEqual([2]);
  });

  it("saves to where the design was last saved, though the list was made before that", async () => {
    const c = await afterCrash();
    const file = (name: string) => ({ name, requestPermission: async () => "granted", getFile: async () => ({ lastModified: 1 }) }), second = file("second.nuocad");
    useRecovery.setState({ copies: [{ ...c, name: "first", place: { kind: "file", name: "first.nuocad", handle: file("first.nuocad") } }] });
    kept.copies.set(c.id, { ...c, name: "second", place: { kind: "file", name: "second.nuocad", handle: second } });
    expect(await recoverDesign(c.id)).toMatchObject({ name: "second" });
    expect(state().doc.handle).toBe(second);
  });

  it("saves back to the local file, unless it was written since or the browser does not allow it", async () => {
    let c = await afterCrash();
    const back = async (handle: object) => {
      kept.copies.set(c.id, { ...c, place: { kind: "file", name: "part.nuocad", handle } });
      await offerRecovery();
      const r = await recoverDesign(c.id);
      const got = [state().doc.handle === handle, r && "warnings" in r ? r.warnings.join() : "not recovered"];
      expect(await newDesign()).toBe(true);
      c = await afterCrash();
      return got;
    };
    const file = (permission: string, lastModified: number) => ({ requestPermission: async () => permission, getFile: async () => ({ lastModified }) });
    expect(await back(file("granted", 1))).toEqual([true, ""]);
    expect(await back(file("granted", Date.now() + 1e6))).toEqual([false, expect.stringContaining("was saved after this copy was made")]);
    expect(await back(file("denied", 1))).toEqual([false, expect.stringContaining("did not allow writing to part.nuocad")]);
  });

  it("saves back to the storage service it came from", async () => {
    const saved = { locator: { backend: "opfs", encoding: "directory", displayName: "Plate", displayPath: "Plate", params: {} }, revisionToken: "7" } as const;
    await box();
    useStorageUI.getState().setCurrentSaved(saved);
    const c = await afterCrash();
    expect(c.place).toEqual({ kind: "backend", saved });
    useStorageUI.getState().setCurrentSaved(null);
    await recoverDesign(c.id);
    expect(useStorageUI.getState().currentSaved).toEqual(saved);
  });

  // A folder's place holds what was there, so a change made since the crash is noticed, and a damaged asset mended.
  it("saves back to its folder, and asks first when that was changed since", async () => {
    const step = new TextEncoder().encode("ISO-10303-21;");
    const asset = assetName(step, "step");
    const picked = memoryFolder();
    const dir = Object.assign(picked.handle, { queryPermission: async () => "granted", requestPermission: async () => "granted" });
    const project = { ...newProject('{"schema":1}\n'), files: new Map([[asset, step]]) };
    const { files: _, ...written } = await writeFolder(dir, "part", project);
    const place = { kind: "folder", dir, saved: structuredClone(written) } satisfies { kind: "folder" } & FolderPlace;
    const asked: string[] = [];
    vi.stubGlobal("confirm", (q: string) => (asked.push(q), false));
    try {
      const recovered = async () => {
        const c = await afterCrash({ project });
        kept.copies.set(c.id, { ...c, place });
        await offerRecovery();
        expect(await recoverDesign(c.id)).toMatchObject({ warnings: [] });
        setFileIO(null); // the app's own Save
        const saved = await saveCommand();
        setFileIO(io);
        return saved;
      };
      picked.files.set(asset, step.map((b, i) => (i === 0 ? b ^ 1 : b)));
      expect([await recovered(), asked]).toEqual([true, []]);
      expect(picked.files.get(asset)).toEqual(step);
      expect(new TextDecoder().decode(picked.files.get("log.jsonl"))).toContain("solid.box");
      // The place of this copy is the one from before that Save: the folder holds newer work.
      const newer = picked.files.get("log.jsonl");
      expect([await recovered(), asked]).toEqual([false, [expect.stringContaining("was changed or saved there meanwhile")]]);
      expect(picked.files.get("log.jsonl")).toBe(newer);
    } finally {
      vi.unstubAllGlobals();
      useStorageUI.getState().setCurrentSaved(null);
    }
  });

  it("keeps the file handles that a copy's linked files need", async () => {
    const c = await afterCrash();
    kept.copies.set(c.id, { ...c, handles: ["linked"] });
    const handles = new Map<string, unknown>(["linked", "lost"].map((id) => [id, { handle: {}, tab: "gone", saved: false }]));
    setLinkHandles({ put: async (id, v) => void handles.set(id, v), get: async (id) => handles.get(id), delete: async (id) => void handles.delete(id), entries: async () => [...handles], liveTabs: async () => new Set([TAB]) });
    await pruneLinkHandles("");
    expect([...handles.keys()]).toEqual(["linked"]);
  });

  it("says how long ago as upstream does", () => {
    expect([0, 59, 60, 3599, 3600, 86_399, 86_400, 200_000].map((s) => ago(0, s * 1000))).toEqual(["just now", "just now", "1 min ago", "59 min ago", "1 hour ago", "23 hours ago", "1 day ago", "2 days ago"]);
  });
});

describe("a copy that can't be deleted", () => {
  // Upstream's a284e7310e5 (#42591): a failed write must not leave a saved design's copy to be offered.
  it("is deleted later once the design is saved, and does not keep the next design from being kept", async () => {
    await box();
    await copyWritten();
    const [first] = [...kept.copies.keys()];
    kept.stuck = true;
    state().setDoc({ ...state().doc, savedRevision: openRevision(state()) });
    await copyWritten();
    expect([...kept.copies.keys()]).toEqual([first]);
    expect(state().status?.text).toContain("could not be deleted");
    await connected();
    state().setDoc({ name: "Untitled", savedRevision: 0, project: null, handle: null });
    await box();
    await vi.waitFor(() => expect(kept.copies.size, "the next design has a copy, as soon as ever").toBe(2), 3000);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await copyWritten();
    kept.stuck = false;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(kept.copies.size).toBe(1);
    expect(kept.copies.has(first!)).toBe(false);
  });

  it("is not offered again after it was recovered, and goes later", async () => {
    const c = await afterCrash();
    kept.stuck = true;
    expect(await recoverDesign(c.id)).toMatchObject({ name: "Bracket" });
    expect(kept.copies.has(c.id)).toBe(true);
    await offerRecovery();
    expect(useRecovery.getState().copies).toEqual([]);
    kept.stuck = false;
    await copyWritten();
    expect(kept.copies.has(c.id)).toBe(false);
  });
});

describe("the desktop app", () => {
  it("forgets the changes the user discarded with the window, and a browser's page keeps them", async () => {
    const texts = new Map<string, string>(), { answers } = state();
    configurePrefsStorage({ storage: { getItem: (k) => texts.get(k) ?? null, setItem: (k, v) => void texts.set(k, v) } });
    const leave = async (page: string) => {
      await box();
      await copyWritten();
      dispatchEvent(new Event("pagehide"));
      stop();
      // The page that is gone had this one's id.
      const [c] = [...kept.copies.values()];
      kept.live.delete(TAB);
      stop = startAutosave(kept);
      await offerRecovery();
      return [page, kept.copies.has(c!.id)];
    };
    expect(await leave("browser")).toEqual(["browser", true]);
    vi.stubGlobal("nuocadDesktop", { edition: "desktop" });
    try {
      expect(await leave("desktop")).toEqual(["desktop", false]);
      // One recovered while no copies are kept: the old copy is what the user discards.
      const c = await afterCrash();
      setPref("keep_unsaved_in_browser", false);
      await recoverDesign(c.id);
      dispatchEvent(new Event("pagehide"));
      stop();
      stop = startAutosave(kept);
      await offerRecovery();
      expect(kept.copies.size).toBe(0);
      setPref("keep_unsaved_in_browser", true);
      // A damaged note of what was discarded hides nothing.
      texts.set("nuocad.unsaved.discarded", "{");
      expect(await afterCrash()).toMatchObject({ name: "Bracket" });
      kept.copies.clear();
      // Nothing could be saved then, and the window closes only with Discard Changes.
      useStore.setState({ answers: () => false });
      expect(await leave("a runtime that stopped")).toEqual(["a runtime that stopped", true]);
    } finally {
      useStore.setState({ answers });
      vi.unstubAllGlobals();
    }
  });
});

describe("the window", () => {
  it("recovers, discards after a question, and closes with the last one", async () => {
    const c = await afterCrash();
    kept.copies.set("gone-2", { ...c, id: "gone-2", name: "Lid", at: c.at - 7_200_000 });
    await offerRecovery();
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    await act(async () => root.render(createElement(RecoveryWindow)));
    expect([...el.querySelectorAll("li b")].map((b) => b.textContent)).toEqual(["Bracket", "Lid"]);
    expect(el.textContent).toContain("never saved · 1 step · 2 hours ago");
    const press = (label: string) => act(async () => void ([...el.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent === label)!.click(), await new Promise((r) => setTimeout(r, 20))));
    agrees = false;
    await press("Discard Lid");
    expect(kept.copies.has("gone-2"), "kept").toBe(true);
    agrees = true;
    await press("Discard Lid");
    expect(kept.copies.has("gone-2")).toBe(false);
    await press("Recover Bracket");
    await vi.waitFor(() => expect(state().doc.name).toBe("Bracket"));
    await act(async () => void (await copyWritten()));
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    act(() => root.unmount());
    el.remove();
  });
});

describe("an agent", () => {
  const run = (id: string, params: Record<string, unknown> = {}) => appRecoveryHandlers()[id]!(params, null as never);
  it("lists, recovers and discards what the person can", async () => {
    const c = await afterCrash();
    kept.copies.set("gone-2", { ...c, id: "gone-2", name: "Lid", at: c.at - 1000 });
    expect(await run("doc.recovery_list")).toEqual({
      structured: { designs: [{ id: c.id, name: "Bracket", path: null, saved_at: Math.floor(c.at / 1000), features: 1 }, expect.objectContaining({ id: "gone-2" })] },
    });
    expect(await run("doc.recover", { id: "nope" })).toMatchObject({ error: { code: "BadParams" } });
    expect(await run("doc.recovery_discard", {})).toMatchObject({ error: { code: "BadParams" } });
    agrees = false;
    expect(await run("doc.recovery_discard", { all: true })).toMatchObject({ error: { code: "Conflict" } });
    expect(kept.copies.size).toBe(2);
    agrees = true;
    expect(await run("doc.recovery_discard", { id: "gone-2" })).toEqual({ structured: { discarded: 1 } });
    expect(await run("doc.recover", { id: c.id })).toEqual({ structured: { name: "Bracket", revision: c.revision, warnings: [] }, revision: c.revision });
  });

  it("finds the commands only where the app serves them", () => {
    expect(nuocadTools({ files: appRecoveryHandlers() }).some((t) => t.name === "file")).toBe(true);
    expect(nuocadTools({}).some((t) => t.name === "file")).toBe(false);
  });
});
