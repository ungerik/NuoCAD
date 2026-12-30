// Unpacked projects in a folder the browser gives access to (docs/plans/2026-12-21-file-storage.md): one of the Browser
// Workspace (opfs.ts) or one the user picked (src/ui/storage.ts), which have the same interface. The main process's
// folders are localFs.ts's; what a save writes and deletes is the same everywhere (planFolderSave).

import { createIgnoreMatcher, MAX_IGNORE_BYTES, NUOCAD_IGNORE_FILE, type IgnoreMatcher } from "../project/ignore.js";
import {
  assetsToCompare,
  entriesToProject,
  entryDigests,
  foldersOf,
  foldName,
  folderToken,
  folderUse,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  planFolderSave,
  ProjectBoundsError,
  projectToEntries,
  type Project,
} from "../project/tree.js";
import { errorText } from "../util/error.js";
import { StorageError, type LoadedProject, type SavedState, type SaveOptions } from "./types.js";

/** The part of the standard file system handles used here (a stand-in in tests). */
export interface FolderFileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<{ readonly size: number; readonly lastModified: number; arrayBuffer(): Promise<ArrayBuffer>; text?(): Promise<string> }>;
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
}

export interface FolderHandle {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FolderHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FolderFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterableIterator<[string, FolderFileHandle | FolderHandle]>;
}

type BrowserFile = Awaited<ReturnType<FolderFileHandle["getFile"]>>;
const stampOf = (f: BrowserFile): string => `${f.lastModified}:${f.size}`;

