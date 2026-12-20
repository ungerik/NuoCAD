// Linked STEP files in the app (step A3a, "Linked files (A3)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// decisions 56 and 57, and its "In the browser"). The core reads no files: the app is the host that does, as the MCP
// server is for an agent (src/mcp/links.ts). A browser knows no path, so the app keeps each linked file's handle (the File
// System Access API's, from Insert STEP's or Relink's picker) in IndexedDB under the link's `handle` id, which each insert
// and Relink writes anew; undoing a Relink brings back the record that names the handle before it, which stays kept.
//
// - linkStates reads component.links and, for each link whose handle the browser lets the page read without asking
//   (queryPermission, never a prompt), reads the file and compares its SHA-256 with the copy's asset name: Linked or
//   Changed; Missing when the file is gone; Unchecked when there is no handle here, or the browser wants permission.
// - updateLinks (Update in File › Update Links…, a click) asks for permission, reads each ticked file, adds the changed
//   ones as assets and makes one component.apply_link_update of them all, so one undo takes the whole update back.
// - relinkLink picks a file (its new place) and applies it as an update with the new link record; breakLink is
//   component.break_link. Every change to the design is a registry command (AGENTS.md, agent parity).
// - A notice on open names the changed and missing files and counts those not checked, with Update Links as its action.

import { create } from "zustand";
import type { LinkEntry } from "../mcp/links";
import type { LinkReport } from "../ops/linkUpdate";
import { sha256Bytes } from "../util/sha256";
import { errorText } from "../util/error";
import { pickFile, STEP_FILES, type PickedFile } from "./file";
import { useStore, type AppState } from "./store";

/** What the browser tree's badge says of a linked import (decision 56). */
export type LinkBadge = "linked" | "changed" | "missing" | "unchecked";

/** A badge's word, in the dialog as in the browser tree. */
export const BADGE_TEXT: Readonly<Record<LinkBadge, string>> = { linked: "Linked", changed: "Changed", missing: "Missing", unchecked: "Unchecked" };

/** What each badge means, as its tooltip where no reason is given. */
export const BADGE_TIP: Readonly<Record<LinkBadge, string>> = {
  linked: "the file is the copy the design builds from",
  changed: "the file changed since it was read: Update Links brings the change in",
  missing: "the file is gone: the design builds from its copy; Relink… picks its new place",
  unchecked: "not looked at yet: the browser needs permission, given on Update Links",
};

/** A link as component.links answers it, with what the app found of its file. */
export interface LinkView extends LinkEntry {
  readonly badge: LinkBadge;
  /** Why the badge is Missing or Unchecked (shown as its tooltip). */
  readonly reason?: string;
}

/** The part of a File System Access file handle the app reads a link through (FileSystemFileHandle). */
export interface LinkHandle {
  readonly name?: string;
  queryPermission?(d: { mode: "read" }): Promise<string>;
  requestPermission?(d: { mode: "read" }): Promise<string>;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; readonly size?: number; readonly lastModified?: number }>;
}

/** Where the app keeps the handles of linked files, by the id a link's `handle` names; replaceable in tests, as setFileIO
 *  replaces the file pickers. */
export interface LinkHandles {
  put(id: string, handle: unknown): Promise<void>;
  get(id: string): Promise<unknown>;
}

let handles: LinkHandles | null = null;

/** Sets the handle store (tests pass a stand-in; null goes back to the browser's). */
export function setLinkHandles(x: LinkHandles | null): void {
  handles = x;
  seen.clear();
}

function linkHandles(): LinkHandles {
  return (handles ??= browserHandles());
}

/** IndexedDB's, where the browser has it (a handle is structured-cloneable there); else a map for the page's lifetime. */
function browserHandles(): LinkHandles {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb) {
    const map = new Map<string, unknown>();
    return { put: async (id, h) => void map.set(id, h), get: async (id) => map.get(id) };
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
  return { put: async (id, h) => void (await run("readwrite", (s) => s.put(h, id))), get: (id) => run("readonly", (s) => s.get(id)) };
}

