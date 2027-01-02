// What a design file says, apart from when and by what it was written: a linked design (component.insert_design) is changed
// when its content is, not when it was only saved again. Shared by the core (component.links) and the hosts that look at the
// files (src/mcp/links.ts, src/ui/linkHandles.ts).

import { sha256 } from "../util/sha256.js";
import { isRecord } from "../util/json.js";
import { DocumentLog, type Entry } from "../log/document.js";
import { assetName, assetsOf, newProject, readDesignFile, writeProject } from "./container.js";

/** How deep linkedFilesIn looks into designs linked in designs. */
const MAX_DEPTH = 32;

/** The SHA-256 of a design's log without its header line (the app and the time of the save), or null where the bytes are no
 *  design file. The files the log reads are named in it by their own hashes. */
export function designContent(bytes: Uint8Array): string | null {
  const read = readDesignFile(bytes);
  if (!read.ok) return null;
  const log = read.project.log, line = log.indexOf("\n");
  return sha256(line < 0 ? "" : log.slice(line + 1).trimEnd());
}

/** A design file linked in a design, as the design's log records where it was read. */
interface LinkedFile {
  readonly file: string;
  readonly asset: string;
}

/** The designs the log of a design file links where it stands now, those of suppressed steps too, as an unsuppress brings
 *  them back: an undone or broken link is none. One in a deleted component counts: what it brought may be used elsewhere, which
 *  only a replay tells, and a link too few would let a design link itself. Nothing where the log cannot be read. */
function linksIn(text: string): LinkedFile[] {
  if (!text.includes(".nuocad")) return [];
  const log = new DocumentLog();
  try {
    for (const line of text.split("\n").slice(1)) if (line.trim() !== "") log.append((JSON.parse(line) as { entry: Entry }).entry);
    const { steps, retracted, suppressed } = log.fold();
    return steps.flatMap(({ stepId, params: { link, path } }) => ((!retracted.has(stepId) || suppressed?.has(stepId)) && isRecord(link) && typeof link["file"] === "string" && typeof path === "string" && path.endsWith(".nuocad") ? [{ file: link["file"], asset: path }] : []));
  } catch {
    return [];
  }
}

/** The files through which the design file `bytes` links `file`, from the first linked one on and `file` at the end, or null
 *  where it does not: linking that design into `file` would link `file` into itself. */
export function linksBackTo(bytes: Uint8Array, file: string, depth = 0): string[] | null {
  const read = depth < MAX_DEPTH ? readDesignFile(bytes) : null;
  if (!read?.ok) return null;
  const files = assetsOf(read.project);
  for (const l of linksIn(read.project.log)) {
    if (l.file === file) return [file];
    const inner = files[l.asset];
    const on = inner ? linksBackTo(inner, file, depth + 1) : null;
    if (on) return [l.file, ...on];
  }
  return null;
}

/** `value` with the files it names by what they are `called` now. */
function renamed(value: unknown, called: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return called.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => renamed(v, called));
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renamed(v, called)])) : value;
}

/** What an entry holds, in a log's record or alone. */
const entryOf = (e: unknown): unknown => (isRecord(e) && isRecord(e["entry"]) ? e["entry"] : e);

/** The record of where the file lies that an entry (a step or an amend) links, or null. */
function linkOf(at: unknown): Record<string, unknown> | null {
  const link = isRecord(at) && isRecord(at["params"]) ? at["params"]["link"] : null;
  return isRecord(link) && typeof link["file"] === "string" ? link : null;
}

/** The log of a design file as its first line and its records. A last line that was cut off is none, as to any reader of it. */
function recordsOf(log: string): { head: string; records: unknown[]; cut: boolean } {
  const [head, ...lines] = log.split("\n").filter((l) => l.trim());
  const records = lines.flatMap((l): unknown[] => { try { return [JSON.parse(l)]; } catch { return []; } });
  return { head: head ?? "", records, cut: records.length < lines.length };
}

