// What the desktop edition's preload gives the page (docs/plans/2026-12-20-electron-edition.md): `window.nuocadDesktop`,
// the one narrow API between the renderer and the main process (design.md "Local MCP in browser and Electron": Node
// integration off, context isolation and the sandbox on, IPC senders and payloads validated). Types and channel names
// only, no Electron: the preload, the main process and the app all import this file.

/** The IPC channels, each one way and named here only. */
export const CHANNELS = {
  /** renderer → main, once: the app mounted and its runtime answered (null) or did not start (why). */
  ready: "nuocad:ready",
  /** renderer → main: the open design's name and whether it has unsaved changes, for the window's title. */
  document: "nuocad:document",
  /** renderer → main: the compute provider and its fields, never a token (EL3). */
  computeConfig: "nuocad:compute.config",
  /** renderer ⇄ main: keep (or, with null, forget) the HF token; answers where it is kept. */
  computeToken: "nuocad:compute.token",
  /** renderer ⇄ main: whether a token is kept. */
  computeTokenState: "nuocad:compute.token-state",
  /** renderer ⇄ main: run a job; answers its output or its error. */
  computeRun: "nuocad:compute.run",
  /** main → renderer: a running job's progress. */
  computeProgress: "nuocad:compute.progress",
  /** renderer → main: cancel a job. */
  computeCancel: "nuocad:compute.cancel",
  /** renderer ⇄ main: Test Connection. */
  computeCheck: "nuocad:compute.check",
  /** main → renderer: a design the system asked the app to open (a `.nuocad` file opened with it, EL4). */
  openFile: "nuocad:open-file",
  /** main → renderer: the updates' state, at each change (EL5). */
  updateState: "nuocad:updates.state",
  /** renderer ⇄ main: the updates' state now. */
  updateGet: "nuocad:updates.get",
  /** renderer → main: whether to check by itself (Preferences › General). */
  updateAuto: "nuocad:updates.auto",
  /** renderer ⇄ main: Help › Check for Updates; answers the state once the check has an answer. */
  updateCheck: "nuocad:updates.check",
  /** renderer → main: Help › Restart to Update. */
  updateInstall: "nuocad:updates.install",
} as const;

/** What a build does about new versions (src/electron/updates.ts): install them in place, announce them with their
 *  download, or nothing (an unpackaged app). */
export type UpdateMode = "install" | "notify" | "off";

/** Where the updates stand, as the main process tells the page. */
export interface UpdateState {
  readonly mode: UpdateMode;
  /** Checks by itself (the page's preference). */
  readonly auto: boolean;
  /** idle: not checked yet; none: this is the newest; available: a newer one is out (notify mode); downloading;
   *  ready: downloaded, installed on quit or by Restart to Update; error: the last check or download failed. */
  readonly phase: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";
  readonly version?: string | undefined;
  readonly percent?: number | undefined;
  readonly message?: string | undefined;
}

/** Updates in the desktop app (EL5). */
export interface DesktopUpdates {
  state(): Promise<UpdateState>;
  onState(listener: (state: UpdateState) => void): void;
  setAuto(auto: boolean): void;
  check(): Promise<UpdateState>;
  install(): void;
}

/** A design the system hands the app (double-clicked, dropped on its icon, Open With). */
export interface GivenFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** The largest design file the app reads when the system hands it one: a project's largest whole size
 *  (src/project/container.ts MAX_TOTAL_BYTES). */
export const MAX_OPEN_BYTES = 512 * 2 ** 20;

/** What the page tells the main process about the compute provider: everything but the token. */
export interface DesktopComputeConfig {
  readonly provider: "none" | "hfEndpoint" | "hfSpace" | "local";
  readonly endpointUrl: string;
  readonly endpointModel: string;
  readonly space: string;
}

/** A job's end, as it crosses IPC (an Error's class and fields do not). */
export type JobAnswer = { readonly ok: true; readonly output: unknown } | { readonly ok: false; readonly code: string; readonly message: string; readonly retryable: boolean };

/** Whether the main process keeps an HF token, and how. */
export interface TokenState {
  readonly hasToken: boolean;
  /** The operating system's keychain encrypts it (safeStorage); false: a file only the user's account may read. */
  readonly encrypted: boolean;
}

/** A running job's progress, as compute/types.ts Progress has it. */
export interface JobProgress {
  readonly phase: string;
  readonly message: string;
  readonly tokens?: number;
  readonly chars?: number;
  readonly fraction?: number;
}

/** Compute in the main process (EL3; docs/compute-bridge.md "Electron"): the page sends tasks and gets results, and the
 *  token goes in once and never comes back out. */
export interface DesktopCompute {
  configure(config: DesktopComputeConfig): void;
  setToken(token: string | null): Promise<TokenState>;
  tokenState(): Promise<TokenState>;
  run(job: string, task: unknown, onProgress: (p: JobProgress) => void): Promise<JobAnswer>;
  cancel(job: string): void;
  check(): Promise<JobAnswer>;
}

/** The longest design name the window's title takes. */
export const MAX_TITLE = 200;

export interface DesktopApi {
  readonly edition: "desktop";
  /** The app's version (package.json). */
  readonly version: string;
  /** The operating system: "darwin", "win32" or "linux". */
  readonly platform: string;
  /** The app mounted and its runtime answered its first snapshot (null), or did not start (why). */
  ready(problem: string | null): void;
  /** The open design's name and whether it has changes not saved: the window's title, and on macOS its edited mark. */
  document(name: string, edited: boolean): void;
  readonly compute: DesktopCompute;
  /** Where the designs the system hands the app go: set before `ready`, which tells the main process to send them. */
  onOpenFile(open: (file: GivenFile) => void): void;
  readonly updates: DesktopUpdates;
}

declare global {
  interface Window {
    /** Set by the desktop edition's preload; absent in the browser. */
    readonly nuocadDesktop?: DesktopApi;
  }
}
