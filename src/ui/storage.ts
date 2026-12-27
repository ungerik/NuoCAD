// UI storage integration (docs/plans/2026-12-21-file-storage.md, Decisions D1–D5):
//   - Registers web storage backends in one StorageRegistry with Browser OPFS as the default web backend
//   - Stores backend config through `appStorage()` / `onStorageChanged()` (`nuocad.storage.v1`), honoring
//     `mountNuoCAD`'s `storage: null` option and keeping tokens/secrets in memory unless `rememberCredentials` is on
//   - Bridges `load` / `save` / `readPreview` with the Zustand store (`useStore`), session recorder, and screenshots

import { create } from "zustand";
import { assetsOf, newProject, type Project } from "../project/container";
import { createIgnoreMatcher, NUOCAD_IGNORE_FILE } from "../project/ignore";
import {
  addScreenshot,
  applyAutoPreview,
  removeScreenshot,
  setAutoPreview,
  setPreviewScreenshot,
  type ScreenshotCamera,
} from "../project/screenshots";
import {
  entriesToProject,
  entryDigests,
  isManagedProjectPath,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  orderEntriesForWrite,
  PREVIEW_FILE,
  projectToEntries,
} from "../project/tree";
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
  StorageError,
  StorageRegistry,
  type CreateGitHubRepoInput,
  type ProjectLocator,
  type SavedState,
  type SaveOptions,
  type S3Credentials,
  type StorageErrorCode,
} from "../storage/index";
import { cloudTokensOf, SIGN_IN_PROVIDERS, type CloudTokens, type SignInProvider } from "../storage/signIn";
import { errorText } from "../util/error";
import { renewSignIn, signInTo } from "./cloudSignIn";
import { designName, openNow, dropChanges, linksReplaced } from "./file";
import { registerStorageHooks, useStorageDialog } from "./dialogs/storageState";
import type { DesktopSecrets } from "../electron/api.js";
import { desktop } from "./desktop";
import { appStorage, onStorageChanged, watchStorage } from "./prefs";
import { endTool } from "./sketch/tools";
import { reloadOnHotUpdate } from "./hot";
import { onDesignLeft, REPLAYING, useStore } from "./store";
import { logIdOf, recorder } from "./track";
import { voiceBusy } from "./voice";

export const STORAGE_SETTINGS_KEY = "nuocad.storage.v1";

export interface StorageSettings {
  /** When false, API tokens and S3 secret keys stay in memory only. The default: off in a browser, which could only keep
   *  them unencrypted, on in the desktop edition, which keeps them in the keychain. */
  readonly rememberCredentials: boolean;
  readonly githubToken: string;
  readonly dropboxToken: string;
  readonly gdriveToken: string;
  readonly onedriveToken: string;
  /** Signed in to a service (cloudSignIn.ts): used before a pasted token, and kept as the tokens are. */
  readonly dropboxSignIn: CloudTokens | null;
  readonly onedriveSignIn: CloudTokens | null;
  readonly gdriveSignIn: CloudTokens | null;
  readonly githubSignIn: CloudTokens | null;
  readonly s3: S3Credentials;
}

/** Where the settings hold each service's sign-in, and its pasted token. */
export const SIGN_IN_KEYS = { dropbox: "dropboxSignIn", onedrive: "onedriveSignIn", gdrive: "gdriveSignIn", github: "githubSignIn" } as const satisfies Record<SignInProvider, keyof StorageSettings>;
export const TOKEN_KEYS = { dropbox: "dropboxToken", onedrive: "onedriveToken", gdrive: "gdriveToken", github: "githubToken" } as const satisfies Record<SignInProvider, keyof StorageSettings>;

const DEFAULT_SETTINGS: StorageSettings = {
  rememberCredentials: false,
  githubToken: "",
  dropboxToken: "",
  gdriveToken: "",
  onedriveToken: "",
  dropboxSignIn: null,
  onedriveSignIn: null,
  gdriveSignIn: null,
  githubSignIn: null,
  s3: { endpoint: "", bucket: "", region: "auto", accessKeyId: "", secretAccessKey: "", prefix: "" },
};

/** The settings where none are stored: the desktop edition remembers, as its keychain encrypts what is kept. */
const freshSettings = (): StorageSettings => ({ ...DEFAULT_SETTINGS, rememberCredentials: keychain() !== null });

/** The stored text this page last read or wrote: any other is another tab's. */
let storedText: string | null = null;

/** The settings' text in storage, or null when there is none or it can't be read. */
function readStored(): string | null {
  try {
    return appStorage()?.getItem(STORAGE_SETTINGS_KEY) ?? null;
  } catch {
    return null;
  }
}

