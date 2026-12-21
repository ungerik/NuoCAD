// nuocad-bridge (src/bridge/; docs/compute-bridge.md) in-process on an ephemeral loopback port: the Host and Origin
// checks, pairing, the job API against a stand-in OpenAI server and a stand-in subprocess
// (tests/fixtures/bridge/fake-runner.mjs), cancel and close killing the programs the bridge started (and only those),
// the caps, the queue, the result TTL, the config file and the command line. The app's own client
// (compute/bridgeClient.ts) drives the jobs, as Preferences › Compute and the Vectorize window do.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, parseArgs } from "../src/bridge/cli.js";
import { openAiChatAdapter, stopTree, vectorizeInput, watchGroup } from "../src/bridge/adapters.js";
import { defaultSettings, parseSettings, takesKind, type AdapterConfig, type BridgeSettings, type OpenAiChatAdapterConfig } from "../src/bridge/config.js";
import { Pairing } from "../src/bridge/pairing.js";
import { createBridge, type Bridge } from "../src/bridge/server.js";
import { bridgeHealth, pairBridge, runOnBridge } from "../src/compute/bridgeClient.js";
import { ComputeError } from "../src/compute/errors.js";
import { createComputeHost } from "../src/compute/host.js";
import { UNLIMITED_SVG_MAX_TOKENS, type ComputeEnv, type Progress } from "../src/compute/types.js";

const RUNNER = path.resolve(__dirname, "fixtures/bridge/fake-runner.mjs");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path d="M160 160H864V864H160Z"/></svg>';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const env: ComputeEnv = { fetch: globalThis.fetch.bind(globalThis) };

const runner = (over: Partial<AdapterConfig> = {}): AdapterConfig => ({ type: "subprocess", kinds: ["aero.*"], command: [process.execPath, RUNNER], cwd: null, env: {}, timeoutSeconds: 30, maxOutputBytes: 1 << 20, concurrency: 1, ...over }) as AdapterConfig;

interface Running {
  readonly bridge: Bridge;
  readonly port: number;
  readonly url: string;
  /** The pairing codes the bridge printed, as printed (XXXX-XXXX). */
  readonly codes: string[];
  readonly lines: string[];
}

const open: Bridge[] = [];
const servers: http.Server[] = [];
const strays: ChildProcess[] = [];
const temps: string[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((b) => b.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => (s.closeAllConnections(), s.close(r)))));
  for (const c of strays.splice(0)) c.kill("SIGKILL");
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

function temp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-bridge-test-"));
  temps.push(d);
  return d;
}

async function start(over: Partial<BridgeSettings> = {}, now?: () => number): Promise<Running> {
  const settings: BridgeSettings = { ...defaultSettings(), stateFile: null, adapters: { aero: runner() }, ...over };
  const lines: string[] = [], codes: string[] = [];
  const bridge = createBridge(settings, {
    version: "test",
    ...(now ? { now } : {}),
    log: (l) => {
      lines.push(l);
      const m = /Pairing code: (\w{4}-\w{4})/.exec(l);
      if (m) codes.push(m[1]!);
    },
  });
  open.push(bridge);
  const port = await bridge.listen(0);
  return { bridge, port, url: `http://127.0.0.1:${port}`, codes, lines };
}

/** A paired bridge and its token. */
async function paired(over: Partial<BridgeSettings> = {}): Promise<Running & { token: string }> {
  const b = await start(over);
  b.bridge.pairing.code();
  return { ...b, token: await pairBridge(env, b.url, b.codes.at(-1)!) };
}

interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly text: string;
  readonly json: any;
}

/** A raw request, so the Host header can be anything a browser or a rebinding page would send. */
function call(port: number, pathname: string, o: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method: o.method ?? "GET", headers: o.headers }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => {
        const text = Buffer.concat(parts).toString("utf8");
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          // an event stream, or nothing
        }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

const authed = (token: string, more: Record<string, string> = {}) => ({ Authorization: `Bearer ${token}`, ...more });

async function failure(p: Promise<unknown>): Promise<ComputeError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ComputeError) return e;
    throw e;
  }
  throw new Error("it did not fail");
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(what: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The pid the sleeping runner wrote to `file`, once it has. */
async function pidIn(file: string): Promise<number> {
  await until(() => fs.existsSync(file) && fs.readFileSync(file, "utf8").length > 0);
  return Number(fs.readFileSync(file, "utf8"));
}

/** The place a queued job's event stream reports first (the stream is left open while the job waits, so it is read
 *  only until that event). */
function queuedPlace(port: number, token: string, id: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: `/v1/jobs/${id}/events`, headers: authed(token) }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => {
        text += c.toString("utf8");
        const m = /"status":"queued","position":(\d+)/.exec(text);
        if (m) {
          req.destroy();
          resolve(Number(m[1]));
        }
      });
      res.on("end", () => reject(new Error(`no queued place in ${text}`)));
    });
    req.on("error", (e) => (req.destroyed ? undefined : reject(e)));
    req.end();
  });
}

