// The renderer parity test (docs/plans/2026-12-18-agent-views.md, V5): the tab's WebGL picture and the software
// renderer's (src/view/) label the same entities of the same design from the same camera, at nearly the same pixels.
// The tab is the real app in a headless Chrome (tests/browser/chrome.ts) served by Vite, the design opened in it and the
// picture taken through tabViewEndpoint().render, as the agent's screenshot takes it; the software side is
// headlessViewEndpoint, as nuocad-mcp's. A machine without Chrome skips it (NUOCAD_CHROME names one).

import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { LabelKind, RenderAnswer, RenderRequest } from "../src/mcp/view.js";
import { headlessViewEndpoint } from "../src/view/headless.js";
import { findChrome, launchChrome, type Chrome, type Page } from "./browser/chrome.js";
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

type Labels = Pick<RenderAnswer, "labelled" | "unlabelled" | "hidden">;

describe.skipIf(!CHROME)("the tab's picture and the software renderer's", () => {
  let server: ViteDevServer;
  let chrome: Chrome;
  let page: Page;
  let log: string;

  beforeAll(async () => {
    log = designLog();
    const { createServer } = await import("vite");
    server = await createServer({ configFile: path.join(ROOT, "vite.config.ts"), logLevel: "error", server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false } });
    await server.listen();
    chrome = await launchChrome(CHROME!);
    page = await chrome.open(server.resolvedUrls!.local[0]!);
    // The app is ready when its runtime answered and the viewport handed its renderer to the agent's canvas.
    await page.evaluate(`(async () => {
      const { useStore } = await import("/store.ts");
      const { agentCanvasReady } = await import("/viewport/agentCanvas.ts");
      for (let i = 0; i < 600; i++) {
        if (useStore.getState().ready && agentCanvasReady()) return true;
        if (useStore.getState().startError) throw new Error(useStore.getState().startError);
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("the app did not start");
    })()`, 90_000);
    await page.evaluate(`(async () => {
      const { useStore } = await import("/store.ts");
      const r = await useStore.getState().replaceDocument({ kind: "open", log: ${JSON.stringify(log)} });
      if (!r.ok) throw new Error(r.error.what);
      // Every body's display mesh has arrived.
      for (let i = 0; i < 300; i++) {
        const s = useStore.getState();
        if (s.snapshot && s.snapshot.bodies.length === 2 && s.snapshot.bodies.every((b) => s.meshes.has(b.meshId))) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("the design's meshes did not arrive");
    })()`, 60_000);
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await server?.close();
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

  const request = (view: "iso" | "top" | "front", labels: LabelKind): RenderRequest => ({ session: null, source: "model", view, width: W, height: H, labels, grid: false, axes: false });

  for (const [view, labels] of [["iso", "bodies"], ["iso", "faces"], ["iso", "edges"], ["top", "sketch"], ["front", "faces"]] as const) {
    it(`labels the same ${labels} from ${view}, within 2 px`, async () => {
      const [t, h] = await Promise.all([tab(request(view, labels)), headless(request(view, labels))]);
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
    });
  }
});
