// The MCP debug window's end in nuocad-bridge (docs/plans/2026-12-18-agent-views.md, step V1): a page the bridge serves
// on its own origin at /debug, opened in a new browser tab, showing every call agents made through the relay (the tap,
// tap.ts) and what an agent connecting now would see (relay.ts's agentView). The page is debugPage.ts.
//
// Access, as the app's pairing does it but without typing: a debug link carries a one-time code in its fragment (never
// sent to a server, kept out of history and Referer); the page trades it at POST /debug/session for a debug token,
// which reads the tap and the agent view and does nothing else. Links come from two places:
//   - the terminal: the bridge prints one when it starts, and a fresh one each time the printed one is used;
//   - the app: a paired tab asks POST /v1/debug/link (server.ts) and opens what it gets; such a code lasts a minute.
// Debug tokens live as long as the bridge: after a restart the page asks for a new link.
//
// Only the bridge's own pages may call /debug (an Origin other than the bridge's is refused, server.ts); the page runs
// under a content security policy that allows its own script and nothing inline, and it writes agent data as text only.

import { callsFileOf } from "./callsExport.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import { defaultInstructions } from "../mcp/tools.js";
import { VIEW_INSTRUCTIONS } from "../mcp/view.js";
import { errorText } from "../util/error.js";
import { isRecord } from "../util/json.js";
import { DEBUG_PAGE_CSS, DEBUG_PAGE_HTML, debugPageScript } from "./debugPage.js";
import type { Relay, RelayEvent } from "./relay.js";
import type { Tap, TapCall, TapEvent } from "./tap.js";

const HEARTBEAT_MS = 15_000;
/** A code the app asked for is used at once (the app opens the link it got). */
export const APP_CODE_MS = 60_000;
const MAX_CODES = 32;

export const DEBUG_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The screenshot arguments a look passes on. */
const LOOK_ARGS = ["view", "camera", "source", "width", "height", "labels", "grid", "axes"] as const;

const random = (n: number) => randomBytes(n).toString("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** One-time codes and the debug tokens they were traded for, in memory. */
export class DebugAccess {
  private readonly codes: { code: string; until: number | null; printed: boolean }[] = [];
  private readonly tokens = new Set<string>();

  constructor(
    private readonly now: () => number,
    /** Called with a fresh printed code when the last one was used. */
    private readonly printed: (code: string) => void,
  ) {}

  /** A code good for one trade: until `ms` from now, or (null) until it is used. */
  mint(ms: number | null, printed = false): string {
    const code = random(18);
    this.codes.push({ code, until: ms === null ? null : this.now() + ms, printed });
    // Codes nobody used do not pile up: the oldest of the app's go first.
    while (this.codes.length > MAX_CODES) {
      const i = this.codes.findIndex((c) => !c.printed);
      this.codes.splice(i < 0 ? 0 : i, 1);
    }
    return code;
  }

  /** A debug token for a code in force (which is then used up), or null. */
  trade(code: string): string | null {
    const t = this.now();
    for (let i = this.codes.length - 1; i >= 0; i--) if (this.codes[i]!.until !== null && this.codes[i]!.until! <= t) this.codes.splice(i, 1);
    const i = this.codes.findIndex((c) => same(c.code, code));
    if (i < 0) return null;
    const [used] = this.codes.splice(i, 1);
    const token = random(32);
    this.tokens.add(token);
    if (used!.printed) this.printed(this.mint(null, true));
    return token;
  }

  accepts(token: string | null): boolean {
    return token !== null && this.tokens.has(token);
  }
}

export interface DebugOptions {
  readonly version: string;
  readonly tap: Tap;
  /** The relay, or null while it does not run (the MCP SDK is missing). */
  readonly relay: () => Relay | null;
  readonly relayProblem: () => string | null;
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

export interface Debug {
  /** A request under /debug (server.ts checked Host, and that an Origin, if any, is the bridge's own). */
  handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, auth: string | null): Promise<void>;
  /** A link that opens the debug window once: printed (good until used) or for the app (good for a minute). */
  link(origin: string, forApp: boolean): string;
  close(): void;
}

const json = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text), ...headers });
  res.end(text);
};
const refuse = (res: http.ServerResponse, status: number, message: string) => json(res, status, { error: { code: status === 401 ? "auth" : "malformed", message } });