/** An OpenAI-compatible server streaming `SVG`, keeping what it was sent. */
async function fakeOpenAi(): Promise<{ base: string; seen: { headers: http.IncomingHttpHeaders; body: any }[] }> {
  const seen: { headers: http.IncomingHttpHeaders; body: any }[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "Unlimited-SVG" }] }));
      }
      seen.push({ headers: req.headers, body: JSON.parse(Buffer.concat(parts).toString("utf8")) });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const piece of SVG.match(/.{1,20}/g)!) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

describe("who may call", () => {
  // Value: protects=the bridge answers only its own loopback name and the app's origins: a page elsewhere (or a DNS
  // rebinding name pointing at 127.0.0.1) is refused before anything runs; the preflight grants Private Network
  // Access; the terminal names a refused origin or Host (the page sees only a CORS failure) and says what to change;
  // fails_when=a Host or Origin check is dropped or reordered, the listener binds beyond loopback, or a refusal is
  // silent; why_new=new, the log line from code review 2026-12-14; seam=createBridge's request checks.
  it("refuses another Host and another Origin, and answers the app's preflight", async () => {
    const { bridge, port, lines } = await start();
    expect((await call(port, "/v1/health")).json).toEqual({ ok: true, name: "nuocad-bridge", version: "test", paired: false });
    expect((await call(port, "/v1/health", { headers: { Host: `localhost:${port}` } })).status).toBe(200);
    for (const host of [`evil.example:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`, `[::1]:${port}`]) {
      const r = await call(port, "/v1/health", { headers: { Host: host } });
      expect([host, r.status, r.json.error.code]).toEqual([host, 403, "auth"]);
    }
    const evil = await call(port, "/v1/pair", { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    expect([evil.status, evil.json.error.message, evil.headers["access-control-allow-origin"]]).toEqual([403, expect.stringContaining("not allowed"), undefined]);
    expect(lines).toContainEqual(expect.stringMatching(/^refused a request from the origin "https:\/\/evil\.example": .*add it to allowedOrigins/));
    expect(lines).toContainEqual(`refused a request for Host "evil.example:${port}": the bridge answers only at 127.0.0.1:${port} or localhost:${port}`);
    const ok = await call(port, "/v1/health", { headers: { Origin: "http://localhost:5173" } });
    expect([ok.status, ok.headers["access-control-allow-origin"]]).toEqual([200, "http://localhost:5173"]);
    const pre = await call(port, "/v1/jobs", { method: "OPTIONS", headers: { Origin: "http://127.0.0.1:5173", "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true" } });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-headers"]).toMatch(/Authorization/);
    expect(pre.headers["access-control-allow-private-network"]).toBe("true");
    // /mcp is for local agents with the client credential (tests/bridge-mcp.test.ts has the relay): a web page is refused.
    expect((await call(port, "/mcp", { method: "POST" })).status).toBe(401);
    expect((await call(port, "/mcp", { method: "POST", headers: { Origin: "http://localhost:5173", Authorization: `Bearer ${bridge.mcpToken}` } })).status).toBe(403);
    expect(bridge.port).toBe(port);
  });

  // Value: protects=the live app at https://nuocad.com reaches a bridge with no config file, for Agent access and Local
  // compute alike, while an origin nobody listed is still refused and nuocad.com's pages still need the pairing code
  // and the token; fails_when=nuocad.com drops out of the default origins, the default list admits any origin, or an
  // allowed origin skips pairing; why_new=the bridge refused nuocad.com until a visitor edited allowedOrigins
  // (2026-12-20); seam=DEFAULT_ORIGINS through createBridge's origin check.
  it("lets nuocad.com ask by default, still behind the pairing and the token", async () => {
    const { port, bridge, codes } = await start(); // the default settings, as with no config file
    const live = { Origin: "https://nuocad.com" };
    const pair = (code: string) => call(port, "/v1/pair", { method: "POST", headers: { ...live, "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    const health = await call(port, "/v1/health", { headers: live });
    expect([health.status, health.headers["access-control-allow-origin"], health.json.paired]).toEqual([200, "https://nuocad.com", false]);
    const pre = await call(port, "/v1/tab/answers", { method: "OPTIONS", headers: { ...live, "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true" } });
    expect([pre.status, pre.headers["access-control-allow-origin"], pre.headers["access-control-allow-private-network"]]).toEqual([204, "https://nuocad.com", "true"]);
    // Allowed, but not trusted: without the token a job and the agent link are refused, and so is a wrong code.
    expect((await call(port, "/v1/jobs", { method: "POST", headers: { ...live, "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await call(port, "/v1/tab/requests", { headers: live })).status).toBe(401);
    // A code in force, so the wrong one is refused as wrong (not because no code was printed yet).
    const code = bridge.pairing.code();
    const wrong = await pair(code === "ABCDEFGH" ? "HGFE-DCBA" : "ABCD-EFGH");
    expect([wrong.status, wrong.json.error.message]).toEqual([401, expect.stringMatching(/not the pairing code/)]);
    // The code the terminal shows pairs the live page, whose token then opens the bridge to it.
    const right = await pair(codes.at(-1)!);
    expect([right.status, typeof right.json.token]).toEqual([200, "string"]);
    const known = await call(port, "/v1/health", { headers: { ...live, Authorization: `Bearer ${right.json.token}` } });
    expect([known.status, known.headers["access-control-allow-origin"], known.json.paired]).toEqual([200, "https://nuocad.com", true]);
    for (const origin of ["https://www.nuocad.com", "http://nuocad.com", "https://nuocad.com.evil.example", "https://evil.example"]) {
      const r = await call(port, "/v1/health", { headers: { Origin: origin } });
      expect([origin, r.status, r.headers["access-control-allow-origin"]]).toEqual([origin, 403, undefined]);
    }
  });

  // Value: protects=pairing: a code the terminal shows, single-use, short-lived, burnt after five wrong tries, traded
  // for a token every job needs; the bridge keeps only the token's hash; fails_when=a code works twice or after it
  // expires, guessing is unlimited, a job runs without the token, or the token is written to disk; why_new=new;
  // seam=Pairing, POST /v1/pair.
  it("pairs once per code, and every job needs the token", async () => {
    let t = 1_000_000;
    const { port, url, codes, bridge } = await start({ pairingCodeMinutes: 1 }, () => t);
    const pair = (code: string) => call(port, "/v1/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });

    const none = await pair("AAAA-AAAA");
    expect([none.status, none.json.error.message]).toEqual([401, expect.stringMatching(/printed one now/)]);
    expect(codes).toHaveLength(1);
    t += 61_000;
    const late = await pair(codes[0]!);
    expect([late.status, late.json.error.message]).toEqual([401, expect.stringMatching(/expired/)]);
    expect(codes).toHaveLength(2);
    for (let i = 0; i < 4; i++) expect((await pair("WRONG-CODE")).json.error.message).toMatch(/not the pairing code/);
    expect(codes).toHaveLength(2);
    await pair("WRONG-CODE"); // the fifth: the code is burnt, a new one printed
    expect(codes).toHaveLength(3);
    expect((await pair(codes[1]!)).status).toBe(401);
    // As typed: lower case, a space in place of the dash.
    const good = await pair(codes[2]!.toLowerCase().replace("-", " "));
    expect(good.status).toBe(200);
    const token: string = good.json.token;
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect((await pair(codes[2]!)).status).toBe(401);

    const job = JSON.stringify({ kind: "aero.polar", input: { mode: "echo" } });
    const bare = await call(port, "/v1/jobs", { method: "POST", body: job });
    expect([bare.status, bare.json.error.message]).toEqual([401, expect.stringMatching(/needs the token/)]);
    const forged = await call(port, "/v1/jobs", { method: "POST", headers: authed("x".repeat(43)), body: job });
    expect([forged.status, forged.json.error.message]).toEqual([401, expect.stringMatching(/does not know this token/)]);
    expect((await call(port, "/v1/jobs/00000000-0000-0000-0000-000000000000", { headers: authed("x".repeat(43)) })).status).toBe(401);
    expect((await bridgeHealth(env, url, token)).adapters?.map((a) => [a.name, a.status])).toEqual([["aero", "configured"]]);
    expect((await bridgeHealth(env, url, "")).adapters).toBeUndefined();
    // The client's view of a refusal says what to do.
    expect((await failure(runOnBridge(env, url, "y".repeat(43), { kind: "aero.polar", input: {} }))).message).toMatch(/Pair NuoCAD with the bridge again/);
    expect(bridge.pairing.accepts(token)).toBe(true);
  });

  // Value: protects=the state file holds only the tokens' SHA-256 (mode 0600), pairings survive a restart and
  // --unpair forgets them, and a damaged file or foreign entries start the bridge with no pairings instead of stopping
  // it; fails_when=a token is written in clear, readState throws on a cut-short file, or a non-hash entry is trusted;
  // why_new=the state file is new; seam=Pairing over a temp file; no_claim=Windows file modes.
  it("keeps only the tokens' hashes in its state file", () => {
    const file = path.join(temp(), "sub", "tokens.json");
    const codes: string[] = [];
    const p = new Pairing({ ttlMs: 60_000, stateFile: file, print: (c) => codes.push(c) });
    const r = p.pair(p.code());
    if (!("token" in r)) throw new Error("not paired");
    const text = fs.readFileSync(file, "utf8");
    expect(text).not.toContain(r.token);
    expect(JSON.parse(text).tokens).toHaveLength(1);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const again = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
    expect([again.accepts(r.token), again.accepts("z".repeat(43)), again.accepts(null)]).toEqual([true, false, false]);
    again.unpairAll();
    expect(new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).accepts(r.token)).toBe(false);
    // A damaged state file (a write cut short, a hand edit) starts the bridge with no pairings instead of stopping it,
    // and the next pairing writes a whole file again; entries that are no SHA-256 are never taken for tokens' hashes.
    fs.writeFileSync(file, '{"tokens": ["');
    const damaged = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
    expect(damaged.accepts(r.token)).toBe(false);
    const fresh = damaged.pair(damaged.code());
    if (!("token" in fresh)) throw new Error("not paired");
    expect(new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).accepts(fresh.token)).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ tokens: [r.token, "x".repeat(64), 7] }));
    expect(new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).accepts(r.token)).toBe(false);
  });

  // Value: protects=`nuocad-bridge --unpair` (its own process, its own Pairing over the state file) revokes the tokens
  // of a bridge that is running, at its next request; fails_when=the running bridge checks tokens only against what it
  // read at its start; why_new=code review 2026-12-14; seam=Pairing.accepts over a state file another Pairing wrote.
  it("revokes a running bridge's tokens when another process unpairs", async () => {
    const file = path.join(temp(), "tokens.json");
    const { port, token } = await paired({ stateFile: file });
    const health = async () => (await call(port, "/v1/health", { headers: authed(token) })).json.paired;
    expect(await health()).toBe(true);
    new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).unpairAll(); // what --unpair does
    expect(await health()).toBe(false);
    const job = await call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: JSON.stringify({ kind: "aero.polar", input: { mode: "echo" } }) });
    expect([job.status, job.json.error.message]).toEqual([401, expect.stringMatching(/does not know this token/)]);
  });

  // Value: protects=a pairing after an outside --unpair writes the state file with only the new token: the running
  // bridge does not write the revoked hashes back; fails_when=pair() writes its in-memory set over the file another
  // process emptied; why_new=code review 2026-12-14; seam=Pairing.pair over a state file another Pairing wrote.
  it("does not bring revoked tokens back when the running bridge pairs again", async () => {
    const file = path.join(temp(), "tokens.json");
    const { bridge, url, codes, token } = await paired({ stateFile: file });
    new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).unpairAll();
    bridge.pairing.code();
    const next = await pairBridge(env, url, codes.at(-1)!);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).tokens).toHaveLength(1);
    const restarted = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
    expect([restarted.accepts(token), restarted.accepts(next)]).toEqual([false, true]);
  });

  // Value: protects=a state file that cannot be read for a moment (EMFILE, EIO, a permission slip) leaves the running
  // bridge's pairings as they are, and its next pairing writes them all back; fails_when=a failed read is taken for an
  // empty file, so the next pairing writes only its own token and every other app is unpaired for good;
  // why_new=review of the unpair fix 2026-12-14; seam=Pairing over a state file made unreadable; no_claim=Windows, root.
  it("keeps its pairings when the state file cannot be read for a moment", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const file = path.join(temp(), "tokens.json");
    const p = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
    const first = p.pair(p.code());
    if (!("token" in first)) throw new Error("not paired");
    fs.writeFileSync(file, fs.readFileSync(file)); // a new version of the file, so the bridge reads it again
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    fs.chmodSync(file, 0o000);
    try {
      expect(p.accepts(first.token)).toBe(true);
      const second = p.pair(p.code());
      if (!("token" in second)) throw new Error("not paired");
      const restarted = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
      expect([restarted.accepts(first.token), restarted.accepts(second.token)]).toEqual([true, true]);
    } finally {
      fs.chmodSync(file, 0o600);
    }
  });

  // Value: protects=an --unpair that cannot write the state file fails loudly (unpairAll throws, the command exits 1
  // and says the apps are NOT forgotten) instead of reporting success while every token still works;
  // fails_when=writeState swallows the error; why_new=code review 2026-12-14; seam=Pairing.unpairAll, cli main;
  // no_claim=Windows, and root (who writes into a read-only directory).
  it("fails loudly when --unpair cannot write the state file", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const dir = temp(), file = path.join(dir, "tokens.json"), config = path.join(temp(), "bridge.json");
    fs.writeFileSync(config, JSON.stringify({ stateFile: file }));
    const p = new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined });
    const r = p.pair(p.code());
    if (!("token" in r)) throw new Error("not paired");
    fs.chmodSync(dir, 0o500); // the file stays readable, nothing in its directory can be written
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(() => new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).unpairAll()).toThrow(/EACCES/);
      expect(await main(["--unpair", "--config", config])).toBe(1);
      expect(said.mock.calls.map((c) => String(c[0])).join("")).toMatch(/the paired apps are NOT forgotten: cannot write .*tokens\.json: EACCES/);
    } finally {
      said.mockRestore();
      fs.chmodSync(dir, 0o700);
    }
    expect(new Pairing({ ttlMs: 60_000, stateFile: file, print: () => undefined }).accepts(r.token)).toBe(true);
  });
});

