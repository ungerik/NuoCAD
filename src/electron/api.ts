// What the desktop edition's preload gives the page (docs/plans/2026-12-20-electron-edition.md): `window.nuocadDesktop`,
// the one narrow API between the renderer and the main process (design.md "Local MCP in browser and Electron": Node
// integration off, context isolation and the sandbox on, IPC senders and payloads validated). Types and channel names
// only, no Electron: the preload, the main process and the app all import this file.

import type { TabEvent } from "../compute/bridgeProtocol.js";
import type { ComputeErrorCode } from "../compute/errors.js";
import type { Progress } from "../compute/types.js";
import type { CloudTokens, SignInProvider } from "../storage/signIn.js";
import type { StorageErrorCode } from "../storage/types.js";
import type { Delivered } from "../ui/agent/answerer.js";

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
  /** renderer → main: NuoCAD › Quit NuoCAD. */
  quit: "nuocad:quit",
  /** renderer ⇄ main: the storage credentials the page remembers (src/electron/secrets.ts), read back at start. */
  secretsLoad: "nuocad:secrets.load",
  /** renderer ⇄ main: keep (or, with null, forget) them in the keychain; answers where they are kept. */
  secretsSave: "nuocad:secrets.save",
  /** renderer ⇄ main: sign in to a storage service in the user's browser (src/electron/cloudSignIn.ts); answers its
   *  tokens or why not. */
  cloudSignIn: "nuocad:cloud.sign-in",
  /** main → renderer: the code a GitHub sign-in's user types into GitHub's page. */
  cloudCode: "nuocad:cloud.code",
  /** renderer → main: stop waiting for that sign-in. */
  cloudCancel: "nuocad:cloud.cancel",
  /** renderer ⇄ main: new tokens for a sign-in's refresh token. */
  cloudRefresh: "nuocad:cloud.refresh",
  /** main → renderer: a design the system asked the app to open (a `.nuocad` file opened with it, EL4). */
  openFile: "nuocad:open-file",
  /** main → renderer: a nuocad:// link the system asked the app to open. */
  openLink: "nuocad:open-link",
  /** renderer ⇄ main: fetch the design file a link names (src/mcp/fetchDesign.ts). */
  fetchDesign: "nuocad:fetch-design",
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
  /** renderer ⇄ main: Agent access on (listen on a port) or off (EL6); answers the listener's state. */
  agentConfigure: "nuocad:agent.configure",
  /** main → renderer: the listener's state, at each change. */
  agentState: "nuocad:agent.state",
  /** renderer → main: link this window to the relay (its agent surface is ready), or (false) unlink it. */
  agentLink: "nuocad:agent.link",
  /** main → renderer: what the relay sends down the window's link: `{event, data}`, hello, a request, unlinked. */
  agentDown: "nuocad:agent.down",
  /** renderer ⇄ main: the answer to a request; answers whether the relay took it. */
  agentAnswer: "nuocad:agent.answer",
  /** renderer → main: the window's runtime changed (revision, commands, selection). */
  agentEvent: "nuocad:agent.event",
  /** renderer ⇄ main: open the MCP debug window; answers why not, or null. */
  agentDebug: "nuocad:agent.debug",
  /** renderer ⇄ main: copies the client setup commands whole to the clipboard and returns them with `<credential>` in place of the credential. */
  agentSetup: "nuocad:agent.setup",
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

/** The scheme the app registers with the system: `nuocad://open#<a design link's part after the #>`. */
export const LINK_SCHEME = "nuocad";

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
export type JobAnswer = { readonly ok: true; readonly output: unknown } | { readonly ok: false; readonly code: ComputeErrorCode; readonly message: string; readonly retryable: boolean };

/** Whether the main process keeps an HF token, and how. */
export interface TokenState {
  readonly hasToken: boolean;
  /** The operating system's keychain encrypts it (safeStorage); false: a file only the user's account may read. */
  readonly encrypted: boolean;
  /** Keeping or forgetting it on disk failed: what to tell the user. */
  readonly problem?: string;
}

/** Whether the main process keeps the storage credentials (secrets.ts), and how. */
export interface SecretsState {
  readonly kept: boolean;
  /** The operating system's keychain encrypts them (safeStorage); false: a file only the user's account may read. */
  readonly encrypted: boolean;
  /** Keeping or forgetting them on disk failed: what to tell the user. */
  readonly problem?: string;
}

/** The storage credentials read back: `text` null when none are kept, or, with a `problem` to tell the user, when some
 *  are and could not be read now. */
export interface SecretsRead {
  readonly text: string | null;
  /** False: they are in a file only the user's account may read, as the system has no keychain. */
  readonly encrypted?: false;
  readonly problem?: string;
}

/** The storage credentials the page remembers (GitHub, Dropbox, Google Drive, OneDrive tokens, S3 keys), as one text
 *  the page writes and reads: kept in the keychain by the main process instead of the page's localStorage. */
export interface DesktopSecrets {
  load(): Promise<SecretsRead>;
  save(text: string | null): Promise<SecretsState>;
}

