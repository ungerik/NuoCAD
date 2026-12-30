// Autosave and recovery (docs/plans/2026-12-21-file-storage.md, "Autosave and recovery"): while the design has unsaved
// changes, a copy of it is kept in the browser (keptCopies.ts), written shortly after each change. Saving the design, or
// putting another in its place, takes the copy away; what a crash, a closed tab or a power cut leaves behind is offered
// at the next start (dialogs/RecoveryWindow.tsx) and by File › Recover Unsaved Designs…. It never writes to the design's
// own file: only Save does.
//
// The timing and the page's lock are solidcraft-web's keep.rs, the window and its answers ui-egui's recovery_ui.rs
// (upstream read at solidcraft 0b976da3, ATTRIBUTION.md). The copy leaves out this sitting's session track.

import { create } from "zustand";
import { assetsOf, newProject, type Project } from "../project/container";
import { ASSET_PATTERN } from "../project/tree";
import type { SavedState } from "../storage/types";
import { errorText } from "../util/error";
import { desktop } from "./desktop";
import { confirmUser, dropChanges, linksReplaced } from "./file";
import { reloadOnHotUpdate } from "./hot";
import { browserCopies, type CopyStore, type KeptCopy, type KeptPlace } from "./keptCopies";
import { handlesNamed, holdTabLock, setNamedByCopies, TAB } from "./linkHandles";
import { appStorage, prefs, usePrefs } from "./prefs";
import { endTool } from "./sketch/tools";
import { useStorageUI, type FolderPlace } from "./storage";
import { openRevision, REPLAYING, unsaved, useStore, type AppState, type DocFile } from "./store";
import { recorder } from "./track";

/** A copy is written once the design has been still this long (ms)… */
const QUIET_MS = 800;
/** …or at the latest this long after the first change it does not hold. */
const MAX_WAIT_MS = 4000;
/** How long after a failed write the next one waits: a full store is not hit at every change. */
const RETRY_MS = 30_000;
/** A runtime that has not answered for this long (ms) counts as hanging. */
const HANGING_MS = 10_000;

/** What the user discarded with the desktop app's window, which had no time left to remove it: the page (TAB) whose copies
 *  they are, and the copies of pages before it that it was still to remove, as a JSON list. */
const DISCARDED_KEY = "nuocad.unsaved.discarded";

interface RecoveryState {
  /** Copies are kept here: false where the browser can't, and in an app that embeds NuoCAD. */
  readonly on: boolean;
  /** The copies that pages which are gone left, the newest first. */
  readonly copies: readonly KeptCopy[];
  readonly open: boolean;
}

export const useRecovery = create<RecoveryState>()(() => ({ on: false, copies: [], open: false }));

/** The copy of the open design, as last written. */
interface Current {
  readonly id: string;
  /** AppState.designs of the design it is of. */
  readonly design: number;
  readonly revision: number;
  readonly doc: DocFile;
  /** The files it holds; an asset's bytes are not kept here, as its name says what they are. */
  readonly files: ReadonlyMap<string, Uint8Array | null>;
}

let store: CopyStore | null = null;
let current: Current | null = null;
let copies = 0;
/** The copies that are to go: of a design that was saved or replaced, or recovered from. One that can't be deleted stays
 *  here until it can (upstream a284e7310e5: a failure must not leave a saved design's copy to be offered). */
const leaving = new Set<string>();
/** The copies designs were recovered from, with AppState.designs of the design each became: one goes once that design has
 *  a copy of its own, is saved or is replaced. With the setting off it stays until then, as the only copy there is. */
const recovered = new Map<string, number>();
/** The writes and removals, one at a time. */
let turn: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
/** When the first change the copy does not hold was made. */
let behindSince: number | null = null;
/** When a write or a deletion last failed, until all is well again. */
let failedAt: number | null = null;
/** Whether it was the open design's write: a deletion that fails does not slow the writes down. */
let writeFailed = false;

const isAsset = (name: string): boolean => ASSET_PATTERN.test(name);

/** The assets a log names, or more: a name in a text counts too, and is then just not found. */
const assetsNamed = (log: string): Set<string> => new Set(log.match(/assets\/[0-9a-f]{64}\.[a-z0-9]{1,8}/g));

