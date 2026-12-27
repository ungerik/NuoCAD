// Opens a design link (docs/plans/2026-12-27-design-links.md; the link itself is read in src/project/link.ts): from the
// page's address as it loads, from one pasted into the open tab, and from File › Open Link…. A demo plays, any other
// design opens as an unsaved copy, unless the link says `mode=`. A link is a stranger's: it never replaces work unasked,
// a design that does not finish building can be stopped, and one that took the page down is not tried again unasked.

import { type DesignRead, type Project, type ReadBounds } from "../project/container";
import { projectUpTo } from "../project/handover";
import { builtOtherwise, designLink, fromBase64Url, LINKED_FILE_EXPANDED, linkHash, MAX_FILE_TEXT, readLinkHash, readLinkText, type DesignLink, type LinkMode, type LinkOptions } from "../project/link";
import { crc32 } from "../util/crc32";
import { errorText } from "../util/error";
import { version } from "../version";
import { dropPicks, lookFrom, picks, playDemo, useDemos, watchDesign, type Watch } from "./demos";
import { desktop } from "./desktop";
import { designName, openLinked, readPicked } from "./file";
import { fetchDesign } from "./fetchDesign";
import { reloadOnHotUpdate } from "./hot";
import { answerLink, askLink, tellLink, useLinkWindow } from "./linkWindow";
import type { Pace } from "./pacing";
import { shownRevision, stopReplay } from "./replay";
import { kernelSettled, openRevision, unsaved, useStore } from "./store";
import { settleVoice, voiceBusy } from "./voice";

/** How long a linked design may keep the runtime busy before the page offers Stop. */
export const BUILD_PATIENCE_MS = 10_000;

/** How long a built-in demo's file may take to load. */
const DEMO_TIMEOUT_MS = 30_000;

/** The session's note of the link being opened, by its checksum: one found as the page loads did not finish. */
const NOTE = "nuocad.link";

const FAILED = "The link did not open";

/** The link that did not finish before the page loaded, by its note. */
let unfinished: string | null = null;

/** The link under way, counted: a later one replaces it. */
let newest = 0;
/** How many links' designs are taking their place: what changes meanwhile is their own doing. */
let opening = 0;
/** The opening the page's address asked for, while it is under way: its number once it has one. */
let addressed: { link: number | null } | null = null;
/** Whether the address's link is still to open: not once a later one took its place. */
const addressOpening = () => addressed !== null && (addressed.link === null || addressed.link === newest);

/** Follows the page's address: the link it holds now, and each one pasted into the tab later. `ready` settles once the
 *  app runs and the demos are listed. */
export function followAddress(ready: Promise<unknown>): () => void {
  unfinished = recall();
  const open = () => void ready.then(() => openAddress(location.hash));
  if (location.hash.length > 1) open();
  addEventListener("hashchange", open);
  addEventListener("pagehide", leave);
  return () => {
    removeEventListener("hashchange", open);
    removeEventListener("pagehide", leave);
  };
}

/** A page left while the runtime answers is no failure of the link. */
function leave(): void {
  if (!stuck()) forget();
}

async function openAddress(hash: string): Promise<void> {
  // Another address since: its own event opens it.
  if (hash !== location.hash) return;
  const r = readLinkHash(hash);
  // Another address, so the person went on from the link before: it opens nothing any more.
  leaveAddressed();
  if (!r.ok) return tellLink(FAILED, `${capital(r.what)}.`);
  if (!r.link) return;
  const own: NonNullable<typeof addressed> = (addressed = { link: null });
  const done = await openAddressed(r.link, hash, own);
  if (addressed === own) addressed = null;
  if (done === null) return;
  if ("error" in done) return tellLink(FAILED, ...done.error);
}

/** Gives up the link the address held, with its question. */
function leaveAddressed(): void {
  const own = addressed, pending = addressOpening();
  addressed = null;
  if (!own || !pending) return;
  if (own.link !== null) newest++;
  answerLink(null);
}

async function openAddressed(link: DesignLink, hash: string, own: { link: number | null }): Promise<{ readonly error: readonly string[] } | null> {
  if (unfinished === noteOf(link)) {
    unfinished = null;
    forget();
    if ((await askLink("This link did not finish last time", ["NuoCAD stopped answering while it built this design."], [{ id: "no", label: "Don't open it", primary: true }, { id: "yes", label: "Try again" }])) !== "yes") {
      if (hash === location.hash) dropAddress();
      return null;
    }
    if (hash !== location.hash) return null;
  }
  const opened = openLink(link);
  own.link = newest;
  const done = await opened;
  // Refused by the person, or overtaken: the address must not go on naming a design that is not shown. Another opening
  // of the same address since keeps it.
  if ((done === "kept" || done === "replaced") && addressed === own && hash === location.hash) dropAddress();
  return typeof done === "object" && "error" in done ? done : null;
}