describe("jobs", () => {
  // Value: protects=the whole svg.vectorize path through the bridge: the app's client posts the PNG, the openai-chat
  // adapter makes the model card's request (with the config's key, which the app never sees) and the SVG streams back;
  // fails_when=the image, key or result is lost between the hops; why_new=new; seam=openAiChatAdapter, runOnBridge.
  it("vectorizes through an OpenAI-compatible server", async () => {
    const ai = await fakeOpenAi();
    const { url, token, lines } = await paired({ adapters: { "unlimited-svg": { type: "openai-chat", kinds: ["svg.vectorize"], baseUrl: ai.base, model: "Unlimited-SVG", apiKey: "sk-local-secret", timeoutSeconds: 60, concurrency: 1 } } });
    const seen: Progress[] = [];
    const host = createComputeHost({ kind: "bridge", url, token }, env);
    const out = await host.run({ kind: "svg.vectorize", input: { image: PNG, maxTokens: 9000 } }, { onProgress: (p) => seen.push(p) });
    expect(out.svg).toBe(SVG);
    expect(out.meta).toMatchObject({ provider: "bridge", model: "Unlimited-SVG", takes: 1 });
    expect(ai.seen).toHaveLength(1);
    expect(ai.seen[0]!.headers.authorization).toBe("Bearer sk-local-secret");
    expect(ai.seen[0]!.body).toMatchObject({ model: "Unlimited-SVG", max_tokens: 9000, stream: true });
    expect(ai.seen[0]!.body.messages[0].content[0].image_url.url).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    expect(seen.map((p) => p.phase)).toEqual(expect.arrayContaining(["upload", "running", "streaming"]));
    expect(await host.check()).toMatch(/serves Unlimited-SVG/);
    expect(lines.join("\n")).not.toContain(token);
    expect(lines.join("\n")).not.toContain("sk-local-secret");
  });

  // Value: protects=the job API on the wire (202 with an id, the event stream replayed to a late reader, the job's
  // record) and the subprocess protocol (stdin JSON, progress and result lines, a stray line ignored);
  // fails_when=a reader that connects after the end gets nothing, or a progress line is lost; why_new=new;
  // seam=POST /v1/jobs, GET /v1/jobs/:id/events, subprocessAdapter.
  it("runs a subprocess job and replays its events", async () => {
    const { port, url, token } = await paired();
    const made = await call(port, "/v1/jobs", { method: "POST", headers: authed(token, { "Content-Type": "application/json" }), body: JSON.stringify({ kind: "aero.polar", input: { mode: "echo", alpha: [0, 5] } }) });
    expect(made.status).toBe(202);
    // Its adapter is idle, so the job starts before the answer leaves.
    expect(made.json).toMatchObject({ adapter: "aero", status: "running" });
    const events = await call(port, `/v1/jobs/${made.json.id}/events`, { headers: authed(token) });
    expect(events.headers["content-type"]).toMatch(/text\/event-stream/);
    const names = [...events.text.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(names).toEqual(["status", "status", "progress", "progress", "result"]);
    expect(events.text).toContain('"fraction":0.9');
    const late = await call(port, `/v1/jobs/${made.json.id}/events`, { headers: authed(token) });
    expect(late.text).toBe(events.text);
    const rec = await call(port, `/v1/jobs/${made.json.id}`, { headers: authed(token) });
    expect(rec.json).toMatchObject({ status: "done", kind: "aero.polar", result: { kind: "aero.polar", input: { mode: "echo", alpha: [0, 5] } } });
    expect(alive(rec.json.result.pid)).toBe(false);
    // The client runs the same and reports the program's progress.
    const seen: Progress[] = [];
    const out = await runOnBridge(env, url, token, { kind: "aero.polar", input: { mode: "noise" } }, { onProgress: (p) => seen.push(p) });
    expect(out).toEqual({ ok: true });
    expect(seen[0]!.phase).toBe("upload");
  });

  // Value: protects=a program's failures reach the person as errors with what it said: its own error line (with its
  // code), an exit without a result (with stderr's tail), a timeout, a flood past the output cap; fails_when=a
  // crash reads as success or hangs, or a runaway program is left running; why_new=new; seam=subprocessAdapter.
  it("reports a program's failures, and stops one that runs over", async () => {
    // The slow program is a shell that writes its pid first thing, then becomes `sleep` (same pid): it gets that far
    // long before the 0.3 s limit, where Node's start-up on a loaded machine may not.
    const pidFile = path.join(temp(), "slow.pid");
    const slowCommand = ["/bin/sh", "-c", 'echo $$ > "$0"; exec sleep 60', pidFile];
    const { url, token } = await paired({ adapters: { aero: runner({ kinds: ["aero.polar"] } as never), slow: runner({ kinds: ["aero.slow"], timeoutSeconds: 0.3, command: slowCommand } as never), loud: runner({ kinds: ["aero.loud"], maxOutputBytes: 20_000 } as never) } });
    const run = (kind: string, input: Record<string, unknown>) => failure(runOnBridge(env, url, token, { kind: kind as "aero.x", input }));
    const quota = await run("aero.polar", { mode: "error", code: "quota" });
    expect([quota.code, quota.message]).toEqual(["quota", "adapter aero: the solver did not converge"]);
    expect((await run("aero.polar", { mode: "error", code: "bogus" })).code).toBe("server");
    const crash = await run("aero.polar", { mode: "crash" });
    expect(crash.message).toMatch(/exited with 3 without a result: Traceback: something broke/);
    const slow = await run("aero.slow", {});
    expect([slow.code, slow.message]).toEqual(["timeout", expect.stringMatching(/0.3 s limit/)]);
    // No pid (no file, or an empty one): the stop came before the shell wrote it, and the shell is gone with it.
    const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : 0;
    if (pid) await until(() => !alive(pid));
    const loud = await run("aero.loud", { mode: "flood" });
    expect([loud.code, loud.message]).toEqual(["too_large", expect.stringMatching(/more than 20000 bytes/)]);
    expect((await run("cfd.run", {})).message).toMatch(/no adapter of this bridge runs cfd.run/);
  });

  // Value: protects=a result the program wrote reaches the app whole: read after the program has exited (its output
  // still in the pipe, here written by a background shell after `sh` exits 0), and a character split across two reads
  // kept, not turned into U+FFFD; fails_when=the adapter settles on "exit" ("exited with 0 without a result") or decodes
  // each chunk alone; why_new=code review 2026-12-14; seam=subprocessAdapter's close and its decoders.
  it("reads a program's output to its end, a character split across reads kept whole", async () => {
    // "Grüße 30°": the ü's two bytes (C3 BC) arrive in two writes 100 ms apart, after the shell has exited.
    const script = "(sleep 0.3; printf '%s' '{\"type\":\"result\",\"output\":{\"text\":\"Gr'; printf '\\303'; sleep 0.1; printf '\\274%s\\n' '\u00dfe 30\u00b0\"}}') & exit 0";
    const { url, token } = await paired({ adapters: { late: runner({ kinds: ["aero.late"], command: ["/bin/sh", "-c", script] } as never) } });
    const out = await runOnBridge(env, url, token, { kind: "aero.late" as "aero.x", input: {} });
    expect(out).toEqual({ text: "Grüße 30°" });
  });

  // Value: protects=Cancel in the app stops the work on this machine: the client deletes the job and the bridge
  // kills the program (its process group); fails_when=a cancelled analysis keeps a CPU busy, or cancel waits for it;
  // why_new=new; seam=runOnBridge's DELETE, subprocessAdapter's abort.
  it("kills the program when the app cancels", async () => {
    const pidFile = path.join(temp(), "run.pid");
    const { url, token } = await paired();
    const ctl = new AbortController();
    const running = failure(runOnBridge(env, url, token, { kind: "aero.polar", input: { mode: "sleep", pidFile } }, { signal: ctl.signal }));
    const pid = await pidIn(pidFile);
    expect(alive(pid)).toBe(true);
    ctl.abort();
    expect((await running).code).toBe("cancelled");
    await until(() => !alive(pid));
  });

  // Value: protects=one queue per adapter (one GPU job at a time): the second job waits, says its place, runs when
  // the first ends; a queued job cancelled ends at once, and keeps only its latest place; fails_when=two jobs share a
  // GPU, a queued cancel is lost, or queued places pile up in a job's events;
  // why_new=new; seam=AdapterQueue.
  it("queues jobs per adapter", async () => {
    const pidFile = path.join(temp(), "first.pid");
    const { port, token } = await paired();
    const post = (input: Record<string, unknown>) => call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: JSON.stringify({ kind: "aero.polar", input }) });
    const first = (await post({ mode: "sleep", pidFile })).json.id;
    const pid = await pidIn(pidFile);
    const second = (await post({ mode: "echo" })).json.id;
    const third = (await post({ mode: "echo" })).json.id;
    expect((await call(port, `/v1/jobs/${second}`, { headers: authed(token) })).json.status).toBe("queued");
    const health = await call(port, "/v1/health", { headers: authed(token) });
    expect(health.json.adapters[0]).toMatchObject({ name: "aero", queued: 2, running: 1 });
    const fourth = (await post({ mode: "echo" })).json.id;
    expect(await queuedPlace(port, token, fourth)).toBe(3);
    const dropped = await call(port, `/v1/jobs/${third}`, { method: "DELETE", headers: authed(token) });
    expect(dropped.json.status).toBe("cancelled");
    // The job behind the cancelled one moves up a place at once, not when the running job ends.
    expect(await queuedPlace(port, token, fourth)).toBe(2);
    expect((await call(port, `/v1/jobs/${first}`, { method: "DELETE", headers: authed(token) })).status).toBe(200);
    const events = await call(port, `/v1/jobs/${second}/events`, { headers: authed(token) });
    expect(events.text).toContain('"position":1');
    // Each pump tells every waiting job its place again: a late reader gets the latest place once, not a backlog.
    expect(events.text.match(/"status":"queued"/g)).toHaveLength(1);
    expect(events.text).toMatch(/event: result/);
    expect((await call(port, `/v1/jobs/${first}`, { headers: authed(token) })).json.status).toBe("cancelled");
    expect(alive(pid)).toBe(false);
  });

  // Value: protects=the request caps (a body past maxRequestBytes is refused before it is read whole) and the
  // result TTL; fails_when=a huge upload is buffered, or results pile up for ever; why_new=new; seam=readJson, end().
  it("caps bodies, and drops results after their time", async () => {
    // 1.5 s: long enough that the record is still there right after the job, short enough to wait for.
    const { port, token } = await paired({ maxRequestBytes: 2000, resultTtlMinutes: 1.5 / 60 });
    const big = JSON.stringify({ kind: "aero.polar", input: { mode: "echo", pad: "x".repeat(5000) } });
    const r = await call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: big });
    expect([r.status, r.json.error.code]).toEqual([413, "too_large"]);
    const pairBig = await call(port, "/v1/pair", { method: "POST", body: JSON.stringify({ code: "x".repeat(5000) }) });
    expect(pairBig.status).toBe(413);
    expect((await call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: "{not json" })).status).toBe(400);
    expect((await call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: JSON.stringify({ kind: "../etc" }) })).json.error.code).toBe("malformed");
    const id = (await call(port, "/v1/jobs", { method: "POST", headers: authed(token), body: JSON.stringify({ kind: "aero.polar", input: { mode: "echo" } }) })).json.id;
    await call(port, `/v1/jobs/${id}/events`, { headers: authed(token) });
    const record = () => call(port, `/v1/jobs/${id}`, { headers: authed(token) });
    expect((await record()).status).toBe(200);
    await until(async () => (await record()).status === 404);
  });

  // Value: protects=the bridge stops only what it started: on close its running programs are killed, another
  // process of the same program is left alone; fails_when=a stop kills by name (another workspace's processes) or
  // leaves its own children behind; why_new=new; seam=Bridge.close.
  it("stops its own programs on close, and nothing else", async () => {
    const dir = temp();
    const stray = spawn(process.execPath, [RUNNER], { stdio: ["pipe", "ignore", "ignore"] });
    strays.push(stray);
    stray.stdin!.end(`${JSON.stringify({ kind: "aero.polar", input: { mode: "sleep", pidFile: path.join(dir, "stray.pid") } })}\n`);
    const strayPid = await pidIn(path.join(dir, "stray.pid"));
    const { bridge, url, token } = await paired();
    const job = failure(runOnBridge(env, url, token, { kind: "aero.polar", input: { mode: "sleep", pidFile: path.join(dir, "own.pid") } }));
    const own = await pidIn(path.join(dir, "own.pid"));
    await bridge.close();
    open.splice(open.indexOf(bridge), 1);
    expect(alive(own)).toBe(false);
    expect(alive(strayPid)).toBe(true);
    expect(["cancelled", "network", "server"]).toContain((await job).code);
  });
});

