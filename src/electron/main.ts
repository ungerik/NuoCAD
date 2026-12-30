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
//   --smoke          opens the window on a fresh profile, waits for the CAD runtime with OpenCascade, prints the web
//                    APIs the app needs that the window has ("smoke: apis {…}"), then "smoke: ready" or
//                    "smoke: failed: <why>", and exits 0 or 1 (tests/electron.test.ts)
//   NUOCAD_SMOKE_AGENT_PORT   with --smoke: turns on Agent access on that port instead, reloads, prints
//                    "smoke: agent ready" once the page is back, and runs on until stopped, for an agent to call
//                    (tests/electron.test.ts)

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, safeStorage, session, shell, type IpcMainEvent, type WebContents } from "electron";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNELS, LINK_SCHEME, MAX_OPEN_BYTES, MAX_TITLE, type AgentDelivered } from "./api.js";
import { createAgentServer } from "./agentServer.js";
import { bridgeStateFile } from "../bridge/config.js";
import { isValidPort } from "../compute/bridgeProtocol.js";
import { fetchDesignFile } from "../mcp/fetchDesign.js";
import { createDesktopCompute, linuxKeychain, type SecretBox } from "./compute.js";
import { createStorageSecrets } from "./secrets.js";
import { createCloudSignIn } from "./cloudSignIn.js";
import { createSmokeDriver } from "./smoke.js";
import { createUpdates, parseMode, type Updater } from "./updates.js";
import { errorText } from "../util/error.js";
import { version } from "../version.js";
import { autoUpdater } from "electron-updater";
import { APP_ORIGIN, APP_SCHEME, appFile, CONTENT_SECURITY_POLICY, contentType, designLinks, designPaths, isAppUrl, opensInWindow, opensOutside, relaunchOptions, reloadsPage } from "./appFiles.js";

const here = path.dirname(fileURLToPath(import.meta.url));
/** The built browser app, beside this file in dist/ (and in the packaged app's resources). */
const appRoot = path.join(here, "..", "app");
const smoke = createSmokeDriver(process.argv, process.env);
/** The dev server, for an unpackaged app only: a packaged one loads its own files and nothing else. */
const devUrl = !app.isPackaged && process.env["NUOCAD_DEV_URL"] ? process.env["NUOCAD_DEV_URL"] : null;
const devOrigin = devUrl ? new URL(devUrl).origin : null;
/** Permissions the app's own page may have: the microphone for voice notes, writing the clipboard, files and folders
 *  the user picks (File › Open, Save, Choose Folder), full screen. Every other request is refused. */
const PERMISSIONS = new Set(["media", "clipboard-sanitized-write", "fileSystem", "fullscreen"]);

smoke?.initProfile();

// Before ready: app:// is a standard, secure scheme, so the page has an origin, storage, fetch and module workers.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true } }]);

if (!smoke && !app.requestSingleInstanceLock()) {
  // A second start shows the first window instead (the second-instance handler below), and ends here: app.quit()
  // would let this module go on, make a window and read the MCP credential before it ended.
  app.exit(0);
}

let win: BrowserWindow | null = null;
/** Whether the window's page set its handler for given designs and its runtime answered (the ready channel). */
let pageReady = false;
/** The designs the system handed the app before the page could take them: files' paths, and nuocad:// links. */
const toOpen: string[] = [];
/** Restart to Update was chosen: the update installs once the window has closed (it asks about unsaved changes first). */
let installOnClose = false;
/** The installer was started: closing the last window does not quit, the install does (or its failure opens one). */
let installStarted = false;
/** Counts the window's pages: a design read for one page is not handed to the next (it waits for that one's ready). */
let pageGeneration = 0;
/** Whether openGiven is handing designs over now: one at a time, in the order given. */
let opening = false;
/** The quit is tearing down (will-quit below): no window opens any more. */
let tornDown = false;
/** What asked for the app while it quit (designs opened with it, a new start, the Dock icon): the app starts again once
 *  it has ended, with those designs. The app keeps its single-instance lock until then, so the new start would end at
 *  once (on Linux, the version Restart to Update installed starts so) and its designs would be lost. */
let startAgain: string[] | null = null;

/** The window's page went (it reloads, crashed, or the window closed): designs wait for the next page's ready, its
 *  agent link ends, and the compute jobs it asked for stop. */
function pageGone(why: string): void {
  pageReady = false;
  pageGeneration++;
  unlinkWindow(why);
  compute.cancelAll();
  cloudSignIn.cancel();
}

