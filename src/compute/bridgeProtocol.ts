// The wire between the app and `nuocad-bridge` (docs/compute-bridge.md): JSON over HTTP on 127.0.0.1, server-sent events
// for a job's progress. Shared by the bridge (src/bridge/server.ts) and its client (compute/bridgeClient.ts).
//
//   GET    /v1/health            {ok, name, version, paired}; with the token also `adapters`
//   POST   /v1/pair              {code} → {token}             (the code the bridge printed; once, short-lived)
//   POST   /v1/jobs              {kind, input} → {id, adapter, status}
//   GET    /v1/jobs/:id          the job's state (and its result or error once it ended)
//   GET    /v1/jobs/:id/events   text/event-stream: `status`, `progress`, then `result` or `error`; history first
//   DELETE /v1/jobs/:id          cancel (a running subprocess is killed)
//
// `svg.vectorize`'s input on the wire: {image_base64, temperature?, max_tokens?}; its result {svg, meta}.

import type { ComputeErrorCode } from "./errors.js";
import type { Progress } from "./types.js";

export const BRIDGE_NAME = "nuocad-bridge";
/** The name the desktop app's MCP listener answers with (/v1/health, /mcp/status; step EL6 of the electron-edition
 *  plan): the bridge's /mcp and /mcp/status, served by the app itself, with no pairing and no compute jobs. */
export const DESKTOP_NAME = "nuocad-desktop";
/** A header an MCP client sends with its initialize: `no` keeps the session off the bridge's own CAD runtime (V10 of
 *  the agent-views plan), so with no tab linked it answers Unavailable. nuocad-mcp sends it: it has a design of its own. */
export const HEADLESS_HEADER = "X-NuoCAD-Headless";
/** What a tab tells the relay changed in it: the design, the command list, the user's selection, or that the user did
 *  something (the feed of the agent-views plan's V12). */
export const TAB_EVENTS = ["revision", "commands", "selection", "user"] as const;
export type TabEvent = (typeof TAB_EVENTS)[number];
/** The port design.md gives the local MCP listener: the bridge serves compute and (later) MCP on one port. */
export const DEFAULT_BRIDGE_PORT = 8765;
export const DEFAULT_BRIDGE_URL = `http://127.0.0.1:${DEFAULT_BRIDGE_PORT}`;
/** Ports the bridge tries from its config's when that one is taken, the first included (V9 of the agent-views plan);
 *  the app looks for it among the same ones. */
export const BRIDGE_PORT_RANGE = 10;

/** Whether `port` is a valid non-privileged TCP port (1024..65535). */
export function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface AdapterHealth {
  readonly name: string;
  readonly type: "openai-chat" | "subprocess";
  readonly kinds: readonly string[];
  /** "ready": it answered a check; "unreachable": it did not; "configured": nothing to check before a run. */
  readonly status: "ready" | "unreachable" | "configured";
  readonly detail?: string;
  readonly queued: number;
  readonly running: number;
}

export interface HealthReply {
  readonly ok: true;
  readonly name: typeof BRIDGE_NAME;
  readonly version: string;
  /** Whether the request carried a token the bridge accepts. */
  readonly paired: boolean;
  readonly adapters?: readonly AdapterHealth[];
  /** The MCP relay (src/bridge/relay.ts), for a paired caller: whether it runs, whether a tab holds the agent link, and
   *  how many agent sessions are open. */
  readonly mcp?: { readonly available: boolean; readonly linked: boolean; readonly sessions: number };
}

export interface JobReply {
  readonly id: string;
  readonly kind: string;
  readonly adapter: string;
  readonly status: JobStatus;
  readonly progress?: Progress | null;
  readonly result?: unknown;
  readonly error?: WireError | null;
}

export interface WireError {
  readonly code: ComputeErrorCode;
  readonly message: string;
}

/** One event on /v1/jobs/:id/events. */
export type JobEvent =
  | { readonly event: "status"; readonly data: { readonly status: JobStatus; readonly position?: number } }
  | { readonly event: "progress"; readonly data: Progress }
  | { readonly event: "result"; readonly data: unknown }
  | { readonly event: "error"; readonly data: WireError };

export const ERROR_CODES: readonly ComputeErrorCode[] = ["not_configured", "auth", "quota", "cold", "timeout", "cancelled", "malformed", "network", "unsupported", "too_large", "server"];
