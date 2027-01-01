// What a design file says, apart from when and by what it was written: a linked design (component.insert_design) is changed
// when its content is, not when it was only saved again. Shared by the core (component.links) and the hosts that look at the
// files (src/mcp/links.ts, src/ui/linkHandles.ts).

import { sha256 } from "../util/sha256.js";
import { isRecord } from "../util/json.js";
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

/** The designs the log of a design file links, each as its last entry has it. */
function linksIn(log: string): LinkedFile[] {
  const at = new Map<string, { file?: string; asset?: string }>();
  for (const line of log.split("\n").slice(1)) {
    if (!line.includes(".nuocad")) continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const entry = isRecord(e) ? e["entry"] : null, step = isRecord(entry) ? entry["stepId"] : null, params = isRecord(entry) ? entry["params"] : null;
    if (typeof step !== "string" || !isRecord(params)) continue;
    const link = params["link"], path = params["path"], was = at.get(step) ?? {};
    at.set(step, { ...was, ...(isRecord(link) && typeof link["file"] === "string" ? { file: link["file"] } : {}), ...(typeof path === "string" && path.endsWith(".nuocad") ? { asset: path } : {}) });
  }
  return [...at.values()].filter((x): x is LinkedFile => x.file !== undefined && x.asset !== undefined);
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