function readSettings(raw = readStored()): StorageSettings {
  storedText = raw;
  try {
    if (!raw) return freshSettings();
    const p = JSON.parse(raw) as Partial<StorageSettings>;
    const remember = typeof p.rememberCredentials === "boolean" ? p.rememberCredentials : keychain() !== null;
    const s3Raw = (p.s3 ?? {}) as Partial<S3Credentials>;
    return {
      rememberCredentials: remember,
      githubToken: remember && typeof p.githubToken === "string" ? p.githubToken : "",
      dropboxToken: remember && typeof p.dropboxToken === "string" ? p.dropboxToken : "",
      gdriveToken: remember && typeof p.gdriveToken === "string" ? p.gdriveToken : "",
      onedriveToken: remember && typeof p.onedriveToken === "string" ? p.onedriveToken : "",
      dropboxSignIn: remember ? cloudTokensOf(p.dropboxSignIn) : null,
      onedriveSignIn: remember ? cloudTokensOf(p.onedriveSignIn) : null,
      gdriveSignIn: remember ? cloudTokensOf(p.gdriveSignIn) : null,
      githubSignIn: remember ? cloudTokensOf(p.githubSignIn) : null,
      s3: {
        endpoint: typeof s3Raw.endpoint === "string" ? s3Raw.endpoint : "",
        bucket: typeof s3Raw.bucket === "string" ? s3Raw.bucket : "",
        region: typeof s3Raw.region === "string" && s3Raw.region ? s3Raw.region : "auto",
        accessKeyId: remember && typeof s3Raw.accessKeyId === "string" ? s3Raw.accessKeyId : "",
        secretAccessKey: remember && typeof s3Raw.secretAccessKey === "string" ? s3Raw.secretAccessKey : "",
        prefix: typeof s3Raw.prefix === "string" ? s3Raw.prefix : "",
      },
    };
  } catch {
    return freshSettings();
  }
}

/** The desktop edition's keychain for the remembered credentials (src/electron/secrets.ts), or null in a browser. */
function keychain(): DesktopSecrets | null {
  return desktop()?.secrets ?? null;
}

/** What the Remember checkbox says: where remembered credentials go in this edition. */
export function rememberLabel(): string {
  return keychain() ? "Remember tokens in this computer's keychain" : "Remember tokens in browser storage";
}

/** The credentials of `s` as the keychain keeps them, or null when there are none. */
function secretsText(s: StorageSettings): string | null {
  const v = { githubToken: s.githubToken, dropboxToken: s.dropboxToken, gdriveToken: s.gdriveToken, onedriveToken: s.onedriveToken, dropboxSignIn: s.dropboxSignIn, onedriveSignIn: s.onedriveSignIn, gdriveSignIn: s.gdriveSignIn, githubSignIn: s.githubSignIn, s3AccessKeyId: s.s3.accessKeyId, s3SecretAccessKey: s.s3.secretAccessKey };
  return Object.values(v).some(Boolean) ? JSON.stringify(v) : null;
}

/** `s` with the credentials the keychain kept, where `s` has none of its own (one typed meanwhile wins). */
function withSecrets(s: StorageSettings, text: string): StorageSettings {
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return s;
  }
  const pick = (own: string, k: string) => own || (typeof p[k] === "string" ? (p[k] as string) : "");
  return {
    ...s,
    githubToken: pick(s.githubToken, "githubToken"),
    dropboxToken: pick(s.dropboxToken, "dropboxToken"),
    gdriveToken: pick(s.gdriveToken, "gdriveToken"),
    onedriveToken: pick(s.onedriveToken, "onedriveToken"),
    dropboxSignIn: s.dropboxSignIn ?? cloudTokensOf(p["dropboxSignIn"]),
    onedriveSignIn: s.onedriveSignIn ?? cloudTokensOf(p["onedriveSignIn"]),
    gdriveSignIn: s.gdriveSignIn ?? cloudTokensOf(p["gdriveSignIn"]),
    githubSignIn: s.githubSignIn ?? cloudTokensOf(p["githubSignIn"]),
    s3: { ...s.s3, accessKeyId: pick(s.s3.accessKeyId, "s3AccessKeyId"), secretAccessKey: pick(s.s3.secretAccessKey, "s3SecretAccessKey") },
  };
}

/** How often the keychain was read: only the newest read counts. */
let secretsReads = 0;
/** The text the keychain was last asked to keep (undefined: not asked yet this session). */
let keptSecrets: string | null | undefined;
/** The newest text to keep, while a keep is under way: the ones typed in between are skipped, never written late. */
let pendingSecrets: { readonly text: string | null } | null = null;
let keepingSecrets = false;

/** Keeps `text` in the keychain (null: forgets it), one write at a time, the newest last. */
function keepSecrets(box: DesktopSecrets, text: string | null): void {
  pendingSecrets = { text };
  if (keepingSecrets) return;
  keepingSecrets = true;
  void (async () => {
    try {
      while (pendingSecrets) {
        const next = pendingSecrets.text;
        pendingSecrets = null;
        if (next === keptSecrets) continue;
        keptSecrets = next;
        try {
          const state = await box.save(next);
          if (state.problem) useStore.getState().say(state.problem, true);
        } catch (e) {
          useStore.getState().say(`The credentials could not be kept: ${errorText(e)}`, true);
        }
      }
    } finally {
      keepingSecrets = false;
    }
  })();
}

/** What this page knows of the keychain's credentials: all of them, nothing yet as they are being read, or nothing as they
 *  could not be read. Until it knows them it writes none over them. */
let secretsRead: "done" | "reading" | "failed" = "done";
/** The newest read of the keychain, which a service's credentials wait for (a system dialog may hold it up). */
let readingSecrets: Promise<void> = Promise.resolve();