/** A fresh handle id (the link record's `handle`, at most 100 characters). */
function freshId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The link record Insert STEP writes for a picked file: its name as `file` (a browser knows no path) and, where the
 *  picker gave a handle, the id it is kept under. A browser without the API (Firefox, Safari, the file input) gives no
 *  handle: the import is still linked, with only `file`, so its badge is Unchecked and Update Links asks for the file
 *  (Relink…), as the plan's "In the browser" has it. A handle the store refuses to keep leaves the same record. */
export async function linkRecordFor(picked: PickedFile): Promise<{ file: string; handle?: string }> {
  if (!picked.handle) return { file: picked.name };
  const id = freshId();
  try {
    await linkHandles().put(id, picked.handle);
    return { file: picked.name, handle: id };
  } catch {
    return { file: picked.name };
  }
}

/** The SHA-256 a copy's asset name holds (assets/<sha256>.step), or null. */
export function assetHash(path: string): string | null {
  return /^assets\/([0-9a-f]{64})\.step$/u.exec(path)?.[1] ?? null;
}

/** Bytes' SHA-256 in hex: the browser's (off the page's thread), or NuoCAD's own where it has none (an insecure page). */
export async function hashOf(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256Bytes(bytes);
  const d = new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A link's file name as the notice and the dialog show it: the last part of a path (an MCP server's link), else as is. */
export function fileName(file: string): string {
  return file.split(/[\\/]/u).filter(Boolean).at(-1) ?? file;
}

/** What reading a link's file gave: its bytes and hash, or the badge and why. */
type Read = { readonly bytes: Uint8Array; readonly hash: string } | { readonly badge: "missing" | "unchecked"; readonly reason: string };

/** Hashes of files read before, by handle id, with the size and time they had: a file that kept both is not read again
 *  each time the window regains focus. */
const seen = new Map<string, { size: number; modified: number; hash: string }>();

const NO_HANDLE = "this browser keeps no handle for the file (inserted elsewhere, or in a browser without file handles): Relink… picks it";

/** The handle a link names, or why there is none. */
async function handleOf(l: LinkEntry): Promise<LinkHandle | string> {
  if (l.handle === undefined) return NO_HANDLE;
  let h: unknown;
  try {
    h = await linkHandles().get(l.handle);
  } catch (e) {
    return `the browser's store of file handles did not answer (${errorText(e)})`;
  }
  return h && typeof (h as LinkHandle).getFile === "function" ? (h as LinkHandle) : NO_HANDLE;
}

/** Reads a link's file through its handle, never asking for permission: a file not granted stays unread. `update`: the
 *  bytes are wanted (Update Links, which asked for permission first, grant), not only the hash. */
async function readLink(l: LinkEntry, update: boolean): Promise<Read | { readonly hash: string }> {
  const h = await handleOf(l);
  if (typeof h === "string") return { badge: "unchecked", reason: h };
  const bytes = update;
  try {
    const perm = (await h.queryPermission?.({ mode: "read" })) ?? "granted";
    if (perm !== "granted") return { badge: "unchecked", reason: update ? "reading the file was not allowed" : "the browser asks for permission to read the file: Update Links asks" };
    const f = await h.getFile();
    const known = l.handle !== undefined ? seen.get(l.handle) : undefined;
    if (!bytes && known && known.size === f.size && known.modified === f.lastModified) return { hash: known.hash };
    const b = new Uint8Array(await f.arrayBuffer());
    const hash = await hashOf(b);
    if (l.handle !== undefined && typeof f.size === "number" && typeof f.lastModified === "number") seen.set(l.handle, { size: f.size, modified: f.lastModified, hash });
    return { bytes: b, hash };
  } catch (e) {
    const name = e instanceof Error || (typeof e === "object" && e !== null) ? (e as { name?: unknown }).name : undefined;
    if (name === "NotFoundError") return { badge: "missing", reason: "the file is gone (moved, renamed or deleted): Relink… picks its new place" };
    if (name === "NotAllowedError" || name === "SecurityError") return { badge: "unchecked", reason: "reading the file was not allowed" };
    return { badge: "unchecked", reason: `the file could not be read: ${errorText(e)}` };
  }
}

