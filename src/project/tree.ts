// Pure logical project tree (docs/plans/2026-12-21-file-storage.md): converts between the in-memory `Project` and a
// validated relative-path byte map (`Map<string, Uint8Array>`), enforces container bounds and asset content hashes, and
// computes entry-level diffs so directory, Git, GitHub and cloud storage backends only write/upload changed files.
//
// Shared by ZIP (`container.ts`), local directory, OPFS, Git, GitHub, and cloud backends: every backend enforces the
// exact same bounds, path hygiene, manifest version checks, and SHA-256 asset integrity.

import { sha256Bytes } from "../util/sha256.js";
import { recompressPngMax } from "./png.js";

/** The extension a saved zip project gets. */
export const PROJECT_EXTENSION = ".nuocad";
export const PROJECT_FORMAT = "nuocad-project/1";
const FORMAT_PREFIX = "nuocad-project/";
const FORMAT_VERSION = 1;

export const MANIFEST_FILE = "manifest.json";
export const LOG_FILE = "log.jsonl";
export const PREVIEW_FILE = "preview.png";
/** What the design's bodies came out as when it was saved (file.save's `results`; src/ops/agent/saved.ts). */
export const RESULTS_FILE = "results.json";
export const ASSET_PATTERN = /^assets\/([0-9a-f]{64})\.[a-z0-9]{1,8}$/;

export const MAX_ENTRIES = 10_000;
export const MAX_PART_BYTES = 256 * 2 ** 20;
export const MAX_TOTAL_BYTES = 512 * 2 ** 20;

export const PROJECT_CODES = {
  /** Not a zip (no end-of-central-directory record), or a structure that does not add up. */
  zip: "E_PROJECT_ZIP",
  /** ZIP64, several disks, encryption or a compression other than stored and deflate. */
  unsupported: "E_PROJECT_UNSUPPORTED",
  /** More entries, a larger part or a larger total than the bounds allow. */
  bounds: "E_PROJECT_BOUNDS",
  /** An entry name that is absolute, climbs out (`..`), uses a backslash or a drive, or is empty. */
  path: "E_PROJECT_PATH",
  /** Two entries with the same name. */
  duplicate: "E_PROJECT_DUPLICATE",
  /** A part whose bytes do not match its CRC or declared length. */
  crc: "E_PROJECT_CRC",
  /** manifest.json or log.jsonl is missing, or the manifest is not a NuoCAD project's. */
  format: "E_PROJECT_FORMAT",
  /** The container is a newer version than this app reads. */
  newer: "E_PROJECT_NEWER",
  /** An asset whose name is not `assets/<sha256>.<ext>`, or whose bytes do not hash to its name. */
  asset: "E_PROJECT_ASSET",
} as const;
export type ProjectCode = (typeof PROJECT_CODES)[keyof typeof PROJECT_CODES];

export interface ProjectRefusal {
  readonly code: ProjectCode;
  readonly what: string;
}