function persistSettings(s: StorageSettings): void {
  const box = keychain();
  // The desktop edition keeps remembered credentials in the keychain, so its localStorage never holds them.
  if (box) {
    if (!s.rememberCredentials) keepSecrets(box, null);
    else if (secretsRead === "done") keepSecrets(box, secretsText(s));
    // New credentials after a failed read: the kept ones are read once more, to keep both.
    else if (secretsRead === "failed" && secretsText(s) !== null) queueMicrotask(() => void loadRememberedSecrets(true));
  }
  try {
    const storage = appStorage();
    if (!storage) return;
    // Only persist tokens / secret keys when `rememberCredentials` says so (in the browser the user ticked it), and in the
    // browser only: the desktop edition's are in the keychain.
    const toStore: StorageSettings =
      s.rememberCredentials && !box
        ? s
        : {
            rememberCredentials: s.rememberCredentials,
            githubToken: "",
            dropboxToken: "",
            gdriveToken: "",
            onedriveToken: "",
            dropboxSignIn: null,
            onedriveSignIn: null,
            gdriveSignIn: null,
            githubSignIn: null,
            s3: {
              endpoint: s.s3.endpoint,
              bucket: s.s3.bucket,
              region: s.s3.region,
              accessKeyId: "",
              secretAccessKey: "",
              prefix: s.s3.prefix ?? "",
            },
          };
    storage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(toStore));
    storedText = readStored();
  } catch {
    // Ignore storage quota or disabled storage
  }
}

const sameSignIn = (a: CloudTokens | null, b: CloudTokens | null): boolean => a?.accessToken === b?.accessToken && a?.refreshToken === b?.refreshToken && a?.expiresAt === b?.expiresAt;

/** Takes up what another tab of the browser edition stored since this one last read or wrote, so that writing this tab's
 *  settings doesn't bring back a sign-in ended there, or credentials told there not to be remembered. Credentials that
 *  are only in this tab's memory stay. */
function takeUpOtherTabs(raw: string | null = readStored()): void {
  // Taken away (the site's data cleared): this tab keeps its own, as the preferences do.
  if (raw === null || raw === storedText || keychain()) return;
  const own = useStorageUI.getState().settings;
  const theirs = readSettings(raw);
  /** Whether they replace this tab's credentials, or only fill in for those it has none of. */
  const replace = theirs.rememberCredentials && own.rememberCredentials;
  const text = (mine: string, stored: string) => (replace ? stored : mine || stored);
  // An unchanged sign-in stays the same object: a renewal under way knows it by that.
  const signIn = (mine: CloudTokens | null, stored: CloudTokens | null) => (sameSignIn(mine, stored) || (!replace && mine) ? mine : stored);
  useStorageUI.setState({
    settings: {
      rememberCredentials: theirs.rememberCredentials,
      githubToken: text(own.githubToken, theirs.githubToken),
      dropboxToken: text(own.dropboxToken, theirs.dropboxToken),
      gdriveToken: text(own.gdriveToken, theirs.gdriveToken),
      onedriveToken: text(own.onedriveToken, theirs.onedriveToken),
      dropboxSignIn: signIn(own.dropboxSignIn, theirs.dropboxSignIn),
      onedriveSignIn: signIn(own.onedriveSignIn, theirs.onedriveSignIn),
      gdriveSignIn: signIn(own.gdriveSignIn, theirs.gdriveSignIn),
      githubSignIn: signIn(own.githubSignIn, theirs.githubSignIn),
      s3: { ...theirs.s3, accessKeyId: text(own.s3.accessKeyId, theirs.s3.accessKeyId), secretAccessKey: text(own.s3.secretAccessKey, theirs.s3.secretAccessKey) },
    },
  });
}

/** The desktop edition, at start and when the preferences storage changes: the credentials the keychain remembers come
 *  back, and any an earlier build left in localStorage move to the keychain (persistSettings writes both). When they
 *  can't be read, the keychain is left as it is and the user told. `again`: new credentials are waiting to be kept, so
 *  they replace what still can't be read. */
export function loadRememberedSecrets(again = false): Promise<void> {
  const read = readRememberedSecrets(again);
  readingSecrets = read;
  return read;
}

async function readRememberedSecrets(again: boolean): Promise<void> {
  const box = keychain();
  secretsRead = "done";
  if (!box) return;
  // Not remembered: nothing stays in the keychain or in localStorage (an earlier build may have left some there).
  if (!useStorageUI.getState().settings.rememberCredentials) return persistSettings(useStorageUI.getState().settings);
  secretsRead = "reading";
  const read = ++secretsReads;
  const { text, problem } = await box.load().catch((e: unknown) => ({ text: null, problem: `The remembered sign-ins could not be read: ${errorText(e)}` }));
  if (read !== secretsReads) return; // the storage changed meanwhile: a newer read is under way
  if (problem && !again) {
    secretsRead = "failed";
    return useStore.getState().say(problem, true);
  }
  secretsRead = "done";
  const s = useStorageUI.getState().settings;
  if (!s.rememberCredentials) return; // unticked meanwhile: forgotten
  const merged = text ? withSecrets(s, text) : s;
  if (text) keptSecrets = text;
  useStorageUI.setState((u) => ({ settings: merged, credentialsRead: u.credentialsRead + (text ? 1 : 0) }));
  persistSettings(merged);
}