describe("svg.vectorize input", () => {
  // Value: protects=the openai-chat adapter refuses a job whose picture is missing, not base64 or too short to be a PNG,
  // whose temperature is outside 0..2, or whose max_tokens is not a whole number up to the model's cap, before any
  // request leaves for the GPU server; a URL-safe unpadded base64 picture is read; fails_when=vectorizeInput lets a bad
  // value through (a paid GPU run on garbage, or a token cap the model refuses) or refuses the URL alphabet;
  // why_new=the job tests above send only good input; seam=openAiChatAdapter.run over a fetch that fails if called;
  // no_claim=the HTTP status the server gives a refused job (the server's error mapping).
  it("refuses bad input before it calls the server, and reads URL-safe base64", async () => {
    let calls = 0;
    const offline: ComputeEnv = { fetch: (async () => { calls++; throw new Error("no request may leave"); }) as typeof fetch };
    const adapter = openAiChatAdapter("vllm", { type: "openai-chat", kinds: ["svg.vectorize"], baseUrl: "http://gpu:8000/v1", model: "Unlimited-SVG", apiKey: "", timeoutSeconds: 60, concurrency: 1 } as OpenAiChatAdapterConfig, offline);
    const ctx = { signal: new AbortController().signal, progress: () => undefined };
    const image_base64 = Buffer.from(PNG).toString("base64");
    for (const [input, said] of [
      [{}, /image_base64/],
      [{ image_base64: "not base64!" }, /image_base64/],
      [{ image_base64: Buffer.from([1, 2, 3]).toString("base64") }, /image_base64/],
      [{ image_base64, temperature: 2.5 }, /temperature/],
      [{ image_base64, temperature: "0.2" }, /temperature/],
      [{ image_base64, max_tokens: 0 }, /max_tokens/],
      [{ image_base64, max_tokens: 1.5 }, /max_tokens/],
      [{ image_base64, max_tokens: UNLIMITED_SVG_MAX_TOKENS + 1 }, /max_tokens/],
    ] as const) {
      const e = await adapter.run("svg.vectorize", input, ctx).then(() => null, (x: unknown) => x);
      expect(e, JSON.stringify(input)).toBeInstanceOf(ComputeError);
      expect([(e as ComputeError).code, (e as ComputeError).message]).toEqual(["malformed", expect.stringMatching(said)]);
    }
    expect(calls).toBe(0);
    const bytes = new Uint8Array([...PNG, 0xfb, 0xff]);
    const urlSafe = Buffer.from(bytes).toString("base64url");
    expect(urlSafe).toMatch(/[-_]/);
    expect(vectorizeInput({ image_base64: urlSafe, temperature: 0, max_tokens: UNLIMITED_SVG_MAX_TOKENS })).toEqual({ image: bytes, temperature: 0, maxTokens: UNLIMITED_SVG_MAX_TOKENS });
  });
});

