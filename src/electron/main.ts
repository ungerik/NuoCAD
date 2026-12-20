// The desktop edition's main process (docs/plans/2026-12-20-electron-edition.md, step EL1): one window showing the same
// app as the browser edition, served from app://nuocad/ (appFiles.ts), behind Electron's security checklist as
// design.md "Local MCP in browser and Electron" asks (decided 2026-10-15): Node integration off, context isolation and
// the sandbox on, only the packaged app (or, unpackaged, the dev server it was told to load), no navigation away, links
// to the user's browser, permissions granted to the app's own page only, IPC senders checked.
//
//   electron dist/electron/main.js [--smoke]
//
//   NUOCAD_DEV_URL   an unpackaged app loads this dev server (bun run electron:dev) instead of dist/app
//   XDG_CONFIG_HOME  where the MCP client credential and the port file are kept, shared with nuocad-bridge (EL6;
//                    default ~/.config/nuocad)
//   --smoke          opens the window on a fresh profile, waits for the CAD runtime's first snapshot, prints the web
//                    APIs the app needs that the window has ("smoke: apis {…}"), then "smoke: ready" or
//                    "smoke: failed: <why>", and exits 0 or 1 (tests/electron.test.ts)
//   NUOCAD_SMOKE_AGENT_PORT   with --smoke: turns on Agent access on that port instead, reloads, prints
//                    "smoke: agent ready" once the page is back, and runs on until stopped, for an agent to call
//                    (tests/electron.test.ts)

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, safeStorage, session, shell, type IpcMainEvent, type WebContents } from "electron";
import { mkdtempSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNELS, MAX_OPEN_BYTES, MAX_TITLE, type AgentDelivered } from "./api.js";
import { createAgentServer } from "./agentServer.js";
import { configDir } from "../bridge/config.js";
import { createDesktopCompute } from "./compute.js";
import { createUpdates, parseMode, type Updater } from "./updates.js";
import { autoUpdater } from "electron-updater";
import { APP_ORIGIN, APP_SCHEME, appFile, CONTENT_SECURITY_POLICY, contentType, designPaths, isAppUrl, opensInWindow, opensOutside } from "./appFiles.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/** The built browser app, beside this file in dist/ (and in the packaged app's resources). */
const appRoot = path.join(here, "..", "app");
const smoke = process.argv.includes("--smoke");
const smokeAgentPort = smoke ? Number(process.env["NUOCAD_SMOKE_AGENT_PORT"] ?? "") || null : null;
/** The smoke run with an agent: whether Agent access was turned on (the page reloaded since). */
let smokeAgentOn = false;
/** The smoke run's 60 s limit. */
let smokeTimer: ReturnType<typeof setTimeout> | null = null;
/** The dev server, for an unpackaged app only: a packaged one loads its own files and nothing else. */
const devUrl = !app.isPackaged && process.env["NUOCAD_DEV_URL"] ? process.env["NUOCAD_DEV_URL"] : null;
const devOrigin = devUrl ? new URL(devUrl).origin : null;
/** Permissions the app's own page may have: the microphone for voice notes, writing the clipboard, files and folders
 *  the user picks (File › Open, Save, Choose Folder), full screen. Every other request is refused. */
const PERMISSIONS = new Set(["media", "clipboard-sanitized-write", "fileSystem", "fullscreen"]);

if (smoke) {
  // A fresh profile: no stored preferences or design, and no clash with a NuoCAD the user has open.
  app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "nuocad-smoke-")));
}

// Before ready: app:// is a standard, secure scheme, so the page has an origin, storage, fetch and module workers.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true } }]);

if (!smoke && !app.requestSingleInstanceLock()) {
  // A second start shows the first window instead (the second-instance handler below).
  app.quit();
}

let win: BrowserWindow | null = null;
/** Whether the window's page set its handler for given designs and its runtime answered (the ready channel). */
let pageReady = false;
/** The designs the system handed the app before the page could take them. */
const toOpen: string[] = [];

/** Hands the page the designs the system asked the app to open, once it can take them: each read here, at most
 *  MAX_OPEN_BYTES, and one that cannot be read named in a message box. */
async function openGiven(): Promise<void> {
  while (pageReady && win && toOpen.length) {
    const file = toOpen.shift()!;
    const target = win;
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new Error("not a file");
      if (stat.size > MAX_OPEN_BYTES) throw new Error(`larger than ${MAX_OPEN_BYTES / 2 ** 20} MiB`);
      const bytes = new Uint8Array(await fs.readFile(file));
      if (!target.isDestroyed()) target.webContents.send(CHANNELS.openFile, { name: path.basename(file), bytes });
    } catch (err) {
      if (!target.isDestroyed()) void dialog.showMessageBox(target, { type: "error", message: `${path.basename(file)} could not be opened.`, detail: err instanceof Error ? err.message : String(err) });
    }
  }
}

