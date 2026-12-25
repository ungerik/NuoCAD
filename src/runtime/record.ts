// A recorded session from a script (docs/plans/2026-11-18-construction-replay.md, the corpus under tests/sessions/):
// a calls file lists the mutations the UI would send, each with its intent, and recording sends them through the
// runtime as the app does, on a fixed clock and randomness, so the same calls give the same log byte for byte. A call
// may name what an earlier call made: a string `$<n>` is the step id call n made (its `feature`), `$<n>.<path>` a value
// of its result (`$2.created.curves.0`). A call marked `refused` must be refused with that error code, and lands nothing.
//
// A demo (demos/, "Feature demos" in that plan) is a calls file with a `title`: it also names its `group` and `order`
// for the gallery, gives every call a `say` (the caption shown while the step plays), and shows only what works, so no
// call is `refused`. Recording a demo also writes the session track a replay of it follows (demo-track.ts): its
// captions, tools, dialogs and clicks.
//
// Images a canvas shows and STEP and mesh files an import reads are given as `assets` (base64), put into the design's asset
// store before the first call as the app's Insert Canvas, Insert STEP and Insert Mesh do (`asset.add`); a call names one by its asset name,
// `assets/<sha256>.<ext>`.
// A read (an export, a query) may sit between the calls as `{"read": <id>, "params", "intent"}`: it runs on the design as
// it stands there and lands nothing; `refused` names the code it must be refused with, and `expect` values its result
// must hold (each key given, recursively; a list item by item, of the same length), naming earlier results by `$<n>`
// as its params do. Its result is no `$<n>`. A view
// read (`view.render`, `view.pick`, `view.apply`… src/view/headless.ts VIEW_READS) is answered as the `view` tool
// answers an agent without the app: a picture drawn in software from the recording's own camera, its label table
// what `expect` checks.
//
// An input step (`{"input": "ui.click", "params", "intent"}`, step V8 of docs/plans/2026-12-18-agent-views.md) is a
// person's click, drag, key or typed text, as the `ui` tool sends it (src/mcp/ui.ts): it needs the app, so a calls file
// with one replays in the browser lane (tests/browser-input.test.ts, its files in tests/sessions/browser/), not here.

import type { DisplayTessellation, GeometryKernel } from "../kernel/types.js";
import type { OpResult, OpsOptions } from "../ops/cadops.js";
import type { SketchSolver } from "../sketch/solver.js";
import { serializeLog } from "../log/file.js";
import { substituteRefs } from "../ops/refs.js";
import { featureList } from "../ui/shell/features.js";
import { demoTrack, picksOf, type DemoStep } from "./demo-track.js";
import type { OpCall, Snapshot } from "./protocol.js";
import { CadRuntime } from "./runtime.js";
import { errorText } from "../util/error.js";
import { HeadlessView, viewRead } from "../view/headless.js";

export interface CallsFile {
  /** What the session builds and which behaviour it covers, for whoever reads the corpus. */
  readonly description: string;
  /** A demo's name in the gallery ("Sketch basics"); a calls file with a title is a demo. */
  readonly title?: string;
  /** A demo's feature group ("Sketch drawing"), and its place among the demos. */
  readonly group?: string;
  readonly order?: number;
  readonly calls: readonly (RecordedCall | RecordedRead | RecordedInput)[];
  /** Images (PNG or JPEG bytes), STEP files and mesh files, base64, put into the design's asset store before the first
   *  call. */
  readonly assets?: readonly string[];
}

/** A mutation of a calls file: what the UI would send, with its intent; `refused`: the code it must be refused with. */
export interface RecordedCall {
  readonly call: OpCall;
  readonly intent: string;
  readonly refused?: string;
  /** A demo's caption for the step: a sentence or two on what it does, shown while it plays. */
  readonly say?: string;
}

/** A read of a calls file (file.save_mesh, inspect.measure…): run where it stands, landing nothing. */
export interface RecordedRead {
  readonly read: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly intent: string;
  readonly refused?: string;
  /** Values the result must hold. */
  readonly expect?: Readonly<Record<string, unknown>>;
  /** How far a number of the result may lie from `expect`'s (default 0: the same number). */
  readonly tolerance?: number;
}

/** A person's input in the app (V8): a `ui` tool input and its params, replayed only in the app. */
export interface RecordedInput {
  readonly input: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly intent: string;
}