const designIn = (name: string, bytes: Uint8Array) => { const read = name.endsWith(".nuocad") ? readDesignFile(bytes) : null; return read?.ok ? read.project : null; };

/** Where the files lie that the `entries` of a design link, and those the design `files` in it do. */
export function placesIn(entries: readonly unknown[], files: Iterable<readonly [string, Uint8Array]>, seen = new Set<string>()): Set<string> {
  const out = new Set<string>();
  for (const e of entries) for (const v of Object.values(linkOf(entryOf(e)) ?? {})) if (typeof v === "string" && baseName(v) !== v) out.add(v);
  for (const [name, bytes] of files) {
    if (seen.has(name)) continue;
    seen.add(name);
    const project = designIn(name, bytes);
    if (project) for (const p of placesIn(recordsOf(project.log).records, Object.entries(assetsOf(project)), seen)) out.add(p);
  }
  return out;
}

/** The `entries` of a design and the design `files` they read, without any record of where a linked file lies, in the files
 *  linked in those files too: what goes to somebody else says nothing of the folders it came from. What an entry says it was
 *  done for names only the file of each of the `places` (placesIn). `done`: the files seen so far. */
export function withoutPaths<T>(entries: readonly T[], files: Iterable<readonly [string, Uint8Array]>, places: ReadonlySet<string>, done = new Map<string, readonly [string, Uint8Array]>()): { entries: T[]; files: Map<string, Uint8Array> } {
  const called = new Map<string, string>(), out = new Map<string, Uint8Array>();
  for (const [name, bytes] of files) {
    let now = done.get(name);
    if (!now) {
      now = [name, bytes];
      const project = designIn(name, bytes);
      if (project) {
        const { head, records, cut } = recordsOf(project.log), held = assetsOf(project), inner = withoutPaths(records, Object.entries(held), places, done);
        if (cut || inner.files.size !== Object.keys(held).length || [...inner.files.keys()].some((k) => !(k in held)) || JSON.stringify(inner.entries) !== JSON.stringify(records)) {
          const clean = writeProject({ ...newProject([head, ...inner.entries.map((e) => JSON.stringify(e)), ""].join("\n")), files: inner.files });
          now = [assetName(clean, "nuocad"), clean];
        }
      }
      done.set(name, now);
    }
    if (now[0] !== name) called.set(name, now[0]);
    out.set(...now);
  }
  // A longer path before one it holds, then any other way to write a path to such a file, as from the folder of the project.
  const long = [...places].sort((a, b) => b.length - a.length), names = [...new Set(long.map(baseName))];
  const other = names.length ? new RegExp(`[^\\s"'\`]*[\\\\/](${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gu") : null;
  const told = (text: string) => { const t = long.reduce((x, p) => x.replaceAll(p, () => baseName(p)), text); return other ? t.replace(other, (_all, name: string) => name) : t; };
  const clean = (e: T): T => {
    const at = entryOf(e);
    if (!isRecord(at)) return e;
    const bare: Record<string, unknown> = { ...at, ...(typeof at["intent"] === "string" ? { intent: told(at["intent"]) } : {}) };
    if (linkOf(at)) bare["params"] = Object.fromEntries(Object.entries(at["params"] as object).filter(([k]) => k !== "link"));
    return renamed(at === e ? bare : { ...(e as object), entry: bare }, called) as T;
  };
  return { entries: entries.map(clean), files: out };
}

const baseName = (file: string): string => file.split(/[\\/]/u).filter(Boolean).at(-1) ?? file;

/** Why the design file at `file` cannot be linked into the design `own`, or null: it is that design, or links it. */
export function linkCycle(bytes: Uint8Array, file: string, own: string | null): string | null {
  const chain = own === null ? null : file === own ? [own] : linksBackTo(bytes, own);
  return chain ? `a design can't be linked into itself: ${[own!, ...(file === own ? [] : [file]), ...chain].map(baseName).join(" → ")}` : null;
}
