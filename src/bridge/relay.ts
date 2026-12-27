// nuocad-bridge's MCP relay (docs/design.md "Local MCP in browser and Electron"; docs/plans/2026-12-18-agent-views.md,
// step V0): a local agent (Claude Code, Codex) speaks MCP over Streamable HTTP at /mcp, and the relay forwards its tool
// and resource requests to the one NuoCAD tab linked to it, which runs NuoCAD's tools against its own design. The relay
// knows routing, not CAD.
//
// The tab's link, as GATE-LOCAL-BRIDGE settled it (scripts/gates/local-bridge/README.md): the tab holds
// GET /v1/tab/requests open, an event stream down which each request comes, and posts each answer to
// POST /v1/tab/answers; POST /v1/tab/events tells the relay the design or the command list changed. The tab's token is
// the one pairing gave (the bridge's checks are server.ts's); the agent's is the client credential (mcpToken.ts).
//
// What the gate taught, kept here:
//   - tools/list always answers NuoCAD's real tools, linked or not: Codex does not follow tools/list_changed, and an
//     error from tools/list loses the server for a client's whole session. Without a tab the list is the one the last
//     tab sent (kept in the bridge's state directory), or the package's own before any tab linked; a call then answers
//     Unavailable. A mutation is never queued for a tab that comes back.
//   - One tab holds the link; another is refused unless it asks to take over.
//   - A tab that goes mid-request answers Unavailable with its side effects unknown: the agent reads the state before
//     calling again. So does a resource read the tab does not answer in time; a tool call answers Running (V7, below).
//   - Claude Code never ends its session, so the relay keeps at most `maxSessions` and closes the least recently used.
//
// Step V1 adds the tap (tap.ts): each tool call and resource read, as the agent got it, with the revision the tab
// reports around it, for the MCP debug window (debug.ts), which also reads here what an agent sees now (agentView).
//
// Step V7 adds long calls (mcp/longCalls.ts), after upstream's control channel: a tool call the tab has not answered
// within its wait (60 s, an hour for `batch`) answers the refusal Running and keeps running; the relay keeps its reply
// for the session's `pending`, refuses the session's further design changes Busy until it lands, forwards `cancel`
// (and MCP's notifications/cancelled) to the tab, and lists every outstanding call in `running`. The relay answers
// these three tools itself.
//
// The desktop edition (docs/plans/2026-12-20-electron-edition.md, step EL6, the agent-views plan's V6) runs this relay
// in its main process: its window is the tab, linked over IPC instead of /v1/tab/ (`link`, which both take), and it has
// no headless runtime (design.md: a closed window answers an explicit MCP error). Every request a link is sent has an
// upper bound (`maxCallMs`): one whose answer never comes (lost, or refused for its size) settles Unavailable, side
// effects unknown, instead of holding its session Busy for good.
//
// Step V10 (owner's decision 7) gives the relay a headless runtime of its own (`headless`, loaded on the first call that
// needs it): a session that calls while no tab is linked works on that runtime's design instead of answering
// Unavailable, and moves to the tab once one links, as long as it changed nothing there (no change landed, no file
// opened), upstream's rule. A session that did design work headless stays there for the rest of the session, and its
// next reply after a tab links says so. A session that has reached the tab (a call or a read the tab answered) never goes
// back to the headless design: when the tab goes (a reload), its calls answer Unavailable as before V10, so it never
// reads or changes a design the user does not see in place of theirs. A client that sends `X-NuoCAD-Headless: no` with
// its initialize (nuocad-mcp, which has a headless design of its own) is the tab's from the start.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { HEADLESS_HEADER } from "../compute/bridgeProtocol.js";
import { clip, preview, type ErrorBase } from "../ops/errors.js";
import type { ToolContext } from "../mcp/context.js";
import { answerMcp, callToolResult, McpRequestError, readResource, resourceList, resourceTemplateList, type McpSurface } from "../mcp/dispatch.js";
import { matchTemplate, nuocadResources, type Resource } from "../mcp/resources.js";
import { appendNote, BATCH_WAIT_MS, busyRefusal, CALL_WAIT_MS, CANCEL_METHOD, changesDesign, formatWait, isLongCallTool, LONG_CALL_INSTRUCTIONS, LONG_CALL_TOOLS, mayHaveLanded, pendingAnswer, relayAnswer, relayRefusal, relayResult, runningRefusal, type CancelOutcome, type PendingCall } from "../mcp/longCalls.js";
import { listTools, refusal, type ToolAnnotations } from "../mcp/tool.js";
import { defaultInstructions, nuocadTools } from "../mcp/tools.js";
import { uiTools } from "../mcp/ui.js";
import { USER_INSTRUCTIONS, userResources, userTools } from "../mcp/user.js";
import { SCENE_TOOL, VIEW_INSTRUCTIONS, viewResources, viewTools } from "../mcp/view.js";
import { modelTools } from "../mcp/apps.js";
import { viewerResource } from "../mcp/app/resource.js";
import { errorText } from "../util/error.js";
import { isRecord } from "../util/json.js";
import type { Tap, TapCall } from "./tap.js";

const HEARTBEAT_MS = 15_000;