export interface Project {
  /** The manifest as read, keys this app does not know included (they are written back). */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** log.jsonl's text. */
  readonly log: string;
  /** Every other file by its name: assets (hash-checked), preview.png, screenshots.jsonl, session tracks, audio.jsonl,
   *  evidence.jsonl and files this app does not know. */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export type ProjectRead = { readonly ok: true; readonly project: Project } | { readonly ok: false; readonly error: ProjectRefusal };

/** Bounds a project's parts are checked against (writeProject, projectToEntries, and AssetStore.add before a save). */
export interface ProjectBounds {
  /** The most bytes the parts may hold together, expanded (MAX_TOTAL_BYTES). */
  readonly total: number;
  /** The most bytes the project file itself may be (MAX_PART_BYTES). */
  readonly file: number;
}

export const PROJECT_BOUNDS: ProjectBounds = { total: MAX_TOTAL_BYTES, file: MAX_PART_BYTES };

/** A project writer will not write because a reader would refuse it (E_PROJECT_BOUNDS): thrown before any byte is
 *  written anywhere, so a save never replaces a file with one that does not load again. */
export class ProjectBoundsError extends Error {
  readonly code = PROJECT_CODES.bounds;
}

/** What a refusal past the total or the file's bound advises: the files a design keeps cannot be let go by a retract. */
const KEEPS_EVERY_FILE = "a design keeps every file its log names, imports undone, deleted or amended to another file included, so a large import goes into a design of its own";

/** Why an entry name may not be used, or null: only relative POSIX paths that stay inside the project root. */
export function pathError(name: string): string | null {
  if (name === "" || name.length > 1024) return "has an empty or overlong name";
  if (name.includes("\\")) return "uses a backslash";
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return "is an absolute path";
  if (name.includes("\0")) return "contains a NUL character";
  const segments = name.replace(/\/$/, "").split("/");
  if (segments.some((s) => s === ".." || s === "." || s === "")) return "climbs out of the archive or has an empty segment";
  // Save hands the names to fflate as object keys: "__proto__" would set the object's prototype, not name a file.
  if (name === "__proto__" || segments.includes("__proto__")) return "is named __proto__";
  return null;
}

/** Why parts of these sizes are past the bounds readers keep before any is serialized (entries, a part, total bytes),
 *  or null. */
export function partsRefusal(parts: readonly (readonly [string, number])[], bounds: ProjectBounds = PROJECT_BOUNDS): string | null {
  if (parts.length > MAX_ENTRIES) return `the project would have ${parts.length} parts, more than the ${MAX_ENTRIES} a project may hold`;
  let total = 0;
  for (const [name, bytes] of parts) {
    if (bytes > MAX_PART_BYTES) return `${name} is ${bytes} bytes, more than the ${MAX_PART_BYTES} a part may be`;
    total += bytes;
  }
  return total > bounds.total ? `the project's parts are ${total} bytes together, more than the ${bounds.total} a project may hold: ${KEEPS_EVERY_FILE}` : null;
}

/** Why a project file of `bytes` (at least, `atLeast`) is past what readProject reads, or null. */
export function fileRefusal(bytes: number, bounds: ProjectBounds = PROJECT_BOUNDS, atLeast = false): string | null {
  return bytes > bounds.file ? `the project file would be ${atLeast ? "at least " : ""}${bytes} bytes, more than the ${bounds.file} a project may be: ${KEEPS_EVERY_FILE}` : null;
}

/** Converts a `Project` into a deterministic, bounds-checked map of relative file paths to bytes. Throws
 *  `ProjectBoundsError` when entry count, per-part size, or total size exceed `bounds`, or `Error` for an invalid path.
 *  When `maxPngCompression` is true (used when saving outside a zip file: directories, Git, GitHub, OPFS), PNG
 *  screenshots such as `preview.png` (non-content-addressed PNGs) are recompressed with maximum PNG compression. */
export function projectToEntries(
  project: Project,
  bounds: ProjectBounds = PROJECT_BOUNDS,
  options?: { readonly includeSessions?: boolean | undefined; readonly maxPngCompression?: boolean | undefined },
): Map<string, Uint8Array> {
  const enc = new TextEncoder();
  const includeSessions = options?.includeSessions !== false;
  const maxPng = options?.maxPngCompression === true;
  const entries = new Map<string, Uint8Array>();
  entries.set(MANIFEST_FILE, enc.encode(JSON.stringify({ ...project.manifest, format: PROJECT_FORMAT }) + "\n"));
  entries.set(LOG_FILE, enc.encode(project.log));
  for (const name of [...project.files.keys()].sort()) {
    if (name === MANIFEST_FILE || name === LOG_FILE) continue;
    if (!includeSessions && name.startsWith("sessions/")) continue;
    const bad = pathError(name);
    if (bad) throw new Error(`entry ${JSON.stringify(name)} ${bad}`);
    let bytes = project.files.get(name)!;
    // Outside a zip file, apply max PNG compression only to `preview.png` (screenshot assets in `assets/` are already
    // max-compressed before hashing in `addScreenshot`, and unknown `.png` files stay untouched).
    if (maxPng && name === PREVIEW_FILE) {
      bytes = recompressPngMax(bytes);
    }
    entries.set(name, bytes);
  }
  const sizes = [...entries.entries()].map(([name, bytes]) => [name, bytes.length] as const);
  const refused = partsRefusal(sizes, bounds);
  if (refused) throw new ProjectBoundsError(refused);
  return entries;
}

const MANAGED_PROJECT_FILES = new Set([
  MANIFEST_FILE,
  LOG_FILE,
  PREVIEW_FILE,
  RESULTS_FILE,
  "screenshots.jsonl",
  "audio.jsonl",
  "evidence.jsonl",
]);

/** The recorder's track names (src/ui/track.ts): `s` and the time it began. */
const SESSION_PATTERN = /^sessions\/s\d+\.jsonl$/;

/** A name as a file system that ignores case (macOS, Windows) compares it: there `Notes.txt` is the user's `notes.txt`. */
export const foldName = (name: string): string => name.normalize("NFC").toLowerCase();

/** Whether `rel` is a name NuoCAD gives a file of an unpacked project. Only these are ever deleted from a folder or a
 *  repository: `assets/` and `sessions/` may hold files of the user's own too. */
export function isManagedProjectPath(rel: string): boolean {
  return MANAGED_PROJECT_FILES.has(rel) || ASSET_PATTERN.test(rel) || SESSION_PATTERN.test(rel);
}

/** What a folder is ahead of a save into it: a NuoCAD project, one that holds a file of a name NuoCAD would overwrite and
 *  isn't a project ("foreign": a web app's manifest.json), or "free". `names`: the files in it. */
export function folderUse(names: Iterable<string>, manifest: Uint8Array | null): "project" | "foreign" | "free" {
  const all = new Set(names);
  if (![...all].some((n) => MANAGED_PROJECT_FILES.has(foldName(n)))) return "free";
  if (!manifest || !all.has(LOG_FILE)) return "foreign";
  try {
    const m = JSON.parse(new TextDecoder().decode(manifest)) as { format?: unknown } | null;
    return typeof m?.format === "string" && m.format.startsWith(FORMAT_PREFIX) ? "project" : "foreign";
  } catch {
    return "foreign";
  }
}

/** The files whose change means that someone else saved the project: every one a save may write new contents to, but the
 *  preview and the results, which hold nothing of the user's. A folder's revision token is made of them. */
export const REVISION_FILES: readonly string[] = [LOG_FILE, MANIFEST_FILE, "screenshots.jsonl", "audio.jsonl", "evidence.jsonl"];

/** A folder's revision token from its files' times and sizes (`stamp`: null for a file not there), or undefined when it
 *  holds no log: there is nothing a save could overwrite. */
export function folderToken(stamp: (name: string) => string | null): string | undefined {
  return stamp(LOG_FILE) === null ? undefined : REVISION_FILES.map((f) => stamp(f) ?? "-").join("|");
}

/** Every folder a save of `entries` may write to or clean up in, "" for the project's own, by its `foldName`. */
export function foldersOf(entries: ReadonlyMap<string, Uint8Array>): Set<string> {
  const out = new Set(["", "assets", "sessions"]);
  for (const name of entries.keys()) {
    for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) out.add(foldName(name.slice(0, at)));
  }
  return out;
}

