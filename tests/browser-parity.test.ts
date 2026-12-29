// The renderer parity test (docs/plans/2026-12-18-agent-views.md, V5): the tab's WebGL picture and the software
// renderer's (src/view/) label the same entities of the same design from the same camera, at nearly the same pixels.
// The tab is the real app in a headless Chrome (tests/browser/chrome.ts) served by Vite, the design opened in it and the
// picture taken through tabViewEndpoint().render, as the agent's screenshot takes it; the software side is
// headlessViewEndpoint, as nuocad-mcp's. A machine without Chrome skips it (NUOCAD_CHROME names one).

import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { LabelKind, PictureShown, RenderAnswer, RenderRequest, ViewCamera } from "../src/mcp/view.js";
import type { PictureSection } from "../src/ops/section-params.js";
import { headlessViewEndpoint } from "../src/view/headless.js";
import { findChrome, launchAppInChrome, type Page } from "./browser/chrome.js";
import { kernel, solver } from "./support.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const CHROME = findChrome();
const W = 960, H = 600;

/** The design of the headless view's tests (tests/headless-view.test.ts): a plate, a pin beside it, a guide line. */
function designLog(): string {
  const r = recordCalls(kernel, solver, {
    description: "plate, pin and a guide line",
    calls: [
      { intent: "plate sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "plate outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "plate", call: { op: "solid.extrude", params: { distance: 12, name: "Plate" } } },
      { intent: "pin sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "pin outline", call: { op: "sketch.edit", command: "sketch.circle.center", params: { center: [60, 15], radius: 6 } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "pin", call: { op: "solid.extrude", params: { distance: 30, name: "Pin" } } },
      { intent: "guide sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "guide line", call: { op: "sketch.edit", command: "sketch.line", params: { points: [[-20, -10], [80, -10]] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
    ],
  });
  if (!r.ok) throw new Error(r.what);
  return r.log;
}

/** A plate and a component with one block, placed twice. */
function placedLog(): string {
  const box = (name: string, corner: number[]) => ({ intent: name, call: { op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 6, corner, operation: "new", name } } });
  const r = recordCalls(kernel, solver, {
    description: "a plate, and a block at two places",
    calls: [
      box("Plate", [0, 40, 0]),
      { intent: "bracket", call: { op: "execute", id: "component.create", params: { name: "Bracket" } } },
      box("Block", [0, 0, 0]),
      { intent: "back", call: { op: "execute", id: "component.activate", params: { component: "root" } } },
      { intent: "again", call: { op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [30, 0, 0] } } },
    ],
  } as Parameters<typeof recordCalls>[2]);
  if (!r.ok) throw new Error(r.what);
  return r.log;
}

type Labels = Pick<RenderAnswer, "labelled" | "unlabelled" | "hidden">;

