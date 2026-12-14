// The compute host's plumbing (compute/types.ts): a run's deadline (the caller's cancel, a whole-run limit and an idle
// limit as one AbortSignal), a server-sent events reader over a fetch body, capped body reads and base64. Only what
// browsers, Node and Electron all have: fetch streams, AbortController, TextDecoder, setTimeout.

import { ComputeError } from "./errors.js";

export type StopReason = "cancelled" | "timeout" | "idle";

/** One AbortSignal for a run: aborted by the caller's signal, after `timeoutMs`, or after `idleMs` without `touch()`.
 *  `reason` says which; `dispose()` clears the timers (always call it). */
export class Deadline {
  private readonly ctl = new AbortController();
  private total: ReturnType<typeof setTimeout> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private readonly unlink: () => void;
  reason: StopReason | null = null;

  constructor(
    outer: AbortSignal | undefined,
    timeoutMs: number,
    private readonly idleMs: number,
  ) {
    const stopOuter = () => this.stop("cancelled");
    if (outer?.aborted) this.stop("cancelled");
    outer?.addEventListener("abort", stopOuter);
    this.unlink = () => outer?.removeEventListener("abort", stopOuter);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) this.total = setTimeout(() => this.stop("timeout"), timeoutMs);
  }

  get signal(): AbortSignal {
    return this.ctl.signal;
  }

  /** Data arrived: the idle limit starts again (it starts with the first touch, so a queue may wait). */
  touch(): void {
    if (this.idle !== null) clearTimeout(this.idle);
    if (Number.isFinite(this.idleMs) && this.idleMs > 0 && !this.reason) this.idle = setTimeout(() => this.stop("idle"), this.idleMs);
  }

  stop(reason: StopReason): void {
    if (this.reason) return;
    this.reason = reason;
    this.ctl.abort();
  }

  dispose(): void {
    if (this.total !== null) clearTimeout(this.total);
    if (this.idle !== null) clearTimeout(this.idle);
    this.unlink();
  }

  /** Throws the cancel or timeout error when the run was stopped. */
  check(): void {
    if (this.reason === "cancelled") throw new ComputeError("cancelled", "Cancelled.");
    if (this.reason) throw new ComputeError("timeout", this.reason === "idle" ? "The provider stopped answering mid-way. Try again." : "The run took longer than its limit. Try again.", { retryable: true });
  }
}

export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
}

/** The events of a text/event-stream body (the WHATWG rules: `event:`, `data:` lines joined by newlines, `id:`, comments
 *  and blank-line dispatch). `onBytes` is called on every chunk (a keep-alive comment counts). Lines over `maxLine`
 *  characters are refused, and so are events whose `data:` lines add up to more, so a server cannot grow a buffer
 *  without end. */
export async function* sseEvents(body: ReadableStream<Uint8Array>, onBytes?: (n: number) => void, maxLine = 16 * 2 ** 20): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let event = "", data: string[] = [], size = 0, id: string | undefined;
  const dispatch = (): SseEvent | null => {
    if (!data.length && !event) return null;
    const e: SseEvent = { event: event || "message", data: data.join("\n"), ...(id !== undefined ? { id } : {}) };
    event = "";
    data = [];
    size = 0;
    return e;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        onBytes?.(value.length);
        buf += decoder.decode(value, { stream: true });
      }
      if (done) buf += decoder.decode();
      let nl: number;
      while ((nl = buf.search(/\r\n|\r|\n/)) >= 0) {
        // A CR at the end of a chunk may be the first half of a CRLF: wait for the next chunk.
        if (buf[nl] === "\r" && nl === buf.length - 1 && !done) break;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + (buf[nl] === "\r" && buf[nl + 1] === "\n" ? 2 : 1));
        if (line === "") {
          const e = dispatch();
          if (e) yield e;
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") {
          size += value.length + 1;
          if (size > maxLine) throw new ComputeError("malformed", "The provider sent a stream event too long to read.");
          data.push(value);
        }
        else if (field === "id") id = value;
      }
      if (buf.length > maxLine) throw new ComputeError("malformed", "The provider sent a stream line too long to read.");
      if (done) {
        const e = dispatch();
        if (e) yield e;
        return;
      }
    }
  } finally {
    reader.releaseLock();
    // A consumer that stops early (an error event, a cancel) leaves nothing open behind it.
    await body.cancel().catch(() => undefined);
  }
}

/** A body's text, refused past `cap` bytes. */
export async function readCapped(res: Response, cap: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let n = 0, out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) {
      await reader.cancel().catch(() => undefined);
      throw new ComputeError("too_large", `The provider's answer is over ${Math.round(cap / 2 ** 20)} MB.`);
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(b: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  if (i < b.length) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : "=") + "=";
  }
  return out;
}

/** Base64 (standard or URL alphabet, padded or not) to bytes; null for anything else. */
export function fromBase64(s: string): Uint8Array | null {
  const clean = s.replace(/[\s=]+$/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (i + k < clean.length ? B64.indexOf(clean[i + k]!) : 0));
    const n = (v[0]! << 18) | (v[1]! << 12) | (v[2]! << 6) | v[3]!;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** `{Authorization: Bearer …}` for a token, or nothing. */
export function bearer(token: string): Record<string, string> {
  return token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {};
}