export interface FolderSave {
  /** The entries to write, in write-before-reference order. */
  readonly write: readonly string[];
  /** The project's stale files to delete. */
  readonly remove: readonly string[];
  /** The digests of what the folder then holds of the project. */
  readonly digests: ReadonlyMap<string, string>;
}

/** The assets a save would leave as they are for their name and size (of a link, not known), whose bytes its caller compares
 *  first (planFolderSave's `damaged`): one changed in place would make the whole project unreadable. */
export function assetsToCompare(entries: ReadonlyMap<string, Uint8Array>, there: ReadonlyMap<string, number | null>): string[] {
  return [...entries].filter(([name, bytes]) => ASSET_PATTERN.test(name) && (there.get(name) === null || there.get(name) === bytes.length)).map(([name]) => name);
}

/** What a save of `entries` into an unpacked folder (or a repository's) writes and deletes. A file NuoCAD doesn't know,
 *  which came with the design, is written only once, where there is none and the folder doesn't ignore its name: it never
 *  replaces a file of the user's, and a design from a stranger can't bring in a `.github/workflows/` file. */
export function planFolderSave(o: {
  readonly entries: ReadonlyMap<string, Uint8Array>;
  /** The files there now, in the folders of `foldersOf`, and their sizes where known. */
  readonly there: ReadonlyMap<string, number | null>;
  /** Those of assetsToCompare whose bytes are not the design's. */
  readonly damaged?: ReadonlySet<string> | undefined;
  /** Whether the folder is a NuoCAD project: only there are stale files deleted. */
  readonly project: boolean;
  readonly ignores: (rel: string) => boolean;
  /** The digests of this design as last loaded from or saved here; undefined: another design is there, or none. */
  readonly previous?: ReadonlyMap<string, string> | undefined;
  /** What is there may have changed since: write every entry, delete all else of the project's. */
  readonly force?: boolean | undefined;
  /** Session tracks left out of this save stay where an earlier save of this design put them. */
  readonly includeSessions?: boolean | undefined;
}): FolderSave {
  const taken = new Set([...o.there.keys()].map(foldName));
  const kept = new Map([...o.entries].filter(([name]) => isManagedProjectPath(name) || (!o.ignores(name) && (!taken.has(foldName(name)) || o.previous?.has(name) === true))));
  const diff = diffEntries(o.previous, kept);
  // The project's own are written with `force` whatever the digests say, and when someone else deleted them there or
  // changed an asset, whose name says what is in it, so what a save leaves is always a whole project.
  const damaged = (name: string): boolean => o.damaged?.has(name) === true || (ASSET_PATTERN.test(name) && (o.there.get(name) ?? kept.get(name)!.length) !== kept.get(name)!.length);
  const again = diff.unchanged.filter((name) => isManagedProjectPath(name) && (o.force === true || !o.there.has(name) || damaged(name)));
  const write = orderEntriesForWrite([...diff.added, ...diff.modified, ...again]);
  const stale = (name: string): boolean =>
    isManagedProjectPath(name) && !kept.has(name) && !o.ignores(name) &&
    (!o.previous || o.force === true || o.previous.has(name)) &&
    !(o.previous && o.includeSessions === false && SESSION_PATTERN.test(name));
  return { write, remove: o.project ? [...o.there.keys()].filter(stale) : [], digests: diff.digests };
}

