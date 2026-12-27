// @vitest-environment happy-dom
// Design links in the mounted app (src/ui/openLink.ts, src/ui/copyLink.ts; docs/plans/2026-12-27-design-links.md): what
// each mode opens, the questions before it, a design that never finishes building, and the address afterwards. Each test
// loads the app's modules afresh, as a new page would.

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { MountedNuoCAD } from "../src/ui/mount.js";
import { fromBase64Url, readLinkText, toBase64Url } from "../src/project/link.js";
import { readDesignFile, sessionsOf } from "../src/project/container.js";
import { kernel, solver } from "./support.js";

const DEMOS = path.resolve(import.meta.dirname, "..", "demos");
const bytesOf = (name: string) => new Uint8Array(fs.readFileSync(path.join(DEMOS, `${name}.nuocad`)));
const fromDisk = async (url: string) => bytesOf(url.slice(url.lastIndexOf("/") + 1).replace(/\.nuocad.*$/, ""));
const BASICS = toBase64Url(bytesOf("sketch-basics"));

let ui: { store: typeof import("../src/ui/store.js"); demos: typeof import("../src/ui/demos.js"); replay: typeof import("../src/ui/replay.js"); open: typeof import("../src/ui/openLink.js"); win: typeof import("../src/ui/linkWindow.js"); copy: typeof import("../src/ui/copyLink.js") };
/** The runtime stops answering, as a design that hangs the kernel makes it. */
let hung = false;
let live: MountedNuoCAD | null = null;
let stopFollowing: (() => void) | null = null;

function runtime(): Transport {
  let rt: CadRuntime | null = null;
  const t: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      if (hung) return;
      rt ??= new CadRuntime(kernel, solver);
      const answer = rt.handle(body);
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: answer } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

beforeEach(async () => {
  vi.resetModules();
  hung = false;
  sessionStorage.clear();
  history.replaceState(null, "", "/");
  const { mountNuoCAD } = await import("../src/ui/mount.js");
  const { appDemos } = await import("../src/ui/demoCatalog.js");
  ui = { store: await import("../src/ui/store.js"), demos: await import("../src/ui/demos.js"), replay: await import("../src/ui/replay.js"), open: await import("../src/ui/openLink.js"), win: await import("../src/ui/linkWindow.js"), copy: await import("../src/ui/copyLink.js") };
  document.body.innerHTML = '<div id="root"></div>';
  live = mountNuoCAD(document.getElementById("root")!, { runtime: runtime() });
  await live.ready;
  ui.demos.setDemoCatalog(appDemos(fromDisk));
});
afterEach(async () => {
  vi.useRealTimers();
  stopFollowing?.();
  stopFollowing = null;
  if (!hung && state().replay) await ui.replay.stopReplay();
  live?.unmount();
  live = null;
  vi.unstubAllGlobals();
});

const state = () => ui.store.useStore.getState();
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!ok()) throw new Error(`did not happen: ${ok.toString()} (window: ${JSON.stringify(ui.win.useLinkWindow.getState().question)}, status: ${state().status?.text})`);
};
const question = () => ui.win.useLinkWindow.getState().question;
const press = async (label: string) => {
  await until(() => [...document.querySelectorAll<HTMLButtonElement>(".link-question button")].some((b) => b.textContent === label));
  [...document.querySelectorAll<HTMLButtonElement>(".link-question button")].find((b) => b.textContent === label)!.click();
};
const draw = () => state().mutate({ op: "sketch.create", params: { plane: "XY" } }, "my own sketch");
/** The page's address set, as a link opened or pasted sets it. happy-dom tells the page of it (hashchange) a moment
 *  later, also for replaceState, which a browser does not: the first link's is let pass before the page listens. */
const visit = async (hash: string) => {
  history.replaceState(null, "", `/${hash}`);
  if (stopFollowing) return;
  await new Promise((r) => setTimeout(r, 5));
  stopFollowing = ui.open.followAddress(Promise.resolve());
};