/** What a sign-in or its renewal came to. "Unauthorized" for a renewal: the sign-in has ended. */
export type SignInAnswer = { readonly ok: true; readonly tokens: CloudTokens } | { readonly ok: false; readonly code: StorageErrorCode; readonly message: string };

/** Signing in to Dropbox, OneDrive, Google Drive and GitHub through the user's own browser. The page keeps the tokens (it calls the services)
 *  and has the main process renew them. */
export interface DesktopCloud {
  /** Whether this build can sign in to Google Drive: it needs the client secret (vite.electron.config.ts). */
  readonly googleDrive: boolean;
  /** `onCode` gets a GitHub sign-in's code, for the user to type into GitHub's page. */
  signIn(provider: SignInProvider, onCode?: (userCode: string) => void): Promise<SignInAnswer>;
  cancel(): void;
  refresh(provider: SignInProvider, refreshToken: string): Promise<SignInAnswer>;
}

/** A running job's progress, as compute/types.ts Progress has it. */
export type JobProgress = Progress;

/** Compute in the main process (EL3; docs/compute-bridge.md "Electron"): the page sends tasks and gets results, and the
 *  token goes in once and never comes back out. */
export interface DesktopCompute {
  configure(config: DesktopComputeConfig): void;
  setToken(token: string | null): Promise<TokenState>;
  tokenState(): Promise<TokenState>;
  /** `provider`: the one the page's settings named when it set out (it may have prepared the task a while): the main
   *  process refuses the job when its own setting has changed since, so a task never goes to a provider not meant. */
  run(job: string, task: unknown, onProgress: (p: JobProgress) => void, provider?: string): Promise<JobAnswer>;
  cancel(job: string): void;
  check(): Promise<JobAnswer>;
}

/** The desktop's MCP listener (EL6): off, starting, listening (with whether the window is linked and how many agent
 *  sessions are open), its port held by another program (named when it says who it is; the next free port of the
 *  bridge's range), or failed. */
export type AgentServerState =
  | { readonly state: "off" }
  | { readonly state: "starting"; readonly port: number }
  | { readonly state: "listening"; readonly port: number; readonly linked: boolean; readonly sessions: number }
  | { readonly state: "taken"; readonly port: number; readonly holder: string | null; readonly free: number | null }
  | { readonly state: "failed"; readonly port: number; readonly message: string };

/** What the relay sends down the window's link (src/bridge/relay.ts TabPort), and `ended` when the link ends. */
export interface AgentDown {
  readonly event: "hello" | "request" | "refused" | "unlinked" | "ended";
  readonly data: unknown;
}

/** What became of an answer the window sent (src/ui/agent/answerer.ts Delivered). */
export type AgentDelivered = Delivered;

/** Agent access in the desktop app (EL6): the main process listens for local agents and forwards their MCP requests
 *  to this window, which answers them with NuoCAD's tools as a tab does. The client credential never enters the page. */
export interface DesktopAgent {
  configure(c: { readonly on: boolean; readonly port: number }): Promise<AgentServerState>;
  onState(listener: (state: AgentServerState) => void): void;
  /** Links this window: what the relay sends comes to `down`. Linking again replaces the listener. */
  link(down: (m: AgentDown) => void): void;
  unlink(): void;
  answer(body: unknown): Promise<AgentDelivered>;
  event(changed: TabEvent): void;
  /** Opens the MCP debug window: null, or why it did not open. */
  openDebugWindow(): Promise<string | null>;
  /** Copies the commands that add NuoCAD to Claude Code and Codex whole to the clipboard, and returns them with
   *  `<credential>` in place of the credential. Null while nothing listens. */
  setup(): Promise<string | null>;
}

/** The longest design name the window's title takes. */
export const MAX_TITLE = 200;

export interface DesktopApi {
  readonly edition: "desktop";
  /** The app's version (the VERSION file, src/version.ts). */
  readonly version: string;
  /** The operating system: "darwin", "win32" or "linux". */
  readonly platform: string;
  /** The app mounted and its runtime loaded, OpenCascade included (null), or did not start (why). */
  ready(problem: string | null): void;
  /** The open design's name and whether it has changes not saved: the window's title, and on macOS its edited mark. */
  document(name: string, edited: boolean): void;
  /** Quits the app, as the system's own Quit does: a design with unsaved changes asks first. */
  quit(): void;
  readonly compute: DesktopCompute;
  /** Where the designs the system hands the app go: set before `ready`, which tells the main process to send them. */
  onOpenFile(open: (file: GivenFile) => void): void;
  /** Where the nuocad:// links go, as onOpenFile. */
  onOpenLink(open: (link: string) => void): void;
  /** The design file at an https address on the public internet, or why not: the page itself may reach no site. */
  fetchDesign(url: string): Promise<{ readonly bytes: Uint8Array } | { readonly error: string }>;
  readonly updates: DesktopUpdates;
  readonly agent: DesktopAgent;
  /** The storage credentials, in the keychain (absent in a preload older than this page). */
  readonly secrets?: DesktopSecrets;
  /** Signing in to storage services (absent in a preload older than this page). */
  readonly cloud?: DesktopCloud;
}

declare global {
  interface Window {
    /** Set by the desktop edition's preload; absent in the browser. */
    readonly nuocadDesktop?: DesktopApi;
  }
}
