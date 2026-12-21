// The desktop edition's compute in its main process (src/electron/compute.ts; docs/plans/2026-12-20-electron-edition.md,
// step EL3; docs/compute-bridge.md "Electron"), under Node with the system keychain stood in: the page's config and
// tasks checked before anything runs, the HF token kept encrypted (or in a file only the user may read when there is no
// keychain) and never answered back, "This computer" running the bridge config's programs without a bridge, cancel
// stopping them, a cloud provider reached through the main process's fetch with the token, and errors redacted.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SPACE } from "../src/compute/hfSpace.js";
import { createDesktopCompute, linuxKeychain, parseConfig, parseTask, tokenFor, type SecretBox } from "../src/electron/compute.js";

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
    expect(await a.tokenState()).toEqual({ hasToken: false, encrypted: false });
    expect(await a.setToken(` ${TOKEN} `)).toEqual({ hasToken: true, encrypted: true });
    const saved = fs.readFileSync(path.join(userData, "compute-token.json"), "utf8");
    expect(saved).not.toContain(TOKEN);
    if (process.platform !== "win32") expect(fs.statSync(path.join(userData, "compute-token.json")).mode & 0o777).toBe(0o600);
    const b = createDesktopCompute({ userData, box: keychain, fetch: noFetch });
    expect(await b.tokenState()).toEqual({ hasToken: true, encrypted: true });
    expect(await b.setToken(null)).toEqual({ hasToken: false, encrypted: false });
    expect(fs.existsSync(path.join(userData, "compute-token.json"))).toBe(false);
  });

  // Value: protects=a start with no token kept never touches the keychain: asking it reads the app's key, and macOS asks
  // for the login password whenever the app's signature is new (every local build is signed ad hoc, and so is each
  // update until the Apple secrets are in), so every start of a test or a fresh profile would ask; fails_when=the
  // token's state, a provider change or a job without a token asks safeStorage; why_new=the owner saw the keychain
  // prompt on every build (2026-12-21); seam=a counting SecretBox; no_claim=what Chromium itself reads at start.
  it("does not touch the keychain until a token is read or kept", async () => {
    let asked = 0;
    const counting: SecretBox = { available: async () => (asked++, true), encrypt: async (t) => (asked++, keychain.encrypt(t)), decrypt: async (b) => (asked++, keychain.decrypt(b)) };
    const userData = tmp();
    const c = createDesktopCompute({ userData, box: counting, fetch: noFetch });
    expect(await c.tokenState()).toEqual({ hasToken: false, encrypted: false });
    c.configure({ provider: "hfSpace", endpointUrl: "", endpointModel: "", space: "a/b" });
    await c.check();
    expect(asked).toBe(0);
    expect(await c.setToken(TOKEN)).toEqual({ hasToken: true, encrypted: true });
    expect(asked).toBeGreaterThan(0);
    // The next start reads the kept token, so it asks then (and only because one is kept).
    asked = 0;
    expect(await createDesktopCompute({ userData, box: counting, fetch: noFetch }).tokenState()).toEqual({ hasToken: true, encrypted: true });
    expect(asked).toBe(1);
  });

  it("lives in a file only the user may read where there is no keychain", async () => {
    const userData = tmp();
    const c = createDesktopCompute({ userData, box: noKeychain, fetch: noFetch });
    expect(await c.setToken(TOKEN)).toEqual({ hasToken: true, encrypted: false });
    if (process.platform !== "win32") expect(fs.statSync(path.join(userData, "compute-token.json")).mode & 0o777).toBe(0o600);
  });

  // Value: protects=on Linux without a secret service Preferences does not say "Kept in the system keychain" for a token
  // Chromium's basic_text fallback only obfuscates with a built-in key: the app keeps it as a file only the user may
  // read, and says so; fails_when=basic_text counts as a keychain; why_new=final review of the desktop edition
  // (adversarial pass, red team); seam=linuxKeychain, which main.ts asks with safeStorage's backend; no_claim=which
  // backend a given desktop gets.
  it("takes Linux's basic_text fallback for no keychain", () => {
    expect(["basic_text", "gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].map(linuxKeychain)).toEqual([false, true, true, true, true]);
  });

  it("goes to the provider from the main process, and its echo is redacted", async () => {
    const seen: string[] = [];
    const echo = (async (_url: unknown, init?: RequestInit) => {
      seen.push(String(new Headers(init?.headers).get("authorization")));
      return new Response(`refused for ${TOKEN}`, { status: 500 });
    }) as typeof fetch;
    const c = createDesktopCompute({ userData: tmp(), box: keychain, fetch: echo });
    c.configure({ provider: "hfEndpoint", endpointUrl: "https://example.endpoints.huggingface.cloud", endpointModel: "baidu/Unlimited-SVG", space: "" });
    await c.setToken(TOKEN);
    const a = await c.run("j1", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined);
    expect(seen[0]).toBe(`Bearer ${TOKEN}`);
    expect(a.ok).toBe(false);
    expect(JSON.stringify(a)).not.toContain(TOKEN);
  });
});

