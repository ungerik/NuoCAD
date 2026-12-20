// The desktop edition (docs/plans/2026-12-20-electron-edition.md, step EL1): what the window may load and open
// (src/electron/appFiles.ts, under Node), and a smoke run of the real app: the browser app and the main process built
// into a temp folder, Electron opened on it with --smoke, which exits 0 once the CAD runtime answered its first snapshot
// in the window. The smoke run skips where the Electron binary was not downloaded, or on Linux without a display.

import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { appFile, CONTENT_SECURITY_POLICY, contentType, isAppUrl, opensInWindow, opensOutside } from "../src/electron/appFiles.js";
import { desktop, desktopDownload, downloadUrl, visitorSystem } from "../src/ui/desktop.js";
import type { DesktopApi } from "../src/electron/api.js";

const root = path.resolve("/srv/nuocad-app");

describe("app files", () => {
  it("maps app://nuocad/ paths into the app folder", () => {
    expect(appFile(root, "app://nuocad/index.html")).toBe(path.join(root, "index.html"));
    expect(appFile(root, "app://nuocad/")).toBe(path.join(root, "index.html"));
    expect(appFile(root, "app://nuocad/assets/worker-x.js?v=1#f")).toBe(path.join(root, "assets", "worker-x.js"));
    expect(appFile(root, "app://nuocad/assets/a%20b.png")).toBe(path.join(root, "assets", "a b.png"));
  });

  it("answers nothing outside the app folder or for another origin", () => {
    // A dot segment, plain or encoded, is resolved by the URL itself: it stays at the folder's top.
    expect(appFile(root, "app://nuocad/../etc/passwd")).toBe(path.join(root, "etc", "passwd"));
    expect(appFile(root, "app://nuocad/%2e%2e/%2e%2e/etc/passwd")).toBe(path.join(root, "etc", "passwd"));
    for (const url of [
      "app://nuocad/assets/..%2f..%2fsecret",
      "app://nuocad/assets/..%5c..%5csecret",
      "app://nuocad/a%00b",
      "app://nuocad/%E0%A4%A",
      "app://other/index.html",
      "file:///srv/nuocad-app/index.html",
      "https://nuocad/index.html",
      "not a url",
    ]) expect(appFile(root, url), url).toBeNull();
  });

  it("serves WASM, scripts and the demo projects under their types", () => {
    expect(contentType("/x/occt.wasm")).toBe("application/wasm");
    expect(contentType("/x/index-A.js")).toBe("text/javascript; charset=utf-8");
    expect(contentType("/x/index.html")).toBe("text/html; charset=utf-8");
    expect(contentType("/x/plate.nuocad")).toBe("application/zip");
    expect(contentType("/x/unknown.bin")).toBe("application/octet-stream");
  });

  it("keeps the window on the app, and only web and mail links go to the browser", () => {
    expect(isAppUrl("app://nuocad/index.html", null)).toBe(true);
    expect(isAppUrl("app://evil/index.html", null)).toBe(false);
    expect(isAppUrl("http://localhost:5173/", null)).toBe(false);
    expect(isAppUrl("http://localhost:5173/src/main.tsx", "http://localhost:5173")).toBe(true);
    expect(isAppUrl("https://nuocad.com/", "http://localhost:5173")).toBe(false);
    expect(opensOutside("https://nuocad.com/legal-notice/")).toBe(true);
    expect(opensOutside("mailto:someone@example.com")).toBe(true);
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "x-apple.systempreferences:", "app://nuocad/"]) expect(opensOutside(url), url).toBe(false);
    // The licences open in a window of the app's own; its pages and other origins' files do not.
    expect(opensInWindow("app://nuocad/licences.txt")).toBe(true);
    for (const url of ["app://nuocad/index.html", "app://other/licences.txt", "https://nuocad.com/licences.txt"]) expect(opensInWindow(url), url).toBe(false);
  });

  it("lets scripts come from the app only, and compiles WASM without eval", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    // Compute runs in the main process: the page reaches no web server.
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https:/);
  });
});

