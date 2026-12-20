// UI input in the real app (docs/plans/2026-12-18-agent-views.md, step V8): each calls file in tests/sessions/browser/
// replays in a headless Chrome (tests/browser/chrome.ts) running the app from Vite, its input steps sent through the
// `ui` tool's endpoint (src/ui/agent/input.ts) as a person's clicks and keys, its calls and reads through the store
// (src/ui/agent/replayInput.ts), each read's `expect` checked. A machine without Chrome skips it (NUOCAD_CHROME names
// one).

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ViteDevServer } from "vite";
import { findChrome, launchChrome, type Chrome, type Page } from "./browser/chrome.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIR = path.join(ROOT, "tests", "sessions", "browser");
const CHROME = findChrome();
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith(".calls.json")).sort();

describe.skipIf(!CHROME)("calls files with input steps, in the app", () => {
  let server: ViteDevServer;
  let chrome: Chrome;
  let page: Page;

  beforeAll(async () => {
    const { createServer } = await import("vite");
    server = await createServer({ configFile: path.join(ROOT, "vite.config.ts"), logLevel: "error", server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false } });
    await server.listen();
    chrome = await launchChrome(CHROME!);
    page = await chrome.open(server.resolvedUrls!.local[0]!);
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
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await server?.close();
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

  it.each(FILES)("%s", async (name) => {
    const file = fs.readFileSync(path.join(DIR, name), "utf8");
    const r = await page.evaluate<{ ok: boolean; what?: string; steps?: number }>(`(async () => {
      const { useStore } = await import("/store.ts");
      const { tabUiEndpoint } = await import("/agent/input.ts");
      const { replayInApp } = await import("/agent/replayInput.ts");
      const s = await useStore.getState().replaceDocument({ kind: "new" });
      if (s && s.ok === false) throw new Error(s.error.what);
      return replayInApp(${file}, tabUiEndpoint({ dev: true }));
    })()`, 60_000);
    expect(r.what ?? "").toBe("");
    expect(r.ok).toBe(true);
    expect(page.errors).toEqual([]);
  }, 90_000);
});
