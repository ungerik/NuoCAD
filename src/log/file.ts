// The log as a file (docs/plans/2026-11-18-construction-replay.md, "The project file"): JSON Lines, line 1 a header
// (docs/design.md "Log schema versioning": the schema number), then one LogEntry per line as the code holds it. The
// loader checks everything replay cannot survive and refuses rather than repairs: a schema newer than the code, a
// command the code does not know, a record whose index, parent or revision is not what appending the entries before it
// gives (a line missing or out of order), a `head` entry that names no earlier entry. A trailing partial line (a torn
// write) is dropped and reported. Every refusal carries a stable code (LOG_CODES) and the 1-based line it is about.

import { isRecord } from "../util/json.js";
import { convertedBlend, CONVERT_BLEND_COMMAND, DocumentLog, MAX_ID_CHARS, MAX_INTENT_CHARS, REQUIREMENT_CHECKS, ROOT_COMPONENT, type Entry, type LogEntry, type RequirementCheck } from "./document.js";

/** The call that makes a requirement with this check. */
const requirementCommand = (check: RequirementCheck | undefined) => (check === undefined ? "requirement.rationale" : `requirement.${check}`);

/** The schema this code writes and the newest it reads. */
export const LOG_SCHEMA = 1;

/** The most log entries the loader folds again, in total, to check amends after head moves (a few seconds' work). */
export const MAX_FOLD_WORK = 20_000_000;

export interface LogHeader {
  readonly kind: "header";
  readonly schema: number;
  /** The app that wrote the log, for a person reading the file. */
  readonly app: string;
  /** When the log was written (ISO). */
  readonly saved: string;
}

export const LOG_CODES = {
  /** Not a log: empty, or line 1 is not a header object. */
  header: "E_LOG_HEADER",
  /** The header's schema is newer than this code reads. */
  newer: "E_LOG_SCHEMA_NEWER",
  /** A line is not a JSON object of the record's shape. */
  line: "E_LOG_LINE",
  /** An entry of an unknown kind or with a field of the wrong type. */
  entry: "E_LOG_ENTRY",
  /** An op entry names a command this code does not implement. */
  command: "E_LOG_UNKNOWN_COMMAND",
  /** A `head` entry's target is not an earlier entry or -1. */
  head: "E_LOG_HEAD_TARGET",
  /** A record's index, parent or revision is not what the entries before it give. */
  order: "E_LOG_ORDER",
  /** Two entries carry the same operationId. */
  operation: "E_LOG_DUPLICATE_OPERATION",
} as const;
export type LogCode = (typeof LOG_CODES)[keyof typeof LOG_CODES];

export interface LogRefusal {
  readonly code: LogCode;
  readonly what: string;
  /** The 1-based line of the file the refusal is about. */
  readonly line?: number;
}

export interface ParsedLog {
  readonly header: LogHeader;
  readonly entries: readonly LogEntry[];
  /** What the loader dropped or noticed without refusing (a torn last line). */
  readonly warnings: readonly string[];
}

export type LogParse = { readonly ok: true; readonly log: ParsedLog } | { readonly ok: false; readonly error: LogRefusal };

/** The log as a file: the header, then each record on a line of its own, each line ending in a newline. */
export function serializeLog(entries: readonly LogEntry[], saved: string, app = "NuoCAD"): string {
  const header: LogHeader = { kind: "header", schema: LOG_SCHEMA, app, saved };
  const lines = [JSON.stringify(header), ...entries.map((r) => JSON.stringify({ index: r.index, parent: r.parent, revision: r.revision, entry: r.entry }))];
  return lines.join("\n") + "\n";
}

/**
 * Reads a log file. `commands` are the op commands the code implements (cadops.ts COMMAND_IDS); `paramsError`, when given,
 * holds an op's or amend's params to the bounds a live call's pass (cadops.ts loadedParamsError). The records are checked
 * by appending their entries to a fresh DocumentLog and comparing what it computes with what each line recorded.
 */