export interface StorageUIState {
  readonly dialog: "save" | "load" | null;
  readonly activeBackend: string;
  readonly currentSaved: SavedState | null;
  readonly settings: StorageSettings;
  /** Rises when remembered credentials came back from the keychain: a dialog open already lists what they reach. */
  readonly credentialsRead: number;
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
  credentialsRead: 0,
  openSaveDialog(backend) {
    useStorageDialog.setState({ dialog: "save" });
    set({ dialog: "save", ...(backend ? { activeBackend: backend } : {}) });
  },
  openLoadDialog(backend) {
    useStorageDialog.setState({ dialog: "load" });
    set({ dialog: "load", ...(backend ? { activeBackend: backend } : {}) });
  },
  closeStorageDialog() {
    useStorageDialog.setState({ dialog: null });
    set({ dialog: null });
  },
  setActiveBackend(id) {
    set({ activeBackend: id });
  },
  setCurrentSaved(currentSaved) {
    set({ currentSaved });
  },
  updateSettings(patch) {
    takeUpOtherTabs();
    const next: StorageSettings = {
      ...get().settings,
      ...patch,
      s3: { ...get().settings.s3, ...(patch.s3 ?? {}) },
    };
    persistSettings(next);
    set({ settings: next });
  },
}));

// Honor `configurePrefsStorage` (including `storage: null` for embedding hosts); the desktop edition's remembered
// credentials come from its keychain.
let unwatchStored: (() => void) | null = null;
function watchStored(): void {
  unwatchStored?.();
  const storage = appStorage();
  unwatchStored = storage && watchStorage(storage, STORAGE_SETTINGS_KEY, takeUpOtherTabs);
}
onStorageChanged(() => {
  useStorageUI.setState({ settings: readSettings() });
  watchStored();
  void loadRememberedSecrets();
});
watchStored();
void loadRememberedSecrets();

/** An access token is renewed this long before it ends, so one handed out lasts through a slow upload. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** The renewals under way, by the sign-in they renew: a list and its previews ask at once. */
const renewing = new Map<CloudTokens, Promise<CloudTokens>>();

/** New tokens for `signIn`, kept in its place, from one request for all who ask. */
function renewed(provider: SignInProvider, signIn: CloudTokens, refreshToken: string): Promise<CloudTokens> {
  const under = renewing.get(signIn);
  if (under) return under;
  const key = SIGN_IN_KEYS[provider];
  const renewal = renewSignIn(provider, refreshToken).then((tokens) => {
    takeUpOtherTabs();
    // Disconnected, or connected to another account, while it was renewed: these are not wanted any more.
    if (useStorageUI.getState().settings[key] === signIn) useStorageUI.getState().updateSettings({ [key]: tokens });
    return tokens;
  });
  renewing.set(signIn, renewal);
  const done = () => void renewing.delete(signIn);
  renewal.then(done, done);
  return renewal;
}

/** The access token for a service: the sign-in's, renewed when it ends, else the pasted one, else null. */
export async function cloudToken(provider: SignInProvider): Promise<string | null> {
  const key = SIGN_IN_KEYS[provider];
  await readingSecrets;
  takeUpOtherTabs();
  const now = useStorageUI.getState().settings;
  const signIn = now[key];
  if (!signIn) return now[TOKEN_KEYS[provider]] || null;
  if (signIn.expiresAt - RENEW_BEFORE_MS > Date.now()) return signIn.accessToken;
  const { label } = SIGN_IN_PROVIDERS[provider];
  /** The sign-in is over: forgotten, unless it was replaced meanwhile. */
  const ended = (cause?: unknown): StorageError => {
    takeUpOtherTabs();
    if (useStorageUI.getState().settings[key] === signIn) useStorageUI.getState().updateSettings({ [key]: null });
    return new StorageError("Unauthorized", `Your ${label} sign-in has ended. Connect to ${label} again under File › Save As… or Open….`, { cause });
  };
  if (!signIn.refreshToken) {
    if (signIn.expiresAt > Date.now()) return signIn.accessToken;
    throw ended();
  }
  try {
    await renewed(provider, signIn, signIn.refreshToken);
  } catch (e) {
    if (e instanceof StorageError && e.code === "Unauthorized") throw ended(e);
    // It could not be renewed now (offline), but may have a few minutes left.
    if (signIn.expiresAt > Date.now() && useStorageUI.getState().settings[key] === signIn) return signIn.accessToken;
    throw e;
  }
  return useStorageUI.getState().settings[key]?.accessToken ?? null;
}

/** Signs in to a service (cloudSignIn.ts) and keeps the sign-in as the settings say. Called from a click. */
export async function connectCloud(provider: SignInProvider, signal: AbortSignal, onCode?: (userCode: string) => void): Promise<void> {
  const tokens = await signInTo(provider, signal, onCode);
  useStorageUI.getState().updateSettings({ [SIGN_IN_KEYS[provider]]: tokens, [TOKEN_KEYS[provider]]: "" });
}

/** Whether there is a sign-in or a pasted token for a service. */
export function cloudConnected(s: StorageSettings, provider: SignInProvider): boolean {
  return s[SIGN_IN_KEYS[provider]] !== null || s[TOKEN_KEYS[provider]] !== "";
}

