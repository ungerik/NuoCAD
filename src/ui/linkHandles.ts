// Browser handle storage and file reading for linked STEP files (step A3a, "In the browser" of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md): keeps File System Access handles in IndexedDB under each link's
// `handle` id, prunes handles no saved file can name (HandleRecord's four rules), and reads a link's file through its
// handle with SHA-256 caching. Free of UI store, dialog and picker imports so both the app UI (src/ui/links.ts) and
// the app's Agent access (src/ui/agent/links.ts) can share it directly.

import type { LinkEntry } from "../mcp/links";
import { MAX_STEP_BYTES } from "../ops/assets";
import { designContent } from "../project/content";
import { errorText } from "../util/error";
import { sha256Bytes } from "../util/sha256";

/** The part of a File System Access file handle the app reads a link through (FileSystemFileHandle). */
export interface LinkHandle {
  readonly name?: string;
  queryPermission?(d: { mode: "read" }): Promise<string>;
  requestPermission?(d: { mode: "read" }): Promise<string>;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; readonly size?: number; readonly lastModified?: number }>;
}

/** Where the app keeps the handles of linked files, by the id a link's `handle` names; replaceable in tests, as setFileIO
 *  replaces the file pickers. A value is a HandleRecord, or (kept before records were) the handle itself. `entries` and
 *  `delete` let the app prune (pruneLinkHandles); `liveTabs` names the pages that are open now, or null when the browser
 *  cannot tell (no Web Locks). */
export interface LinkHandles {
  put(id: string, value: unknown): Promise<void>;
  get(id: string): Promise<unknown>;
  delete?(id: string): Promise<void>;
  entries?(): Promise<readonly (readonly [string, unknown])[]>;
  liveTabs?(): Promise<ReadonlySet<string> | null>;
}

/** What the store keeps under a handle id: the handle, the page (tab) that wrote it, and whether a saved project file's
 *  log names it.
 *
 *  Pruning (IndexedDB is shared by every design this browser opened, so it never deletes a handle a file may name):
 *  1. A handle whose Insert STEP or Relink was refused or cancelled goes at once: no entry names it.
 *  2. A Save (or Save a Copy) marks every handle its log names `saved`; it is kept for good, as any copy of that file
 *     (Save As, a copy on disk, undone entries included) may name it, and nothing can tell where those copies are.
 *  3. When this page puts another design in place of the open one (Open, Take over, New Design, after the person agreed
 *     to drop what was unsaved), the handles it wrote for that design and no save marked go: they are named only by
 *     entries that were never written to a file.
 *  4. When a design opens, a handle no save marked, written by a page that is gone (Web Locks: each page holds a lock
 *     named after its tab id while it lives) and that the opened design's log does not name goes too: that page closed
 *     before rule 3 could run. Where the browser cannot tell which pages live, nothing of another page's goes, and
 *     nothing a kept copy of an unsaved design names does (setNamedByCopies).
 *  A value kept before records were (a bare handle) is never pruned. */
export interface HandleRecord {
  readonly handle: unknown;
  readonly tab: string;
  readonly saved: boolean;
}

/** The handle ids the copies kept of unsaved designs name (src/ui/autosave.ts): rule 4 leaves them, as a design that
 *  is recovered still links those files. */
let namedByCopies: () => Promise<ReadonlySet<string>> = async () => new Set();
export function setNamedByCopies(named: () => Promise<ReadonlySet<string>>): void {
  namedByCopies = named;
}

function isRecordValue(v: unknown): v is HandleRecord {
  return typeof v === "object" && v !== null && "handle" in v && typeof (v as { tab?: unknown }).tab === "string" && typeof (v as { saved?: unknown }).saved === "boolean";
}

let handles: LinkHandles | null = null;

/** Sets the handle store (tests pass a stand-in; null goes back to the browser's). */
export function setLinkHandles(x: LinkHandles | null): void {
  handles = x;
  seen.clear();
  unsaved.clear();
}

function linkHandles(): LinkHandles {
  return (handles ??= browserHandles());
}

/** A fresh handle id (the link record's `handle`, at most 100 characters). */
function freshId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** This page's id, in the records it writes (HandleRecord.tab). */
export const TAB = freshId();
const LOCK = (tab: string) => `nuocad-linked-files/${tab}`;