export interface RelayOptions {
  readonly version: string;
  readonly log: (line: string) => void;
  /** How long a tool call waits for the tab before it answers Running (and keeps running), and other requests before
   *  they answer Unavailable. Default 60 s. */
  readonly timeoutMs?: number;
  /** How long a `batch` waits before it answers Running. Default an hour, as upstream waits for `engine.batch`. */
  readonly batchTimeoutMs?: number;
  /** How long a list (tools, resources, templates) waits for the tab before the kept list answers: shorter than an MCP
   *  client's own request and startup timeouts, which drop the server for the session when they pass. Default 5 s. */
  readonly listTimeoutMs?: number;
  /** Whether the token a tab linked with is still paired (`nuocad-bridge --unpair` empties the state file a running
   *  bridge reads): checked before each request goes down, so an unpaired tab runs nothing more. Absent: always. */
  readonly stillPaired?: (token: string | null) => boolean;
  /** The largest answer a tab may post. */
  readonly maxAnswerBytes: number;
  /** Where the tool list the last tab sent is kept, so an agent starting with no tab linked still lists the tools;
   *  null keeps it in memory only. */
  readonly toolsFile: string | null;
  /** MCP sessions kept at once; past it the least recently used is closed. Default 64. */
  readonly maxSessions?: number;
  /** Where each call is recorded for the debug window; none records nothing. */
  readonly tap?: Tap;
  /** A headless runtime's tools (V10), made on the first call with no tab linked; absent: such a call answers
   *  Unavailable. */
  readonly headless?: () => Promise<McpSurface>;
  /** The longest a request sent to the tab waits for its answer at all, past which it answers Unavailable, side effects
   *  unknown: longer than a batch's wait. Default `batchTimeoutMs` and 15 minutes. */
  readonly maxCallMs?: number;
  /** What the agent is told the linked peer is ("NuoCAD tab"; the desktop's "NuoCAD window"). */
  readonly peer?: string;
  /** Why a call answers Unavailable with nothing linked, and what to ask the user. */
  readonly noLink?: string;
}

/** Where the tab's end of a link sends what the relay tells it: a request, `hello`, `refused`, `unlinked`. */
export interface TabPort {
  send(event: "hello" | "request" | "refused" | "unlinked", data: unknown): void;
  /** Ends the link from the relay's side (the stream closes, the window is told). */
  end(): void;
}

/** A tab's or window's link, while it holds it: what the tab answers and tells comes in here. */
export interface TabLink {
  readonly id: string;
  /** The tab's answer to a request (`{id, result, revision?}` or `{id, error}`): whether one waited for it. */
  answer(body: unknown): boolean;
  /** Something changed in the tab (TAB_EVENTS); false for anything else. */
  event(changed: unknown): boolean;
  /** The link ended on the tab's side (its stream closed, the window reloaded or closed): its requests answer
   *  Unavailable at once. */
  close(why: string): void;
}

export interface RelayStatus {
  readonly linked: boolean;
  readonly sessions: number;
}

/** Where the tool list an agent gets now comes from: the linked tab, the list the last tab sent, or the package's own. */
export type ToolsFrom = "tab" | "kept" | "package";

/** A tool's answer as the agent would get it now, or why there is none (no tab is linked). */
export type ReadNow = { readonly result: unknown } | { readonly unavailable: string };

/** What an agent connecting now would see, for the debug window: the instructions, the tool list, and the answers of
 *  the read-only tools an agent starts with. */
export interface AgentView {
  readonly linked: boolean;
  readonly instructions: string;
  readonly tools: { readonly from: ToolsFrom; readonly list: readonly unknown[] };
  readonly reads: Readonly<Record<"get_state" | "get_history" | "list_commands", ReadNow>>;
}

/** What the debug window follows besides the calls: a tab linked or unlinked, a session count, the design changed. */
export type RelayEvent = { readonly kind: "status"; readonly status: RelayStatus } | { readonly kind: "changed"; readonly what: TabEvent };

export interface Relay {
  /** A request under /v1/tab/ from a paired tab (server.ts checked Host, Origin and the token). */
  tab(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void>;
  /** Links a tab through `port` (the desktop's window): null, with `refused` sent down it, when another holds the link
   *  and `takeover` is not asked. */
  link(port: TabPort, o?: { readonly token?: string | null; readonly takeover?: boolean }): TabLink | null;
  /** A request to /mcp from an agent that sent the client credential. */
  mcp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  status(): RelayStatus;
  agentView(): Promise<AgentView>;
  /** A screenshot for the debug window, from its own camera (DEBUG_SESSION): not tapped. */
  look(args: Record<string, unknown>): Promise<unknown>;
  subscribe(listen: (e: RelayEvent) => void): () => void;
  close(): Promise<void>;
}

/** What a tab tells the relay changed in its runtime. */
export const TAB_EVENTS = ["revision", "commands", "selection", "user"] as const;
export type TabEvent = (typeof TAB_EVENTS)[number];
const isTabEvent = (v: unknown): v is TabEvent => (TAB_EVENTS as readonly unknown[]).includes(v);

/** A tab's answer: the result, and the revision around a tool call when the tab says. A call that answered Running
 *  carries the answer it still gets (`later`), for the tap. */
interface Answer {
  readonly result: unknown;
  readonly revision: TapCall["revision"];
  readonly later?: Promise<Answer>;
}

interface Tab {
  readonly id: string;
  /** The bearer token the tab linked with. */
  readonly token: string | null;
  send(event: string, data: unknown): void;
  end(): void;
}

interface Waiting {
  readonly tabId: string;
  readonly method: string;
  resolve(v: Answer): void;
  reject(e: Error): void;
}

interface Session {
  readonly transport: StreamableHTTPServerTransport;
  readonly server: Server;
  /** The session's number in `running`, counted from 1 since the bridge started: no session id is shown. */
  readonly no: number;
  lastUsed: number;
  readonly subscribed: Set<string>;
  /** Its calls that answered Running, oldest first, until `pending` hands each reply over (or `cancel` removes it). */
  readonly pending: PendingCall[];
  /** Where its calls go (V10): nowhere yet ("new"), the tab ("tab", for good once reached), the relay's headless
   *  runtime while no tab is linked and it changed nothing there ("headless"), or that runtime for good, since it did
   *  ("pinned"). */
  where: "new" | "tab" | "headless" | "pinned";
  /** Its design-changing calls running on the headless runtime: it does not move to the tab while one may land. */
  changing: number;
  /** Its replies said it works headless, and (pinned) that a tab linked since. */
  toldHeadless: boolean;
  toldPinned: boolean;
}

/** A tool call sent to the tab and not answered yet, for `running`. */
interface Outstanding {
  readonly id: string;
  readonly session: string | null;
  readonly sessionNo: number | null;
  readonly tool: string;
  /** The command an `execute`, `read` or `file` call runs (a known id only); a batch's step count. */
  readonly command: string | null;
  readonly steps: number | null;
  readonly startedAt: number;
  waitedOut: boolean;
}

/** The tab did not answer: the request may or may not have run there. */
class TabUnavailable extends Error {
  constructor(
    message: string,
    readonly sideEffects: ErrorBase["sideEffects"],
  ) {
    super(message);
  }
}

/** An error the tab answered for a request (an unknown resource, say), with its JSON-RPC code when it gave one. */
class TabRefused extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message);
  }
}