/** `project` for a save as one file that leaves out this sitting's session track, but not those `previous` had there. */
export function withoutNewSessions(project: Project, previous: ReadonlyMap<string, string> | undefined): Project {
  return { ...project, files: new Map([...project.files].filter(([name]) => !name.startsWith("sessions/") || previous?.has(name) === true)) };
}

/** Validates a raw entry map (from a ZIP, a local directory, OPFS, Git, or cloud) and builds a `Project`. */
export function entriesToProject(rawEntries: ReadonlyMap<string, Uint8Array>, bounds: ProjectBounds = PROJECT_BOUNDS): ProjectRead {
  const refuse = (code: ProjectCode, what: string): ProjectRead => ({ ok: false, error: { code, what } });
  if (rawEntries.size > MAX_ENTRIES) return refuse(PROJECT_CODES.bounds, `the project has ${rawEntries.size} entries, more than ${MAX_ENTRIES}`);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const [name, data] of rawEntries) {
    const bad = pathError(name);
    if (bad) return refuse(PROJECT_CODES.path, `entry ${JSON.stringify(name)} ${bad}`);
    if (data.length > MAX_PART_BYTES) return refuse(PROJECT_CODES.bounds, `entry ${JSON.stringify(name)} is ${data.length} bytes, more than ${MAX_PART_BYTES}`);
    total += data.length;
    if (total > bounds.total) return refuse(PROJECT_CODES.bounds, `the parts expand to more than ${bounds.total} bytes in total`);
    if (name.endsWith("/")) continue;
    files.set(name, data);
  }
  const manifestBytes = files.get(MANIFEST_FILE);
  const logBytes = files.get(LOG_FILE);
  if (!manifestBytes || !logBytes) {
    return refuse(PROJECT_CODES.format, `a NuoCAD project holds ${MANIFEST_FILE} and ${LOG_FILE}; this project lacks ${!manifestBytes ? MANIFEST_FILE : LOG_FILE}`);
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  } catch {
    return refuse(PROJECT_CODES.format, `${MANIFEST_FILE} is not JSON`);
  }
  const format = manifest !== null && typeof manifest === "object" && !Array.isArray(manifest) ? (manifest as Record<string, unknown>)["format"] : undefined;
  if (typeof format !== "string" || !format.startsWith(FORMAT_PREFIX)) return refuse(PROJECT_CODES.format, `${MANIFEST_FILE} names format ${JSON.stringify(format)}, not ${PROJECT_FORMAT}`);
  const version = Number(format.slice(FORMAT_PREFIX.length));
  if (!Number.isInteger(version) || version < 1) return refuse(PROJECT_CODES.format, `${MANIFEST_FILE} names format ${JSON.stringify(format)}, not ${PROJECT_FORMAT}`);
  if (version > FORMAT_VERSION) return refuse(PROJECT_CODES.newer, `the project is ${format}, newer than the ${PROJECT_FORMAT} this app reads: open it with a newer NuoCAD`);
  let log: string;
  try {
    log = new TextDecoder("utf-8", { fatal: true }).decode(logBytes);
  } catch {
    return refuse(PROJECT_CODES.format, `${LOG_FILE} is not UTF-8 text`);
  }
  files.delete(MANIFEST_FILE);
  files.delete(LOG_FILE);
  for (const [name, data] of files) {
    if (!name.startsWith("assets/")) continue;
    const m = ASSET_PATTERN.exec(name);
    if (!m) return refuse(PROJECT_CODES.asset, `asset ${JSON.stringify(name)} is not named assets/<sha256>.<ext>`);
    if (sha256Bytes(data) !== m[1]) return refuse(PROJECT_CODES.asset, `asset ${name} does not hash to its name: the file is damaged or was edited`);
  }
  return { ok: true, project: { manifest: manifest as Record<string, unknown>, log, files } };
}

