// UI storage integration (docs/plans/2026-12-21-file-storage.md, Decisions D1–D5):
//   - Registers web storage backends in one StorageRegistry with Browser OPFS as the default web backend
//   - Stores backend auth/config in localStorage (`nuocad.storage.v1`)
//   - Bridges `load` / `save` / `readPreview` with the Zustand store (`useStore`), session recorder, and screenshots

import { create } from "zustand";
import { assetsOf, newProject, type Project } from "../project/container";
import { applyAutoPreview, addScreenshot, removeScreenshot, setAutoPreview, setPreviewScreenshot, type ScreenshotCamera } from "../project/screenshots";
import { createIgnoreMatcher, NUOCAD_IGNORE_FILE } from "../project/ignore";
import { entriesToProject, entryDigests, LOG_FILE, MANIFEST_FILE, projectToEntries } from "../project/tree";
import {
  DropboxBackend,
  DROPBOX_BACKEND_ID,
  GitHubBackend,
  GITHUB_BACKEND_ID,
  GoogleDriveBackend,
  GDRIVE_BACKEND_ID,
  OneDriveBackend,
  ONEDRIVE_BACKEND_ID,
  OpfsBackend,
  OPFS_BACKEND_ID,
  opfsSupported,
  S3Backend,
  S3_BACKEND_ID,
  StorageRegistry,
  type CreateGitHubRepoInput,
  type ProjectLocator,
  type SavedState,
  type SaveOptions,
  type S3Credentials,
} from "../storage/index";
import { errorText } from "../util/error";
import { designName } from "./file";
import { endTool } from "./sketch/tools";
import { REPLAYING, useStore } from "./store";
import { logIdOf, recorder } from "./track";
import { dropVoice } from "./voice";

const SETTINGS_KEY = "nuocad.storage.v1";

export interface StorageSettings {
  readonly githubToken: string;
  readonly dropboxToken: string;
  readonly gdriveToken: string;
  readonly onedriveToken: string;
  readonly s3: S3Credentials;
}

const DEFAULT_SETTINGS: StorageSettings = {
  githubToken: "",
  dropboxToken: "",
  gdriveToken: "",
  onedriveToken: "",
  s3: { endpoint: "", bucket: "", region: "auto", accessKeyId: "", secretAccessKey: "", prefix: "" },
};