export interface OpenedLink {
  readonly mode: LinkMode;
  readonly name: string;
  /** The revision of the linked design: as shown, or (playing) as it ends. */
  readonly revision: number;
  readonly warnings: readonly string[];
  /** The version it was made with, when this one builds something else; playing tells the person at its end. */
  readonly differs: string | null;
}

/** What became of a link: its design is open or plays, the person kept what they had, another link (or leaving its
 *  address) took its place, or why it did not open. */
export type LinkOutcome = { readonly opened: OpenedLink } | "kept" | "replaced" | { readonly error: readonly string[] };

/** Opens a link given as text (File › Open Link…, a nuocad:// address the system hands the desktop app), and says why
 *  in a window when it does not open. */
export async function openLinkText(text: string): Promise<void> {
  const r = await openTextLink(text);
  if (typeof r === "object" && "error" in r) await tellLink(FAILED, ...r.error);
}

/** As openLinkText, for a caller that says itself what went wrong (an agent's doc.open_link, `agent`). */
export async function openTextLink(text: string, agent = false): Promise<LinkOutcome> {
  const r = readLinkText(text);
  if (!r.ok) return { error: [`${capital(r.what)}.`] };
  const replayed = useStore.getState().replay !== null;
  const done = await openLink(r.link!, agent);
  // The address may hold an earlier link, whose design is not the one shown any more: another opened, or its playing
  // ended for one that then failed.
  const held = linkInAddress();
  const gone = held && ((typeof done === "object" && "opened" in done) || (replayed && useStore.getState().replay === null && plays(held)));
  if (gone && !opening && !addressOpening()) dropAddress();
  return done;
}

/** Opens a link's design; `agent`: for an agent, not the person. */
export async function openLink(link: DesignLink, agent = false): Promise<LinkOutcome> {
  const { source, options } = link;
  const demo = source.kind === "demo" ? useDemos.getState().list.find((d) => d.name === source.name) : undefined;
  if (source.kind === "demo" && !demo) return { error: [`This version of NuoCAD has no demo "${source.name}".`] };
  const mine = ++newest;
  const mode = options.mode ?? (demo ? "play" : "edit");
  const may = await mayStart(link, mode === "edit");
  if (mine !== newest) return "replaced";
  if (!may) return "kept";
  const s = useStore.getState();
  const asked = { design: s.designs, revision: openRevision(s), doc: s.doc };
  let pickedThen = picks();
  /** Whether something newer took the link's place while it loaded: another link, or a design or demo the person opened. */
  const overtaken = (): boolean => {
    if (mine !== newest) return true;
    if (useStore.getState().designs === asked.design && picks() <= pickedThen) return false;
    useStore.getState().say("The link was not opened, as you opened something else while it loaded");
    return true;
  };

  let load: () => Promise<Uint8Array>;
  let bounds: ReadBounds | undefined;
  let name = options.name ?? "";
  if (demo) {
    load = () => within(DEMO_TIMEOUT_MS, demo.load());
    name ||= demo.title;
  } else if (source.kind === "url") {
    const got = await fetchDesign(source.url);
    if (overtaken()) return "replaced";
    if (got === null) return "kept";
    if ("error" in got) return { error: [...got.error] };
    load = async () => got.bytes;
    bounds = got.bounds;
    name ||= designName(got.name);
  } else if (source.kind === "file") {
    const bytes = fromBase64Url(source.data);
    if (!bytes) return { error: ["The design in the link is damaged: it holds characters no link has."] };
    load = async () => bytes;
    bounds = { file: MAX_FILE_TEXT, total: LINKED_FILE_EXPANDED };
    name ||= "Linked design";
  } else return { error: ["This version of NuoCAD cannot open such a link."] };

  remember(link);
  opening++;
  const done = watchRuntime(name);
  try {
    // Solids wait for the kernel anyway: until it is there, nothing says how long this design takes.
    await kernelSettled();
    if (overtaken()) return "replaced";
    const dropped = dropPicks();
    pickedThen = picks();
    await dropped;
    if (overtaken()) return "replaced";
    let bytes: Uint8Array;
    let read: DesignRead;
    try {
      bytes = await load();
      read = await readPicked(bytes, bounds);
    } catch (e) {
      if (overtaken()) return "replaced";
      return { error: [`${name}: ${errorText(e)}`] };
    }
    if (overtaken()) return "replaced";
    if (!read.ok) return { error: refusal(source.kind === "file", name, read) };
    // A link cut to its first few characters is no zip any more, and would read as an empty log.
    if (source.kind === "file" && !read.zip) return { error: CUT };
    const project = read.project;
    const said = link.ignored.length ? ` (this version of NuoCAD does not know, and left out: ${link.ignored.join(", ")})` : "";

    if (mode === "edit") {
      const cut = options.at !== undefined ? projectUpTo(project, options.at) : project;
      const opened = await openLinked(cut, name, asked, agent);
      if (opened === null) return "kept";
      if ("error" in opened) return { error: [`${name}: ${opened.error}`] };
      useStore.getState().say(`Opened ${name} from a link, as your own copy: Save asks where to keep it${opened.warnings.length ? ` (${opened.warnings.join("; ")})` : ""}${said}`);
      if (options.cam) {
        lookFrom(options.cam);
        useStore.getState().requestFit();
      }
      const differs = differsNow(cut);
      if (differs) sayDifference(name, differs);
      return { opened: { mode, name, revision: openRevision(useStore.getState()), warnings: opened.warnings, differs } };
    }
    const watch: Watch = { ...watchOf(options), kind: demo ? "demo" : "design", view: mode === "view" };
    const loaded = async () => bytes;
    const began = demo ? await playDemo({ ...demo, load: loaded }, async () => read, watch) : await watchDesign({ name, title: name, load: loaded }, async () => read, watch);
    if (began === false) return { error: [useStore.getState().status?.text ?? `${name} did not play.`] };
    if (began === null) return "replaced";
    if (mine !== newest) {
      // Its address was left while it was built, or a later link is on its way.
      if (useDemos.getState().playing?.project === project) await stopReplay();
      return "replaced";
    }
    if (said) useStore.getState().say(`${name}${said}`);
    const rp = useStore.getState().replay;
    if (!rp) return "replaced";
    const differs = atEnd(rp) ? differsNow(project) : null;
    atItsEnd = { project, name };
    tellAtEnd();
    return { opened: { mode, name, revision: mode === "view" ? shownRevision(rp) : (rp.histories.everything.at(-1)?.index ?? -1) + 1, warnings: [], differs } };
  } finally {
    opening--;
    // A replay goes on asking the runtime for steps: it is watched until it ends.
    done(mode !== "edit" && useDemos.getState().playing !== null);
  }
}

