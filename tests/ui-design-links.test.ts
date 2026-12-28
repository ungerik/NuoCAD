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
    const button = document.querySelector<HTMLButtonElement>(".link-building button")!;
    expect(button.textContent).toBe("Stop");
    expect(sessionStorage.length, "the note stands while it is stuck").toBe(1);

    // The tab was reloaded meanwhile: the note is there, and the link asks first.
    await visit(hash);
    await until(() => question()?.title === "This link did not finish last time");
    await press("Don't open it");
    await until(() => location.hash === "");
  });
});

describe("Stop", () => {
  it("loads the page again without the link and its note", async () => {
    await visit(`#name=Trap&mode=view&file=${BASICS}`);
    await until(() => state().replay !== null && state().replay!.at > 0);
    const reload = vi.spyOn(location, "reload").mockImplementation(() => undefined);
    sessionStorage.setItem("nuocad.link", "1");
    // Set until it shows: the replay still runs, and takes the notice away when it ends.
    await until(() => {
      ui.win.useLinkWindow.setState({ building: "Trap" });
      return document.querySelector(".link-building button") !== null;
    });
    document.querySelector<HTMLButtonElement>(".link-building button")!.click();
    expect(reload).toHaveBeenCalledOnce();
    expect([location.hash, sessionStorage.length]).toEqual(["", 0]);
  });
});

describe("Open Link", () => {
  it("opens the link typed at Enter", async () => {
    ui.win.openOpenLink();
    await until(() => document.querySelector(".prefs.link textarea") !== null);
    const field = document.querySelector<HTMLTextAreaElement>(".prefs.link textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, `#name=Typed&file=${BASICS}`);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await until(() => !document.querySelector<HTMLButtonElement>(".link-buttons .primary")!.disabled);
    const behind = vi.fn();
    addEventListener("keydown", behind);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    expect(behind, "the app's own keys do not run behind the window").not.toHaveBeenCalled();
    removeEventListener("keydown", behind);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await until(() => state().doc.name === "Typed");
  });
});

describe("Copy Link", () => {
  it("makes the link anew when it is asked for again while its window is open", async () => {
    await visit(`#name=Bracket&file=${BASICS}`);
    await until(() => state().doc.name === "Bracket");
    const field = () => document.querySelector<HTMLTextAreaElement>(".prefs.link textarea");
    ui.win.openCopyLink();
    await until(() => field() !== null);
    const first = field()!.value;
    expect((await draw()).ok).toBe(true);
    ui.win.openCopyLink(null, { mode: "view" });
    await until(() => field() !== null && field()!.value.includes("mode=view"));
    expect(field()!.value.split("file=")[1]).not.toBe(first.split("file=")[1]);
  });

  it("records nothing of a replay shown at the design's own revision", async () => {
    await visit(`#name=Bracket&at=3&file=${BASICS}`);
    await until(() => state().doc.name === "Bracket");
    expect(await ui.open.openTextLink("#demo=ribs&mode=view&at=3")).toHaveProperty("opened");
    expect(state().snapshot!.state.revision).toBe(3);
    const d = await ui.copy.linkedDesign(false);
    if ("error" in d) throw new Error(d.error);
    const read = readDesignFile(fromBase64Url(d.data)!);
    expect(read.ok && read.project.manifest["link"]).toBeUndefined();
  });

  it("never offers the link with the session while the one without is made", async () => {
    await visit(`#name=Bracket&file=${BASICS}`);
    await until(() => state().doc.name === "Bracket");
    ui.win.openCopyLink();
    const field = () => document.querySelector<HTMLTextAreaElement>(".prefs.link textarea");
    const include = () => document.querySelector<HTMLInputElement>('.prefs.link .full input[type="checkbox"]')!;
    await until(() => field() !== null);
    include().click();
    await until(() => include().checked && field() !== null);
    const log = state().fetchLog;
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    ui.store.useStore.setState({ fetchLog: async () => (await held, log()) });
    include().click();
    await until(() => field() === null);
    expect(document.querySelector<HTMLButtonElement>(".link-buttons .primary")!.disabled).toBe(true);
    go();
    await until(() => field() !== null);
  });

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
    expect(asked[0]![1]).toMatchObject({ redirect: "error", credentials: "omit", referrerPolicy: "no-referrer" });
    expect(await ui.open.openTextLink("https://example.com/parts/base.nuocad")).toHaveProperty("opened");
    expect(await ui.open.openTextLink("https://github.com/a/b/blob/main/c.nuocad")).toHaveProperty("opened");
    expect(asked.at(-1)![0]).toBe("https://raw.githubusercontent.com/a/b/main/c.nuocad");
  });

  it("names both causes when the browser says no more than failed", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    const r = await ui.open.openTextLink("https://raw.githubusercontent.com/a/b/main/c.nuocad");
    expect(r).toEqual({ error: [expect.stringMatching(/not reachable, it does not let other sites read/), expect.stringMatching(/File › Open/)] });
  });
});