function readSettings(): StorageSettings {
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const p = JSON.parse(raw) as Partial<StorageSettings>;
    return {
      githubToken: typeof p.githubToken === "string" ? p.githubToken : "",
      dropboxToken: typeof p.dropboxToken === "string" ? p.dropboxToken : "",
      gdriveToken: typeof p.gdriveToken === "string" ? p.gdriveToken : "",
      onedriveToken: typeof p.onedriveToken === "string" ? p.onedriveToken : "",
      s3: { ...DEFAULT_SETTINGS.s3, ...(p.s3 ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function persistSettings(s: StorageSettings): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Ignore storage quota or disabled localStorage
  }
}

export interface StorageUIState {
  readonly dialog: "save" | "load" | null;
  readonly activeBackend: string;
  readonly currentSaved: SavedState | null;
  readonly settings: StorageSettings;
  openSaveDialog(backend?: string): void;
  openLoadDialog(backend?: string): void;
  closeStorageDialog(): void;
  setActiveBackend(id: string): void;
  setCurrentSaved(saved: SavedState | null): void;
  updateSettings(patch: Partial<StorageSettings>): void;
}

export const useStorageUI = create<StorageUIState>()((set, get) => ({
  dialog: null,
  activeBackend: opfsSupported() ? OPFS_BACKEND_ID : "local-file",
  currentSaved: null,
  settings: readSettings(),
  openSaveDialog(backend) {
    set({ dialog: "save", ...(backend ? { activeBackend: backend } : {}) });
  },
  openLoadDialog(backend) {
    set({ dialog: "load", ...(backend ? { activeBackend: backend } : {}) });
  },
  closeStorageDialog() {
    set({ dialog: null });
  },
  setActiveBackend(id) {
    set({ activeBackend: id });
  },
  setCurrentSaved(currentSaved) {
    set({ currentSaved });
  },
  updateSettings(patch) {
    const next: StorageSettings = {
      ...get().settings,
      ...patch,
      s3: { ...get().settings.s3, ...(patch.s3 ?? {}) },
    };
    persistSettings(next);
    set({ settings: next });
  },
}));

let registry: StorageRegistry | null = null;
let githubSingleton: GitHubBackend | null = null;

/** Shared web storage registry (Browser OPFS default + GitHub, Dropbox, Google Drive, OneDrive, S3). */
export function getStorageRegistry(): StorageRegistry {
  if (registry) return registry;
  const r = new StorageRegistry();
  r.register(new OpfsBackend(), { isDefault: true });
  githubSingleton = new GitHubBackend({ getToken: () => useStorageUI.getState().settings.githubToken || null });
  r.register(githubSingleton);
  r.register(new DropboxBackend({ getToken: () => useStorageUI.getState().settings.dropboxToken || null }));
  r.register(new GoogleDriveBackend({ getToken: () => useStorageUI.getState().settings.gdriveToken || null }));
  r.register(new OneDriveBackend({ getToken: () => useStorageUI.getState().settings.onedriveToken || null }));
  r.register(new S3Backend({ getConfig: () => useStorageUI.getState().settings.s3 }));
  registry = r;
  return r;
}

export function getGitHubBackend(): GitHubBackend {
  getStorageRegistry();
  return githubSingleton!;
}

/** Replaces the registry (used in tests or Electron preload injection). */
export function setStorageRegistry(next: StorageRegistry | null): void {
  registry = next;
  githubSingleton = (next?.get(GITHUB_BACKEND_ID) as GitHubBackend | undefined) ?? null;
}

/** Builds the current `Project` snapshot from the live runtime log, assets, session track, and optional `preview.png`. */
export async function buildCurrentProject(options?: { readonly previewPng?: Uint8Array | null | undefined; readonly includeSessions?: boolean | undefined }): Promise<{ readonly ok: true; readonly project: Project; readonly revision: number } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  const r = await s.fetchLog();
  if (!r.ok) return { ok: false, error: r.error.what };
  const doc = useStore.getState().doc;
  const files = new Map(doc.project?.files ?? []);
  for (const [name, bytes] of Object.entries(r.assets ?? {})) files.set(name, bytes);
  if (options?.includeSessions !== false) {
    const track = recorder.text(logIdOf(r.log).first);
    if (track) files.set(`sessions/${track.id}.jsonl`, new TextEncoder().encode(track.text));
  }
  let project: Project = { ...(doc.project ?? newProject("")), log: r.log, files };
  if (options?.previewPng !== undefined) {
    project = applyAutoPreview(project, options.previewPng);
  }
  return { ok: true, project, revision: r.revision };
}

/** Saves the open design through a registered StorageBackend (OPFS, GitHub, Dropbox, Google Drive, OneDrive, S3). */
export async function saveDesignToBackend(
  locator: ProjectLocator,
  options?: SaveOptions & { readonly previewPng?: Uint8Array | null | undefined },
): Promise<{ readonly ok: true; readonly saved: SavedState } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  const includeSessions = options?.includeSessions ?? locator.backend !== GITHUB_BACKEND_ID;
  const built = await buildCurrentProject({ previewPng: options?.previewPng, includeSessions });
  if (!built.ok) {
    s.say(`Save: ${built.error}`, true);
    return built;
  }
  const prev = useStorageUI.getState().currentSaved;
  const sameTarget = prev && prev.locator.backend === locator.backend && prev.locator.displayPath === locator.displayPath;
  try {
    const saved = await getStorageRegistry().save(locator, built.project, {
      ...options,
      includeSessions,
      previous: options?.previous ?? (sameTarget ? { revisionToken: prev.revisionToken, entryDigests: prev.entryDigests } : undefined),
    });
    useStorageUI.getState().setCurrentSaved(saved);
    useStore.getState().setDoc({
      name: designName(saved.locator.displayName),
      savedRevision: built.revision,
      project: built.project,
      handle: null,
    });
    const warn = saved.warnings?.length ? ` (${saved.warnings.join("; ")})` : "";
    s.say(`Saved ${saved.locator.displayPath}${warn}`);
    return { ok: true, saved };
  } catch (e) {
    const msg = errorText(e);
    s.say(`Save: ${msg}`, true);
    return { ok: false, error: msg };
  }
}

