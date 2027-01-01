// The design against what its file was saved with: file.revert_saved (its history) and timeline.use_rebuilt (the bodies a
// save recorded, beside those the history gives now). Neither loses anything: what a revert sets aside stays in the log,
// under the revision the answer names.

import { ROOT_COMPONENT, type Entry, type LogEntry } from "../../log/document.js";
import type { Measures } from "../../kernel/types.js";
import { readDesignFile } from "../../project/container.js";
import { RESULTS_FILE } from "../../project/tree.js";
import { canonical, isRecord } from "../../util/json.js";
import { fromBase64, toBase64 } from "../../util/base64.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, disabled, fail, ok, type Result } from "../errors.js";
import { designFingerprint } from "../exportStamp.js";
import type { ReadContext } from "../registry.js";
import type { ReplayState } from "../replay.js";
import { withStepHeader } from "../step.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { withContext, type AgentHost } from "./host.js";
import { impactOf } from "./impact.js";
import { carryLooks, landShape, sameMeasures } from "./snapshot.js";

export interface RevertParams {
  readonly design?: string;
  readonly revision?: number;
}

const ASIDE = 100;
/** An entry without what each log gives its own of: two entries that say the same are the same change. */
const said = (e: Entry): string => canonical({ ...e, operationId: "", unit: undefined });
const label = (e: Entry, commands: ReadonlyMap<string, string>): string => (e.kind === "op" ? e.command : e.kind === "amend" || e.kind === "retract" ? `${e.kind} ${commands.get(e.stepId) ?? e.stepId}` : e.kind);

/** Goes back to the design as its file holds it, or as it was at one of its own revisions. */
export function revertSaved(h: AgentHost, p: RevertParams, meta: Meta): Result<OpResult> {
  const id = "file.revert_saved", before = h.now(), from = h.revision(), head = h.head();
  if (p.design === undefined && p.revision === undefined) return fail(badParams(id, "/design", "the design file to go back to, or a `revision` of this design: no file is known here", undefined));
  const read = h.logAt({ ...(p.design !== undefined ? { file: p.design } : {}), ...(p.revision !== undefined ? { revision: p.revision } : {}) }, "", "saved");
  if (!read.ok) return fail(withContext({ ...read.error, what: read.error.what.replace(/\/file\b/, "/design") }, { pointer: String(read.error.context["pointer"] ?? "").replace("/file", "/design") }));
  const within = read.value.inside;
  if (within) return fail(badParams(id, "/revision", `a revision between two changes: ${p.revision} lies inside the one from ${within.from} to ${within.to}`, p.revision));
  const { log, files } = read.value, mine = h.entries(), theirs = log.all();
  // The file's history is the beginning of this one where nothing else wrote the file: then its state is one of this log.
  const own = theirs.length <= mine.length && theirs.every((e, i) => canonical(e.entry) === canonical(mine[i]!.entry));
  const path = h.path(), saved = log.path();
  let common = 0;
  while (common < path.length && common < saved.length && (own ? path[common]!.index === saved[common]!.index : said(path[common]!.entry) === said(saved[common]!.entry))) common++;
  const commands = new Map(mine.flatMap(({ entry: e }) => (e.kind === "op" ? [[e.stepId, e.command] as const] : [])));
  const row = (e: LogEntry, known = commands) => ({ revision: e.revision, change: label(e.entry, known), intent: e.entry.intent });
  const aside = path.slice(common), back = saved.slice(common), theirCommands = new Map(theirs.flatMap(({ entry: e }) => (e.kind === "op" ? [[e.stepId, e.command] as const] : [])));
  /** Where to come back to: the state before this change, and before the whole batch where it is part of one. */
  const startOf = (): number => {
    const now = h.entries(), unit = now.at(-1)?.entry.unit;
    let k = from;
    while (unit !== undefined && k > 0 && now[k - 1]!.entry.unit === unit) k--;
    return k;
  };
  const tell = (r: OpResult, unchanged: boolean) => ok({
    ...r,
    at: { ...(p.design !== undefined ? { design: p.design } : {}), revision: log.revision },
    already_there: unchanged,
    shares_history: own ? "whole" : common > 0 ? "part" : "none",
    set_aside: aside.slice(0, ASIDE).map((e) => row(e)),
    set_aside_count: aside.length,
    brought_back: back.slice(0, ASIDE).map((e) => row(e, theirCommands)),
    brought_back_count: back.length,
    impact: impactOf(before, h.now(), h.replayer()),
    ...(unchanged ? {} : { recover: { tool: "execute", id, params: { revision: startOf() } } }),
  } as unknown as OpResult);
  if (!aside.length && !back.length) {
    const r = h.unchanged(meta);
    return r.ok ? tell(r.value, true) : r;
  }
  if (own) {
    const r = h.goBack(log.head, meta);
    return r.ok ? tell(r.value, false) : r;
  }
  h.addFiles(files);
  return h.unit(meta, (next) => {
    const to = common ? path[common - 1]!.index : -1;
    if (to !== head) {
      const moved = h.goBack(to, next());
      if (!moved.ok) return moved;
    }
    const landed = h.landEntries(back.map((e) => ({ ...e.entry, operationId: h.mintStep() })));
    if (!landed.ok) return landed;
    return tell(h.reply(meta, before.state, ""), false);
  });
}

