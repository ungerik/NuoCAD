// The module in each runtime NuoCAD runs in: Node (this process), Bun, and a module worker of a browser, where it fetches
// its own file. All give the same answers to the last bit. Needs `bun`, and Chrome (CHROME=<path>) for the worker.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { beforeAll, describe, expect, it } from "vitest";
import type { StartModule } from "../../src/kernel/client/instance.js";
import { exercise } from "./exercise.js";
import { MODULE_FOLDER, STEP_FILE, stepFile } from "./module.js";

const HERE = import.meta.dirname;
const JS = path.join(MODULE_FOLDER, "nuocad-kernel.js");
/** With the address sanitizer one run of every operation takes up to 5 minutes on GitHub's machines, and some of those are half as
 *  fast. */
const LIMIT_S = 600, TEST_MS = 900_000;
const CHROME = process.env.CHROME ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((f) => fs.existsSync(f));

/** The answer a page's worker posts back. */
async function inBrowserWorker(): Promise<string> {
  const bundle = await rolldown({ input: path.join(HERE, "worker.ts"), logLevel: "silent" });
  const { output } = await bundle.generate({ format: "esm" });
  const files: Record<string, [type: string, body: string | Buffer]> = {
    "/": ["text/html", "<!doctype html><script type=module>const w = new Worker('/worker.js', { type: 'module' }); w.onerror = (e) => fetch('/done', { method: 'POST', body: 'failed: ' + e.message });</script>"],
    "/worker.js": ["text/javascript", output[0].code],
    "/nuocad-kernel.js": ["text/javascript", fs.readFileSync(JS)],
    "/nuocad-kernel.wasm": ["application/wasm", fs.readFileSync(path.join(MODULE_FOLDER, "nuocad-kernel.wasm"))],
    "/file.step": ["model/step", fs.readFileSync(STEP_FILE)],
  };
  let done: (text: string) => void;
  const answer = new Promise<string>((ok) => (done = ok));
  const server = http.createServer((req, res) => {
    if (req.url === "/done") {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d)).on("end", () => (res.end(), done(Buffer.concat(parts).toString())));
      return;
    }
    const file = files[req.url ?? ""];
    if (file) res.writeHead(200, { "content-type": file[0] }).end(file[1]);
    else res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-kernel-"));
  const chrome = spawn(CHROME!, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", ...(process.env.CI ? ["--no-sandbox"] : []), `http://127.0.0.1:${(server.address() as AddressInfo).port}/`], { stdio: "ignore" });
  const gone = new Promise<string>((ok) => chrome.once("exit", () => ok("failed: Chrome ended")).once("error", (e) => ok(`failed: ${e.message}`)));
  let limit: NodeJS.Timeout | undefined;
  try {
    // Shorter than the test's own limit, so that Chrome is ended in any case.
    return await Promise.race([answer, gone, new Promise<string>((ok) => (limit = setTimeout(() => ok(`failed: no answer within ${LIMIT_S} s`), LIMIT_S * 1000)))]);
  } finally {
    clearTimeout(limit);
    chrome.kill();
    await gone;
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("the module gives the same answers", { timeout: TEST_MS }, () => {
  let node: string;
  beforeAll(async () => {
    const { default: start } = (await import(/* @vite-ignore */ pathToFileURL(JS).href)) as { default: StartModule };
    node = await exercise(start, stepFile());
    expect(node.length).toBeGreaterThan(10_000);
    expect(node).toMatch(/"said":"fillet: .+"/);
  }, TEST_MS);

  it("under Bun", () => {
    expect(execFileSync("bun", [path.join(HERE, "bun.ts"), JS, STEP_FILE], { encoding: "utf8", maxBuffer: 1e8 })).toBe(node);
  });

  it.skipIf(!CHROME && !process.env.CI)("in a browser's worker", async () => expect(await inBrowserWorker()).toBe(node));
});