/** Asks the browser for permission to read a link's file, where it has a handle not granted yet (a prompt: only in a
 *  click). What it answers is read again by readLink. */
async function grant(l: LinkEntry): Promise<void> {
  const h = await handleOf(l);
  if (typeof h === "string" || !h.requestPermission) return;
  try {
    if ((await h.queryPermission?.({ mode: "read" })) !== "granted") await h.requestPermission({ mode: "read" });
  } catch {
    // readLink says why the file cannot be read.
  }
}

/** The design's links (component.links), or why not. */
async function linkEntries(): Promise<LinkEntry[] | string> {
  const r = await useStore.getState().read("component.links", {});
  if (!r.ok) return r.error.what;
  return (r.value as { links?: LinkEntry[] }).links ?? [];
}

/** The design's links with the state of each file, as far as it can be known without asking the person: a file whose
 *  handle is not granted yet, or that has no handle here, is Unchecked. */
export async function linkStates(): Promise<LinkView[] | { error: string }> {
  const links = await linkEntries();
  if (typeof links === "string") return { error: links };
  // One file after another: a design's STEP files may be large, and only one is held at a time.
  const out: LinkView[] = [];
  for (const l of links) {
    const r = await readLink(l, false);
    out.push("badge" in r ? { ...l, badge: r.badge, reason: r.reason } : { ...l, badge: r.hash === assetHash(l.path) ? "linked" : "changed" });
  }
  return out;
}

/** The links as last looked at, by component, for the browser's badges and the Update Links dialog; the notice on open;
 *  and what the dialog's last Update, Relink or Break Link did. */
export interface LinksState {
  readonly links: readonly LinkView[];
  readonly error: string | null;
  readonly notice: string | null;
  readonly outcome: LinkOutcome | null;
}

export const useLinks = create<LinksState>(() => ({ links: [], error: null, notice: null, outcome: null }));

/** The links of a snapshot as its steps hold them (a live file.insert_step with a link record): what makes the badges
 *  stale when it changes. Empty when the design has none. */
export function linkKey(s: Pick<AppState, "snapshot">): string {
  return (s.snapshot?.steps ?? [])
    .filter((x) => x.command === "file.insert_step" && !x.retracted && typeof x.params["link"] === "object" && x.params["link"] !== null)
    .map((x) => JSON.stringify([x.stepId, x.params["path"], x.params["link"]]))
    .join("\n");
}

/** The refresh under way (or last made), and the links it was for. */
let current: { key: string; done: Promise<readonly LinkView[]> } | null = null;
let refreshes = 0;

/** Looks at the design's links again and shows what it found. One for the same links already under way is answered
 *  instead, unless `force` (the window regained focus: a file may have changed meanwhile). A refresh overtaken by a later
 *  one is not shown. */
export function refreshLinks(force = false): Promise<readonly LinkView[]> {
  const key = linkKey(useStore.getState());
  if (!force && current?.key === key) return current.done;
  const seq = ++refreshes;
  const done = (async (): Promise<readonly LinkView[]> => {
    const r = key === "" ? [] : await linkStates();
    if (seq !== refreshes) return "error" in r ? [] : r;
    if ("error" in r) {
      useLinks.setState({ error: r.error });
      return useLinks.getState().links;
    }
    useLinks.setState({ links: r, error: null, ...(r.length === 0 ? { notice: null } : {}) });
    return r;
  })();
  current = { key, done };
  return done;
}

/** Keeps the badges current while the browser tree is shown: when the design's links change (an insert, an update, an
 *  undo, another design opened) and when the window regains focus. Answers the function that stops it. */