/** Whether the open design is one to keep a copy of. */
const wanted = (s: AppState): boolean => prefs().keep_unsaved_in_browser && s.snapshot !== null && unsaved(s);
const ofOpen = (c: Current, s: AppState): boolean => c.design === s.designs;
const upToDate = (s: AppState): boolean => current !== null && ofOpen(current, s) && current.revision === openRevision(s) && current.doc === s.doc;

/** Where Save writes the open design. */
function placeNow(doc: DocFile): KeptPlace | null {
  if (doc.handle) {
    const name = (doc.handle as { name?: unknown }).name;
    return { kind: "file", name: typeof name === "string" ? name : doc.name, handle: doc.handle };
  }
  const { currentFolder, currentSaved } = useStorageUI.getState();
  return currentFolder ? { kind: "folder", ...currentFolder } : currentSaved ? { kind: "backend", saved: currentSaved } : null;
}

export const placeName = (p: KeptPlace | null): string | null => (p === null ? null : p.kind === "file" ? p.name : p.kind === "folder" ? p.dir.name : p.saved.locator.displayPath);

/** The open design's copy is no longer to be kept. */
const outdated = (s: AppState): boolean => current !== null && !(ofOpen(current, s) && wanted(s));

/** Lets go of the copies whose recovered design no longer needs them; true when there was one. */
function letGoOfRecovered(s: AppState): boolean {
  const before = leaving.size;
  for (const [id, design] of recovered) {
    if (design === s.designs && unsaved(s) && !upToDate(s)) continue;
    leaving.add(id);
    recovered.delete(id);
  }
  return leaving.size > before;
}

/** Brings the kept copies in line with the open design: its own written when it is behind, those that are to go deleted.
 *  One that can't be deleted does not keep the open design from being kept. */
async function bringUpToDate(to: CopyStore): Promise<void> {
  if (current && outdated(useStore.getState())) {
    leaving.add(current.id);
    current = null;
  }
  // First, as a full store then has room again.
  const before = await removeLeaving(to);
  await writeCopy(to);
  letGoOfRecovered(useStore.getState());
  const failed = (await removeLeaving(to)) ?? before;
  if (failed && leaving.size) throw new Error(`the copy of a design that needs none any more could not be deleted, so NuoCAD may offer it at the next start (${errorText(failed.why)})`);
  failedAt = null;
}

/** Deletes the copies that are to go, and answers why one could not be. */
async function removeLeaving(to: CopyStore): Promise<{ readonly why: unknown } | null> {
  let failed: { readonly why: unknown } | null = null;
  for (const id of leaving) {
    try {
      await to.remove(id);
      leaving.delete(id);
    } catch (e) {
      failed = { why: e };
    }
  }
  return failed;
}

/** The open design's copy could not be written, because of `e`. */
function notKept(e: unknown): never {
  writeFailed = true;
  throw new Error(`the unsaved changes could not be kept in case of a crash (${errorText(e)}). Save the design to keep them`);
}