/** SHA-256 digest of every entry, used for incremental diff saves across directory, Git, GitHub and cloud backends. */
export function entryDigests(entries: ReadonlyMap<string, Uint8Array>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, bytes] of entries) out.set(name, sha256Bytes(bytes));
  return out;
}

export interface EntriesDiff {
  readonly added: readonly string[];
  readonly modified: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
  readonly digests: ReadonlyMap<string, string>;
}

/** Orders project entry paths in crash-safe write-before-reference order: `assets/*` first, sidecars & `preview.png`
 *  next, `log.jsonl` second-to-last, and `manifest.json` last. */
export function orderEntriesForWrite(names: Iterable<string>): string[] {
  const priority = (name: string): number =>
    name.startsWith("assets/") ? 0 : name === LOG_FILE ? 2 : name === MANIFEST_FILE ? 3 : 1;
  return [...names].sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));
}

/** Computes which project entries were added, modified, removed or left unchanged compared to `previousDigests`. */
export function diffEntries(previousDigests: ReadonlyMap<string, string> | undefined, nextEntries: ReadonlyMap<string, Uint8Array>): EntriesDiff {
  const digests = entryDigests(nextEntries);
  const added: string[] = [];
  const modified: string[] = [];
  const unchanged: string[] = [];
  const removed: string[] = [];
  for (const [name, digest] of digests) {
    const prev = previousDigests?.get(name);
    if (prev === undefined) added.push(name);
    else if (prev !== digest) modified.push(name);
    else unchanged.push(name);
  }
  if (previousDigests) {
    for (const name of previousDigests.keys()) {
      if (!digests.has(name)) removed.push(name);
    }
  }
  return { added, modified, removed, unchanged, digests };
}