describe("opening a link", () => {
  it("opens a design in the link as an unsaved copy, and forgets the address at the first edit", async () => {
    await visit(`#name=Bracket&file=${BASICS}`);
    await until(() => state().doc.name === "Bracket");
    expect(state().doc.handle).toBeNull();
    expect(ui.store.unsaved(state()), "an untouched copy asks nothing on leaving").toBe(false);
    expect(state().snapshot!.steps.length).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(location.hash, "a reload opens it again").toContain("file=");
    expect(sessionStorage.length, "it finished").toBe(0);
    expect((await draw()).ok).toBe(true);
    await until(() => location.hash === "");
  });

  it("plays a demo by its link, and the same link pasted again", async () => {
    await visit("#demo=sketch-basics&pace=even&step=2");
    await until(() => state().replay?.playing === true);
    expect(ui.replay.usePace.getState()).toMatchObject({ mode: "even", intervalMs: 2000 });
    expect(document.querySelector(".demo-banner")!.textContent).toContain("Demo playing");
    await visit("#demo=ribs");
    await until(() => ui.demos.useDemos.getState().playing?.demo.name === "ribs");
    expect(ui.replay.usePace.getState().intervalMs).toBe(1500);
  });

  it("shows a design read-only with mode=view, to edit or watch from there", async () => {
    await visit(`#name=Plate&mode=view&file=${BASICS}`);
    await until(() => document.querySelector(".demo-banner")?.textContent?.includes("Viewing") === true);
    await until(() => state().replay!.at > 0);
    const rp = state().replay!;
    expect([rp.at, rp.playing]).toEqual([rp.histories.everything.length, false]);
    expect((await draw()).ok, "read-only").toBe(false);
    const labels = [...document.querySelectorAll(".demo-banner button")].map((b) => b.textContent);
    expect(labels).toEqual(["Edit a copy", "Watch how it was built", "×"]);
    expect(await ui.demos.takeOverDemo()).toBe(true);
    expect(state().doc).toMatchObject({ name: "Plate", handle: null });
    await until(() => location.hash === "");
  });

  it("says nothing of a design's last step to who looks at it, and says it again while it plays", async () => {
    await visit("#demo=ribs&mode=view");
    await until(() => document.querySelector(".demo-banner")?.textContent?.includes("Viewing") === true);
    const total = state().replay!.histories.everything.length;
    await until(() => state().replay!.at === total);
    expect(document.querySelector(".replay-caption, .replay-card")).toBeNull();
    await ui.replay.seek(total - 1);
    await until(() => document.querySelector(".replay-caption") !== null);
  });

  it("presents without the app around it, waits for a click, starts at a step and loops", async () => {
    await visit(`#name=Plate&mode=play&ui=none&paused&at=3&loop&file=${BASICS}`);
    await until(() => state().replay?.at === 3);
    expect(document.querySelector(".app")!.classList.contains("bare")).toBe(true);
    expect(document.querySelector(".bare-button")).not.toBeNull();
    expect(state().replay!.playing).toBe(false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    ui.replay.setPace({ mode: "fast" });
    void ui.replay.play();
    await vi.waitUntil(() => state().replay!.at === 11 && !state().replay!.playing, { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(ui.demos.LOOP_REST_MS + 10);
    await vi.waitUntil(() => state().replay!.playing || state().replay!.at < 11, { timeout: 5000 });
    vi.useRealTimers();
    ui.demos.leaveBare();
    await until(() => !document.querySelector(".app")!.classList.contains("bare"));
  });

  it("opens a design at a step, with nothing of what came after", async () => {
    await visit(`#at=3&file=${BASICS}`);
    await until(() => state().doc.name === "Linked design");
    expect(state().snapshot!.state.revision).toBe(3);
  });

  it("says why a link does not open, and leaves the design as it was", async () => {
    for (const [hash, why] of [
      [`#file=${BASICS.slice(0, 900)}`, /incomplete/],
      ["#file=a*b", /damaged/],
      ["#demo=no-such-demo", /no demo "no-such-demo"/],
      ["#demo=ribs&demo=ribs", /twice/],
    ] as const) {
      await visit(hash);
      await until(() => question() !== null);
      expect(question()!.text.join(" ")).toMatch(why);
      await press("OK");
      await until(() => question() === null);
      expect(state().doc.name).toBe("Untitled");
    }
  });

  it("says when this version builds something else than the link was made with", async () => {
    const { linkProject, toBase64Url: enc } = await import("../src/project/link.js");
    const { writeProject } = await import("../src/project/container.js");
    const read = readDesignFile(bytesOf("ribs"));
    if (!read.ok) throw new Error(read.what);
    const { project } = linkProject(read.project, { version: "0.1.0", bodies: 7, volume: 1, bounds: null });
    await visit(`#name=Old&file=${enc(writeProject(project))}`);
    await until(() => question() !== null);
    expect(question()!.text[0]).toContain("Old was made with NuoCAD 0.1.0");
    await press("OK");
    expect(state().doc.name).toBe("Old");
  });
});

describe("the person's own work", () => {
  it("is replaced only when they say so, and a link they decline leaves the address", async () => {
    await draw();
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    await visit(`#name=Bracket&file=${BASICS}`);
    await until(() => question() !== null);
    expect(question()!.text[0]).toContain("Untitled has changes that are not saved");
    await press("Cancel");
    await until(() => location.hash === "");
    expect(state().snapshot!.steps.map((s) => s.intent)).toEqual(["my own sketch"]);

    await visit(`#name=Bracket&file=${BASICS}`);
    await press("Open in a new tab");
    expect(opened.mock.calls[0]![0]).toContain(`#name=Bracket&file=${BASICS}`);
    await until(() => location.hash === "");
    expect(state().doc.name).toBe("Untitled");

    await visit(`#name=Bracket&file=${BASICS}`);
    await press("Replace it");
    await until(() => state().doc.name === "Bracket");
  });
});

describe("a design that never finishes building", () => {
  it("can be stopped, and is not opened again unasked", async () => {
    hung = true;
    const hash = `#name=Trap&file=${BASICS}`;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: Date.now() });
    void ui.open.openTextLink(hash);
    await new Promise((r) => setTimeout(r, 300));
    vi.advanceTimersByTime(5_000);
    expect(ui.win.useLinkWindow.getState().building).toBeNull();
    vi.advanceTimersByTime(6_000);
    expect(ui.win.useLinkWindow.getState().building).toBe("Trap");
    vi.useRealTimers();
    await until(() => document.querySelector(".link-building") !== null);
    expect(sessionStorage.length, "the note stands while it is stuck").toBe(1);

    // The tab was reloaded meanwhile: the note is there, and the link asks first.
    await visit(hash);
    await until(() => question()?.title === "This link did not finish last time");
    await press("Don't open it");
    await until(() => location.hash === "");
  });
});

describe("Copy Link", () => {
  it("makes a link that opens to the same design, without the session", async () => {
    await visit(`#name=Bracket&file=${BASICS}`);
    await until(() => state().doc.name === "Bracket");
    const steps = state().snapshot!.steps.map((s) => s.intent);
    const d = await ui.copy.linkedDesign(false);
    if ("error" in d) throw new Error(d.error);
    expect(d.left).toContain("session tracks");
    const link = ui.copy.copyableLink(d, { mode: "view" });
    const back = readLinkText(link);
    if (!back.ok || back.link?.source.kind !== "file") throw new Error("not read");
    expect(back.link.options).toEqual({ name: "Bracket", mode: "view" });
    const read = readDesignFile(fromBase64Url(back.link.source.data)!);
    if (!read.ok) throw new Error(read.what);
    expect(sessionsOf(read.project).size).toBe(0);
    expect(read.project.manifest["link"]).toMatchObject({ bodies: state().snapshot!.state.bodies.length });
    await ui.open.openTextLink(link.replace("mode=view&", "").replace("&mode=view", ""));
    expect(state().snapshot!.steps.map((s) => s.intent)).toEqual(steps);
  });

  it("copies from its window, and advises on the length", async () => {
    const written: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (t) => void written.push(t));
    ui.win.openCopyLink(ui.demos.useDemos.getState().list.find((d) => d.name === "ribs")!);
    await until(() => document.querySelector(".prefs.link textarea") !== null);
    expect(document.querySelector<HTMLTextAreaElement>(".prefs.link textarea")!.value).toBe("https://nuocad.com/#demo=ribs");
    [...document.querySelectorAll<HTMLButtonElement>(".link-buttons button")].find((b) => b.textContent === "Copy Link")!.click();
    await until(() => written.length === 1);
    expect(written).toEqual(["https://nuocad.com/#demo=ribs"]);
    expect(ui.copy.lengthAdvice("x".repeat(1999))).toBeNull();
    expect(ui.copy.lengthAdvice("x".repeat(3000))).toMatchObject({ tooLong: false });
    expect(ui.copy.lengthAdvice("x".repeat(40_000))).toMatchObject({ tooLong: true });
  });
});