/** What a link's options ask of the replay. */
export function watchOf(o: LinkOptions): Omit<Watch, "kind"> {
  const mode = o.pace ?? (o.speed !== undefined && o.step === undefined ? "recorded" : "even");
  const pace: Partial<Pace> = { mode, ...(o.step !== undefined ? { intervalMs: o.step * 1000 } : {}), ...(o.speed !== undefined ? { speed: o.speed } : {}) };
  return { pace, ...(o.at !== undefined ? { at: o.at } : {}), ...(o.loop ? { loop: true } : {}), ...(o.paused ? { paused: true } : {}), ...(o.ui === "none" ? { bare: true } : {}), ...(o.cam ? { cam: o.cam } : {}) };
}

const CUT = ["This link is incomplete: it was probably cut by the app it was sent with.", "Ask for the design as a file, or for a link sent another way."];

/** Why a linked file was refused. A link cut short lost the zip's directory, which stands at its end. */
function refusal(inLink: boolean, name: string, read: Extract<DesignRead, { ok: false }>): string[] {
  if (inLink && (read.code === "E_PROJECT_ZIP" || read.code === "E_PROJECT_FORMAT")) return CUT;
  return [`${name}: ${read.what} (${read.code}).`];
}

/** Whether the link may start: nothing unsaved, or the person agrees. Playing replaces nothing, but a linked design that
 *  hangs the runtime takes the open one with it. */
async function mayStart(link: DesignLink, replaces: boolean): Promise<boolean> {
  await useStore.getState().settled();
  // As Open… does: a voice note under way becomes part of the design first, or replacing it would be asked about twice.
  if (replaces) await settleVoice();
  const s = useStore.getState();
  if (!unsaved(s) && !voiceBusy()) return true;
  const text = replaces ? `${s.doc.name} has changes that are not saved. Opening the link here replaces it.` : `${s.doc.name} has changes that are not saved. They stay while the linked design plays, but save them first if you don't trust the link: a design that never finishes building takes this tab with it.`;
  const here = { id: "here", label: replaces ? "Replace it" : "Play it here" } as const;
  const tab = { id: "tab", label: "Open in a new tab", primary: true, now: () => void window.open(designLink(link.source, link.options, location.href.replace(/#.*$/s, "")), "_blank", "noopener") } as const;
  // The desktop app has one window.
  const answer = await askLink("Open the link?", [text], desktop() ? [{ id: "no", label: "Cancel", primary: true }, here] : [tab, here, { id: "no", label: "Cancel" }]);
  return answer === "here";
}

/** The version a design was made with, when what is shown (all its steps) is not what that version built. */
function differsNow(project: Project): string | null {
  const state = useStore.getState().snapshot?.state;
  return state ? builtOtherwise(project, state, version) : null;
}

function sayDifference(name: string, made: string): void {
  void tellLink("This design builds differently now", `${name} was made with NuoCAD ${made}. This version (${version}) builds something else from the same steps, so check it before you use it.`);
}

/** The linked design playing or viewed, until its last step was shown: only then can the results be compared. */
let atItsEnd: { readonly project: Project; readonly name: string } | null = null;

const atEnd = (rp: NonNullable<ReturnType<typeof useStore.getState>["replay"]>) => !rp.playing && rp.at >= rp.histories[rp.history].length;

function tellAtEnd(): void {
  const rp = useStore.getState().replay;
  // A question waits for its answer: telling now would answer it with no. Told once it is answered (below).
  if (!atItsEnd || !rp || !atEnd(rp) || useLinkWindow.getState().question) return;
  const { project, name } = atItsEnd;
  atItsEnd = null;
  const made = differsNow(project);
  if (made) sayDifference(name, made);
}

useLinkWindow.subscribe((n, p) => {
  if (p.question && !n.question) tellAtEnd();
});

/** A promise's answer, or an error once `ms` have passed. */
function within<T>(ms: number, answer: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`it did not load within ${ms / 1000} seconds`)), ms);
    void answer.then(resolve, reject).finally(() => clearTimeout(late));
  });
}