export function watchLinks(): () => void {
  let last = linkKey(useStore.getState());
  if (last !== "") void refreshLinks();
  const off = useStore.subscribe((s) => {
    if (s.replay) return;
    const key = linkKey(s);
    if (key === last) return;
    last = key;
    void refreshLinks();
  });
  const focus = () => {
    if (linkKey(useStore.getState()) !== "") void refreshLinks(true);
  };
  addEventListener("focus", focus);
  return () => {
    off();
    removeEventListener("focus", focus);
  };
}

const many = (n: number) => (n === 1 ? "1 linked file" : `${n} linked files`);
const listed = (names: readonly string[]) => (names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", "));

/** The notice on open (decision 56): the changed files by name, the missing ones, and how many were not checked; null
 *  when every link's file is its copy. */
export function linkNotice(links: readonly LinkView[]): string | null {
  const of = (b: LinkBadge) => links.filter((l) => l.badge === b).map((l) => fileName(l.file));
  const changed = of("changed");
  const missing = of("missing");
  const unchecked = of("unchecked");
  const parts = [
    ...(changed.length ? [`${many(changed.length)} changed: ${listed(changed)}`] : []),
    ...(missing.length ? [`${many(missing.length)} missing: ${listed(missing)}`] : []),
    ...(unchecked.length ? [`${many(unchecked.length)} not checked`] : []),
  ];
  return parts.length ? parts.join("; ") : null;
}

/** After a design opened: its links looked at, and the notice shown when any file changed, is gone or was not checked.
 *  Nothing is read into the design on its own. */
export async function noticeLinksOnOpen(): Promise<string | null> {
  useLinks.setState({ notice: null });
  // Looked at afresh: the same design opened again may find its files changed since (a file read before and not
  // changed since is not read again, `seen`).
  const links = await refreshLinks(true);
  const notice = linkNotice(links);
  useLinks.setState({ notice });
  return notice;
}

/** The notice closed (its close, or its Update Links… taken). */
export function dismissLinkNotice(): void {
  useLinks.setState({ notice: null });
}

/** File › Update Links… (and the context menu of a Changed or Missing component): the dialog, the links listed with
 *  their state, looked at again. `tick`: the imports (file.insert_step ids) to tick; default the Changed ones. */
export function openUpdateLinks(tick?: readonly string[]): void {
  useLinks.setState({ notice: null, outcome: null });
  useStore.getState().openDialog({ kind: "updateLinks", ticked: tick ? [...tick] : null });
  void refreshLinks(true);
}

/** The imports ticked in the dialog: those it names, or, until the person ticks one, the Changed ones. */
export function tickedLinks(ticked: readonly string[] | null, links: readonly LinkView[]): string[] {
  return ticked ? links.filter((l) => ticked.includes(l.step)).map((l) => l.step) : links.filter((l) => l.badge === "changed").map((l) => l.step);
}

/** The Update Links dialog (store Dialog `updateLinks`): the imports ticked, by file.insert_step id; null until the
 *  person ticks or unticks one (the Changed ones are ticked). */
export interface UpdateLinksState {
  readonly kind: "updateLinks";
  readonly ticked: readonly string[] | null;
}

/** What an Update, a Relink or a Break Link did, for the dialog's report and the status line. */
export interface LinkOutcome {
  readonly text: string;
  readonly error: boolean;
  readonly report: readonly LinkReport[];
  readonly failed: readonly { readonly component: string; readonly name: string; readonly error: string }[];
  readonly unchanged: readonly { readonly component: string; readonly name: string }[];
}

const settle = (o: LinkOutcome): LinkOutcome => {
  useLinks.setState({ outcome: o });
  useStore.getState().say(o.text, o.error);
  void refreshLinks(true);
  return o;
};

/** A changed file's bytes in the design's assets: the asset's name, or why not (an image the picker let through goes). */
async function addCopy(bytes: Uint8Array): Promise<string | { error: string }> {
  const s = useStore.getState();
  const added = await s.addAsset(bytes);
  if (!added.ok) return { error: added.error.what };
  if (added.value.format !== "step") {
    await s.dropAsset(added.value.asset);
    return { error: "the file is no STEP file (ISO 10303-21 text) any more" };
  }
  return added.value.asset;
}

