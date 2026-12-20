// The desktop edition's preload (docs/plans/2026-12-20-electron-edition.md, step EL1): runs sandboxed, before the page,
// and gives it `window.nuocadDesktop` (api.ts) through the context bridge, and nothing else: no Node, no ipcRenderer,
// no Electron object reaches the page. Each function sends one fixed channel with a payload checked here and again in
// the main process. Built as one CommonJS file (vite.electron.config.ts), since a sandboxed preload is no module.

import { contextBridge, ipcRenderer } from "electron";
import { version } from "../../package.json";
import { CHANNELS, MAX_TITLE, type DesktopApi } from "./api.js";

let readySent = false;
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
};

contextBridge.exposeInMainWorld("nuocadDesktop", api);
