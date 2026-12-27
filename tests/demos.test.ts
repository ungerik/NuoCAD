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

/** How long the test runtime takes to answer a replay.show (ms): a slow worker. */
let showDelayMs = 0;
/** The step the test runtime was last asked to show. */
let shownUpTo: number | null = null;

function runtime(): Transport {
  let rt: CadRuntime | null = null;
  const t: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      const answer = rt.handle(body);
      if (body.kind === "replay.show") shownUpTo = body.upTo;
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: answer } }), body.kind === "replay.show" ? showDelayMs : 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

const live: MountedNuoCAD[] = [];
afterEach(async () => {
  showDelayMs = 0;
  shownUpTo = null;
  if (useStore.getState().replay) await replay.stopReplay();
  for (const m of live.splice(0)) m.unmount();
  document.body.innerHTML = "";
});

/** A PNG's header (tests/canvas.test.ts png): enough for a canvas image of `w` × `h`. */
function png(w: number, h: number): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, 0);
  return new Uint8Array(b);
}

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
    // Value (extension): protects=a card names a command run through `execute` by its label and the history operations
    // by what they do; fails_when=the raw op names (execute, amend, undo, redo) show (Codex at ship, 2026-12-14);
    // why_new=the commands checked above are all sketch and solid ops; seam=demoOf; no_claim=the card's layout.
    const solids = list.find((d) => d.name === "solid-modeling")!.commands;
    expect(solids).toEqual(expect.arrayContaining(["Edit Step", "Undo", "Redo"]));
    const projected = list.find((d) => d.name === "projected-geometry")!.commands;
    expect(projected).toContain("Redefine Sketch Plane");
    expect([...solids, ...projected].filter((c) => ["execute", "amend", "undo", "redo"].includes(c))).toEqual([]);

    const file = (title: string | undefined, group: string, order: number) => ({ ...(title === undefined ? {} : { title }), group, order, description: "d", calls: [] });
    const load = async () => new Uint8Array();
    const made = demos.catalogOf(
      { "/d/b.calls.json": file("B", "Solids", 5), "/d/a.calls.json": file("A", "Sketch", 1), "/d/c.calls.json": file("C", "Sketch", 7), "/d/s.calls.json": file(undefined, "x", 0), "/d/lost.calls.json": file("L", "x", 0) },
      { "/d/a.nuocad": load, "/d/b.nuocad": load, "/d/c.nuocad": load, "/d/s.nuocad": load },
      { "/d/a.png": "a.png" },
    );
    expect(made.map((d) => d.image ?? null).sort()).toEqual(["a.png", null, null]);
    expect(made.map((d) => d.name).sort()).toEqual(["a", "b", "c"]);
    // A name holding an extension's text keeps it: only the suffix goes (/code-review, 2026-12-16).
    const odd = demos.catalogOf({ "/d/a.png-trace.calls.json": file("T", "x", 0) }, { "/d/a.png-trace.nuocad": load }, { "/d/a.png-trace.png": "t.png" });
    expect(odd.map((d) => [d.name, d.image])).toEqual([["a.png-trace", "t.png"]]);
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
    // Value: protects=behind the About window, modal too, Ctrl+S saves nothing and V records no note; fails_when=the file or
    // voice key forgets About, so a key pressed while reading it overwrites the design file or opens the microphone;
    // why_new=ui-about.test.ts mounts no app keys; seam=none; no_claim=Ctrl+O and Ctrl+N, guarded by the same line.
    const about = await import("../src/ui/about.js");
    about.openAbout();
    await until(() => document.querySelector('[role="dialog"][aria-label="About NuoCAD"]') !== null);
    const close = document.querySelector<HTMLElement>('[role="dialog"][aria-label="About NuoCAD"] button')!;
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect([saves, useVoice.getState().recording]).toEqual([[], null]);
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => document.querySelector('[role="dialog"][aria-label="About NuoCAD"]') === null);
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
    expect(demos.useDemos.getState().playing).toBeNull();
    expect(await demos.playDemo(broken)).toBe(false);
    expect([useStore.getState().status?.text, useStore.getState().status?.error, replay.usePace.getState().mode]).toEqual(["Demo Sketch basics: offline", true, "fast"]);

    // Value (extension): protects=a demo file that cannot be read names the reader's code, and one that reads but does
    // not replay ends with the person's pace and no banner; fails_when=playDemo sets the demo pace before the read, or
    // keeps it (or a playing demo) after startReplay refuses; why_new=only a load that throws was covered; seam=none
    // (playDemo with the default reader); no_claim=which replay error a broken log gives.
    const unreadable = { ...basics, load: async () => new Uint8Array([0xff, 0xfe, 0xfd]) };
    expect(await demos.playDemo(unreadable)).toBe(false);
    expect(useStore.getState().status?.text).toMatch(/^Demo Sketch basics: E_PROJECT_\w+: /);
    expect([useStore.getState().status?.error, replay.usePace.getState().mode, demos.useDemos.getState().playing]).toEqual([true, "fast", null]);
    const notALog = { ...basics, load: async () => new TextEncoder().encode("this is no log\n") };
    expect(await demos.playDemo(notALog)).toBe(false);
    expect([useStore.getState().replay, replay.usePace.getState().mode, demos.useDemos.getState().playing, useStore.getState().status?.error]).toEqual([null, "fast", null, true]);
    expect(useStore.getState().snapshot!.steps.map((s) => s.intent)).toEqual(["my own sketch"]);
  });
});