/** Hands the page the designs the system asked the app to open, once it can take them: each read here, at most
 *  MAX_OPEN_BYTES, and one that cannot be read named in a message box. */
async function openGiven(): Promise<void> {
  if (opening) return;
  opening = true;
  try {
    while (pageReady && win && toOpen.length) {
      const file = toOpen[0]!;
      const target = win;
      const page = pageGeneration;
      if (designLinks([file]).length) {
        // The page reads it as it reads one pasted into File › Open Link….
        target.webContents.send(CHANNELS.openLink, file);
        toOpen.shift();
        continue;
      }
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile()) throw new Error("not a file");
        if (stat.size > MAX_OPEN_BYTES) throw new Error(`larger than ${MAX_OPEN_BYTES / 2 ** 20} MiB`);
        const bytes = new Uint8Array(await fs.readFile(file));
        // The page went while it was read: the design stays first in line, and the loop gives it to the next page if that
        // one is ready already (its own openGiven returned, as this one was running), or ends until its ready.
        if (page !== pageGeneration || !pageReady || target.isDestroyed()) continue;
        target.webContents.send(CHANNELS.openFile, { name: path.basename(file), bytes });
      } catch (err) {
        if (!target.isDestroyed()) void dialog.showMessageBox(target, { type: "error", message: `${path.basename(file)} could not be opened.`, detail: errorText(err) });
      }
      toOpen.shift();
    }
  } finally {
    opening = false;
  }
}

function enqueueOpenFiles(files: readonly string[]): void {
  if (!files.length) return;
  if (tornDown) return void (startAgain = [...(startAgain ?? []), ...files]);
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
  enqueueOpenFiles(designPaths([file], "/"));
});
// A nuocad:// link likewise: this event on macOS, an argument elsewhere.
app.on("open-url", (e, link) => {
  e.preventDefault();
  enqueueOpenFiles(designLinks([link]));
});
if (!smoke) {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  enqueueOpenFiles([...designPaths(args, process.cwd()), ...designLinks(args)]);
  // macOS and Linux read the scheme from the package (scripts/electron-package.ts); Windows is told by the app. An
  // unpackaged app registers nothing: the system would start the Electron binary without the app.
  if (app.isPackaged) app.setAsDefaultProtocolClient(LINK_SCHEME);
}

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
    else installOnClose = false;
  });
  w.on("closed", () => {
    if (win === w) (win = null), pageGone("the window closed");
    if (installOnClose) {
      installOnClose = false;
      // Set first: a failure reported at once (installFailed) clears it, and the window it opens stays.
      installStarted = true;
      if (!updates.install()) installStarted = false;
    }
  });
  // A reload starts a page that has not taken given designs yet: they wait for its ready. Its agent link ends, and the
  // calls it held answer Unavailable at once.
  w.webContents.on("did-start-navigation", (d) => {
    if (reloadsPage(d, devOrigin)) pageGone("the window reloaded");
  });
  // The page's process ended (it ran out of memory, or crashed): the window would stay blank, and a packaged app has no
  // reload in its menu, so it offers one. Designs handed over meanwhile wait for the new page's ready.
  w.webContents.on("render-process-gone", (_e, d) => {
    pageGone(`the window's page ended (${d.reason})`);
    if (smoke || d.reason === "clean-exit" || w.isDestroyed()) return;
    // Not the blocking dialog: the MCP listener and compute run in this process and go on answering meanwhile.
    void dialog
      .showMessageBox(w, {
        type: "error",
        buttons: ["Reload", "Close Window"],
        defaultId: 0,
        cancelId: 1,
        message: "NuoCAD's page stopped.",
        detail: `It ended (${d.reason}). Reload starts it again, and then offers the unsaved changes it kept.`,
      })
      .then(({ response }) => {
        if (w.isDestroyed()) return;
        if (response === 0) w.webContents.reload();
        else w.close();
      });
  });
  // NUOCAD_KERNEL=replicad runs designs on the kernel before NuoCAD's own, until that one goes, as ?kernel=replicad does
  // in the browser (src/ui/boot.ts).
  const kernel = process.env["NUOCAD_KERNEL"];
  if (kernel && kernel !== "replicad") console.error(`NUOCAD_KERNEL is replicad or not set, not ${kernel}: NuoCAD runs on its own kernel`);
  void w.loadURL((devUrl ?? `${APP_ORIGIN}/index.html`) + (kernel === "replicad" ? "?kernel=replicad" : ""));
  return w;
}

