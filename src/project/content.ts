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

/** `value` without the records of where linked files lie, and with the files it names by what they are `called` now. */
function unlinked(value: unknown, called: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return called.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => unlinked(v, called));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (k === "link" && isRecord(v) && typeof v["file"] === "string" ? [] : [[k, unlinked(v, called)]])));
}

/** The `entries` of a design and the design `files` they read, without any record of where a linked file lies, in the files
 *  linked in those files too: what goes to somebody else says nothing of the folders it came from. */
export function withoutPaths<T>(entries: readonly T[], files: Iterable<readonly [string, Uint8Array]>, depth = 0): { entries: T[]; files: Map<string, Uint8Array> } {
  const called = new Map<string, string>(), out = new Map<string, Uint8Array>();
  for (const [name, bytes] of files) {
    const read = name.endsWith(".nuocad") && depth < MAX_DEPTH ? readDesignFile(bytes) : null;
    let now = bytes;
    if (read?.ok) {
      const [head, ...lines] = read.project.log.split("\n"), inner = withoutPaths(lines.map((l): unknown => (l.trim() ? JSON.parse(l) : l)), Object.entries(assetsOf(read.project)), depth + 1);
      const log = [head, ...inner.entries.map((e) => (typeof e === "string" ? e : JSON.stringify(e)))].join("\n");
      if (log !== read.project.log) now = writeProject({ ...newProject(log), files: inner.files });
    }
    const as = now === bytes ? name : assetName(now, "nuocad");
    if (as !== name) called.set(name, as);
    out.set(as, now);
  }
  return { entries: entries.map((e) => unlinked(e, called) as T), files: out };
}

const baseName = (file: string): string => file.split(/[\\/]/u).filter(Boolean).at(-1) ?? file;

/** Why the design file at `file` cannot be linked into the design `own`, or null: it is that design, or links it. */
export function linkCycle(bytes: Uint8Array, file: string, own: string | null): string | null {
  const chain = own === null ? null : file === own ? [own] : linksBackTo(bytes, own);
  return chain ? `a design can't be linked into itself: ${[own!, ...(file === own ? [] : [file]), ...chain].map(baseName).join(" → ")}` : null;
}
