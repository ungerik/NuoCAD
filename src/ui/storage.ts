// UI storage integration (docs/plans/2026-12-21-file-storage.md, Decisions D1–D5):
//   - Registers web storage backends in one StorageRegistry with Browser OPFS as the default web backend
//   - Stores backend config through `appStorage()` / `onStorageChanged()` (`nuocad.storage.v1`), honoring
//     `mountNuoCAD`'s `storage: null` option and keeping tokens/secrets in memory unless `rememberCredentials` is on
//   - Bridges `load` / `save` / `readPreview` with the Zustand store (`useStore`), session recorder, and screenshots

import { create } from "zustand";
import { assetsOf, newProject, type Project } from "../project/container";
import {
  addScreenshot,
  applyAutoPreview,
  removeScreenshot,
  screenshotsOf,
  setAutoPreview,
  setPreviewScreenshot,
  type ScreenshotCamera,
} from "../project/screenshots";
import { entryDigests, MANIFEST_FILE, PREVIEW_FILE } from "../project/tree";
import { alsoExportOf } from "../ops/metadata";
import { readFolder, useOfFolder, writeFolder, type FolderHandle } from "../storage/folder";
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
import { designName, openNow, dropChanges, linksReplaced, saveOrder } from "./file";
import { markSavedHandles } from "./links";
import { camera } from "./viewport/camera";
import { capturePreview } from "./viewport/previewCapture";
import { registerStorageHooks, useStorageDialog } from "./dialogs/storageState";
import type { DesktopSecrets, SecretsRead } from "../electron/api.js";
import { desktop } from "./desktop";
import { appStorage, onStorageChanged, watchAppStorage } from "./prefs";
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

/** What the Remember checkbox says: where remembered credentials go in this edition. `plain`: this computer has no
 *  keychain (StorageUIState.secretsPlain). */
