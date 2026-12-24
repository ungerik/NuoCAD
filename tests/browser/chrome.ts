// A headless Chrome for the browser lane (docs/plans/2026-12-18-agent-views.md, V5: the renderer parity test), driven
// over the DevTools protocol with Node's own WebSocket: no browser package to install. The Chrome is the system's
// (NUOCAD_CHROME names another); a machine without one skips the lane, as CI without a browser does.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** The Chrome to drive: NUOCAD_CHROME, else the first installed of the usual places; null when there is none. */
export function findChrome(): string | null {
  const named = process.env["NUOCAD_CHROME"];
  if (named) return fs.existsSync(named) ? named : null;
  return CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
}

/** One page of a Chrome: evaluate an expression in it and get its value back. */
export interface Page {
  /** Evaluates `expression` in the page, awaiting a promise, and answers its value (JSON); throws what the page threw. */
  evaluate<T = unknown>(expression: string, timeoutMs?: number): Promise<T>;
  /** Clicks at a point of the window (CSS pixels) with a real mouse event, which reaches a sandboxed frame too; `held`:
   *  with that key down. */
  click(x: number, y: number, held?: "alt" | "shift"): Promise<void>;
  /** Presses and lets go a key, by its name ("Escape"), where the focus is. */
  press(key: string): Promise<void>;
  /** Drags with the left button from one point of the window to another; `key`: with that key down. */
  drag(from: readonly [number, number], to: readonly [number, number], key?: "shift"): Promise<void>;
  /** Two fingers: one goes from `from` to `to`, where it is lifted; the second rests at `still` and is lifted last. */
  pinch(from: readonly [number, number], to: readonly [number, number], still: readonly [number, number]): Promise<void>;
  /** The window as a PNG, base64. */
  screenshot(): Promise<string>;
  /** Messages the page logged as errors, for a failure's message. */
  readonly errors: string[];
  close(): Promise<void>;
}

export interface Chrome {
  open(url: string): Promise<Page>;
  close(): Promise<void>;
}

/** Starts Vite and a headless Chrome pointed at the running NuoCAD app, waiting until the store and agent canvas are
 *  ready; `close` tears down both Chrome (retrying profile removal) and Vite. */
export async function launchAppInChrome(exe: string, root: string): Promise<{ readonly page: Page; close(): Promise<void> }> {
  const { createServer } = await import("vite");
  const server = await createServer({ configFile: path.join(root, "vite.config.ts"), logLevel: "error", server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false } });
  await server.listen();
  let chrome: Chrome | null = null;
  try {
    chrome = await launchChrome(exe);
    const page = await chrome.open(server.resolvedUrls!.local[0]!);
    await page.evaluate(`(async () => {
      const { useStore } = await import("/store.ts");
      const { agentCanvasReady } = await import("/viewport/agentCanvas.ts");
      for (let i = 0; i < 600; i++) {
        if (useStore.getState().ready && agentCanvasReady()) return true;
        if (useStore.getState().startError) throw new Error(useStore.getState().startError);
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("the app did not start");
    })()`, 90_000).catch((e: Error) => {
      throw new Error([e.message, ...page.errors].join("\n"));
    });
    return {
      page,
      async close() {
        await chrome?.close();
        await server.close();
      },
    };
  } catch (e) {
    await chrome?.close();
    await server.close();
    throw e;
  }
}

/** Starts a headless Chrome with a fresh profile and connects to it. WebGL draws in software (SwiftShader), so a
 *  machine without a GPU draws the same. */