app.on("web-contents-created", (_e, contents) => guard(contents));
app.on("second-instance", (_e, argv, cwd) => {
  const files = [...designPaths(argv.slice(1), cwd), ...designLinks(argv.slice(1))];
  if (tornDown) return void (startAgain = [...(startAgain ?? []), ...files]);
  if (files.length) return enqueueOpenFiles(files);
  // The window was closed while another (the MCP debug window, a licence) kept the app running: a new start brings it back.
  if (!win) return void (app.isReady() && (win = createWindow()));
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

// The page's NuoCAD › Quit NuoCAD: what the native menu's Quit does, the question about unsaved changes included.
ipcMain.on(CHANNELS.quit, (e) => fromApp(e) && app.quit());

// The design file a link names (src/ui/fetchDesign.ts asks the person first): fetched here, guarded, as the page's
// content security policy lets it reach no site but the storage services.
ipcMain.handle(CHANNELS.fetchDesign, (e, url: unknown) => (fromApp(e) && typeof url === "string" ? fetchDesignFile(url, { sameHost: true }) : { error: "refused" }));

// The system's keychain (safeStorage), for the compute token and the storage credentials.
const keychainBox: SecretBox = {
  available: async () => (await safeStorage.isAsyncEncryptionAvailable()) && (process.platform !== "linux" || linuxKeychain(safeStorage.getSelectedStorageBackend())),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};

// Compute in the main process (EL3): the page sends tasks; the HF token stays here, encrypted by the system's keychain
// where there is one.
const compute = createDesktopCompute({
  userData: app.getPath("userData"),
  fetch: (input, init) => net.fetch(input as string, init),
  box: keychainBox,
});
const refused = { ok: false, code: "auth", message: "not the app's own page", retryable: false } as const;
ipcMain.on(CHANNELS.computeConfig, (e, config: unknown) => fromApp(e) && compute.configure(config));
ipcMain.handle(CHANNELS.computeToken, (e, token: unknown) => (fromApp(e) ? compute.setToken(token) : { hasToken: false, encrypted: false }));
ipcMain.handle(CHANNELS.computeTokenState, (e) => (fromApp(e) ? compute.tokenState() : { hasToken: false, encrypted: false }));
ipcMain.handle(CHANNELS.computeRun, (e, job: unknown, task: unknown, provider: unknown) => {
  if (!fromApp(e) || typeof job !== "string" || job.length > 100) return refused;
  return compute.run(job, task, (progress) => !e.sender.isDestroyed() && e.sender.send(CHANNELS.computeProgress, { job, progress }), provider);
});
ipcMain.on(CHANNELS.computeCancel, (e, job: unknown) => fromApp(e) && typeof job === "string" && compute.cancel(job));
ipcMain.handle(CHANNELS.computeCheck, (e) => (fromApp(e) ? compute.check() : refused));

// The storage credentials the page remembers (GitHub, Dropbox, Google Drive, OneDrive, S3): in the keychain, not in the
// page's localStorage.
const storageSecrets = createStorageSecrets({ userData: app.getPath("userData"), box: keychainBox });
ipcMain.handle(CHANNELS.secretsLoad, (e) => (fromApp(e) ? storageSecrets.load() : { text: null }));
ipcMain.handle(CHANNELS.secretsSave, (e, text: unknown) => (fromApp(e) ? storageSecrets.save(text) : { kept: false, encrypted: false }));

// Signing in to Dropbox, OneDrive, Google Drive and GitHub: in the user's browser, back to a listener open only meanwhile.
const cloudSignIn = createCloudSignIn({ fetch: (input, init) => net.fetch(String(input), init), openExternal: (url) => shell.openExternal(url), googleSecret: __GOOGLE_DESKTOP_SECRET__ });
const notOurs = { ok: false, code: "Forbidden", message: "not the app's own page" } as const;
ipcMain.handle(CHANNELS.cloudSignIn, async (e, provider: unknown) => {
  if (!fromApp(e)) return notOurs;
  const answer = await cloudSignIn.signIn(provider, (code) => !e.sender.isDestroyed() && e.sender.send(CHANNELS.cloudCode, code));
  // The browser is in front now: the app comes back with the answer.
  if (answer.ok && win && !win.isDestroyed()) win.focus();
  return answer;
});
ipcMain.on(CHANNELS.cloudCancel, (e) => fromApp(e) && cloudSignIn.cancel());
ipcMain.handle(CHANNELS.cloudRefresh, (e, provider: unknown, refreshToken: unknown) => (fromApp(e) ? cloudSignIn.refresh(provider, refreshToken) : notOurs));

// Updates (EL5): what this build may do is its build.json's (scripts/electron-package.ts); an unpackaged app and the
// smoke run never update.
const updateMode = app.isPackaged && !smoke ? parseMode(readText(path.join(here, "build.json"))) : "off";
/** Nothing to update: electron-updater is not even made (its autoUpdater is made on first use). */
const noUpdater: Updater = { autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false, requestHeaders: null, checkForUpdates: async () => null, quitAndInstall: () => undefined, on: () => undefined };
const updates = createUpdates({
  updater: updateMode === "off" ? noUpdater : autoUpdater,
  mode: updateMode,
  send: (state) => win && !win.isDestroyed() && win.webContents.send(CHANNELS.updateState, state),
  // The window closed for the install, so the app would end with nothing said: it says why, and opens its window again.
  installFailed: (message) => {
    installStarted = false;
    dialog.showErrorBox("NuoCAD could not update", `${message[0]!.toUpperCase()}${message.slice(1)}. Help › Check for Updates fetches it again.`);
    if (!win && app.isReady()) win = createWindow();
  },
});
ipcMain.handle(CHANNELS.updateGet, (e) => (fromApp(e) ? updates.state() : null));
ipcMain.on(CHANNELS.updateAuto, (e, auto: unknown) => fromApp(e) && updates.configure(auto));
ipcMain.handle(CHANNELS.updateCheck, (e) => (fromApp(e) ? updates.check() : null));
// Restart to Update closes the window first, and the installer starts only once it closed: electron-updater's
// quitAndInstall starts the installer before app.quit() reaches the window's question about unsaved changes, and on
// Windows the installer ends the app a second later whatever the answer was. Cancel keeps the window and its design;
// the update then installs on the next quit.
ipcMain.on(CHANNELS.updateInstall, (e) => {
  if (!fromApp(e) || !win) return;
  installOnClose = true;
  win.close();
});

// Agent access (EL6): local agents reach the window through an MCP listener in this process, which forwards their
// requests to the page over IPC; the page answers with NuoCAD's tools as a tab does.
const agent = createAgentServer({
  version,
  stateFile: bridgeStateFile(),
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
  if (typeof on !== "boolean" || !isValidPort(p)) return agent.state();
  if (!on) unlinkWindow("Agent access was turned off");
  const before = agent.state();
  return agent.configure({ on, port: p }).then((s) => {
    // The debug window knew the listener at its old port, with a credential for it: it closes with that listener.
    const same = before.state === "listening" && s.state === "listening" && before.port === s.port;
    if (!same && debugWin && !debugWin.isDestroyed()) debugWin.close();
    return s;
  });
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
ipcMain.handle(CHANNELS.agentSetup, (e) => {
  if (!fromApp(e)) return null;
  const text = agent.setupText();
  if (text === null) return null;
  clipboard.writeText(text);
  return text.split(agent.mcpToken).join("<credential>");
});

// Tear down compute, update timers and the MCP listener only on `will-quit` (after all windows have closed):
// `before-quit` fires before `will-prevent-unload`, so cancelling Quit on unsaved changes would otherwise kill them.
// The quit waits for the programs started for This computer to end (at most a few seconds), so none outlives the app.
// It then ends with app.exit, not a second app.quit: after a quit from SIGTERM, Electron ignores a second app.quit
// (the process stayed up with no window). app.exit still emits `quit`, which electron-updater installs on.
// A start asked for meanwhile starts once it ended (startAgain), unless an installer started that will start the app
// itself (Windows' NSIS, macOS' Squirrel; Linux's AppImage started the new version already, and that start is the one
// that came here).
app.on("will-quit", (e) => {
  if (tornDown) return;
  tornDown = true;
  e.preventDefault();
  updates.close();
  void Promise.allSettled([compute.close(), agent.close()]).finally(() => {
    if (startAgain && !smoke && (!installStarted || process.platform === "linux")) app.relaunch(relaunchOptions({ platform: process.platform, appImage: process.env["APPIMAGE"], argv: process.argv, packaged: app.isPackaged, files: startAgain }));
    app.exit(0);
  });
});


function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

ipcMain.on(CHANNELS.ready, (e, problem: unknown) => {
  if (!fromApp(e)) return;
  if (smoke) return smoke.onReady(e.sender, problem);
  pageReady = true;
  void openGiven();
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
  smoke?.attach(win);
});

app.on("activate", () => {
  // macOS: the Dock icon brings back a window closed while the app ran on.
  if (tornDown) return void (startAgain ??= []);
  if (!win && app.isReady()) win = createWindow();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !installStarted) app.quit();
});

