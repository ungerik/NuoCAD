// The bridge's port discovery (docs/plans/2026-12-18-agent-views.md, step V9; src/bridge/portFile.ts): without
// --port the bridge takes its config's port or the next free one of ten, and writes the port it took to
// bridge-current.port beside its state file, removed at exit; --port takes exactly its port; --mcp-setup reads the
// file; and the app finds a bridge that took another port by asking the range for /v1/health.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/bridge/cli.js";
import { defaultSettings } from "../src/bridge/config.js";
import { listenInRange, portFile, readPortFile, removePortFile, writePortFile } from "../src/bridge/portFile.js";
import { createBridge } from "../src/bridge/server.js";
import { findBridge } from "../src/compute/bridgeClient.js";
import { BRIDGE_PORT_RANGE } from "../src/compute/bridgeProtocol.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const closers: (() => unknown)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-port-"));
  closers.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

/** A server holding a loopback port, so a bridge cannot take it. */
async function hold(port = 0, answer?: unknown): Promise<number> {
  const s = http.createServer((_q, r) => (answer === undefined ? r.end() : (r.setHeader("Content-Type", "application/json"), r.end(JSON.stringify(answer)))));
  await new Promise<void>((ok, no) => (s.once("error", no), s.listen(port, "127.0.0.1", () => ok())));
  closers.push(() => new Promise((r) => s.close(() => r(undefined))));
  return (s.address() as AddressInfo).port;
}

/** A port with the next few free, found by holding and letting go. */
async function freeRun(n: number): Promise<number> {
  for (let tries = 0; tries < 50; tries++) {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const p = (s.address() as AddressInfo).port;
    await new Promise((r) => s.close(r));
    if (p + n > 65535) continue;
    const ok = await Promise.all(Array.from({ length: n }, (_, i) => new Promise<boolean>((r) => {
      const t = net.createServer();
      t.once("error", () => r(false));
      t.listen(p + i, "127.0.0.1", () => t.close(() => r(true)));
    })));
    if (ok.every(Boolean)) return p;
  }
  throw new Error("no run of free ports");
}

describe("the port the bridge takes", () => {
  it("is its config's, else the next free one of the range; --port is exact", async () => {
    const first = await freeRun(3);
    await hold(first);
    const b = createBridge({ ...defaultSettings(), stateFile: null }, { version: "test", adapters: [], mcpToken: "x".repeat(40), log: () => undefined });
    closers.push(() => b.close());
    // The next free one: first + 1, unless another process (a parallel test file) took that one meanwhile.
    const took = await listenInRange((p) => b.listen(p), first, false);
    expect(took).toBeGreaterThan(first);
    expect(took).toBeLessThan(first + 10);
    const c = createBridge({ ...defaultSettings(), stateFile: null }, { version: "test", adapters: [], mcpToken: "x".repeat(40), log: () => undefined });
    closers.push(() => c.close());
    await expect(listenInRange((p) => c.listen(p), first, true)).rejects.toMatchObject({ code: "EADDRINUSE", tried: [first, first] });
    // Every port of a range of two taken: the error names the range.
    await expect(listenInRange((p) => c.listen(p), first, false, 2)).rejects.toMatchObject({ code: "EADDRINUSE", tried: [first, first + 1] });
  });

  it("is written beside the state file for the owner alone, and removed only while it is still this bridge's", () => {
    const file = portFile(path.join(temp(), "state", "bridge-tokens.json"))!;
    expect(path.basename(file)).toBe("bridge-current.port");
    expect(readPortFile(file)).toBeNull();
    writePortFile(file, 8766);
    expect(fs.readFileSync(file, "utf8")).toBe("8766\n");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(readPortFile(file)).toBe(8766);
    // Another bridge wrote its own since: this one leaves it.
    expect(removePortFile(file, 8765)).toBe(false);
    expect(removePortFile(file, 8766)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(portFile(null)).toBeNull();
  });

  it("is the one --mcp-setup prints, from the running bridge's file", async () => {
    const dir = temp(), config = path.join(dir, "bridge.json"), state = path.join(dir, "bridge-tokens.json");
    fs.writeFileSync(config, JSON.stringify({ stateFile: state, port: 8765 }));
    writePortFile(portFile(state)!, 8767);
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await main(["--mcp-setup", "--config", config])).toBe(0);
      expect(out.mock.calls.map((c) => String(c[0])).join("")).toContain("http://127.0.0.1:8767/mcp");
      expect(err.mock.calls.map((c) => String(c[0])).join("")).toContain("the running bridge listens on 8767 (its config's 8765 was taken)");
      out.mockClear();
      expect(await main(["--mcp-setup", "--config", config, "--port", "9001"])).toBe(0);
      expect(out.mock.calls.map((c) => String(c[0])).join("")).toContain("http://127.0.0.1:9001/mcp");
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  // Value: protects=the file a running bridge writes and removes at exit, in a real process; fails_when=cli.ts stops
  // writing it, writes a port it did not take, or leaves it behind after SIGTERM; why_new=the tests above call the
  // pieces; seam=none; no_claim=Windows signals.
  it("is written by a running bridge and gone after it stops", async () => {
    if (process.platform === "win32") return;
    const first = await freeRun(3);
    await hold(first);
    const dir = temp(), config = path.join(dir, "bridge.json"), state = path.join(dir, "bridge-tokens.json");
    fs.writeFileSync(config, JSON.stringify({ stateFile: state, port: first, adapters: {} }));
    const child = spawn("bun", ["-e", `const { main } = await import(${JSON.stringify(path.join(ROOT, "src/bridge/cli.ts"))}); const r = await main(["--config", ${JSON.stringify(config)}]); if (r !== null) process.exit(r);`], { stdio: ["ignore", "ignore", "pipe"] });
    closers.push(() => child.kill("SIGKILL"));
    let said = "";
    child.stderr!.on("data", (b: Buffer) => (said += b.toString()));
    const file = portFile(state)!;
    for (let i = 0; i < 200 && readPortFile(file) === null; i++) await new Promise((r) => setTimeout(r, 50));
    // The next free one: first + 1, unless another process (a parallel test file) took that one meanwhile.
    const took = readPortFile(file)!;
    expect(took).toBeGreaterThan(first);
    expect(took).toBeLessThan(first + 10);
    expect(said).toContain(`port ${first} is taken, so this bridge took ${took}`);
    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    await exited;
    expect(fs.existsSync(file)).toBe(false);
  }, 30_000);
});

describe("finding the bridge from the app", () => {
  it("asks the range for /v1/health and answers the first that names nuocad-bridge", async () => {
    // findBridge asks BRIDGE_PORT_RANGE ports from the address it is given (first + 2 below): all of them free, so a
    // bridge of another test file or checkout on one of them cannot answer for this test's.
    const first = await freeRun(BRIDGE_PORT_RANGE + 2);
    await hold(first + 1, { name: "something-else" }); // answers, but is no bridge
    const b = createBridge({ ...defaultSettings(), stateFile: null }, { version: "test", adapters: [], mcpToken: "x".repeat(40), log: () => undefined });
    closers.push(() => b.close());
    await b.listen(first + 2);
    const env = { fetch: globalThis.fetch.bind(globalThis) };
    expect(await findBridge(env, `http://127.0.0.1:${first}`)).toBe(`http://127.0.0.1:${first + 2}`);
    // The address set is not offered back.
    expect(await findBridge(env, `http://127.0.0.1:${first + 2}`)).toBeNull();
    // Nothing on this computer's loopback but no bridge: null.
    await b.close();
    expect(await findBridge(env, `http://127.0.0.1:${first}`)).toBeNull();
  });
});