function given(files: readonly string[]): void {
  if (!files.length) return;
  toOpen.push(...files);
  if (app.isReady() && !win) win = createWindow();
  else if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  void openGiven();
}

// macOS hands a file over by this event, even before ready (a file opened with the app starts it); Windows and Linux
// pass its path as an argument, to this start or to the running app (second-instance below).
app.on("open-file", (e, file) => {
  e.preventDefault();
  given(designPaths([file], "/"));
});
if (!smoke) given(designPaths(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd()));

/** Whether an IPC message comes from the app's own page in its own window: the main frame, at the app's URL. */
function fromApp(e: Pick<IpcMainEvent, "sender" | "senderFrame">): boolean {
  const frame = e.senderFrame;
  return win !== null && e.sender === win.webContents && frame !== null && frame === win.webContents.mainFrame && isAppUrl(frame.url, devOrigin);
}

function openOutside(url: string): void {
  if (opensOutside(url)) void shell.openExternal(url);
}

/** Every web contents (the window, and any the page tries to make): no navigation off the app, no new windows but a
 *  plain one for the app's own text files (Help › Licences and source), links to the user's browser, no webviews. */
function guard(contents: WebContents): void {
  contents.on("will-navigate", (e, url) => {
    if (isAppUrl(url, devOrigin)) return;
    e.preventDefault();
    openOutside(url);
  });
  contents.on("will-redirect", (e, url) => {
    if (!isAppUrl(url, devOrigin)) e.preventDefault();
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (opensInWindow(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { width: 760, height: 820, autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, javascript: false, spellcheck: false } },
      };
    }
    openOutside(url);
    return { action: "deny" };
  });
}