/** A call's reply with its pictures put back: the data, or `dropped` once the tap's cap let it go. */
function withPictures(c: TapCall): unknown {
  const r = c.result;
  if (!isRecord(r) || !Array.isArray(r["content"])) return r;
  return {
    ...r,
    content: r["content"].map((b: unknown) => {
      if (!isRecord(b) || typeof b["picture"] !== "number") return b;
      const { picture, ...rest } = b;
      const p = c.pictures[picture as number];
      return p?.data != null ? { ...rest, data: p.data } : { ...rest, dropped: "the debug window's picture cap let it go" };
    }),
  };
}

/** The calls of one session (or all) as a JSON transcript for a bug report: arguments, replies with their pictures. */
export function transcript(tap: Tap, version: string, session: string | null, now: number): unknown {
  const calls = tap.list().filter((c) => session === null || c.session === session);
  const ids = new Set(calls.map((c) => c.session));
  return {
    format: "nuocad-mcp-transcript",
    version: 1,
    bridge: version,
    exportedAt: new Date(now).toISOString(),
    // What the relay's initialize sends (relay.ts): the default instructions and the view tools'.
    instructions: `${defaultInstructions()}\n${VIEW_INSTRUCTIONS}`,
    sessions: tap
      .sessionList()
      .filter((s) => ids.has(s.id) || s.id === session)
      .map((s) => ({ id: s.id, client: s.client, startedAt: new Date(s.startedAt).toISOString(), closedAt: s.closedAt === null ? null : new Date(s.closedAt).toISOString() })),
    calls: calls.map((c) => ({
      seq: c.seq,
      at: new Date(c.at).toISOString(),
      session: c.session,
      method: c.method,
      target: c.target,
      params: c.params,
      status: c.status,
      ms: c.ms,
      revision: c.revision,
      ...(c.error ? { error: c.error } : { result: withPictures(c) }),
    })),
  };
}

