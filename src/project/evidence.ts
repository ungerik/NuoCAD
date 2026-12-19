// Evidence records in the project file: what was exported from the design, tied to the log revision it came from, so a
// file found later (an STL handed to a slicer, a DXF sent to a laser shop, a mesh an external tool measured) can be traced
// to the exact design state that made it. `evidence.jsonl` lists them:
//
//   line 1   {"kind":"evidence","schema":1}
//   then     one export per line: {"id","rev","at","command","params","files":[{"name","bytes","sha256","members"?}]}
//
// `rev` is the log revision the export read (the log is append-only, so a revision never moves); `command` and `params`
// are the export command and the params it ran with; each file is named as it was offered for saving, with its size and
// the SHA-256 of its bytes, and an archive (one STL per body in a zip) lists its members the same way. Like a voice note
// or a session track, a record is never a log entry: it would advance the revision other writers check.
//
// Every export the app offers adds a record when its file is written (docs/plans/2026-11-18-construction-replay.md, "The
// project file"; README, "Exports are reads, and leave evidence"). The index is append-only too: a record is added after the lines
// already there, which are kept as they are, and an index this app cannot read (a newer schema) is never written.

import { sha256Bytes } from "../util/sha256.js";
import type { Project } from "./container.js";
import { isRecord } from "../util/json.js";
import type { RequirementRow } from "../ops/requirements.js";

export const EVIDENCE_INDEX = "evidence.jsonl";
export const EVIDENCE_SCHEMA = 1;
/** The most records a project keeps (well below the container's part size); past it an export is still saved, without
 *  a record, and says so. */
export const MAX_EVIDENCE = 50_000;

/** A file an export wrote, as hashed when it was offered for saving. */
export interface EvidenceFile {
  readonly name: string;
  readonly bytes: number;
  /** SHA-256 of the file's bytes, lower-case hex. */
  readonly sha256: string;
  /** An archive's files (a zip of one STL per body), each hashed as written into it. */
  readonly members?: readonly EvidenceFile[];
}

export interface ExportEvidence {
  readonly id: string;
  /** The log revision the export read. */
  readonly rev: number;
  /** When the file was offered for saving (ISO). */
  readonly at: string;
  /** The export command (file.save_mesh, sketch.export_dxf) and the params it ran with. */
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly files: readonly EvidenceFile[];
  /** The design's requirements at `rev` (src/ops/requirements.ts RequirementRow), when it has any: what a pass covered. */
  readonly requirements?: readonly RequirementRow[];
  /** The requirements the export went out with unmet (fail, conflict, unknown), after the person or agent chose to
   *  proceed (the plan's Q3). */
  readonly requirements_unmet?: readonly string[];
}

/** A file's evidence: its name, size and SHA-256, with an archive's members. */
export function evidenceFile(name: string, bytes: Uint8Array, members?: readonly EvidenceFile[]): EvidenceFile {
  return { name, bytes: bytes.length, sha256: sha256Bytes(bytes), ...(members?.length ? { members } : {}) };
}

type IndexRead =
  | { readonly state: "none" }
  | { readonly state: "ok"; readonly records: readonly ExportEvidence[]; readonly lines: number; readonly warnings: readonly string[] }
  | { readonly state: "unreadable"; readonly warning: string };

function readIndex(project: Project): IndexRead {
  const bytes = project.files.get(EVIDENCE_INDEX);
  if (!bytes) return { state: "none" };
  const lines = new TextDecoder().decode(bytes).split("\n").filter((l) => l.trim() !== "");
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(lines[0] ?? "");
  } catch {
    parsed = null;
  }
  const header = parsed as { kind?: unknown; schema?: unknown } | null;
  if (header?.kind !== "evidence" || !Number.isInteger(header.schema)) return { state: "unreadable", warning: `${EVIDENCE_INDEX}: line 1 is not its header` };
  if ((header.schema as number) > EVIDENCE_SCHEMA) return { state: "unreadable", warning: `${EVIDENCE_INDEX} is schema ${String(header.schema)}, newer than this app's ${EVIDENCE_SCHEMA}: read it with a newer NuoCAD` };
  const records: ExportEvidence[] = [];
  const warnings: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    let r: unknown;
    try {
      r = JSON.parse(lines[i]!);
    } catch {
      warnings.push(`${EVIDENCE_INDEX} line ${i + 1} is not JSON; skipped`);
      continue;
    }
    const bad = recordError(r);
    if (bad) warnings.push(`${EVIDENCE_INDEX} line ${i + 1}: ${bad}; skipped`);
    else records.push(r as ExportEvidence);
  }
  return { state: "ok", records, lines: lines.length - 1, warnings };
}