export async function launchChrome(exe: string): Promise<Chrome> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-chrome-"));
  const child: ChildProcess = spawn(
    exe,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--window-size=1280,800",
      // Ubuntu 24.04 (CI's runners) keeps Chrome's sandbox from the user namespaces it needs; the page is our own.
      ...(process.platform === "linux" && process.env["CI"] ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    // Its own process group, so close() can stop the renderer and GPU helpers along with the browser.
    { stdio: "ignore", detached: process.platform !== "win32" },
  );
  const port = await waitFor(() => {
    const f = path.join(profile, "DevToolsActivePort");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n")[0] || null : null;
  }, 20_000, "Chrome to open its DevTools port");
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const browser = await connect(version.webSocketDebuggerUrl);
  return {
    async open(url) {
      const { targetId } = (await browser.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { id: string; webSocketDebuggerUrl: string }[];
      const target = list.find((t) => t.id === targetId);
      if (!target) throw new Error("Chrome did not list the new page");
      const page = await connect(target.webSocketDebuggerUrl);
      const errors: string[] = [];
      page.on("Runtime.exceptionThrown", (p) => errors.push(String((p as { exceptionDetails?: { exception?: { description?: string } } }).exceptionDetails?.exception?.description ?? "an exception")));
      page.on("Runtime.consoleAPICalled", (p) => {
        const e = p as { type: string; args: { value?: unknown; description?: string }[] };
        if (e.type === "error") errors.push(e.args.map((a) => a.value ?? a.description).join(" "));
      });
      await page.send("Runtime.enable", {});
      await page.send("Page.enable", {});
      const loaded = new Promise<void>((resolve) => page.on("Page.loadEventFired", () => resolve()));
      await page.send("Page.navigate", { url });
      await loaded;
      return {
        errors,
        async evaluate<T>(expression: string, timeoutMs = 60_000): Promise<T> {
          const r = (await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs }, timeoutMs + 5_000)) as {
            result: { value?: unknown };
            exceptionDetails?: { text: string; exception?: { description?: string } };
          };
          if (r.exceptionDetails) throw new Error(`the page threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
          return r.result.value as T;
        },
        async click(x, y, held) {
          const modifiers = held === undefined ? 0 : { alt: 1, shift: 8 }[held];
          for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, modifiers, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
        },
        async press(key) {
          for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key });
        },
        async drag(from, to, key) {
          const at = (type: string, [x, y]: readonly [number, number], held: boolean) => page.send("Input.dispatchMouseEvent", { type, x, y, modifiers: key === "shift" ? 8 : 0, ...(held ? { button: "left", buttons: 1, clickCount: 1 } : {}) });
          await at("mouseMoved", from, false);
          await at("mousePressed", from, true);
          await at("mouseMoved", to, true);
          await at("mouseReleased", to, true);
        },
        async pinch(from, to, still) {
          const at = (type: string, ...fingers: (readonly [number, number])[]) => page.send("Input.dispatchTouchEvent", { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });
          await at("touchStart", from);
          await at("touchStart", from, still);
          await at("touchMove", to, still);
          await at("touchEnd", to);
          await at("touchEnd");
        },
        async screenshot() {
          return ((await page.send("Page.captureScreenshot", { format: "png" })) as { data: string }).data;
        },
        async close() {
          await browser.send("Target.closeTarget", { targetId });
        },
      };
    },
    async close() {
      browser.close();
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
      // Chrome's helper processes outlive the browser and keep writing to the profile (ENOTEMPTY on CI's Linux):
      // stop the whole group, then remove the profile, retrying for up to two seconds.
      if (child.pid !== undefined && process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // the group has already gone
        }
      }
      try {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (e) {
        // A profile left in the temp folder fails no test.
        console.warn(`could not remove Chrome's profile ${profile}: ${String(e)}`);
      }
    },
  };
}

interface Connection {
  send(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  on(event: string, f: (params: unknown) => void): void;
  close(): void;
}

/** A DevTools protocol connection: requests by id, events by name. */
async function connect(url: string): Promise<Connection> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error(`could not connect to ${url}`)), { once: true });
  });
  let next = 1;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const listeners = new Map<string, ((p: unknown) => void)[]>();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
    if (m.id !== undefined) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(m.error.message));
      else w?.resolve(m.result);
    } else if (m.method) for (const f of listeners.get(m.method) ?? []) f(m.params);
  });
  return {
    send(method, params, timeoutMs = 30_000) {
      const id = next++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`${method}: no answer in ${timeoutMs} ms`));
        }, timeoutMs);
        waiting.set(id, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        });
      });
    },
    on(event, f) {
      listeners.set(event, [...(listeners.get(event) ?? []), f]);
    },
    close: () => ws.close(),
  };
}

async function waitFor<T>(f: () => T | null, timeoutMs: number, what: string): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = f();
    if (v !== null) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
