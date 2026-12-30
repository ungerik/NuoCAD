// The built app starting in a headless Chrome (tests/browser/chrome.ts), over a server that can fail as a network or a
// host does: what a visitor sees when a file breaks off, is missing, comes late or under another content type. The other
// browser tests run the app from Vite's dev server, which has neither the build's index.html (vite.config.ts firstPaint)
// nor its chunks. A machine without Chrome skips it (NUOCAD_CHROME names one).

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { appFile, APP_ORIGIN, contentType } from "../src/electron/appFiles.js";
import { findChrome, launchChrome, type Chrome, type Page } from "./browser/chrome.js";

const CHROME = findChrome();
const KERNEL = /\/nuocad-kernel-[\w-]+\.wasm$/;
const APP = /\/assets\/main-[\w-]+\.js$/;

/** What the page shows once it settled: the app running with solids, or why not. */
const SETTLED = `(async () => {
  for (let i = 0; i < 900; i++) {
    const text = (s) => document.querySelector(s)?.textContent ?? null;
    const failed = text(".startup.error") ?? (text("#frame [role=status]")?.startsWith("Loading") === false ? text("#frame [role=status]") : null);
    if (failed) return failed;
    if (document.querySelector(".viewport") && !document.querySelector(".startup, .kernel-loading")) return "runs";
    await new Promise((r) => setTimeout(r, 100));
  }
  return "still loading: " + document.body.innerText.slice(0, 300);
})()`;

