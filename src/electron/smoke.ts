// The desktop app's `--smoke` test driver (tests/electron.test.ts): opens on a fresh profile, waits for the CAD
// runtime's first snapshot, prints the web APIs the window provides, and exits 0 (or 1 on failure/timeout). With
// `NUOCAD_SMOKE_AGENT_PORT`, turns on Agent access on that port, reloads, prints "smoke: agent ready", and stays open
// for the test's MCP client until stopped. Kept out of main.ts so the main entrypoint stays focused on the app's
// security boundary and runtime lifecycle.

import { app, type BrowserWindow, type WebContents } from "electron";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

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

export interface SmokeDriver {
  /** Points userData at a fresh temporary folder so the run does not share state with an open NuoCAD. */
  initProfile(): void;
  /** Watches the smoke window for load/process errors and enforces the 60 s startup timeout. */
  attach(win: BrowserWindow): void;
  /** Handles the renderer's `ready` signal for the smoke run. */
  onReady(sender: WebContents, problem: unknown): void;
}

export function createSmokeDriver(argv: readonly string[], env: NodeJS.ProcessEnv): SmokeDriver | null {
  if (!argv.includes("--smoke")) return null;
  const agentPort = Number(env["NUOCAD_SMOKE_AGENT_PORT"] ?? "") || null;
  let agentEnabled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    initProfile() {
      app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "nuocad-smoke-")));
    },

    attach(win) {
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
      timer = setTimeout(() => {
        process.stdout.write("smoke: failed: the CAD runtime did not answer within 60 s\n");
        app.exit(1);
      }, 60_000);
      timer.unref();
    },

    onReady(sender, problem) {
      if (problem === null && agentPort !== null) {
        // The agent's smoke run goes on after ready: the test stops it.
        if (agentEnabled) {
          if (timer) clearTimeout(timer);
          process.stdout.write("smoke: agent ready\n");
          return;
        }
        agentEnabled = true;
        const on = JSON.stringify({ agentAccess: true, agentPort });
        void sender.executeJavaScript(`localStorage.setItem("nuocad.compute", ${JSON.stringify(on)}); location.reload();`);
        return;
      }
      if (problem === null) {
        // What File, Also save as, voice notes and Copy use: a window without one would fail only when the user tries.
        void sender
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
    },
  };
}