const NO_TAB = "no NuoCAD tab is linked to the bridge: ask the user to open NuoCAD and turn on Agent access (Preferences › Compute)";
/** A request's upper bound past a batch's wait: the leeway for the tab's answer to land. */
const ANSWER_LEEWAY_MS = 15 * 60_000;

/** The server instructions the relay sends on initialize (shared with debug.ts's transcript export). */
export const RELAY_INSTRUCTIONS = `${defaultInstructions()}\n${VIEW_INSTRUCTIONS}\n${USER_INSTRUCTIONS}\n${LONG_CALL_INSTRUCTIONS}`;

/** The package's fallback tool set (default tools, views, ui and user), before any tab has linked. */
const fallbackTabTools = () => [...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null)];

/** The list an agent gets before any tab linked: NuoCAD's tools as the tab serves them (the view tools too), their
 *  command lists empty. */
async function packageTools(): Promise<unknown[]> {
  const noCommands = { commands: async () => [] } as unknown as ToolContext;
  return listTools(fallbackTabTools(), noCommands);
}

/** Sends a JSON response without caching. */
function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** Reads a JSON request body capped at `cap` bytes. */
function readJsonBody(req: http.IncomingMessage, cap: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let n = 0, done = false;
    req.on("data", (c: Buffer) => {
      if (done) return;
      n += c.length;
      if (n > cap) {
        done = true;
        req.resume();
        reject(new Error(`the body is over ${cap} bytes`));
      } else parts.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "null"));
      } catch {
        reject(new Error("the body is not JSON"));
      }
    });
    req.on("error", (e) => !done && ((done = true), reject(e)));
  });
}

/** The note appended to a headless session's reply based on where the session is and whether a tab is linked now. */
function headlessReplyNote(s: Session, first: boolean, tabLinkedNow: boolean): string | null {
  if (s.where === "pinned" && tabLinkedNow && !s.toldPinned) {
    s.toldPinned = true;
    return "A NuoCAD tab is linked now, but this session stays on the bridge's own design: it changed that design, which the tab does not have (and which ends when the bridge stops). Start a new session to work in the tab.";
  }
  if (s.where === "tab") {
    return "This answer comes from the bridge's own design: the session moved to the NuoCAD tab while it ran. Read again for the tab's design.";
  }
  if (first && !s.toldHeadless && !s.toldPinned) {
    s.toldHeadless = true;
    return tabLinkedNow
      ? "This answer comes from the bridge's own design: no NuoCAD tab was linked when the call came. One is now, and this session's next call goes there."
      : s.where === "pinned"
        ? "No NuoCAD tab is linked: this session works on the bridge's own design, which no tab shows, which other agents without a tab share, and which ends when the bridge stops. It changed that design, so it stays there; start a new session to work in a tab."
        : "No NuoCAD tab is linked: this session works on the bridge's own design, which no tab shows and which other agents without a tab share. When a tab links, the session moves there as long as it has changed nothing here.";
  }
  return null;
}

/** The session the debug window's own looks are answered for: its camera is its own, apart from every agent's. */
export const DEBUG_SESSION = "debug-window";

function readToolsFile(file: string | null): unknown[] | null {
  if (!file) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as { tools?: unknown };
    return Array.isArray(v.tools) && v.tools.every((t) => isRecord(t) && typeof t["name"] === "string") ? v.tools : null;
  } catch {
    return null;
  }
}

function writeToolsFile(file: string | null, tools: unknown[], log: (l: string) => void): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), tools }));
    fs.renameSync(tmp, file);
  } catch (e) {
    log(`could not keep the tool list in ${file}: ${errorText(e)}`);
  }
}