describe.skipIf(!CHROME)("the built app starting", () => {
  let out = "", origin = "";
  let server: http.Server, chrome: Chrome, page: Page | null = null;
  /** Answers a request in the server's place when it returns true. */
  let fault: (url: string, file: string, res: http.ServerResponse) => boolean = () => false;
  /** The files asked for since the test began. */
  let asked: string[] = [];

  beforeAll(async () => {
    out = mkdtempSync(path.join(tmpdir(), "nuocad-start-"));
    await build({ configFile: "vite.config.ts", logLevel: "error", build: { outDir: out, emptyOutDir: true } });
    server = http.createServer((req, res) => {
      const url = req.url!.split("?")[0]!;
      const file = appFile(out, APP_ORIGIN + url);
      asked.push(url);
      if (!file || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
      if (!fault(url, file, res)) res.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store" }).end(readFileSync(file));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    chrome = await launchChrome(CHROME!);
  }, 300_000);

  afterEach(async () => {
    fault = () => false;
    asked = [];
    await page?.close();
    page = null;
  });

  afterAll(async () => {
    await chrome?.close();
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    rmSync(out, { recursive: true, force: true });
  });

  const settled = async (query = ""): Promise<string> => {
    page = await chrome.open(origin + query);
    return page.evaluate<string>(SETTLED, 95_000);
  };

  it("draws its frame from index.html alone and asks for the app's files with it", () => {
    const html = readFileSync(path.join(out, "index.html"), "utf8");
    const boot = /<script type="module" async[^>]*src="[^"]*(\/assets\/[\w-]+\.js)"/.exec(html)?.[1];
    expect(boot).toBeTruthy();
    expect(html).not.toMatch(/<link rel="stylesheet"/); // one would hold back the first paint
    const preloaded = [...html.matchAll(/<link rel="(modulepreload|preload)"[^>]*href="[^"]*(\/assets\/[^"]+)"/g)].map((m) => m[2]!);
    expect(preloaded.some((f) => APP.test(f)), preloaded.join(" ")).toBe(true);
    expect(preloaded.some((f) => f.endsWith(".css")), preloaded.join(" ")).toBe(true);
    for (const f of preloaded) expect(existsSync(path.join(out, f)), f).toBe(true);
    expect(html).toContain("Loading NuoCAD…");
  });

  it("runs on the kernel before NuoCAD's own where the address asks for it", async () => {
    expect(await settled("?kernel=replicad")).toBe("runs");
    expect(asked.some((u) => /\/replicad_single-[\w-]+\.wasm$/.test(u)), asked.join(" ")).toBe(true);
    expect(asked.filter((u) => KERNEL.test(u))).toEqual([]);
    expect(page!.errors).toEqual([]);
  }, 120_000);

  it("runs, and asks for the kernel once", async () => {
    expect(await settled()).toBe("runs");
    expect(asked.filter((u) => KERNEL.test(u))).toHaveLength(1);
    expect(page!.errors).toEqual([]);
  }, 120_000);

  // The simulated page of tests/ui-design-links.test.ts has no layout: only here does a style that loses to another show.
  it("fills the window with the 3D view for a link with ui=none, and brings the app back", async () => {
    page = await chrome.open(`${origin}#demo=ribs&mode=view&ui=none`);
    const until = (what: string) => page!.evaluate<boolean>(`(async () => { for (let i = 0; i < 600; i++) { if (${what}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`, 65_000);
    const drawn = `[".appbar", ".toolbar", ".browser", ".cmdline", ".timeline", ".navbar"].filter((s) => document.querySelector(s)?.getClientRects().length)`;
    expect(await until(`document.querySelector(".bare-button")`)).toBe(true);
    expect(await page.evaluate(drawn)).toEqual([]);
    expect(await page.evaluate(`(({ width, height }) => [width === innerWidth, height === innerHeight])(document.querySelector(".viewport").getBoundingClientRect())`)).toEqual([true, true]);
    await page.evaluate(`document.querySelector(".bare-button").click()`);
    expect(await until(`${drawn}.length === 6`)).toBe(true);
    expect(page.errors).toEqual([]);
  }, 150_000);

  // The worker loads the converter (src/solidcraftImport/) only when a solidcraft file is opened: only a build shows that its
  // file is there and that the worker can load it.
  it("opens a solidcraft design with File > Open, and shows what was left out", async () => {
    expect(await settled()).toBe("runs");
    expect(page!.errors).toEqual([]);
    const design = JSON.stringify({ format: "solidcraft/102", name: "made", params: [], features: [
      { id: 1, type: "box", name: "Box1", corner: [0, 0, 0], length: "30", width: "20", height: "10", operation: "new_body", body_names: ["Plate"], suppressed: false },
      { id: 2, type: "cone", name: "Tip", body_names: ["Tip"], operation: "new_body" },
    ] });
    const shown = await page!.evaluate<string>(`(async () => {
      const until = async (f) => { for (let i = 0; i < 300; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 100)); } throw new Error("waited in vain for " + f); };
      const button = (text) => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.startsWith(text));
      // The file picker's stand-in: the input gets the file as if the person had picked it.
      delete window.showOpenFilePicker;
      HTMLInputElement.prototype.click = function () {
        const d = new DataTransfer();
        d.items.add(new File([${JSON.stringify(design)}], "made.sc"));
        this.files = d.files;
        this.dispatchEvent(new Event("change"));
      };
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "o", code: "KeyO", ctrlKey: true, bubbles: true, cancelable: true }));
      (await until(() => button("Local File"))).click();
      (await until(() => button("Choose File"))).click();
      return (await until(() => document.querySelector('[aria-label="Opened from solidcraft"]'))).textContent;
    })()`, 100_000);
    expect(shown).toContain("1 of the 2 features of made.sc");
    expect(shown).toContain("Tip cone: NuoCAD has no cone yet");
    expect(await page!.evaluate<string>(`document.querySelector(".browser").textContent`)).toContain("Plate");
    expect(page!.errors).toEqual([]);
  }, 150_000);

  it("runs when the download of the kernel breaks off once", async () => {
    let broken = 0;
    fault = (url, file, res) => {
      if (!KERNEL.test(url) || broken++ > 0) return false;
      const bytes = readFileSync(file);
      res.writeHead(200, { "content-type": "application/wasm", "content-length": bytes.length });
      res.write(bytes.subarray(0, bytes.length >> 2), () => res.destroy());
      return true;
    };
    expect(await settled()).toBe("runs");
    expect(broken).toBe(2);
  }, 120_000);

  it.each(["application/wasm; charset=utf-8", "application/octet-stream"])("runs when the host sends the kernel as %s", async (type) => {
    fault = (url, file, res) => {
      if (!KERNEL.test(url)) return false;
      res.writeHead(200, { "content-type": type }).end(readFileSync(file));
      return true;
    };
    expect(await settled()).toBe("runs");
    expect(asked.filter((u) => KERNEL.test(u))).toHaveLength(1);
  }, 120_000);

  it("says why when the kernel is not there", async () => {
    fault = (url, _file, res) => KERNEL.test(url) && !!res.writeHead(404).end();
    expect(await settled()).toMatch(/^the CAD runtime did not start: .*nuocad-kernel.*HTTP 404/);
  }, 120_000);

  it("says so in the page's frame when the app's own code did not load, light for who chose Light", async () => {
    fault = (url, _file, res) => APP.test(url) && !!res.writeHead(404).end();
    const frame = `document.getElementById("frame").className`;
    expect(await settled()).toBe("NuoCAD did not load. Check your connection and reload the page.");
    expect(await page!.evaluate(frame)).toBe("");
    await page!.evaluate(`localStorage.setItem("nuocad.prefs", JSON.stringify({ preferences: { theme: "light" } }))`);
    await page!.close();
    try {
      await settled();
      expect(await page!.evaluate(frame)).toBe("light");
    } finally {
      await page!.evaluate(`localStorage.clear()`);
    }
  }, 120_000);

  // From the browser's cache the app's code can be there before the page's body is: it has nothing to render into yet.
  it("runs when its code is there before the page's body", async () => {
    fault = (url, file, res) => {
      if (url !== "/") return false;
      const html = readFileSync(file, "utf8");
      const body = html.indexOf("<body>");
      res.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store" });
      res.write(html.slice(0, body));
      const rest = () => (asked.some((u) => KERNEL.test(u)) && asked.some((u) => APP.test(u)) ? setTimeout(() => res.end(html.slice(body)), 1_500) : setTimeout(rest, 50));
      rest();
      return true;
    };
    expect(await settled()).toBe("runs");
    expect(page!.errors).toEqual([]);
  }, 120_000);
});
