// The tap (docs/plans/2026-12-18-agent-views.md, step V1): every tool call and resource read an agent makes through
// nuocad-bridge's relay, as the agent got it, for the MCP debug window (debug.ts). The bridge is the one place every
// call passes, so the tap shows what MCP clients received, not what the tab meant to send, and it keeps working while
// the tab reloads or is closed. In memory only: the last `maxCalls` calls, their pictures within `maxPictureBytes`
// (the oldest pictures go first, their calls stay). Nothing is written to disk.

import { isRecord } from "../util/json.js";

/** The agent client of an MCP session, as its initialize named it. */
export interface TapClient {
  readonly name: string;
  readonly version: string;
}

export interface TapSession {
  readonly id: string;
  readonly client: TapClient | null;
  readonly startedAt: number;
  closedAt: number | null;
}

/** A picture of a reply, kept beside it: the reply's content block names it by `picture` (its index here). */
export interface TapPicture {
  readonly mimeType: string;
  /** null once the cap dropped it. */
  data: string | null;
  readonly bytes: number;
}

export interface TapCall {
  readonly seq: number;
  readonly at: number;
  readonly session: string | null;
  readonly method: string;
  /** tools/call: the tool's name; resources/read: the URI. */
  readonly target: string;
  /** The tool's arguments, or the read's params. */
  readonly params: unknown;
  status: "running" | "done" | "failed";
  ms: number | null;
  /** The reply as the agent got it, each image's data replaced by `{picture: i}`. */
  result: unknown;
  /** A JSON-RPC error the agent got in place of a result. */
  error: { readonly code: number | null; readonly message: string } | null;
  /** The design's revision in the tab before and after the call, when the tab said. */
  revision: { readonly before: number; readonly after: number } | null;
  pictures: TapPicture[];
  /** The reply's JSON in bytes, without its pictures: what the agent read. */
  replyBytes: number | null;
}

/** A call as the debug window lists it: what fits in a row, without arguments or reply. */
export interface TapSummary {
  readonly seq: number;
  readonly at: number;
  readonly session: string | null;
  readonly method: string;
  readonly target: string;
  /** The command a read, execute or file call ran (its `id` argument), or a batch's first. */
  readonly command: string | null;
  readonly intent: string | null;
  readonly status: TapCall["status"];
  readonly ms: number | null;
  /** The refusal's code when the reply is one (`isError`), "error" for a JSON-RPC error. */
  readonly refused: string | null;
  readonly revision: TapCall["revision"];
  readonly pictures: number;
  readonly replyBytes: number | null;
}

export type TapEvent =
  | { readonly kind: "call"; readonly call: TapSummary }
  | { readonly kind: "session"; readonly session: TapSession };

export interface TapOptions {
  readonly maxCalls?: number;
  readonly maxPictureBytes?: number;
  readonly now?: () => number;
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The command a call ran and the intent it gave, from its arguments. */
function commandOf(params: unknown): { command: string | null; intent: string | null } {
  if (!isRecord(params)) return { command: null, intent: null };
  const steps = Array.isArray(params["steps"]) ? params["steps"] : null;
  const first = steps && isRecord(steps[0]) ? steps[0] : null;
  return { command: str(params["id"]) ?? str(first?.["id"]), intent: str(params["intent"]) ?? str(first?.["intent"]) };
}

function refusedOf(c: TapCall): string | null {
  if (c.error) return "error";
  if (!isRecord(c.result) || c.result["isError"] !== true) return null;
  const s = c.result["structuredContent"];
  const e = isRecord(s) && isRecord(s["error"]) ? s["error"] : s;
  return (isRecord(e) ? str(e["code"]) : null) ?? "error";
}

/** The reply with each image block's (or blob's) data moved out into pictures. */
function takePictures(result: unknown): { result: unknown; pictures: TapPicture[] } {
  const pictures: TapPicture[] = [];
  if (!isRecord(result) || !Array.isArray(result["content"])) return { result, pictures };
  const content = result["content"].map((b: unknown) => {
    if (!isRecord(b) || b["type"] !== "image" || typeof b["data"] !== "string") return b;
    const { data, ...rest } = b;
    pictures.push({ mimeType: str(b["mimeType"]) ?? "application/octet-stream", data, bytes: Buffer.byteLength(data, "base64") });
    return { ...rest, picture: pictures.length - 1 };
  });
  return { result: { ...result, content }, pictures };
}

export class Tap {
  private readonly calls: TapCall[] = [];
  private readonly sessions = new Map<string, TapSession>();
  private readonly listeners = new Set<(e: TapEvent) => void>();
  private seq = 0;
  private pictureBytes = 0;
  private readonly maxCalls: number;
  private readonly maxPictureBytes: number;
  private readonly now: () => number;