describe("config and command line", () => {
  it("reads a config file, and lists every problem in one", () => {
    const where = "/home/me/.config/nuocad/bridge.json";
    const ok = parseSettings({ port: 9000, allowedOrigins: ["https://app.nuocad.example"], adapters: { vllm: { type: "openai-chat", baseUrl: "http://gpu:8000/v1", apiKeyEnv: "VLLM_KEY" }, aero: { type: "subprocess", kinds: ["aero.*"], command: ["python3", "runner.py"], cwd: "runners" } } }, where, { VLLM_KEY: "k1" });
    if (!ok.ok) throw new Error(ok.errors.join("\n"));
    expect(ok.settings.port).toBe(9000);
    expect(ok.settings.adapters["vllm"]).toMatchObject({ apiKey: "k1", kinds: ["svg.vectorize"], model: "Unlimited-SVG", timeoutSeconds: 1800 });
    expect(ok.settings.adapters["aero"]).toMatchObject({ cwd: "/home/me/.config/nuocad/runners", timeoutSeconds: 600, concurrency: 1 });
    expect(ok.settings.stateFile).toMatch(/bridge-tokens\.json$/);
    const bad = parseSettings({ port: -1, allowedOrigins: ["https://x.example/path"], extra: 1, adapters: { "a b": { type: "shell" }, s: { type: "subprocess", command: [] }, o: { type: "openai-chat", baseUrl: "ftp://x", apiKeyEnv: "NOPE", concurrency: 99 } } }, "cfg.json", {});
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors).toEqual(
      expect.arrayContaining([
        'cfg.json: unknown key "extra"',
        "cfg.json: port is a whole number from 0 to 65535",
        expect.stringContaining("allowedOrigins"),
        expect.stringContaining("adapters.a b: a name is"),
        'cfg.json: adapters.a b: type is "openai-chat" or "subprocess"',
        expect.stringContaining("adapters.s: command is the program"),
        "cfg.json: adapters.o: baseUrl is the server's http(s) URL",
        "cfg.json: adapters.o: the environment variable NOPE (apiKeyEnv) is not set",
        expect.stringContaining("adapters.o: concurrency is 1 to 16"),
      ]),
    );
    expect(parseSettings([], "c", {}).ok).toBe(false);
    const none = parseSettings({}, "c", { XDG_CONFIG_HOME: "/x" });
    expect(none.ok && [Object.keys(none.settings.adapters), none.settings.stateFile, none.settings.port]).toEqual([["unlimited-svg"], "/x/nuocad/bridge-tokens.json", 8765]);
    expect([takesKind(["aero.*"], "aero.polar"), takesKind(["aero.*"], "aerox"), takesKind(["*"], "x.y"), takesKind(["svg.vectorize"], "svg.vectorize")]).toEqual([true, false, true, true]);
  });

  it("parses its arguments", () => {
    expect(parseArgs(["--config", "b.json", "--port", "0", "--unpair"])).toEqual({ ok: true, args: { config: "b.json", port: 0, unpair: true, example: false, mcpSetup: false } });
    expect(parseArgs(["--mcp-setup"])).toMatchObject({ ok: true, args: { mcpSetup: true } });
    expect(parseArgs(["--port", "70000"])).toMatchObject({ ok: false, error: expect.stringContaining("port number") });
    expect(parseArgs(["--config"])).toMatchObject({ ok: false });
    expect(parseArgs(["--bogus"])).toMatchObject({ ok: false, error: "unknown argument --bogus" });
    expect(parseArgs(["-h"])).toMatchObject({ ok: false, help: true });
  });
});