/** Whether a calls file holds input steps, which replay only in the app. */
export const hasInput = (file: CallsFile): boolean => file.calls.some((c) => "input" in c);

/** Where `got` departs from `want` (every key of `want`, recursively; lists item by item and of one length), or null. */
export function departure(want: unknown, got: unknown, at = "", tolerance = 0): string | null {
  if (Array.isArray(want)) {
    if (!Array.isArray(got) || got.length !== want.length) return `${at || "/"}: expected a list of ${want.length}, got ${JSON.stringify(got)?.slice(0, 80)}`;
    for (let i = 0; i < want.length; i++) {
      const d = departure(want[i], got[i], `${at}/${i}`, tolerance);
      if (d) return d;
    }
    return null;
  }
  if (want !== null && typeof want === "object") {
    if (got === null || typeof got !== "object" || Array.isArray(got)) return `${at || "/"}: expected an object, got ${JSON.stringify(got)?.slice(0, 80)}`;
    for (const [k, w] of Object.entries(want)) {
      const d = departure(w, (got as Record<string, unknown>)[k], `${at}/${k}`, tolerance);
      if (d) return d;
    }
    return null;
  }
  // A number within the read's tolerance is the one expected (a solved position, say).
  if (tolerance > 0 && typeof want === "number" && typeof got === "number" && Math.abs(want - got) <= tolerance) return null;
  return Object.is(want, got) ? null : `${at || "/"}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)?.slice(0, 80)}`;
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
    if ("read" in c) return `call ${i} ("${c.intent}") is a read: a demo plays steps; reads belong to tests/sessions/`;
    if ("input" in c) return `call ${i} ("${c.intent}") is an input step: a demo plays commands`;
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

/** A recording's log, the assets its canvas steps name (to save beside the log in the project file), and for a demo
 *  its generated session track (demo-track.ts), for its project's `sessions/demo.jsonl`. */
export type Recorded =
  | { readonly ok: true; readonly log: string; readonly assets: Readonly<Record<string, Uint8Array>>; readonly track?: string }
  | { readonly ok: false; readonly what: string };

/** Sends the calls through a fresh runtime and answers the log they wrote, or the first call that did not do what the
 *  file says (refused when it should land, landed when it should be refused, or built a failed step), or what makes a
 *  demo unfit (demoProblem). */
export function recordCalls(kernel: GeometryKernel, solver: SketchSolver, file: CallsFile): Recorded {
  const unfit = isDemo(file) ? demoProblem(file) : null;
  if (unfit) return { ok: false, what: unfit };
  const input = file.calls.findIndex((c) => "input" in c);
  if (input >= 0) return { ok: false, what: `call ${input} is an input step (${(file.calls[input] as RecordedInput).input}): a calls file with input replays in the app, in the browser lane (tests/browser-input.test.ts)` };
  const rt = new CadRuntime(kernel, solver, recordingOptions());
  const results: (OpResult | null)[] = [];
  for (const [i, b64] of (file.assets ?? []).entries()) {
    const r = rt.handle({ kind: "asset.add", bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) });
    if (r.kind !== "asset.added" || !r.ok) return { ok: false, what: `asset ${i}: ${r.kind === "asset.added" && !r.ok ? r.error.what : `the runtime answered ${r.kind}`}` };
  }
  const demo = isDemo(file);
  const steps: DemoStep[] = [];
  let shown: Snapshot | null = null;
  // Every mesh sent so far, by id: a snapshot holds only the meshes not sent before (picksOf finds faces and edges on them).
  const meshes = new Map<string, DisplayTessellation>();
  const keep = (snap: Snapshot) => {
    for (const [id, m] of Object.entries(snap.meshes)) meshes.set(id, m);
  };
  if (demo) {
    const r = rt.handle({ kind: "snapshot" });
    if (r.kind === "snapshot") keep((shown = r.snapshot));
  }
  // The views of the recording's view reads: one camera, kept from read to read.
  let views: HeadlessView | null = null;
  for (const [i, c] of file.calls.entries()) {
    if ("read" in c) {
      // A read names earlier results as a call does ($<n>: the step id call n made).
      let params: unknown, want: unknown;
      try {
        params = substituteRefs(c.params ?? {}, results as unknown as (Record<string, unknown> | null)[]);
        want = c.expect === undefined ? undefined : substituteRefs(c.expect, results as unknown as (Record<string, unknown> | null)[]);
      } catch (e) {
        return { ok: false, what: `read ${i} ("${c.intent}"): ${e instanceof Error ? e.message : String(e)}` };
      }
      if (c.read.startsWith("view.")) {
        const snap = rt.handle({ kind: "snapshot" });
        if (snap.kind !== "snapshot") return { ok: false, what: `read ${i} ("${c.intent}"): the runtime answered ${snap.kind} to a snapshot` };
        let v: ReturnType<typeof viewRead>;
        try {
          v = viewRead((views ??= new HeadlessView()), snap.snapshot, c.read, params as Record<string, unknown>);
        } catch (e) {
          return { ok: false, what: `read ${i} ("${c.intent}") failed: ${e instanceof Error ? e.message : String(e)}` };
        }
        results.push(null);
        if (c.refused) {
          if (v.ok) return { ok: false, what: `read ${i} ("${c.intent}") answered; the file says it is refused with ${c.refused}` };
          if (v.code !== c.refused) return { ok: false, what: `read ${i} ("${c.intent}") was refused with ${v.code}, not ${c.refused}: ${v.what}` };
          continue;
        }
        if (!v.ok) return { ok: false, what: `read ${i} ("${c.intent}") was refused: ${v.code}: ${v.what}` };
        const off = want === undefined ? null : departure(want, v.value, "", c.tolerance ?? 0);
        if (off) return { ok: false, what: `read ${i} ("${c.intent}") answered otherwise than the file expects at ${off}` };
        continue;
      }
      const r = rt.handle({ kind: "read", id: c.read, params });
      if (r.kind !== "read") return { ok: false, what: `read ${i} ("${c.intent}"): the runtime answered ${r.kind}${r.kind === "failed" ? `: ${r.error.what}` : ""}` };
      results.push(null);
      if (c.refused) {
        if (r.ok) return { ok: false, what: `read ${i} ("${c.intent}") answered; the file says it is refused with ${c.refused}` };
        if (r.error.code !== c.refused) return { ok: false, what: `read ${i} ("${c.intent}") was refused with ${r.error.code}, not ${c.refused}: ${r.error.what}` };
        continue;
      }
      if (!r.ok) return { ok: false, what: `read ${i} ("${c.intent}") was refused: ${r.error.code}: ${r.error.what}` };
      const off = want === undefined ? null : departure(want, r.value, "", c.tolerance ?? 0);
      if (off) return { ok: false, what: `read ${i} ("${c.intent}") answered otherwise than the file expects at ${off}` };
      continue;
    }
    if ("input" in c) return { ok: false, what: `call ${i} is an input step: it replays in the app` }; // refused above
    let call: OpCall;
    try {
      call = substituteRefs(c.call, results as unknown as (Record<string, unknown> | null)[]) as OpCall;
    } catch (e) {
      return { ok: false, what: `call ${i} ("${c.intent}"): ${errorText(e)}` };
    }
    const rev = rt.ops.getState().revision;
    if (demo) steps.push({ call, say: c.say ?? "", rev, sketch: drawnOn(call, shown), picks: shown ? picksOf(call, shown, meshes) : [], names: new Map(shown ? featureList(shown).map((f) => [f.step, f.name]) : []) });
    const r = rt.handle({ kind: "mutate", mutation: { call, intent: c.intent, expectedRevision: rev } });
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
    shown = r.snapshot;
    keep(r.snapshot);
  }
  const log = serializeLog(rt.ops.entries(), SAVED);
  const stored = rt.handle({ kind: "log" });
  const assets = stored.kind === "log" ? stored.assets : {};
  return demo ? { ok: true, log, assets, track: demoTrack(steps, log) } : { ok: true, log, assets };
}

/** The sketch a call draws on, as the design stood before it: the one a sketch command names (its step id or name),
 *  else the open one; null for any other call. */
function drawnOn(call: OpCall, before: Snapshot | null): DemoStep["sketch"] {
  if (call.op !== "sketch.edit" || !before) return null;
  const key = (call.params as { sketch?: string }).sketch;
  const id = key === undefined ? before.state.activeSketch : (before.steps.find((s) => s.stepId === key || s.params["name"] === key)?.stepId ?? key);
  return before.sketches.find((s) => s.stepId === id) ?? null;
}
