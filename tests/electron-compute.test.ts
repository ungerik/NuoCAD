// The desktop edition's compute in its main process (src/electron/compute.ts; docs/plans/2026-12-20-electron-edition.md,
// step EL3; docs/compute-bridge.md "Electron"), under Node with the system keychain stood in: the page's config and
// tasks checked before anything runs, the HF token kept encrypted (or in a file only the user may read when there is no
// keychain) and never answered back, "This computer" running the bridge config's programs without a bridge, cancel
// stopping them, a cloud provider reached through the main process's fetch with the token, and errors redacted.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDesktopCompute, parseConfig, parseTask, type SecretBox } from "../src/electron/compute.js";

const RUNNER = path.resolve(__dirname, "fixtures/bridge/fake-runner.mjs");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const TOKEN = ["hf", "desktopTokenFor1234567890"].join("_");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-desktop-compute-"));
  dirs.push(d);
  return d;
}

/** A stand-in for safeStorage: reversible, and never the plain text. */
const keychain: SecretBox = {
  available: async () => true,
  encrypt: async (t) => Buffer.from(`enc:${[...t].reverse().join("")}`),
  decrypt: async (b) => [...b.toString().slice(4)].reverse().join(""),
};
const noKeychain: SecretBox = { available: async () => false, encrypt: async () => Buffer.alloc(0), decrypt: async () => "" };
const noFetch = (async () => {
  throw new Error("no network in this test");
}) as typeof fetch;

/** A bridge config file running the stand-in program for `aero.*`. */
function config(dir: string): string {
  const file = path.join(dir, "bridge.json");
  fs.writeFileSync(file, JSON.stringify({ adapters: { aero: { type: "subprocess", kinds: ["aero.*"], command: [process.execPath, RUNNER] } } }));
  return file;
}

describe("what the page may send", () => {
  it("takes a provider's fields, and refuses a field of the wrong shape", () => {
    expect(parseConfig({ provider: "hfSpace", endpointUrl: "", endpointModel: "m", space: "a/b" })).toEqual({ provider: "hfSpace", endpointUrl: "", endpointModel: "m", space: "a/b" });
    for (const v of [null, "local", { provider: "bridge", endpointUrl: "", endpointModel: "", space: "" }, { provider: "local", endpointUrl: 1, endpointModel: "", space: "" }, { provider: "local", endpointUrl: "x".repeat(5000), endpointModel: "", space: "" }]) expect(parseConfig(v)).toBeNull();
  });

  it("takes a picture to vectorize or an aero task, nothing else", () => {
    expect(parseTask({ kind: "svg.vectorize", input: { image: PNG, temperature: 0.1 } })).toEqual({ kind: "svg.vectorize", input: { image: PNG, temperature: 0.1 } });
    expect(parseTask({ kind: "aero.polar", input: { alpha: [0, 5] } })?.kind).toBe("aero.polar");
    for (const v of [
      { kind: "svg.vectorize", input: { image: "base64?" } },
      { kind: "svg.vectorize", input: { image: new Uint8Array(4) } },
      { kind: "svg.vectorize", input: { image: PNG, temperature: "hot" } },
      { kind: "shell.exec", input: {} },
      { kind: "Aero.polar", input: {} },
      { kind: "aero.polar", input: "x" },
      { kind: "aero.polar" },
    ]) expect(parseTask(v), JSON.stringify(v)).toBeNull();
  });
});

