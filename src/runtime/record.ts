// A recorded session from a script (docs/plans/2026-11-18-construction-replay.md, the corpus under tests/sessions/):
// a calls file lists the mutations the UI would send, each with its intent, and recording sends them through the
// runtime as the app does, on a fixed clock and randomness, so the same calls give the same log byte for byte. A call
// may name what an earlier call made: a string `$<n>` is the step id call n made (its `feature`), `$<n>.<path>` a value
// of its result (`$2.created.curves.0`). A call marked `refused` must be refused with that error code, and lands nothing.
// Images a canvas shows are given as `assets` (base64), put into the design's asset store before the first call as the
// app's Insert Canvas does (`asset.add`); a call names one by its asset name, `assets/<sha256>.<ext>`.
// A read (an export, a query) may sit between the calls as `{"read": <id>, "params", "intent"}`: it runs on the design as
// it stands there and lands nothing; `refused` names the code it must be refused with, and `expect` values its result
// must hold (each key given, recursively; a list item by item, of the same length). Its result is no `$<n>`.

import type { GeometryKernel } from "../kernel/types.js";
import type { OpResult, OpsOptions } from "../ops/cadops.js";
import type { SketchSolver } from "../sketch/solver.js";
import { serializeLog } from "../log/file.js";
import { substituteRefs } from "../ops/refs.js";
import type { OpCall } from "./protocol.js";
import { CadRuntime } from "./runtime.js";

export interface CallsFile {
  /** What the session builds and which behaviour it covers, for whoever reads the corpus. */
  readonly description: string;
  readonly calls: readonly (RecordedCall | RecordedRead)[];
  /** Images (PNG or JPEG bytes, base64) put into the design's asset store before the first call. */
  readonly assets?: readonly string[];
}

/** A mutation of a calls file: what the UI would send, with its intent; `refused`: the code it must be refused with. */
export interface RecordedCall {
  readonly call: OpCall;
  readonly intent: string;
  readonly refused?: string;
}

/** A read of a calls file (file.save_mesh, inspect.measure…): run where it stands, landing nothing. */
export interface RecordedRead {
  readonly read: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly intent: string;
  readonly refused?: string;
  /** Values the result must hold. */
  readonly expect?: Readonly<Record<string, unknown>>;
}

/** Where `got` departs from `want` (every key of `want`, recursively; lists item by item and of one length), or null. */
export function departure(want: unknown, got: unknown, at = ""): string | null {
  if (Array.isArray(want)) {
    if (!Array.isArray(got) || got.length !== want.length) return `${at || "/"}: expected a list of ${want.length}, got ${JSON.stringify(got)?.slice(0, 80)}`;
    for (let i = 0; i < want.length; i++) {
      const d = departure(want[i], got[i], `${at}/${i}`);
      if (d) return d;
    }
    return null;
  }
  if (want !== null && typeof want === "object") {
    if (got === null || typeof got !== "object" || Array.isArray(got)) return `${at || "/"}: expected an object, got ${JSON.stringify(got)?.slice(0, 80)}`;
    for (const [k, w] of Object.entries(want)) {
      const d = departure(w, (got as Record<string, unknown>)[k], `${at}/${k}`);
      if (d) return d;
    }
    return null;
  }
  return Object.is(want, got) ? null : `${at || "/"}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)?.slice(0, 80)}`;
}

/** The clock and randomness a recording runs on: 2026-01-01, one second per reading; a seeded generator. */
export function recordingOptions(): OpsOptions {
  let t = Date.UTC(2026, 0, 1);
  let seed = 7;
  return {
    now: () => (t += 1000),
    random: () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31),
  };
}

/** The time a recorded log's header names. */
const SAVED = "2026-01-01T00:00:00.000Z";

/** A recording's log and the assets its canvas steps name (to save beside the log in the project file). */
export type Recorded =
  | { readonly ok: true; readonly log: string; readonly assets: Readonly<Record<string, Uint8Array>> }
  | { readonly ok: false; readonly what: string };

/** Sends the calls through a fresh runtime and answers the log they wrote, or the first call that did not do what the
 *  file says (refused when it should land, landed when it should be refused, or built a failed step). */
export function recordCalls(kernel: GeometryKernel, solver: SketchSolver, file: CallsFile): Recorded {
  const rt = new CadRuntime(kernel, solver, recordingOptions());
  const results: (OpResult | null)[] = [];
  for (const [i, b64] of (file.assets ?? []).entries()) {
    const r = rt.handle({ kind: "asset.add", bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) });
    if (r.kind !== "asset.added" || !r.ok) return { ok: false, what: `asset ${i}: ${r.kind === "asset.added" && !r.ok ? r.error.what : `the runtime answered ${r.kind}`}` };
  }
  for (const [i, c] of file.calls.entries()) {
    if ("read" in c) {
      const r = rt.handle({ kind: "read", id: c.read, params: c.params ?? {} });
      if (r.kind !== "read") return { ok: false, what: `read ${i} ("${c.intent}"): the runtime answered ${r.kind}${r.kind === "failed" ? `: ${r.error.what}` : ""}` };
      results.push(null);
      if (c.refused) {
        if (r.ok) return { ok: false, what: `read ${i} ("${c.intent}") answered; the file says it is refused with ${c.refused}` };
        if (r.error.code !== c.refused) return { ok: false, what: `read ${i} ("${c.intent}") was refused with ${r.error.code}, not ${c.refused}: ${r.error.what}` };
        continue;
      }
      if (!r.ok) return { ok: false, what: `read ${i} ("${c.intent}") was refused: ${r.error.code}: ${r.error.what}` };
      const off = c.expect ? departure(c.expect, r.value) : null;
      if (off) return { ok: false, what: `read ${i} ("${c.intent}") answered otherwise than the file expects at ${off}` };
      continue;
    }
    let call: OpCall;
    try {
      call = substituteRefs(c.call, results as unknown as (Record<string, unknown> | null)[]) as OpCall;
    } catch (e) {
      return { ok: false, what: `call ${i} ("${c.intent}"): ${e instanceof Error ? e.message : String(e)}` };
    }
    const r = rt.handle({ kind: "mutate", mutation: { call, intent: c.intent, expectedRevision: rt.ops.getState().revision } });
    if (r.kind !== "mutated") return { ok: false, what: `call ${i} ("${c.intent}"): the runtime answered ${r.kind}${r.kind === "failed" ? `: ${r.error.what}` : ""}` };
    if (c.refused) {
      if (r.ok) return { ok: false, what: `call ${i} ("${c.intent}") landed; the file says it is refused with ${c.refused}` };
      if (r.error.code !== c.refused) return { ok: false, what: `call ${i} ("${c.intent}") was refused with ${r.error.code}, not ${c.refused}: ${r.error.what}` };
      results.push(null);
      continue;
    }
    if (!r.ok) return { ok: false, what: `call ${i} ("${c.intent}") was refused: ${r.error.code}: ${r.error.what}` };
    const ev = r.result.evaluation;
    if (ev.status === "failed") return { ok: false, what: `call ${i} ("${c.intent}") landed a failed step: ${ev.error?.what ?? ""}` };
    results.push(r.result);
  }
  const log = rt.handle({ kind: "log" });
  return { ok: true, log: serializeLog(rt.ops.entries(), SAVED), assets: log.kind === "log" ? log.assets : {} };
}