/** The status line's summary of an update. */
function updateText(updated: number, unchanged: number, failed: readonly { readonly name: string; readonly error: string }[]): string {
  const parts = [
    ...(updated ? [`${many(updated)} updated`] : []),
    ...(unchanged ? [`${many(unchanged)} unchanged`] : []),
    ...failed.map((f) => `${f.name} ${f.error}`),
  ];
  return `Update Links: ${parts.join("; ") || "nothing to update"}`;
}

/** Update in the Update Links dialog: the ticked links' files read again (asking for permission where the browser wants
 *  it, which needs the click), each changed one added as an asset and all of them brought in by one
 *  component.apply_link_update, so one undo restores every import. A file that cannot be read keeps its bodies and is
 *  named in `failed`, as upstream's; the others are updated. */
export async function updateLinks(links: readonly LinkEntry[]): Promise<LinkOutcome> {
  const failed: { component: string; name: string; error: string }[] = [];
  const unchanged: { component: string; name: string }[] = [];
  // Permission first, one file after another, while the click still counts (reading a large file could outlast it);
  // then the reads.
  for (const l of links) await grant(l);
  const reads: { l: LinkEntry; r: Read | { readonly hash: string } }[] = [];
  for (const l of links) reads.push({ l, r: await readLink(l, true) });
  const updates: { step: string; path: string }[] = [];
  const assets: string[] = [];
  for (const { l, r } of reads) {
    if ("badge" in r) {
      failed.push({ component: l.component, name: l.name, error: `keeps its bodies: ${fileName(l.file)}: ${r.reason}` });
      continue;
    }
    // The asset's name is the bytes' hash: the same bytes are unchanged without a read by the kernel.
    if (r.hash === assetHash(l.path) || !("bytes" in r)) {
      unchanged.push({ component: l.component, name: l.name });
      continue;
    }
    const asset = await addCopy(r.bytes);
    if (typeof asset !== "string") {
      failed.push({ component: l.component, name: l.name, error: `keeps its bodies: ${asset.error}` });
      continue;
    }
    assets.push(asset);
    updates.push({ step: l.step, path: asset });
  }
  if (!updates.length) return settle({ text: updateText(0, unchanged.length, failed), error: failed.length > 0, report: [], failed, unchanged });
  const s = useStore.getState();
  const one = links.find((l) => l.step === updates[0]!.step)!;
  const r = await s.mutate({ op: "execute", id: "component.apply_link_update", params: { updates } }, `Update Links: ${updates.length === 1 ? one.name : `${updates.length} linked files`}`);
  if (!r.ok) {
    for (const a of assets) await s.dropAsset(a);
    return settle({ text: `Update Links: ${r.error.what.replace(/^component\.apply_link_update: /u, "")}`, error: true, report: [], failed, unchanged });
  }
  const lu = r.result.link_update;
  // The copy of a file the update did not take is let go (dropAsset keeps an asset the log names).
  const notTaken = new Set((lu?.failed ?? []).map((f) => f.component));
  for (const u of updates) if (notTaken.has(links.find((l) => l.step === u.step)?.component ?? "")) await s.dropAsset(u.path);
  const all = [...failed, ...(lu?.failed ?? [])];
  const updated = updates.length - (lu?.failed.length ?? 0);
  return settle({ text: updateText(updated, unchanged.length, all), error: all.length > 0, report: lu?.report ?? [], failed: all, unchanged });
}

/** Relink…: the file picked (its new place) becomes the link's, its handle kept under a new id; when its bytes differ
 *  from the copy's, it is matched as an update is (component.apply_link_update with the new record). Cancelled: nothing
 *  changes. The picker opens before anything else is awaited: a browser allows it only straight after the click. */
