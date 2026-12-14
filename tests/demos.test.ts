// @vitest-environment happy-dom
// The demo gallery (src/ui/demos.ts, src/ui/dialogs/DemosWindow.tsx, src/ui/demoCatalog.ts; "Feature demos" D3 in
// docs/plans/2026-11-18-construction-replay.md): the app's catalog of demos/, Help › Demos… in the mounted app, and a
// demo played at the demo pace with the person's own pace put back after. Each test loads the app's modules afresh, as
// a new page would.

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { MountedNuoCAD } from "../src/ui/mount.js";
import { kernel, solver } from "./support.js";

const DEMOS = path.resolve(import.meta.dirname, "..", "demos");
/** A demo's project from disk, by the file name its bundled URL ends with. */
const fromDisk = async (url: string) => new Uint8Array(fs.readFileSync(path.join(DEMOS, url.slice(url.lastIndexOf("/") + 1).replace(/\?.*$/, ""))));

let mountNuoCAD: typeof import("../src/ui/mount.js").mountNuoCAD;
let useStore: typeof import("../src/ui/store.js").useStore;
let demos: typeof import("../src/ui/demos.js");
let replay: typeof import("../src/ui/replay.js");

beforeEach(async () => {
  vi.resetModules();
  ({ mountNuoCAD } = await import("../src/ui/mount.js"));
  ({ useStore } = await import("../src/ui/store.js"));
  demos = await import("../src/ui/demos.js");
  replay = await import("../src/ui/replay.js");
});