/** Writes the copy of the open design when it is behind. */
async function writeCopy(to: CopyStore): Promise<void> {
  const isBehind = (s: AppState) => wanted(s) && !upToDate(s);
  if (!isBehind(useStore.getState())) return;
  behindSince = null;
  // The browser may have dropped it (the site's data cleared): then it is written whole again, not only what changed.
  if (current) {
    const { id } = current;
    if (!(await to.list().catch(notKept)).some((c) => c.id === id)) current = null;
  }
  const s = useStore.getState();
  if (!isBehind(s)) return;
  let read = await s.readLog(false);
  if (!read) return;
  const held = current?.files ?? new Map<string, null>();
  const inFile = s.doc.project?.files;
  if ([...assetsNamed(read.log)].some((n) => !held.has(n) && !inFile?.has(n))) read = await s.readLog(true);
  if (!read) return;
  // The page stayed live meanwhile: what is written is the log just read with what the design holds beside it now.
  const now = useStore.getState();
  if (now.designs !== s.designs || !wanted(now)) return;
  const { doc } = now;
  const named = assetsNamed(read.log);
  const files = new Map([...(doc.project?.files ?? []), ...Object.entries(read.assets)]);
  const put = new Map([...files].filter(([n, bytes]) => (isAsset(n) ? !held.has(n) : held.get(n) !== bytes)));
  const drop = [...held.keys()].filter((n) => !files.has(n) && !named.has(n));
  const id = current?.id ?? `${TAB}-${++copies}`;
  const copy: KeptCopy = {
    id,
    page: TAB,
    name: doc.name,
    place: placeNow(doc),
    at: Date.now(),
    steps: now.snapshot?.steps.length ?? 0,
    revision: read.revision,
    savedRevision: doc.savedRevision,
    changed: doc.changed === true,
    handles: [...handlesNamed(read.log)],
  };
  const design = { manifest: (doc.project ?? newProject("")).manifest, log: read.log };
  const write = (c: KeptCopy) => to.write(c, design, put, drop);
  await write(copy)
    // A handle this browser does not store: the design is kept, and Save asks where.
    .catch((e: unknown) => {
      if (e instanceof Error && e.name === "DataCloneError" && copy.place) return write({ ...copy, place: null });
      throw e;
    })
    .catch(notKept);
  const kept = new Map([...held, ...[...put].map(([n, bytes]) => [n, isAsset(n) ? null : bytes] as const)]);
  for (const n of drop) kept.delete(n);
  current = { id, design: now.designs, revision: read.revision, doc, files: kept };
  writeFailed = false;
}

/** Writes or removes the copy now, after what is under way; settles once that is done, failed or not. */
function keepNow(): Promise<void> {
  clearTimeout(timer);
  const to = store;
  if (!to) return turn;
  turn = turn.then(() => bringUpToDate(to)).then(schedule, (e: unknown) => {
    if (failedAt === null) useStore.getState().say(`Autosave: ${errorText(e)}`, true);
    failedAt = Date.now();
    schedule();
  });
  return turn;
}

const hidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";

/** Sets the next write: soon after the last change, not much later than the first. */
function schedule(): void {
  clearTimeout(timer);
  const s = useStore.getState();
  // Saved or replaced while its copy was being written.
  if (store && outdated(s)) return void keepNow();
  letGoOfRecovered(s);
  const behind = wanted(s) && !upToDate(s);
  if (!behind) behindSince = null;
  if (!store || (!behind && !leaving.size)) return;
  const now = Date.now();
  if (behind) behindSince ??= now;
  const due = failedAt !== null && (writeFailed || behindSince === null) ? failedAt + RETRY_MS : Math.min(now + QUIET_MS, (behindSince ?? now) + MAX_WAIT_MS);
  timer = setTimeout(() => void keepNow(), Math.max(0, due - now));
}

/** The design, what is saved of it or the setting changed. */
function changed(): void {
  const s = useStore.getState();
  // Nothing to keep any more: gone at once, so that a crash right after a Save offers nothing. A hidden page's timers
  // may wait a minute.
  if (letGoOfRecovered(s) || outdated(s) || (hidden() && !writeFailed && wanted(s) && !upToDate(s))) void keepNow();
  else schedule();
}

function onHidden(): void {
  if (hidden() && !upToDate(useStore.getState())) void keepNow();
}

/** The desktop app's page goes only with nothing unsaved or once the user chose Discard Changes (src/electron/main.ts):
 *  the copy goes too. A browser does not tell a page what the user answered, so there the copy stays; as it does where
 *  the runtime stopped or hangs, as then nothing could be saved and the window can only be closed that way. */
function onPageHide(): void {
  if (!desktop() || !useStore.getState().answers(HANGING_MS)) return;
  try {
    appStorage()?.setItem(DISCARDED_KEY, JSON.stringify([TAB, ...recovered.keys(), ...leaving]));
  } catch {
    // The copy is then offered at the next start.
  }
}

/** Removes the copy discarded with the window last time. */
async function forgetDiscarded(from: CopyStore): Promise<void> {
  const text = appStorage()?.getItem(DISCARDED_KEY);
  if (!text) return;
  let gone: Set<string>;
  try {
    gone = new Set(JSON.parse(text) as string[]);
  } catch {
    gone = new Set(); // damaged: every copy is offered
  }
  for (const c of await from.list()) if (gone.has(c.page) || gone.has(c.id)) await from.remove(c.id);
  appStorage()?.setItem(DISCARDED_KEY, "");
}