async function serveApp(req: Request): Promise<Response> {
  const file = appFile(appRoot, req.url);
  if (!file) return new Response("Not found", { status: 404 });
  try {
    const body = await fs.readFile(file);
    const headers: Record<string, string> = { "Content-Type": contentType(file), "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
    if (file.endsWith(".html")) headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY;
    return new Response(body, { status: 200, headers });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

function menu(): Menu {
  const mac = process.platform === "darwin";
  // The app has its own menu bar in the page (upstream's shell). The native menu holds what the system expects: the app
  // menu on macOS, Edit (text fields' copy and paste reach the page through it; a key the page handles, such as its
  // own Undo, stays the page's), Window, and in an unpackaged app the developer tools.
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" as const }] : [{ role: "fileMenu" as const }]),
    { role: "editMenu" },
    ...(app.isPackaged ? [] : [{ label: "Develop", submenu: [{ role: "reload" as const }, { role: "forceReload" as const }, { role: "toggleDevTools" as const }] }]),
    { role: "windowMenu" },
  ]);
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 560,
    show: false,
    title: "NuoCAD",
    // The dark theme's background (upstream starts dark), so the window does not flash white before the page paints.
    backgroundColor: "#1f2021",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  if (!smoke) w.once("ready-to-show", () => w.show());
  // The title is the design's (the document channel below), not the page's.
  w.on("page-title-updated", (e) => e.preventDefault());
  // The page asks before it goes while the design has unsaved changes (keys.ts, beforeunload). A browser shows its own
  // prompt; Electron would cancel the close without a word, so the window asks here, and closing anyway goes on.
  w.webContents.on("will-prevent-unload", (e) => {
    // A smoke run never asks: its design is a test's, and nobody is there to answer.
    if (smoke) return e.preventDefault();
    const choice = dialog.showMessageBoxSync(w, {
      type: "warning",
      buttons: ["Discard Changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Discard the unsaved changes?",
      detail: "The design has changes that are not saved, or a voice note is being recorded. They are lost if the window closes now.",
    });
    if (choice === 0) e.preventDefault();
  });
  w.on("closed", () => {
    if (win === w) (win = null), (pageReady = false), unlinkWindow("the window closed");
  });
  // A reload starts a page that has not taken given designs yet: they wait for its ready. Its agent link ends, and the
  // calls it held answer Unavailable at once.
  w.webContents.on("did-start-navigation", (d) => {
    if (d.isMainFrame && !d.isSameDocument) (pageReady = false), unlinkWindow("the window reloaded");
  });
  w.webContents.on("render-process-gone", (_e, d) => unlinkWindow(`the window's page ended (${d.reason})`));
  void w.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`);
  return w;
}

app.on("web-contents-created", (_e, contents) => guard(contents));
app.on("second-instance", (_e, argv, cwd) => {
  const files = designPaths(argv.slice(1), cwd);
  if (files.length) return given(files);
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

ipcMain.on(CHANNELS.document, (e, doc: unknown) => {
  if (!fromApp(e) || !win || typeof doc !== "object" || doc === null) return;
  const { name, edited } = doc as { name?: unknown; edited?: unknown };
  if (typeof name !== "string" || typeof edited !== "boolean") return;
  const shown = name.slice(0, MAX_TITLE).trim() || "Untitled";
  // macOS marks an edited document in the window's close button; elsewhere the title says it.
  win.setTitle(process.platform === "darwin" || !edited ? `${shown} — NuoCAD` : `• ${shown} — NuoCAD`);
  win.setDocumentEdited(edited);
});

// Compute in the main process (EL3): the page sends tasks; the HF token stays here, encrypted by the system's keychain
// where there is one.
const compute = createDesktopCompute({
  userData: app.getPath("userData"),
  fetch: (input, init) => net.fetch(input as string, init),
  box: {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  },
});
const refused = { ok: false, code: "auth", message: "not the app's own page", retryable: false } as const;
ipcMain.on(CHANNELS.computeConfig, (e, config: unknown) => fromApp(e) && compute.configure(config));
ipcMain.handle(CHANNELS.computeToken, (e, token: unknown) => (fromApp(e) ? compute.setToken(token) : { hasToken: false, encrypted: false }));
ipcMain.handle(CHANNELS.computeTokenState, (e) => (fromApp(e) ? compute.tokenState() : { hasToken: false, encrypted: false }));
ipcMain.handle(CHANNELS.computeRun, (e, job: unknown, task: unknown) => {
  if (!fromApp(e) || typeof job !== "string" || job.length > 100) return refused;
  return compute.run(job, task, (progress) => !e.sender.isDestroyed() && e.sender.send(CHANNELS.computeProgress, { job, progress }));
});
ipcMain.on(CHANNELS.computeCancel, (e, job: unknown) => fromApp(e) && typeof job === "string" && compute.cancel(job));
ipcMain.handle(CHANNELS.computeCheck, (e) => (fromApp(e) ? compute.check() : refused));
app.on("before-quit", () => compute.close());

// Updates (EL5): what this build may do is its build.json's (scripts/electron-package.ts); an unpackaged app and the
// smoke run never update.
const updateMode = app.isPackaged && !smoke ? parseMode(readText(path.join(here, "build.json"))) : "off";
/** Nothing to update: electron-updater is not even made (its autoUpdater is made on first use). */
const noUpdater: Updater = { autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false, checkForUpdates: async () => null, quitAndInstall: () => undefined, on: () => undefined };
const updates = createUpdates({
  updater: updateMode === "off" ? noUpdater : autoUpdater,
  mode: updateMode,
  send: (state) => win && !win.isDestroyed() && win.webContents.send(CHANNELS.updateState, state),
});
ipcMain.handle(CHANNELS.updateGet, (e) => (fromApp(e) ? updates.state() : null));
ipcMain.on(CHANNELS.updateAuto, (e, auto: unknown) => fromApp(e) && updates.configure(auto));
ipcMain.handle(CHANNELS.updateCheck, (e) => (fromApp(e) ? updates.check() : null));
ipcMain.on(CHANNELS.updateInstall, (e) => fromApp(e) && updates.install());
app.on("before-quit", () => updates.close());

// Agent access (EL6): local agents reach the window through an MCP listener in this process, which forwards their
// requests to the page over IPC; the page answers with NuoCAD's tools as a tab does.
const agent = createAgentServer({
  version: app.getVersion(),
  stateDir: configDir(),
  toolsFile: path.join(app.getPath("userData"), "mcp-tools.json"),
  log: (line) => process.stderr.write(`${line}\n`),
  onState: (state) => win && !win.isDestroyed() && win.webContents.send(CHANNELS.agentState, state),
});
const unlinkWindow = (why: string) => agent.unlinkWindow(why);
/** The MCP debug window, while open: the listener's own page, sandboxed, with no preload. */
let debugWin: BrowserWindow | null = null;

ipcMain.handle(CHANNELS.agentConfigure, (e, c: unknown) => {
  if (!fromApp(e) || typeof c !== "object" || c === null) return agent.state();
  const { on, port } = c as { on?: unknown; port?: unknown };
  const p = Number(port);
  if (typeof on !== "boolean" || !Number.isInteger(p) || p < 1024 || p > 65535) return agent.state();
  if (!on) unlinkWindow("Agent access was turned off");
  return agent.configure({ on, port: p });
});
ipcMain.on(CHANNELS.agentLink, (e, on: unknown) => {
  if (!fromApp(e)) return;
  if (on !== true) return unlinkWindow("the window unlinked");
  const target = e.sender;
  agent.linkWindow((m) => !target.isDestroyed() && target.send(CHANNELS.agentDown, m));
});
ipcMain.handle(CHANNELS.agentAnswer, (e, body: unknown): AgentDelivered => (fromApp(e) ? agent.answer(body) : { kind: "gone" }));
ipcMain.on(CHANNELS.agentEvent, (e, changed: unknown) => fromApp(e) && agent.event(changed));
ipcMain.handle(CHANNELS.agentDebug, (e) => {
  if (!fromApp(e)) return "not the app's own page";
  const url = agent.debugLink();
  if (!url) return "Agent access is not listening: turn it on first.";
  if (debugWin && !debugWin.isDestroyed()) debugWin.close();
  const w = new BrowserWindow({
    width: 1280,
    height: 860,
    title: "NuoCAD MCP Debug",
    backgroundColor: "#1f2021",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  debugWin = w;
  w.on("closed", () => debugWin === w && (debugWin = null));
  void w.loadURL(url);
  return null;
});
ipcMain.handle(CHANNELS.agentSetup, (e, copy: unknown) => {
  if (!fromApp(e)) return null;
  const text = agent.setupText();
  if (text === null) return null;
  if (copy === true) clipboard.writeText(text);
  return text.split(agent.mcpToken).join("<credential>");
});
app.on("before-quit", () => void agent.close());

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

const SMOKE_APIS = `({
  showOpenFilePicker: typeof showOpenFilePicker === "function",
  showSaveFilePicker: typeof showSaveFilePicker === "function",
  showDirectoryPicker: typeof showDirectoryPicker === "function",
  getUserMedia: typeof navigator.mediaDevices?.getUserMedia === "function",
  MediaRecorder: typeof MediaRecorder === "function",
  clipboardWrite: typeof navigator.clipboard?.writeText === "function",
  localStorage: (() => { try { localStorage.setItem("nuocad.smoke", "1"); return localStorage.getItem("nuocad.smoke") === "1"; } catch { return false; } })(),
  crossOriginIsolated,
  secureContext: isSecureContext,
})`;

ipcMain.on(CHANNELS.ready, (e, problem: unknown) => {
  if (!fromApp(e)) return;
  if (!smoke) {
    pageReady = true;
    void openGiven();
    return;
  }
  if (problem === null && smokeAgentPort !== null) {
    // The agent's smoke run goes on after ready: the test stops it.
    if (smokeAgentOn) return void (smokeTimer && clearTimeout(smokeTimer), process.stdout.write("smoke: agent ready\n"));
    smokeAgentOn = true;
    const on = JSON.stringify({ agentAccess: true, agentPort: smokeAgentPort });
    void e.sender.executeJavaScript(`localStorage.setItem("nuocad.compute", ${JSON.stringify(on)}); location.reload();`);
    return;
  }
  if (problem === null) {
    // What File, Also save as, voice notes and Copy use: a window without one would fail only when the user tries.
    void e.sender
      .executeJavaScript(SMOKE_APIS)
      .then((apis: unknown) => process.stdout.write(`smoke: apis ${JSON.stringify(apis)}\n`))
      .catch((err: unknown) => process.stdout.write(`smoke: apis unknown (${String(err)})\n`))
      .finally(() => {
        process.stdout.write("smoke: ready\n");
        app.exit(0);
      });
  } else {
    process.stdout.write(`smoke: failed: ${typeof problem === "string" ? problem : "an answer of the wrong shape"}\n`);
    app.exit(1);
  }
});

// Not a top-level await: Electron fires ready only once the main module has finished evaluating, so awaiting it there
// never returns.
void app.whenReady().then(() => {
  protocol.handle(APP_SCHEME, serveApp);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, grant, details) => {
    const ok = isAppUrl(details.requestingUrl, devOrigin) && PERMISSIONS.has(permission);
    // The microphone, never the camera: voice notes record sound only.
    const video = permission === "media" && "mediaTypes" in details && (details.mediaTypes ?? []).includes("video");
    grant(ok && !video && wc === win?.webContents);
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isAppUrl(origin, devOrigin) && PERMISSIONS.has(permission));
  Menu.setApplicationMenu(menu());
  win = createWindow();
  if (smoke) {
    win.webContents.on("render-process-gone", (_e, d) => {
      process.stdout.write(`smoke: failed: the page's process ended (${d.reason})\n`);
      app.exit(1);
    });
    win.webContents.on("did-fail-load", (_e, code, why, url) => {
      process.stdout.write(`smoke: failed: ${url} did not load (${code} ${why})\n`);
      app.exit(1);
    });
    win.webContents.on("console-message", (e) => {
      if (e.level === "error") process.stderr.write(`page: ${e.message}\n`);
    });
    smokeTimer = setTimeout(() => {
      process.stdout.write("smoke: failed: the CAD runtime did not answer within 60 s\n");
      app.exit(1);
    }, 60_000);
    smokeTimer.unref();
  }
});

app.on("activate", () => {
  // macOS: the Dock icon brings back a window closed while the app ran on.
  if (!win && app.isReady()) win = createWindow();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