const FORMAT = "nuocad-results/1";

export interface SavedBody {
  readonly maker: string;
  readonly body: string;
  readonly component: string;
  readonly step: string;
  readonly measures: Measures;
  /** The exact shape as a STEP file, base64; absent for a mesh body, and where only measures were saved. */
  readonly shape?: string;
}
export interface SavedResults {
  readonly format: typeof FORMAT;
  /** The NuoCAD that built them, as the save that wrote them says. */
  readonly nuocad?: string;
  /** Whether the save was asked for the bodies' shapes, also where none of them has one (a mesh). A later save goes on so. */
  readonly with_shapes?: boolean;
  readonly revision: number;
  readonly history: string;
  readonly failed: readonly string[];
  readonly bodies: readonly SavedBody[];
}

/** What a save records of the design as it is built now. */
export function resultsOf(doc: ReadContext, shapes: boolean): SavedResults {
  const log = doc.logAt({}, "", "now");
  return {
    format: FORMAT,
    with_shapes: shapes,
    revision: doc.revision,
    history: designFingerprint(log.ok ? log.value.log.path() : []),
    failed: doc.state.steps.filter((s) => s.status !== "ok" && s.status !== "retracted").map((s) => s.stepId),
    bodies: [...doc.state.bodies].map(([body, b]) => ({
      maker: b.maker,
      body,
      component: b.component,
      step: b.step,
      measures: structuredClone(doc.replayer.measure(b.body)),
      ...(shapes && !isMeshBody(b.body) ? { shape: toBase64(new TextEncoder().encode(withStepHeader(doc.replayer.stepText(body, [{ name: body, body: b.body }]), { fileName: `${body}.step` }))) } : {}),
    })),
  };
}

/** The results a design file holds, or why there are none. */
export function savedResults(bytes: Uint8Array): SavedResults | { readonly error: string } {
  const read = readDesignFile(bytes);
  if (!read.ok) return { error: `it is no design that opens: ${read.what}` };
  const part = read.project.files.get(RESULTS_FILE);
  if (!part) return { error: "it was saved without its bodies' results: save it with file.save and results: \"measures\" or \"shapes\"" };
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder().decode(part));
  } catch {
    return { error: `its ${RESULTS_FILE} is not JSON` };
  }
  const nums = (x: unknown, n: number) => Array.isArray(x) && x.length === n && x.every((y) => typeof y === "number" && Number.isFinite(y));
  const measured = (m: unknown) => isRecord(m) && typeof m["area_mm2"] === "number" && (m["volume_mm3"] === null || typeof m["volume_mm3"] === "number") && (m["center_of_mass"] === null || nums(m["center_of_mass"], 3)) && typeof m["faces"] === "number" && typeof m["edges"] === "number" && isRecord(m["bbox"]) && nums(m["bbox"]["min"], 3) && nums(m["bbox"]["max"], 3);
  const ok = isRecord(v) && v["format"] === FORMAT && (v["nuocad"] === undefined || typeof v["nuocad"] === "string") && (v["with_shapes"] === undefined || typeof v["with_shapes"] === "boolean") && Number.isInteger(v["revision"]) && typeof v["history"] === "string" && Array.isArray(v["failed"]) && Array.isArray(v["bodies"]) &&
    v["bodies"].every((b) => isRecord(b) && ["maker", "body", "component", "step"].every((k) => typeof b[k] === "string") && measured(b["measures"]) && (b["shape"] === undefined || typeof b["shape"] === "string"));
  return ok ? (v as unknown as SavedResults) : { error: `its ${RESULTS_FILE} is of another format than ${FORMAT}` };
}