/** Starts keeping copies of the open design; `at` replaces the browser's store in tests. The answer ends it. */
export function startAutosave(at: CopyStore | null = browserCopies()): () => void {
  store = at;
  if (!at) return () => undefined;
  holdTabLock();
  useRecovery.setState({ on: true });
  setNamedByCopies(async () => new Set((await at.list()).flatMap((c) => c.handles)));
  const stops = [
    useStore.subscribe((s, p) => {
      if (s.snapshot !== p.snapshot || s.doc !== p.doc || s.designs !== p.designs || s.replay !== p.replay) changed();
    }),
    usePrefs.subscribe((s, p) => {
      if (s.prefs.keep_unsaved_in_browser !== p.prefs.keep_unsaved_in_browser) changed();
    }),
  ];
  const page = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener; document?: Document };
  page.document?.addEventListener("visibilitychange", onHidden);
  page.addEventListener?.("pagehide", onPageHide);
  return () => {
    for (const stop of stops) stop();
    page.document?.removeEventListener("visibilitychange", onHidden);
    page.removeEventListener?.("pagehide", onPageHide);
    clearTimeout(timer);
    setNamedByCopies(async () => new Set());
    store = current = behindSince = failedAt = null;
    writeFailed = false;
    leaving.clear();
    recovered.clear();
    useRecovery.setState({ on: false, copies: [], open: false });
  };
}

/** Settles once the copy holds the design as it is now (or could not be written). */
export const copyWritten = (): Promise<void> => keepNow();

// ---- Recovering ---------------------------------------------------------------------------------------------------------

/** Looks for the copies that pages which are gone left, the newest first. */
export async function lostCopies(): Promise<readonly KeptCopy[]> {
  if (!store) return [];
  // The copies first: a page takes its lock before it writes one, so the page of each copy listed that still lives is seen.
  const all = await store.list(), live = await store.livePages();
  const lost = live ? all.filter((c) => c.page !== TAB && !live.has(c.page) && !leaving.has(c.id) && !recovered.has(c.id)) : [];
  const found = lost.sort((a, b) => b.at - a.at);
  useRecovery.setState({ copies: found });
  return found;
}

/** At the start: opens the window when there is something to recover. */
export async function offerRecovery(): Promise<void> {
  if (!store) return;
  try {
    await forgetDiscarded(store);
    if ((await lostCopies()).length) useRecovery.setState({ open: true });
  } catch (e) {
    useStore.getState().say(`Autosave: ${errorText(e)}`, true);
  }
}

/** File › Recover Unsaved Designs…. */
export async function openRecovery(): Promise<void> {
  try {
    await lostCopies();
    useRecovery.setState({ open: true });
  } catch (e) {
    useStore.getState().say(`Recover: ${errorText(e)}`, true);
  }
}

/** Later: the copies stay for the next start. */
export const closeRecovery = (): void => useRecovery.setState({ open: false });

/** The copy is recovered or discarded: it is offered no more, and the window closes with the last. */
function taken(id: string): void {
  const copies = useRecovery.getState().copies.filter((c) => c.id !== id);
  useRecovery.setState({ copies, ...(copies.length ? {} : { open: false }) });
}

interface Permitted {
  queryPermission?(d: { mode: "readwrite" }): Promise<string>;
  requestPermission?(d: { mode: "readwrite" }): Promise<string>;
}

/** Whether the page may write to `handle` again, after asking the user when `ask` (in a click: a browser asks only then). */
async function mayWrite(handle: unknown, ask: boolean): Promise<boolean> {
  const h = handle as Permitted;
  try {
    return (await (ask ? h.requestPermission : h.queryPermission)?.call(h, { mode: "readwrite" })) === "granted";
  } catch {
    return false;
  }
}

/** The place Save may write the recovered design back to. A local file must not have been written since the copy was: it
 *  would hold newer work, which Save would replace without a word. A folder and a storage service are checked by Save. */
