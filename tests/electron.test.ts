// The desktop edition (docs/plans/2026-12-20-electron-edition.md, step EL1): what the window may load and open
// (src/electron/appFiles.ts, under Node), and a smoke run of the real app: the browser app and the main process built
// into a temp folder, Electron opened on it with --smoke, which exits 0 once the CAD runtime answered its first snapshot
// in the window; and with Agent access on (EL6), an agent's MCP calls landing in that window. The smoke runs skip where
// the Electron binary was not downloaded, or on Linux without a display.

import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appFile, CONTENT_SECURITY_POLICY, contentType, designLinks, designPaths, isAppUrl, opensInWindow, opensOutside, relaunchOptions, reloadsPage, STORAGE_HOSTS } from "../src/electron/appFiles.js";
import { electronNotice, lgplSources } from "../vite.config.js";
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
    expect(opensInWindow("app://nuocad/LICENSES.chromium.html")).toBe(true);
    for (const url of ["app://nuocad/index.html", "app://other/licences.txt", "https://nuocad.com/licences.txt", "app://nuocad/assets/LICENSES.chromium.html"]) expect(opensInWindow(url), url).toBe(false);
  });

  // Value: protects=only a reload of the app ends the window's agent link and its readiness for given designs; a file
  // dropped on the window or a link off the app, which will-navigate cancels after it started, leaves both as they
  // were; fails_when=main.ts's did-start-navigation resets on every main-frame navigation again; why_new=review finding
  // (the page showed Linked while agents got Unavailable after a drop); seam=none; no_claim=Electron's event order.
  it("counts only a navigation to the app itself as a reload of the window's page", () => {
    const nav = (url: string, more: Partial<{ isMainFrame: boolean; isSameDocument: boolean }> = {}) => ({ isMainFrame: true, isSameDocument: false, url, ...more });
    expect(reloadsPage(nav("app://nuocad/index.html"), null)).toBe(true);
    expect(reloadsPage(nav("http://localhost:5173/"), "http://localhost:5173")).toBe(true);
    for (const url of ["file:///Users/someone/plate.nuocad", "https://nuocad.com/", "app://other/index.html"]) expect(reloadsPage(nav(url), null), url).toBe(false);
    expect(reloadsPage(nav("app://nuocad/index.html#sketch", { isSameDocument: true }), null)).toBe(false);
    expect(reloadsPage(nav("app://nuocad/licences.txt", { isMainFrame: false }), null)).toBe(false);
  });

  // Value: protects=a .nuocad file opened with the app on Windows or Linux reaches the page, resolved where the start
  // came from, while Electron's own arguments, flags and other files do not; fails_when=the filter takes a flag or
  // another extension, or a relative path is left relative; why_new=EL4's file association; seam=none.
  // Value: protects=a design opened with the app while it quits (or Restart to Update's new version on Linux, which
  // starts before the old one has ended) starts the app again once it ended, with that design: the same program, on
  // Linux the AppImage file the update replaced rather than its mount; fails_when=the mount's path or the old
  // arguments are used, so the start fails or opens the wrong files; why_new=final review of the desktop edition (red
  // team); seam=relaunchOptions, which main.ts's will-quit hands to app.relaunch; no_claim=the quit itself.
  it("starts again after a quit with the designs asked for meanwhile, as the same program", () => {
    const files = ["/home/a/part.nuocad"];
    expect(relaunchOptions({ platform: "linux", appImage: "/home/a/NuoCAD.AppImage", argv: ["/tmp/.mount_x/nuocad", "--flag"], packaged: true, files })).toEqual({ execPath: "/home/a/NuoCAD.AppImage", args: files });
    expect(relaunchOptions({ platform: "darwin", appImage: "/ignored", argv: ["/Applications/NuoCAD.app/Contents/MacOS/NuoCAD"], packaged: true, files: [] })).toEqual({ args: [] });
    expect(relaunchOptions({ platform: "win32", appImage: undefined, argv: ["electron.exe", "dist-electron/main.js", "old.nuocad"], packaged: false, files })).toEqual({ args: ["dist-electron/main.js", ...files] });
  });

  it("takes the .nuocad files a start names, and nothing else", () => {
    const cwd = path.resolve("/home/ada/designs");
    expect(designPaths(["dist/electron/main.js", "--smoke", "bracket.nuocad", "/tmp/Plate.NUOCAD", "notes.txt", "--open=x.nuocad", "-psn_0_1234"], cwd)).toEqual([
      path.join(cwd, "bracket.nuocad"),
      path.resolve("/tmp/Plate.NUOCAD"),
    ]);
  });

  it("takes nuocad:// links among the arguments, and none as a file", () => {
    const args = ["dist/electron/main.js", "nuocad://open#demo=ribs", "NuoCAD://open#url=https://example.com/a.nuocad", "https://nuocad.com/#demo=ribs", "plate.nuocad", `nuocad://open#file=${"A".repeat(3 * 2 ** 20)}`];
    expect(designLinks(args)).toEqual(args.slice(1, 3));
    expect(designPaths(args, root)).toEqual([path.join(root, "plate.nuocad")]);
  });

  it("lets scripts come from the app only, and compiles WASM without eval", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    // Compute runs in the main process: the page reaches the storage services, by name, and no other web server.
    const connect = CONTENT_SECURITY_POLICY.split("; ").find((d) => d.startsWith("connect-src "))!;
    expect(connect).toBe(`connect-src 'self' data: blob: ${STORAGE_HOSTS.join(" ")}`);
    expect(CONTENT_SECURITY_POLICY.replace(connect, "")).not.toMatch(/https:/);
    for (const h of STORAGE_HOSTS) expect(h).toMatch(/^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    for (const h of ["https://api.github.com", "https://api.dropboxapi.com", "https://content.dropboxapi.com", "https://graph.microsoft.com", "https://www.googleapis.com"]) expect(STORAGE_HOSTS).toContain(h);
    // Agents reach the window over IPC (EL6): the page reaches no local port either.
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/127\.0\.0\.1|localhost/);
  });
});