/** Creates a new GitHub repository with template files and saves the open design into it (Decision D3). */
export async function createGitHubRepoAndSaveDesign(
  input: CreateGitHubRepoInput,
  options?: { readonly previewPng?: Uint8Array | null | undefined },
): Promise<{ readonly ok: true; readonly saved: SavedState } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  const built = await buildCurrentProject({ previewPng: options?.previewPng, includeSessions: input.includeSessions ?? false });
  if (!built.ok) {
    s.say(`Save: ${built.error}`, true);
    return built;
  }
  try {
    const saved = await getGitHubBackend().createRepoAndSave(input, built.project);
    useStorageUI.getState().setCurrentSaved(saved);
    useStore.getState().setDoc({
      name: designName(saved.locator.displayName),
      savedRevision: built.revision,
      project: built.project,
      handle: null,
    });
    s.say(`Created ${saved.locator.displayPath}`);
    return { ok: true, saved };
  } catch (e) {
    const msg = errorText(e);
    s.say(`GitHub: ${msg}`, true);
    return { ok: false, error: msg };
  }
}

/** Loads a design from any registered StorageBackend into the open runtime. */
export async function loadDesignFromBackend(locator: ProjectLocator): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  if (s.replay) {
    s.say(`Load: ${REPLAYING}`, true);
    return { ok: false, error: REPLAYING };
  }
  try {
    const loaded = await getStorageRegistry().load(locator);
    endTool();
    const r = await s.replaceDocument({ kind: "open", log: loaded.project.log, assets: assetsOf(loaded.project) });
    if (!r.ok) {
      s.say(`Load ${locator.displayName}: ${r.error.what}`, true);
      return { ok: false, error: r.error.what };
    }
    dropVoice();
    useStorageUI.getState().setCurrentSaved({
      locator: loaded.locator,
      revisionToken: loaded.revisionToken,
      entryDigests: loaded.entryDigests,
    });
    useStore.getState().setDoc({
      name: designName(loaded.locator.displayName),
      savedRevision: useStore.getState().snapshot?.state.revision ?? 0,
      project: loaded.project,
      handle: null,
    });
    recorder.start();
    s.say(`Loaded ${loaded.locator.displayPath}${r.warnings.length ? ` (${r.warnings.join("; ")})` : ""}`);
    useStore.getState().requestFit();
    return { ok: true };
  } catch (e) {
    const msg = errorText(e);
    s.say(`Load: ${msg}`, true);
    return { ok: false, error: msg };
  }
}

/** Loads an unpacked project directory in Chromium via `showDirectoryPicker` (respecting dotfiles & `.nuocad-ignore`). */
export async function loadLocalDirectoryInBrowser(): Promise<boolean> {
  const w = globalThis as unknown as {
    showDirectoryPicker?: (o?: unknown) => Promise<{
      name: string;
      getFileHandle(name: string): Promise<{ getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }> }>;
      entries(): AsyncIterableIterator<[string, { kind: "file" | "directory"; name: string; getFile?: () => Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>; entries?: () => AsyncIterableIterator<unknown> }]>;
    }>;
  };
  const s = useStore.getState();
  if (!w.showDirectoryPicker) {
    s.say("Load Folder: directory picker is supported in Chromium browsers and the Electron desktop app", true);
    return false;
  }
  try {
    const dir = await w.showDirectoryPicker({ id: "nuocad-project-dir", mode: "readwrite" });
    let ignoreFileText: string | null = null;
    try {
      const ih = await dir.getFileHandle(NUOCAD_IGNORE_FILE);
      ignoreFileText = new TextDecoder().decode(await (await ih.getFile()).arrayBuffer());
    } catch {
      ignoreFileText = null;
    }
    const matcher = createIgnoreMatcher({ ignoreFileText });
    const entries = new Map<string, Uint8Array>();
    const walk = async (handle: typeof dir, prefix: string): Promise<void> => {
      for await (const [name, child] of handle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const isDir = child.kind === "directory";
        if (matcher.ignores(rel, isDir)) continue;
        if (isDir) await walk(child as unknown as typeof dir, rel);
        else if (child.getFile) entries.set(rel, new Uint8Array(await (await child.getFile()).arrayBuffer()));
      }
    };
    await walk(dir, "");
    const read = entriesToProject(entries);
    if (!read.ok) return s.say(`Load Folder ${dir.name}: ${read.error.code}: ${read.error.what}`, true), false;
    endTool();
    const r = await s.replaceDocument({ kind: "open", log: read.project.log, assets: assetsOf(read.project) });
    if (!r.ok) return s.say(`Load Folder ${dir.name}: ${r.error.what}`, true), false;
    dropVoice();
    useStorageUI.getState().setCurrentSaved(null);
    useStore.getState().setDoc({
      name: designName(dir.name),
      savedRevision: useStore.getState().snapshot?.state.revision ?? 0,
      project: read.project,
      handle: null,
    });
    recorder.start();
    s.say(`Loaded folder ${dir.name}`);
    useStore.getState().requestFit();
    return true;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return false;
    s.say(`Load Folder: ${errorText(e)}`, true);
    return false;
  }
}