export async function relinkLink(l: LinkEntry): Promise<LinkOutcome | null> {
  let picked: PickedFile | null;
  try {
    picked = await pickFile(STEP_FILES);
  } catch (e) {
    return settle({ text: `Relink ${l.name}: ${errorText(e)}`, error: true, report: [], failed: [], unchanged: [] });
  }
  if (!picked) return null;
  const link = await linkRecordFor(picked);
  const same = (await hashOf(picked.bytes)) === assetHash(l.path);
  const asset = same ? l.path : await addCopy(picked.bytes);
  if (typeof asset !== "string") return settle({ text: `Relink ${l.name}: ${picked.name}: ${asset.error}`, error: true, report: [], failed: [], unchanged: [] });
  const s = useStore.getState();
  const r = await s.mutate({ op: "execute", id: "component.apply_link_update", params: { updates: [{ step: l.step, path: asset, link }] } }, `Relink ${l.name} to ${picked.name}`);
  if (!r.ok) {
    if (!same) await s.dropAsset(asset);
    return settle({ text: `Relink ${l.name}: ${r.error.what.replace(/^component\.apply_link_update: /u, "")}`, error: true, report: [], failed: [], unchanged: [] });
  }
  const lu = r.result.link_update;
  const failed = lu?.failed ?? [];
  const text = failed.length ? `Relink ${l.name}: ${failed.map((f) => `${f.name} ${f.error}`).join("; ")}` : `Relinked ${l.name} to ${picked.name}${same ? " (the same file as its copy)" : ""}`;
  return settle({ text, error: failed.length > 0, report: same ? [] : (lu?.report ?? []), failed, unchanged: same ? [{ component: l.component, name: l.name }] : [] });
}

/** Break Link: the component keeps its bodies, faces and every reference, no longer read again (component.break_link). */
export async function breakLink(l: Pick<LinkEntry, "component" | "name">): Promise<LinkOutcome> {
  const r = await useStore.getState().mutate({ op: "execute", id: "component.break_link", params: { component: l.component } }, `Break Link ${l.name}`);
  if (!r.ok) return settle({ text: `Break Link: ${r.error.what.replace(/^component\.break_link: /u, "")}`, error: true, report: [], failed: [], unchanged: [] });
  const notices = r.result.break_link?.notices ?? [];
  return settle({ text: `Broke the link of ${l.name}${notices.length ? `: ${notices.join("; ")}` : ""}`, error: false, report: [], failed: [], unchanged: [] });
}

/** A report's rows (decision 56), as label and value, for the dialog: parts and placements when the file has any, then
 *  bodies, faces and the part properties the file changed. The conflicts and moved references are listed apart, each
 *  selecting its step. */
export function reportRows(r: LinkReport): { label: string; value: string; names?: string }[] {
  const counts = (c: { kept: readonly string[]; new: readonly string[]; gone: readonly string[] }) => `kept ${c.kept.length}, new ${c.new.length}, gone ${c.gone.length}`;
  const names = (c: { kept: readonly string[]; new: readonly string[]; gone: readonly string[] }) =>
    [c.new.length ? `new: ${c.new.join(", ")}` : "", c.gone.length ? `gone: ${c.gone.join(", ")}` : ""].filter(Boolean).join("\n");
  const any = (c: { kept: readonly string[]; new: readonly string[]; gone: readonly string[] }) => c.kept.length + c.new.length + c.gone.length > 0;
  const p = r.placements;
  return [
    ...(any(r.parts) ? [{ label: "Parts", value: counts(r.parts), names: names(r.parts) }] : []),
    ...(any(p) || p.user_moved.length
      ? [{ label: "Placements", value: `${counts(p)}${p.user_moved.length ? `, kept where you moved them ${p.user_moved.length}` : ""}`, names: [names(p), p.user_moved.length ? `kept where you moved them: ${p.user_moved.join(", ")}` : ""].filter(Boolean).join("\n") }]
      : []),
    { label: "Bodies", value: counts(r.bodies), names: names(r.bodies) },
    { label: "Faces", value: `kept ${r.faces.kept}, moved ${r.faces.moved}, new ${r.faces.new}, gone ${r.faces.gone}` },
    ...r.properties.map((x) => ({ label: x.property, value: `${x.from ?? "none"} → ${x.to ?? "none"}${x.hidden ? " (your value stays)" : ""}` })),
  ];
}