export function parseLog(text: string, commands: ReadonlySet<string>, paramsError?: (id: string, params: Record<string, unknown>, sent?: Record<string, unknown>) => string | null): LogParse {
  const lines = text.split("\n");
  const warnings: string[] = [];
  // A file ends with a newline; a last line without one that does not parse is a write torn off mid-line.
  const last = lines.pop()!;
  if (last.trim() !== "") {
    if (parses(last)) lines.push(last);
    else warnings.push(`dropped the last line (${lines.length + 1}): it ends without a newline and is not a whole record, as a write cut off mid-line leaves it`);
  }
  const refuse = (code: LogCode, what: string, line?: number): LogParse => ({ ok: false, error: { code, what, ...(line ? { line } : {}) } });
  // A file of one line that does not parse (a text file that is no log) is not empty: its line 1 is no header.
  if (!lines.length) return warnings.length ? refuse(LOG_CODES.header, "line 1 is not a log header ({\"kind\":\"header\",\"schema\":…})", 1) : refuse(LOG_CODES.header, "the file is empty: a log starts with its header line");
  const first = parseJson(lines[0]!);
  if (!isRecord(first) || first["kind"] !== "header") return refuse(LOG_CODES.header, "line 1 is not a log header ({\"kind\":\"header\",\"schema\":…})", 1);
  const schema = first["schema"];
  if (!Number.isInteger(schema) || (schema as number) < 1) return refuse(LOG_CODES.header, `the header's schema is ${JSON.stringify(schema)}, not a positive integer`, 1);
  if ((schema as number) > LOG_SCHEMA) return refuse(LOG_CODES.newer, `the log is schema ${String(schema)}, newer than the ${LOG_SCHEMA} this app reads: open it with a newer NuoCAD`, 1);
  const header: LogHeader = { kind: "header", schema: schema as number, app: typeof first["app"] === "string" ? first["app"] : "", saved: typeof first["saved"] === "string" ? first["saved"] : "" };

  const log = new DocumentLog();
  const operations = new Set<string>();
  // Each step's params as they stand at the head, for checking an amend as its live call is: kept up to date as ops and
  // amends append, so a history without undo costs one pass; a head move (undo, redo) makes it stale and the next amend
  // folds the log once. The folding is budgeted: a file that would need more (head moves between thousands of amends of
  // a long history, which no session makes) is refused rather than checked for minutes.
  let steps = new Map<string, { command: string; params: Record<string, unknown> }>();
  let stale = false;
  let folded = 0;
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    const rec = parseJson(lines[i]!);
    if (!isRecord(rec) || !isRecord(rec["entry"])) return refuse(LOG_CODES.line, `line ${n} is not a log record ({"index","parent","revision","entry"})`, n);
    for (const k of ["index", "parent", "revision"] as const) {
      if (!Number.isInteger(rec[k])) return refuse(LOG_CODES.line, `line ${n}'s ${k} is ${JSON.stringify(rec[k])}, not an integer`, n);
    }
    const bad = entryError(rec["entry"], commands);
    if (bad) return refuse(bad.code, `line ${n}: ${bad.what}`, n);
    const entry = rec["entry"] as unknown as Entry;
    if (paramsError && entry.kind === "op") {
      const out = paramsError(entry.command, entry.params);
      if (out) return refuse(LOG_CODES.entry, `line ${n}: ${out}`, n);
    }
    // A requirement is checked as the call that makes it (requirement.clearance, .no_overlap, .rationale).
    if (paramsError && entry.kind === "requirement") {
      const out = paramsError(requirementCommand(entry.check), entry.params);
      if (out) return refuse(LOG_CODES.entry, `line ${n}: ${out}`, n);
    }
    // An amend is checked as its live call is: the step's params as they stand on the path where it lands, with the amend
    // applied (a key set to null removed), against the step's command.
    let amended: { command: string; params: Record<string, unknown> } | null = null;
    if (paramsError && entry.kind === "amend") {
      if (stale) {
        folded += log.all().length;
        if (folded > MAX_FOLD_WORK) return refuse(LOG_CODES.entry, `line ${n}: the history moves its head between amends too often to check (more than ${MAX_FOLD_WORK} entries folded)`, n);
        const f = log.fold();
        steps = new Map([...f.steps.map((s) => [s.stepId, { command: s.command, params: s.params }] as const), ...(f.requirements ?? []).map((r) => [r.stepId, { command: requirementCommand(r.check ?? undefined), params: r.params }] as const)]);
        stale = false;
      }
      const step = steps.get(entry.stepId);
      if (step) {
        const merged: Record<string, unknown> = { ...step.params, ...entry.params };
        for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
        const out = paramsError(step.command, merged, entry.params);
        if (out) return refuse(LOG_CODES.entry, `line ${n}: an amend of ${step.command}: ${out}`, n);
        amended = { command: step.command, params: merged };
      }
    }
    const index = log.all().length;
    if (entry.kind === "head" && !(entry.to >= -1 && entry.to < index)) return refuse(LOG_CODES.head, `line ${n} moves the head to entry ${entry.to}, which is not an earlier entry (0..${index - 1}) or -1`, n);
    if (entry.kind === "head" && entry.from !== undefined && entry.from !== log.head) return refuse(LOG_CODES.head, `line ${n} says the head was at entry ${entry.from}, and the entries before it leave it at ${log.head}`, n);
    if (operations.has(entry.operationId)) return refuse(LOG_CODES.operation, `line ${n} repeats operationId ${JSON.stringify(entry.operationId)}: each mutation lands once`, n);
    operations.add(entry.operationId);
    const got = log.append(entry);
    if (entry.kind === "head") stale = true;
    else if (entry.kind === "op" && !stale) {
      steps.set(entry.stepId, { command: entry.command, params: entry.params });
      // A converted step takes the amends of what it is from here on.
      if (entry.command === CONVERT_BLEND_COMMAND) {
        for (const id of (Array.isArray(entry.params["steps"]) ? entry.params["steps"] : []) as unknown[]) {
          const step = typeof id === "string" ? steps.get(id) : undefined;
          if (!step) continue;
          const { command, params } = convertedBlend({ stepId: id as string, intent: "", ...step }, entry.params["to"], entry.at);
          steps.set(id as string, { command, params });
        }
      }
    }
    else if (entry.kind === "requirement" && !stale) steps.set(entry.stepId, { command: requirementCommand(entry.check), params: entry.params });
    else if (amended && !stale) steps.set((entry as { stepId: string }).stepId, amended);
    for (const k of ["index", "parent", "revision"] as const) {
      if (rec[k] !== got[k]) return refuse(LOG_CODES.order, `line ${n} records ${k} ${String(rec[k])} where the entries before it give ${got[k]}: a line is missing, repeated or out of order`, n);
    }
  }
  return { ok: true, log: { header, entries: log.all(), warnings } };
}

