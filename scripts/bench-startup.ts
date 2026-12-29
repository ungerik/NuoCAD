#!/usr/bin/env -S node --import tsx
// How long the browser app takes to start, as a visitor sees it: a build (dist/app, or the folder given) served gzipped,
// or as the .br file beside one (a release's OpenCascade has it), over a line of the given speed to a headless Chrome with
// an empty profile, then opened again from its cache. Prints the median of each milestone, in ms from the navigation:
//
//   paint    the first contentful paint
//   shell    the app's window is there: the app bar, the toolbar and the viewport
//   ready    the CAD runtime answered: the design is on screen and a sketch can be drawn
//   solids   OpenCascade loaded too: a solid can be built
//
// and the bytes the page asked for before some of them. The line is throttled in this server, not in Chrome, whose
// emulation does not reach a worker's own requests: every response shares one rate and waits one round trip.
//
//   node --import tsx scripts/bench-startup.ts [--dir dist/app] [--mbit 20] [--rtt 40] [--runs 5] [--query kernel=replicad] [--json]
//
// Needs Google Chrome (CHROME=<path> for another build) and a build: `bun run build`. No network beyond loopback.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { appFile, APP_ORIGIN, contentType } from "../src/electron/appFiles.js";

const arg = (name: string, or: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : or;
};
const dir = path.resolve(arg("dir", "dist/app"));
const mbit = Number(arg("mbit", "20"));
const rtt = Number(arg("rtt", "40"));
const runs = Number(arg("runs", "5"));
/** What the address asks for: `kernel=replicad` starts the kernel before NuoCAD's module. */
const query = arg("query", "") && `?${arg("query", "")}`;
const chrome = process.env["CHROME"] ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ---- the server -------------------------------------------------------------------------------------------------------

const zipped = new Map<string, Buffer>();
const sent: { at: number; url: string; bytes: number }[] = [];
/** When the line is free again: one rate for every response, in slices, so parallel downloads share it. */
let free = 0;
const SLICE = 16 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function throttled(res: http.ServerResponse, body: Buffer): Promise<void> {
  for (let i = 0; i < body.length; i += SLICE) {
    const part = body.subarray(i, i + SLICE);
    const now = performance.now();
    free = Math.max(free, now) + (part.length * 8) / (mbit * 1000);
    if (free - now > 1) await sleep(free - now);
    if (res.destroyed) return;
    res.write(part);
  }
  res.end();
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = (req.url ?? "/").split("?")[0]!;
    await sleep(rtt);
    const file = appFile(dir, APP_ORIGIN + url);
    let raw: Buffer;
    try {
      if (!file || !statSync(file).isFile()) throw new Error("none");
      raw = readFileSync(file);
    } catch {
      res.writeHead(404).end();
      return;
    }
    // As nuocad.com's host: everything under assets/ is named by its hash and cached for good, the rest revalidated.
    const headers: Record<string, string> = { "content-type": contentType(file), "cache-control": url.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" };
    const text = /\.(html|js|css|svg|txt|json|wasm)$/.test(file);
    let body = raw;
    if (existsSync(`${file}.br`) && /\bbr\b/.test(String(req.headers["accept-encoding"]))) {
      body = readFileSync(`${file}.br`);
      headers["content-encoding"] = "br";
    } else if (text) {
      body = zipped.get(file) ?? gzipSync(raw, { level: 5 });
      zipped.set(file, body);
      headers["content-encoding"] = "gzip";
    }
    sent.push({ at: performance.now(), url, bytes: body.length });
    res.writeHead(200, headers);
    await throttled(res, body);
  })();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// ---- Chrome over its debugging protocol ---------------------------------------------------------------------------------

interface Marks { paint: number; shell: number; ready: number; solids: number }

/** Runs in the page before its own scripts: notes each milestone when it first holds. */
const PROBE = `(() => {
  const m = (globalThis.__marks = { paint: 0, shell: 0, ready: 0, solids: 0 });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === "first-contentful-paint") m.paint = e.startTime; }).observe({ type: "paint", buffered: true });
  const look = () => {
    const viewport = document.querySelector(".viewport");
    if (!m.shell && viewport && document.querySelector(".toolbar, .ribbon, [class*=toolbar]")) m.shell = performance.now();
    if (m.shell && !m.ready && !document.querySelector(".startup")) m.ready = performance.now();
    if (m.ready && !document.querySelector(".kernel-loading")) { m.solids = performance.now(); return; }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})()`;

