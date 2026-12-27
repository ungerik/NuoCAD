// The desktop edition's preload (docs/plans/2026-12-20-electron-edition.md, step EL1): runs sandboxed, before the page,
// and gives it `window.nuocadDesktop` (api.ts) through the context bridge, and nothing else: no Node, no ipcRenderer,
// no Electron object reaches the page. Each function sends one fixed channel with a payload checked here and again in
// the main process. Built as one CommonJS file (vite.electron.config.ts), since a sandboxed preload is no module.

import { contextBridge, ipcRenderer } from "electron";
import { version } from "../version.js";
import { CHANNELS, MAX_TITLE, type AgentDelivered, type AgentDown, type AgentServerState, type DesktopApi, type GivenFile, type JobAnswer, type JobProgress, type SecretsRead, type SecretsState, type SignInAnswer, type TokenState, type UpdateState } from "./api.js";

let readySent = false;
/** The progress listener of each running job. */
const progress = new Map<string, (p: JobProgress) => void>();
ipcRenderer.on(CHANNELS.computeProgress, (_e, m: { job?: unknown; progress?: unknown }) => {
  if (typeof m?.job === "string") progress.get(m.job)?.(m.progress as JobProgress);
});
/** The page's handler for the designs the system hands the app. */
let opener: ((file: GivenFile) => void) | null = null;
ipcRenderer.on(CHANNELS.openFile, (_e, f: { name?: unknown; bytes?: unknown }) => {
  if (typeof f?.name === "string" && f.bytes instanceof Uint8Array) opener?.({ name: f.name, bytes: f.bytes });
});

/** The page's handler for the links the system hands the app. */
let linkOpener: ((link: string) => void) | null = null;
ipcRenderer.on(CHANNELS.openLink, (_e, link: unknown) => {
  if (typeof link === "string") linkOpener?.(link);
});

/** The page's listener for the updates' state. */
let updateListener: ((state: UpdateState) => void) | null = null;
ipcRenderer.on(CHANNELS.updateState, (_e, state: UpdateState) => updateListener?.(state));

/** The page's listeners for Agent access (EL6): the listener's state, and what comes down the window's link. */
let agentStateListener: ((state: AgentServerState) => void) | null = null;
ipcRenderer.on(CHANNELS.agentState, (_e, state: AgentServerState) => agentStateListener?.(state));
let agentDown: ((m: AgentDown) => void) | null = null;
ipcRenderer.on(CHANNELS.agentDown, (_e, m: AgentDown) => agentDown?.(m));

/** The page's listener for the code of the GitHub sign-in it asked for. */
let codeListener: ((userCode: string) => void) | null = null;
ipcRenderer.on(CHANNELS.cloudCode, (_e, code: unknown) => typeof code === "string" && codeListener?.(code));

const api: DesktopApi = {
  edition: "desktop",
  version,
  platform: process.platform,
  ready(problem) {
    if (readySent) return;
    readySent = true;
    ipcRenderer.send(CHANNELS.ready, typeof problem === "string" ? problem.slice(0, 2000) : null);
  },
  document(name, edited) {
    ipcRenderer.send(CHANNELS.document, { name: String(name).slice(0, MAX_TITLE), edited: edited === true });
  },
  quit() {
    ipcRenderer.send(CHANNELS.quit);
  },
  compute: {
    configure(config) {
      ipcRenderer.send(CHANNELS.computeConfig, config);
    },
    setToken(token) {
      return ipcRenderer.invoke(CHANNELS.computeToken, typeof token === "string" ? token : null) as Promise<TokenState>;
    },
    tokenState() {
      return ipcRenderer.invoke(CHANNELS.computeTokenState) as Promise<TokenState>;
    },
    async run(job, task, onProgress, provider) {
      const id = String(job);
      progress.set(id, onProgress);
      try {
        return (await ipcRenderer.invoke(CHANNELS.computeRun, id, task, provider)) as JobAnswer;
      } finally {
        progress.delete(id);
      }
    },
    cancel(job) {
      ipcRenderer.send(CHANNELS.computeCancel, String(job));
    },
    check() {
      return ipcRenderer.invoke(CHANNELS.computeCheck) as Promise<JobAnswer>;
    },
  },
  secrets: {
    load() {
      return ipcRenderer.invoke(CHANNELS.secretsLoad) as Promise<SecretsRead>;
    },
    save(text) {
      return ipcRenderer.invoke(CHANNELS.secretsSave, typeof text === "string" ? text : null) as Promise<SecretsState>;
    },
  },
  cloud: {
    googleDrive: __GOOGLE_DRIVE_SIGN_IN__,
    signIn(provider, onCode) {
      codeListener = typeof onCode === "function" ? onCode : null;
      return ipcRenderer.invoke(CHANNELS.cloudSignIn, String(provider)) as Promise<SignInAnswer>;
    },
    cancel() {
      ipcRenderer.send(CHANNELS.cloudCancel);
    },
    refresh(provider, refreshToken) {
      return ipcRenderer.invoke(CHANNELS.cloudRefresh, String(provider), String(refreshToken)) as Promise<SignInAnswer>;
    },
  },
  onOpenFile(open) {
    opener = typeof open === "function" ? open : null;
  },
  onOpenLink(open) {
    linkOpener = typeof open === "function" ? open : null;
  },
  fetchDesign(url) {
    return ipcRenderer.invoke(CHANNELS.fetchDesign, String(url)) as Promise<{ bytes: Uint8Array } | { error: string }>;
  },
  updates: {
    state() {
      return ipcRenderer.invoke(CHANNELS.updateGet) as Promise<UpdateState>;
    },
    onState(listener) {
      updateListener = typeof listener === "function" ? listener : null;
    },
    setAuto(auto) {
      ipcRenderer.send(CHANNELS.updateAuto, auto === true);
    },
    check() {
      return ipcRenderer.invoke(CHANNELS.updateCheck) as Promise<UpdateState>;
    },
    install() {
      ipcRenderer.send(CHANNELS.updateInstall);
    },
  },
  agent: {
    configure(c) {
      return ipcRenderer.invoke(CHANNELS.agentConfigure, { on: c?.on === true, port: Number(c?.port) }) as Promise<AgentServerState>;
    },
    onState(listener) {
      agentStateListener = typeof listener === "function" ? listener : null;
    },
    link(down) {
      agentDown = typeof down === "function" ? down : null;
      ipcRenderer.send(CHANNELS.agentLink, agentDown !== null);
    },
    unlink() {
      agentDown = null;
      ipcRenderer.send(CHANNELS.agentLink, false);
    },
    answer(body) {
      return ipcRenderer.invoke(CHANNELS.agentAnswer, body) as Promise<AgentDelivered>;
    },
    event(changed) {
      ipcRenderer.send(CHANNELS.agentEvent, String(changed));
    },
    openDebugWindow() {
      return ipcRenderer.invoke(CHANNELS.agentDebug) as Promise<string | null>;
    },
    setup() {
      return ipcRenderer.invoke(CHANNELS.agentSetup) as Promise<string | null>;
    },
  },
};

contextBridge.exposeInMainWorld("nuocadDesktop", api);