export type ResultStatus = "same" | "differs" | "missing_in_rebuilt" | "missing_in_saved";
export interface ResultRow {
  readonly body: string;
  readonly maker: string;
  readonly status: ResultStatus;
  readonly saved: Measures | null;
  readonly rebuilt: Measures | null;
  readonly has_shape: boolean;
  readonly why?: string;
}

/** Each body of the save beside the one the history gives, by the step that made it. */
export function compareResults(saved: SavedResults, state: ReplayState, rebuilt: ReadonlyMap<string, Measures>): ResultRow[] {
  const byMaker = new Map([...state.bodies].map(([name, b]) => [b.maker, name]));
  const rows: ResultRow[] = saved.bodies.map((b) => {
    const now = byMaker.get(b.maker), m = now === undefined ? null : rebuilt.get(now)!;
    const failed = state.steps.find((s) => s.stepId === b.step || s.stepId === b.maker ? s.status !== "ok" : false);
    return { body: now ?? b.body, maker: b.maker, status: !m ? "missing_in_rebuilt" : sameMeasures(m, b.measures) && m.edges === b.measures.edges ? "same" : "differs", saved: b.measures, rebuilt: m, has_shape: b.shape !== undefined, ...(!m && failed?.error ? { why: failed.error } : {}) };
  });
  const had = new Set(saved.bodies.map((b) => b.maker));
  for (const [name, b] of state.bodies) if (!had.has(b.maker)) rows.push({ body: name, maker: b.maker, status: "missing_in_saved", saved: null, rebuilt: rebuilt.get(name)!, has_shape: false });
  return rows;
}

export interface UseRebuiltParams {
  readonly use: "rebuilt" | "saved";
  readonly bodies?: readonly string[];
  readonly design?: string;
}