describe("the HF token", () => {
  it("is kept encrypted, survives a restart, and is never answered back", async () => {
    const userData = tmp();
    const a = createDesktopCompute({ userData, box: keychain, fetch: noFetch });
    expect(await a.tokenState()).toEqual({ hasToken: false, encrypted: true });
    expect(await a.setToken(` ${TOKEN} `)).toEqual({ hasToken: true, encrypted: true });
    const saved = fs.readFileSync(path.join(userData, "compute-token.json"), "utf8");
    expect(saved).not.toContain(TOKEN);
    if (process.platform !== "win32") expect(fs.statSync(path.join(userData, "compute-token.json")).mode & 0o777).toBe(0o600);
    const b = createDesktopCompute({ userData, box: keychain, fetch: noFetch });
    expect(await b.tokenState()).toEqual({ hasToken: true, encrypted: true });
    expect(await b.setToken(null)).toEqual({ hasToken: false, encrypted: true });
    expect(fs.existsSync(path.join(userData, "compute-token.json"))).toBe(false);
  });

  it("lives in a file only the user may read where there is no keychain", async () => {
    const userData = tmp();
    const c = createDesktopCompute({ userData, box: noKeychain, fetch: noFetch });
    expect(await c.setToken(TOKEN)).toEqual({ hasToken: true, encrypted: false });
    if (process.platform !== "win32") expect(fs.statSync(path.join(userData, "compute-token.json")).mode & 0o777).toBe(0o600);
  });

  it("goes to the provider from the main process, and its echo is redacted", async () => {
    const seen: string[] = [];
    const echo = (async (_url: unknown, init?: RequestInit) => {
      seen.push(String(new Headers(init?.headers).get("authorization")));
      return new Response(`refused for ${TOKEN}`, { status: 500 });
    }) as typeof fetch;
    const c = createDesktopCompute({ userData: tmp(), box: keychain, fetch: echo });
    await c.setToken(TOKEN);
    c.configure({ provider: "hfEndpoint", endpointUrl: "https://example.endpoints.huggingface.cloud", endpointModel: "baidu/Unlimited-SVG", space: "" });
    const a = await c.run("j1", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined);
    expect(seen[0]).toBe(`Bearer ${TOKEN}`);
    expect(a.ok).toBe(false);
    expect(JSON.stringify(a)).not.toContain(TOKEN);
  });
});

describe("This computer", () => {
  it("runs the bridge config's program and passes its progress on, without a bridge", async () => {
    const dir = tmp();
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const progress: string[] = [];
    const a = await c.run("j1", { kind: "aero.polar", input: { mode: "echo", alpha: 5 } }, (p) => progress.push(p.message));
    expect(a).toMatchObject({ ok: true, output: { kind: "aero.polar", input: { mode: "echo", alpha: 5 } } });
    expect(progress).toEqual(["Running on this computer (aero)…", "half way", "nearly"]);
    expect(await c.check()).toMatchObject({ ok: true, output: expect.stringContaining("aero (aero.*)") });
  });

  it("stops the program when the job is cancelled", async () => {
    const dir = tmp();
    const pidFile = path.join(dir, "pid");
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const run = c.run("j2", { kind: "aero.polar", input: { mode: "sleep", pidFile } }, () => undefined);
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    c.cancel("j2");
    expect(await run).toMatchObject({ ok: false, code: "cancelled" });
    // The program is gone (signal 0 throws for a process that does not exist).
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((r) => setTimeout(r, 50));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });

  it("says what is wrong with a config file, and when nothing takes the kind", async () => {
    const dir = tmp();
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{ not json");
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: bad });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    expect(await c.run("j3", { kind: "aero.polar", input: {} }, () => undefined)).toMatchObject({ ok: false, code: "not_configured", message: expect.stringContaining("is not JSON") });
    const d = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    d.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    expect(await d.run("j4", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined)).toMatchObject({ ok: false, code: "unsupported" });
  });

  it("refuses a task of the wrong shape and runs nothing without a provider", async () => {
    const c = createDesktopCompute({ userData: tmp(), box: keychain, fetch: noFetch });
    expect(await c.run("j5", { kind: "shell.exec", input: {} }, () => undefined)).toMatchObject({ ok: false, code: "malformed" });
    expect(await c.run("j6", { kind: "aero.polar", input: {} }, () => undefined)).toMatchObject({ ok: false, code: "not_configured" });
  });
});