export function createRelay(options: RelayOptions): Relay {
  const { log } = options;
  const timeoutMs = options.timeoutMs ?? CALL_WAIT_MS;
  const batchTimeoutMs = options.batchTimeoutMs ?? BATCH_WAIT_MS;
  const listTimeoutMs = Math.min(options.listTimeoutMs ?? 5000, timeoutMs);
  const maxCallMs = options.maxCallMs ?? batchTimeoutMs + ANSWER_LEEWAY_MS;
  const peer = options.peer ?? "NuoCAD tab";
  const noLink = options.noLink ?? NO_TAB;
  const maxSessions = options.maxSessions ?? 64;
  // The resources' URIs and what changes them are the package's own, the same in every tab: subscriptions are kept here.
  const resources: readonly Resource[] = [...nuocadResources(), ...viewResources(null), ...userResources(null)];
  // The live 3D view's HTML (V11) is the relay's own to serve, tab or none: the tab's bundle does not carry it.
  const appResources: readonly Resource[] = [viewerResource()];
  const ownPage = (uri: string) => appResources.some((r) => r.uri === uri);
  const instructions = RELAY_INSTRUCTIONS;
  let lastTools: unknown[] | null = readToolsFile(options.toolsFile);
  let tab: Tab | null = null;
  const waiting = new Map<string, Waiting>();
  const sessions = new Map<string, Session>();
  let sessionsOpened = 0;
  const outstanding = new Map<string, Outstanding>();
  // The package's own tools, by name: whether a call changes the design, when the tab's kept list does not say.
  const packageAnnotations = new Map<string, ToolAnnotations>(fallbackTabTools().map((t) => [t.name, t.annotations]));
  const changes = (name: string): boolean => {
    const kept = lastTools?.find((t): t is { name: string; annotations?: ToolAnnotations } => isRecord(t) && t["name"] === name);
    const annotations = kept ? kept.annotations : packageAnnotations.get(name);
    // A tool neither list names is taken to change the design: Busy errs on the side of nothing landing unseen.
    return annotations === undefined && !kept ? true : changesDesign({ name, ...(annotations ? { annotations } : {}) });
  };
  const tap = options.tap;
  const listeners = new Set<(e: RelayEvent) => void>();
  const emit = (e: RelayEvent) => {
    for (const l of listeners) l(e);
  };
  const status = (): RelayStatus => ({ linked: tab !== null, sessions: sessions.size });
  const statusChanged = () => emit({ kind: "status", status: status() });
  const dropSession = (id: string) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    tap?.sessionClosed(id);
    void s.server.close().catch(() => undefined);
    statusChanged();
  };

  const eachSession = (f: (s: Session) => Promise<void>) => {
    for (const s of sessions.values()) void f(s).catch(() => undefined);
  };
  const toolsChanged = () => eachSession((s) => s.server.sendToolListChanged());

  const unlink = (t: Tab, why: string) => {
    if (tab !== t) return;
    tab = null;
    log(`agent access: the ${peer} unlinked (${why})`);
    for (const [id, w] of waiting) {
      if (w.tabId !== t.id) continue;
      waiting.delete(id);
      w.reject(new TabUnavailable(`the ${peer} went away before it answered (${why})`, "unknown"));
    }
    toolsChanged();
    statusChanged();
  };

  /** Sends a request down the linked tab's stream, naming the MCP session it came from: its id, and what the tab
   *  answers, however long it takes (it rejects only when the tab goes). Throws TabUnavailable with no tab. */
  const send = (method: string, params: unknown, session?: string): { id: string; landed: Promise<Answer> } => {
    const t = tab;
    if (!t) throw new TabUnavailable(noLink, "none");
    if (options.stillPaired && !options.stillPaired(t.token)) {
      // Unpaired while linked: the link ends here, and the tab, connecting again, is told to pair.
      unlink(t, "its pairing was removed");
      t.end();
      throw new TabUnavailable(noLink, "none");
    }
    const id = randomUUID();
    const landed = new Promise<Answer>((resolve, reject) => {
      // The upper bound: an answer that never comes (lost, or refused for its size) settles the request all the same.
      const bound = setTimeout(() => {
        if (waiting.get(id)?.tabId !== t.id) return;
        waiting.delete(id);
        reject(new TabUnavailable(`the ${peer} did not answer within ${formatWait(maxCallMs)}`, "unknown"));
        // The tab is told to drop it if it still waits its turn: an agent that resends after this answer must not have
        // the change applied twice.
        if (method !== CANCEL_METHOD) void cancelInTab(id, session).catch(() => undefined);
      }, maxCallMs);
      bound.unref?.();
      const finish = <T>(f: (v: T) => void) => (v: T) => (clearTimeout(bound), f(v));
      waiting.set(id, { tabId: t.id, method, resolve: finish(resolve), reject: finish(reject) });
      t.send("request", { id, method, params, ...(session !== undefined ? { session } : {}) });
    });
    return { id, landed };
  };
  /** A request's answer within `waitMs`; past it the request is dropped and answers Unavailable, side effects unknown. */
  const forwardAnswer = async (method: string, params: unknown, session?: string, waitMs = timeoutMs): Promise<Answer> => {
    const { id, landed } = send(method, params, session);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Dropped here, so the upper bound's timer goes too.
        const w = waiting.get(id);
        waiting.delete(id);
        w?.reject(new TabUnavailable(`the ${peer} did not answer within ${formatWait(waitMs)}`, "unknown"));
        reject(new TabUnavailable(`the ${peer} did not answer within ${formatWait(waitMs)}`, "unknown"));
      }, waitMs);
    });
    try {
      return await Promise.race([landed, late]);
    } finally {
      clearTimeout(timer);
      landed.catch(() => undefined);
    }
  };
  /** A list's answer from the tab, waiting listTimeoutMs at most. */
  const forwardList = async (method: string): Promise<unknown> => (await forwardAnswer(method, {}, undefined, listTimeoutMs)).result;

  /** Forwards and records the call in the tap: the agent's answer, or the error it gets. */
  const tapped = async (session: string | undefined, method: string, target: string, params: unknown, answer: () => Promise<Answer>): Promise<unknown> => {
    const c = tap?.begin(session ?? null, method, target, params);
    try {
      const a = await answer();
      if (c && a.later) {
        // Answered Running: the row stays running until the reply lands, and then shows it.
        tap!.end(c, { result: a.result, revision: null, open: true });
        a.later.then(
          (l) => tap!.end(c, { result: l.result, revision: l.revision }),
          (e: unknown) => tap!.end(c, { error: { code: null, message: errorText(e) } }),
        );
      } else if (c) tap!.end(c, { result: a.result, revision: a.revision });
      return a.result;
    } catch (e) {
      if (c) {
        const m = asMcpError(e);
        tap!.end(c, { error: { code: m.code, message: m.message } });
      }
      throw e;
    }
  };

  /** The tool list an agent gets now, and where it comes from. Never an error (a client drops a server whose list
   *  failed for its whole session): the list the tab sent last still names the tools. */
  const toolList = async (): Promise<{ from: ToolsFrom; list: unknown[] }> => {
    if (tab) {
      try {
        const r = (await forwardList("tools/list")) as { tools?: unknown };
        if (Array.isArray(r?.tools)) {
          lastTools = r.tools;
          writeToolsFile(options.toolsFile, r.tools, log);
          return { from: "tab", list: r.tools };
        }
        log("agent access: the tab answered tools/list without a list; answering the list it sent last");
      } catch (e) {
        if (!(e instanceof TabUnavailable)) log(`agent access: the tab could not list its tools (${errorText(e)}); answering the list it sent last`);
      }
    }
    if (!lastTools) return { from: "package", list: await packageTools() };
    // With no tab the headless runtime answers, and a list kept from an older tab lacks the tools that came since.
    const names = new Set(lastTools.map((t) => (isRecord(t) ? t["name"] : undefined)));
    return { from: "kept", list: tab ? lastTools : [...lastTools, ...(await packageTools()).filter((t) => isRecord(t) && !names.has(t["name"]))] };
  };
  /** The tool list an agent gets: the tab's (or the kept one), and the relay's own long-call tools. */
  const agentTools = async (): Promise<{ from: ToolsFrom; list: unknown[] }> => {
    const l = await toolList();
    return { from: l.from, list: [...l.list, ...LONG_CALL_TOOLS] };
  };

  /** The Unavailable refusal of a call the tab cannot answer. */
  const unavailable = (name: string, e: TabUnavailable): Answer => ({
    result: callToolResult(
      refusal({
        code: "Unavailable",
        what: e.message,
        recovery: e.sideEffects === "none" ? `ask the user to open NuoCAD${peer === "NuoCAD tab" ? "" : "'s window"} and turn on Agent access, then call again` : "read the state (get_state, or get_operation with the operationId) before calling again: the change may have landed",
        sideEffects: e.sideEffects,
        context: { tool: name },
      }),
    ),
    revision: null,
  });

  /** Asks the tab to cancel a request it was sent: what it did, or null when it could not say. */
  const cancelInTab = async (id: string, session?: string): Promise<CancelOutcome | null> => {
    try {
      const r = (await forwardAnswer(CANCEL_METHOD, { id }, session, listTimeoutMs)).result;
      const o = isRecord(r) ? r["outcome"] : null;
      return o === "removed" || o === "stopped" || o === "running" || o === "unknown" ? o : null;
    } catch (e) {
      if (e instanceof TabUnavailable || e instanceof TabRefused) return null;
      throw e;
    }
  };

  /** A tool call's answer: the tab's, the Unavailable refusal when the tab cannot answer it, or, past its wait, the
   *  refusal Running while the call goes on (its reply is kept for the session's `pending`). A client's
   *  notifications/cancelled (`signal`) is passed on to the tab. */
  const callAnswer = async (name: string, args: unknown, session?: string, signal?: AbortSignal): Promise<Answer> => {
    let sent: ReturnType<typeof send>;
    try {
      sent = send("tools/call", { name, arguments: args }, session);
    } catch (e) {
      if (e instanceof TabUnavailable) return unavailable(name, e);
      throw e;
    }
    const { id } = sent;
    const s = session !== undefined ? sessions.get(session) : undefined;
    const a = isRecord(args) ? args : {};
    const o: Outstanding = {
      id,
      session: session ?? null,
      sessionNo: s?.no ?? null,
      tool: name,
      command: typeof a["id"] === "string" ? a["id"] : null,
      steps: Array.isArray(a["steps"]) ? a["steps"].length : null,
      startedAt: Date.now(),
      waitedOut: false,
    };
    outstanding.set(id, o);
    // What the tab answered, however late: a TabUnavailable (the tab went) as the Unavailable refusal.
    const landed = sent.landed.then(
      (r) => r,
      (e: unknown) => {
        if (e instanceof TabUnavailable) return unavailable(name, e);
        throw e;
      },
    );
    const onAbort = () => void cancelInTab(id);
    signal?.addEventListener("abort", onAbort, { once: true });
    void landed.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      outstanding.delete(id);
      signal?.removeEventListener("abort", onAbort);
    });
    const waitMs = name === "batch" ? batchTimeoutMs : timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<null>((r) => (timer = setTimeout(() => r(null), waitMs)));
    const first = await Promise.race([landed, waited]).finally(() => clearTimeout(timer));
    if (first) return first;
    o.waitedOut = true;
    const p: PendingCall = { id, tool: name, startedAt: o.startedAt, reply: null };
    s?.pending.push(p);
    const later = landed.then(
      (r) => r,
      // An error the tab answered in place of a result (a cancelled call's): the reply is a refusal naming it.
      (e: unknown): Answer => ({ result: relayRefusal({ code: "Internal", what: `${name}: ${errorText(e)}`, recovery: "read the state (get_state) before calling again", sideEffects: "unknown", context: { tool: name } }), revision: null }),
    );
    void later.then((r) => (p.reply = { result: r.result }));
    return { result: callToolResult(runningRefusal(id, name, waitMs, changes(name), peer)), revision: null, later };
  };

  /** The relay's own tools (`pending`, `cancel`, `running`), for the session that asks. */
  const longCall = async (name: string, args: Record<string, unknown>, session?: string): Promise<Answer> => {
    const s = session !== undefined ? sessions.get(session) : undefined;
    const done = (result: unknown): Answer => ({ result, revision: null });
    if (name === "running") {
      const now = Date.now();
      const list = [...outstanding.values()]
        .sort((x, y) => x.startedAt - y.startedAt)
        .map((o) => ({
          session: o.sessionNo,
          id: o.id,
          tool: o.tool,
          ...(o.command !== null ? { command: o.command } : {}),
          ...(o.steps !== null ? { steps: o.steps } : {}),
          running_s: Math.round((now - o.startedAt) / 100) / 10,
          waited_out: o.waitedOut,
          ...(session !== undefined && o.session === session ? { self: true } : {}),
        }));
      return done(relayAnswer({ running: list }));
    }
    const id = args["id"];
    if (id !== undefined && (typeof id !== "string" || !id)) {
      return done(relayRefusal({ code: "BadParams", what: `${name}: /id must be a call id a Running refusal named`, fix: "leave id out for this session's oldest", recovery: "call again with a fixed id", sideEffects: "none", context: { pointer: "/id", expected: "a call id a Running refusal named", got: preview(id) } }));
    }
    const list = s?.pending ?? [];
    const p = id === undefined ? list[0] : list.find((x) => x.id === id);
    const take = (x: PendingCall) => list.splice(list.indexOf(x), 1);
    if (!p && id !== undefined) {
      const shown = clip(id);
      const what = name === "cancel" ? `nothing to cancel: request ${shown} is not pending in this session` : `no call ${shown} is pending in this session`;
      return done(relayRefusal({ code: "BadParams", what, recovery: "call pending without an id for this session's oldest; a session sees only its own calls", sideEffects: "none", context: { pointer: "/id", expected: "a pending call id of this session", got: preview(id) } }));
    }
    const finished = (x: PendingCall | undefined, extra: Record<string, unknown> = {}) => {
      if (x?.reply) take(x);
      const a = pendingAnswer(x ?? null, Date.now());
      return done(relayResult({ ...extra, ...a.structured }, a.text, a.reply));
    };
    if (name === "pending") return finished(p);
    // cancel
    if (!p) return done(relayAnswer({ cancelled: null, note: "nothing to cancel: this session has no call pending" }));
    if (p.reply) return finished(p, { cancelled: null });
    const outcome = await cancelInTab(p.id, session);
    if (outcome === "removed" || outcome === "stopped") {
      if (list.includes(p)) take(p);
      const note = outcome === "removed" ? "cancelled: it waited its turn and never ran; nothing was applied" : "stopped: nothing of it was applied";
      return done(relayAnswer({ cancelled: p.id, tool: p.tool, outcome, note }));
    }
    if (p.reply) return finished(p, { cancelled: null });
    if (outcome === null) return done(relayRefusal({ code: "Unavailable", what: `the ${peer} did not answer the cancel of ${p.tool} (id ${p.id})`, recovery: "call pending: the call may still finish", sideEffects: "unknown", context: { pending: p.id, tool: p.tool } }));
    return done(
      relayRefusal({
        code: "Running",
        what: `${p.tool} (id ${p.id}) is already running in the ${peer} and cannot be cancelled: it will finish`,
        recovery: "call pending for its reply",
        sideEffects: "unknown",
        context: { pending: p.id, tool: p.tool, cancellable: false },
      }),
    );
  };

  /** A refusal for an agent: the tab's own JSON-RPC error, or an internal one naming why it failed. */
  const asMcpError = (e: unknown): McpError => {
    if (e instanceof McpError) return e;
    if (e instanceof TabRefused) return new McpError(e.code ?? ErrorCode.InternalError, e.message);
    if (e instanceof McpRequestError) return new McpError(e.code, e.message, e.data);
    return new McpError(ErrorCode.InternalError, e instanceof TabUnavailable ? `Unavailable: ${e.message}` : errorText(e));
  };

  // The headless runtime (V10), made once on first need; a start that failed is tried again on the next call.
  let headlessSurface: Promise<McpSurface> | null = null;
  const headlessNow = (): Promise<McpSurface> => (headlessSurface ??= options.headless!().catch((e: unknown) => ((headlessSurface = null), Promise.reject(e))));
  /** Whether a session's requests go to the headless runtime now: it did design work there (or may be doing it), or no
   *  tab is linked and it never reached one. */
  const headlessFor = (s: Session | undefined): boolean =>
    options.headless !== undefined && s !== undefined && (s.where === "pinned" || s.changing > 0 || (!tab && (s.where === "new" || s.where === "headless")));
  /** A session that changed nothing headless and is answered by the tab now (a tab linked since) stays with the tab from
   *  now on: a call or a read of it there shows it the tab's design, which it must not lose sight of. */
  const reachedTab = (s: Session | undefined): void => {
    if (s && (s.where === "new" || s.where === "headless")) s.where = "tab";
  };
  /** A tool call on the headless runtime, for session `s`: a change that lands there pins the session to it. */
  const headlessCall = async (name: string, args: unknown, s: Session, session: string): Promise<Answer> => {
    // Counted from the start, the runtime's first load (seconds) included: the session's other calls stay here too.
    const change = changes(name);
    const first = s.where === "new";
    if (change) s.changing++;
    let result: { isError?: boolean };
    try {
      let surface: McpSurface;
      try {
        surface = await headlessNow();
      } catch (e) {
        return unavailable(name, new TabUnavailable(`${NO_TAB}; the bridge's own CAD runtime did not start either (${errorText(e)})`, "none"));
      }
      result = (await answerMcp(surface, "tools/call", { name, arguments: args }, session)) as { isError?: boolean };
    } catch (e) {
      // Whether a change landed is unknown: the session stays with the design it may have changed.
      if (change) s.where = "pinned";
      throw e;
    } finally {
      if (change) s.changing--;
    }
    // A read that ran while the session reached the tab leaves it there: it never goes back to the headless design.
    // (A change keeps every call of its session here while it runs, so the session cannot have reached the tab.)
    if (s.where === "new" || s.where === "headless") s.where = change && mayHaveLanded(result) ? "pinned" : "headless";
    const note = headlessReplyNote(s, first, tab !== null);
    return { result: note ? appendNote(result, note) : result, revision: null };
  };

  /** The live 3D view's scene, from the design session `session` works on. The view asks once a second and the agent
   *  never sees the answer, so the call leaves the agent's session as it is: it does not move the session to a tab, takes
   *  no note meant for the agent ("this session moved…"), is never kept for `pending`, and stays out of the debug
   *  window, where a change shows in the call that made it. */
  const sceneCall = async (args: unknown, session: string | undefined): Promise<unknown> => {
    const params = { name: SCENE_TOOL, arguments: args };
    if (headlessFor(session !== undefined ? sessions.get(session) : undefined)) return answerMcp(await headlessNow(), "tools/call", params, session);
    try {
      return (await forwardAnswer("tools/call", params, session)).result;
    } catch (e) {
      if (e instanceof TabUnavailable) return unavailable(SCENE_TOOL, e).result;
      throw e;
    }
  };

  const mcpServer = (): Server => {
    const server = new Server(
      { name: "nuocad", version: options.version },
      { capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: false } }, instructions },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await agentTools()).list as [] }));
    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const name = req.params.name;
      const args = req.params.arguments ?? {};
      const session = extra.sessionId;
      const answer = (): Promise<Answer> => {
        if (isLongCallTool(name)) return longCall(name, args, session);
        const s = session !== undefined ? sessions.get(session) : undefined;
        if (headlessFor(s)) return headlessCall(name, args, s!, session!);
        // A session that worked headless and moves now hears so once, with the tab's first answer.
        const moved = s?.where === "headless";
        reachedTab(s);
        // Nothing lands unseen behind a call still running for this session: its design changes wait for it.
        const busy = session !== undefined ? sessions.get(session)?.pending.find((p) => !p.reply) : undefined;
        if (busy && changes(name)) return Promise.resolve({ result: callToolResult(busyRefusal(name, busy.id, busy.tool)), revision: null });
        if (!moved) return callAnswer(name, args, session, extra.signal);
        return callAnswer(name, args, session, extra.signal).then((a) => ({ ...a, result: appendNote(a.result, "This session moved to the NuoCAD tab, which linked since: it works on the design open there now, which the user sees.") }));
      };
      try {
        if (name === SCENE_TOOL) return (await sceneCall(args, session)) as { content: [] };
        return (await tapped(session, "tools/call", name, args, answer)) as { content: [] };
      } catch (e) {
        throw asMcpError(e);
      }
    });
    const listOr = (method: string, fallback: () => unknown) => async () => {
      if (!tab) return fallback();
      try {
        return await forwardList(method);
      } catch (e) {
        if (e instanceof TabUnavailable) return fallback();
        throw asMcpError(e);
      }
    };
    /** The relay's own app resources added to a resource list (the tab's, or the package's). */
    const withApps = (list: unknown) => {
      const l = isRecord(list) && Array.isArray(list["resources"]) ? (list["resources"] as unknown[]) : [];
      const own = resourceList(appResources).resources.filter((r) => !l.some((x) => isRecord(x) && x["uri"] === r.uri));
      return { ...(isRecord(list) ? list : {}), resources: [...l, ...own] };
    };
    const listResources = listOr("resources/list", () => resourceList(resources));
    server.setRequestHandler(ListResourcesRequestSchema, (async () => withApps(await listResources())) as unknown as () => Promise<{ resources: [] }>);
    server.setRequestHandler(ListResourceTemplatesRequestSchema, listOr("resources/templates/list", () => resourceTemplateList(resources)) as () => Promise<{ resourceTemplates: [] }>);
    server.setRequestHandler(ReadResourceRequestSchema, async (req, extra) => {
      try {
        // The live view's HTML is answered here, without the tab (its reads are no design reads: not tapped).
        if (ownPage(req.params.uri)) return (await readResource(appResources, req.params.uri, undefined as unknown as ToolContext)) as { contents: [] };
        const s = extra.sessionId !== undefined ? sessions.get(extra.sessionId) : undefined;
        const read = async (): Promise<Answer> => {
          if (headlessFor(s)) return { result: await answerMcp(await headlessNow(), "resources/read", req.params, extra.sessionId), revision: null };
          reachedTab(s);
          return forwardAnswer("resources/read", req.params);
        };
        return (await tapped(extra.sessionId, "resources/read", req.params.uri, req.params, read)) as { contents: [] };
      } catch (e) {
        throw asMcpError(e);
      }
    });
    const known = (uri: string) => ownPage(uri) || resources.some((r) => r.uri === uri || (r.uriTemplate !== undefined && matchTemplate(r.uriTemplate, uri) !== null));
    server.setRequestHandler(SubscribeRequestSchema, async (req, extra) => {
      if (!known(req.params.uri)) throw new McpError(ErrorCode.InvalidParams, `no resource ${req.params.uri}`);
      if (extra.sessionId) sessions.get(extra.sessionId)?.subscribed.add(req.params.uri);
      return {};
    });
    server.setRequestHandler(UnsubscribeRequestSchema, async (req, extra) => {
      if (extra.sessionId) sessions.get(extra.sessionId)?.subscribed.delete(req.params.uri);
      return {};
    });
    return server;
  };

  /** The tab's runtime changed: a new command list, or a design another client (the user) changed. */
  const changed = (what: TabEvent) => {
    emit({ kind: "changed", what });
    if (what === "commands") toolsChanged();
    eachSession(async (s) => {
      for (const uri of s.subscribed) {
        const r = resources.find((x) => x.uri === uri || (x.uriTemplate !== undefined && matchTemplate(x.uriTemplate, uri)));
        if (r?.changesWith?.includes(what)) await s.server.sendResourceUpdated({ uri });
      }
    });
  };

  /** An answer the tab gave for request `body.id`, if that request waits for tab `tabId`. */
  const settle = (tabId: string, body: unknown): boolean => {
    const b = isRecord(body) ? body : {};
    const w = typeof b["id"] === "string" ? waiting.get(b["id"]) : undefined;
    if (!w || w.tabId !== tabId) return false;
    waiting.delete(b["id"] as string);
    const err = isRecord(b["error"]) ? b["error"] : null;
    if (err) w.reject(new TabRefused(typeof err["message"] === "string" ? err["message"] : "the tab answered an error", typeof err["code"] === "number" ? err["code"] : null));
    else {
      const r = isRecord(b["revision"]) ? b["revision"] : null;
      const revision = r && Number.isInteger(r["before"]) && Number.isInteger(r["after"]) ? { before: r["before"] as number, after: r["after"] as number } : null;
      w.resolve({ result: b["result"], revision });
    }
    return true;
  };

  const link = (port: TabPort, o: { readonly token?: string | null; readonly takeover?: boolean } = {}): TabLink | null => {
    if (tab && !o.takeover) {
      port.send("refused", { reason: `another ${peer} holds the agent link: take over to move it here` });
      port.end();
      return null;
    }
    const t: Tab = { id: randomUUID(), token: o.token ?? null, send: (e, d) => port.send(e as "request", d), end: () => port.end() };
    if (tab) {
      const old = tab;
      old.send("unlinked", { reason: `another ${peer} took over the agent link` });
      unlink(old, `another ${peer} took over`);
      old.end();
    }
    tab = t;
    log(`agent access: a ${peer} linked`);
    statusChanged();
    // The pages this relay serves itself: the tab lists the tools that show one only where it is served.
    port.send("hello", { tabId: t.id, pages: appResources.map((r) => r.uri) });
    toolsChanged();
    return {
      id: t.id,
      answer: (body) => settle(t.id, body),
      event: (what) => {
        if (tab !== t || !isTabEvent(what)) return false;
        changed(what);
        return true;
      },
      close: (why) => unlink(t, why),
    };
  };

  return {
    link,

    async tab(req, res, url) {
      const route = `${req.method} ${url.pathname}`;
      if (route === "GET /v1/tab/requests") {
        const takeover = url.searchParams.get("takeover") === "1";
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
        const l = link({ send: (event, data) => void res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), end: () => res.end() }, { token, takeover });
        if (!l) return;
        const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
        res.on("close", () => {
          clearInterval(beat);
          l.close("its link closed");
        });
        return;
      }
      if (route === "POST /v1/tab/answers") {
        let body: unknown;
        try {
          body = await readJsonBody(req, options.maxAnswerBytes);
        } catch (e) {
          return sendJson(res, 413, { error: { code: "too_large", message: errorText(e) } });
        }
        const b = isRecord(body) ? body : {};
        if (typeof b["tabId"] !== "string" || !settle(b["tabId"], b)) return sendJson(res, 409, { error: { code: "malformed", message: "no request with that id waits for this tab (it timed out, or another tab took over)" } });
        return sendJson(res, 200, { ok: true });
      }
      if (route === "POST /v1/tab/events") {
        let body: unknown;
        try {
          body = await readJsonBody(req, 4096);
        } catch (e) {
          return sendJson(res, 400, { error: { code: "malformed", message: errorText(e) } });
        }
        const b = isRecord(body) ? body : {};
        if (!tab || b["tabId"] !== tab.id) return sendJson(res, 409, { error: { code: "malformed", message: "this tab does not hold the agent link" } });
        if (!isTabEvent(b["changed"])) return sendJson(res, 400, { error: { code: "malformed", message: `send {"tabId", "changed": ${TAB_EVENTS.map((x) => `"${x}"`).join(" | ")}}` } });
        changed(b["changed"]);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: { code: "server", message: `nothing at ${route}` } });
    },

    async mcp(req, res) {
      const header = req.headers["mcp-session-id"];
      const sid = Array.isArray(header) ? header[0] : header;
      if (sid !== undefined) {
        const s = sessions.get(sid);
        if (!s) return sendJson(res, 404, { jsonrpc: "2.0", error: { code: -32000, message: `no session ${sid}: initialize a new one` }, id: null });
        s.lastUsed = Date.now();
        return s.transport.handleRequest(req, res);
      }
      // No session yet: an initialize, which the transport checks itself; a transport that opened none is closed again.
      const server = mcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          // A client that keeps its session off the headless runtime (nuocad-mcp, which has a design of its own) is the
          // tab's from the start.
          const where = String(req.headers[HEADLESS_HEADER.toLowerCase()] ?? "").toLowerCase() === "no" ? "tab" : "new";
          sessions.set(id, { transport, server, no: ++sessionsOpened, lastUsed: Date.now(), subscribed: new Set(), pending: [], where, changing: 0, toldHeadless: false, toldPinned: false });
          // The client's name comes with the initialize this session answers next: recorded once it is known.
          tap?.sessionOpened(id, null);
          server.oninitialized = () => {
            const v = server.getClientVersion();
            if (v) tap?.sessionOpened(id, { name: v.name, version: v.version });
          };
          log(`agent access: an MCP client connected (${req.headers["user-agent"] ?? "no user agent"})`);
          while (sessions.size > maxSessions) dropSession([...sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]![0]);
          statusChanged();
        },
        onsessionclosed: (id) => dropSession(id),
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
      if (transport.sessionId === undefined || !sessions.has(transport.sessionId)) await server.close().catch(() => undefined);
    },

    status,

    async agentView() {
      // As a model sees them: the live 3D view's own tool is kept from it.
      const { from, list } = await agentTools();
      const tools = { from, list: modelTools(list) };
      const read = async (name: string, args: Record<string, unknown>): Promise<ReadNow> => {
        if (!tab) return { unavailable: noLink };
        try {
          return { result: (await callAnswer(name, args)).result };
        } catch (e) {
          return { unavailable: errorText(e) };
        }
      };
      const [state, history, commands] = await Promise.all([read("get_state", {}), read("get_history", {}), read("list_commands", {})]);
      return { linked: tab !== null, instructions, tools, reads: { get_state: state, get_history: history, list_commands: commands } };
    },

    async look(args) {
      return (await callAnswer("screenshot", args, DEBUG_SESSION)).result;
    },

    subscribe(listen) {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },

    async close() {
      if (tab) {
        const t = tab;
        unlink(t, "the bridge stopped");
        t.end();
      }
      const hs = headlessSurface;
      headlessSurface = null;
      if (hs) await hs.then((s) => s.context.dispose(), () => undefined);
      const all = [...sessions.values()];
      for (const id of sessions.keys()) tap?.sessionClosed(id);
      sessions.clear();
      listeners.clear();
      // Closing a session can wait on a client that never ends it (Claude Code): the bridge does not wait for those.
      await Promise.race([Promise.all(all.map((s) => s.server.close().catch(() => undefined))), new Promise((r) => setTimeout(r, 1000).unref?.())]);
    },
  };
}