class Page {
  private next = 0;
  private readonly waiting = new Map<number, (r: { result?: unknown; error?: { message: string } }) => void>();
  private constructor(private readonly ws: WebSocket) {
    ws.onclose = () => [...this.waiting.keys()].forEach((id) => this.answer(id, { error: { message: "Chrome ended" } }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number };
      if (m.id !== undefined) this.answer(m.id, m as never);
    };
  }
  /** Whether Chrome still listens: a request sent after it ended would wait for ever. */
  get connected(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }
  private answer(id: number, r: { result?: unknown; error?: { message: string } }): void {
    const waits = this.waiting.get(id);
    this.waiting.delete(id);
    waits?.(r);
  }
  static async open(url: string): Promise<Page> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, no) => ((ws.onopen = () => ok()), (ws.onerror = () => no(new Error("no debugging connection")))));
    return new Page(ws);
  }
  send(method: string, params: object = {}): Promise<Record<string, unknown>> {
    if (!this.connected) return Promise.reject(new Error(`${method}: Chrome ended`));
    const id = ++this.next;
    return new Promise((ok, no) => {
      setTimeout(() => this.answer(id, { error: { message: "no answer in 60 s" } }), 60_000).unref();
      this.waiting.set(id, (r) => (r.error ? no(new Error(`${method}: ${r.error.message}`)) : ok((r.result ?? {}) as Record<string, unknown>)));
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval<T>(expression: string): Promise<T> {
    const r = (await this.send("Runtime.evaluate", { expression, returnByValue: true })) as { result: { value: T } };
    return r.result.value;
  }
  close(): void {
    this.ws.close();
  }
}

/** One visit: the milestones, and the bytes sent up to each. */
async function visit(page: Page): Promise<Marks & { bytesShell: number; bytesReady: number }> {
  sent.length = 0;
  free = 0;
  const t0 = performance.now();
  await page.send("Page.navigate", { url: `${origin}/${query}` });
  while (performance.now() - t0 < 60_000) {
    await sleep(50);
    const m = await page.eval<Marks | null>("globalThis.__marks ?? null").catch((e: Error) => {
      if (!page.connected) throw e;
      return null; // the page is between two documents
    });
    if (!m?.solids) continue;
    const upTo = (ms: number) => sent.filter((s) => s.at - t0 <= ms).reduce((n, s) => n + s.bytes, 0);
    return { ...m, bytesShell: upTo(m.shell), bytesReady: upTo(m.ready) };
  }
  throw new Error("the app was not ready within 60 s");
}

async function session(): Promise<{ cold: Awaited<ReturnType<typeof visit>>; warm: Awaited<ReturnType<typeof visit>> }> {
  const profile = mkdtempSync(path.join(tmpdir(), "nuocad-bench-"));
  const child = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--window-size=1440,900", "--enable-unsafe-swiftshader", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  // Listened to from the start: a Chrome that did not start, or that ended by itself, says so only once.
  const gone = new Promise<void>((r) => child.once("exit", () => r()).once("error", () => r()));
  try {
    const port = await new Promise<string>((ok, no) => {
      let text = "";
      child.stderr!.on("data", (d: Buffer) => {
        text += d.toString();
        const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text);
        if (m) ok(m[1]!);
      });
      child.on("error", no);
      child.on("exit", () => no(new Error(`Chrome ended: ${text.slice(0, 400)}`)));
    });
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const page = await Page.open(list.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await page.send("Page.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
    const cold = await visit(page);
    await sleep(1500); // Chrome writes its compiled-code cache once the page is idle
    await page.send("Page.navigate", { url: "about:blank" });
    await sleep(300);
    const warm = await visit(page);
    page.close();
    return { cold, warm };
  } finally {
    child.kill();
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const all: Awaited<ReturnType<typeof session>>[] = [];
for (let i = 0; i < runs; i++) all.push(await session());
server.close();
server.closeAllConnections();

const row = (k: "cold" | "warm") => {
  const of = (f: (m: (typeof all)[number]["cold"]) => number) => Math.round(median(all.map((s) => f(s[k]))));
  return { paint: of((m) => m.paint), shell: of((m) => m.shell), ready: of((m) => m.ready), solids: of((m) => m.solids), kB_to_shell: of((m) => m.bytesShell / 1000), kB_to_ready: of((m) => m.bytesReady / 1000) };
};
const report = { dir, mbit, rtt, runs, cold: row("cold"), warm: row("warm") };
if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify(report)}\n`);
else {
  process.stdout.write(`${dir}: ${mbit} Mbit/s, ${rtt} ms round trip, median of ${runs}\n`);
  console.table({ "first visit": report.cold, "from cache": report.warm });
}