describe("desktop downloads in the web edition", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  const linux = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

  it("picks the visitor's system from the client hints, else the user agent", () => {
    expect(visitorSystem({ userAgent: mac })).toBe("mac");
    expect(visitorSystem({ userAgent: win })).toBe("windows");
    expect(visitorSystem({ userAgent: linux })).toBe("linux");
    expect(visitorSystem({ userAgent: linux, userAgentData: { platform: "Windows" } })).toBe("windows");
    expect(visitorSystem({ userAgent: mac, userAgentData: { platform: "macOS", mobile: false } })).toBe("mac");
    for (const userAgent of ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "Mozilla/5.0 (Linux; Android 15; Pixel 9)", "Mozilla/5.0 (X11; CrOS x86_64 16000.0.0)", "curl/8"]) expect(visitorSystem({ userAgent }), userAgent).toBeNull();
    expect(visitorSystem({ userAgent: linux, userAgentData: { platform: "Android", mobile: true } })).toBeNull();
  });

  it("links the newest release's file, whose name carries no version, or the release page", () => {
    expect(downloadUrl("mac")).toBe("https://github.com/ungerik/NuoCAD/releases/latest/download/NuoCAD-mac-arm64.dmg");
    expect(desktopDownload({ userAgent: win }).url).toBe("https://github.com/ungerik/NuoCAD/releases/latest/download/NuoCAD-win-x64.exe");
    expect(desktopDownload({ userAgent: "curl/8" }).url).toBe("https://github.com/ungerik/NuoCAD/releases/latest");
  });

  it("knows the desktop edition by its preload's API only", () => {
    expect(desktop({})).toBeNull();
    expect(desktop({ nuocadDesktop: { edition: "desktop", version: "0.1.0", platform: "darwin" } as unknown as DesktopApi })?.platform).toBe("darwin");
  });
});

/** The Electron binary, when its package downloaded it; null otherwise. */
function electronBinary(): string | null {
  try {
    const p = createRequire(import.meta.url)("electron") as unknown;
    return typeof p === "string" && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

const binary = electronBinary();
const display = process.platform !== "linux" || !!process.env["DISPLAY"] || !!process.env["WAYLAND_DISPLAY"];

describe.skipIf(!binary || !display)("the desktop app", () => {
  it("opens its window and the CAD runtime answers there", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-electron-"));
    try {
      await build({ configFile: "vite.config.ts", logLevel: "error", build: { outDir: path.join(out, "app"), emptyOutDir: true } });
      await build({ configFile: "vite.electron.config.ts", logLevel: "error", build: { outDir: path.join(out, "electron") } });
      await build({ configFile: "vite.electron.config.ts", mode: "preload", logLevel: "error", build: { outDir: path.join(out, "electron") } });
      const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        // Electron as itself, not as Node (a test runner started from an Electron app may pass the variable on).
        const env = { ...process.env };
        delete env["ELECTRON_RUN_AS_NODE"];
        const child = spawn(binary!, [path.join(out, "electron", "main.js"), "--smoke"], { env });
        let stdout = "", stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
        child.on("exit", (code) => resolve({ code, stdout, stderr }));
      });
      expect(stdout, stderr).toContain("smoke: ready");
      // The web APIs File › Open and Save, Also save as, voice notes and Copy use are there.
      const apis = JSON.parse(/^smoke: apis (.*)$/m.exec(stdout)?.[1] ?? "{}") as Record<string, boolean>;
      expect(apis).toMatchObject({ showOpenFilePicker: true, showSaveFilePicker: true, showDirectoryPicker: true, getUserMedia: true, MediaRecorder: true, clipboardWrite: true, localStorage: true, secureContext: true });
      expect(code).toBe(0);
      // The page logged no error (a refused script or WASM under the Content-Security-Policy would).
      expect(stderr).not.toMatch(/^page: /m);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});
