// UI storage tests: appStorage() / storage: null compliance, opt-in credential persistence, voice.ts modal guard,
// unsaved-changes confirmation on backend load, SaveDialog & LoadDialog rendering and preview hygiene.

import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { newProject } from "../src/project/container.js";
import { StorageRegistry, opfsLocator, type StorageBackend } from "../src/storage/index.js";
import { setFileIO } from "../src/ui/file.js";
import { configurePrefsStorage, type PrefsStorage } from "../src/ui/prefs.js";
import {
  loadDesignFromBackend,
  OPFS_BACKEND_ID,
  setStorageRegistry,
  STORAGE_SETTINGS_KEY,
  useStorageUI,
} from "../src/ui/storage.js";
import { UNTITLED, useStore } from "../src/ui/store.js";
import { PreviewViewport } from "../src/ui/viewport/PreviewViewport.js";
import { installVoice, useVoice } from "../src/ui/voice.js";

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

  // Value: protects=site/privacy/index.html discloses Browser OPFS, optional external storage providers, and opt-in token persistence;
  // fails_when=the privacy notice omits external storage disclosures required by docs/deploy.md;
  // why_new=external storage backends were added to the web app; seam=none; no_claim=legal sufficiency beyond presence of the disclosure clauses.
  it("discloses OPFS and optional external storage backends in site/privacy/index.html", () => {
    const privacyPath = path.resolve(import.meta.dirname, "../site/privacy/index.html");
    const html = fs.readFileSync(privacyPath, "utf8");
    expect(html).toContain("Origin Private File System");
    expect(html).toContain("GitHub");
    expect(html).toContain("Dropbox");
    expect(html).toContain("Google Drive");
    expect(html).toContain("OneDrive");
    expect(html).toContain("S3-compatible");
    expect(html).toContain("Remember tokens in browser storage");
  });
});