/** What is wrong with a record line's shape, or null. */
function recordError(r: unknown): string | null {
  if (!isRecord(r)) return "not a record";
  const str = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!str(r["id"], 200)) return "its id is not a short string";
  if (!Number.isInteger(r["rev"]) || (r["rev"] as number) < 0) return "its rev is not a revision";
  if (!str(r["at"], 64)) return "its at is not a time";
  if (!str(r["command"], 200)) return "its command is not a command id";
  if (!isRecord(r["params"])) return "its params are not an object";
  const fileError = (f: unknown, depth: number): string | null => {
    if (!isRecord(f) || !str(f["name"], 1000) || !Number.isInteger(f["bytes"]) || (f["bytes"] as number) < 0 || typeof f["sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(f["sha256"])) return "a file is not {name, bytes, sha256}";
    if (f["members"] === undefined) return null;
    if (depth > 0 || !Array.isArray(f["members"])) return "a file's members are not a list of files";
    for (const m of f["members"]) {
      const e = fileError(m, depth + 1);
      if (e) return e;
    }
    return null;
  };
  if (!Array.isArray(r["files"]) || !r["files"].length) return "it names no file";
  for (const f of r["files"]) {
    const e = fileError(f, 0);
    if (e) return e;
  }
  return null;
}

/** The project's export records in the order they were added, and a warning for each line that is not one. */
export function evidenceOf(project: Project | null): { readonly records: readonly ExportEvidence[]; readonly warnings: readonly string[] } {
  const r = project ? readIndex(project) : ({ state: "none" } as const);
  if (r.state === "none") return { records: [], warnings: [] };
  if (r.state === "unreadable") return { records: [], warnings: [r.warning] };
  return { records: r.records, warnings: r.warnings };
}

/** `project` with one more export record (its id `x<n>` past every one in use), the lines already there kept as they are; or why
 *  not (an index this app cannot read, which it never writes; the record bound). Nothing is changed in place. */
export function addEvidence(project: Project, record: Omit<ExportEvidence, "id">): { ok: true; project: Project; record: ExportEvidence } | { ok: false; what: string } {
  const r = readIndex(project);
  if (r.state === "unreadable") return { ok: false, what: `${r.warning}; no record of this export was added` };
  const lines = r.state === "ok" ? r.lines : 0;
  if (lines >= MAX_EVIDENCE) return { ok: false, what: `the design holds ${MAX_EVIDENCE} export records, as many as it keeps; no record of this export was added` };
  // The next id past every one in use: a Take over cut (evidenceUpTo) can leave gaps, so the line count may name a kept one.
  const top = r.state === "ok" ? Math.max(lines, ...r.records.map((x) => Number(/^x(\d{1,15})$/.exec(x.id)?.[1] ?? 0))) : 0;
  const added: ExportEvidence = { id: `x${top + 1}`, ...record };
  const before = r.state === "ok" ? new TextDecoder().decode(project.files.get(EVIDENCE_INDEX)!) : `${JSON.stringify({ kind: "evidence", schema: EVIDENCE_SCHEMA })}\n`;
  const text = `${before.endsWith("\n") ? before : `${before}\n`}${JSON.stringify(added)}\n`;
  const files = new Map(project.files);
  files.set(EVIDENCE_INDEX, new TextEncoder().encode(text));
  return { ok: true, project: { ...project, files }, record: added };
}

/** `project` cut at log revision `revision` (Take over, src/project/handover.ts): the records of exports that read a
 *  later revision go, since the cut design's log will name other content at those revisions. The header, the records at
 *  or before it and the lines that are no record stay as they are; an index this app cannot read stays whole (it never
 *  writes one), and an index left with no line after its header goes. */
export function evidenceUpTo(project: Project, revision: number): Project {
  const bytes = project.files.get(EVIDENCE_INDEX);
  if (!bytes || readIndex(project).state !== "ok") return project;
  const [header, ...rest] = new TextDecoder().decode(bytes).split("\n").filter((l) => l.trim() !== "");
  const kept = rest.filter((l) => {
    try {
      const r: unknown = JSON.parse(l);
      return recordError(r) !== null || (r as ExportEvidence).rev <= revision;
    } catch {
      return true;
    }
  });
  if (kept.length === rest.length) return project;
  const files = new Map(project.files);
  if (kept.length) files.set(EVIDENCE_INDEX, new TextEncoder().encode(`${[header, ...kept].join("\n")}\n`));
  else files.delete(EVIDENCE_INDEX);
  return { ...project, files };
}

/** The records naming a file (or an archive member) whose bytes hash as `bytes` do: where an exported file came from. */
export function findEvidence(project: Project | null, bytes: Uint8Array): { readonly record: ExportEvidence; readonly file: EvidenceFile }[] {
  const hash = sha256Bytes(bytes);
  const found: { record: ExportEvidence; file: EvidenceFile }[] = [];
  for (const record of evidenceOf(project).records) {
    for (const f of record.files) for (const x of [f, ...(f.members ?? [])]) if (x.sha256 === hash) found.push({ record, file: x });
  }
  return found;
}
