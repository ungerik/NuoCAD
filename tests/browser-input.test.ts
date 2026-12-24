// UI input in the real app (docs/plans/2026-12-18-agent-views.md, step V8): each calls file in tests/sessions/browser/
// replays in a headless Chrome (tests/browser/chrome.ts) running the app from Vite, its input steps sent through the
// `ui` tool's endpoint (src/ui/agent/input.ts) as a person's clicks and keys, its calls and reads through the store
// (src/ui/agent/replayInput.ts), each read's `expect` checked. A machine without Chrome skips it (NUOCAD_CHROME names
// one).

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChrome, launchAppInChrome, type Page } from "./browser/chrome.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIR = path.join(ROOT, "tests", "sessions", "browser");
const CHROME = findChrome();
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith(".calls.json")).sort();

describe.skipIf(!CHROME)("calls files with input steps, in the app", () => {
  let app: Awaited<ReturnType<typeof launchAppInChrome>>;
  let page: Page;

  beforeAll(async () => {
    app = await launchAppInChrome(CHROME!, ROOT);
    page = app.page;
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  it("refuses input while the user has not allowed it", async () => {
    const r = await page.evaluate<{ code: string }>(`(async () => {
      const { tabUiEndpoint } = await import("/agent/input.ts");
      try {
        await tabUiEndpoint({ dev: false }).input({ id: "ui.key", key: "Escape", shift: false, ctrl: false, alt: false, meta: false });
        return { code: "none" };
      } catch (e) {
        return { code: e.code };
      }
    })()`);
    expect(r.code).toBe("Disabled");
  });

  it("replays a calls file that mixes ui input steps and view.* reads", async () => {
    const mixed = {
      description: "mixed ui input and view reads",
      calls: [
        { intent: "open sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
        { intent: "escape key", input: "ui.key", params: { key: "Escape" } },
        { intent: "view state", read: "view.state", params: {}, expect: { bodies: [] } },
        { intent: "render model", read: "view.render", params: { view: "top", width: 64, height: 64 }, expect: { width: 64, height: 64, source: "model" } },
      ],
    };
    const r = await page.evaluate<{ ok: boolean; what?: string; steps?: number }>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabUiEndpoint } = await import("/agent/input.ts");
      const { replayInApp } = await import("/agent/replayInput.ts");
      const s = await useStore.getState().replaceDocument({ kind: "new" });
      if (s && s.ok === false) throw new Error(s.error.what);
      return replayInApp(${JSON.stringify(mixed)}, tabUiEndpoint({ dev: true }));
    })()`, 60_000);
    expect(r.what ?? "").toBe("");
    expect(r).toEqual({ ok: true, steps: 4 });
  }, 90_000);

  it("attaches a staleness warning on viewport screenshots when the tab has not reached the requested revision", async () => {
    const warning = await page.evaluate<string | null>(`(async () => {
      const { tabViewEndpoint } = await import("/agent/view.ts");
      const a = await tabViewEndpoint().render({ session: null, source: "viewport", width: 128, height: 128, labels: "none", grid: true, axes: true, revision: 999999 });
      return a.warning ?? null;
    })()`, 30_000);
    expect(warning).toContain("did not show revision 999999");
  }, 30_000);

  // The timeline scrolls in its own row: past some forty steps it once made the whole app as wide as itself, and the
  // model was drawn in the middle of a canvas several windows wide.
  it("stays as wide as the window with a long timeline", async () => {
    const r = await page.evaluate<{ steps: number; window: number; app: number; canvas: number }>(`(async () => {
      const { useStore } = await import("/store.ts");
      const s = await useStore.getState().replaceDocument({ kind: "new" });
      if (s && s.ok === false) throw new Error(s.error.what);
      for (let i = 1; i <= 60; i++) {
        const made = await useStore.getState().mutate({ op: "execute", id: "construct.plane.offset", params: { base: "XY", offset: i } }, "a plane");
        if (!made.ok) throw new Error(made.error.what);
      }
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)));
      const width = (q) => document.querySelector(q).getBoundingClientRect().width;
      return { steps: useStore.getState().snapshot.steps.length, window: innerWidth, app: width(".app"), canvas: width(".viewport canvas") };
    })()`, 60_000);
    expect(r.steps).toBe(60);
    expect(r.app).toBe(r.window);
    expect(r.canvas).toBeLessThan(r.window);
  }, 90_000);

  it.each(FILES)("%s", async (name) => {
    const file = fs.readFileSync(path.join(DIR, name), "utf8");
    const r = await page.evaluate<{ ok: boolean; what?: string; steps?: number }>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabUiEndpoint } = await import("/agent/input.ts");
      const { replayInApp } = await import("/agent/replayInput.ts");
      const s = await useStore.getState().replaceDocument({ kind: "new" });
      if (s && s.ok === false) throw new Error(s.error.what);
      // Each file starts from the app's first view, not where the one before left it.
      const { camera, DEFAULT_CAMERA } = await import("/viewport/camera.ts");
      camera.set(DEFAULT_CAMERA);
      return replayInApp(${file}, tabUiEndpoint({ dev: true }));
    })()`, 60_000);
    expect(r.what ?? "").toBe("");
    expect(r.ok).toBe(true);
    expect(page.errors).toEqual([]);
  }, 90_000);
});
