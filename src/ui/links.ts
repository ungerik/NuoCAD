// Linked STEP files in the app (step A3a, "Linked files (A3)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// decisions 56 and 57, and its "In the browser"): UI state (badges, focus watcher, notice on open), dialog actions
// (Update, Relink…, Break Link) and report formatting. Handle storage and file reading live in ./linkHandles.ts; the
// host-agnostic update workflow (bringInLinks) lives in ../mcp/links.ts so the app UI, the app's Agent access
// (src/ui/agent/links.ts) and the MCP server share it.

import { create } from "zustand";
import { bringInLinks, copyHash, notFormat, NOT_STEP, stepAssetHash, type BroughtIn, type LinkEntry, type LinkFailed, type LinkHost, type LinkRead } from "../mcp/links";
import type { LinkReport } from "../ops/linkUpdate";
import { errorText } from "../util/error";
import { DESIGN_FILES, pickFile, STEP_FILES, type PickedFile } from "./file";
import { forgetHandle, grantLink, hashOf, linkRecordFor, readLink, type Read } from "./linkHandles";
import { useStore, type AppState } from "./store";

export { forgetHandle, handlesNamed, hashOf, linkRecordFor, markSavedHandles, pruneLinkHandles, readLink, setLinkHandles, TAB, type HandleRecord, type LinkHandle, type LinkHandles, type Read, type Unread } from "./linkHandles";
export { NOT_STEP, stepAssetHash as assetHash, type BroughtIn, type LinkFailed, type LinkHost };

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

/** When a link's copy was read in (component.links `read_at`), as the Update Links dialog's Read column shows it: the
 *  date and time, short, in the person's own locale and time zone; blank when the log does not say. */
export function readAtText(iso: string | undefined): string {
  if (iso === undefined) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(d);
}