// ---- A design that does not finish building ------------------------------------------------------------------------

/** Whether the runtime has kept a request waiting longer than a linked design gets, OpenCascade's own loading apart. */
function stuck(): boolean {
  const s = useStore.getState();
  const since = s.waitingSince();
  return since !== null && !s.kernelLoading && s.ready && Date.now() - Math.max(since, watchedFrom) > BUILD_PATIENCE_MS;
}

let watchedFrom = 0;
let watching: ReturnType<typeof setInterval> | null = null;

/** Shows "Still building…" whenever the runtime keeps a request waiting; the answer ends it, or (true) leaves it until
 *  the replay ends. The page's own clock: the runtime is a worker, so a hung one leaves the page live. */
function watchRuntime(name: string): (untilReplayEnds: boolean) => void {
  if (watching) clearInterval(watching);
  watchedFrom = Date.now();
  void kernelSettled().then(() => (watchedFrom = Date.now()));
  let replaying = false;
  const own = setInterval(() => {
    if (replaying && !useStore.getState().replay) return end();
    const building = stuck() ? name : null;
    if (useLinkWindow.getState().building !== building) useLinkWindow.setState({ building });
  }, 500);
  watching = own;
  const end = () => {
    clearInterval(own);
    if (watching !== own) return;
    watching = null;
    useLinkWindow.setState({ building: null });
    forget();
  };
  return (untilReplayEnds) => {
    if (untilReplayEnds) replaying = true;
    else end();
  };
}

/** Stop: the page again without the link. The runtime can't be told to give up, so its worker goes with the page. */
export function stopBuilding(): void {
  forget();
  dropAddress();
  location.reload();
}

const noteOf = (link: DesignLink) => crc32(new TextEncoder().encode(linkHash(link.source, link.options))).toString(16);
function remember(link: DesignLink): void {
  storage((s) => s.setItem(NOTE, noteOf(link)));
}
const recall = () => storage((s) => s.getItem(NOTE));
function forget(): void {
  storage((s) => s.removeItem(NOTE));
}
/** The tab's storage, which a browser may refuse. */
function storage<T>(use: (s: Storage) => T): T | null {
  try {
    return use(sessionStorage);
  } catch {
    return null;
  }
}

// ---- The address ---------------------------------------------------------------------------------------------------

/** The address without the link. */
function dropAddress(): void {
  if (location.hash.length > 1) history.replaceState(null, "", location.pathname + location.search);
}

/** The link the address holds, if any. */
function linkInAddress(): DesignLink | null {
  if (typeof location === "undefined" || location.hash.length < 2) return null;
  const r = readLinkHash(location.hash);
  return r.ok ? r.link : null;
}

const plays = (link: DesignLink) => (link.options.mode ?? (link.source.kind === "demo" ? "play" : "edit")) !== "edit";

// The address names the linked design until the first edit, until another takes its place, or until its playing ends:
// passed on after that, it would not show what the person sees. A link still opening keeps its address.
useStore.subscribe((n, p) => {
  if (n.replay !== p.replay) {
    // Another replay in its place, or none.
    if (!n.replay) atItsEnd = null;
    else if (atItsEnd) tellAtEnd();
  }
  if (opening || addressOpening()) return;
  const ended = p.replay !== null && n.replay === null;
  if (!ended && p.designs === n.designs && !(unsaved(n) && !unsaved(p))) return;
  const link = linkInAddress();
  if (link && (!ended || plays(link) || p.designs !== n.designs)) dropAddress();
});

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