type Locks = { request(name: string, f: () => Promise<void>): Promise<void>; query(): Promise<{ held?: readonly { name?: string }[] }> };
const locks = (): Locks | undefined => (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks;
let holding = false;

/** The pages open now (each holds its tab's lock), or null when the browser cannot tell. */
export async function liveByLocks(): Promise<ReadonlySet<string> | null> {
  const l = locks();
  if (!l) return null;
  try {
    const q = await l.query();
    const prefix = LOCK("");
    return new Set((q.held ?? []).flatMap((h) => (h.name?.startsWith(prefix) ? [h.name.slice(prefix.length)] : [])));
  } catch {
    return null;
  }
}

/** This page holds its tab's lock while it lives, from the first handle or design copy it keeps. */
export function holdTabLock(): void {
  const l = locks();
  if (holding || !l) return;
  holding = true;
  l.request(LOCK(TAB), () => new Promise<void>(() => undefined)).catch(() => (holding = false));
}

/** IndexedDB's, where the browser has it (a handle is structured-cloneable there); else a map for the page's lifetime. */
function browserHandles(): LinkHandles {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) {
    const map = new Map<string, unknown>();
    return { put: async (id, h) => void map.set(id, h), get: async (id) => map.get(id), delete: async (id) => void map.delete(id), entries: async () => [...map], liveTabs: async () => new Set([TAB]) };
  }
  const STORE = "handles";
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise((resolve, reject) => {
      const r = idb.open("nuocad-linked-files", 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
  const run = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await open();
    return new Promise<T>((resolve, reject) => {
      const req = f(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  };
  const entries = async (): Promise<(readonly [string, unknown])[]> => {
    const d = await open();
    return new Promise((resolve, reject) => {
      const out: (readonly [string, unknown])[] = [];
      const req = d.transaction(STORE, "readonly").objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push([String(c.key), c.value]);
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  };
  return {
    put: async (id, h) => void (await run("readwrite", (s) => s.put(h, id))),
    get: (id) => run("readonly", (s) => s.get(id)),
    delete: async (id) => void (await run("readwrite", (s) => s.delete(id))),
    entries,
    liveTabs: liveByLocks,
  };
}

/** The handles this page kept for the open design that no save marked yet (pruning's rule 3). */
const unsaved = new Set<string>();

/** The handle ids a log's text names (each link record's `handle`, in every entry, undone ones too). Taking a little
 *  more than the link records is safe: a handle named is kept. */
export function handlesNamed(log: string): Set<string> {
  return new Set([...log.matchAll(/"handle"\s*:\s*"((?:[^"\\]|\\.)*)"/gu)].map((m) => JSON.parse(`"${m[1]}"`) as string));
}

/** Rule 1: a handle kept for an Insert STEP or a Relink that did not land. */
export async function forgetHandle(id: string | undefined): Promise<void> {
  if (id === undefined) return;
  unsaved.delete(id);
  try {
    await linkHandles().delete?.(id);
  } catch {
    // Kept: pruning is never needed for the design to work.
  }
}

/** Rule 2: a Save's log written (or about to be: a cancelled Save only keeps more). Each handle it names is marked. */
export async function markSavedHandles(log: string): Promise<void> {
  const store = linkHandles();
  const named = handlesNamed(log);
  // Out of rule 3's reach at once, before any await: a design put in place right after this Save must not drop them.
  for (const id of named) unsaved.delete(id);
  for (const id of named) {
    try {
      const v = await store.get(id);
      if (isRecordValue(v) && !v.saved) await store.put(id, { ...v, saved: true } satisfies HandleRecord);
    } catch {
      // Unmarked: rule 3 and 4 then see it as unsaved; at worst Relink picks the file again.
    }
  }
}

/** Rules 3 and 4, once another design is in place of the open one: `log` is the new design's (none for New Design). */
export async function pruneLinkHandles(log = ""): Promise<void> {
  const store = linkHandles();
  const dropped = [...unsaved];
  unsaved.clear();
  try {
    for (const id of dropped) {
      const v = await store.get(id);
      if (isRecordValue(v) && !v.saved && v.tab === TAB) await store.delete?.(id);
    }
    if (!store.entries || !store.delete) return;
    const live = (await store.liveTabs?.()) ?? null;
    if (!live) return;
    const named = handlesNamed(log);
    const copies = await namedByCopies();
    for (const [id, v] of await store.entries()) {
      if (!isRecordValue(v) || v.saved || v.tab === TAB || live.has(v.tab) || named.has(id) || copies.has(id)) continue;
      await store.delete(id);
    }
  } catch {
    // Kept: pruning is never needed for the design to work.
  }
}

/** The link record Insert STEP writes for a picked file: its name as `file` (a browser knows no path) and, where the
 *  picker gave a handle, the id it is kept under. A browser without the API (Firefox, Safari, the file input) gives no
 *  handle: the import is still linked, with only `file`, so its badge is Unchecked and Update Links asks for the file
 *  (Relink…), as the plan's "In the browser" has it. A handle the store refuses to keep leaves the same record. */
export async function linkRecordFor(picked: { readonly name: string; readonly handle?: unknown }): Promise<{ file: string; handle?: string }> {
  if (!picked.handle) return { file: picked.name };
  const id = freshId();
  try {
    await linkHandles().put(id, { handle: picked.handle, tab: TAB, saved: false } satisfies HandleRecord);
    holdTabLock();
    unsaved.add(id);
    return { file: picked.name, handle: id };
  } catch {
    return { file: picked.name };
  }
}

/** Bytes' SHA-256 in hex: the browser's (off the page's thread), or NuoCAD's own where it has none (an insecure page).
 *  A design's is its content's (src/project/content.ts): a design saved again has not changed. */
export async function hashOf(bytes: Uint8Array, format: LinkEntry["importer"]["format"] = "step"): Promise<string> {
  const content = format === "nuocad" ? designContent(bytes) : null;
  if (content !== null) return content;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Bytes(bytes);
  const d = new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Why a link's file was not read: gone; a handle the browser wants permission for; no handle here; reading refused; or
 *  another error. The agent's component.links names them as the MCP server does (needs_permission for the first two
 *  the person's click settles). */
export type Unread = "missing" | "permission" | "no_handle" | "not_allowed" | "unreadable";

/** What reading a link's file gave: its bytes and hash (only the hash when it is known unchanged), or the badge, why
 *  not, and the reason the dialog shows. */
export type Read = { readonly bytes: Uint8Array; readonly hash: string } | { readonly hash: string } | { readonly badge: "missing" | "unchecked"; readonly unread: Unread; readonly reason: string };

/** Hashes of files read before, by handle id, with the size and time they had: a file that kept both is not read again
 *  each time the window regains focus. */
const seen = new Map<string, { size: number; modified: number; hash: string }>();

const NO_HANDLE = "this browser keeps no handle for the file (inserted elsewhere, or in a browser without file handles): Relink… picks it";

/** The handle a link names, or why there is none. */
async function handleOf(l: Pick<LinkEntry, "handle">): Promise<LinkHandle | { readonly unread: Unread; readonly reason: string }> {
  if (l.handle === undefined) return { unread: "no_handle", reason: NO_HANDLE };
  let v: unknown;
  try {
    v = await linkHandles().get(l.handle);
  } catch (e) {
    return { unread: "unreadable", reason: `the browser's store of file handles did not answer (${errorText(e)})` };
  }
  const h = isRecordValue(v) ? v.handle : v;
  return h && typeof (h as LinkHandle).getFile === "function" ? (h as LinkHandle) : { unread: "no_handle", reason: NO_HANDLE };
}

/** Reads a link's file through its handle, never asking for permission: a file not granted stays unread. `update`: the
 *  bytes are wanted (Update Links, which asked for permission first, grantLink), not only the hash. */
export async function readLink(l: Pick<LinkEntry, "handle" | "importer">, update: boolean): Promise<Read> {
  const h = await handleOf(l);
  if (!("getFile" in h)) return { badge: "unchecked", ...h };
  try {
    const perm = (await h.queryPermission?.({ mode: "read" })) ?? "granted";
    if (perm !== "granted") return { badge: "unchecked", unread: "permission", reason: update ? "reading the file was not allowed" : "the browser asks for permission to read the file: Update Links asks" };
    const f = await h.getFile();
    if (typeof f.size === "number" && f.size > MAX_STEP_BYTES) {
      return { badge: "unchecked", unread: "unreadable", reason: `the file has ${f.size} bytes, more than the ${MAX_STEP_BYTES} a design keeps` };
    }
    const known = l.handle !== undefined ? seen.get(l.handle) : undefined;
    if (!update && known && known.size === f.size && known.modified === f.lastModified) return { hash: known.hash };
    const b = new Uint8Array(await f.arrayBuffer());
    const hash = await hashOf(b, l.importer.format);
    if (l.handle !== undefined && typeof f.size === "number" && typeof f.lastModified === "number") seen.set(l.handle, { size: f.size, modified: f.lastModified, hash });
    return { bytes: b, hash };
  } catch (e) {
    const name = e instanceof Error || (typeof e === "object" && e !== null) ? (e as { name?: unknown }).name : undefined;
    if (name === "NotFoundError") return { badge: "missing", unread: "missing", reason: "the file is gone (moved, renamed or deleted): Relink… picks its new place" };
    if (name === "NotAllowedError" || name === "SecurityError") return { badge: "unchecked", unread: "not_allowed", reason: "reading the file was not allowed" };
    return { badge: "unchecked", unread: "unreadable", reason: `the file could not be read: ${errorText(e)}` };
  }
}

/** Asks the browser for permission to read a link's file, where it has a handle not granted yet (a prompt: only in a
 *  click). What it answers is read again by readLink. */
export async function grantLink(l: Pick<LinkEntry, "handle">): Promise<void> {
  const h = await handleOf(l);
  if (!("getFile" in h) || !h.requestPermission) return;
  try {
    if ((await h.queryPermission?.({ mode: "read" })) !== "granted") await h.requestPermission({ mode: "read" });
  } catch {
    // readLink says why the file cannot be read.
  }
}