  constructor(o: TapOptions = {}) {
    this.maxCalls = o.maxCalls ?? 500;
    this.maxPictureBytes = o.maxPictureBytes ?? 64 * 1024 * 1024;
    this.now = o.now ?? (() => Date.now());
  }

  /** Calls `listen` with each call as it starts and ends, and each session as it opens and closes. */
  subscribe(listen: (e: TapEvent) => void): () => void {
    this.listeners.add(listen);
    return () => this.listeners.delete(listen);
  }

  private emit(e: TapEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        // a reader that broke does not stop the others
      }
    }
  }

  /** A session opened, or (again, once its initialize named it) its client. */
  sessionOpened(id: string, client: TapClient | null): void {
    const s: TapSession = { id, client, startedAt: this.sessions.get(id)?.startedAt ?? this.now(), closedAt: null };
    this.sessions.set(id, s);
    this.emit({ kind: "session", session: s });
  }

  sessionClosed(id: string): void {
    const s = this.sessions.get(id);
    if (!s || s.closedAt !== null) return;
    s.closedAt = this.now();
    this.emit({ kind: "session", session: s });
  }

  /** A call that starts now; `end` records how it ended. */
  begin(session: string | null, method: string, target: string, params: unknown): TapCall {
    const c: TapCall = { seq: ++this.seq, at: this.now(), session, method, target, params, status: "running", ms: null, result: null, error: null, revision: null, pictures: [], replyBytes: null };
    this.calls.push(c);
    while (this.calls.length > this.maxCalls) {
      const old = this.calls.shift()!;
      for (const p of old.pictures) if (p.data !== null) this.pictureBytes -= p.bytes;
    }
    // A session's calls outlive it in the list; a session with none left is forgotten.
    const live = new Set(this.calls.map((x) => x.session));
    for (const [id, s] of this.sessions) if (s.closedAt !== null && !live.has(id)) this.sessions.delete(id);
    this.emit({ kind: "call", call: this.summary(c) });
    return c;
  }

  /** How a call ended. `open`: the agent got this reply (the refusal Running) while the call goes on, so it stays
   *  running until its own reply ends it. */
  end(c: TapCall, how: { result: unknown; revision?: TapCall["revision"]; open?: boolean } | { error: { code: number | null; message: string } }): void {
    if (c.status !== "running") return;
    if ("result" in how && how.open) {
      c.result = how.result;
      this.emit({ kind: "call", call: this.summary(c) });
      return;
    }
    c.ms = this.now() - c.at;
    if ("error" in how) {
      c.status = "failed";
      c.error = how.error;
    } else {
      c.status = "done";
      const { result, pictures } = takePictures(how.result);
      c.result = result;
      c.pictures = pictures;
      c.revision = how.revision ?? null;
      c.replyBytes = Buffer.byteLength(JSON.stringify(result) ?? "");
      // A call that left the list while it ran (maxCalls newer ones began) keeps no pictures: nothing would count them off.
      if (this.calls.includes(c)) {
        this.pictureBytes += pictures.reduce((n, p) => n + p.bytes, 0);
        this.dropPictures();
      } else for (const p of pictures) p.data = null;
    }
    this.emit({ kind: "call", call: this.summary(c) });
  }

  /** The oldest pictures go until the rest fit the cap. */
  private dropPictures(): void {
    for (const c of this.calls) {
      if (this.pictureBytes <= this.maxPictureBytes) return;
      for (const p of c.pictures) {
        if (p.data === null) continue;
        p.data = null;
        this.pictureBytes -= p.bytes;
        if (this.pictureBytes <= this.maxPictureBytes) return;
      }
    }
  }

  summary(c: TapCall): TapSummary {
    const { command, intent } = c.method === "tools/call" ? commandOf(c.params) : { command: null, intent: null };
    return {
      seq: c.seq,
      at: c.at,
      session: c.session,
      method: c.method,
      target: c.target,
      command,
      intent,
      status: c.status,
      ms: c.ms,
      refused: c.status === "running" ? null : refusedOf(c),
      revision: c.revision,
      pictures: c.pictures.length,
      replyBytes: c.replyBytes,
    };
  }

  /** The calls kept, oldest first. */
  list(): readonly TapCall[] {
    return this.calls;
  }

  get(seq: number): TapCall | undefined {
    return this.calls.find((c) => c.seq === seq);
  }

  sessionList(): readonly TapSession[] {
    return [...this.sessions.values()];
  }

  /** What the tap holds now, for a status line. */
  stats(): { calls: number; pictureBytes: number } {
    return { calls: this.calls.length, pictureBytes: this.pictureBytes };
  }
}