describe("File › Open Demo Design… in the mounted app", () => {
  /** The File menu's items, by label. */
  async function fileItems(): Promise<string[]> {
    document.querySelector<HTMLButtonElement>(".appbar button.file")!.click();
    await until(() => document.querySelector(".menu") !== null);
    return [...document.querySelectorAll(".menu [role=menuitem]")].map((e) => e.textContent ?? "");
  }

  // A demo's finished design opens at once, without its replay, as an unsaved design of the person's own (the same
  // hand-over as Take over at the demo's last step), and only in an app that has demos. Unsaved changes are asked about
  // first, and a refusal keeps the design as it was.
  it("opens a demo's finished design without playing it", async () => {
    await mounted();
    expect((await fileItems()).some((l) => l.startsWith("Open Demo Design…"))).toBe(false);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const file = await import("../src/ui/file.js");
    const asked: string[] = [];
    let agree = false;
    file.setFileIO({ pick: async () => null, save: async (name: string) => ({ name, handle: null }), confirm: (t: string) => (asked.push(t), agree) });

    expect(await fileItems()).toContainEqual(expect.stringMatching(/^Open Demo Design…/));
    [...document.querySelectorAll<HTMLElement>(".menu [role=menuitem]")].find((e) => e.textContent?.startsWith("Open Demo Design…"))!.click();
    await until(() => document.querySelector('[role="dialog"][aria-label="Open Demo Design"]') !== null);
    expect(document.querySelector(".demos-intro")?.textContent).toContain("without watching it being built");
    const card = [...document.querySelectorAll<HTMLButtonElement>(".demo-card")].find((b) => b.title === 'Open "Sketch basics"')!;
    card.click();
    await until(() => useStore.getState().doc.name === "Sketch basics (from demo)");
    const s = useStore.getState();
    expect(s.replay).toBeNull();
    expect(demos.useDemos.getState()).toMatchObject({ open: false, playing: null });
    expect(s.snapshot!.state.revision).toBe(demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!.steps);
    expect(s.doc.handle).toBeNull();
    expect(asked).toEqual([]); // a clean design is replaced without asking

    // Over unsaved changes it asks first; a refusal keeps the design.
    const { unsaved } = await import("../src/ui/store.js");
    useStore.getState().setDoc({ ...useStore.getState().doc, savedRevision: 0 });
    expect(unsaved(useStore.getState())).toBe(true);
    const shapes = demos.useDemos.getState().list.find((d) => d.name !== "sketch-basics")!;
    expect(await demos.openDemoDesign(shapes)).toBe(false);
    expect(asked).toEqual(["Open Demo Design: the changes to Sketch basics (from demo) since it was last saved will be lost. Continue?"]);
    expect(useStore.getState().doc.name).toBe("Sketch basics (from demo)");
    agree = true;
    const fits = useStore.getState().fitRequest;
    expect(await demos.openDemoDesign(shapes)).toBe(true);
    expect(useStore.getState().fitRequest).toBeGreaterThan(fits); // the view goes to the new design
    expect(useStore.getState().doc.name).toBe(`${shapes.title} (from demo)`);
    file.setFileIO(null);
  });
});