export function rememberLabel(plain: boolean): string {
  if (!keychain()) return "Remember tokens in browser storage";
  return plain ? "Remember tokens on this computer, unencrypted (it has no keychain)" : "Remember tokens in this computer's keychain";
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

/** Takes note of whether the kept credentials are encrypted, and tells the user once when they are not. */
function noteEncrypted(encrypted: boolean): void {
  if (useStorageUI.getState().secretsPlain === !encrypted) return;
  useStorageUI.setState({ secretsPlain: !encrypted });
  if (!encrypted) useStore.getState().say("This computer has no keychain that NuoCAD can use: remembered sign-ins are kept unencrypted, in a file only your account can read");
}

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
        // Not kept until it is: the same text asked for again after a failure is another try.
        keptSecrets = undefined;
        try {
          const state = await box.save(next);
          if (state.problem) useStore.getState().say(state.problem, true);
          else keptSecrets = next;
          if (state.kept && !state.problem) noteEncrypted(state.encrypted);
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
    // None left is not forgetting: what the keychain couldn't read before stays set aside there.
    else if (secretsRead === "done") keepSecrets(box, secretsText(s) ?? "{}");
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
 *  can't be read, the keychain is left as it is and the user told. `again`: new credentials are waiting to be kept, and
 *  are, while the main process sets aside what still can't be read (src/electron/secrets.ts). */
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
  const { text, problem, encrypted } = await box.load().catch((e: unknown): SecretsRead => ({ text: null, problem: `The remembered sign-ins could not be read: ${errorText(e)}` }));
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
  if (text) noteEncrypted(encrypted !== false);
  useStorageUI.setState((u) => ({ settings: merged, credentialsRead: u.credentialsRead + (text ? 1 : 0) }));
  persistSettings(merged);
}

export interface StorageUIState {
  readonly dialog: "save" | "load" | null;
  readonly activeBackend: string;
  /** Where the open design is stored, and Save writes back to: at one of the two, or neither. */
  readonly currentSaved: SavedState | null;
  readonly currentFolder: FolderPlace | null;
  readonly settings: StorageSettings;
  /** Rises when remembered credentials came back from the keychain: a dialog open already lists what they reach. */
  readonly credentialsRead: number;
  /** The desktop edition keeps the credentials unencrypted, as the system has no keychain. */
  readonly secretsPlain: boolean;
  openSaveDialog(backend?: string): void;
  openLoadDialog(backend?: string): void;
  closeStorageDialog(): void;
  setActiveBackend(id: string): void;
  setCurrentSaved(saved: SavedState | null): void;
  setCurrentFolder(folder: FolderPlace): void;
  updateSettings(patch: Partial<StorageSettings>): void;
}

export const useStorageUI = create<StorageUIState>()((set, get) => ({
  dialog: null,
  activeBackend: opfsSupported() ? OPFS_BACKEND_ID : "local-file",
  currentSaved: null,
  currentFolder: null,
  settings: readSettings(),
  credentialsRead: 0,
  secretsPlain: false,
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
    set({ currentSaved, currentFolder: null });
  },
  setCurrentFolder(currentFolder) {
    set({ currentFolder, currentSaved: null });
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
onStorageChanged(() => {
  useStorageUI.setState({ settings: readSettings() });
  void loadRememberedSecrets();
});
watchAppStorage(STORAGE_SETTINGS_KEY, takeUpOtherTabs);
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

/** Builds the current `Project` snapshot from the live runtime log, assets, session track, and optional `preview.png`.
 *  `from`: the open design's, which it is made of, to tell what changed since. */
export async function buildCurrentProject(options?: {
  readonly previewPng?: Uint8Array | null | undefined;
  readonly includeSessions?: boolean | undefined;
}): Promise<{ readonly ok: true; readonly project: Project; readonly from: Project | null; readonly revision: number } | { readonly ok: false; readonly error: string }> {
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
  // The linked files' handles this log names are kept from now on, as a Save to a file does (src/ui/links.ts).
  await markSavedHandles(r.log);
  return { ok: true, project, from: doc.project, revision: r.revision };
}

export type BackendSaveResult =
  | { readonly ok: true; readonly saved: SavedState }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code?: StorageErrorCode | undefined;
      /** The place is the one the open design is from: what is there now can be opened in its stead. */
      readonly own?: boolean | undefined;
    };

let backendSaveQueue: Promise<unknown> = Promise.resolve();

function serializeBackendSave<T>(fn: () => Promise<T>): Promise<T> {
  const next = backendSaveQueue.then(fn, fn);
  backendSaveQueue = next.catch(() => undefined);
  return next;
}

/** `work`, or a Cancelled error once `signal` says so, whatever `work` still waits for: its turn, or the keychain's own
 *  dialog. */
function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new StorageError("Cancelled", "cancelled; what was sent already may still have been saved"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function sameLocator(a: ProjectLocator, b: ProjectLocator): boolean {
  if (a.backend !== b.backend) return false;
  const aId = a.params["fileId"] ?? a.params["itemId"];
  const bId = b.params["fileId"] ?? b.params["itemId"];
  if (typeof aId === "string" && typeof bId === "string" && aId && bId) return aId === bId;
  return a.displayPath === b.displayPath && a.params["endpoint"] === b.params["endpoint"];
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

/** The preview for a Save without the Save dialog, from the view as it is: undefined to keep the design's, when it is a
 *  pinned screenshot, the design is as last saved (a turned view alone is no change to save) or it can't be drawn. */
async function freshPreview(): Promise<Uint8Array | null | undefined> {
  const { doc, snapshot } = useStore.getState();
  if (!snapshot || (doc.project && screenshotsOf(doc.project).preview.mode === "pinned")) return undefined;
  if (snapshot.state.revision === doc.savedRevision && doc.project?.files.has(PREVIEW_FILE)) return undefined;
  if (snapshot.bodies.length === 0) return null;
  try {
    return (await capturePreview(camera.get())) ?? undefined;
  } catch {
    return undefined;
  }
}

interface SaveJob<T extends BackendSaveResult & { ok: true }> {
  /** The design and the order of the Save, taken when it was asked for: one opened since is not written in its place. */
  readonly design: number;
  readonly seq: number;
  /** The preview; "fresh": the view's, for a Save without the dialog. */
  readonly previewPng?: Uint8Array | null | undefined | "fresh";
  readonly includeSessions?: (() => boolean) | undefined;
  /** What the failure messages begin with. */
  readonly verb: string;
  readonly signal?: AbortSignal | undefined;
  /** What the place needs first (signedInTo), which a cancelled Save doesn't make the next one wait for. */
  ready?(): Promise<unknown>;
  write(project: Project): Promise<T>;
  /** The saved design's name, and what to say. */
  landed(done: T): { readonly name: string; readonly said: string };
  /** Makes the place the one Save writes to from now on. */
  place(done: T): void;
  failed?(e: unknown): Partial<BackendSaveResult & { ok: false }>;
}

const asked = () => ({ design: openNow(), seq: saveOrder.next() });

/** Saves the open design outside a local file, one Save at a time. A cancelled one is over for the user at once, writes
 *  nothing it had not begun to, and the next waits until it has let go of its place. */
function saveOpenDesign<T extends BackendSaveResult & { ok: true }>(job: SaveJob<T>): Promise<T | (BackendSaveResult & { ok: false })> {
  const work = serializeBackendSave(() => runSave(job));
  if (!job.signal) return work;
  return cancellable(work, job.signal).catch((e: unknown) => {
    const error = errorText(e);
    useStore.getState().say(`${job.verb}: ${error}`, true);
    return { ok: false as const, error, code: "Cancelled" as const };
  });
}

async function runSave<T extends BackendSaveResult & { ok: true }>(job: SaveJob<T>): Promise<T | (BackendSaveResult & { ok: false })> {
  const s = useStore.getState();
  /** Told to the user already. */
  const cancelled = { ok: false as const, error: "cancelled", code: "Cancelled" as const };
  const failed = (e: unknown) => {
    if (job.signal?.aborted) return cancelled;
    const failure = { ok: false as const, error: errorText(e), ...(e instanceof StorageError ? { code: e.code } : {}), ...job.failed?.(e) };
    s.say(`${job.verb}: ${failure.error}`, true);
    return failure;
  };
  if (job.signal?.aborted) return cancelled;
  try {
    const ready = job.ready?.();
    if (ready) await (job.signal ? cancellable(ready, job.signal) : ready);
  } catch (e) {
    return failed(e);
  }
  const previewPng = job.previewPng === "fresh" ? await freshPreview() : job.previewPng;
  const built = await buildCurrentProject({ previewPng, includeSessions: job.includeSessions?.() });
  if (job.signal?.aborted) return cancelled;
  if (!built.ok) {
    s.say(`${job.verb}: ${built.error}`, true);
    return built;
  }
  if (openNow() !== job.design) {
    const error = "another design was opened meanwhile, so nothing was written";
    s.say(`${job.verb}: ${error}`, true);
    return { ok: false, error };
  }
  try {
    const done = await job.write(built.project);
    if (job.signal?.aborted) return done;
    const { name, said } = job.landed(done);
    if (openNow() !== job.design) {
      s.say(`${said}; another design was opened meanwhile and keeps its own file`);
      return done;
    }
    if (saveOrder.passed(job.seq)) {
      s.say(`${said}; a later Save wrote the design since`);
      return done;
    }
    saveOrder.written(job.seq);
    job.place(done);
    const { project: kept, meanwhile } = mergeMeanwhileProject(built.from, built.project);
    useStore.getState().setDoc({ name: designName(name), savedRevision: built.revision, project: kept, handle: null, ...(meanwhile ? { changed: true } : {}) });
    const exports = alsoExportOf(useStore.getState().snapshot?.state.metadata ?? {}).length > 0;
    s.say(exports ? `${said}; Export on save wrote nothing, as it works only for a design saved as a local .nuocad file` : said);
    return done;
  } catch (e) {
    return failed(e);
  }
}

/** Waits for a service's credentials: for the keychain, which may ask the user, and for the renewal of a sign-in. */
async function signedInTo(backend: string): Promise<void> {
  if (backend in SIGN_IN_KEYS) await cloudToken(backend as SignInProvider);
  else if (backend !== OPFS_BACKEND_ID) await readingSecrets;
}

/** Whether a design is kept at `locator` already, for the backends that would replace it without asking (the others
 *  refuse by themselves, and Google Drive adds a second file). An S3 server may not know the condition S3Backend sends. */
async function isTaken(locator: ProjectLocator, signal?: AbortSignal): Promise<boolean> {
  if (locator.backend !== OPFS_BACKEND_ID && locator.backend !== S3_BACKEND_ID) return false;
  try {
    const there = await getStorageRegistry().get(locator.backend)?.list?.(locator.backend === S3_BACKEND_ID ? { prefix: locator.params["key"] } : undefined, signal);
    return there?.some((x) => sameLocator(x.locator, locator)) ?? false;
  } catch (e) {
    if (e instanceof StorageError && e.code === "Forbidden") return false; // S3 keys that may write a bucket but not list it
    throw e;
  }
}

/** The places the user had this sitting's session track saved to. */
const withTracks = new WeakSet<SavedState>();

/** Saves the open design through a registered StorageBackend (OPFS, GitHub, Dropbox, Google Drive, OneDrive, S3). */
export function saveDesignToBackend(
  locator: ProjectLocator,
  options?: Omit<SaveOptions, "previous"> & { readonly previewPng?: Uint8Array | null | undefined | "fresh" },
  signal?: AbortSignal,
): Promise<BackendSaveResult> {
  /** What is known of the place: in the Save's turn, as one before it may have written there. */
  const known = () => {
    const cur = useStorageUI.getState().currentSaved;
    return cur && sameLocator(cur.locator, locator) ? { revisionToken: cur.revisionToken, entryDigests: cur.entryDigests } : undefined;
  };
  // Tracks go to GitHub only when asked for (Decision D7), and then also with every later Save of this sitting there. Ones
  // already there say nothing about this sitting's, which may be another person's.
  const includeSessions = () => {
    const cur = useStorageUI.getState().currentSaved;
    return options?.includeSessions ?? (locator.backend !== GITHUB_BACKEND_ID || (cur !== null && withTracks.has(cur) && sameLocator(cur.locator, locator)));
  };
  const taken = `There is already a design at ${locator.displayPath}`;
  let previous: ReturnType<typeof known>;
  return saveOpenDesign({
    ...asked(),
    verb: "Save",
    previewPng: options?.previewPng,
    includeSessions,
    signal,
    ready: () => signedInTo(locator.backend),
    write: async (project) => {
      previous = known();
      if (!previous && !options?.force && (await isTaken(locator, signal))) throw new StorageError("Conflict", taken);
      if (signal?.aborted) throw new StorageError("Cancelled", "cancelled");
      const tracks = includeSessions();
      const { previewPng: _preview, ...rest } = options ?? {};
      const saved = await getStorageRegistry().save(locator, project, { ...rest, includeSessions: tracks, previous }, signal);
      if (tracks) withTracks.add(saved);
      return { ok: true as const, saved };
    },
    landed: ({ saved }) => ({ name: saved.locator.displayName, said: `Saved ${saved.locator.displayPath}${saved.warnings?.length ? ` (${saved.warnings.join("; ")})` : ""}` }),
    place: ({ saved }) => useStorageUI.getState().setCurrentSaved(saved),
    failed: (e) => {
      const cloud = locator.backend === DROPBOX_BACKEND_ID || locator.backend === ONEDRIVE_BACKEND_ID;
      return { own: previous !== undefined, ...(cloud && !previous && e instanceof StorageError && e.code === "Conflict" ? { error: taken } : {}) };
    },
  });
}

/** Creates a new GitHub repository with template files and saves the open design into it (Decision D3). */
export function createGitHubRepoAndSaveDesign(
  input: CreateGitHubRepoInput,
  options?: { readonly previewPng?: Uint8Array | null | undefined },
  signal?: AbortSignal,
): Promise<BackendSaveResult> {
  return saveOpenDesign({
    ...asked(),
    verb: "GitHub",
    previewPng: options?.previewPng,
    includeSessions: () => input.includeSessions ?? false,
    signal,
    ready: () => signedInTo(GITHUB_BACKEND_ID),
    write: async (project) => {
      const saved = await getGitHubBackend().createRepoAndSave(input, project, signal);
      if (input.includeSessions) withTracks.add(saved);
      return { ok: true as const, saved };
    },
    landed: ({ saved }) => ({ name: saved.locator.displayName, said: `Created ${saved.locator.displayPath}` }),
    place: ({ saved }) => useStorageUI.getState().setCurrentSaved(saved),
  });
}

/** Opens what `read` gets in place of the open design, asking before unsaved changes are lost, also ones made while it
 *  was read. `what` begins the messages; `place` makes it the place Save writes to. */
async function openFrom<T extends { readonly project: Project }>(
  what: string,
  read: () => Promise<T>,
  opened: (loaded: T) => { readonly name: string; readonly said: string },
  place: (loaded: T) => void,
  skipConfirm = false,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const s = useStore.getState();
  const refuse = (error: string) => (s.say(`${what}: ${error}`, true), { ok: false as const, error });
  const cancelled = { ok: false as const, error: "cancelled" };
  if (s.replay) return refuse(REPLAYING);
  if (!skipConfirm && !(await dropChanges(what))) return cancelled;
  const revision = useStore.getState().snapshot?.state.revision;
  const doc = useStore.getState().doc;
  try {
    const loaded = await read();
    // Re-check live page state after async I/O so edits/replays started meanwhile are not silently discarded.
    await useStore.getState().settled();
    if (useStore.getState().replay) return refuse(REPLAYING);
    const changed = useStore.getState().snapshot?.state.revision !== revision || useStore.getState().doc !== doc || voiceBusy();
    if (changed && !skipConfirm && !(await dropChanges(what))) return cancelled;
    endTool();
    const r = await s.replaceDocument({ kind: "open", log: loaded.project.log, assets: assetsOf(loaded.project) });
    if (!r.ok) return refuse(r.error.what);
    const { name, said } = opened(loaded);
    place(loaded);
    useStore.getState().setDoc({ name: designName(name), savedRevision: useStore.getState().snapshot?.state.revision ?? 0, project: loaded.project, handle: null });
    recorder.start();
    s.say(`${said}${r.warnings.length ? ` (${r.warnings.join("; ")})` : ""}`);
    useStore.getState().requestFit();
    linksReplaced(loaded.project.log);
    return { ok: true };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return cancelled; // the folder picker was cancelled
    return refuse(errorText(e));
  }
}

/** Opens a design from any registered StorageBackend. */
export function loadDesignFromBackend(locator: ProjectLocator, options?: { readonly skipConfirm?: boolean | undefined }): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  return openFrom(
    "Open",
    () => getStorageRegistry().load(locator),
    (l) => ({ name: l.locator.displayName, said: `Opened ${l.locator.displayPath}` }),
    ({ project: _project, ...place }) => useStorageUI.getState().setCurrentSaved(place),
    options?.skipConfirm,
  );
}

/** A folder the user picked, which Save writes back to: the handle, and what the folder held then. */
export interface FolderPlace {
  readonly dir: PickedFolder;
  readonly saved: Pick<SavedState, "revisionToken" | "entryDigests">;
}
type PickedFolder = FolderHandle & { isSameEntry?(other: unknown): Promise<boolean> };

const NO_PICKER = "this browser does not let a page open a folder (Chromium-based browsers and the desktop app do)";

/** The browser's folder picker, or null where there is none. */
function folderPicker(): (() => Promise<PickedFolder>) | null {
  const w = globalThis as unknown as { showDirectoryPicker?: (o?: unknown) => Promise<PickedFolder> };
  return w.showDirectoryPicker ? () => w.showDirectoryPicker!({ id: "nuocad-project-dir", mode: "readwrite" }) : null;
}

/** Opens an unpacked project folder the user picks (Chromium's `showDirectoryPicker`). */
export async function loadLocalDirectoryInBrowser(): Promise<boolean> {
  const pick = folderPicker();
  if (!pick) return useStore.getState().say(`Open Folder: ${NO_PICKER}`, true), false;
  const r = await openFrom(
    "Open Folder",
    async () => {
      const dir = await pick();
      return { dir, ...(await readFolder(dir, dir.name)) };
    },
    ({ dir }) => ({ name: dir.name, said: `Opened folder ${dir.name}` }),
    ({ dir, revisionToken, entryDigests }) => useStorageUI.getState().setCurrentFolder({ dir, saved: { revisionToken, entryDigests } }),
  );
  return r.ok;
}

const agreed = (question: string): boolean => typeof globalThis.confirm === "function" && globalThis.confirm(question);

/** Saves the open design as an unpacked project into a folder the user picks (Chromium's `showDirectoryPicker`), asking
 *  first when something is in it that this design didn't come from. */
export async function saveLocalDirectoryInBrowser(previewPng?: Uint8Array | null, signal?: AbortSignal): Promise<boolean> {
  const s = useStore.getState();
  const pick = folderPicker();
  if (!pick) return s.say(`Save Folder: ${NO_PICKER}`, true), false;
  const order = asked();
  try {
    const dir = await pick();
    const cur = useStorageUI.getState().currentFolder;
    if (cur && (cur.dir === dir || (await dir.isSameEntry?.(cur.dir)))) return await saveToFolder(cur, order, previewPng, false, signal);
    const { use, empty } = await useOfFolder(dir);
    const question =
      use === "project"
        ? `Save Folder: "${dir.name}" already holds a NuoCAD design. Replace it with this one?`
        : use === "foreign"
          ? `Save Folder: "${dir.name}" is not a NuoCAD project folder, and holds files that the design's would replace (such as ${MANIFEST_FILE}). Replace them?`
          : empty
            ? null
            : `Save Folder: "${dir.name}" already contains files and is not a NuoCAD project folder. Write project files into it anyway?`;
    if (question && !agreed(question)) return false;
    return await saveToFolder({ dir, saved: {} }, order, previewPng, use !== "free", signal);
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return false;
    s.say(`Save Folder: ${errorText(e)}`, true);
    return false;
  }
}

/** Saves the open design into `folder`. When it was changed there since (another program, a `git pull`), the user says
 *  whether to replace that; `replace`: they did. */
async function saveToFolder(folder: FolderPlace, order: ReturnType<typeof asked>, previewPng: Uint8Array | null | undefined | "fresh", replace = false, signal?: AbortSignal): Promise<boolean> {
  const { dir } = folder;
  const save = (force: boolean) =>
    saveOpenDesign({
      ...order,
      verb: "Save Folder",
      previewPng,
      signal,
      write: async (project) => {
        // In the Save's turn: one before it may have written there.
        const cur = useStorageUI.getState().currentFolder;
        const previous = cur?.dir === dir ? cur.saved : folder.saved;
        const { files, ...saved } = await writeFolder(dir, dir.name, project, { force, ...(previous.entryDigests ? { previous } : {}) }, signal);
        return { ok: true as const, files, saved: { ...saved, locator: { backend: "folder", encoding: "directory" as const, displayName: dir.name, displayPath: dir.name, params: {} } } };
      },
      landed: ({ files, saved }) => ({ name: dir.name, said: `Saved unpacked project to folder ${dir.name} (${[`${files} files`, ...(saved.warnings ?? [])].join("; ")})` }),
      place: ({ saved }) => useStorageUI.getState().setCurrentFolder({ dir, saved }),
    });
  const r = await save(replace);
  if (r.ok || r.code !== "Conflict") return r.ok;
  if (!agreed(`Save Folder: the design in "${dir.name}" was changed or saved there meanwhile. Replace it with this one?`)) return false;
  return (await save(true)).ok;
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
    const { currentSaved, currentFolder } = useStorageUI.getState();
    if (currentFolder) return saveToFolder(currentFolder, asked(), "fresh");
    if (!currentSaved) return null;
    return (await saveDesignToBackend(currentSaved.locator, { previewPng: "fresh" })).ok;
  },
  clearCurrent() {
    useStorageUI.getState().setCurrentSaved(null);
  },
  freshPreview,
});

// Where the open design is stored belongs to that design: when another takes its place, whoever opened it, Save must not
// write the new one over the old one's file. A load sets its own place once the design is in.
onDesignLeft(() => useStorageUI.getState().setCurrentSaved(null));

export { DROPBOX_BACKEND_ID, GDRIVE_BACKEND_ID, GITHUB_BACKEND_ID, ONEDRIVE_BACKEND_ID, OPFS_BACKEND_ID, S3_BACKEND_ID, entryDigests };

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