/** Has Dropbox end a sign-in, for which it takes an access token that still holds. */
async function endDropboxSignIn(signIn: CloudTokens): Promise<void> {
  try {
    const holds = !signIn.refreshToken || signIn.expiresAt - RENEW_BEFORE_MS > Date.now();
    const { accessToken } = holds ? signIn : await renewed("dropbox", signIn, signIn.refreshToken!);
    const res = await fetch("https://api.dropboxapi.com/2/auth/token/revoke", { method: "POST", headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok && res.status !== 401) throw new Error(`HTTP ${res.status}`); // 401: it had ended already
  } catch (e) {
    if (e instanceof StorageError && e.code === "Unauthorized") return; // the same
    useStore.getState().say(`NuoCAD forgot your Dropbox sign-in, but could not tell Dropbox to end it (${errorText(e)}). To end it there too, disconnect NuoCAD in your Dropbox settings, under Connected apps.`, true);
  }
}

/** Forgets a service's sign-in here. Dropbox is also told to end it. Microsoft offers apps no way to, GitHub only
 *  ones with a secret, and Google would end NuoCAD's access for the person's other computers too. */
export function disconnectCloud(provider: SignInProvider): void {
  const signIn = useStorageUI.getState().settings[SIGN_IN_KEYS[provider]];
  useStorageUI.getState().updateSettings({ [SIGN_IN_KEYS[provider]]: null, [TOKEN_KEYS[provider]]: "" });
  if (signIn && provider === "dropbox") void endDropboxSignIn(signIn);
}

let registry: StorageRegistry | null = null;
let githubSingleton: GitHubBackend | null = null;

/** Shared web storage registry (Browser OPFS default + GitHub, Dropbox, Google Drive, OneDrive, S3). */
export function getStorageRegistry(): StorageRegistry {
  if (registry) return registry;
  const r = new StorageRegistry();
  r.register(new OpfsBackend(), { isDefault: true });
  githubSingleton = new GitHubBackend({ getToken: () => cloudToken("github") });
  r.register(githubSingleton);
  r.register(new DropboxBackend({ getToken: () => cloudToken("dropbox") }));
  r.register(new GoogleDriveBackend({ getToken: () => cloudToken("gdrive") }));
  r.register(new OneDriveBackend({ getToken: () => cloudToken("onedrive") }));
  r.register(new S3Backend({ getConfig: async () => (await readingSecrets, useStorageUI.getState().settings.s3) }));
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
export async function buildCurrentProject(options?: {
  readonly previewPng?: Uint8Array | null | undefined;
  readonly includeSessions?: boolean | undefined;
}): Promise<{ readonly ok: true; readonly project: Project; readonly revision: number } | { readonly ok: false; readonly error: string }> {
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

export type BackendSaveResult =
  | { readonly ok: true; readonly saved: SavedState }
  | { readonly ok: false; readonly error: string; readonly code?: StorageErrorCode | undefined };

const MAX_IGNORE_BYTES = 64 * 1024;
let backendSaveQueue: Promise<unknown> = Promise.resolve();

function serializeBackendSave<T>(fn: () => Promise<T>): Promise<T> {
  const next = backendSaveQueue.then(fn, fn);
  backendSaveQueue = next.catch(() => undefined);
  return next;
}

function sameLocator(a: ProjectLocator, b: ProjectLocator): boolean {
  if (a.backend !== b.backend) return false;
  const aId = a.params["fileId"] ?? a.params["itemId"];
  const bId = b.params["fileId"] ?? b.params["itemId"];
  if (typeof aId === "string" && typeof bId === "string" && aId && bId) return aId === bId;
  return a.displayPath === b.displayPath;
}

function mergeMeanwhileProject(origProject: Project | null, savedProject: Project): { readonly project: Project; readonly meanwhile: boolean } {
  const latest = useStore.getState().doc.project;
  const meanwhile = latest !== origProject && latest !== null;
  if (!meanwhile) return { project: savedProject, meanwhile: false };
  // Start from `latest.files` so voice notes, screenshots, or assets deleted mid-save are NEVER resurrected; only
  // carry over session tracks produced by this save and `preview.png` when untouched meanwhile.
  const mergedFiles = new Map(latest.files);
  for (const [name, bytes] of savedProject.files) {
    if (name.startsWith("sessions/")) mergedFiles.set(name, bytes);
  }
  const latestPreview = latest.files.get(PREVIEW_FILE);
  const origPreview = origProject?.files.get(PREVIEW_FILE);
  if (latestPreview === origPreview && savedProject.files.has(PREVIEW_FILE)) {
    mergedFiles.set(PREVIEW_FILE, savedProject.files.get(PREVIEW_FILE)!);
  }
  return { project: { ...latest, log: savedProject.log, files: mergedFiles }, meanwhile: true };
}

/** Whether a design is kept at `locator` already, for the backends that would replace it without asking (Dropbox and
 *  OneDrive refuse by themselves, Google Drive adds a second file, GitHub adds a commit). */
async function isTaken(locator: ProjectLocator): Promise<boolean> {
  if (locator.backend !== OPFS_BACKEND_ID && locator.backend !== S3_BACKEND_ID) return false;
  try {
    const there = await getStorageRegistry().get(locator.backend)?.list?.(locator.backend === S3_BACKEND_ID ? { prefix: locator.params["key"] } : undefined);
    return there?.some((x) => sameLocator(x.locator, locator)) ?? false;
  } catch (e) {
    if (e instanceof StorageError && e.code === "Forbidden") return false; // S3 keys that may write a bucket but not list it
    throw e;
  }
}

/** Saves the open design through a registered StorageBackend (OPFS, GitHub, Dropbox, Google Drive, OneDrive, S3). */
export function saveDesignToBackend(
  locator: ProjectLocator,
  options?: SaveOptions & { readonly previewPng?: Uint8Array | null | undefined },
): Promise<BackendSaveResult> {
  return serializeBackendSave(async () => {
    const s = useStore.getState();
    const includeSessions = options?.includeSessions ?? locator.backend !== GITHUB_BACKEND_ID;
    const built = await buildCurrentProject({ previewPng: options?.previewPng, includeSessions });
    if (!built.ok) {
      s.say(`Save: ${built.error}`, true);
      return built;
    }
    const design = openNow();
    const origProject = useStore.getState().doc.project;
    const prev = useStorageUI.getState().currentSaved;
    const sameTarget = prev && sameLocator(prev.locator, locator);
    const previous = options?.previous ?? (sameTarget ? { revisionToken: prev.revisionToken, entryDigests: prev.entryDigests } : undefined);
    const taken = `There is already a design at ${locator.displayPath}`;
    try {
      if (!previous && !options?.force && (await isTaken(locator))) throw new StorageError("Conflict", taken);
      const saved = await getStorageRegistry().save(locator, built.project, {
        ...options,
        includeSessions,
        previous,
      });
      if (openNow() !== design) {
        s.say(`Saved ${saved.locator.displayPath}; another design was opened meanwhile and keeps its own file`);
        return { ok: true, saved };
      }
      const { project: kept, meanwhile } = mergeMeanwhileProject(origProject, built.project);
      useStorageUI.getState().setCurrentSaved(saved);
      useStore.getState().setDoc({
        name: designName(saved.locator.displayName),
        savedRevision: built.revision,
        project: kept,
        handle: null,
        ...(meanwhile ? { changed: true } : {}),
      });
      const warn = saved.warnings?.length ? ` (${saved.warnings.join("; ")})` : "";
      s.say(`Saved ${saved.locator.displayPath}${warn}`);
      return { ok: true, saved };
    } catch (e) {
      const cloud = locator.backend === DROPBOX_BACKEND_ID || locator.backend === ONEDRIVE_BACKEND_ID;
      const msg = cloud && !previous && e instanceof StorageError && e.code === "Conflict" ? taken : errorText(e);
      s.say(`Save: ${msg}`, true);
      return { ok: false, error: msg, ...(e instanceof StorageError ? { code: e.code } : {}) };
    }
  });
}

/** Creates a new GitHub repository with template files and saves the open design into it (Decision D3). */
export function createGitHubRepoAndSaveDesign(
  input: CreateGitHubRepoInput,
  options?: { readonly previewPng?: Uint8Array | null | undefined },
): Promise<BackendSaveResult> {
  return serializeBackendSave(async () => {
    const s = useStore.getState();
    const built = await buildCurrentProject({ previewPng: options?.previewPng, includeSessions: input.includeSessions ?? false });
    if (!built.ok) {
      s.say(`Save: ${built.error}`, true);
      return built;
    }
    const design = openNow();
    const origProject = useStore.getState().doc.project;
    try {
      const saved = await getGitHubBackend().createRepoAndSave(input, built.project);
      if (openNow() !== design) {
        s.say(`Created ${saved.locator.displayPath}; another design was opened meanwhile and keeps its own file`);
        return { ok: true, saved };
      }
      const { project: kept, meanwhile } = mergeMeanwhileProject(origProject, built.project);
      useStorageUI.getState().setCurrentSaved(saved);
      useStore.getState().setDoc({
        name: designName(saved.locator.displayName),
        savedRevision: built.revision,
        project: kept,
        handle: null,
        ...(meanwhile ? { changed: true } : {}),
      });
      s.say(`Created ${saved.locator.displayPath}`);
      return { ok: true, saved };
    } catch (e) {
      const msg = errorText(e);
      s.say(`GitHub: ${msg}`, true);
      return { ok: false, error: msg, ...(e instanceof StorageError ? { code: e.code } : {}) };
    }
  });
}

/** Loads a design from any registered StorageBackend into the open runtime (confirming before discarding unsaved edits). */
export async function loadDesignFromBackend(
  locator: ProjectLocator,
  options?: { readonly skipConfirm?: boolean | undefined },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  if (s.replay) {
    s.say(`Load: ${REPLAYING}`, true);
    return { ok: false, error: REPLAYING };
  }
  if (!options?.skipConfirm && !(await dropChanges("Load"))) {
    return { ok: false, error: "cancelled" };
  }
  const revision = useStore.getState().snapshot?.state.revision;
  const doc = useStore.getState().doc;
  try {
    const loaded = await getStorageRegistry().load(locator);
    // Re-check live page state after async I/O so edits/replays started meanwhile are not silently discarded.
    await useStore.getState().settled();
    if (useStore.getState().replay) {
      s.say(`Load: ${REPLAYING}`, true);
      return { ok: false, error: REPLAYING };
    }
    const changed = useStore.getState().snapshot?.state.revision !== revision || useStore.getState().doc !== doc || voiceBusy();
    if (changed && !options?.skipConfirm && !(await dropChanges("Load"))) {
      return { ok: false, error: "cancelled" };
    }
    endTool();
    const r = await s.replaceDocument({ kind: "open", log: loaded.project.log, assets: assetsOf(loaded.project) });
    if (!r.ok) {
      s.say(`Load ${locator.displayName}: ${r.error.what}`, true);
      return { ok: false, error: r.error.what };
    }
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
    linksReplaced(loaded.project.log);
    return { ok: true };
  } catch (e) {
    const msg = errorText(e);
    s.say(`Load: ${msg}`, true);
    return { ok: false, error: msg };
  }
}

interface BrowserDirHandle {
  readonly name: string;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<BrowserDirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{
    getFile(): Promise<{ size?: number; arrayBuffer(): Promise<ArrayBuffer> }>;
    createWritable(): Promise<{ write(b: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
  }>;
  removeEntry?(name: string, o?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterableIterator<
    [
      string,
      {
        kind: "file" | "directory";
        name: string;
        getFile?: () => Promise<{ size?: number; arrayBuffer(): Promise<ArrayBuffer> }>;
        entries?: () => AsyncIterableIterator<unknown>;
      },
    ]
  >;
}

/** Loads an unpacked project directory in Chromium via `showDirectoryPicker` (respecting dotfiles, `.nuocad-ignore`,
 *  unsaved-changes confirmation, and project size/entry bounds). */
export async function loadLocalDirectoryInBrowser(): Promise<boolean> {
  const w = globalThis as unknown as {
    showDirectoryPicker?: (o?: unknown) => Promise<BrowserDirHandle>;
  };
  const s = useStore.getState();
  if (s.replay) return s.say(`Load Folder: ${REPLAYING}`, true), false;
  if (!w.showDirectoryPicker) {
    s.say("Load Folder: directory picker is supported in Chromium browsers and the Electron desktop app", true);
    return false;
  }
  if (!(await dropChanges("Load Folder"))) return false;
  const revision = useStore.getState().snapshot?.state.revision;
  const doc = useStore.getState().doc;
  try {
    const dir = await w.showDirectoryPicker({ id: "nuocad-project-dir", mode: "readwrite" });
    let ignoreFileText: string | null = null;
    try {
      const ih = await dir.getFileHandle(NUOCAD_IGNORE_FILE);
      const igFile = await ih.getFile();
      if (typeof igFile.size !== "number" || igFile.size <= MAX_IGNORE_BYTES) {
        const raw = new Uint8Array(await igFile.arrayBuffer());
        if (raw.length <= MAX_IGNORE_BYTES) ignoreFileText = new TextDecoder().decode(raw);
      }
    } catch {
      ignoreFileText = null;
    }
    const matcher = createIgnoreMatcher({ ignoreFileText });
    const entries = new Map<string, Uint8Array>();
    let totalBytes = 0;
    const walk = async (handle: BrowserDirHandle, prefix: string): Promise<void> => {
      for await (const [name, child] of handle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const isDir = child.kind === "directory";
        if (matcher.ignores(rel, isDir)) continue;
        if (isDir) {
          await walk(child as unknown as BrowserDirHandle, rel);
        } else if (child.getFile) {
          if (entries.size >= MAX_ENTRIES) {
            throw new StorageError("TooLarge", `directory has more than the ${MAX_ENTRIES} files a project may hold`);
          }
          const file = await child.getFile();
          if (typeof file.size === "number" && file.size > MAX_PART_BYTES) {
            throw new StorageError("TooLarge", `${rel} is ${file.size} bytes, more than the ${MAX_PART_BYTES} a part may be`);
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (bytes.length > MAX_PART_BYTES) {
            throw new StorageError("TooLarge", `${rel} is ${bytes.length} bytes, more than the ${MAX_PART_BYTES} a part may be`);
          }
          totalBytes += bytes.length;
          if (totalBytes > MAX_TOTAL_BYTES) {
            throw new StorageError("TooLarge", `directory exceeds the ${MAX_TOTAL_BYTES}-byte project limit`);
          }
          entries.set(rel, bytes);
        }
      }
    };
    await walk(dir, "");
    const read = entriesToProject(entries);
    if (!read.ok) return s.say(`Load Folder ${dir.name}: ${read.error.code}: ${read.error.what}`, true), false;
    await useStore.getState().settled();
    if (useStore.getState().replay) return s.say(`Load Folder: ${REPLAYING}`, true), false;
    const changed = useStore.getState().snapshot?.state.revision !== revision || useStore.getState().doc !== doc || voiceBusy();
    if (changed && !(await dropChanges("Load Folder"))) return false;
    endTool();
    const r = await s.replaceDocument({ kind: "open", log: read.project.log, assets: assetsOf(read.project) });
    if (!r.ok) return s.say(`Load Folder ${dir.name}: ${r.error.what}`, true), false;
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
    linksReplaced(read.project.log);
    return true;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return false;
    s.say(`Load Folder: ${errorText(e)}`, true);
    return false;
  }
}

/** Saves the open design as an unpacked directory in Chromium via `showDirectoryPicker` (writes `assets/*` first,
 *  `log.jsonl` and `manifest.json` last, aborts stream on failure, and cleans up stale non-ignored files). */
export async function saveLocalDirectoryInBrowser(previewPng?: Uint8Array | null): Promise<boolean> {
  const w = globalThis as unknown as {
    showDirectoryPicker?: (o?: unknown) => Promise<BrowserDirHandle>;
  };
  const s = useStore.getState();
  if (!w.showDirectoryPicker) {
    s.say("Save Folder: directory picker is supported in Chromium browsers and the Electron desktop app", true);
    return false;
  }
  const built = await buildCurrentProject({ previewPng });
  if (!built.ok) return s.say(`Save Folder: ${built.error}`, true), false;
  const design = openNow();
  const origProject = useStore.getState().doc.project;
  try {
    const dir = await w.showDirectoryPicker({ id: "nuocad-project-dir", mode: "readwrite" });
    // Confirm before writing into a non-empty folder that isn't already a NuoCAD project directory.
    if (typeof dir.entries === "function" && typeof globalThis.confirm === "function") {
      let hasAny = false;
      let hasManifest = false;
      let hasLog = false;
      for await (const [name] of dir.entries()) {
        hasAny = true;
        if (name === MANIFEST_FILE) hasManifest = true;
        if (name === LOG_FILE) hasLog = true;
      }
      if (hasAny && !(hasManifest && hasLog)) {
        const ok = globalThis.confirm(
          `Save Folder: "${dir.name}" already contains files and is not a NuoCAD project folder. Write project files into it anyway?`,
        );
        if (!ok) return false;
      }
    }
    let ignoreFileText: string | null = null;
    try {
      const ih = await dir.getFileHandle(NUOCAD_IGNORE_FILE);
      const igFile = await ih.getFile();
      if (typeof igFile.size !== "number" || igFile.size <= MAX_IGNORE_BYTES) {
        const raw = new Uint8Array(await igFile.arrayBuffer());
        if (raw.length <= MAX_IGNORE_BYTES) ignoreFileText = new TextDecoder().decode(raw);
      }
    } catch {
      ignoreFileText = null;
    }
    const matcher = createIgnoreMatcher({ ignoreFileText });
    const entries = projectToEntries(built.project, undefined, { maxPngCompression: true });
    const ordered = orderEntriesForWrite(entries.keys());
    for (const rel of ordered) {
      const parts = rel.split("/");
      let cur = dir;
      for (let i = 0; i < parts.length - 1; i++) cur = await cur.getDirectoryHandle(parts[i]!, { create: true });
      const fh = await cur.getFileHandle(parts.at(-1)!, { create: true });
      const wr = await fh.createWritable();
      try {
        await wr.write(entries.get(rel)!);
        await wr.close();
      } catch (err) {
        await wr.abort?.().catch(() => undefined);
        throw err;
      }
    }
    // Remove only stale NuoCAD-managed project files (never delete unrelated user files or ignored files).
    const pruneStale = async (handle: BrowserDirHandle, prefix: string): Promise<void> => {
      if (typeof handle.entries !== "function" || typeof handle.removeEntry !== "function") return;
      for await (const [name, child] of handle.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const isDir = child.kind === "directory";
        if (matcher.ignores(rel, isDir)) continue;
        if (isDir) {
          if (rel === "assets" || rel === "sessions" || rel.startsWith("assets/") || rel.startsWith("sessions/")) {
            await pruneStale(child as unknown as BrowserDirHandle, rel);
          }
        } else if (isManagedProjectPath(rel) && !entries.has(rel)) {
          await handle.removeEntry(name).catch(() => undefined);
        }
      }
    };
    await pruneStale(dir, "");
    if (openNow() !== design) {
      s.say(`Saved unpacked project to folder ${dir.name}; another design was opened meanwhile and keeps its own file`);
      return true;
    }
    const { project: kept, meanwhile } = mergeMeanwhileProject(origProject, built.project);
    useStorageUI.getState().setCurrentSaved(null);
    useStore.getState().setDoc({
      name: designName(dir.name),
      savedRevision: built.revision,
      project: kept,
      handle: null,
      ...(meanwhile ? { changed: true } : {}),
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
  readonly previewPng?: Uint8Array;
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
    ...(input.previewPng ? { previewPng: input.previewPng } : {}),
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

// Wire Ctrl+S / File > Save back to the active StorageBackend (and clear on Save As… to a local file), and
// File > Open… / Save As… to the dialogs.
registerStorageHooks({
  openDialog(kind) {
    if (kind === "save") useStorageUI.getState().openSaveDialog();
    else useStorageUI.getState().openLoadDialog();
  },
  async saveCurrent() {
    const cur = useStorageUI.getState().currentSaved;
    if (!cur) return null;
    const r = await saveDesignToBackend(cur.locator);
    return r.ok;
  },
  clearCurrent() {
    useStorageUI.getState().setCurrentSaved(null);
  },
});

// Where the open design is stored belongs to that design: when another takes its place, whoever opened it, Save must not
// write the new one over the old one's file. A load sets its own place once the design is in.
onDesignLeft(() => useStorageUI.getState().setCurrentSaved(null));

export { DROPBOX_BACKEND_ID, GDRIVE_BACKEND_ID, GITHUB_BACKEND_ID, ONEDRIVE_BACKEND_ID, OPFS_BACKEND_ID, S3_BACKEND_ID, entryDigests };

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