describe("the demo banner", () => {
  const banner = () => document.querySelector<HTMLElement>(".demo-banner");
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".demo-banner button")].find((b) => b.textContent?.includes(text)) ?? null;
  const labels = () => [...document.querySelectorAll<HTMLButtonElement>(".demo-banner .demo-btn")].map((b) => b.textContent);

  // Value: protects=a playing demo says so at the top of the viewport with one Stop button; Stop (or Space) halts it at
  // the step shown, offering Resume and Continue from here myself; Continue (Take over) opens that design as the
  // person's own, unsaved design named for the demo, counted as saved, whose undo walks back through the demo's steps,
  // and the rest of the demo is gone; the person's unsaved changes are asked about first, and kept on a no;
  // fails_when=the banner is missing or shows the wrong step or buttons, Stop does not stop, Take over opens another
  // design than shown, keeps the replay, asks to save an untouched copy, or drops changes unasked; why_new=D4 (owner,
  // 2026-12-14: a prominent demo notice and stop button, resume, or continue yourself from where it stopped);
  // seam=the mounted app with real clicks and keys; no_claim=the banner's look.
  it("stops a demo, resumes it, and hands the design shown over", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const file = await import("../src/ui/file.js");
    let agree = false;
    const asked: string[] = [];
    file.setFileIO({ pick: async () => null, save: async (name: string) => ({ name, handle: null }), confirm: (t: string) => (asked.push(t), agree) });
    await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "my own sketch");

    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    await until(() => banner() !== null);
    expect(banner()!.textContent).toContain("Demo playing");
    expect(banner()!.querySelector(".demo-name")?.textContent).toBe("Sketch basics");
    expect(labels()).toEqual(["Stop"]);

    button("Stop")!.click();
    await until(() => useStore.getState().replay?.playing === false);
    await replay.seek(5);
    await until(() => banner()!.textContent!.includes("step 5 of 11"));
    expect(banner()!.textContent).toContain("Demo stopped");
    expect(labels()).toEqual(["Resume", "Continue from here myself"]);

    // Space plays on and stops again, as Resume and Stop do.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await until(() => useStore.getState().replay?.playing === true);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await until(() => useStore.getState().replay?.playing === false);
    button("Resume")!.click();
    await until(() => useStore.getState().replay?.playing === true);
    button("Stop")!.click();
    await until(() => useStore.getState().replay?.playing === false);
    await replay.seek(5);

    // The person's own unsaved sketch is asked about; a no keeps the demo where it stood.
    button("Continue from here myself")!.click();
    await until(() => asked.length === 1);
    expect(asked[0]).toContain("Take over: the changes to Untitled");
    await new Promise((r) => setTimeout(r, 20));
    expect(useStore.getState().replay?.at).toBe(5);
    expect(banner()).not.toBeNull();

    agree = true;
    expect(await demos.takeOverDemo()).toBe(true);
    const s = useStore.getState();
    expect(s.replay).toBeNull();
    expect(banner()).toBeNull();
    expect(demos.useDemos.getState().playing).toBeNull();
    expect(s.doc).toMatchObject({ name: "Sketch basics (from demo)", handle: null });
    expect(s.snapshot!.state.revision).toBe(5);
    expect(s.snapshot!.steps.map((x) => x.intent)).not.toContain("my own sketch");
    const { unsaved } = await import("../src/ui/store.js");
    expect(unsaved(useStore.getState()), "an untouched copy asks nothing on leaving").toBe(false);
    // The demo's steps are history now: undo walks back through them.
    const { start } = await import("../src/ui/actions.js");
    await start("edit.undo");
    expect(useStore.getState().snapshot!.steps.length).toBeLessThan(s.snapshot!.steps.length);
    // And it is the person's to edit: a step of their own lands on it, and leaving now asks.
    await start("edit.redo");
    // Step 5 is within the demo's open sketch: the person draws on in it.
    const steps = useStore.getState().snapshot!.steps.length;
    await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [40, 30], radius: 5 } }, "my own hole");
    expect(useStore.getState().snapshot!.steps.length).toBe(steps + 1);
    // Revision 5, the undo, the redo and the hole: the log goes on after the demo's last entry kept.
    expect(useStore.getState().snapshot!.state.revision).toBe(8);
    expect(unsaved(useStore.getState())).toBe(true);
    file.setFileIO(null);
  });

  // Value: protects=the viewer orbits freely while a demo plays (the plan's "the camera free to orbit while it runs"):
  // the turn lands at once and the demo goes on to its end; fails_when=the replay locks the camera, or a camera the
  // player did not place stops the play; why_new=no test moved the view during a demo; seam=camera.set, as a drag's
  // orbit does; no_claim=the drag's pointer handling (tests/viewport-orbit.test.ts).
  it("lets the view orbit while a demo plays on", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const { camera, orbit } = await import("../src/ui/viewport/camera.js");
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    await until(() => useStore.getState().replay?.playing === true);
    const before = camera.goal().yaw;
    camera.set(orbit(camera.get(), 120, 0));
    expect(camera.goal().yaw).not.toBeCloseTo(before, 6);
    expect(useStore.getState().replay?.playing).toBe(true);
    replay.setPace({ mode: "fast" });
    // The play ends after the last step is drawn (and its notes heard): wait for that, not for the step alone.
    await until(() => useStore.getState().replay?.at === 11 && useStore.getState().replay?.playing === false);
    expect(useStore.getState().replay?.at).toBe(11);
    await until(() => banner()?.textContent?.includes("Demo finished") === true);
    expect(banner()!.textContent).toContain("Demo finished");
  });

  // Value: protects=at a demo's end the banner offers Take over and Watch again, and Watch again plays it from its
  // start; Esc and × leave the demo; fails_when=the end offers Resume, Watch again does not restart, or leaving keeps
  // the banner; why_new=D4; seam=the mounted app; no_claim=the pace of the play.
  it("offers Take over and Watch again at the end, and leaves with ×", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    // Value (extension): protects=the empty design's "Watch a demo" link gives way to a demo playing over it and comes
    // back after; fails_when=showsDemosLink stops checking for a replay, so the link sits beside the banner and opens the
    // gallery mid-demo; why_new=the link was only checked against a design with steps; seam=none; no_claim=the link's look.
    await until(() => document.querySelector(".demos-link") !== null);
    expect(await demos.playDemo(basics)).toBe(true);
    await until(() => banner() !== null);
    expect(document.querySelector(".demos-link")).toBeNull();
    await replay.seek(11);
    await until(() => banner()!.textContent!.includes("Demo finished"));
    expect(labels()).toEqual(["Take over the design", "Watch again"]);
    button("Watch again")!.click();
    await until(() => useStore.getState().replay?.playing === true);
    expect(useStore.getState().replay!.at).toBeLessThan(11);
    document.querySelector<HTMLButtonElement>(".demo-close")!.click();
    await until(() => useStore.getState().replay === null);
    expect(banner()).toBeNull();
    await until(() => document.querySelector(".demos-link") !== null);
    expect(document.querySelector(".demos-link")).not.toBeNull();
  });

  // Value: protects=Take over is refused while the replay shows the final path (it skips undone entries the log still
  // holds, so a cut there could build another design): the banner's button is disabled and says why, and a call anyway
  // leaves the demo running and the design untouched; switching back to every entry enables it; fails_when=the
  // takeOverRefusal guard is dropped or inverted, or the banner enables the button on the path; why_new=the banner tests
  // only take over on every entry; seam=none (the mounted app, setHistory as the replay bar's History select calls it);
  // no_claim=whether a given demo's path differs from its entries.
  it("refuses Take over on the final path, and says why", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    await until(() => banner() !== null);
    button("Stop")!.click();
    await until(() => useStore.getState().replay?.playing === false);
    await replay.setHistory("path");
    await until(() => useStore.getState().replay?.history === "path");
    await until(() => button("Continue from here myself")?.disabled === true);
    const cont = button("Continue from here myself")!;
    expect(cont.disabled).toBe(true);
    expect(cont.title).toMatch(/Every entry first/);
    expect(await demos.takeOverDemo()).toBe(false);
    expect(useStore.getState().status).toMatchObject({ text: expect.stringMatching(/^Take over: switch the replay's history to Every entry/), error: true });
    expect(useStore.getState().replay).not.toBeNull();
    expect(demos.useDemos.getState().playing?.demo.name).toBe("sketch-basics");
    expect(useStore.getState().doc.name).not.toContain("(from demo)");
    await replay.setHistory("everything");
    await until(() => button("Continue from here myself")?.disabled === false);
    expect(button("Continue from here myself")!.disabled).toBe(false);
  });

  // Value: protects=Space toggles a demo only from the viewport: on a focused button (which Space clicks) or as a held
  // key's repeat it does nothing, so Stop pressed with Space does not stop and restart the demo; with no replay Space
  // is left alone; fails_when=the BUTTON or repeat guard in keys.ts is dropped; why_new=the banner test presses Space on
  // the body only; seam=none (the app's key listener in the mounted app); no_claim=the browser's own click on Space.
  it("leaves Space to a focused button and ignores its repeat", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const space = (target: EventTarget, repeat = false) => {
      const e = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true, repeat });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(space(document.body), "no replay: Space is not the app's").toBe(false);
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    await until(() => banner() !== null);
    button("Stop")!.click();
    await until(() => useStore.getState().replay?.playing === false);
    expect(space(button("Resume")!)).toBe(false);
    expect(space(document.body, true)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(useStore.getState().replay?.playing).toBe(false);
    expect(space(document.body)).toBe(true);
    await until(() => useStore.getState().replay?.playing === true);
    expect(useStore.getState().replay?.playing).toBe(true);

    // Value (extension): protects=while Export Video records the demo, Space and the banner's buttons leave its playback
    // alone, as the replay bar's locked controls do (a pause would throw the recording away); fails_when=the export
    // guard in the Space case or the banner's disabled={exporting} goes; why_new=the lock covered the replay bar only;
    // seam=the export flag set by hand (video.ts sets it); no_claim=the recording itself.
    const { useExporting } = await import("../src/ui/exporting.js");
    useExporting.setState(true, true);
    await until(() => button("Stop")?.disabled === true);
    expect(button("Stop")!.disabled).toBe(true);
    expect(space(document.body)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(useStore.getState().replay?.playing).toBe(true);
    // Stopped or at its end, every button of the banner but × waits for the export too.
    demos.stopDemo();
    await until(() => button("Resume") !== null);
    expect([button("Resume")!.disabled, button("Continue from here myself")!.disabled]).toEqual([true, true]);
    await replay.seek(11);
    await until(() => button("Watch again") !== null);
    expect([button("Take over the design")!.disabled, button("Watch again")!.disabled, button("×")?.disabled ?? document.querySelector<HTMLButtonElement>(".demo-close")!.disabled]).toEqual([true, true, false]);
    useExporting.setState(false, true);
  });

  // Value: protects=a demo picked in Help › Demos… leaves the keyboard focus off the Help button that opened the
  // window, so the Space the banner offers stops the demo instead of clicking Help; fails_when=the window gives the
  // focus back to its opener when a demo starts; why_new=the gallery tests open the window by hand and press Space on
  // the body; seam=the mounted app (the Help menu's own focus restore, the window's, then the key listener);
  // no_claim=the browser's own click on Space.
  it("starts a picked demo with the focus off the Help button, so Space stops it", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    await until(() => document.querySelector(".demos-link") !== null);
    const help = document.querySelector<HTMLButtonElement>('.appbar button[title="Help"]')!;
    help.focus();
    help.click();
    await until(() => document.querySelector(".menu") !== null);
    [...document.querySelectorAll<HTMLElement>(".menu [role=menuitem]")].find((e) => e.textContent === "Demos…")!.click();
    await until(() => document.activeElement?.className === "demo-card");
    document.querySelector<HTMLButtonElement>(".demo-card")!.click();
    await until(() => useStore.getState().replay?.playing === true && document.querySelector(".demos") === null);
    expect(document.activeElement).not.toBe(help);
    const target = document.activeElement ?? document.body;
    const e = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    await until(() => useStore.getState().replay?.playing === false);
    expect(useStore.getState().replay?.playing).toBe(false);
  });

  // Value: protects=Take over over a design without unsaved steps asks nothing and opens the demo cut at the step shown
  // (the state matrix's clean-own-design × take-over cell); fails_when=dropChanges asks about an untouched design, or
  // the clean path opens another revision; why_new=every Take over test started from unsaved changes; seam=the mounted
  // app; no_claim=the save prompt's wording.
  it("takes over a demo over a clean design without asking", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const file = await import("../src/ui/file.js");
    const asked: string[] = [];
    file.setFileIO({ pick: async () => null, save: async (name: string) => ({ name, handle: null }), confirm: (t: string) => (asked.push(t), false) });
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    demos.stopDemo();
    await replay.seek(3);
    expect(await demos.takeOverDemo()).toBe(true);
    expect(asked).toEqual([]);
    expect(useStore.getState().replay).toBeNull();
    expect(useStore.getState().snapshot!.state.revision).toBe(3);
    expect(useStore.getState().doc.name).toBe("Sketch basics (from demo)");
    file.setFileIO(null);
  });

  // Value: protects=two demos picked in quick succession play the newer one, however the loads finish, and the person's
  // pace comes back after it; Stop halts on the step shown even while the worker still answers the next one; a stopped
  // play returns at once rather than after its pause; fails_when=a slow earlier load replaces the newer demo, a late
  // answer moves the step after Stop, or a play keeps waiting out its interval after a pause (the export waits for it)
  // (Codex at ship, 2026-12-14); why_new=the play tests pick one demo at a time and answer at once; seam=playDemo, pause
  // and play over a runtime whose replay.show answers late; no_claim=the frame timing.
  it("plays the newest demo picked, and stops on the step shown", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    replay.setPace({ mode: "fast" });
    const [basics, other] = ["sketch-basics", "constraints"].map((n) => demos.useDemos.getState().list.find((d) => d.name === n)!);
    const slow = { ...basics!, load: async () => (await new Promise((r) => setTimeout(r, 60)), basics!.load()) };
    const [first, second] = await Promise.all([demos.playDemo(slow), demos.playDemo(other!)]);
    expect([first, second, demos.useDemos.getState().playing?.demo.name]).toEqual([null, true, "constraints"]);
    demos.stopDemo();

    // A stopped play returns at once, though its pause before the next step is 1.5 s long.
    await until(() => useStore.getState().replay?.playing === false);
    const waiting = replay.play();
    await new Promise((r) => setTimeout(r, 30));
    demos.stopDemo();
    expect(await Promise.race([waiting.then(() => "returned"), new Promise((r) => setTimeout(() => r("still waiting"), 400))])).toBe("returned");

    // Stop while the worker still answers the step asked for: the replay stays on the step shown.
    replay.setPace({ mode: "fast" });
    showDelayMs = 80;
    const at = useStore.getState().replay!.at;
    void replay.play();
    await new Promise((r) => setTimeout(r, 20));
    demos.stopDemo();
    await new Promise((r) => setTimeout(r, 200));
    expect(useStore.getState().replay?.at).toBe(at);
    // The runtime shows that step too, not the one it was asked for before Stop (measures read it).
    expect(shownUpTo).toBe(at);
    await replay.stopReplay();
    expect(replay.usePace.getState().mode).toBe("fast");

    // A pick while the first still begins its replay (the worker answers slowly): the newer plays, the first is
    // replaced, and the pace the person had comes back after.
    replay.setPace({ mode: "even", intervalMs: 700 });
    const person = { ...replay.usePace.getState() };
    showDelayMs = 60;
    const beginning = demos.playDemo(basics!);
    await until(() => replay.usePace.getState().intervalMs === 1500);
    const [a, b] = await Promise.all([beginning, demos.playDemo(other!)]);
    expect([a, b, demos.useDemos.getState().playing?.demo.name]).toEqual([null, true, "constraints"]);
    await replay.stopReplay();
    expect(replay.usePace.getState()).toEqual(person);
  });

  // Value: protects=a demo shows its bodies though the person hid bodies of the same name in their own design, and their
  // hidden set is back when the demo ends; a demo that cannot start gives the focus back to the button that opened the
  // gallery; fails_when=the person's hidden "Plate" hides the demo's Plate, the hidden set is lost after, or focus stays
  // on the page after a failed start (Codex at ship, 2026-12-14); why_new=the gallery tests start from a design with
  // nothing hidden and demos that start; seam=the mounted app; no_claim=the drawing of a hidden body.
  it("shows the demo's own bodies, and gives the focus back when a demo cannot start", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    await useStore.getState().mutate({ op: "execute", id: "solid.box", params: { length: 5, width: 5, height: 5, center: [0, 0, 0], name: "Plate" } }, "a plate of their own");
    useStore.getState().toggleBody("Plate");
    expect([...useStore.getState().hiddenBodies]).toEqual(["Plate"]);
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    expect(await demos.playDemo(basics)).toBe(true);
    expect([...useStore.getState().hiddenBodies]).toEqual([]);
    await replay.stopReplay();
    expect([...useStore.getState().hiddenBodies]).toEqual(["Plate"]);
    await useStore.getState().mutate({ op: "undo" }, "an empty design, which offers the demos");

    const broken = { ...basics, name: "broken", load: async () => { throw new Error("offline"); } };
    demos.setDemoCatalog([broken]);
    await until(() => document.querySelector(".demos-link") !== null);
    const link = document.querySelector<HTMLButtonElement>(".demos-link")!;
    link.focus();
    link.click();
    await until(() => document.activeElement?.className === "demo-card");
    document.querySelector<HTMLButtonElement>(".demo-card")!.click();
    await until(() => document.activeElement === link);
    expect(document.activeElement).toBe(link);
    expect(useStore.getState().status?.text).toBe("Demo Sketch basics: offline");
  });

  // Value: protects=a later pick that fails while an earlier one still begins its replay leaves no replay behind: the
  // earlier one, replaced, is ended once it began, the person's pace comes back and the status line keeps the failure;
  // fails_when=the earlier replay stays on screen paused at step 0 with no banner and the demo pace; why_new=/code-review
  // of the feature demos (2026-12-16): only later picks that began were covered; seam=playDemo over a runtime whose
  // replay.show answers late; no_claim=which pick's error wins when several fail.
  it("ends an earlier pick's replay when the pick that replaced it fails", async () => {
    await mounted();
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    replay.setPace({ mode: "fast" });
    const basics = demos.useDemos.getState().list.find((d) => d.name === "sketch-basics")!;
    const broken = { ...basics, title: "Broken", load: async () => { throw new Error("offline"); } };
    showDelayMs = 60;
    const beginning = demos.playDemo(basics);
    await until(() => replay.usePace.getState().mode !== "fast"); // inside startReplay, the demo pace set
    const [a, b] = await Promise.all([beginning, demos.playDemo(broken)]);
    expect([a, b]).toEqual([null, false]);
    expect([useStore.getState().replay, demos.useDemos.getState().playing, replay.usePace.getState().mode]).toEqual([null, null, "fast"]);
    expect(useStore.getState().status).toMatchObject({ text: "Demo Broken: offline", error: true });
  });

  // Value: protects=a demo whose canvas shows an image plays with that image and hands it over on Take over, so the
  // person's design has it too; fails_when=the replay or the opened copy lacks the project's assets (the canvas drawn
  // blank, with no word of it); why_new=/code-review of the feature demos (2026-12-16); seam=playDemo → startReplay →
  // replay.begin, takeOverDemo → openHandedOver; no_claim=the drawing of the image.
  it("plays and hands over a demo's canvas images", async () => {
    await mounted();
    const { newProject, writeProject } = await import("../src/project/container.js");
    const made = new CadRuntime(kernel, solver);
    const added = made.handle({ kind: "asset.add", bytes: png(400, 200) });
    const name = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
    made.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "canvas.insert", params: { path: name, width: 40, plane: "XZ" } }, intent: "a reference photo", expectedRevision: 0 } });
    const saved = made.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    const bytes = writeProject({ ...newProject(saved.log), files: new Map(Object.entries(saved.assets)) });
    const { appDemos } = await import("../src/ui/demoCatalog.js");
    demos.setDemoCatalog(appDemos(fromDisk));
    const basics = demos.useDemos.getState().list[0]!;
    const pictured = { ...basics, name: "pictured", title: "Pictured", load: async () => bytes };
    expect(await demos.playDemo(pictured)).toBe(true);
    demos.stopDemo();
    await replay.seek(1);
    expect(useStore.getState().status?.text).not.toContain("E_ASSET_MISSING");
    expect(await useStore.getState().asset(name)).toMatchObject({ ok: true });
    expect(await demos.takeOverDemo()).toBe(true);
    expect(useStore.getState().status?.text).not.toContain("E_ASSET_MISSING");
    expect(useStore.getState().snapshot!.state.canvases).toHaveLength(1);
    expect(await useStore.getState().asset(name)).toMatchObject({ ok: true });
  });

  // Value: protects=a view the person orbited after a replayed sketch opened (the player's Look At) is kept when a later
  // step draws past it; fails_when=the step after the Look At refits the view, throwing the orbit away, because the player
  // never took the Look At's view as its own; why_new=/code-review of the feature demos (2026-12-16); seam=the replay's
  // store subscription with the Viewport's look-at (facedSketch) and fitViewIfOutside; no_claim=the glide.
  it("keeps a view orbited after a replayed sketch opened", async () => {
    await mounted();
    const { camera, DEFAULT_CAMERA, orbit } = await import("../src/ui/viewport/camera.js");
    const { syncCamera, view } = await import("../src/ui/viewport/view.js");
    const { facedSketch } = await import("../src/ui/viewTurns.js");
    (await import("../src/ui/track.js")).recorder.dispose(); // no recorded camera: the replay turns to each new feature
    view.width = 800;
    view.height = 600;
    await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-110, -50], p1: [110, 50] } }, "a large one");
    const close = { ...DEFAULT_CAMERA, target: [0, 0, 0] as [number, number, number], distance: 60 };
    const settle = () => (camera.set(camera.goal()), syncCamera(camera.get()));
    /** Replays the design to the sketch, the person orbiting after its Look At or not, then the step past the view. */
    const after = async (turn: boolean) => {
      replay.setPace({ mode: "fast" });
      expect(await replay.startReplay()).toBe(true);
      camera.set(close);
      syncCamera(camera.get());
      await replay.seek(1);
      // The Viewport's look-at as it lands (its effect needs a drawn view): the view faces the sketch, up close.
      camera.animateTo(close);
      facedSketch(useStore.getState().snapshot!.state.activeSketch!, camera.goal());
      settle();
      if (turn) (camera.set(orbit(camera.goal(), 90, 20)), settle());
      const before = camera.goal();
      await replay.seek(2);
      const now = camera.goal();
      await replay.stopReplay();
      return { before, now };
    };
    const kept = await after(true);
    expect(kept.now).toEqual(kept.before);
    const framed = await after(false);
    expect(framed.now.distance).toBeGreaterThan(framed.before.distance);
  });

  // Value: protects=a replayed design that grows past the view (a 220 mm sketch at the open design's zoom) is framed
  // whole, and a design in view is left as it is; fails_when=the demo keeps the person's zoom with the part cut off
  // (Codex at ship, 2026-12-14); why_new=the replay framed only a new sketch or a new body; seam=fitViewIfOutside, which
  // the replay calls after a step without a recorded camera unless the person turned the view; no_claim=the glide.
  it("frames a design that grows past the view", async () => {
    await mounted();
    const { camera, DEFAULT_CAMERA } = await import("../src/ui/viewport/camera.js");
    const { syncCamera, view } = await import("../src/ui/viewport/view.js");
    const { fitViewIfOutside } = await import("../src/ui/viewport/Viewport.js");
    view.width = 800;
    view.height = 600;
    const close = { ...DEFAULT_CAMERA, target: [0, 0, 0] as [number, number, number], distance: 60 };
    camera.set(close);
    syncCamera(camera.get());
    await useStore.getState().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-5, -5], p1: [5, 5] } }, "a small one");
    expect(fitViewIfOutside()).toBe(false);
    await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-110, -50], p1: [110, 50] } }, "a large one");
    expect(fitViewIfOutside()).toBe(true);
    expect(camera.goal().distance).toBeGreaterThan(close.distance);
    // Still gliding to the fit: left to arrive, though the view drawn still cuts the part off.
    expect(fitViewIfOutside()).toBe(false);
    camera.set(camera.goal());
    syncCamera(camera.get());
    expect(fitViewIfOutside()).toBe(false);
  });
});
