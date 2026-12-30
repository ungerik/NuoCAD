// The context every tool runs in (docs/plans/2026-11-22-mcp-library.md, principle 3): the runtime reached only through
// the protocol, so one tool list serves a runtime in process, one in the host's worker (a RuntimeClient over a port), the
// open browser tab, and one on a server. It knows the protocol and nothing of CAD.

import type { ErrorBase, Result } from "../ops/errors.js";
import type { OpResult, State } from "../ops/cadops.js";
import type { CommandDescription, CommandSummary, OpCall, Pushed, Request, Response } from "../runtime/protocol.js";
import type { RuntimeSession } from "../runtime/runtime.js";

/** Anything that answers protocol requests: a RuntimeClient, or the adapter toolContext makes for a CadRuntime. */
export interface RuntimeEndpoint {
  request(req: Request): Promise<Response>;
  /** What the runtime pushes unasked; absent for an endpoint that pushes nothing. */
  onPush?(listen: (p: Pushed) => void): () => void;
}

/** The adapter over a CadRuntime: an endpoint whose session the context owns and ends. */
interface OwnedEndpoint extends RuntimeEndpoint {
  close(): void;
}

/** A runtime called in process: CadRuntime's request, connect and disconnect. */
export interface InProcessRuntime {
  handle(req: Request, session?: RuntimeSession): Response;
  /** handle(), which gets over a crash of the kernel (CadRuntime.request). Without it a crash is the end of every solid. */
  request?(req: Request, session?: RuntimeSession): Response | Promise<Response>;
  /** Answers what takes no turn among the design's requests (CadRuntime.aside), else null. Without it no file is
   *  converted: Blender files, zips and glTF in several files are not read, nor are solidcraft designs. */
  aside?(req: Request, session?: RuntimeSession): Promise<Response> | null;
  connect(push?: (p: Pushed) => void): RuntimeSession;
  disconnect(session: RuntimeSession): void;
}

/** What a mutation carries: why, the revision it was decided on, and its id. */
export interface ToolMeta {
  readonly intent: string;
  readonly expectedRevision: number;
  readonly operationId: string;
}

/** A read's value and the revision it answered for. */
export interface ReadAnswer {
  readonly value: unknown;
  readonly revision: number;
}

export interface ToolContext {
  /** A protocol request, as it is. */
  request(req: Request): Promise<Response>;
  /** A read-only command by id. */
  read(id: string, params?: unknown): Promise<Result<ReadAnswer>>;
  /** A mutating command by id (through the runtime's `execute`). */
  execute(id: string, params: Record<string, unknown>, meta: ToolMeta): Promise<Result<OpResult>>;
  /** A mutation the protocol names otherwise (amend, retract, resolve, undo, redo). */
  mutate(call: OpCall, meta: ToolMeta): Promise<Result<OpResult>>;
  /** The document's state. */
  state(): Promise<Result<State>>;
  /** The commands the runtime lists, kept per registration count (a push of a new count drops them); `fresh` asks the
   *  runtime again (a tool does, before refusing an id it does not find: the push may not have arrived yet). */
  commands(fresh?: boolean): Promise<readonly CommandSummary[]>;
  describe(id: string): Promise<Result<CommandDescription>>;
  check(id: string, params: unknown): Promise<Result<unknown>>;
  /** Meta for a mutation of a host tool: the revision this context saw last, and a fresh operationId. */
  meta(intent: string, expectedRevision?: number): ToolMeta;
  /** The revision this context saw last (a read, a mutation, a push), or 0 before any. */
  readonly revision: number;
  /** The MCP session a call came from, when the host knows it (the bridge's relay names it, so the agent canvas keeps a
   *  camera per agent); absent otherwise. */
  readonly session?: string;
  /** Calls `listen` when the runtime says another client changed the document or a command was registered. */
  onPush(listen: (p: Pushed) => void): () => void;
  /** Done with the context: it stops listening for pushes, and over a CadRuntime in process it ends the session it
   *  opened (a RuntimeClient stays the host's to close). Build one context per runtime and keep it, or dispose each. */
  dispose(): void;
}

export interface ToolContextOptions {
  /** Mints the operationId a mutation gets when the caller sends none. Default: `mcp-<random>-<n>`. */
  readonly operationId?: () => string;
}