/** Takes, body by body, the shape a save recorded in place of the one the history gives now, or the history's again. */
export function useRebuilt(h: AgentHost, p: UseRebuiltParams, meta: Meta): Result<OpResult> {
  const id = "timeline.use_rebuilt", before = h.now(), { state, folded } = before;
  if (state.openSketch) return fail(disabled(id, `sketch ${state.openSketch} is being edited`, "sketch.finish"));
  const adopted = folded.steps.filter((s) => s.command === "file.import_body" && !folded.retracted.has(s.stepId) && (s.params["provenance"] as { kind?: unknown } | undefined)?.kind === "saved_result")
    .map((s) => ({ step: s.stepId, name: String(s.params["name"]), from: s.params["provenance"] as { body: string; maker: string; replaced?: string } }));
  if (p.use === "rebuilt") {
    const wanted = p.bodies ? adopted.filter((a) => p.bodies!.some((b) => b === a.name || b === a.from.maker || b === a.step)) : adopted;
    const unknown = p.bodies?.findIndex((b) => !state.bodies.has(b) && !adopted.some((a) => [a.name, a.from.maker, a.step].includes(b))) ?? -1;
    if (unknown >= 0) return fail(badParams(id, `/bodies/${unknown}`, `a body of the design: ${[...state.bodies.keys()].join(", ") || "it has none"}`, p.bodies![unknown]));
    const tell = (r: OpResult) => ok({ ...r, use: "rebuilt", adopted: wanted.map((a) => ({ body: a.from.body, maker: a.from.maker })), rebuilt_already: p.bodies ? p.bodies.filter((b) => !wanted.some((a) => [a.name, a.from.maker, a.step].includes(b))) : [], not_carried: [], impact: impactOf(before, h.now(), h.replayer()) } as unknown as OpResult);
    if (!wanted.length) {
      const r = h.unchanged(meta);
      return r.ok ? tell(r.value) : r;
    }
    return h.unit(meta, (next) => {
      for (const a of [...wanted].reverse()) {
        const gone = h.retract(a.step, next(`${a.name}: the history's own body again`));
        if (!gone.ok) return gone;
        if (a.from.replaced && !h.now().folded.retracted.has(a.from.replaced)) {
          const r = h.retract(a.from.replaced, next(`${a.from.body} as the history builds it`));
          if (!r.ok) return r;
        }
      }
      return tell(h.reply(meta, state, wanted[0]!.step));
    });
  }
  const bytes = p.design === undefined ? undefined : h.designBytes(p.design);
  if (!bytes) return fail(badParams(id, "/design", "the design file that holds the saved results", p.design));
  const saved = savedResults(bytes);
  if ("error" in saved) return fail(badParams(id, "/design", `a design file saved with its results: ${saved.error}`, p.design));
  if (saved.history !== designFingerprint(h.path())) return fail(disabled(id, `the file's results are of another state of the design (its revision ${saved.revision}): they would take back what changed since`, "file.revert_saved to that state, or a save of this one"));
  if (!p.bodies?.length) return fail(badParams(id, "/bodies", "the bodies to take as saved, each named (timeline.compare_saved lists them)", p.bodies));
  const rows = compareResults(saved, state, new Map([...state.bodies].map(([name, b]) => [name, h.measure(b.body)])));
  const picked: { row: ResultRow; was: SavedBody }[] = [];
  for (const [i, name] of p.bodies.entries()) {
    const row = rows.find((r) => r.maker === name) ?? rows.find((r) => r.body === name), was = row && saved.bodies.find((b) => b.maker === row.maker);
    if (!row) return fail(badParams(id, `/bodies/${i}`, `a body of the save, by name or by the step that made it: ${rows.filter((r) => r.saved).map((r) => r.body).join(", ")}`, name));
    if (!was) return fail(badParams(id, `/bodies/${i}`, "a body the save has: this one was not there then", name));
    if (!was.shape) return fail(badParams(id, `/bodies/${i}`, "a body saved with its shape: this save holds its measures alone (file.save with results: \"shapes\")", name));
    if (was.component !== ROOT_COMPONENT && !state.components.has(was.component)) return fail(badParams(id, `/bodies/${i}`, `a body whose component is still there: ${was.component} is gone`, name));
    if (!picked.some((x) => x.was === was)) picked.push({ row, was });
  }
  return h.unit(meta, (next) => {
    const lost: string[] = [], out: { body: string; maker: string; step: string; was: ResultStatus }[] = [];
    for (const { row, was } of picked) {
      let replaced: string | undefined;
      const fallen: { from: string } | null = row.rebuilt ? { from: row.body } : null;
      if (fallen) {
        const gone = h.execute("solid.remove", { bodies: [row.body] }, next(`${row.body}: as it was saved`));
        if (!gone.ok) return gone;
        replaced = gone.value.feature;
      }
      const name = h.now().state.bodies.has(was.body) ? `${was.body} saved` : was.body;
      const landed = landShape(h, id, { bytes: fromBase64(was.shape!), name, component: was.component, want: was.measures, provenance: { kind: "saved_result", body: row.body, maker: was.maker, step: was.step, revision: saved.revision, history: saved.history, ...(replaced ? { replaced } : {}) } }, next(`${name} as it was saved at revision ${saved.revision}`));
      if (!landed.ok) return landed;
      if (fallen) lost.push(...carryLooks(h, before, fallen.from, name, next));
      out.push({ body: name, maker: was.maker, step: landed.value.step, was: row.status });
    }
    return ok({ ...h.reply(meta, state, out[0]!.step), use: "saved", adopted: out, rebuilt_already: [], not_carried: lost, impact: impactOf(before, h.now(), h.replayer()) } as unknown as OpResult);
  });
}