export function createDebug(o: DebugOptions): Debug {
  const now = o.now ?? (() => Date.now());
  let origin = "";
  const access = new DebugAccess(now, (code) => o.log(`MCP debug window (opens once): ${origin}/debug#code=${code}`));
  const streams = new Set<() => void>();

  const page = (res: http.ServerResponse, type: string, body: string) => {
    res.writeHead(200, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-store",
      "Content-Security-Policy": DEBUG_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  };

  /** A small JSON object body (at most 1 KB), or null. */
  const readSmall = (req: http.IncomingMessage): Promise<Record<string, unknown> | null> =>
    new Promise((resolve) => {
      const parts: Buffer[] = [];
      let n = 0;
      req.on("data", (c: Buffer) => {
        n += c.length;
        if (n <= 1024) parts.push(c);
      });
      req.on("end", () => {
        try {
          const v: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
          resolve(n <= 1024 && isRecord(v) ? v : null);
        } catch {
          resolve(null);
        }
      });
      req.on("error", () => resolve(null));
    });

  const events = (res: http.ServerResponse) => {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const relay = o.relay();
    write("hello", {
      version: o.version,
      relay: relay ? { available: true, ...relay.status() } : { available: false, problem: o.relayProblem() ?? "the MCP relay is not running", linked: false, sessions: 0 },
      sessions: o.tap.sessionList(),
      calls: o.tap.list().map((c) => o.tap.summary(c)),
    });
    const offTap = o.tap.subscribe((e: TapEvent) => (e.kind === "call" ? write("call", e.call) : write("session", e.session)));
    const offRelay = relay?.subscribe((e: RelayEvent) => (e.kind === "status" ? write("status", e.status) : write("changed", { what: e.what }))) ?? (() => undefined);
    const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
    const stop = () => {
      clearInterval(beat);
      offTap();
      offRelay();
      streams.delete(end);
    };
    const end = () => {
      stop();
      res.end();
    };
    streams.add(end);
    res.on("close", stop);
  };

  return {
    link(at, forApp) {
      origin = origin || at;
      return `${at}/debug#code=${access.mint(forApp ? APP_CODE_MS : null, !forApp)}`;
    },

    async handle(req, res, url, auth) {
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /debug" || route === "GET /debug/") return page(res, "text/html", DEBUG_PAGE_HTML);
      if (route === "GET /debug/page.js") return page(res, "text/javascript", debugPageScript());
      if (route === "GET /debug/page.css") return page(res, "text/css", DEBUG_PAGE_CSS);
      if (route === "POST /debug/session") {
        const body = await readSmall(req);
        const code = typeof body?.["code"] === "string" ? body["code"] : null;
        const token = code === null ? null : access.trade(code);
        if (!token) return refuse(res, 401, "This debug link was used already or expired: open the debug window again from NuoCAD (Preferences › Compute › Agent access) or from the link the bridge printed last.");
        o.log("MCP debug window opened");
        return json(res, 200, { token });
      }
      if (!access.accepts(auth)) return refuse(res, 401, "The bridge does not know this debug window (it restarted): open the debug window again from NuoCAD or from the link the bridge printed.");
      if (route === "GET /debug/events") return events(res);
      if (route === "GET /debug/agent-view") {
        const relay = o.relay();
        if (!relay) return json(res, 200, { available: false, problem: o.relayProblem() ?? "the MCP relay is not running" });
        try {
          return json(res, 200, { available: true, at: now(), ...(await relay.agentView()) });
        } catch (e) {
          return json(res, 200, { available: false, problem: errorText(e) });
        }
      }
      if (route === "POST /debug/look") {
        // The debug window's own look (pane 3): a screenshot from a camera of its own (relay.ts DEBUG_SESSION), which
        // moves neither the user's view nor an agent's camera, and is not tapped.
        const relay = o.relay();
        if (!relay) return refuse(res, 503, o.relayProblem() ?? "the MCP relay is not running");
        const body = await readSmall(req);
        if (!body) return refuse(res, 400, "a look is a JSON object of screenshot's arguments");
        const args = Object.fromEntries(LOOK_ARGS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
        try {
          return json(res, 200, { at: now(), result: await relay.look(args) });
        } catch (e) {
          return refuse(res, 502, errorText(e));
        }
      }
      const call = /^\/debug\/calls\/(\d+)$/.exec(url.pathname);
      if (req.method === "GET" && call) {
        const c = o.tap.get(Number(call[1]));
        if (!c) return refuse(res, 404, "that call is no longer kept (the debug window keeps the last 500)");
        const { pictures, ...rest } = c;
        return json(res, 200, { ...rest, summary: o.tap.summary(c), pictures: pictures.map((p) => ({ mimeType: p.mimeType, bytes: p.bytes, dropped: p.data === null })) });
      }
      const pic = /^\/debug\/calls\/(\d+)\/pictures\/(\d+)$/.exec(url.pathname);
      if (req.method === "GET" && pic) {
        const p = o.tap.get(Number(pic[1]))?.pictures[Number(pic[2])];
        if (!p || p.data === null) return refuse(res, 404, "that picture is no longer kept");
        const bytes = Buffer.from(p.data, "base64");
        // The type came from the tab: only a picture's is served as such.
        const type = /^image\/(png|jpeg|webp|gif)$/.test(p.mimeType) ? p.mimeType : "application/octet-stream";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Length": bytes.length });
        return void res.end(bytes);
      }
      if (route === "GET /debug/transcript") {
        const session = url.searchParams.get("session");
        const day = `${new Date(now()).toISOString().slice(0, 19).replace(/:/g, "-")}Z`;
        return json(res, 200, transcript(o.tap, o.version, session, now()), { "Content-Disposition": `attachment; filename="nuocad-mcp-${day}.json"` });
      }
      if (route === "GET /debug/calls-file") {
        // The session's calls as a calls file for tests/sessions/ (callsExport.ts).
        const session = url.searchParams.get("session");
        const day = `${new Date(now()).toISOString().slice(0, 19).replace(/:/g, "-")}Z`;
        return json(res, 200, callsFileOf(o.tap.list(), session, new Date(now()).toISOString()), { "Content-Disposition": `attachment; filename="nuocad-mcp-${day}.calls.json"` });
      }
      return refuse(res, 404, `nothing at ${route}`);
    },

    close() {
      for (const end of [...streams]) end();
    },
  };
}
