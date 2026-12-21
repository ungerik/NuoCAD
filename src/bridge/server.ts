// nuocad-bridge's HTTP server (docs/compute-bridge.md; design.md "Local MCP in browser and Electron"): the local helper a
// browser tab cannot be, on 127.0.0.1 only. Two roles on one port, behind the same checks: compute jobs
// (compute/bridgeProtocol.ts) and the MCP relay (relay.ts), through which a local agent works in the linked NuoCAD tab:
//
//   - Host must be 127.0.0.1:<port> or localhost:<port> (a page on another name that resolves here, DNS rebinding, is
//     refused).
//   - Origin, when a browser sends one, must be an allowed origin (nuocad.com and the app's dev origins by default, or
//     the config's list); a request without Origin comes from a local program, which still needs the token.
//   - Pairing: the bridge prints a short-lived code; POST /v1/pair trades it once for a bearer token (pairing.ts). Every
//     job request and the tab's agent link (/v1/tab/) carry the token.
//   - /mcp is for local agents, not web pages: a request with an Origin is refused, and every request carries the
//     client credential (mcpToken.ts).
//   - /debug is the MCP debug window, a page of the bridge's own (debug.ts): only the bridge's own origin may call it,
//     and it takes a debug token, traded for the one-time code of a debug link.
//   - Bodies are capped, results kept for a while and then dropped, one queue per adapter (one GPU job at a time).
//   - Chrome's Local Network Access: a public page calling 127.0.0.1 asks the person's permission; the preflight answer
//     carries Access-Control-Allow-Private-Network for browsers that still send the older Private Network Access
//     preflight.

import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { ComputeError } from "../compute/errors.js";
import { BRIDGE_NAME, type AdapterHealth, type HealthReply, type JobEvent, type JobReply, type JobStatus, type WireError } from "../compute/bridgeProtocol.js";
import type { ComputeEnv, Progress } from "../compute/types.js";
import type { ChildProcess } from "node:child_process";
import { openAiChatAdapter, stopTree, subprocessAdapter, type Adapter } from "./adapters.js";
import { takesKind, type BridgeSettings } from "./config.js";
import { mcpClientToken, mcpTokenFile, toolsFile } from "./mcpToken.js";
import { createDebug } from "./debug.js";
import { Pairing } from "./pairing.js";
import type { McpSurface } from "../mcp/dispatch.js";
import type { Relay } from "./relay.js";
import { Tap } from "./tap.js";
import { errorText } from "../util/error.js";

/** The largest body /v1/pair takes. */
const PAIR_BODY_BYTES = 4096;
/** Finished jobs kept at most (the oldest go first), whatever their age. */
const MAX_KEPT_JOBS = 200;
/** Progress events kept per job for a late reader (the latest ones). */
const MAX_PROGRESS_EVENTS = 50;
const HEARTBEAT_MS = 15_000;

interface Job {
  readonly id: string;
  readonly kind: string;
  readonly adapter: Adapter;
  readonly input: unknown;
  status: JobStatus;
  progress: Progress | null;
  result: unknown;
  error: WireError | null;
  readonly events: JobEvent[];
  readonly listeners: Set<(e: JobEvent) => void>;
  readonly abort: AbortController;
  endedAt: number | null;
}

class AdapterQueue {
  readonly waiting: Job[] = [];
  running = 0;
  constructor(
    readonly adapter: Adapter,
    private readonly start: (job: Job) => Promise<void>,
  ) {}

  push(job: Job): void {
    this.waiting.push(job);
    this.pump();
  }

  remove(job: Job): void {
    const i = this.waiting.indexOf(job);
    if (i < 0) return;
    this.waiting.splice(i, 1);
    this.pump(); // the jobs behind it move up a place
  }