/** The context over a runtime in process (a CadRuntime, as its own session) or over a RuntimeClient. */
export function toolContext(runtime: InProcessRuntime | RuntimeEndpoint, options: ToolContextOptions = {}): ToolContext {
  const owned = "handle" in runtime ? inProcess(runtime) : null;
  const endpoint: RuntimeEndpoint = owned ?? (runtime as RuntimeEndpoint);
  const listeners = new Set<(p: Pushed) => void>();
  let revision = 0;
  let cached: { registry: number; list: readonly CommandSummary[] } | null = null;
  let next = 0;
  const prefix = Math.random().toString(36).slice(2, 8);
  const mint = options.operationId ?? (() => `mcp-${prefix}-${++next}`);
  const failed = (r: Response): ErrorBase =>
    r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry; if it fails again, report it", sideEffects: "unknown", context: {} };
  // Within one document the revision only grows, so an answer that arrives after a newer push cannot move it back. A
  // replacement (Open, New) starts the count anew: a push names the document it is for, and an Open or New of this
  // context's own sets the revision outright (the document's number is unknown here until the next push names it).
  let document: number | null = null;
  const seen = (rev: number): void => {
    revision = Math.max(revision, rev);
  };
  const replaced = (rev: number, doc: number | null): void => {
    revision = rev;
    document = doc;
  };
  const stopPushes = endpoint.onPush?.((p) => {
    // How far this client's own doc.open of a solidcraft file is: nothing a listener reads again.
    if (p.kind === "design.converting") return;
    // The design and its revision are what they were.
    if (p.kind === "kernel.restarted") return;
    if (p.kind === "revision") {
      if (p.document === document) seen(p.revision);
      else replaced(p.revision, p.document);
    }
    if (p.kind === "commands.changed") cached = null;
    for (const listen of listeners) listen(p);
  });
  const mutate = async (call: OpCall, meta: ToolMeta): Promise<Result<OpResult>> => {
    const r = await endpoint.request({ kind: "apply", mutation: { call, intent: meta.intent, expectedRevision: meta.expectedRevision, operationId: meta.operationId } });
    if (r.kind !== "applied") return { ok: false, error: failed(r) };
    seen(r.revision);
    return r.ok ? { ok: true, value: r.result } : { ok: false, error: r.error };
  };
  return {
    async request(req) {
      const r = await endpoint.request(req);
      // A document this context opened or created starts its own revisions.
      if (req.kind === "open" && r.kind === "opened" && r.ok) replaced(r.snapshot.state.revision, null);
      if (req.kind === "new" && r.kind === "snapshot") replaced(r.snapshot.state.revision, null);
      if (req.kind === "mutate" && r.kind === "mutated") seen(r.snapshot.state.revision);
      if (req.kind === "apply" && r.kind === "applied") seen(r.revision);
      return r;
    },
    async read(id, params) {
      const r = await endpoint.request({ kind: "read", id, params: params ?? {} });
      if (r.kind !== "read") return { ok: false, error: failed(r) };
      if (!r.ok) return r;
      seen(r.revision);
      return { ok: true, value: { value: r.value, revision: r.revision } };
    },
    execute: (id, params, meta) => mutate({ op: "execute", id, params }, meta),
    mutate,
    async state() {
      const r = await endpoint.request({ kind: "state" });
      if (r.kind !== "state") return { ok: false, error: failed(r) };
      seen(r.state.revision);
      return { ok: true, value: r.state };
    },
    async commands(fresh = false) {
      if (cached && !fresh) return cached.list;
      const r = await endpoint.request({ kind: "commands" });
      if (r.kind !== "commands") throw new Error(failed(r).what);
      cached = { registry: r.registry, list: r.list };
      return r.list;
    },
    async describe(id) {
      const r = await endpoint.request({ kind: "describe", id });
      if (r.kind !== "described") return { ok: false, error: failed(r) };
      return r.ok ? { ok: true, value: r.command } : r;
    },
    async check(id, params) {
      const r = await endpoint.request({ kind: "check", id, params });
      if (r.kind !== "checked") return { ok: false, error: failed(r) };
      return r.ok ? { ok: true, value: r.params } : r;
    },
    meta: (intent, expectedRevision) => ({ intent, expectedRevision: expectedRevision ?? revision, operationId: mint() }),
    get revision() {
      return revision;
    },
    onPush(listen) {
      listeners.add(listen);
      return () => void listeners.delete(listen);
    },
    dispose() {
      stopPushes?.();
      listeners.clear();
      owned?.close();
    },
  };
}

/** A CadRuntime as an endpoint: a session of its own, so the meshes it is sent and the pushes it gets are its own. */
function inProcess(runtime: InProcessRuntime): OwnedEndpoint {
  const listeners = new Set<(p: Pushed) => void>();
  const session = runtime.connect((p) => queueMicrotask(() => listeners.forEach((l) => l(p))));
  return {
    request: async (req) => {
      // An adapter made before `aside` was: it converts nothing, and a mesh file goes in as it is.
      if (req.kind === "file.convert" && !runtime.aside) return { kind: "file.converted", ok: true, kept: true };
      return (await runtime.aside?.(req, session)) ?? runtime.request?.(req, session) ?? runtime.handle(req, session);
    },
    onPush(listen) {
      listeners.add(listen);
      return () => void listeners.delete(listen);
    },
    close() {
      listeners.clear();
      runtime.disconnect(session);
    },
  };
}