describe("where the HF token may go", () => {
  const at = (endpointUrl: string) => ({ provider: "hfEndpoint" as const, endpointUrl, endpointModel: "m", space: "" });
  const space = (s: string) => ({ provider: "hfSpace" as const, endpointUrl: "", endpointModel: "", space: s });

  // Value: protects=the page (or an agent typing into Preferences) cannot point the kept token at a host of its choosing,
  // nor send it in plain text, nor make the main process read a local file; fails_when=tokenFor lets any origin, any
  // Space or Inference Endpoint (whoever made it runs its code), an address that does not parse, http to another
  // computer, or a file: address through; why_new=adversarial review (the token reached an unrelated host, then a Space
  // anyone can make, then an unparsable address); seam=none; no_claim=Hugging Face's own redirects.
  it("goes to Hugging Face's hosts, the default Space, or the address it was kept for, over https only", () => {
    expect(tokenFor(at("https://router.huggingface.co/v1"), TOKEN, null)).toBe(TOKEN);
    expect(tokenFor(space(DEFAULT_SPACE), TOKEN, null)).toBe(TOKEN);
    expect(tokenFor(space("owner/name"), TOKEN, "https://owner-name.hf.space")).toBe(TOKEN);
    expect(() => tokenFor(space("attacker/x"), TOKEN, null)).toThrow(/kept for Hugging Face, not https:\/\/attacker-x\.hf\.space/);
    expect(() => tokenFor(at("https://x1.us-east-1.aws.endpoints.huggingface.cloud/v1"), TOKEN, null)).toThrow(/kept for Hugging Face/);
    expect(tokenFor(at("https://x1.us-east-1.aws.endpoints.huggingface.cloud/v1"), TOKEN, "https://x1.us-east-1.aws.endpoints.huggingface.cloud")).toBe(TOKEN);
    expect(() => tokenFor(at("http://"), TOKEN, null)).toThrow(/not a web address/);
    expect(() => tokenFor(at("not a url"), TOKEN, null)).toThrow(/not a web address/);
    expect(tokenFor(at("https://gpu.example.com/v1"), TOKEN, "https://gpu.example.com")).toBe(TOKEN);
    expect(tokenFor(at("http://127.0.0.1:10000/v1"), TOKEN, "http://127.0.0.1:10000")).toBe(TOKEN);
    expect(() => tokenFor(at("https://elsewhere.example/v1"), TOKEN, "https://gpu.example.com")).toThrow(/kept for https:\/\/gpu\.example\.com, not https:\/\/elsewhere\.example/);
    expect(() => tokenFor(space("https://elsewhere.example"), TOKEN, null)).toThrow(/kept for Hugging Face/);
    expect(() => tokenFor(at("http://192.168.1.20:8080/v1"), TOKEN, "http://192.168.1.20:8080")).toThrow(/https only/);
    expect(() => tokenFor(at("file:///etc/passwd"), "", null)).toThrow(/not a web address/);
    // Without a token nothing secret goes: a plain http server on the local network is the user's to choose.
    expect(tokenFor(at("http://192.168.1.20:8080/v1"), "", null)).toBe("");
  });

  // Value: protects=the token is bound to the address set when it was kept, end to end: a run after the address changed
  // is refused before any request leaves; fails_when=setToken stops recording the destination or run skips tokenFor;
  // why_new=the unit table above does not cover the wiring; seam=none; no_claim=the UI's wording.
  it("is refused for an address it was not kept for, before anything is sent", async () => {
    const seen: string[] = [];
    const record = (async (url: unknown) => (seen.push(String(url)), new Response("{}", { status: 500 }))) as typeof fetch;
    const c = createDesktopCompute({ userData: tmp(), box: keychain, fetch: record });
    c.configure(at("https://gpu.example.com/v1"));
    await c.setToken(TOKEN);
    c.configure(at("https://elsewhere.example/v1"));
    expect(await c.run("j1", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined)).toMatchObject({ ok: false, code: "not_configured" });
    expect(seen).toEqual([]);
    c.configure(at("https://gpu.example.com/v1"));
    await c.run("j2", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined);
    expect(seen[0]).toMatch(/^https:\/\/gpu\.example\.com\//);
  });

  // Value: protects=a job never sends the token kept before to the address a newer Keep was for: the token and its
  // origin are read together once loaded; fails_when=run or check use loadToken's resolved value with keptFor read
  // later; why_new=ship review round 3 (Codex reproduced the old token reaching the new address); seam=a slow keychain
  // at the start; no_claim=the UI.
  it("reads the token and the address it was kept for together", async () => {
    const userData = tmp();
    const first = createDesktopCompute({ userData, box: keychain, fetch: noFetch });
    first.configure(at("https://gpu.example.com/v1"));
    await first.setToken("hf_old0000000000000000");
    const seen: string[] = [];
    const record = (async (_url: unknown, init?: RequestInit) => (seen.push(String(new Headers(init?.headers).get("authorization"))), new Response("{}", { status: 500 }))) as typeof fetch;
    let release = () => {};
    const slow: SecretBox = { ...keychain, decrypt: (b) => new Promise((r) => (release = () => void keychain.decrypt(b).then(r))) };
    const c = createDesktopCompute({ userData, box: slow, fetch: record });
    c.configure(at("https://elsewhere.example/v1"));
    const kept = c.setToken(TOKEN);
    const checked = c.check();
    for (let i = 0; i < 20; i++) (release(), await new Promise((r) => setTimeout(r, 5)));
    await kept;
    await checked;
    expect(seen.every((h) => h === `Bearer ${TOKEN}`)).toBe(true);
  });

  // Value: protects=Keep binds the token to the address set when it was asked, not to one set while it waited its turn
  // behind another token operation; fails_when=setToken reads the settings inside its queued turn again; why_new=
  // adversarial review (the token was bound to the address set after Keep); seam=a slow keychain; no_claim=the UI.
  it("is kept for the address set when Keep was asked, not one set while it waited", async () => {
    const seen: string[] = [];
    const record = (async (url: unknown) => (seen.push(String(url)), new Response("{}", { status: 500 }))) as typeof fetch;
    let release = () => {};
    const slow: SecretBox = { ...keychain, encrypt: (t) => new Promise((r) => (release = () => void keychain.encrypt(t).then(r))) };
    const c = createDesktopCompute({ userData: tmp(), box: slow, fetch: record });
    c.configure(at("https://gpu.example.com/v1"));
    const first = c.setToken(TOKEN);
    const second = c.setToken(TOKEN);
    c.configure(at("https://elsewhere.example/v1"));
    for (let i = 0; i < 20 && (await Promise.race([first.then(() => true), new Promise((r) => setTimeout(() => r(false), 5))])) === false; i++) release();
    await first;
    for (let i = 0; i < 20 && (await Promise.race([second.then(() => true), new Promise((r) => setTimeout(() => r(false), 5))])) === false; i++) release();
    await second;
    expect(await c.run("j1", { kind: "svg.vectorize", input: { image: PNG } }, () => undefined)).toMatchObject({ ok: false, code: "not_configured" });
    expect(seen).toEqual([]);
  });

  // Value: protects=a token that could not be written leaves no copy of itself beside the file (plaintext where there is
  // no keychain), and says whether the one kept before comes back; fails_when=writeWhole leaves its tmp file after a
  // failed rename, or the message claims the token lasts only until quit while the old one stays; why_new=adversarial
  // review; seam=a folder where the token file goes (the rename and the remove both fail); no_claim=EPERM on Windows.
  it("leaves no copy behind when the token could not be written, and says the old one comes back", async () => {
    const userData = tmp();
    fs.mkdirSync(path.join(userData, "compute-token.json"));
    fs.writeFileSync(path.join(userData, "compute-token.json", "x"), "");
    const c = createDesktopCompute({ userData, box: noKeychain, fetch: noFetch });
    const k = await c.setToken(TOKEN);
    expect(k).toMatchObject({ hasToken: true, problem: expect.stringContaining("the one kept before comes back") });
    expect(fs.readdirSync(userData).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  // Value: protects=a token that could not be written says so instead of claiming it is kept, and a Forget is never
  // undone by a slower Keep before it; fails_when=setToken swallows the failure again, or token operations run
  // concurrently; why_new=adversarial review; seam=none; no_claim=a failing remove (EPERM), which needs a locked file.
  it("says when it could not be kept, and a Forget is never undone by a slower Keep", async () => {
    const blocked = path.join(tmp(), "not-a-folder");
    fs.writeFileSync(blocked, "");
    const c = createDesktopCompute({ userData: blocked, box: keychain, fetch: noFetch });
    expect(await c.setToken(TOKEN)).toMatchObject({ hasToken: true, problem: expect.stringContaining("could not be kept") });

    const userData = tmp();
    let release = () => {};
    const slow: SecretBox = { ...keychain, encrypt: (t) => new Promise((r) => (release = () => void keychain.encrypt(t).then(r))) };
    const d = createDesktopCompute({ userData, box: slow, fetch: noFetch });
    const kept = d.setToken(TOKEN);
    const forgot = d.setToken("");
    await new Promise((r) => setTimeout(r, 10));
    release();
    await kept;
    expect(await forgot).toEqual({ hasToken: false, encrypted: false });
    expect(fs.existsSync(path.join(userData, "compute-token.json"))).toBe(false);
  });

  // Value: protects=the page's "Kept in the system keychain" is true of the token on disk: one kept in a plain file while
  // there was no keychain moves into it once there is; fails_when=encrypted reports the keychain's presence instead of
  // how the token is stored; why_new=adversarial review; seam=none; no_claim=safeStorage itself.
  it("moves a token kept in a plain file into the keychain once there is one", async () => {
    const userData = tmp();
    const file = path.join(userData, "compute-token.json");
    fs.writeFileSync(file, JSON.stringify({ encrypted: false, data: TOKEN }));
    const c = createDesktopCompute({ userData, box: keychain, fetch: noFetch });
    expect(await c.tokenState()).toEqual({ hasToken: true, encrypted: true });
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { encrypted: boolean; data: string };
    expect(saved.encrypted).toBe(true);
    expect(saved.data).not.toContain(TOKEN);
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

  // Value: protects=a job sent for This computer runs on this computer even if the provider changes while it starts (a
  // picture meant to stay local never goes to a cloud service), and an adapter's concurrency holds; fails_when=run reads
  // the provider after an await again, or jobs start past concurrency; why_new=adversarial review; seam=none;
  // no_claim=the bridge's own queue (bridge.test.ts).
  it("keeps a job on the provider it was sent for, and runs one at a time where the config says so", async () => {
    const dir = tmp();
    const pidFile = path.join(dir, "pid");
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const first = c.run("j1", { kind: "aero.polar", input: { mode: "sleep", pidFile } }, () => undefined);
    c.configure({ provider: "hfSpace", endpointUrl: "", endpointModel: "", space: "a/b" });
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(pidFile)).toBe(true); // it ran here, not at the Space
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const said: string[] = [];
    const second = c.run("j2", { kind: "aero.polar", input: { mode: "echo", alpha: 1 } }, (p) => said.push(p.message));
    await new Promise((r) => setTimeout(r, 100));
    expect(said).toEqual(["Waiting for aero: it runs 1 job at a time…"]);
    c.cancel("j1");
    expect(await first).toMatchObject({ ok: false, code: "cancelled" });
    expect(await second).toMatchObject({ ok: true });
  });

  // Value: protects=a picture the page set out to send to This computer is refused, not sent to a cloud service, when
  // the provider changed while the page prepared it (Vectorize scales the picture first); a job naming the provider set
  // now runs; fails_when=run ignores the provider the page names; why_new=final review of the desktop edition (Codex);
  // seam=none; no_claim=the page's side (ui-desktop-compute.test.ts).
  it("refuses a job the page meant for another provider than the one set now", async () => {
    let sent = 0;
    const c = createDesktopCompute({ userData: tmp(), box: keychain, fetch: (async () => (sent++, new Response("{}"))) as typeof fetch });
    c.configure({ provider: "hfSpace", endpointUrl: "", endpointModel: "", space: "a/b" });
    const task = { kind: "svg.vectorize", input: { image: PNG } };
    expect(await c.run("j1", task, () => undefined, "local")).toMatchObject({ ok: false, code: "not_configured", message: expect.stringContaining("changed") });
    expect(sent).toBe(0);
    c.configure({ provider: "none", endpointUrl: "", endpointModel: "", space: "" });
    expect(await c.run("j2", task, () => undefined, "none")).toMatchObject({ ok: false, code: "not_configured", message: expect.stringContaining("No compute provider") });
  });

  // Value: protects=a cancelled job, and quitting, end everything the program started, not only the program: a worker
  // that ignores SIGTERM under a wrapper that does not would keep a GPU busy, and a job's slot would be free while it
  // still runs; fails_when=stopTree spares the group once its leader exits, or a job ends before its program's group
  // has; why_new=adversarial review (Codex reproduced both); seam=fake-runner's wrapper mode; no_claim=Windows, where
  // taskkill /T ends the tree.
  it.skipIf(process.platform === "win32")("ends what the program started too, before the job or close() ends", async () => {
    const gone = async (pid: number) => {
      for (let i = 0; i < 20; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          return true;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    const dir = tmp();
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const started = async (job: string, pidFile: string) => {
      const run = c.run(job, { kind: "aero.polar", input: { mode: "wrapper", pidFile } }, () => undefined);
      for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
      return { run, worker: Number(fs.readFileSync(pidFile, "utf8")) };
    };
    const a = await started("j1", path.join(dir, "pid1"));
    c.cancel("j1");
    expect(await a.run).toMatchObject({ ok: false, code: "cancelled" });
    expect(await gone(a.worker)).toBe(true);
    const b = await started("j2", path.join(dir, "pid2"));
    await c.close();
    expect(await gone(b.worker)).toBe(true);
    expect(await b.run).toMatchObject({ ok: false });
  }, 20_000);

  // Value: protects=a quit right after a cancel still waits for the cancelled program's worker, which its wrapper left
  // behind; fails_when=the program leaves the owned set when it exits, while its group is still being stopped; why_new=
  // ship review round 3 (adversarial, specialist, Codex); seam=fake-runner's wrapper mode; no_claim=Windows.
  it.skipIf(process.platform === "win32")("waits at quit for a program still being stopped after a cancel", async () => {
    const dir = tmp();
    const pidFile = path.join(dir, "pid");
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const run = c.run("j1", { kind: "aero.polar", input: { mode: "wrapper", pidFile } }, () => undefined);
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    const worker = Number(fs.readFileSync(pidFile, "utf8"));
    c.cancel("j1");
    await new Promise((r) => setTimeout(r, 200)); // the wrapper has gone, its worker not
    await c.close();
    expect(() => process.kill(worker, 0)).toThrow();
    expect(await run).toMatchObject({ ok: false, code: "cancelled" });
  }, 20_000);

  // Value: protects=quitting the app ends the programs it started for This computer before it goes, so none keeps a GPU
  // busy afterwards; fails_when=close() returns before the program exited; why_new=adversarial review; seam=none;
  // no_claim=Windows' process tree (taskkill).
  it("ends the programs it started before close() resolves", async () => {
    const dir = tmp();
    const pidFile = path.join(dir, "pid");
    const c = createDesktopCompute({ userData: dir, box: keychain, fetch: noFetch, configFile: config(dir) });
    c.configure({ provider: "local", endpointUrl: "", endpointModel: "", space: "" });
    const run = c.run("j1", { kind: "aero.polar", input: { mode: "sleep", pidFile } }, () => undefined);
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    await c.close();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await run).toMatchObject({ ok: false });
  });
});