function runtime(): Transport {
  let rt: CadRuntime | null = null;
  const t: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt!.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

const live: MountedNuoCAD[] = [];
afterEach(async () => {
  if (useStore.getState().replay) await replay.stopReplay();
  for (const m of live.splice(0)) m.unmount();
  document.body.innerHTML = "";
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
}

async function mounted(): Promise<void> {
  const el = document.body.appendChild(document.createElement("div"));
  const m = mountNuoCAD(el, { runtime: runtime(), preferences: { storage: null } });
  live.push(m);
  await m.ready;
  await until(() => document.querySelector(".appbar") !== null);
}

/** The Help menu's items, by label. */
async function helpItems(): Promise<string[]> {
  document.querySelector<HTMLButtonElement>('.appbar button[title="Help"]')!.click();
  await until(() => document.querySelector(".menu") !== null);
  return [...document.querySelectorAll(".menu [role=menuitem]")].map((e) => e.textContent ?? "");
}

describe("the demo catalog", () => {
  // Value: protects=the app bundles every demo of demos/ with what the gallery shows (its picture, title, group, step count, the
  // commands it shows by label) and loads its project from the bundled file; a calls file that is no demo or has no
  // project is left out; groups come in the order of their first demo; fails_when=a demo is missing from the app, a
  // count or label is wrong, or a session's calls file shows up as a demo; why_new=D3 (the gallery); seam=appDemos over
  // Vite's import.meta.glob, catalogOf, setDemoCatalog; no_claim=the production asset URLs (the app build stage).
  it("lists every demo of demos/ with its steps and commands", async () => {
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    const list = appDemos(fromDisk);
    const names = fs.readdirSync(DEMOS).filter((f) => f.endsWith(".calls.json")).map((f) => f.replace(".calls.json", ""));
    expect(list.map((d) => d.name).sort()).toEqual(names.sort());
    const basics = list.find((d) => d.name === "sketch-basics")!;
    expect(basics).toMatchObject({ title: "Sketch basics", group: "Sketch drawing", order: 1, steps: 11 });
    expect(basics.image, "its picture is bundled").toMatch(/sketch-basics.*\.png|^data:image\/png/);
    expect(basics.commands).toEqual(["Create Sketch", "Line", "Tangent Arc", "Center Diameter Circle", "2-Point Circle", "3-Point Circle", "Center to Center Slot", "Inscribed Polygon", "Finish Sketch", "Extrude"]);
    expect((await basics.load()).length).toBe(fs.statSync(path.join(DEMOS, "sketch-basics.nuocad")).size);

    const file = (title: string | undefined, group: string, order: number) => ({ ...(title === undefined ? {} : { title }), group, order, description: "d", calls: [] });
    const load = async () => new Uint8Array();
    const made = demos.catalogOf(
      { "/d/b.calls.json": file("B", "Solids", 5), "/d/a.calls.json": file("A", "Sketch", 1), "/d/c.calls.json": file("C", "Sketch", 7), "/d/s.calls.json": file(undefined, "x", 0), "/d/lost.calls.json": file("L", "x", 0) },
      { "/d/a.nuocad": load, "/d/b.nuocad": load, "/d/c.nuocad": load, "/d/s.nuocad": load },
      { "/d/a.png": "a.png" },
    );
    expect(made.map((d) => d.image ?? null).sort()).toEqual(["a.png", null, null]);
    expect(made.map((d) => d.name).sort()).toEqual(["a", "b", "c"]);
    demos.setDemoCatalog(made);
    expect(demos.useDemos.getState().list.map((d) => d.title)).toEqual(["A", "C", "B"]);
  });
});

describe("Help › Demos… in the mounted app", () => {
  // Value: protects=an app with demos offers Help › Demos… and the empty design's link, an app without (an embedder)
  // neither; the window lists the demos by group, keeps the app's file keys and the voice note key behind it, and Esc
  // closes it; fails_when=the gallery shows in an embedding app, the link stays over a design with steps, Ctrl+S or a
  // voice note runs behind the window, or Esc leaves it open; why_new=D3; seam=the mounted app with real clicks and keys;
  // no_claim=the window's look.
  it("opens from the Help menu and the empty design's link, modal", async () => {
    await mounted();
    expect(await helpItems()).not.toContain("Demos…");
    expect(document.querySelector(".demos-link")).toBeNull();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    await until(() => document.querySelector(".demos-link") !== null);
    expect(document.querySelector(".demos-link")?.textContent).toContain("Watch a demo");
    await until(() => document.querySelector(".menu") === null);
    expect(await helpItems()).toContain("Demos…");
    [...document.querySelectorAll<HTMLElement>(".menu [role=menuitem]")].find((e) => e.textContent === "Demos…")!.click();
    await until(() => document.querySelector(".demos") !== null);
    expect(document.querySelector(".menu")).toBeNull();
    expect(document.querySelector(".demos h3")?.textContent).toBe("Sketch drawing");
    expect(document.querySelector(".demo-card .demo-title")?.textContent).toBe("Sketch basics");
    expect(document.querySelector(".demo-card .demo-steps")?.textContent).toBe("11 steps");
    expect(document.activeElement?.className).toBe("demo-card"); // the keyboard went into the window
    expect(document.querySelector<HTMLImageElement>(".demo-card img")?.alt).toBe("Sketch basics: the finished part");

    const { useVoice } = await import("../src/ui/voice.js");
    const saves: string[] = [];
    const file = await import("../src/ui/file.js");
    file.setFileIO({ pick: async () => null, save: async (name: string) => (saves.push(name), { name, handle: null }), confirm: () => true });
    const row = document.querySelector<HTMLElement>(".demo-card")!;
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect([saves, useVoice.getState().recording]).toEqual([[], null]);
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => document.querySelector(".demos") === null);
    expect(demos.useDemos.getState().open).toBe(false);
    file.setFileIO(null);

    // The link opens it too, and goes once the design has a step.
    document.querySelector<HTMLButtonElement>(".demos-link")!.click();
    await until(() => document.querySelector(".demos") !== null);
    demos.closeDemos();
    await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await until(() => document.querySelector(".demos-link") === null);
    expect(document.querySelector(".demos-link")).toBeNull();
  });

  // Value: protects=picking a demo closes the window and plays it over the open design, from the start, with its track
  // (captions, the dialog card), at the demo pace; ending it puts the person's own pace back and leaves their design as it
  // was; a demo that cannot be loaded says so and changes no pace; fails_when=the pick opens nothing, plays at the
  // person's pace, keeps the demo pace after it, or replaces the design; why_new=D3; seam=the window's row click →
  // playDemo → startReplay and play; no_claim=the frame timing of the play.
  it("plays a picked demo at the demo pace, and puts the person's pace back after", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "my own sketch");
    replay.setPace({ mode: "fast" });
    demos.openDemos();
    await until(() => document.querySelector(".demo-card") !== null);
    document.querySelector<HTMLButtonElement>(".demo-card")!.click();
    await until(() => useStore.getState().replay?.playing === true);
    expect(document.querySelector(".demos")).toBeNull();
    expect(replay.usePace.getState()).toMatchObject(demos.DEMO_PACE);
    const rp = useStore.getState().replay!;
    expect(rp.histories.everything.length).toBe(11);
    expect(rp.track.some((e) => e.kind === "caption")).toBe(true);
    expect(useStore.getState().status?.text).toContain('Replaying the demo "Sketch basics"');
    await replay.stopReplay();
    expect(replay.usePace.getState().mode).toBe("fast");
    expect(useStore.getState().snapshot!.steps.map((s) => s.intent)).toEqual(["my own sketch"]);

    // A second demo picked during the first keeps the person's pace to come back to, not the first demo's.
    const basics = demos.useDemos.getState().list[0]!;
    expect(await demos.playDemo(basics)).toBe(true);
    expect(await demos.playDemo(basics)).toBe(true);
    await replay.stopReplay();
    expect(replay.usePace.getState().mode).toBe("fast");

    const broken = { ...basics, load: async () => { throw new Error("offline"); } };
    expect(await demos.playDemo(broken)).toBe(false);
    expect([useStore.getState().status?.text, useStore.getState().status?.error, replay.usePace.getState().mode]).toEqual(["Demo Sketch basics: offline", true, "fast"]);
  });
});