describe.skipIf(process.platform === "win32")("stopping a program's process group", () => {
  const started: ChildProcess[] = [];
  afterEach(() => {
    for (const c of started.splice(0)) if (c.pid !== undefined) try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ }
  });
  const run = (code: string) => {
    const c = spawn(process.execPath, ["-e", code], { stdio: "ignore", detached: true });
    started.push(c);
    watchGroup(c);
    return c;
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // Value: protects=a stopped job frees its slot only once its program is really gone, also one that ignores SIGTERM;
  // fails_when=stopTree settles right after sending SIGKILL, before the process left; why_new=ship review round 3
  // (Codex); seam=none; no_claim=Windows (taskkill).
  it("settles only once a program that ignores SIGTERM is gone", async () => {
    const c = run("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");
    await new Promise((r) => setTimeout(r, 200));
    await stopTree(c, 200);
    expect(alive(c.pid!)).toBe(false);
  });

  // Value: protects=a program that exited long ago is not signalled through its process id, which may be another
  // program's by now; fails_when=stopTree signals -pid although the group was empty when its program exited; why_new=
  // ship review round 3 (red team); seam=a spy on process.kill; no_claim=the reuse itself, which cannot be staged.
  it("sends nothing to a group that was empty when its program exited", async () => {
    const c = run("");
    await new Promise<void>((r) => c.once("exit", () => r()));
    const kill = vi.spyOn(process, "kill");
    try {
      await stopTree(c, 200);
      expect(kill.mock.calls.filter(([pid, sig]) => pid === -c.pid! && sig !== 0)).toEqual([]);
    } finally {
      kill.mockRestore();
    }
  });
});