describe.skipIf(!CHROME)("the tab's picture and the software renderer's", () => {
  let app: Awaited<ReturnType<typeof launchAppInChrome>>;
  let page: Page;
  let log: string;

  /** Opens `design` in the tab, with the display meshes of its `bodies` bodies. */
  async function open(design: string, bodies: number): Promise<void> {
    log = design;
    await page.evaluate(`(async () => {
      const { useStore } = await import("/store.ts");
      const r = await useStore.getState().replaceDocument({ kind: "open", log: ${JSON.stringify(log)} });
      if (!r.ok) throw new Error(r.error.what);
      // Every body's display mesh has arrived.
      for (let i = 0; i < 300; i++) {
        const s = useStore.getState();
        if (s.snapshot && s.snapshot.bodies.length === ${bodies} && s.snapshot.bodies.every((b) => s.meshes.has(b.meshId))) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("the design's meshes did not arrive");
    })()`, 60_000);
  }

  beforeAll(async () => {
    app = await launchAppInChrome(CHROME!, ROOT);
    page = app.page;
    await open(designLog(), 2);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  /** The tab's label table for `r`, taken as the agent's screenshot takes it. */
  async function tab(r: RenderRequest): Promise<Labels> {
    return page.evaluate<Labels>(`(async () => {
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const a = await tabViewEndpoint().render(${JSON.stringify(r)});
      return { labelled: a.labelled, unlabelled: a.unlabelled, hidden: a.hidden };
    })()`);
  }

  /** The software renderer's, over the same design opened in a runtime here. */
  async function headless(r: RenderRequest): Promise<Labels> {
    const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log });
    if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
    const a = await headlessViewEndpoint(async () => opened.snapshot).render(r);
    return { labelled: a.labelled, unlabelled: a.unlabelled, hidden: a.hidden };
  }

  const request = (view: "iso" | "top" | "front" | "right", labels: LabelKind | "none", shown?: PictureShown): RenderRequest => ({ session: null, source: "model", view, width: W, height: H, labels, grid: false, axes: false, ...(shown ? { shown } : {}) });
  // From the right the pin stands in front of the plate.
  const fadedPin: PictureShown = { opacity: [{ percent: 25, bodies: ["Pin"], paths: [] }] };
  const noPin: PictureShown = { hide: { names: ["Pin"], paths: [] } };
  const pinAlone: PictureShown = { isolate: { names: ["Pin"], paths: [] } };

  for (const [view, labels, shown, how = ""] of [
    ["iso", "bodies"], ["iso", "faces"], ["iso", "edges"], ["top", "sketch"], ["front", "faces"],
    ["right", "bodies", fadedPin, " with the pin faded"], ["right", "faces", fadedPin, " with the pin faded"], ["right", "faces", noPin, " without the pin"], ["iso", "edges", pinAlone, " of the pin alone"],
  ] as readonly (readonly ["iso" | "top" | "front" | "right", LabelKind, PictureShown?, string?])[]) {
    it(`labels the same ${labels} from ${view}${how}, within 2 px`, () => same(request(view, labels, shown)));
  }

  /** The tab's table for `r`, checked against the software renderer's. */
  async function same(r: RenderRequest): Promise<Labels> {
    const [t, h] = await Promise.all([tab(r), headless(r)]);
    // The same tags on the same entities. Bigger entities claim room first, and two of about one size may be written
    // in either order (the renderers count their pixels a little apart), so the tables are compared by tag.
    const byTag = (a: Labels) => [...a.labelled].sort((x, y) => x.label.localeCompare(y.label));
    const [tl, hl] = [byTag(t), byTag(h)];
    expect(tl.map((l) => [l.label, l.body ?? null, l.kind, l.index ?? null, l.ref ?? null]), page.errors.join("\n")).toEqual(hl.map((l) => [l.label, l.body ?? null, l.kind, l.index ?? null, l.ref ?? null]));
    expect(t.unlabelled).toEqual(h.unlabelled);
    expect(t.hidden).toEqual(h.hidden);
    tl.forEach((l, i) => {
      const o = hl[i]!;
      expect(Math.abs(l.pixel[0] - o.pixel[0]), `${l.label} x`).toBeLessThanOrEqual(2);
      expect(Math.abs(l.pixel[1] - o.pixel[1]), `${l.label} y`).toBeLessThanOrEqual(2);
    });
    return t;
  }

  it("fades, hides and isolates in the agent's picture alone, and leaves the background clear when asked", async () => {
    const asked = { whole: request("right", "none"), faded: request("right", "none", fadedPin), hidden: request("right", "none", noPin), alone: { ...request("right", "none", pinAlone), transparent: true } };
    const r = await page.evaluate<Record<"user" | "after" | "hidden" | "faded" | "alone" | "whole", { corner: number[]; pin: number[]; sum: number }>>(`(async () => {
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const look = async (r) => {
        const { png } = await tabViewEndpoint().render(r);
        const image = await createImageBitmap(new Blob([png], { type: "image/png" }));
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        const px = ctx.getImageData(0, 0, image.width, image.height).data;
        const at = (x, y) => [...px.slice(4 * (y * image.width + x), 4 * (y * image.width + x) + 4)];
        // A checksum of every pixel, in which their order counts.
        let sum = 0;
        for (let i = 0; i < px.length; i++) sum = (sum * 31 + px[i]) >>> 0;
        return { corner: at(2, 2), pin: at(image.width >> 1, image.height >> 1), sum };
      };
      const user = { session: null, source: "viewport", width: ${W}, height: ${H}, labels: "none", grid: true, axes: true };
      const out = { user: await look(user) };
      for (const [k, r] of Object.entries(${JSON.stringify(asked)})) out[k] = await look(r);
      return { ...out, after: await look(user) };
    })()`);
    expect(r.after.sum, "the user's view").toBe(r.user.sum);
    // The pin stands in the middle: drawn, see-through and left out are three different colours there.
    expect(new Set([r.whole, r.faded, r.hidden].map((x) => x.pin.join())).size).toBe(3);
    expect([r.whole.corner[3], r.alone.corner[3], r.alone.pin[3]]).toEqual([255, 0, 255]);
  });

  it("leaves a highlight on a body out with the body, and its tint where the body is faded", async () => {
    const asked = { hidden: request("right", "none", noPin), alone: request("right", "none", { isolate: { names: ["Plate"], paths: [] } }), faded: request("right", "none", fadedPin), whole: request("right", "none") };
    const r = await page.evaluate<Record<"plain" | "marked" | "after", Record<keyof typeof asked, number>>>(`(async () => {
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const view = tabViewEndpoint();
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const look = async () => {
        const out = {};
        for (const [k, r] of Object.entries(${JSON.stringify(asked)})) out[k] = (await view.render(r)).png.reduce((a, b) => (a * 31 + b) >>> 0, 0);
        return out;
      };
      const plain = await look();
      await view.highlight(["Pin"], null);
      await frame();
      const marked = await look();
      await view.highlight(null, null);
      await frame();
      return { plain, marked, after: await look() };
    })()`);
    expect(r.marked.whole, "the highlight shows where the pin does").not.toBe(r.plain.whole);
    expect({ ...r.marked, whole: 0 }).toEqual({ ...r.plain, whole: 0 });
    expect(r.after).toEqual(r.plain);
  });

  it("shows a highlight and a decal on what a picture's own section leaves of the faces", async () => {
    // The user's view is cut below the plate's top, which carries both: nothing of either shows there.
    const above: ViewCamera = { target: [20, 15, 12], yaw: 0, pitch: 90, distance: 60 };
    const shot = (section?: PictureSection): RenderRequest => ({ session: null, source: "model", camera: above, width: W, height: H, labels: "none", grid: false, axes: false, transparent: true, ...(section !== undefined ? { shown: { section } } : {}) });
    const asked = { user: shot(), whole: shot(false), half: shot({ plane: "YZ", at: 20 }) };
    const r = await page.evaluate<Record<"plain" | "marked" | "decal" | "after", Record<keyof typeof asked, [left: string, right: string]>>>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const view = tabViewEndpoint(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const run = async (call) => { const r = await useStore.getState().mutate(call, "x"); if (!r.ok) throw new Error(r.error.what); };
      const look = async () => {
        const out = {};
        for (const [k, r] of Object.entries(${JSON.stringify(asked)})) {
          const image = await createImageBitmap(new Blob([(await view.render(r)).png], { type: "image/png" }));
          const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
          ctx.drawImage(image, 0, 0);
          // Beside the middle, 20 mm of the plate either way.
          out[k] = [-30, 30].map((dx) => [...ctx.getImageData((image.width >> 1) + dx, image.height >> 1, 1, 1).data].join());
        }
        return out;
      };
      await run({ op: "execute", id: "inspect.section", params: { plane: "XY", at: 6 } });
      await wait(200);
      const plain = await look();
      await view.highlight(["Plate"], null);
      await wait(200);
      const marked = await look();
      await view.highlight(null, null);
      const cv = new OffscreenCanvas(8, 8), g = cv.getContext("2d");
      g.fillStyle = "#00c000";
      g.fillRect(0, 0, 8, 8);
      const bytes = new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
      const added = await useStore.getState().addAsset(bytes);
      if (!added.ok) throw new Error(added.error.what);
      const { asset } = added.value;
      await run({ op: "execute", id: "canvas.decal", params: { path: asset, face: [20, 15, 12], width: 30 } });
      await wait(500);
      const decal = await look();
      await run({ op: "undo" });
      await run({ op: "undo" });
      await wait(200);
      return { plain, marked, decal, after: await look() };
    })()`, 60_000);
    const clear = "0,0,0,0";
    for (const [name, what] of [["the highlight", r.marked], ["the decal", r.decal]] as const) {
      expect(what.whole[0], `${name}, uncut, left`).not.toBe(r.plain.whole[0]);
      expect(what.whole[1], `${name}, uncut, right`).not.toBe(r.plain.whole[1]);
      expect(what.half[0], `${name} on the half kept`).toBe(what.whole[0]);
      expect(what.half[1], `${name}, cut away with the other half`).toBe(clear);
      expect(what.user, `${name}, in a picture cut as the view is`).toEqual(r.plain.user);
    }
    expect(r.after.whole).toEqual(r.plain.whole);
  });

  // Value: protects=a decal shows whole on its face from a slant, on faces seen steeply too; fails_when=the face wins the
  // depth test over part of the picture or all of it, as on the tray of the demo of placed parts (2026-12-29);
  // why_new=the decal above is looked at squarely; seam=canvas.decal → CanvasImages' depth offset; no_claim=a decal's colours.
  it("shows a decal whole from a slant", async () => {
    const yaws = [10, 30, 50, 70, 290, 310, 330, 350], distances = [60, 150];
    const shots = distances.flatMap((distance) => yaws.map((yaw): RenderRequest => ({ session: null, source: "model", camera: { target: [20, 0, 6], yaw, pitch: 25, distance }, width: W, height: H, labels: "none", grid: false, axes: false, transparent: true, shown: noPin })));
    const green = await page.evaluate<number[]>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const run = async (call) => { const r = await useStore.getState().mutate(call, "x"); if (!r.ok) throw new Error(r.error.what); };
      const cv = new OffscreenCanvas(8, 8), g = cv.getContext("2d");
      g.fillStyle = "#00c000";
      g.fillRect(0, 0, 8, 8);
      const added = await useStore.getState().addAsset(new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer()));
      if (!added.ok) throw new Error(added.error.what);
      await run({ op: "execute", id: "canvas.decal", params: { path: added.value.asset, face: [20, 0, 6], width: 8 } });
      await new Promise((r) => setTimeout(r, 500));
      const out = [];
      for (const r of ${JSON.stringify(shots)}) {
        const image = await createImageBitmap(new Blob([(await tabViewEndpoint().render(r)).png], { type: "image/png" }));
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        const { data } = ctx.getImageData(0, 0, image.width, image.height);
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] < 60 && data[i + 1] > 150 && data[i + 2] < 60) n++;
        out.push(n);
      }
      await run({ op: "undo" });
      return out;
    })()`, 60_000);
    // A square seen from the side is as much narrower as the cosine of the turn: the same area once that is taken out.
    distances.forEach((distance, k) => {
      const square = yaws.map((yaw, i) => green[k * yaws.length + i]! / Math.cos((yaw * Math.PI) / 180));
      expect(Math.min(...square) / Math.max(...square), `from ${distance} mm, of ${green.join()} px`).toBeGreaterThan(0.9); // its soft edge takes a few pixels
    });
    expect(Math.min(...green), "it is seen").toBeGreaterThan(400);
  });

  // Value: protects=the picture under the pointer shows while a decal is placed, over the face lit because the pointer is on
  // it; fails_when=the lit face covers it, so only its outline is seen; why_new=the agent's pictures above leave the
  // lit face out; seam=placementGhost → CanvasImages, FaceHighlight; no_claim=how the pointer finds the face.
  it("shows a decal being placed on the face under the pointer", async () => {
    const show = (ghost: boolean) => page.evaluate(`(async () => {
      const { useStore } = await import("/store.ts");
      const { useCanvasGhost } = await import("/canvases.ts");
      const { placeOnFace, placementGhost } = await import("/dialogs/canvas.ts");
      const { camera } = await import("/viewport/camera.ts");
      camera.set({ ...camera.get(), target: [20, 0, 6], yaw: Math.PI / 6, pitch: 0.4, distance: 200 });
      if (!${ghost}) return useCanvasGhost.setState({ ghost: null }), useStore.getState().setHover(null), true;
      const cv = new OffscreenCanvas(8, 8), g = cv.getContext("2d");
      g.fillStyle = "#00c000";
      g.fillRect(0, 0, 8, 8);
      const added = await useStore.getState().addAsset(new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer()));
      if (!added.ok) throw new Error(added.error.what);
      const plate = useStore.getState().snapshot.bodies.find((b) => b.name === "Plate");
      const mesh = useStore.getState().meshes.get(plate.meshId);
      const index = mesh.faces.findIndex((f) => Math.abs(f.center[1]) < 1e-6);
      useStore.getState().setHover({ kind: "face", body: "Plate", index });
      const target = placeOnFace(plate.faces[index].ref, "Plate", [0, -1, 0], [20, 0, 6]);
      useCanvasGhost.setState({ ghost: placementGhost(target, { state: "ready", bytes: new Uint8Array(), format: "png", pixels: [8, 8], key: added.value.asset, side: null }, true) });
      await new Promise((r) => setTimeout(r, 700));
      return true;
    })()`, 30_000);
    await show(true);
    const shot = await page.screenshot();
    await show(false);
    const middle = await page.evaluate<number[]>(`(async () => {
      const image = await createImageBitmap(await (await fetch("data:image/png;base64,${shot}")).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      // The camera looks at the middle of the plate's side, where the picture is placed. Beside it, off the axes drawn there.
      const v = document.querySelector("canvas").getBoundingClientRect(), k = image.width / innerWidth;
      return [...ctx.getImageData(Math.round((v.x + v.width / 2 + 12) * k), Math.round((v.y + v.height / 2) * k), 1, 1).data];
    })()`);
    expect(middle).toEqual([0, 192, 0, 255]);
  });

  it("does not cut an isolated body off at the planes that hold what the user sees", async () => {
    // Close up along the plate's length, from a target 45 mm behind it: with the plate hidden the user sees a speck there,
    // and planes round that alone end short of the plate.
    const shot: RenderRequest = { session: null, source: "model", camera: { target: [-45, 15, 6], yaw: 270, pitch: 0, distance: 10 }, width: W, height: H, labels: "none", grid: false, axes: false, transparent: true, shown: { isolate: { names: ["Plate"], paths: [] } } };
    const middle = await page.evaluate<number>(`(async () => {
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const { view } = await import("/viewport/view.ts");
      const bounds = view.bounds;
      view.bounds = { min: [-45, 15, 6], max: [-45, 15, 6] };
      try {
        const { png } = await tabViewEndpoint().render(${JSON.stringify(shot)});
        const image = await createImageBitmap(new Blob([png], { type: "image/png" }));
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data[3];
      } finally {
        view.bounds = bounds;
      }
    })()`);
    expect(middle, "the plate is drawn").toBe(255);
  });

  // Last: it opens another design in the tab.
  it("draws each place of a component by itself, and shows a body the user hid when it is isolated", async () => {
    await open(placedLog(), 3);
    const second: PictureShown = { opacity: [{ percent: 25, bodies: ["Block (Bracket:2)"], paths: [] }] };
    for (const shown of [undefined, second]) await same(request("iso", "faces", shown));
    const alone = await same(request("iso", "bodies", { isolate: { names: ["Block (Bracket:2)"], paths: [] } }));
    expect(alone.labelled).toHaveLength(1);
    const user = await page.evaluate<{ hidden: string[]; labelled: (string | undefined)[] }>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabViewEndpoint } = await import("/agent/view.ts");
      useStore.getState().toggleBody("Plate");
      const a = await tabViewEndpoint().render(${JSON.stringify(request("iso", "bodies", { isolate: { names: ["Plate"], paths: [] } }))});
      return { hidden: [...useStore.getState().hiddenBodies], labelled: a.labelled.map((l) => l.body) };
    })()`);
    expect(user).toEqual({ hidden: ["Plate"], labelled: ["Plate"] });
  });
});
