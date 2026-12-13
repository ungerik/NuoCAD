// A recorded session from a script (docs/plans/2026-11-18-construction-replay.md, the corpus under tests/sessions/):
// a calls file lists the mutations the UI would send, each with its intent, and recording sends them through the
// runtime as the app does, on a fixed clock and randomness, so the same calls give the same log byte for byte. A call
// may name what an earlier call made: a string `$<n>` is the step id call n made (its `feature`), `$<n>.<path>` a value
// of its result (`$2.created.curves.0`). A call marked `refused` must be refused with that error code, and lands nothing.
//
// A demo (demos/, "Feature demos" in that plan) is a calls file with a `title`: it also names its `group` and `order`
// for the gallery, gives every call a `say` (the caption shown while the step plays), and shows only what works, so no
// call is `refused`.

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
  /** A demo's name in the gallery ("Sketch basics"); a calls file with a title is a demo. */
  readonly title?: string;
  /** A demo's feature group ("Sketch drawing"), and its place among the demos. */
  readonly group?: string;
  readonly order?: number;
  readonly calls: readonly {
    readonly call: OpCall;
    readonly intent: string;
    readonly refused?: string;
    /** A demo's caption for the step: a sentence or two on what it does, shown while it plays. */
    readonly say?: string;
  }[];
}

/** Whether a calls file is a demo: it has a title. */
export function isDemo(file: CallsFile): boolean {
  return file.title !== undefined;
}

/** What makes a demo's calls file unfit, or null: a demo names its title, group and order, captions every call, and
 *  refuses none (a demo shows what works; refusals belong to tests/sessions/). */
export function demoProblem(file: CallsFile): string | null {
  const text = (v: unknown) => typeof v === "string" && v.trim() !== "";
  if (!text(file.title)) return "a demo's title is a non-empty string";
  if (!text(file.group)) return "a demo names its group";
  if (typeof file.order !== "number" || !Number.isFinite(file.order)) return "a demo names its order, a number";
  if (!text(file.description)) return "a demo has a description";
  for (const [i, c] of file.calls.entries()) {
    if (c.refused !== undefined) return `call ${i} ("${c.intent}") is refused: a demo shows only what works`;
    if (!text(c.say)) return `call ${i} ("${c.intent}") has no say: a demo captions every step`;
  }
  return null;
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

export type Recorded = { readonly ok: true; readonly log: string } | { readonly ok: false; readonly what: string };

/** Sends the calls through a fresh runtime and answers the log they wrote, or the first call that did not do what the
 *  file says (refused when it should land, landed when it should be refused, or built a failed step), or what makes a
 *  demo unfit (demoProblem). */
export function recordCalls(kernel: GeometryKernel, solver: SketchSolver, file: CallsFile): Recorded {
  const unfit = isDemo(file) ? demoProblem(file) : null;
  if (unfit) return { ok: false, what: unfit };
  const rt = new CadRuntime(kernel, solver, recordingOptions());
  const results: (OpResult | null)[] = [];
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
  return { ok: true, log: serializeLog(rt.ops.entries(), SAVED) };
}
