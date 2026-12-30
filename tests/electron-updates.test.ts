// The desktop app's updates (docs/plans/2026-12-20-electron-edition.md, step EL5): src/electron/updates.ts over a
// stand-in for electron-updater, and the page's words and Help items (src/ui/updates.ts).

import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopApi, UpdateState } from "../src/electron/api.js";
import { createUpdates, parseMode, type Updater } from "../src/electron/updates.js";
import { checkAnswer, releaseUrl, updateMenuItems, updateNews } from "../src/ui/updates.js";

type Listener = (arg: unknown) => void;

/** electron-updater as a script: each check answers what `next` says, through the same events. */
function fakeUpdater(next: () => "none" | { version: string } | Error) {
  const on = new Map<string, Listener[]>();
  const emit = (event: string, arg?: unknown) => (on.get(event) ?? []).forEach((l) => l(arg));
  const u: Updater & { checks: number; installs: number; installFails: boolean; downloadFails: boolean; emit: typeof emit } = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    requestHeaders: null,
    checks: 0,
    installs: 0,
    installFails: false,
    downloadFails: false,
    emit,
    async checkForUpdates() {
      u.checks++;
      emit("checking-for-update");
      const n = next();
      if (n instanceof Error) {
        emit("error", n);
        throw n;
      }
      if (n === "none") return emit("update-not-available", {});
      emit("update-available", n);
      if (u.autoDownload && u.downloadFails) {
        // electron-updater reports a failed download as an error event and answers with the download's promise, rejected.
        const failed = new Error("net::ERR_CONNECTION_RESET");
        emit("error", failed);
        return { downloadPromise: Promise.reject(failed) };
      }
      if (u.autoDownload) {
        emit("download-progress", { percent: 42.4 });
        emit("update-downloaded", n);
      }
      return null;
    },
    quitAndInstall() {
      u.installs++;
      if (u.installFails) emit("error", new Error("the installer did not start"));
    },
    on(event, listener) {
      on.set(event, [...(on.get(event) ?? []), listener]);
    },
  };
  return u;
}

afterEach(() => void vi.useRealTimers());

