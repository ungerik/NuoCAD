// UI storage tests: appStorage() / storage: null compliance, opt-in credential persistence, voice.ts modal guard,
// unsaved-changes confirmation on backend load, SaveDialog & LoadDialog rendering and preview hygiene.

import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeLog } from "../src/log/file.js";
import { newProject } from "../src/project/container.js";
import { encodeMaxPng } from "../src/project/png.js";
import { previewOf, screenshotsOf } from "../src/project/screenshots.js";
import { MAX_PART_BYTES } from "../src/project/tree.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { GITHUB_BACKEND_ID, githubLocator, OpfsBackend, s3Locator, type SaveOptions, StorageError, StorageRegistry, opfsLocator, type ProjectLocator, type OpfsDirHandle, type OpfsFileHandle, type StorageBackend } from "../src/storage/index.js";
import { loadCommand, openHandedOver, saveAsCommand, saveCommand, saveDesign, setFileIO } from "../src/ui/file.js";
import { configurePrefsStorage, type PrefsStorage } from "../src/ui/prefs.js";
import {
  addOpenDesignScreenshot,
  loadDesignFromBackend,
  loadLocalDirectoryInBrowser,
  OPFS_BACKEND_ID,
  pinOpenDesignPreview,
  removeOpenDesignScreenshot,
  resetOpenDesignAutoPreview,
  saveDesignToBackend,
  S3_BACKEND_ID,
  saveLocalDirectoryInBrowser,
  setStorageRegistry,
  STORAGE_SETTINGS_KEY,
  useStorageUI,
} from "../src/ui/storage.js";
import { UNTITLED, useStore } from "../src/ui/store.js";
import { PreviewViewport } from "../src/ui/viewport/PreviewViewport.js";
import { installVoice, useVoice } from "../src/ui/voice.js";
import { box, kernel, solver } from "./support.js";
import { mutated } from "./ui-support.js";

function inProcessTransport(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(data) {
      const m = data as Envelope<Request>;
      queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, id: m.id, body: rt.handle(m.body) } }));
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

