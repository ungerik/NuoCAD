// A recorded session from a script (docs/plans/2026-11-18-construction-replay.md, the corpus under tests/sessions/):
// a calls file lists the mutations the UI would send, each with its intent, and recording sends them through the
// runtime as the app does, on a fixed clock and randomness, so the same calls give the same log byte for byte. A call
// may name what an earlier call made: a string `$<n>` is the step id call n made (its `feature`), `$<n>.<path>` a value
// of its result (`$2.created.curves.0`). A call marked `refused` must be refused with that error code, and lands nothing.
// Images a canvas shows are given as `assets` (base64), put into the design's asset store before the first call as the
// app's Insert Canvas does (`asset.add`); a call names one by its asset name, `assets/<sha256>.<ext>`.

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
  readonly calls: readonly { readonly call: OpCall; readonly intent: string; readonly refused?: string }[];
  /** Images (PNG or JPEG bytes, base64) put into the design's asset store before the first call. */
  readonly assets?: readonly string[];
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