  pump(): void {
    while (this.running < this.adapter.concurrency && this.waiting.length) {
      const job = this.waiting.shift()!;
      this.running++;
      void this.start(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
    this.waiting.forEach((j, i) => emitTo(j, { event: "status", data: { status: "queued", position: i + 1 } }));
  }
}

const isQueued = (e: JobEvent): e is Extract<JobEvent, { event: "status" }> => e.event === "status" && e.data.status === "queued";

function emitTo(job: Job, e: JobEvent): void {
  if (isQueued(e)) {
    // Every pump tells each waiting job its place again: a job keeps only its latest place, and a place it was already
    // told is not sent again, so many queued jobs neither pile up events nor replay stale places to a late reader.
    const i = job.events.findIndex(isQueued);
    const told = job.events[i];
    if (told && isQueued(told)) {
      if (told.data.position === e.data.position) return;
      job.events.splice(i, 1);
    }
  } else if (e.event === "progress") {
    const kept = job.events.filter((x) => x.event === "progress");
    if (kept.length >= MAX_PROGRESS_EVENTS) job.events.splice(job.events.indexOf(kept[0]!), 1);
  }
  job.events.push(e);
  for (const l of job.listeners) l(e);
}

export interface BridgeOptions {
  readonly version: string;
  /** Lines for the terminal (never a token or a job's input). */
  readonly log?: (line: string) => void;
  /** Adapters in place of the config's (tests). */
  readonly adapters?: readonly Adapter[];
  readonly env?: ComputeEnv;
  readonly now?: () => number;
  /** The MCP client credential (tests); by default the one kept in the state directory (mcpToken.ts). */
  readonly mcpToken?: string;
  /** How long the relay waits for the tab before a call answers Running (tests); default 60 s. */
  readonly relayTimeoutMs?: number;
  /** The same for a batch (tests); default an hour. */
  readonly relayBatchTimeoutMs?: number;
  /** How long a list waits for the tab before the kept list answers (tests); default 5 s. */
  readonly relayListTimeoutMs?: number;
  /** The longest a request waits for the tab's answer at all (tests); default a batch's wait and 15 minutes. */
  readonly relayMaxCallMs?: number;
  /** MCP sessions kept at once (tests); default 64. */
  readonly maxMcpSessions?: number;
  /** A headless runtime for agents while no tab is linked (V10); default on. Off: their calls answer Unavailable. A
   *  function makes the runtime itself (tests). */
  readonly headlessRuntime?: boolean | (() => Promise<McpSurface>);
}

export interface Bridge {
  /** Starts listening on 127.0.0.1 (`port` 0: any free port); answers the port. */
  listen(port?: number): Promise<number>;
  /** Stops: cancels every job, kills the programs it started, closes the server. */
  close(): Promise<void>;
  readonly pairing: Pairing;
  readonly port: number | null;
  /** The MCP client credential an agent sends to /mcp. */
  readonly mcpToken: string;
  /** Why /mcp is not served (the MCP SDK is not installed), or null once the relay runs; null before listen too. */
  readonly relayProblem: string | null;
  /** A link that opens the MCP debug window once, for the terminal (after listen). */
  debugLink(): string;
}

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
};
const refuse = (res: http.ServerResponse, status: number, code: WireError["code"], message: string) => json(res, status, { error: { code, message } });
/** A request header for the terminal: quoted, cut short (a page chooses it). */
const shown = (v: string | undefined) => (v === undefined ? "(none)" : JSON.stringify(v.slice(0, 200)));

/** The body as JSON, refused past `cap` bytes (by Content-Length at once, else as it arrives). */
function readJson(req: http.IncomingMessage, cap: number): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  return new Promise((resolve) => {
    const declared = Number(req.headers["content-length"] ?? "NaN");
    if (Number.isFinite(declared) && declared > cap) {
      req.resume();
      return resolve({ ok: false, status: 413, message: `the request body is over ${cap} bytes` });
    }
    const parts: Buffer[] = [];
    let n = 0, done = false;
    req.on("data", (c: Buffer) => {
      if (done) return;
      n += c.length;
      if (n > cap) {
        done = true;
        req.resume();
        return resolve({ ok: false, status: 413, message: `the request body is over ${cap} bytes` });
      }
      parts.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      try {
        resolve({ ok: true, value: JSON.parse(Buffer.concat(parts).toString("utf8") || "null") });
      } catch {
        resolve({ ok: false, status: 400, message: "the request body is not JSON" });
      }
    });
    req.on("error", () => !done && ((done = true), resolve({ ok: false, status: 400, message: "the request broke off" })));
  });
}

