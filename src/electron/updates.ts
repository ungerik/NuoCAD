// The desktop edition's updates (docs/plans/2026-12-20-electron-edition.md, step EL5; decision 3): electron-updater
// reads the newest release on GitHub Releases (the latest*.yml files the release workflow uploads, EL4), downloads it
// in the background and installs it in place when the app quits, or at once by Help › Restart to Update. It checks a
// short while after the start and then once a day, while Preferences › General › Check for updates automatically is
// on (the page tells this module), and whenever the user asks (Help › Check for Updates).
//
// What a build may do is its `electron/build.json` (scripts/electron-package.ts): "install"; "notify", where the app
// cannot replace itself (macOS installs only into an app signed with a Developer ID, decision 2), so a new version is
// announced with its download link; or, without the file (an unpackaged app, `bun run electron`), "off".
//
// No Electron import: main.ts hands in electron-updater's autoUpdater and the IPC, the tests a stand-in.

import { errorText } from "../util/error.js";
import type { UpdateMode, UpdateState } from "./api.js";

/** electron-updater's AppUpdater, as this module uses it. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  /** Headers each request to GitHub carries, over electron-updater's own. */
  requestHeaders: Record<string, unknown> | null;
  /** electron-updater's answer holds the download it started (its downloadPromise), which rejects when that fails. */
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: "checking-for-update" | "update-not-available" | "update-available" | "download-progress" | "update-downloaded" | "error", listener: (arg: unknown) => void): unknown;
}

export interface UpdatesOptions {
  readonly updater: Updater;
  readonly mode: UpdateMode;
  /** Tells the page each change of the state. */
  readonly send: (state: UpdateState) => void;
  /** Restart to Update could not install (after the window closed for it): the app says so without a page. */
  readonly installFailed?: (message: string) => void;
  /** The first automatic check after the page said it may (default 10 s), and the ones after it (default a day). */
  readonly firstDelayMs?: number;
  readonly intervalMs?: number;
}

export interface Updates {
  state(): UpdateState;
  /** Whether to check by itself: the page's preference, sent at its start and on each change. */
  configure(auto: unknown): void;
  /** Help › Check for Updates: answers once the check has an answer. */
  check(): Promise<UpdateState>;
  /** Help › Restart to Update: quits and installs the downloaded version (the window still asks about unsaved changes).
   *  False when it did not start (nothing downloaded, or the installer failed at once). */
  install(): boolean;
  close(): void;
}

/** A build's update mode from its build.json's text: "off" for a missing or unreadable one. */
export function parseMode(text: string | null): UpdateMode {
  try {
    const m = (JSON.parse(text ?? "null") as { updates?: unknown } | null)?.updates;
    return m === "install" || m === "notify" ? m : "off";
  } catch {
    return "off";
  }
}

const DAY = 24 * 60 * 60 * 1000;
const shortError = (err: unknown) => errorText(err).slice(0, 300);

/** The version an updater event names. */
function versionOf(info: unknown): string | undefined {
  const v = (info as { version?: unknown } | null)?.version;
  return typeof v === "string" && v.length <= 64 ? v : undefined;
}

export function createUpdates(o: UpdatesOptions): Updates {
  const u = o.updater;
  u.autoDownload = o.mode === "install";
  u.autoInstallOnAppQuit = o.mode === "install";
  u.allowPrerelease = false;
  // electron-updater sends each request an id it keeps for this install (x-user-staging-id, for staged rollouts, which
  // the releases do not use): an empty one goes instead, so nothing that tells this install apart reaches GitHub.
  u.requestHeaders = { ...u.requestHeaders, "x-user-staging-id": "" };
  let state: UpdateState = { mode: o.mode, auto: false, phase: "idle" };
  const set = (next: Partial<UpdateState>) => {
    state = { ...state, ...next };
    o.send(state);
  };
  u.on("checking-for-update", () => state.phase !== "downloading" && state.phase !== "ready" && set({ phase: "checking", message: undefined }));
  u.on("update-not-available", () => state.phase !== "ready" && set({ phase: "none", message: undefined }));
  u.on("update-available", (info) => set({ phase: o.mode === "install" ? "downloading" : "available", version: versionOf(info), percent: 0, message: undefined }));
  u.on("download-progress", (p) => {
    const percent = (p as { percent?: unknown } | null)?.percent;
    if (typeof percent === "number" && state.phase === "downloading") set({ percent: Math.max(0, Math.min(100, Math.round(percent))) });
  });
  u.on("update-downloaded", (info) => set({ phase: "ready", version: versionOf(info) ?? state.version, percent: 100 }));
  /** Restart to Update started the installer: an error now is the install's, not a background check's. */
  let installing = false;
  const installFailed = (err: unknown) => {
    installing = false;
    set({ phase: "error", message: `the downloaded version could not be installed: ${shortError(err)}` });
    o.installFailed?.(state.message!);
  };
  // An error once a version is downloaded is that version's: no check runs then (check() waits for the restart), and
  // on macOS electron-updater reports the download before Squirrel.Mac has taken it, so its refusal (a signature that
  // does not match) comes after. The version then cannot be installed: the error replaces it, so Restart to Update is no
  // longer offered (it would close the window and wait for ever) and a check can fetch again.
  u.on("error", (err) => {
    if (installing) return installFailed(err);
    if (state.phase === "ready") set({ phase: "error", message: `the downloaded version could not be prepared for install: ${shortError(err)}` });
    else set({ phase: "error", message: shortError(err) });
  });

  let first: ReturnType<typeof setTimeout> | null = null;
  let daily: ReturnType<typeof setInterval> | null = null;
  let running: Promise<UpdateState> | null = null;
  const stopTimers = () => {
    if (first) clearTimeout(first);
    if (daily) clearInterval(daily);
    first = daily = null;
  };

  function check(): Promise<UpdateState> {
    if (o.mode === "off") {
      set({ phase: "error", message: "this build does not update itself (it is not an installed release)" });
      return Promise.resolve(state);
    }
    // A downloaded version waits for the restart: nothing newer is fetched over it.
    if (state.phase === "ready") return Promise.resolve(state);
    running ??= u
      .checkForUpdates()
      .then(
        (r) => {
          // The download's failure is told by the error event; its promise must not go unhandled in the main process.
          void (r as { downloadPromise?: Promise<unknown> | null } | null)?.downloadPromise?.catch(() => undefined);
          return state;
        },
        (err: unknown) => (set({ phase: "error", message: shortError(err) }), state),
      )
      .finally(() => (running = null));
    return running;
  }
  const quietly = () => void check();

  return {
    state: () => state,
    configure(auto) {
      if (typeof auto !== "boolean" || o.mode === "off") return;
      if (auto === state.auto && (first || daily || !auto)) return;
      stopTimers();
      set({ auto });
      if (!auto) return;
      first = setTimeout(() => {
        first = null;
        quietly();
        daily = setInterval(quietly, o.intervalMs ?? DAY);
        (daily as { unref?: () => void }).unref?.();
      }, o.firstDelayMs ?? 10_000);
      (first as { unref?: () => void }).unref?.();
    },
    check,
    install() {
      if (state.phase !== "ready" || o.mode !== "install") return false;
      installing = true;
      try {
        u.quitAndInstall();
      } catch (e) {
        installFailed(e);
      }
      // False too when it reported its failure as an error event before returning (installFailed cleared it).
      return installing;
    },
    close: stopTimers,
  };
}
