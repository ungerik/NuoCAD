// What a design file says, apart from when and by what it was written: a linked design (component.insert_design) is changed
// when its content is, not when it was only saved again. Shared by the core (component.links) and the hosts that look at the
// files (src/mcp/links.ts, src/ui/linkHandles.ts).

import { sha256 } from "../util/sha256.js";
import { isRecord } from "../util/json.js";
import { DocumentLog, type Entry } from "../log/document.js";
import { assetsOf, readDesignFile } from "./container.js";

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

const baseName = (file: string): string => file.split(/[\\/]/u).filter(Boolean).at(-1) ?? file;

/** Why the design file at `file` cannot be linked into the design `own`, or null: it is that design, or links it. */
export function linkCycle(bytes: Uint8Array, file: string, own: string | null): string | null {
  const chain = own === null ? null : file === own ? [own] : linksBackTo(bytes, own);
  return chain ? `a design can't be linked into itself: ${[own!, ...(file === own ? [] : [file]), ...chain].map(baseName).join(" → ")}` : null;
}