async function placeAgain(copy: KeptCopy, ask: boolean): Promise<{ readonly place: KeptPlace | null; readonly why?: string }> {
  const p = copy.place;
  if (!p || p.kind === "backend") return { place: p };
  if (!(await mayWrite(p.kind === "file" ? p.handle : p.dir, ask))) return { place: null, why: `Save asks where to write it, as the browser did not allow writing to ${placeName(p)}` };
  if (p.kind === "folder") return { place: p };
  try {
    const file = await (p.handle as { getFile(): Promise<{ lastModified: number }> }).getFile();
    return file.lastModified > copy.at ? { place: null, why: `${p.name} was saved after this copy was made, so Save asks where to write it` } : { place: p };
  } catch {
    return { place: null, why: `${p.name} is no longer there, so Save asks where to write it` };
  }
}

export type Recovered = { readonly name: string; readonly revision: number; readonly warnings: readonly string[] } | { readonly error: string };

/** Opens the copy `id` in place of the open design, with its changes still unsaved, and lets go of it once this page
 *  keeps one of its own. null: the user kept their unsaved changes. `agent`: an agent asked for it, in no click. */
export async function recoverDesign(id: string, agent = false): Promise<Recovered | null> {
  const from = store;
  const listed = useRecovery.getState().copies.find((c) => c.id === id);
  if (!from || !listed) return { error: "there is no such design to recover" };
  if (useStore.getState().replay) return { error: REPLAYING };
  try {
    const design = await from.read(id);
    if (!design) return taken(id), { error: `${listed.name} was recovered or discarded in another tab` };
    // As it was written with this design: its page may have saved it elsewhere after it was listed.
    const { copy } = design;
    // Before any other question, while the click still counts for the browser's.
    const { place, why } = await placeAgain(copy, !agent);
    if (!(await dropChanges("Recover"))) return null;
    if (useStore.getState().replay) return { error: REPLAYING };
    endTool();
    const project: Project = { manifest: design.manifest, log: design.log, files: design.files };
    // An agent's change that lands from here on refuses the open.
    const at = useStore.getState().snapshot;
    const r = await useStore.getState().replaceDocument({ kind: "open", log: design.log, assets: assetsOf(project), ...(at?.document !== undefined ? { over: { document: at.document, revision: at.state.revision } } : {}) }, agent);
    if (!r.ok) return { error: r.error.what };
    if (place?.kind === "folder") useStorageUI.getState().setCurrentFolder({ dir: place.dir, saved: place.saved } satisfies FolderPlace);
    else if (place?.kind === "backend") useStorageUI.getState().setCurrentSaved(place.saved satisfies SavedState);
    const revision = openRevision(useStore.getState());
    useStore.getState().setDoc({
      name: copy.name,
      savedRevision: copy.savedRevision,
      project,
      handle: place?.kind === "file" ? place.handle : null,
      ...(copy.changed || revision === copy.savedRevision ? { changed: true } : {}),
    });
    recorder.start();
    useStore.getState().requestFit();
    linksReplaced(design.log);
    taken(id);
    recovered.set(id, useStore.getState().designs);
    await copyWritten();
    const warnings = [...r.warnings, ...(why ? [why] : [])];
    useStore.getState().say(`Recovered ${copy.name}, which is not saved yet${warnings.length ? ` (${warnings.join("; ")})` : ""}`);
    return { name: copy.name, revision, warnings };
  } catch (e) {
    return { error: errorText(e) };
  }
}

/** Deletes the copies `ids` for good. */
export async function discardCopies(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await store?.remove(id);
    taken(id);
  }
}

/** Asks before copies are deleted, which nothing brings back. */
export const confirmDiscard = (which: readonly KeptCopy[]): boolean =>
  confirmUser(which.length === 1 ? `Discard the unsaved changes to ${which[0]!.name}? They cannot be recovered afterwards.` : `Discard the unsaved changes of all ${which.length} designs? They cannot be recovered afterwards.`);

/** How long ago `at` was, as upstream words it (recovery_ui.rs ago_between). */
export function ago(at: number, now = Date.now()): string {
  const min = Math.floor(Math.max(0, now - at) / 60_000);
  const [n, unit] = min < 60 ? [min, "min"] : min < 1440 ? [Math.floor(min / 60), "hour"] : [Math.floor(min / 1440), "day"];
  return n === 0 ? "just now" : `${n} ${unit}${n === 1 || unit === "min" ? "" : "s"} ago`;
}

// It subscribes to the store: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