describe("a design on another site", () => {
  it("is asked about once per site, except GitHub's file server, and fetched without credentials", async () => {
    const asked: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (u: URL, o: RequestInit) => (asked.push([String(u), o]), new Response(bytesOf("sketch-basics") as BodyInit)));
    await visit("#url=https://example.com/parts/lid.nuocad");
    await until(() => question() !== null);
    expect(question()!.text[0]).toContain("example.com");
    expect(asked).toEqual([]);
    await press("Load it");
    await until(() => state().doc.name === "lid");
    expect(asked[0]![0]).toBe("https://example.com/parts/lid.nuocad");
    expect(asked[0]![1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(await ui.open.openTextLink("https://example.com/parts/base.nuocad")).toBe("opened");
    expect(await ui.open.openTextLink("https://github.com/a/b/blob/main/c.nuocad")).toBe("opened");
    expect(asked.at(-1)![0]).toBe("https://raw.githubusercontent.com/a/b/main/c.nuocad");
  });

  it("names both causes when the browser says no more than failed", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    const r = await ui.open.openTextLink("https://raw.githubusercontent.com/a/b/main/c.nuocad");
    expect(r).toEqual({ error: [expect.stringMatching(/not reachable, or it does not let other sites read/), expect.stringMatching(/File › Open/)] });
  });
});