describe("updates in the main process", () => {
  // Value: protects=a build without build.json (an unpackaged app, a local package) never updates, and a release build
  // takes only the two modes the package script writes; fails_when=a missing or odd file falls back to installing;
  // why_new=EL5; seam=none.
  it("reads what the build may do, and does nothing without it", () => {
    expect([parseMode('{"updates":"install"}'), parseMode('{"updates":"notify"}'), parseMode('{"updates":"yes"}'), parseMode("{"), parseMode(null)]).toEqual(["install", "notify", "off", "off", "off"]);
  });

  // Value: protects=checks run only while the page's preference allows, first after a short wait and then daily, and
  // stop when it is turned off; a downloaded version waits for the restart and is installed only on request;
  // fails_when=the timer starts before the page answers, keeps running when turned off, or quitAndInstall runs without
  // a download; why_new=EL5 (decision 3, the privacy policy's "how to turn them off"); seam=a stand-in updater.
  it("checks while allowed, downloads, and installs when asked", async () => {
    vi.useFakeTimers();
    let answer: "none" | { version: string } = "none";
    const u = fakeUpdater(() => answer);
    const sent: UpdateState[] = [];
    const up = createUpdates({ updater: u, mode: "install", send: (s) => sent.push(s), firstDelayMs: 1000, intervalMs: 5000 });
    expect([u.autoDownload, u.autoInstallOnAppQuit, u.allowPrerelease]).toEqual([true, true, false]);
    // No id for this install goes to GitHub (the privacy policy's Updates names what a check sends).
    expect(u.requestHeaders).toEqual({ "x-user-staging-id": "" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(u.checks).toBe(0); // the page has not said yet
    up.configure(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(u.checks).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect([u.checks, up.state().phase]).toEqual([1, "none"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(u.checks).toBe(2);
    up.configure(false);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(u.checks).toBe(2);
    expect(up.install()).toBe(false);
    expect(u.installs).toBe(0); // nothing downloaded
    answer = { version: "0.2.0" };
    expect(await up.check()).toMatchObject({ phase: "ready", version: "0.2.0", percent: 100, auto: false });
    expect(sent.map((s) => s.phase)).toContain("downloading");
    // Ready stays ready: nothing newer is fetched over it, and the restart installs it.
    answer = { version: "0.3.0" };
    expect((await up.check()).version).toBe("0.2.0");
    expect(up.install()).toBe(true);
    expect([u.checks, u.installs]).toEqual([3, 1]);
    up.close();
  });

  // Value: protects=an install that fails after the download says so and lets Check for Updates try again, instead of
  // showing a ready version for ever; fails_when=errors are ignored while ready even during the install; why_new=
  // adversarial review; seam=a stand-in updater; no_claim=which installer errors electron-updater reports.
  it("says when the downloaded version could not be installed, and checks again after", async () => {
    let answer: "none" | { version: string } = { version: "0.2.0" };
    const u = fakeUpdater(() => answer);
    const failed: string[] = [];
    const up = createUpdates({ updater: u, mode: "install", send: () => undefined, installFailed: (m) => void failed.push(m) });
    expect((await up.check()).phase).toBe("ready");
    u.installFails = true;
    expect(up.install()).toBe(false);
    expect(up.state()).toMatchObject({ phase: "error", message: expect.stringContaining("could not be installed") });
    // The window closed for the install, so the main process is told too (it says so in a dialog, and opens a window).
    expect(failed).toEqual([expect.stringContaining("could not be installed")]);
    answer = "none";
    await up.check();
    expect(u.checks).toBe(2);
    up.close();
  });

  // Value: protects=on macOS a downloaded version Squirrel.Mac refuses afterwards (electron-updater says "downloaded"
  // first) is no longer offered for Restart to Update, which would close the window and wait for ever; a failed
  // background download leaves no unhandled rejection in the main process; fails_when=an error while ready is ignored,
  // or the download's promise is left unhandled (vitest fails the run on one); why_new=final review (Codex);
  // seam=a stand-in updater; no_claim=which errors Squirrel.Mac reports.
  it("drops a downloaded version that cannot be prepared, and a failed download throws nowhere", async () => {
    const u = fakeUpdater(() => ({ version: "0.2.0" }));
    const up = createUpdates({ updater: u, mode: "install", send: () => undefined });
    expect((await up.check()).phase).toBe("ready");
    u.emit("error", new Error("Code signature at URL did not pass validation"));
    expect(up.state()).toMatchObject({ phase: "error", message: expect.stringContaining("could not be prepared for install") });
    expect(up.install()).toBe(false);
    expect(u.installs).toBe(0);
    u.downloadFails = true;
    expect(await up.check()).toMatchObject({ phase: "error", message: "net::ERR_CONNECTION_RESET" });
    expect(u.checks).toBe(2);
    await new Promise((r) => setTimeout(r, 0));
    up.close();
  });

  // Value: protects=a build that cannot replace itself (macOS signed ad hoc) only announces the version, and a build
  // without updates answers why; an error is reported, not thrown; fails_when=notify mode downloads, or off mode calls
  // the updater; why_new=EL5 with decision 2; seam=a stand-in updater.
  it("announces where it cannot install, and says why it cannot check", async () => {
    const u = fakeUpdater(() => ({ version: "0.2.0" }));
    const notify = createUpdates({ updater: u, mode: "notify", send: () => undefined });
    expect([u.autoDownload, u.autoInstallOnAppQuit]).toEqual([false, false]);
    expect(await notify.check()).toMatchObject({ phase: "available", version: "0.2.0" });
    notify.install();
    expect(u.installs).toBe(0);
    const failing = createUpdates({ updater: fakeUpdater(() => new Error("net::ERR_INTERNET_DISCONNECTED")), mode: "install", send: () => undefined });
    expect(await failing.check()).toMatchObject({ phase: "error", message: "net::ERR_INTERNET_DISCONNECTED" });
    const off = fakeUpdater(() => "none");
    const none = createUpdates({ updater: off, mode: "off", send: () => undefined });
    none.configure(true);
    expect([(await none.check()).phase, off.checks, none.state().auto]).toEqual(["error", 0, false]);
  });
});

describe("updates in the page", () => {
  const api = (calls: string[]): DesktopApi => ({ updates: { install: () => void calls.push("install"), check: async () => ({ mode: "install", auto: true, phase: "none" }) } }) as unknown as DesktopApi;

  // Value: protects=the status bar speaks once per new state, and the Help menu offers Restart to Update only for a
  // downloaded version and the download only where the app cannot install; fails_when=the same state repeats its news,
  // or a build without updates shows the items; why_new=EL5; seam=none.
  it("says when a version is ready, and offers the restart or the download", () => {
    const ready: UpdateState = { mode: "install", auto: true, phase: "ready", version: "0.2.0" };
    expect(updateNews(null, ready)).toBe("NuoCAD 0.2.0 is ready: it installs when you quit, or now by Help › Restart to Update");
    expect(updateNews(ready, ready)).toBeNull();
    expect(updateNews(null, { mode: "notify", auto: true, phase: "available", version: "0.2.0" })).toBe("NuoCAD 0.2.0 is out: Help › Download NuoCAD 0.2.0");
    expect(checkAnswer({ mode: "install", auto: true, phase: "none" })).toEqual({ text: "NuoCAD is up to date", error: false });
    expect(checkAnswer({ mode: "install", auto: true, phase: "error", message: "offline" })).toEqual({ text: "Check for Updates: offline", error: true });
    const calls: string[] = [];
    const labels = (s: UpdateState | null) => updateMenuItems(api(calls), s).map((i) => (typeof i === "string" ? i : "label" in i ? i.label : i.heading));
    expect(labels(null)).toEqual([]);
    expect(labels({ mode: "off", auto: false, phase: "idle" })).toEqual([]);
    expect(labels({ mode: "install", auto: true, phase: "none" })).toEqual(["Check for Updates"]);
    expect(labels(ready)).toEqual(["Check for Updates", "Restart to Update (0.2.0)"]);
    expect(labels({ mode: "notify", auto: true, phase: "available", version: "0.2.0" })).toEqual(["Check for Updates", "Download NuoCAD 0.2.0"]);
    const restart = updateMenuItems(api(calls), ready)[1];
    if (restart && typeof restart !== "string" && "run" in restart) restart.run?.();
    expect(calls).toEqual(["install"]);
    expect(releaseUrl("0.2.0")).toBe("https://github.com/ungerik/NuoCAD/releases/tag/v0.2.0");
  });
});

describe("the update setting", () => {
  // Value: protects=the desktop app's General page has Check for updates automatically, on by default, and the web
  // edition's does not; fails_when=the row shows in the browser, or the row
  // names another setting; why_new=EL5's way to turn the checks off (the privacy policy names it); seam=prefsPages.ts.
  it("is on the General page in the desktop app only", async () => {
    const { DEFAULT_PREFS } = await import("../src/ui/prefs.js");
    expect(DEFAULT_PREFS.check_for_updates).toBe(true);
    vi.resetModules();
    const web = (await import("../src/ui/dialogs/prefsPages.js")).PAGES;
    expect(web[0]).toMatchObject({ id: "General", sections: [{ title: "Unsaved changes" }] });
    vi.resetModules();
    // The compute settings follow the desktop app at import (src/ui/compute.ts): a stand-in that answers nothing.
    const none = async () => ({ hasToken: false, encrypted: true });
    vi.stubGlobal("nuocadDesktop", { edition: "desktop", compute: { configure: () => undefined, setToken: none, tokenState: none } });
    try {
      const pages = (await import("../src/ui/dialogs/prefsPages.js")).PAGES;
      expect(pages[0]).toMatchObject({ id: "General", sections: [{ title: "Unsaved changes" }, { title: "Updates", rows: [{ kind: "check", setting: "check_for_updates" }] }] });
      expect(pages.map((p) => p.id)).toEqual(web.map((p) => p.id));
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