describe("a link still loading", () => {
  const SLOW = "https://raw.githubusercontent.com/a/b/main/slow.nuocad";
  /** GitHub's file server, answering when told to. */
  const slowly = () => {
    let send!: () => void;
    const sent = new Promise<void>((r) => (send = r));
    const asked = vi.fn(async () => (await sent, new Response(bytesOf("sketch-basics") as BodyInit)));
    vi.stubGlobal("fetch", asked);
    return { send, asked };
  };

  it("does not drop a voice note or an export record made meanwhile unasked", async () => {
    const { send, asked } = slowly();
    const confirmed = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmed);
    const done = ui.open.openTextLink(SLOW);
    await until(() => asked.mock.calls.length === 1);
    state().setDoc({ ...state().doc, changed: true });
    send();
    expect(await done).toBe("kept");
    expect(confirmed).toHaveBeenCalledOnce();
    expect(state().doc.name).toBe("Untitled");
  });

  it("is given up when the person goes back to an address without a link", async () => {
    const { send, asked } = slowly();
    await visit(`#url=${SLOW}`);
    await until(() => asked.mock.calls.length === 1);
    await visit("");
    await new Promise((r) => setTimeout(r, 20));
    send();
    await new Promise((r) => setTimeout(r, 100));
    expect(state().doc.name).toBe("Untitled");
  });

  it("leaves the address to go at the first edit when another link overtook it", async () => {
    const { send, asked } = slowly();
    await visit(`#url=${SLOW}`);
    await until(() => asked.mock.calls.length === 1);
    expect(await ui.open.openTextLink(`#name=Bracket&file=${BASICS}`)).toHaveProperty("opened");
    expect(location.hash, "it names a design that is not shown").toBe("");
    send();
    await new Promise((r) => setTimeout(r, 100));
    expect(state().doc.name).toBe("Bracket");
  });

  it("shows nothing when its address is left while it is being built", async () => {
    const show = state().showReplay;
    let build!: () => void;
    const held = new Promise<void>((r) => (build = r));
    const building = vi.fn(async (...of: Parameters<typeof show>) => (await held, show(...of)));
    ui.store.useStore.setState({ showReplay: building });
    await visit(`#name=Plate&mode=view&file=${BASICS}`);
    await until(() => building.mock.calls.length === 1);
    // The page hears of the new address before the design is there, however slow the machine.
    const heard = new Promise((r) => addEventListener("hashchange", r, { once: true }));
    await visit("");
    await heard;
    await new Promise((r) => setTimeout(r, 0));
    build();
    await until(() => state().replay === null);
    expect([location.hash, state().doc.name]).toEqual(["", "Untitled"]);
  });

  it("does not take the place of a demo or a file opened after it", async () => {
    const demo = slowly();
    const first = ui.open.openTextLink(SLOW);
    await until(() => demo.asked.mock.calls.length === 1);
    expect(await ui.demos.playDemo(ui.demos.useDemos.getState().list.find((d) => d.name === "ribs")!)).toBe(true);
    demo.send();
    expect(await first).toBe("replaced");
    expect(ui.demos.useDemos.getState().playing?.demo.name).toBe("ribs");
    await ui.replay.stopReplay();

    const { openFile } = await import("../src/ui/file.js");
    const file = slowly();
    const second = ui.open.openTextLink(SLOW);
    await until(() => file.asked.mock.calls.length === 1);
    expect(await openFile({ name: "mine.nuocad", bytes: bytesOf("ribs") })).toBe(true);
    file.send();
    expect(await second).toBe("replaced");
    expect(state().doc.name).toBe("mine");
  });

  it("takes the place of a demo picked before it, though that one begins later", async () => {
    let load!: () => void;
    const loaded = new Promise<void>((r) => (load = r));
    const ribs = ui.demos.useDemos.getState().list.find((d) => d.name === "ribs")!;
    const picked = ui.demos.playDemo({ ...ribs, load: async () => (await loaded, bytesOf("ribs")) });
    const { send, asked } = slowly();
    const link = ui.open.openTextLink(SLOW);
    await until(() => asked.mock.calls.length === 1);
    load();
    await picked;
    // A recording the runtime refuses opened nothing either.
    expect(await ui.replay.startReplay({ text: "no log", source: "broken.jsonl" })).toBe(false);
    send();
    expect(await link).toHaveProperty("opened");
    expect([state().doc.name, state().replay]).toEqual(["slow", null]);
  });

  it("gives way to a recording started after it that begins later still", async () => {
    const begin = state().beginReplay;
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    ui.store.useStore.setState({ beginReplay: async (...of) => (await held, begin(...of)) });
    const { send, asked } = slowly();
    const link = ui.open.openTextLink(SLOW);
    await until(() => asked.mock.calls.length === 1);
    const r = readDesignFile(bytesOf("ribs"));
    if (!r.ok) throw new Error(r.what);
    const recording = ui.replay.startReplay({ text: r.project.log, source: "ribs.nuocad" });
    send();
    expect(await link).toBe("replaced");
    go();
    expect(await recording).toBe(true);
  });

  it("leaves the address to what the person opened instead: a file, a demo, a recording", async () => {
    const { openFile } = await import("../src/ui/file.js");
    const log = readDesignFile(bytesOf("ribs"));
    if (!log.ok) throw new Error(log.what);
    for (const [what, instead] of [
      ["demo", () => ui.demos.playDemo(ui.demos.useDemos.getState().list.find((d) => d.name === "ribs")!)],
      ["recording", () => ui.replay.startReplay({ text: log.project.log, source: "ribs.nuocad" })],
      ["file", () => openFile({ name: "mine.nuocad", bytes: bytesOf("ribs") })],
    ] as const) {
      const { send, asked } = slowly();
      await visit(`#url=${SLOW}`);
      await until(() => asked.mock.calls.length === 1);
      expect(await instead(), what).toBe(true);
      send();
      await until(() => location.hash === "");
      expect(state().replay !== null, `${what}: still there`).toBe(what !== "file");
      expect(state().doc.name).toBe(what === "file" ? "mine" : "Untitled");
      if (state().replay) await ui.replay.stopReplay();
    }
  });

  it("takes its question along when the person goes back", async () => {
    await visit("#url=https://elsewhere.example/a.nuocad");
    await until(() => question() !== null);
    await visit("");
    await until(() => question() === null);
    expect(state().doc.name).toBe("Untitled");
  });

  it("does not take over a design opened after it: a slow demo", async () => {
    let send!: () => void;
    const sent = new Promise<void>((r) => (send = r));
    const load = vi.fn(async () => (await sent, bytesOf("ribs")));
    ui.demos.useDemos.setState({ list: ui.demos.useDemos.getState().list.map((d) => (d.name === "ribs" ? { ...d, load } : d)) });
    const first = ui.open.openTextLink("#demo=ribs");
    const gallery = ui.demos.playDemo(ui.demos.useDemos.getState().list.find((d) => d.name === "ribs")!);
    await until(() => load.mock.calls.length >= 1);
    expect(await ui.open.openTextLink(`#name=Bracket&file=${BASICS}`)).toHaveProperty("opened");
    send();
    expect([await first, await gallery]).toEqual(["replaced", null]);
    expect(state().replay).toBeNull();
    expect(state().doc.name).toBe("Bracket");
  });

  it("loads a demo's file once", async () => {
    const load = vi.fn(async () => bytesOf("ribs"));
    ui.demos.useDemos.setState({ list: ui.demos.useDemos.getState().list.map((d) => (d.name === "ribs" ? { ...d, load } : d)) });
    expect(await ui.open.openTextLink("#demo=ribs&paused")).toMatchObject({ opened: { mode: "play", name: "Ribs", differs: null } });
    expect(load).toHaveBeenCalledOnce();
  });
});

