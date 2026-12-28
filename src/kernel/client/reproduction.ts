// SPDX-License-Identifier: MIT OR Apache-2.0
//
// A failure as one JSON file that fails the same way again (docs/kernel-api.md, "Reproduction files"; the format is
// kernel/api/src/reproduction.rs). What it needs besides the request are the bodies the request names. While the instance
// lives they are written as bytes. After a trap nothing can be written any more: a session that was traced has the requests
// that made them, and for one that was not the file says which bodies are missing.
//
// The file holds the user's geometry. Nothing here sends it anywhere.

import type { BodyId, Budget, Failure, Reproduction, Request, SavedCall, SavedRequest } from "../generated/api.js";
import { bodiesIn, keyOf, withBuffers, written } from "./crossing.js";
import type { KernelInstance, KernelResult, KernelSession } from "./instance.js";

const FORMAT = "nuocad-kernel-reproduction", VERSION = 1;

/** Everything a session was asked, for as long as it is traced. It keeps every file and mesh that a request held. */
export class Trace {
  private readonly calls: SavedCall[] = [];
  private freed: BodyId[] = [];
  /** How many calls there were when the session was closed. */
  private open = Infinity;

  get before(): readonly SavedCall[] {
    return this.calls;
  }

  /** Whether the last call came after the session was closed. */
  get late(): boolean {
    return this.calls.length > this.open;
  }

  /** The caller may go on using its object. */
  released({ session, serial }: BodyId): void {
    this.freed.push({ session, serial });
  }

  closed(): void {
    this.open = Math.min(this.open, this.calls.length);
  }

  ran(request: Request, budget: Budget, result: KernelResult<unknown>): void {
    const own = saved(request);
    // A request that was not sent did nothing to the session.
    if (!own) return;
    this.calls.push({ released: this.freed, request: own, deadlineMs: budget.deadlineMs ?? null, made: result.ok ? bodiesIn(result.value) : [], spent: result.ok ? result.spent : null });
    this.freed = [];
  }
}

function saved(request: Request): SavedRequest | null {
  const w = written(request);
  return "broken" in w ? null : { json: JSON.parse(w.text) as unknown, buffers: w.buffers.map(toBase64) };
}

/** The file for `failure`, which `request` just gave in `session`. `budget` is the one it ran with; a traced session knows it. */
export function reproductionOf(session: KernelSession, request: Request, failure: Failure, budget: Budget = {}): Reproduction {
  const all = session.trace?.before ?? [], own = saved(request);
  if (!own) throw new Error("the request was never sent: it holds a number that is not finite");
  if (session.trace?.late) throw new Error("the request came after its session was closed: a file is replayed in an open one");
  // The last call of the trace is the one that failed. Nothing is traced once the instance has ended.
  const last = all.at(-1), before = all.slice(0, -1);
  if (session.trace && JSON.stringify(last?.request) !== JSON.stringify(own)) throw new Error("the request is not the last one the session ran: a traced session's file is of its last request");
  const made = new Set(before.flatMap((c) => c.made).map(keyOf)), named = bodiesIn(request).filter((id) => !made.has(keyOf(id)));
  const bytes = (ids: readonly BodyId[]): Uint8Array | null => {
    const r = ids.length ? session.untraced({ op: "writeBodies", bodies: ids }) : null;
    return r?.ok ? r.value : null;
  };
  const single = named.filter((id) => bytes([id])), file = bytes(single);
  const deadlineMs = last ? last.deadlineMs : budget.deadlineMs ?? null;
  if (failure.kind.type === "stopped" && deadlineMs === null) throw new Error("the request was stopped at its deadline: the file needs the budget it had");
  // Together they can fail where each alone does not, as with too little memory.
  const ids = file ? single : [], missing = named.filter((id) => !ids.includes(id));
  return {
    format: FORMAT, version: VERSION, build: session.build, before, released: last?.released ?? [], request: own, deadlineMs,
    bodies: { ids, file: file ? toBase64(file) : "" }, missing, complete: !missing.length, failure,
  };
}

/** Runs a file's requests in a session of their own on `instance`, the last one as it failed, and answers what came of it. */
export function reproduce(instance: KernelInstance, r: Reproduction): KernelResult<unknown> {
  if (r.format !== FORMAT || r.version !== VERSION) throw new Error(`no reproduction file of version ${VERSION}: ${r.format} ${r.version}`);
  if (!r.complete) throw new Error(`the file lacks ${r.missing.length} of the bodies the request names`);
  const session = instance.open(), now = new Map<string, BodyId>();
  // Its bodies have other ids here. One that was made then and is not now ends the replay: its old id may be another body's.
  const then = new Set([...r.bodies.ids, ...r.before.flatMap((c) => c.made)].map(keyOf));
  const idNow = (id: BodyId): BodyId => {
    const is = now.get(keyOf(id));
    if (!is && then.has(keyOf(id))) throw new Error(`the replay went another way than the recorded session: body ${id.serial} was not made this time`);
    // One the session never had: it has to name nothing here either, and sessions count from 1.
    return is ?? { session: 0, serial: id.serial };
  };
  const made = (ids: readonly BodyId[], result: KernelResult<unknown>) => {
    if (result.ok) bodiesIn(result.value).forEach((id, i) => ids[i] && now.set(keyOf(ids[i]), id));
  };
  const release = (ids: readonly BodyId[]) => {
    for (const id of ids) {
      const is = now.get(keyOf(id));
      if (is) session.release(is);
    }
  };
  const run = ({ json, buffers }: SavedRequest, deadlineMs: number | null) =>
    session.run(renamed(withBuffers(structuredClone(json), buffers.map(fromBase64)), idNow) as Request, deadlineMs === null ? {} : { deadlineMs });
  try {
    if (r.bodies.ids.length) made(r.bodies.ids, session.run({ op: "readBodies", file: fromBase64(r.bodies.file) }));
    for (const call of r.before) {
      release(call.released);
      // A call that ended in time then may not on a slower computer, and its bodies are needed.
      made(call.made, run(call.request, call.spent ? null : call.deadlineMs));
    }
    release(r.released);
    // Nor did a deadline matter to a request that failed for another reason.
    return run(r.request, r.failure.kind.type === "stopped" ? r.deadlineMs : null);
  } finally {
    session.close();
  }
}

/** `value` with the ids the file calls bodies by exchanged for the ones they have now. */
function renamed(value: unknown, now: (id: BodyId) => BodyId): unknown {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) return value.map((x) => renamed(x, now));
  const { session, serial } = value as Partial<BodyId>;
  if (typeof session === "number" && typeof serial === "number") return now({ session, serial });
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renamed(v, now)]));
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  // In pieces: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