function fakeOpfsDir(name = ""): OpfsDirHandle & { readonly files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const mtimes = new Map<string, number>();
  const dirs = new Map<string, ReturnType<typeof fakeOpfsDir>>();
  const handle: OpfsDirHandle & { readonly files: Map<string, Uint8Array> } = {
    kind: "directory",
    name,
    files,
    async getDirectoryHandle(child, opts) {
      let d = dirs.get(child);
      if (!d) {
        if (!opts?.create) throw new Error(`NotFoundError: ${child}`);
        d = fakeOpfsDir(child);
        dirs.set(child, d);
      }
      return d;
    },
    async getFileHandle(child, opts) {
      if (!files.has(child)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${child}`);
        files.set(child, new Uint8Array());
        mtimes.set(child, Date.now());
      }
      const fh: OpfsFileHandle = {
        kind: "file",
        name: child,
        async getFile() {
          const b = files.get(child)!;
          return { size: b.length, lastModified: mtimes.get(child) ?? 1, async arrayBuffer() { return b.slice().buffer; } };
        },
        async createWritable() {
          const chunks: Uint8Array[] = [];
          return {
            async write(d) { chunks.push(new Uint8Array(d)); },
            async close() {
              const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
              let at = 0;
              for (const c of chunks) (out.set(c, at), (at += c.length));
              files.set(child, out);
              mtimes.set(child, Date.now());
            },
            async abort() { chunks.length = 0; },
          };
        },
      };
      return fh;
    },
    async removeEntry(child) {
      files.delete(child);
      mtimes.delete(child);
      dirs.delete(child);
    },
    async *entries() {
      for (const [k, d] of dirs) yield [k, d] as const;
      for (const k of files.keys()) yield [k, await handle.getFileHandle(k)] as const;
    },
  };
  return handle;
}

function memoryStorage(): PrefsStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

describe("UI storage preferences, credentials, modal guards, and dialogs", () => {
  afterEach(() => {
    configurePrefsStorage({ storage: null });
    setStorageRegistry(null);
    setFileIO(null);
    useStorageUI.getState().closeStorageDialog();
    useStorageUI.setState({ currentSaved: null });
    useStore.setState({ doc: UNTITLED, snapshot: null, replay: null });
  });

  it("uses appStorage(), honors storage: null, and keeps tokens in memory unless rememberCredentials is true", () => {
    const rawWrites: string[] = [];
    const prevLocal = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: (k: string) => rawWrites.push(k),
      },
    });
    try {
      // 1. With storage: null, nothing is written to raw localStorage.
      configurePrefsStorage({ storage: null });
      useStorageUI.getState().updateSettings({ githubToken: "ghp_secret", rememberCredentials: true });
      expect(rawWrites).toEqual([]);

      // 2. With a host PrefsStorage and rememberCredentials: false (default), secrets stay in memory only.
      const hostStore = memoryStorage();
      configurePrefsStorage({ storage: hostStore });
      useStorageUI.getState().updateSettings({
        rememberCredentials: false,
        githubToken: "ghp_mem_only",
        s3: { endpoint: "https://s3.test", bucket: "parts", region: "auto", accessKeyId: "AKIA", secretAccessKey: "SEC" },
      });
      expect(useStorageUI.getState().settings.githubToken).toBe("ghp_mem_only");
      const persisted = JSON.parse(hostStore.map.get(STORAGE_SETTINGS_KEY)!) as {
        rememberCredentials: boolean;
        githubToken: string;
        s3: { endpoint: string; accessKeyId: string; secretAccessKey: string };
      };
      expect(persisted.rememberCredentials).toBe(false);
      expect(persisted.githubToken).toBe("");
      expect(persisted.s3.endpoint).toBe("https://s3.test");
      expect(persisted.s3.accessKeyId).toBe("");
      expect(persisted.s3.secretAccessKey).toBe("");
      expect(rawWrites).toEqual([]);

      // 3. Opting in persists credentials into host PrefsStorage (still never raw localStorage).
      useStorageUI.getState().updateSettings({ rememberCredentials: true });
      const persistedOptIn = JSON.parse(hostStore.map.get(STORAGE_SETTINGS_KEY)!) as {
        rememberCredentials: boolean;
        githubToken: string;
        s3: { secretAccessKey: string };
      };
      expect(persistedOptIn.rememberCredentials).toBe(true);
      expect(persistedOptIn.githubToken).toBe("ghp_mem_only");
      expect(persistedOptIn.s3.secretAccessKey).toBe("SEC");
      expect(rawWrites).toEqual([]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevLocal });
    }
  });

  // The desktop edition remembers credentials in the system keychain through its preload (window.nuocadDesktop.secrets,
  // src/electron/secrets.ts), never in localStorage: they come back at start, ones an earlier build left in
  // localStorage move to the keychain, and unticking Remember forgets them there.
  it("keeps remembered credentials in the desktop edition's keychain, never in its localStorage", async () => {
    let kept: string | null = JSON.stringify({ dropboxToken: "dbx_kept", s3SecretAccessKey: "s3_kept" });
    const saves: (string | null)[] = [];
    const g = globalThis as { nuocadDesktop?: unknown };
    g.nuocadDesktop = {
      edition: "desktop",
      secrets: {
        load: async () => ({ text: kept }),
        save: async (text: string | null) => (saves.push(text), (kept = text), { kept: text !== null, encrypted: true }),
      },
    };
    const { loadRememberedSecrets, rememberLabel } = await import("../src/ui/storage.js");
    const settle = () => new Promise((r) => setTimeout(r, 10));
    try {
      expect(rememberLabel(false)).toBe("Remember tokens in this computer's keychain");
      // An earlier build's localStorage with a token in it, and Remember on.
      const host = memoryStorage();
      host.map.set(STORAGE_SETTINGS_KEY, JSON.stringify({ rememberCredentials: true, githubToken: "ghp_left_behind", s3: { endpoint: "https://s3.test", bucket: "parts" } }));
      configurePrefsStorage({ storage: host });
      await loadRememberedSecrets();
      await settle();
      const s = useStorageUI.getState().settings;
      expect([s.githubToken, s.dropboxToken, s.s3.secretAccessKey, s.s3.endpoint]).toEqual(["ghp_left_behind", "dbx_kept", "s3_kept", "https://s3.test"]);
      // localStorage keeps the switch and the S3 place, no credential; the keychain has all three.
      const stored = host.map.get(STORAGE_SETTINGS_KEY)!;
      expect(JSON.parse(stored)).toMatchObject({ rememberCredentials: true, githubToken: "", dropboxToken: "", s3: { endpoint: "https://s3.test", secretAccessKey: "" } });
      expect(JSON.parse(kept!)).toMatchObject({ githubToken: "ghp_left_behind", dropboxToken: "dbx_kept", s3SecretAccessKey: "s3_kept" });

      // A token typed now goes to the keychain only.
      useStorageUI.getState().updateSettings({ onedriveToken: "od_typed" });
      await settle();
      expect(JSON.parse(kept!)).toMatchObject({ onedriveToken: "od_typed" });
      expect(host.map.get(STORAGE_SETTINGS_KEY)).not.toContain("od_typed");

      // Unticking Remember forgets them in the keychain; they stay in memory for this session.
      useStorageUI.getState().updateSettings({ rememberCredentials: false });
      await settle();
      expect([kept, saves.at(-1)]).toEqual([null, null]);
      expect(useStorageUI.getState().settings.onedriveToken).toBe("od_typed");
    } finally {
      delete g.nuocadDesktop;
      useStorageUI.setState({ settings: { ...useStorageUI.getState().settings, rememberCredentials: false, githubToken: "", dropboxToken: "", onedriveToken: "", s3: { ...useStorageUI.getState().settings.s3, accessKeyId: "", secretAccessKey: "" } } });
    }
    expect(rememberLabel(false)).toBe("Remember tokens in browser storage");
  });

  it("blocks voice-note hotkey while SaveDialog or LoadDialog is open", () => {
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const prevAdd = globalThis.addEventListener;
    const prevRemove = globalThis.removeEventListener;
    globalThis.addEventListener = ((type: string, fn: (e: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
    }) as typeof addEventListener;
    globalThis.removeEventListener = ((type: string, fn: (e: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    }) as typeof removeEventListener;

    const uninstall = installVoice();
    try {
      useStorageUI.getState().openSaveDialog();
      let prevented = false;
      for (const fn of listeners.get("keydown") ?? []) {
        fn({
          code: "KeyV",
          key: "v",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          target: null,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {},
        });
      }
      expect(prevented).toBe(false);
      expect(useVoice.getState().recording).toBeNull();
    } finally {
      uninstall();
      globalThis.addEventListener = prevAdd;
      globalThis.removeEventListener = prevRemove;
    }
  });

  it("asks for confirmation before discarding unsaved edits when loading from a backend", async () => {
    let loadCalls = 0;
    const reg = new StorageRegistry();
    const stub: StorageBackend = {
      id: OPFS_BACKEND_ID,
      label: "Stub",
      capabilities: {
        encodings: ["directory"],
        defaultEncoding: "directory",
        canList: true,
        canFastPreview: false,
        canWriteSiblings: false,
        canReadSiblings: false,
        versioned: false,
      },
      async load(loc) {
        loadCalls++;
        return { project: newProject(""), locator: loc };
      },
      async save(loc) {
        return { locator: loc };
      },
    };
    reg.register(stub, { isDefault: true });
    setStorageRegistry(reg);

    // Mark open document as having unsaved changes.
    useStore.setState({ doc: { ...UNTITLED, changed: true } });

    const confirmed: string[] = [];
    setFileIO({
      pick: async () => null,
      save: async () => null,
      confirm: (text) => {
        confirmed.push(text);
        return false; // user cancels
      },
    });

    const r = await loadDesignFromBackend(opfsLocator("part", "directory"));
    expect(r).toEqual({ ok: false, error: "cancelled" });
    expect(confirmed.length).toBe(1);
    expect(loadCalls).toBe(0);
  });

  it("PreviewViewport renders live 3D viewport controls without construction chrome or Grid toggle", () => {
    const html = renderToStaticMarkup(createElement(PreviewViewport, { width: 440, height: 275 }));
    expect(html).toContain('aria-label="Live 3D preview viewport"');
    expect(html).toContain("Orbit (drag)");
    expect(html).toContain("Pan (middle drag)");
    expect(html).toContain("Zoom (wheel)");
    expect(html).toContain("Fit (F6)");
    expect(html).toContain("Home view");
    expect(html).toContain("Perspective / orthographic");
    expect(html).not.toContain("Toggle grid in preview");
  });

  // docs/deploy.md: what a storage service receives is told on the privacy page.
  it("discloses OPFS and optional external storage backends in site/privacy/index.html", () => {
    const privacyPath = path.resolve(import.meta.dirname, "../site/privacy/index.html");
    const html = fs.readFileSync(privacyPath, "utf8");
    expect(html).toContain("Origin Private File System");
    expect(html).toContain("GitHub");
    expect(html).toContain("Dropbox");
    expect(html).toContain("Google Drive");
    expect(html).toContain("OneDrive");
    expect(html).toContain("S3-compatible");
    expect(html).toContain("sign in");
    expect(html).toContain("Remember tokens in browser storage");
    // The desktop edition's checkbox, as rememberLabel(false) words it there.
    expect(html).toContain("Remember tokens in this computer's keychain");
  });

  // The whole way of a design through a storage backend, over the in-memory Browser Workspace.
  it("round-trips designs through saveDesignToBackend, loadDesignFromBackend, Ctrl+S save-back, and open-design screenshot CRUD", async () => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));

    const opfsRoot = fakeOpfsDir("workspace");
    const reg = new StorageRegistry();
    reg.register(new OpfsBackend(async () => opfsRoot), { isDefault: true });
    setStorageRegistry(reg);

    // 1. Screenshot CRUD on open design: add, pin, reset to auto, remove.
    const png = encodeMaxPng(new Uint8Array(4 * 4 * 4).fill(180), 4, 4);
    const added = addOpenDesignScreenshot({ pngBytes: png, width: 4, height: 4, title: "Iso", setAsPreview: true });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(screenshotsOf(useStore.getState().doc.project!).preview).toEqual({ mode: "pinned", screenshotId: added.id });
    expect(previewOf(useStore.getState().doc.project!)).not.toBeNull();

    resetOpenDesignAutoPreview();
    expect(screenshotsOf(useStore.getState().doc.project!).preview).toEqual({ mode: "auto" });
    expect(pinOpenDesignPreview(added.id)).toBe(true);
    expect(screenshotsOf(useStore.getState().doc.project!).preview).toEqual({ mode: "pinned", screenshotId: added.id });

    // 2. Save to OPFS backend, verify currentSaved + doc state, then Ctrl+S (`saveDesign(false)`) saves back to OPFS.
    const loc = opfsLocator("Bracket", "directory");
    const saved = await saveDesignToBackend(loc, { previewPng: png });
    expect(saved.ok).toBe(true);
    expect(useStorageUI.getState().currentSaved?.locator.displayPath).toBe(loc.displayPath);
    expect(useStore.getState().doc.name).toBe("Bracket");

    // Ctrl+S (no custom FileIO set) routes through registered storageHooks.saveCurrent() back to OPFS.
    setFileIO(null);
    expect(await saveDesign(false)).toBe(true);

    // A design that did not come from there is not put over it, unless the user says so.
    useStorageUI.getState().setCurrentSaved(null);
    expect(await saveDesignToBackend(loc)).toMatchObject({ ok: false, code: "Conflict", error: "There is already a design at Browser Workspace/Bracket" });
    expect((await saveDesignToBackend(loc, { force: true })).ok).toBe(true);

    // S3 keys that may write a bucket but not list it still save.
    const s3Saves: string[] = [];
    reg.register({
      id: "s3",
      label: "S3",
      capabilities: { encodings: ["zip"], defaultEncoding: "zip", canList: true, canFastPreview: false, canWriteSiblings: false, canReadSiblings: false, versioned: false },
      list: async () => { throw new StorageError("Forbidden", "no ListBucket"); },
      load: async () => { throw new StorageError("NotFound", "none"); },
      save: async (l) => (s3Saves.push(l.displayPath), { locator: l }),
    });
    expect((await saveDesignToBackend(s3Locator("a", "parts"))).ok).toBe(true);
    expect(s3Saves).toEqual(["s3://parts/a.nuocad"]);

    // 3. Remove screenshot and reload from OPFS into a fresh runtime.
    expect(removeOpenDesignScreenshot(added.id)).toBe(true);
    const rt2 = new CadRuntime(kernel, solver);
    await useStore.getState().connect(inProcessTransport(rt2));
    useStore.setState({ doc: UNTITLED });
    const loaded = await loadDesignFromBackend(loc, { skipConfirm: true });
    expect(loaded.ok).toBe(true);
    expect(useStore.getState().snapshot?.state.bodies.map((b) => b.name)).toEqual(["Box"]);
    expect(useStore.getState().doc.name).toBe("Bracket");
  });

  // File > Open… (Ctrl+O) and Save As… (Ctrl+Shift+S) open the storage dialogs, so GitHub, Dropbox and the rest are
  // reachable from the usual menu items; Save (Ctrl+S) saves back where the design came from, and asks with the Save
  // dialog when it came from nowhere. A FileIO stand-in keeps the local file pickers the other file tests rely on.
  it("routes File > Open…, Save and Save As… through the storage dialogs", async () => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));
    const workspace = fakeOpfsDir("workspace");
    const reg = new StorageRegistry();
    reg.register(new OpfsBackend(async () => workspace), { isDefault: true });
    setStorageRegistry(reg);
    const dialog = () => useStorageUI.getState().dialog;

    expect(await loadCommand()).toBe(false);
    expect(dialog()).toBe("load");
    useStorageUI.getState().closeStorageDialog();
    expect(await saveAsCommand()).toBe(false);
    expect(dialog()).toBe("save");
    useStorageUI.getState().closeStorageDialog();
    // A design saved nowhere yet: Save asks where, as Save As… does.
    expect(await saveCommand()).toBe(false);
    expect(dialog()).toBe("save");
    useStorageUI.getState().closeStorageDialog();

    // Once saved to a backend, Save writes there again without a dialog; Save As… still asks.
    expect((await saveDesignToBackend(opfsLocator("Bracket", "directory"))).ok).toBe(true);
    expect(await saveCommand()).toBe(true);
    expect(dialog()).toBeNull();
    expect(await saveAsCommand()).toBe(false);
    expect(dialog()).toBe("save");
    useStorageUI.getState().closeStorageDialog();

    // With a FileIO stand-in, Save As… is the local file's picker, as before the dialogs.
    const saves: string[] = [];
    setFileIO({ pick: async () => null, save: async (name: string) => (saves.push(name), null), confirm: () => true });
    expect(await saveAsCommand()).toBe(false); // the picker was cancelled
    expect([saves, dialog()]).toEqual([["Bracket.nuocad"], null]);
  });

  // The folder is the user's: what isn't the design's stays, and what an earlier design left goes.
  it("saveLocalDirectoryInBrowser & loadLocalDirectoryInBrowser respect ignore rules, prune stale files, and enforce size bounds", async () => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));

    const dir = fakeOpfsDir("my-folder");
    dir.files.set("README.md", new TextEncoder().encode("# Keep me\n"));
    dir.files.set(".DS_Store", new Uint8Array([1, 2, 3]));
    dir.files.set("notes.txt", new TextEncoder().encode("user notes"));
    // Another project's, whose records are not this design's.
    dir.files.set("manifest.json", new TextEncoder().encode('{"format":"nuocad-project/1"}'));
    dir.files.set("log.jsonl", new TextEncoder().encode('{"schema":1}\n'));
    dir.files.set("evidence.jsonl", new TextEncoder().encode('{"id":"old"}\n'));

    const g = globalThis as unknown as { showDirectoryPicker?: unknown; confirm?: unknown };
    const prevPicker = g.showDirectoryPicker;
    const prevConfirm = g.confirm;
    g.showDirectoryPicker = async () => dir;
    g.confirm = () => true;
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    try {
      const png = encodeMaxPng(new Uint8Array(4 * 4 * 4).fill(90), 4, 4);
      expect(await saveLocalDirectoryInBrowser(png)).toBe(true);
      expect(dir.files.has("manifest.json")).toBe(true);
      expect(dir.files.has("log.jsonl")).toBe(true);
      expect(dir.files.has("preview.png")).toBe(true);
      expect(dir.files.has("README.md")).toBe(true);
      expect(dir.files.has(".DS_Store")).toBe(true);
      expect(dir.files.has("notes.txt")).toBe(true);
      expect(dir.files.has("evidence.jsonl")).toBe(false);

      // Load back into an empty runtime.
      const rt2 = new CadRuntime(kernel, solver);
      await useStore.getState().connect(inProcessTransport(rt2));
      useStore.setState({ doc: UNTITLED });
      expect(await loadLocalDirectoryInBrowser()).toBe(true);
      expect(useStore.getState().snapshot?.state.bodies.map((b) => b.name)).toEqual(["Box"]);

      // Oversized file inside directory is refused cleanly before reading into memory.
      const bigDir = {
        ...dir,
        async *entries() {
          yield [
            "huge.bin",
            {
              kind: "file" as const,
              name: "huge.bin",
              getFile: async () => ({ size: MAX_PART_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) }),
            },
          ] as const;
        },
      };
      g.showDirectoryPicker = async () => bigDir;
      expect(await loadLocalDirectoryInBrowser()).toBe(false);
    } finally {
      g.showDirectoryPicker = prevPicker;
      g.confirm = prevConfirm;
    }
  });

  it("openHandedOver clears currentSaved and in-flight backend save does not clobber a newly opened design", async () => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));

    let resolveSave!: () => void;
    let markSaveStarted!: () => void;
    let saveStarted = new Promise<void>((r) => (markSaveStarted = r));
    const reg = new StorageRegistry();
    const slowBackend: StorageBackend = {
      id: OPFS_BACKEND_ID,
      label: "Slow",
      capabilities: {
        encodings: ["directory"],
        defaultEncoding: "directory",
        canList: true,
        canFastPreview: false,
        canWriteSiblings: false,
        canReadSiblings: false,
        versioned: false,
      },
      async load(loc) {
        return { project: newProject(""), locator: loc };
      },
      async save(loc) {
        markSaveStarted();
        await new Promise<void>((r) => (resolveSave = r));
        return { locator: loc, revisionToken: "rev1" };
      },
    };
    reg.register(slowBackend, { isDefault: true });
    setStorageRegistry(reg);
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });

    const loc = opfsLocator("SlowPart", "directory");
    useStorageUI.getState().setCurrentSaved({ locator: loc, revisionToken: "rev0" });

    // 1. Delete a screenshot while a backend save is in flight: completing the save must NOT resurrect it.
    const png = encodeMaxPng(new Uint8Array(4 * 4 * 4).fill(120), 4, 4);
    const added = addOpenDesignScreenshot({ pngBytes: png, width: 4, height: 4, title: "TempShot" });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const firstSave = saveDesignToBackend(loc);
    await saveStarted;
    expect(removeOpenDesignScreenshot(added.id)).toBe(true);
    resolveSave();
    expect((await firstSave).ok).toBe(true);
    expect(screenshotsOf(useStore.getState().doc.project!).screenshots).toEqual([]);
    expect(useStore.getState().doc.changed).toBe(true);

    // 2. Start slow save, then hand over another design while save is in flight.
    saveStarted = new Promise<void>((r) => (markSaveStarted = r));
    const pendingSave = saveDesignToBackend(loc);
    await saveStarted;
    const handed = await openHandedOver(newProject(serializeLog([], "2026-12-21T12:00:00.000Z")), "HandedOverDesign");
    expect(handed).not.toBeNull();
    expect(useStorageUI.getState().currentSaved).toBeNull();

    // Finish the slow save: it must NOT overwrite currentSaved or doc.name of the newly opened design.
    resolveSave();
    const res = await pendingSave;
    expect(res.ok).toBe(true);
    expect(useStorageUI.getState().currentSaved).toBeNull();
    expect(useStore.getState().doc.name).toBe("HandedOverDesign");
  });

  // The store itself says which design is open: one put in place by any caller, not only the File menu's commands, must
  // not be saved over the place the design before it came from.
  it("forgets where the design was stored whenever another takes its place", async () => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));
    useStorageUI.getState().setCurrentSaved({ locator: opfsLocator("Before", "directory"), revisionToken: "rev0" });
    expect((await useStore.getState().replaceDocument({ kind: "new" })).ok).toBe(true);
    expect(useStorageUI.getState().currentSaved).toBeNull();
  });

  /** A box in the store, and a backend that writes only when told to. */
  async function heldBackend() {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
    await useStore.getState().connect(inProcessTransport(rt));
    const written: string[] = [];
    const waiting: (() => void)[] = [];
    const reg = new StorageRegistry();
    reg.register({
      id: OPFS_BACKEND_ID,
      label: "Held",
      capabilities: {},
      load: async (loc: ProjectLocator) => ({ project: newProject(""), locator: loc }),
      save: async (loc: ProjectLocator) => (written.push(loc.displayName), await new Promise<void>((r) => waiting.push(r)), { locator: loc, revisionToken: "1" }),
    } as unknown as StorageBackend, { isDefault: true });
    setStorageRegistry(reg);
    return { rt, written, until: (n: number) => vi.waitFor(() => expect(waiting.length).toBe(n)), finish: (i: number) => waiting[i]!() };
  }

  it("Save writes nothing when another design took the place of the one it was asked for", async () => {
    const b = await heldBackend();
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    const first = saveDesignToBackend(opfsLocator("First", "directory"));
    await b.until(1);
    const second = saveDesignToBackend(opfsLocator("Second", "directory")); // waits for the first
    await openHandedOver(newProject(serializeLog([], "2026-12-21T12:00:00.000Z")), "Other");
    b.finish(0);
    expect((await first).ok).toBe(true);
    expect(await second).toMatchObject({ ok: false, error: expect.stringContaining("another design was opened") });
    expect([b.written, useStore.getState().doc.name, useStorageUI.getState().currentSaved]).toEqual([["First"], "Other", null]);
  });

  it("a slow upload does not take the design back from a later Save As to a file", async () => {
    const b = await heldBackend();
    const upload = saveDesignToBackend(opfsLocator("Cloud", "directory"));
    await b.until(1);
    const handle = { name: "Local.nuocad" };
    setFileIO({ pick: async () => null, save: async () => ({ name: "Local.nuocad", handle }) as never, confirm: () => true });
    expect(await saveDesign(true)).toBe(true);
    b.finish(0);
    expect((await upload).ok).toBe(true);
    expect([useStore.getState().doc.name, useStore.getState().doc.handle, useStorageUI.getState().currentSaved]).toEqual(["Local", handle, null]);
  });

  // The IO of a local file was once kept where the tests' stand-in goes, which turned the dialogs off for good.
  it("Open… still opens the dialog after something used the browser's own file access", async () => {
    await heldBackend();
    setFileIO(null);
    const g = globalThis as { confirm?: unknown };
    const before = g.confirm;
    g.confirm = () => false;
    try {
      useStore.setState({ doc: { ...UNTITLED, changed: true } });
      expect(await loadDesignFromBackend(opfsLocator("x", "directory"))).toEqual({ ok: false, error: "cancelled" });
    } finally {
      g.confirm = before;
    }
    expect(await loadCommand()).toBe(false);
    expect(useStorageUI.getState().dialog).toBe("load");
  });

  it("Save goes back to a folder, without a dialog, and asks when it changed there or holds another design", async () => {
    await heldBackend();
    const dir = fakeOpfsDir("bracket");
    const g = globalThis as unknown as { showDirectoryPicker?: unknown; confirm?: unknown };
    const before = [g.showDirectoryPicker, g.confirm];
    const questions: string[] = [];
    let answer = false;
    g.showDirectoryPicker = async () => dir;
    g.confirm = (q: string) => (questions.push(q), answer);
    try {
      expect(await saveLocalDirectoryInBrowser()).toBe(true);
      expect(await saveCommand()).toBe(true);
      expect([questions, useStorageUI.getState().dialog]).toEqual([[], null]);

      const theirs = new TextEncoder().encode('{"schema":1,"theirs":true}\n');
      dir.files.set("log.jsonl", theirs);
      expect(await saveCommand()).toBe(false);
      expect(questions.splice(0)).toEqual([expect.stringContaining("was changed or saved there meanwhile")]);
      expect(dir.files.get("log.jsonl")).toBe(theirs);
      answer = true;
      expect(await saveCommand()).toBe(true);
      expect(dir.files.get("log.jsonl")).not.toBe(theirs);
      expect(questions).toHaveLength(1);

      // A folder whose log is gone and whose manifest.json is another program's by now.
      questions.splice(0);
      answer = false;
      const ours = dir.files.get("manifest.json")!;
      dir.files.delete("log.jsonl");
      dir.files.set("manifest.json", new TextEncoder().encode("{}"));
      expect(await saveCommand()).toBe(false);
      expect([questions.length, dir.files.has("log.jsonl")]).toEqual([1, false]);
      answer = true;
      expect(await saveCommand()).toBe(true);
      expect(dir.files.get("manifest.json")).toEqual(ours);

      // Picked for a design that isn't from there.
      questions.splice(0);
      answer = false;
      useStorageUI.getState().setCurrentSaved(null);
      expect(await saveLocalDirectoryInBrowser()).toBe(false);
      const site = fakeOpfsDir("site");
      site.files.set("manifest.json", new TextEncoder().encode("{}"));
      g.showDirectoryPicker = async () => site;
      expect(await saveLocalDirectoryInBrowser()).toBe(false);
      expect(questions).toEqual([expect.stringContaining("already holds a NuoCAD design"), expect.stringContaining("not a NuoCAD project folder")]);
      expect([...site.files.keys()]).toEqual(["manifest.json"]);
    } finally {
      [g.showDirectoryPicker, g.confirm] = before;
    }
  });

  it("a cancelled Save that waits for its turn ends at once, and is never written", async () => {
    const b = await heldBackend();
    const first = saveDesignToBackend(opfsLocator("First", "directory"));
    await b.until(1);
    const stop = new AbortController();
    const second = saveDesignToBackend(opfsLocator("Second", "directory"), undefined, stop.signal);
    stop.abort();
    expect(await second).toMatchObject({ ok: false, code: "Cancelled" });
    b.finish(0);
    expect((await first).ok).toBe(true);
    const third = saveDesignToBackend(opfsLocator("Third", "directory"));
    await b.until(2);
    b.finish(1);
    expect((await third).ok).toBe(true);
    expect(b.written).toEqual(["First", "Third"]);
  });

  it("a cancelled Save that a service doesn't answer holds up no other", async () => {
    const b = await heldBackend();
    const reg = new StorageRegistry();
    const signals: (AbortSignal | undefined)[] = [];
    reg.register({ id: S3_BACKEND_ID, label: "S3", capabilities: {}, list: (_s: unknown, signal?: AbortSignal) => (signals.push(signal), new Promise((_, no) => signal?.addEventListener("abort", () => no(new StorageError("Cancelled", "x"))))) } as unknown as StorageBackend, { isDefault: true });
    setStorageRegistry(reg);
    const stop = new AbortController();
    const hung = saveDesignToBackend(s3Locator("a", "parts", "https://s3.test"), undefined, stop.signal);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const dir = fakeOpfsDir("next");
    const g = globalThis as unknown as { showDirectoryPicker?: unknown };
    const before = g.showDirectoryPicker;
    g.showDirectoryPicker = async () => dir;
    try {
      const next = saveLocalDirectoryInBrowser();
      stop.abort();
      expect(await hung).toMatchObject({ code: "Cancelled" });
      expect(await next).toBe(true);
    } finally {
      g.showDirectoryPicker = before;
    }
    expect(b.written).toEqual([]);
  });

  // Decision D7: a track shows how someone worked, and a repository may be public.
  it("a track in a repository doesn't make Save add this sitting's, but having asked for it does", async () => {
    await heldBackend();
    const sent: (boolean | undefined)[] = [];
    const reg = new StorageRegistry();
    reg.register({ id: GITHUB_BACKEND_ID, label: "GitHub", capabilities: {}, save: async (loc: ProjectLocator, _p: unknown, o?: SaveOptions) => (sent.push(o?.includeSessions), { locator: loc, revisionToken: "1", entryDigests: new Map([["sessions/s1.jsonl", "x"]]) }) } as unknown as StorageBackend, { isDefault: true });
    setStorageRegistry(reg);
    const loc = githubLocator({ owner: "a", repo: "b", branch: "main", subpath: "" }, "directory", "b");
    useStorageUI.getState().setCurrentSaved({ locator: loc, revisionToken: "1", entryDigests: new Map([["sessions/s1.jsonl", "x"]]) });
    await saveDesignToBackend(loc);
    await saveDesignToBackend(loc, { includeSessions: true });
    await saveDesignToBackend(loc);
    await saveDesignToBackend(loc);
    expect(sent).toEqual([false, true, true, true]);
  });

  it("Save says that Export on save wrote nothing outside a local file", async () => {
    const b = await heldBackend();
    await mutated({ op: "execute", id: "document.metadata.set", params: { key: "also_export", value: ["step"] } }, "also save as");
    const save = saveDesignToBackend(opfsLocator("Cloud", "directory"));
    await b.until(1);
    b.finish(0);
    expect((await save).ok).toBe(true);
    expect(useStore.getState().messages.at(-1)!.text).toContain("Export on save wrote nothing");
  });

  // Typing a name into the dialog must not start a command under it.
  it("blocks global CAD hotkeys in installKeys while SaveDialog or LoadDialog is open", async () => {
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const g = globalThis as unknown as {
      innerWidth?: number;
      innerHeight?: number;
      addEventListener: typeof addEventListener;
      removeEventListener: typeof removeEventListener;
    };
    const prevAdd = g.addEventListener;
    const prevRemove = g.removeEventListener;
    const prevW = g.innerWidth;
    const prevH = g.innerHeight;
    g.innerWidth = 1024;
    g.innerHeight = 768;
    g.addEventListener = ((type: string, fn: (e: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
    }) as typeof addEventListener;
    g.removeEventListener = ((type: string, fn: (e: unknown) => void) => {
      listeners.get(type)?.delete(fn);
    }) as typeof removeEventListener;

    const { installKeys } = await import("../src/ui/keys.js");
    const uninstall = installKeys();
    try {
      useStorageUI.getState().openSaveDialog();
      let prevented = false;
      for (const fn of listeners.get("keydown") ?? []) {
        fn({
          key: "s",
          code: "KeyS",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          target: null,
          preventDefault: () => { prevented = true; },
          stopPropagation: () => {},
        });
      }
      expect(prevented).toBe(false);
      expect(useStore.getState().sbox).toBeNull();
    } finally {
      uninstall();
      g.addEventListener = prevAdd;
      g.removeEventListener = prevRemove;
      if (prevW === undefined) delete g.innerWidth;
      else g.innerWidth = prevW;
      if (prevH === undefined) delete g.innerHeight;
      else g.innerHeight = prevH;
    }
  });
});