/** The longest text an entry's fields hold: the bounds a live call is held to. */
const MAX_TEXT: Readonly<Record<string, number>> = { intent: MAX_INTENT_CHARS, operationId: MAX_ID_CHARS, stepId: MAX_ID_CHARS, command: MAX_ID_CHARS, component: MAX_ID_CHARS, before: MAX_ID_CHARS, at: 64, conflictKey: 1000, unit: MAX_ID_CHARS, owner: MAX_ID_CHARS, local: MAX_ID_CHARS };

/** What is wrong with an entry's shape, or null. Params and decisions stay opaque: replay checks what it reads. */
export function entryError(e: Record<string, unknown>, commands: ReadonlySet<string>): { code: LogCode; what: string } | null {
  const bad = (what: string) => ({ code: LOG_CODES.entry, what });
  for (const k of ["intent", "operationId", "at"]) if (typeof e[k] !== "string") return bad(`the entry's ${k} is not a string`);
  for (const [k, max] of Object.entries(MAX_TEXT)) if (typeof e[k] === "string" && (e[k] as string).length > max) return bad(`the entry's ${k} is ${(e[k] as string).length} characters, more than the ${max} a call can send`);
  const str = (k: string) => typeof e[k] === "string";
  const obj = (k: string) => isRecord(e[k]);
  const optObj = (k: string) => e[k] === undefined || isRecord(e[k]);
  const optStr = (k: string) => e[k] === undefined || typeof e[k] === "string";
  if (!optStr("unit")) return bad("the entry's unit is not a string");
  switch (e["kind"]) {
    case "op":
      if (!str("stepId") || !str("command") || !obj("params") || !optObj("decided")) return bad("an op entry has a string stepId and command, a params object and an optional decided object");
      if (e["component"] !== undefined && (typeof e["component"] !== "string" || e["component"] === "" || e["component"] === ROOT_COMPONENT)) return bad("an op entry's component is a component step id (leave it out for the root)");
      if (e["command"] === "component.create" && e["stepId"] === ROOT_COMPONENT) return bad(`a component.create stepId cannot be the reserved root id "${ROOT_COMPONENT}"`);
      if (!optStr("before")) return bad("an op entry's before is a step id (leave it out for the end)");
      if (!optStr("owner") || !optStr("local") || (e["owner"] === undefined) !== (e["local"] === undefined)) return bad("an op entry's owner and local are strings, both or neither");
      if (!commands.has(e["command"] as string)) return { code: LOG_CODES.command, what: `no command ${JSON.stringify(e["command"])} in this app: the log was written by a NuoCAD that has it` };
      return null;
    case "amend":
      return str("stepId") && obj("params") && optObj("decided") ? null : bad("an amend entry has a string stepId, a params object and an optional decided object");
    case "retract":
      return str("stepId") && optObj("weaken") ? null : bad("a retract entry has a string stepId and an optional weaken object");
    case "requirement":
      if (!str("stepId") || !obj("params") || !optObj("decided")) return bad("a requirement entry has a string stepId, a params object and an optional decided object");
      return e["check"] === undefined || (REQUIREMENT_CHECKS as readonly unknown[]).includes(e["check"]) ? null : bad(`a requirement's check is ${REQUIREMENT_CHECKS.join(" or ")}, or absent (rationale)`);
    case "resolution":
      return str("conflictKey") && obj("choice") && optObj("decided") && (e["sources"] === undefined || Array.isArray(e["sources"])) && (e["match"] === undefined || e["match"] === "moved") ? null : bad("a resolution entry has a string conflictKey, a choice object, an optional decided object, an optional sources list and an optional match (moved)");
    case "head":
      return Number.isInteger(e["to"]) && (e["from"] === undefined || Number.isInteger(e["from"])) ? null : bad("a head entry's `to` is an integer, and so is its `from` where it has one");
    default:
      return bad(`an entry of kind ${JSON.stringify(e["kind"])} (op, amend, retract, resolution or head)`);
  }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function parses(line: string): boolean {
  return parseJson(line) !== undefined;
}