describe("what an opened link answers and leaves", () => {
  it("names the linked design's revision, not the open one's, while it is only shown", async () => {
    const r = readDesignFile(bytesOf("sketch-basics"));
    if (!r.ok) throw new Error(r.what);
    const total = new CadRuntime(kernel, solver).handle({ kind: "open", log: r.project.log });
    if (total.kind !== "opened" || !total.ok) throw new Error("not opened");
    await draw();
    state().setDoc({ ...state().doc, savedRevision: ui.store.openRevision(state()) });
    expect(await ui.open.openTextLink(`#name=Plate&mode=view&at=3&file=${BASICS}`)).toMatchObject({ opened: { mode: "view", name: "Plate", revision: 3 } });
    expect(await ui.open.openTextLink(`#name=Plate&mode=play&paused&file=${BASICS}`)).toMatchObject({ opened: { mode: "play", revision: total.snapshot.state.revision } });
  });

  it("forgets the address once the design it played is left", async () => {
    await visit(`#name=Plate&mode=view&file=${BASICS}`);
    await until(() => state().replay !== null && state().replay!.at > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(location.hash).toContain("mode=view");
    await ui.replay.stopReplay();
    await until(() => location.hash === "");
  });

  it("forgets the address when File › Open Link… opens another design", async () => {
    await visit(`#name=Plate&file=${BASICS}`);
    await until(() => state().doc.name === "Plate" && sessionStorage.length === 0);
    await ui.open.openTextLink(`#name=Other&file=${BASICS}`);
    expect(state().doc.name).toBe("Other");
    expect(location.hash).toBe("");
  });

  it("keeps the link under way when one to a demo there is not is opened", async () => {
    vi.stubGlobal("fetch", async () => (await new Promise((r) => setTimeout(r, 30)), new Response(bytesOf("sketch-basics") as BodyInit)));
    const first = ui.open.openTextLink("https://raw.githubusercontent.com/a/b/main/first.nuocad");
    expect(await ui.open.openTextLink("#demo=no-such-demo")).toHaveProperty("error");
    expect(await first).toHaveProperty("opened");
  });

  it("forgets the address when what it played ended for a link that failed", async () => {
    await visit("#demo=ribs&paused");
    await until(() => state().replay !== null);
    await new Promise((r) => setTimeout(r, 50));
    expect(await ui.open.openTextLink(`#file=${BASICS.slice(0, 900)}`)).toHaveProperty("error");
    expect([state().replay, location.hash]).toEqual([null, ""]);
  });

  it("starts an editable copy from the view the link names", async () => {
    const { camera } = await import("../src/ui/viewport/camera.js");
    const { standardView } = await import("../src/ui/viewport/gestures.js");
    await ui.open.openTextLink(`#cam=top&file=${BASICS}`);
    const goal = camera.goal();
    expect(goal).toMatchObject({ yaw: standardView(goal, 4).yaw, pitch: standardView(goal, 4).pitch });
    expect(state().replay).toBeNull();
  });

  it("says of a design that plays that it builds differently, once it is all there", async () => {
    const { linkProject, toBase64Url: enc } = await import("../src/project/link.js");
    const { writeProject } = await import("../src/project/container.js");
    const read = readDesignFile(bytesOf("ribs"));
    if (!read.ok) throw new Error(read.what);
    const old = enc(writeProject(linkProject(read.project, { version: "0.1.0", bodies: 7, volume: 1, bounds: null }).project));
    expect(await ui.open.openTextLink(`#name=Old&mode=play&paused&file=${old}`)).toMatchObject({ opened: { differs: null } });
    expect(question()).toBeNull();
    await ui.replay.seek(9999);
    await until(() => question() !== null);
    expect(question()!.text[0]).toContain("Old was made with NuoCAD 0.1.0");
    await press("OK");
    await ui.replay.seek(1);
    await ui.replay.seek(9999);
    expect(question(), "said once").toBeNull();
  });
});

describe("an agent in the app", () => {
  it("opens and makes links as the person does, and hears what was not followed", async () => {
    const { appDesignLinkHandlers } = await import("../src/ui/agent/designLinks.js");
    const h = appDesignLinkHandlers();
    const run = (id: string, params: Record<string, unknown>) => h[id]!(params, null as never);
    expect(await run("doc.open_link", { link: `#name=Plate&mode=view&at=3&vr=1&file=${BASICS}` })).toEqual({ structured: { name: "Plate", opened: "view", revision: 3, left_out: ["vr=1"], warnings: [] } });
    await ui.replay.stopReplay();
    expect(await run("doc.link", {})).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("empty") } });
    const r = await run("doc.open_link", { link: `#name=Plate&file=${BASICS}` });
    expect(r).toMatchObject({ structured: { opened: "edit", revision: ui.store.openRevision(state()) } });
    expect(await run("doc.link", { mode: "view" })).toMatchObject({ structured: { shown: true }, revision: ui.store.openRevision(state()) });
    expect(ui.win.useCopyLink.getState()).toMatchObject({ open: "copy", options: { mode: "view" } });
    expect(await run("doc.open_link", { link: "#demo=no-such-demo" })).toMatchObject({ error: { code: "BadParams" } });
  });
});