/** A file of the folder itself, or null when there is none. */
async function fileIn(dir: FolderHandle, name: string): Promise<BrowserFile | null> {
  try {
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function matcherOf(dir: FolderHandle): Promise<IgnoreMatcher> {
  const f = await fileIn(dir, NUOCAD_IGNORE_FILE);
  return createIgnoreMatcher({ ignoreFileText: f && f.size <= MAX_IGNORE_BYTES ? new TextDecoder().decode(await f.arrayBuffer()) : null });
}

/** The revision token of the project in `dir` now. */
async function tokenOf(dir: FolderHandle): Promise<string | undefined> {
  const stamps = new Map<string, string>();
  for await (const [name, child] of dir.entries()) {
    if (child.kind === "file") stamps.set(name, stampOf(await child.getFile()));
  }
  return folderToken((name) => stamps.get(name) ?? null);
}

/** What the folder is ahead of a save into it (folderUse), and whether anything is in it. */
export async function useOfFolder(dir: FolderHandle): Promise<{ readonly use: "project" | "foreign" | "free"; readonly empty: boolean }> {
  const files: string[] = [];
  let empty = true;
  for await (const [name, child] of dir.entries()) {
    empty = false;
    if (child.kind === "file") files.push(name);
  }
  const manifest = await fileIn(dir, MANIFEST_FILE);
  const bytes = manifest && manifest.size <= MAX_PART_BYTES ? new Uint8Array(await manifest.arrayBuffer()) : null;
  return { use: folderUse(files, bytes), empty };
}

/** Reads the project in `dir`, without what its ignore rules leave out. `label` names it in errors. */
export async function readFolder(dir: FolderHandle, label: string): Promise<Omit<LoadedProject, "locator">> {
  const matcher = await matcherOf(dir);
  const entries = new Map<string, Uint8Array>();
  // As a save takes it, also of files the ignore rules leave out; ahead of reading, so a change meanwhile counts.
  const revisionToken = await tokenOf(dir);
  let total = 0;
  const walk = async (handle: FolderHandle, prefix: string): Promise<void> => {
    for await (const [name, child] of handle.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (matcher.ignores(rel, child.kind === "directory")) continue;
      if (child.kind === "directory") {
        await walk(child, rel);
        continue;
      }
      if (entries.size >= MAX_ENTRIES) throw new StorageError("TooLarge", `${label} has more than the ${MAX_ENTRIES} files a project may hold`);
      const f = await child.getFile();
      if (f.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${rel} is ${f.size} bytes, more than the ${MAX_PART_BYTES} a part may be`);
      total += f.size;
      if (total > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `${label} is larger than the ${MAX_TOTAL_BYTES} bytes a project may be`);
      entries.set(rel, new Uint8Array(await f.arrayBuffer()));
    }
  };
  await walk(dir, "");
  const read = entriesToProject(entries);
  if (!read.ok) throw new StorageError("BadFormat", `${label}: ${read.error.code}: ${read.error.what}`);
  return { project: read.project, revisionToken, entryDigests: entryDigests(entries) };
}

/** Writes the project into `dir`: only what changed or was damaged there, `log.jsonl` and `manifest.json` last. Refuses with a Conflict when it
 *  isn't as this design was last loaded or saved there, or holds other files of a project's names. */
export async function writeFolder(dir: FolderHandle, label: string, project: Project, options?: SaveOptions, signal?: AbortSignal): Promise<Omit<SavedState, "locator"> & { readonly files: number }> {
  let entries: Map<string, Uint8Array>;
  try {
    entries = projectToEntries(project, undefined, { includeSessions: options?.includeSessions, maxPngCompression: true });
  } catch (e) {
    if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
    throw new StorageError("IO", errorText(e), { cause: e });
  }
  const { previous, force } = options ?? {};
  const now = await tokenOf(dir);
  if (!force && previous?.revisionToken && now !== undefined && now !== previous.revisionToken) {
    throw new StorageError("Conflict", `${label} changed since it was opened or saved here`, { remoteRevision: now });
  }

  const { use } = await useOfFolder(dir);
  if (!force && !previous && use === "project") throw new StorageError("Conflict", `There is already a design at ${label}`);
  if (!force && use === "foreign") {
    throw new StorageError("Conflict", previous ? `${label} changed since it was opened or saved here` : `${label} is no NuoCAD project, but holds files a project's would overwrite (such as ${MANIFEST_FILE})`);
  }

  const matcher = await matcherOf(dir);
  const folders = foldersOf(entries);
  const there = new Map<string, number>();
  const look = async (handle: FolderHandle, prefix: string): Promise<void> => {
    for await (const [name, child] of handle.entries()) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (child.kind === "file") there.set(rel, (await child.getFile()).size);
      else if (folders.has(foldName(rel))) await look(child, rel);
    }
  };
  await look(dir, "");
  const parentOf = async (rel: string, create: boolean): Promise<[FolderHandle, string]> => {
    const parts = rel.split("/");
    let at = dir;
    for (const part of parts.slice(0, -1)) at = await at.getDirectoryHandle(part, { create });
    return [at, parts.at(-1)!];
  };
  const damaged = new Set<string>();
  for (const rel of assetsToCompare(entries, there)) {
    const [at, name] = await parentOf(rel, false);
    const now = await (await fileIn(at, name))?.arrayBuffer().catch(() => undefined);
    if (!now || !sameBytes(new Uint8Array(now), entries.get(rel)!)) damaged.add(rel);
  }
  const plan = planFolderSave({
    entries,
    there,
    damaged,
    project: use === "project",
    ignores: (rel) => matcher.ignores(rel),
    previous: previous?.entryDigests,
    force,
    includeSessions: options?.includeSessions,
  });
  // Reading large assets takes a while.
  if (!force && (await tokenOf(dir)) !== now) throw new StorageError("Conflict", `${label} changed while the design was saved`);
  if (signal?.aborted) throw new StorageError("Cancelled", "cancelled");
  for (const rel of plan.write) {
    const [at, name] = await parentOf(rel, true);
    await writeFile(await at.getFileHandle(name, { create: true }), entries.get(rel)!);
  }
  const left: string[] = [];
  for (const rel of plan.remove) {
    try {
      const [at, name] = await parentOf(rel, false);
      await at.removeEntry(name);
    } catch (e) {
      if (!(e instanceof Error && e.name === "NotFoundError")) left.push(rel);
    }
  }
  return { revisionToken: await tokenOf(dir), ...withLeftovers(plan.digests, left), files: entries.size };
}

/** What a save says of files it should have deleted and could not: the user is told, as opening the project reads them
 *  again, and the next save tries once more. */
export function withLeftovers(digests: ReadonlyMap<string, string>, left: readonly string[]): Pick<SavedState, "entryDigests" | "warnings"> {
  if (left.length === 0) return { entryDigests: digests };
  return { entryDigests: new Map([...digests, ...left.map((rel) => [rel, ""] as const)]), warnings: [`could not delete ${left.join(", ")}, which is no longer part of the design`] };
}

export async function writeFile(fh: FolderFileHandle, bytes: Uint8Array): Promise<void> {
  const out = await fh.createWritable();
  try {
    await out.write(bytes);
    await out.close();
  } catch (e) {
    await out.abort?.().catch(() => undefined);
    throw e;
  }
}