/** Saves the open design as an unpacked directory in Chromium via `showDirectoryPicker` (writes `assets/*` first,
 *  `log.jsonl` and `manifest.json` last). */
export async function saveLocalDirectoryInBrowser(previewPng?: Uint8Array | null): Promise<boolean> {
  const w = globalThis as unknown as {
    showDirectoryPicker?: (o?: unknown) => Promise<{
      name: string;
      getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<unknown>;
      getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(b: Uint8Array): Promise<void>; close(): Promise<void> }> }>;
    }>;
  };
  const s = useStore.getState();
  if (!w.showDirectoryPicker) {
    s.say("Save Folder: directory picker is supported in Chromium browsers and the Electron desktop app", true);
    return false;
  }
  const built = await buildCurrentProject({ previewPng });
  if (!built.ok) return s.say(`Save Folder: ${built.error}`, true), false;
  try {
    const dir = await w.showDirectoryPicker({ id: "nuocad-project-dir", mode: "readwrite" });
    const entries = projectToEntries(built.project, undefined, { maxPngCompression: true });
    const ordered = [...entries.keys()].sort((a, b) => {
      const p = (n: string) => (n.startsWith("assets/") ? 0 : n === LOG_FILE ? 2 : n === MANIFEST_FILE ? 3 : 1);
      return p(a) - p(b) || a.localeCompare(b);
    });
    for (const rel of ordered) {
      const parts = rel.split("/");
      let cur = dir;
      for (let i = 0; i < parts.length - 1; i++) cur = (await cur.getDirectoryHandle(parts[i]!, { create: true })) as typeof dir;
      const fh = await cur.getFileHandle(parts.at(-1)!, { create: true });
      const wr = await fh.createWritable();
      await wr.write(entries.get(rel)!);
      await wr.close();
    }
    useStore.getState().setDoc({
      name: designName(dir.name),
      savedRevision: built.revision,
      project: built.project,
      handle: null,
    });
    s.say(`Saved unpacked project to folder ${dir.name} (${entries.size} files)`);
    return true;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return false;
    s.say(`Save Folder: ${errorText(e)}`, true);
    return false;
  }
}

/** Adds a screenshot to the open design's in-memory `Project`, marking it unsaved until the next Save. */
export function addOpenDesignScreenshot(input: {
  readonly pngBytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly title?: string;
  readonly caption?: string;
  readonly camera?: ScreenshotCamera;
  readonly setAsPreview?: boolean;
}): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: string } {
  const s = useStore.getState();
  const doc = s.doc;
  const rev = s.snapshot?.state.revision ?? 0;
  const base = doc.project ?? newProject("");
  const r = addScreenshot(base, {
    bytes: input.pngBytes,
    mime: "image/png",
    width: input.width,
    height: input.height,
    rev,
    ...(input.title ? { title: input.title } : {}),
    ...(input.caption ? { caption: input.caption } : {}),
    ...(input.camera ? { camera: input.camera } : {}),
    source: "viewport",
    ...(input.setAsPreview ? { setAsPreview: true } : {}),
  });
  if (!r.ok) return { ok: false, error: r.what };
  s.setDoc({ ...doc, project: r.project, changed: true });
  return { ok: true, id: r.screenshot.id };
}

export function removeOpenDesignScreenshot(id: string): boolean {
  const s = useStore.getState();
  const doc = s.doc;
  if (!doc.project) return false;
  const r = removeScreenshot(doc.project, id);
  if (!r.ok) return false;
  s.setDoc({ ...doc, project: r.project, changed: true });
  return true;
}

export function pinOpenDesignPreview(id: string): boolean {
  const s = useStore.getState();
  const doc = s.doc;
  if (!doc.project) return false;
  const r = setPreviewScreenshot(doc.project, id);
  if (!r.ok) return false;
  s.setDoc({ ...doc, project: r.project, changed: true });
  return true;
}

export function resetOpenDesignAutoPreview(): void {
  const s = useStore.getState();
  const doc = s.doc;
  if (!doc.project) return;
  s.setDoc({ ...doc, project: setAutoPreview(doc.project), changed: true });
}

export { DROPBOX_BACKEND_ID, GDRIVE_BACKEND_ID, GITHUB_BACKEND_ID, ONEDRIVE_BACKEND_ID, OPFS_BACKEND_ID, S3_BACKEND_ID, entryDigests };