/** A link's file name as the notice and the dialog show it: the last part of a path (an MCP server's link), else as is. */
export function fileName(file: string): string {
  return file.split(/[\\/]/u).filter(Boolean).at(-1) ?? file;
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
    out.push("badge" in r ? { ...l, badge: r.badge, reason: r.reason } : { ...l, badge: r.hash === copyHash(l) ? "linked" : "changed" });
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

/** The links of a snapshot as its steps hold them (a file.insert_step or component.insert_design with a link record, suppressed or not): what makes the badges
 *  stale when it changes. Empty when the design has none. */
export function linkKey(s: Pick<AppState, "snapshot">): string {
  return (s.snapshot?.steps ?? [])
    .filter((x) => (x.command === "file.insert_step" || x.command === "component.insert_design") && (!x.retracted || x.suppressed || x.rolledBack) && typeof x.params["link"] === "object" && x.params["link"] !== null)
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

let opened = 0;

/** After a design was put in place (File › Open, Take over, New Design): its links looked at, and the notice shown when
 *  any file changed, is gone or was not checked; cleared when it has none (New Design). Nothing is read into the design
 *  on its own. A look overtaken by another design put in place shows nothing. */
export async function noticeLinksOnOpen(): Promise<string | null> {
  const seq = ++opened;
  useLinks.setState({ notice: null });
  // Looked at afresh: the same design opened again may find its files changed since (a file read before and not
  // changed since is not read again, `seen`).
  const links = await refreshLinks(true);
  if (seq !== opened) return null;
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

/** The imports ticked in the dialog: those it names, or, until the person ticks one, the Changed ones. An unchanged one
 *  that would only be resized (`older_units`) waits for its tick. */
export function tickedLinks(ticked: readonly string[] | null, links: readonly LinkView[]): string[] {
  return ticked ? links.filter((l) => ticked.includes(l.step)).map((l) => l.step) : links.filter((l) => l.badge === "changed").map((l) => l.step);
}

/** The Update Links dialog (store Dialog `updateLinks`): the imports ticked, by file.insert_step id; null until the
 *  person ticks or unticks one (the Changed ones are ticked). */
export interface UpdateLinksState {
  readonly kind: "updateLinks";
  readonly ticked: readonly string[] | null;
  /** Whether imports saved by a version that read an inch as 1 mm keep that size (component.update_links keep_units);
   *  absent: they get their real one. */
  readonly keepUnits?: boolean;
}

/** What the dialog says of an import saved by a version that read its file's inch as 1 mm. */
export const OLDER_UNITS_TIP = "saved by a version that read this file's inch as 1 mm: Update gives its parts their real size";

/** What an Update, a Relink or a Break Link did, for the dialog's report and the status line. */
export interface LinkOutcome {
  readonly text: string;
  readonly error: boolean;
  readonly report: readonly LinkReport[];
  readonly failed: readonly LinkFailed[];
  readonly unchanged: readonly { readonly component: string; readonly name: string }[];
  /** What the update warns of: the project's assets near the project file's limits (decision 56), say. */
  readonly warnings: readonly string[];
}

/** Shows `o`. When another design took the place of the one asked for (`design`, AppState.designs) meanwhile, only that is
 *  said: its parts and files are not this one's, nor for its session track. */
const settle = (o: LinkOutcome, design = useStore.getState().designs): LinkOutcome => {
  if (design !== useStore.getState().designs) o = { text: "Update Links: another design was opened meanwhile", error: true, report: [], failed: [], unchanged: [], warnings: [] };
  useLinks.setState({ outcome: o });
  useStore.getState().say(o.text, o.error);
  void refreshLinks(true);
  return o;
};

/** The app's store as a LinkHost: the person's own edits, in their undo history, to the design (AppState.designs) they were
 *  asked for in; reading the files can take a while. */
const storeHost = (design: number): LinkHost => ({
  async add(bytes, format) {
    const s = useStore.getState();
    const added = await s.addAsset(bytes, design);
    if (!added.ok) return { error: added.error.what };
    if (added.value.format !== format) {
      await s.dropAsset(added.value.asset);
      return { error: notFormat(format) };
    }
    return added.value.asset;
  },
  drop: (asset) => useStore.getState().dropAsset(asset),
  async apply(updates, intent, keepUnits) {
    const r = await useStore.getState().mutate({ op: "execute", id: "component.apply_link_update", params: { updates, ...(keepUnits ? { keep_units: true } : {}) } }, intent, design);
    if (!r.ok) return r;
    const lu = r.result.link_update;
    return { ok: true, report: lu?.report ?? [], failed: lu?.failed ?? [], warnings: [...(r.result.warnings ?? []), ...(lu?.warnings ?? [])], revision: r.result.revision };
  },
});

/** Brings browser-read links in through `bringInLinks` (src/mcp/links.ts). */
function bringIn(reads: readonly { readonly l: LinkEntry; readonly r: Read }[], host: LinkHost, keepUnits: boolean, unreadWhy: (l: LinkEntry, r: Extract<Read, { badge: unknown }>) => string): Promise<BroughtIn> {
  return bringInLinks(
    reads.map(({ l, r }) => ({ link: l, read: ("badge" in r ? { error: unreadWhy(l, r) } : r) as LinkRead })),
    host,
    keepUnits,
  );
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

/** Update in the Update Links dialog: the ticked links' files read again, asking for permission where the browser wants
 *  it (which needs the click), and brought in (bringIn). `keepUnits`: the dialog's Keep Saved Size. */
export async function updateLinks(links: readonly LinkEntry[], keepUnits = false): Promise<LinkOutcome> {
  const design = useStore.getState().designs, host = storeHost(design);
  // Permission first, one file after another, while the click still counts (reading a large file could outlast it);
  // then the reads.
  for (const l of links) await grantLink(l);
  const reads: { l: LinkEntry; r: Read }[] = [];
  for (const l of links) reads.push({ l, r: await readLink(l, true) });
  const b = await bringIn(reads, host, keepUnits, (l, r) => `${fileName(l.file)}: ${r.reason}`);
  if (b.refused) return settle({ text: `Update Links: ${b.refused.what.replace(/^component\.apply_link_update: /u, "")}`, error: true, report: [], failed: b.failed, unchanged: b.unchanged, warnings: [] }, design);
  return settle({ text: updateText(b.updated.length, b.unchanged.length, b.failed), error: b.failed.length > 0, report: b.report, failed: b.failed, unchanged: b.unchanged, warnings: b.warnings }, design);
}

/** Relink…: the file picked (its new place) becomes the link's, its handle kept under a new id; when its bytes differ
 *  from the copy's, it is matched as an update is (component.apply_link_update with the new record). Cancelled: nothing
 *  changes. The picker opens before anything else is awaited: a browser allows it only straight after the click. */
export async function relinkLink(l: LinkEntry): Promise<LinkOutcome | null> {
  const none = { report: [], failed: [], unchanged: [], warnings: [] };
  let picked: PickedFile | null;
  try {
    picked = await pickFile(l.importer.format === "nuocad" ? DESIGN_FILES : STEP_FILES);
  } catch (e) {
    return settle({ text: `Relink ${l.name}: ${errorText(e)}`, error: true, ...none });
  }
  if (!picked) return null;
  const design = useStore.getState().designs, host = storeHost(design);
  const link = await linkRecordFor(picked);
  const same = (await hashOf(picked.bytes, l.importer.format)) === copyHash(l);
  const asset = same ? l.path : await host.add(picked.bytes, l.importer.format);
  if (typeof asset !== "string") {
    await forgetHandle(link.handle);
    return settle({ text: `Relink ${l.name}: ${picked.name}: ${asset.error}`, error: true, ...none }, design);
  }
  // Only Update Links gives an older import its real size: a file's new place is no reason to resize its parts.
  const r = await host.apply([{ step: l.step, path: asset, link }], `Relink ${l.name} to ${picked.name}`, l.older_units === true);
  if (!r.ok) {
    if (!same) await host.drop(asset);
    await forgetHandle(link.handle);
    return settle({ text: `Relink ${l.name}: ${r.error.what.replace(/^component\.apply_link_update: /u, "")}`, error: true, ...none }, design);
  }
  const failed = r.failed;
  // Not taken: its new record is not written either, so the handle kept for it goes (and the copy, unless the log names it).
  if (failed.length) {
    if (!same) await host.drop(asset);
    await forgetHandle(link.handle);
  }
  const text = failed.length ? `Relink ${l.name}: ${failed.map((f) => `${f.name} ${f.error}`).join("; ")}` : `Relinked ${l.name} to ${picked.name}${same ? " (the same file as its copy)" : ""}`;
  return settle({ text, error: failed.length > 0, report: same ? [] : r.report, failed, unchanged: same ? [{ component: l.component, name: l.name }] : [], warnings: r.warnings }, design);
}

/** Break Link: the component keeps its bodies, faces and every reference, no longer read again (component.break_link). */
export async function breakLink(l: Pick<LinkEntry, "component" | "name">): Promise<LinkOutcome> {
  const r = await useStore.getState().mutate({ op: "execute", id: "component.break_link", params: { component: l.component } }, `Break Link ${l.name}`);
  if (!r.ok) return settle({ text: `Break Link: ${r.error.what.replace(/^component\.break_link: /u, "")}`, error: true, report: [], failed: [], unchanged: [], warnings: [] });
  const notices = r.result.break_link?.notices ?? [];
  return settle({ text: `Broke the link of ${l.name}${notices.length ? `: ${notices.join("; ")}` : ""}`, error: false, report: [], failed: [], unchanged: [], warnings: [] });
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