export function createBridge(settings: BridgeSettings, options: BridgeOptions): Bridge {
  const log = options.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  const now = options.now ?? (() => Date.now());
  const env: ComputeEnv = options.env ?? { fetch: globalThis.fetch.bind(globalThis) };
  // The programs this bridge's subprocess adapters started: the only ones close() stops.
  const owned = new Set<ChildProcess>();
  const adapters: Adapter[] = options.adapters
    ? [...options.adapters]
    : Object.entries(settings.adapters).map(([name, a]) => (a.type === "openai-chat" ? openAiChatAdapter(name, a, env) : subprocessAdapter(name, a, owned)));
  const pairing = new Pairing({
    ttlMs: settings.pairingCodeMinutes * 60_000,
    stateFile: settings.stateFile,
    now,
    print: (code, minutes) => log(`Pairing code: ${code} (enter it in NuoCAD's Preferences › Compute within ${minutes} minute${minutes === 1 ? "" : "s"})`),
  });
  // A state directory the credential cannot be kept in costs agents a stable credential, not the bridge its compute role.
  let mcpToken = options.mcpToken ?? "";
  if (!mcpToken) {
    try {
      mcpToken = mcpClientToken(mcpTokenFile(settings.stateFile));
    } catch (e) {
      log(`cannot keep the MCP client credential in ${mcpTokenFile(settings.stateFile)}: ${errorText(e)}; this one lasts until the bridge stops`);
      mcpToken = mcpClientToken(null);
    }
  }
  const mcpTokenBytes = Buffer.from(mcpToken);
  /** Whether `auth` is the MCP client credential, compared in constant time as the pairing token is. */
  const isMcpToken = (auth: string | null) => {
    const b = Buffer.from(auth ?? "");
    return b.length === mcpTokenBytes.length && timingSafeEqual(b, mcpTokenBytes);
  };
  let relay: Relay | null = null;
  let relayProblem: string | null = null;
  const tap = new Tap({ now });
  const debug = createDebug({ version: options.version, tap, relay: () => relay, relayProblem: () => relayProblem, log, now });
  const jobs = new Map<string, Job>();
  const purgeTimers = new Set<ReturnType<typeof setTimeout>>();
  let port: number | null = null;

  const end = (job: Job, e: Extract<JobEvent, { event: "result" | "error" }>, status: JobStatus) => {
    if (job.endedAt !== null) return;
    job.status = status;
    job.endedAt = now();
    if (e.event === "result") job.result = e.data;
    else job.error = e.data;
    emitTo(job, e);
    job.listeners.clear();
    const t = setTimeout(() => {
      purgeTimers.delete(t);
      jobs.delete(job.id);
    }, settings.resultTtlMinutes * 60_000);
    t.unref?.();
    purgeTimers.add(t);
    const ended = [...jobs.values()].filter((j) => j.endedAt !== null).sort((a, b) => a.endedAt! - b.endedAt!);
    for (const old of ended.slice(0, Math.max(0, ended.length - MAX_KEPT_JOBS))) jobs.delete(old.id);
  };

  const queues = new Map<string, AdapterQueue>(
    adapters.map((a) => [
      a.name,
      new AdapterQueue(a, async (job) => {
        if (job.endedAt !== null) return;
        job.status = "running";
        emitTo(job, { event: "status", data: { status: "running" } });
        log(`job ${job.id} (${job.kind}) running on ${a.name}`);
        try {
          const out = await a.run(job.kind, job.input, {
            signal: job.abort.signal,
            progress: (p) => {
              if (job.endedAt !== null) return;
              job.progress = p;
              emitTo(job, { event: "progress", data: p });
            },
          });
          end(job, { event: "result", data: out }, "done");
          log(`job ${job.id} done`);
        } catch (e) {
          const err = e instanceof ComputeError ? e : new ComputeError("server", errorText(e));
          end(job, { event: "error", data: { code: err.code, message: err.message } }, err.code === "cancelled" ? "cancelled" : "failed");
          log(`job ${job.id} ${err.code === "cancelled" ? "cancelled" : `failed: ${err.message.slice(0, 300)}`}`);
        }
      }),
    ]),
  );

  const reply = (j: Job): JobReply => ({ id: j.id, kind: j.kind, adapter: j.adapter.name, status: j.status, progress: j.progress, ...(j.endedAt !== null ? { result: j.result ?? null, error: j.error } : {}) });

  const cancel = (job: Job) => {
    if (job.endedAt !== null) return;
    queues.get(job.adapter.name)?.remove(job);
    job.abort.abort();
    // A queued job never started: it ends here. A running one ends when its adapter stops.
    if (job.status === "queued") end(job, { event: "error", data: { code: "cancelled", message: "Cancelled." } }, "cancelled");
  };

  const allowedHost = (host: string | undefined) => port !== null && (host === `127.0.0.1:${port}` || host === `localhost:${port}`);

  const server = http.createServer(async (req, res) => {
    try {
      // Host first: a name that is not this loopback listener is refused before anything else is read. A refusal is
      // logged, since the page sees only a CORS failure (a refused origin gets no Access-Control-Allow-Origin).
      if (!allowedHost(req.headers.host)) {
        log(`refused a request for Host ${shown(req.headers.host)}: the bridge answers only at 127.0.0.1:${port} or localhost:${port}`);
        return refuse(res, 403, "auth", `the bridge answers only at 127.0.0.1:${port} or localhost:${port}`);
      }
      const origin = req.headers.origin;
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const auth = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
      // The debug window is the bridge's own page: no other origin calls it, the app's neither (it asks /v1/debug/link).
      if (url.pathname === "/debug" || url.pathname.startsWith("/debug/")) {
        if (origin !== undefined && origin !== `http://${req.headers.host}`) return refuse(res, 403, "auth", "the debug window's routes answer only the bridge's own page");
        return await debug.handle(req, res, url, auth);
      }
      if (origin !== undefined) {
        if (!settings.allowedOrigins.includes(origin)) {
          log(`refused a request from the origin ${shown(origin)}: if that is NuoCAD, add it to allowedOrigins in the bridge's config file`);
          return refuse(res, 403, "auth", `the origin ${origin} is not allowed: add it to allowedOrigins in the bridge's config file`);
        }
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
        res.setHeader("Access-Control-Max-Age", "600");
        if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true");
        res.writeHead(204);
        return res.end();
      }
      const paired = pairing.accepts(auth);
      const route = `${req.method} ${url.pathname}`;

      if (route === "GET /v1/health") {
        const body: HealthReply = { ok: true, name: BRIDGE_NAME, version: options.version, paired };
        if (!paired) return json(res, 200, body);
        const mcp = relay ? { available: true, ...relay.status() } : { available: false, linked: false, sessions: 0 };
        const adapterHealth: AdapterHealth[] = await Promise.all(
          adapters.map(async (a) => {
            const q = queues.get(a.name)!;
            const h = await a.health();
            return { name: a.name, type: a.type, kinds: a.kinds, ...h, queued: q.waiting.length, running: q.running };
          }),
        );
        return json(res, 200, { ...body, adapters: adapterHealth, mcp } satisfies HealthReply);
      }
      if (route === "POST /v1/pair") {
        const b = await readJson(req, PAIR_BODY_BYTES);
        if (!b.ok) return refuse(res, b.status, "malformed", b.message);
        const code = (b.value as { code?: unknown } | null)?.code;
        if (typeof code !== "string") return refuse(res, 400, "malformed", "send {\"code\": \"<the code the bridge printed>\"}");
        const r = pairing.pair(code);
        if ("token" in r) {
          log("paired a new client");
          return json(res, 200, { token: r.token });
        }
        const why = { no_code: "No pairing code was in force: the bridge has printed one now in its terminal; enter it.", expired: "That pairing code expired: the bridge has printed a new one in its terminal.", wrong: "That is not the pairing code the bridge printed." }[r.refused];
        return refuse(res, 401, "auth", why);
      }
      if (url.pathname.startsWith("/v1/jobs")) {
        if (!paired) return refuse(res, 401, "auth", auth ? "The bridge does not know this token (it was unpaired, or its state file was removed)." : "The bridge needs the token pairing gave.");
        if (route === "POST /v1/jobs") {
          const b = await readJson(req, settings.maxRequestBytes);
          if (!b.ok) return refuse(res, b.status, b.status === 413 ? "too_large" : "malformed", b.message);
          const body = (b.value ?? {}) as { kind?: unknown; input?: unknown };
          if (typeof body.kind !== "string" || !/^[a-z][\w.]{0,99}$/.test(body.kind)) return refuse(res, 400, "malformed", "send {\"kind\": \"svg.vectorize\", \"input\": {…}}");
          const adapter = adapters.find((a) => takesKind(a.kinds, body.kind as string));
          if (!adapter) return refuse(res, 400, "unsupported", `no adapter of this bridge runs ${body.kind}: add one to its config file`);
          const job: Job = { id: randomUUID(), kind: body.kind, adapter, input: body.input ?? {}, status: "queued", progress: null, result: undefined, error: null, events: [], listeners: new Set(), abort: new AbortController(), endedAt: null };
          jobs.set(job.id, job);
          emitTo(job, { event: "status", data: { status: "queued" } });
          queues.get(adapter.name)!.push(job);
          return json(res, 202, { id: job.id, adapter: adapter.name, status: job.status });
        }
        const m = /^\/v1\/jobs\/([0-9a-f-]{36})(\/events)?$/.exec(url.pathname);
        const job = m ? jobs.get(m[1]!) : undefined;
        if (!m || !job) return refuse(res, 404, "server", "no such job (its result may have expired)");
        if (req.method === "GET" && !m[2]) return json(res, 200, reply(job));
        if (req.method === "DELETE" && !m[2]) {
          cancel(job);
          return json(res, 200, reply(job));
        }
        if (req.method === "GET" && m[2]) {
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
          const write = (e: JobEvent) => res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
          for (const e of job.events) write(e);
          if (job.endedAt !== null) return res.end();
          const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
          const listener = (e: JobEvent) => {
            write(e);
            if (e.event === "result" || e.event === "error") stop(), res.end();
          };
          const stop = () => {
            clearInterval(beat);
            job.listeners.delete(listener);
          };
          job.listeners.add(listener);
          // A reader that goes away leaves the job running: its result stays fetchable (a reload reads it again).
          res.on("close", stop);
          return;
        }
        return refuse(res, 405, "malformed", `${req.method} is not a method of ${url.pathname}`);
      }
      if (url.pathname.startsWith("/v1/tab/")) {
        if (!paired) return refuse(res, 401, "auth", auth ? "The bridge does not know this token (it was unpaired, or its state file was removed): pair again." : "The bridge needs the token pairing gave.");
        if (!relay) return refuse(res, 501, "unsupported", relayProblem ?? "the MCP relay is not running");
        return await relay.tab(req, res, url);
      }
      if (route === "POST /v1/debug/link") {
        if (!paired) return refuse(res, 401, "auth", "The bridge needs the token pairing gave.");
        return json(res, 200, { url: debug.link(`http://${req.headers.host}`, true) });
      }
      // Whether a tab is linked, for nuocad-mcp deciding whether to relay here (V10): behind the client credential.
      if (route === "GET /mcp/status") {
        if (origin !== undefined) return refuse(res, 403, "auth", "the MCP endpoint is for local agents, not web pages");
        if (!isMcpToken(auth)) return refuse(res, 401, "auth", "the MCP endpoint needs the bridge's client credential");
        if (!relay) return refuse(res, 501, "unsupported", relayProblem ?? "the MCP relay is not running");
        return json(res, 200, { name: BRIDGE_NAME, ...relay.status() });
      }
      if (url.pathname === "/mcp") {
        if (origin !== undefined) return refuse(res, 403, "auth", "the MCP endpoint is for local agents, not web pages");
        if (!isMcpToken(auth)) return refuse(res, 401, "auth", "the MCP endpoint needs the bridge's client credential: run nuocad-bridge --mcp-setup for the commands that add it to Claude Code and Codex");
        if (!relay) return refuse(res, 501, "unsupported", relayProblem ?? "the MCP relay is not running");
        return await relay.mcp(req, res);
      }
      return refuse(res, 404, "server", `nothing at ${route}`);
    } catch (e) {
      if (!res.headersSent) refuse(res, 500, "server", errorText(e));
      else res.end();
    }
  });

  return {
    pairing,
    get port() {
      return port;
    },
    mcpToken,
    get relayProblem() {
      return relayProblem;
    },
    async listen(p = settings.port) {
      // The relay needs the MCP SDK, an optional dependency: without it the bridge still runs compute jobs. Made once:
      // a listen tried again on the next port (cli.ts) keeps it.
      if (!relay && !relayProblem) try {
        const { createRelay } = await import("./relay.js");
        relay = createRelay({ version: options.version, log, tap, maxAnswerBytes: settings.maxRequestBytes, stillPaired: (t) => pairing.accepts(t), toolsFile: toolsFile(settings.stateFile), ...(options.relayTimeoutMs !== undefined ? { timeoutMs: options.relayTimeoutMs } : {}), ...(options.relayBatchTimeoutMs !== undefined ? { batchTimeoutMs: options.relayBatchTimeoutMs } : {}), ...(options.relayListTimeoutMs !== undefined ? { listTimeoutMs: options.relayListTimeoutMs } : {}), ...(options.relayMaxCallMs !== undefined ? { maxCallMs: options.relayMaxCallMs } : {}), ...(options.maxMcpSessions !== undefined ? { maxSessions: options.maxMcpSessions } : {}), ...(options.headlessRuntime !== false ? { headless: typeof options.headlessRuntime === "function" ? options.headlessRuntime : async () => (await import("./headless.js")).headlessSurface() } : {}) });
      } catch (e) {
        relayProblem = `the MCP relay needs @modelcontextprotocol/sdk installed beside NuoCAD (npm install @modelcontextprotocol/sdk): ${errorText(e)}`;
      }
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        // Loopback only: never 0.0.0.0, never another interface.
        server.listen(p, "127.0.0.1", () => {
          server.off("error", reject);
          port = (server.address() as AddressInfo).port;
          resolve(port);
        });
      });
    },
    debugLink() {
      return debug.link(`http://127.0.0.1:${port}`, false);
    },
    async close() {
      debug.close();
      await relay?.close();
      for (const job of jobs.values()) cancel(job);
      // The programs the adapters started (and only those) are stopped; wait a little for them to go.
      const mine = [...owned];
      for (const c of mine) void stopTree(c, 2000);
      await Promise.all(mine.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => c.once("exit", r)))));
      for (const t of purgeTimers) clearTimeout(t);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