describe("the desktop app's notices", () => {
  // Value: protects=the desktop's licences.txt names the app as the place that ships the LGPL libraries, keeps the one
  // archive text nuocad.com's has, and carries Electron's licence and the written offer for Electron's own LGPL parts
  // with the version and the contact; fails_when=the wording forks, or the offer loses its version, term or address;
  // why_new=EL4 (decision 5); seam=vite.config.ts; no_claim=the legal reading itself.
  it("names the app as the place, and offers Electron's LGPL source in writing", () => {
    const sources = "replicad 66aa https://example.invalid/p\n";
    const web = lgplSources(sources, "0123456789abcdef").split("\n");
    const app = lgplSources(sources, "0123456789abcdef", { place: "this app" }).split("\n");
    expect(app[0]).toBe(web[0]!.replace("as nuocad.com ships", "as this app ships"));
    expect(app.slice(1)).toEqual(web.slice(1));
    const notice = electronNotice("Copyright (c) Electron contributors\n…\n", "45.8.2").replace(/[ \n]+/g, " ");
    expect(notice).toContain("Copyright (c) Electron contributors");
    expect(notice).toContain("LICENSES.chromium.html");
    expect(notice).toMatch(/Written offer of source \(LGPL 2\.1, section 6\(c\)\)/);
    expect(notice).toContain("source code of FFmpeg and Chromium");
    expect(notice).toContain("are in the Electron 45.8.2 it contains");
    expect(notice).toContain("at least three years after");
    expect(notice).toContain("contact@unger.software and name Electron 45.8.2.");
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

/** The Electron binary, when its package downloaded it; null otherwise. Read from the package's path.txt, never by
 *  require("electron"): that downloads the binary when it is missing, and this lane runs without the network. */
function electronBinary(): string | null {
  try {
    const dir = path.dirname(createRequire(import.meta.url).resolve("electron/package.json"));
    const name = fs.readFileSync(path.join(dir, "path.txt"), "utf8").trim();
    const p = process.env["ELECTRON_OVERRIDE_DIST_PATH"] ? path.join(process.env["ELECTRON_OVERRIDE_DIST_PATH"], name || "electron") : path.join(dir, "dist", name);
    return name && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

const binary = electronBinary();
const display = process.platform !== "linux" || !!process.env["DISPLAY"] || !!process.env["WAYLAND_DISPLAY"];

/** Electron as itself, not as Node (a test runner started from an Electron app may pass the variable on). */
function electronEnv(over: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...over };
  delete env["ELECTRON_RUN_AS_NODE"];
  return env;
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe.skipIf(!binary || !display)("the desktop app", () => {
  let out = "";
  beforeAll(async () => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-electron-"));
    // As scripts/electron-package.ts builds it: without inline scripts, which the window's Content-Security-Policy refuses.
    vi.stubEnv("VITE_EDITION", "desktop");
    await build({ configFile: "vite.config.ts", logLevel: "error", build: { outDir: path.join(out, "app"), emptyOutDir: true } });
    vi.unstubAllEnvs();
    await build({ configFile: "vite.electron.config.ts", logLevel: "error", build: { outDir: path.join(out, "electron") } });
    await build({ configFile: "vite.electron.config.ts", mode: "preload", logLevel: "error", build: { outDir: path.join(out, "electron") } });
  }, 120_000);
  afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

  it("opens its window and the CAD runtime answers there", async () => {
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(binary!, [path.join(out, "electron", "main.js"), "--smoke"], { env: electronEnv() });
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
  }, 120_000);

  // Value: protects=design.md success criterion 13 in the real app: with Agent access on, an agent's MCP edit lands in
  // the window, with no bridge, through the main process's listener, Electron's IPC and the preload; fails_when=any of
  // main.ts's agent channels, the preload's agent API, agent.ts's desktop branch or the page's CSP breaks the link;
  // why_new=EL6; seam=NUOCAD_SMOKE_AGENT_PORT and XDG_CONFIG_HOME (the credential's folder); no_claim=Claude Code or
  // Codex themselves, or the Preferences page.
  it("lets an agent work in its window through its own MCP listener", async () => {
    const config = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-electron-config-"));
    const port = await freePort();
    const child = spawn(binary!, [path.join(out, "electron", "main.js"), "--smoke"], { env: electronEnv({ NUOCAD_SMOKE_AGENT_PORT: String(port), XDG_CONFIG_HOME: config }) });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const exited = new Promise<void>((r) => child.on("exit", () => r()));
    const client = new Client({ name: "electron-test", version: "0" });
    try {
      for (let i = 0; i < 900 && !stdout.includes("smoke: agent ready") && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
      expect(stdout, stderr).toContain("smoke: agent ready");
      const token = fs.readFileSync(path.join(config, "nuocad", "bridge-mcp-token"), "utf8").trim();
      expect(fs.readFileSync(path.join(config, "nuocad", "bridge-current.port"), "utf8").trim()).toBe(String(port));
      const url = `http://127.0.0.1:${port}`;
      let linked = false;
      for (let i = 0; i < 100 && !linked; i++) {
        const r = await fetch(`${url}/mcp/status`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
        linked = r?.ok === true && ((await r.json()) as { linked?: unknown }).linked === true;
        if (!linked) await new Promise((r) => setTimeout(r, 100));
      }
      expect(linked, stderr).toBe(true);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      const made = await client.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch from the smoke test", expected_revision: 0 } });
      expect(made.isError, JSON.stringify(made)).toBeFalsy();
      const state = (await client.callTool({ name: "get_state", arguments: {} })) as { structuredContent?: { revision?: unknown } };
      expect(state.structuredContent?.revision).toBe(1);
      expect(stderr).not.toMatch(/^page: /m);
    } finally {
      await client.close().catch(() => undefined);
      child.kill();
      await exited;
      fs.rmSync(config, { recursive: true, force: true });
    }
  }, 150_000);
});
