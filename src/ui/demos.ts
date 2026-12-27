// The demo gallery (docs/plans/2026-11-18-construction-replay.md, "Feature demos", D3): Help › Demos… lists the demos
// of demos/ by feature group, and picking one plays it as Watch Recording plays a file, at the demo pace. The catalog
// is the app's: src/ui/demoCatalog.ts bundles demos/ and hands it over from main.tsx, so the library build (an
// embedding app) has no gallery unless it sets one (the plan's open point: app only for now).

import type { CallsFile, RecordedCall } from "../runtime/record";
import type { DesignRead } from "../project/container";
import { readDesignFile, sessionsOf } from "../project/container";
import { label } from "./commands";
import { pause, play, seek, shownRevision, startReplay, stopReplay, unpickedReplays, usePace } from "./replay";
import { projectUpTo } from "../project/handover";
import { openHandedOver } from "./file";
import type { Pace } from "./pacing";
import { useStore } from "./store";
import { closeDemos, useDemos, type Watched, type WatchOptions } from "./dialogs/demosState";
import { useExporting } from "./exporting";
import { camera } from "./viewport/camera";
import { standardView } from "./viewport/gestures";
import { AUDIO_INDEX } from "../project/audio";
import { LINK_CAMERAS, type LinkCamera } from "../project/link";
import { errorText } from "../util/error";

export { chooseDemoDesign, closeDemos, openDemos, useDemos } from "./dialogs/demosState";

/** A demo as the gallery lists it. */
export interface Demo {
  /** Its file name without the extension (`sketch-basics`). */
  readonly name: string;
  readonly title: string;
  readonly group: string;
  readonly order: number;
  readonly description: string;
  /** How many steps it plays. */
  readonly steps: number;
  /** The commands it shows, by their labels, in the order it first uses them. */
  readonly commands: readonly string[];
  /** The URL of its picture of the finished part (`demos/<name>.png`, src/runtime/thumbnail.ts), when it has one. */
  readonly image?: string;
  /** Its project file's bytes (fetched when picked). */
  load(): Promise<Uint8Array>;
}

/** The pace a demo plays at: a step every 1.5 s, growing extrudes and fillets, voice notes heard (the plan's "the demo
 *  pace"). The person's own pace comes back when the demo ends. */
export const DEMO_PACE: Partial<Pace> = { mode: "even", intervalMs: 1500, grow: true, audio: true };


/** The demos the gallery offers, sorted by group (the group of the lowest order first) and by order within it. */
export function setDemoCatalog(list: readonly Demo[]): void {
  const first = new Map<string, number>();
  for (const d of list) first.set(d.group, Math.min(first.get(d.group) ?? Infinity, d.order));
  const sorted = [...list].sort((a, b) => first.get(a.group)! - first.get(b.group)! || a.group.localeCompare(b.group) || a.order - b.order);
  useDemos.setState({ list: sorted });
}

/** A demo from its calls file and a loader for its project. */
export function demoOf(name: string, calls: CallsFile, load: () => Promise<Uint8Array>, image?: string): Demo {
  const commands = [...new Set(calls.calls.flatMap((c) => ("call" in c ? [callLabel(c.call)] : [])))]; // a demo holds no reads (demoProblem)
  return { name, title: calls.title ?? name, group: calls.group ?? "", order: calls.order ?? 0, description: calls.description, steps: calls.calls.length, commands, load, ...(image ? { image } : {}) };
}

/** What a call is called on a gallery card: its command's label (a sketch command's, an `execute`'s command), or what
 *  the history operations do (`amend` edits a step). */
function callLabel(call: RecordedCall["call"]): string {
  switch (call.op) {
    case "sketch.edit":
      return label(call.command);
    case "execute":
      return label(call.id);
    case "amend":
      return "Edit Step";
    case "retract":
      return "Delete Step";
    case "undo":
      return "Undo";
    case "redo":
      return "Redo";
    default:
      return label(call.op);
  }
}

/** The gallery's demos from the bundler's view of demos/: the calls files by path, a loader per project file and the
 *  pictures' URLs. A calls file without its project, or one that is no demo, is left out. */
export function catalogOf(calls: Readonly<Record<string, CallsFile>>, projects: Readonly<Record<string, () => Promise<Uint8Array>>>, images: Readonly<Record<string, string>> = {}): Demo[] {
  const byName = new Map(Object.entries(projects).map(([p, load]) => [baseName(p, ".nuocad"), load] as const));
  const imageOf = new Map(Object.entries(images).map(([p, url]) => [baseName(p, ".png"), url] as const));
  return Object.entries(calls).flatMap(([p, file]) => {
    const name = baseName(p, ".calls.json");
    const load = byName.get(name);
    return load && file.title !== undefined ? [demoOf(name, file, load, imageOf.get(name))] : [];
  });
}

/** A file's name without its folder and without the extension `ext` at its end. */
const baseName = (p: string, ext: string) => {
  const n = p.slice(p.lastIndexOf("/") + 1);
  return n.endsWith(ext) ? n.slice(0, -ext.length) : n;
};

/** The pace the person had before a demo set its own; put back when the demo's replay ends. */
let ownPace: Pace | null = null;

/** The newest demo picked: a slower load of an earlier pick that finishes after it starts nothing. */
let picked = 0;

/** The pick that is beginning its replay, settled once it began or failed: a later pick waits for it, so each begins
 *  after the one before and ends it (startReplay stops a replay running), and the pace saved is the person's. */
let beginning: Promise<void> = Promise.resolve();

/** A replay an earlier pick began after a later pick replaced it, which shows no banner: the later pick ends it as its
 *  own replay begins (startReplay), or, when it fails before that, as it gives up (pickFailed). */
let stray = false;

/** A pick that could not be read: once the pick still beginning has begun or failed, a replay it began goes (no later
 *  pick will end it), and the status line says why this one failed. False, or null when a later pick replaced it. */
async function pickFailed(mine: number, why: string): Promise<false | null> {
  await beginning;
  if (mine !== picked) return null;
  if (stray) {
    stray = false;
    if (useStore.getState().replay) await stopReplay();
  }
  useStore.getState().say(why, true);
  return false;
}

/** Counts the picks and the replays begun without one (Watch Recording…, Replay Construction): a higher number later
 *  says that something else was put on, or dropped, meanwhile. */
export const picks = (): number => picked + unpickedReplays();

/** Ends whatever plays and drops a pick still loading or beginning: a design about to open takes their place. */
export async function dropPicks(): Promise<void> {
  const mine = ++picked;
  await beginning;
  // A pick made since ends what plays itself.
  if (mine !== picked) return;
  stray = false;
  if (useStore.getState().replay) await stopReplay();
}

/** What a link may ask of a replay besides WatchOptions. */
export interface Watch extends WatchOptions {
  /** Over the demo pace. */
  readonly pace?: Partial<Pace>;
  /** The entry it starts at, or is shown at. */
  readonly at?: number;
  /** Waits for a click before it plays. */
  readonly paused?: boolean;
  /** The view it starts from. */
  readonly cam?: LinkCamera;
}

/** Plays a demo: its project read as Watch Recording reads a file, replayed at the demo pace from the start. False (the
 *  status line says why) when it could not be read or did not begin; null when a later pick replaced it. */
export function playDemo(demo: Demo, read: (bytes: Uint8Array) => Promise<DesignRead> = async (b) => readDesignFile(b), watch: Omit<Watch, "kind"> = {}): Promise<boolean | null> {
  return watchDesign(demo, read, { ...watch, kind: "demo" });
}

/** Plays (or with `view` shows) a demo or a linked design over the open one, which the replay leaves untouched; answers
 *  as playDemo. */
export async function watchDesign(demo: Watched, read: (bytes: Uint8Array) => Promise<DesignRead>, watch: Watch): Promise<boolean | null> {
  closeDemos();
  const s = useStore.getState();
  const mine = ++picked;
  const what = watch.kind === "demo" ? `Demo ${demo.title}` : demo.title;
  let bytes: Uint8Array;
  try {
    bytes = await demo.load();
  } catch (e) {
    return mine === picked ? pickFailed(mine, `${what}: ${errorText(e)}`) : null;
  }
  const r = await read(bytes);
  if (mine !== picked) return null;
  if (!r.ok) return pickFailed(mine, `${what}: ${r.code}: ${r.what}`);
  const before = beginning;
  let begun!: () => void;
  beginning = new Promise((done) => (begun = done));
  try {
    await before;
    if (mine !== picked) return null;
    const own = ownPace ?? usePace.getState();
    usePace.setState({ ...DEMO_PACE, ...watch.pace });
    // Set once the replay began: startReplay ends a replay already running, whose end must not put this pace back.
    ownPace = null;
    stray = false;
    const began = await startReplay({ text: r.project.log, source: watch.kind === "demo" ? `the demo "${demo.title}"` : demo.title, tracks: [...sessionsOf(r.project).values()], project: r.project, picked: true });
    if (!began) {
      usePace.setState(own);
      return false;
    }
    ownPace = own;
    // A later pick waits to begin, and ends this replay when it does (or, failing first, as it gives up).
    if (mine !== picked) return (stray = true), null;
    const { kind, view = false, bare = false, loop = false } = watch;
    useDemos.setState({ playing: { demo, project: r.project, watch: { kind, view, bare, loop } } });
    const rp = useStore.getState().replay!;
    const total = rp.histories[rp.history].length;
    // A view asked for replaces the recorded cameras: the first of them would turn away from it at once.
    if (watch.cam) useStore.getState().setReplayTrack(rp.track.filter((e) => e.kind !== "camera"), rp.follow);
    if (view || watch.at !== undefined) await seek(view ? (watch.at ?? total) : Math.min(watch.at!, total));
    if (mine !== picked) return (stray = useStore.getState().replay !== null), null;
    if (!useStore.getState().replay) return null;
    const cameras = useStore.getState().replay!.track.some((e) => e.kind === "camera");
    if (watch.cam || (view && !cameras)) lookFrom(watch.cam ?? "iso");
    if (view || watch.cam) s.requestFit();
    if (view) {
      s.say(`Viewing ${demo.title}, read-only: Edit a copy makes it your own design (Esc goes back to yours)`);
      return true;
    }
    // Sound needs a click in the page first: a design with voice notes waits for it, as one a link says to.
    const silent = r.project.files.has(AUDIO_INDEX) && navigator.userActivation?.hasBeenActive === false;
    // At its end it is shown, not played again from the start.
    if (!watch.paused && !silent && (watch.at ?? 0) < total) void play();
    return true;
  } finally {
    begun();
  }
}

/** File › Open Demo Design…: the demo's finished design, without its replay, as an unsaved design "<title> (from demo)" with
 *  no file (Save asks where), whose undo walks back through the demo's steps. False (the status line says why) when it
 *  could not be read, or the person kept their own changes. */
export async function openDemoDesign(demo: Demo, read: (bytes: Uint8Array) => Promise<DesignRead> = async (b) => readDesignFile(b)): Promise<boolean> {
  closeDemos();
  const s = useStore.getState();
  let bytes: Uint8Array;
  try {
    bytes = await demo.load();
  } catch (e) {
    return s.say(`Open Demo Design ${demo.title}: ${errorText(e)}`, true), false;
  }
  const r = await read(bytes);
  if (!r.ok) return s.say(`Open Demo Design ${demo.title}: ${r.code}: ${r.what}`, true), false;
  const warnings = await openHandedOver(r.project, `${demo.title} (from demo)`, "Open Demo Design");
  if (warnings === null) return false;
  useStore.getState().requestFit();
  useStore.getState().say(`Opened the demo design ${demo.title}; undo walks back through its steps${warnings.length ? ` (${warnings.join("; ")})` : ""}`);
  return true;
}

/** Each camera of a link by its place in STANDARD_VIEWS. */
const CAMERA_VIEWS: Readonly<Record<(typeof LINK_CAMERAS)[number], number>> = { front: 0, back: 1, left: 2, right: 3, top: 4, bottom: 5, iso: 6 };

/** Turns to the view a link names; the caller fits the design in it. */
export function lookFrom(cam: LinkCamera): void {
  camera.set(standardView(camera.goal(), CAMERA_VIEWS[cam]));
}

/** How long a looped replay rests at its end (ms). */
export const LOOP_REST_MS = 3000;

// A looped replay that played to its end starts again, whoever set it playing (the banner, Space, the replay bar). One
// stopped, moved, or being recorded by Export Video meanwhile does not.
useStore.subscribe((n, p) => {
  if (!p.replay?.playing || !n.replay || n.replay.playing) return;
  const playing = useDemos.getState().playing;
  const atEnd = (rp: NonNullable<typeof n.replay>) => rp.at >= rp.histories[rp.history].length;
  if (!playing?.watch.loop || !atEnd(n.replay)) return;
  setTimeout(() => {
    const rp = useStore.getState().replay;
    // The same design still, by its project: showing the app around it again (leaveBare) replaces the rest.
    if (useDemos.getState().playing?.project === playing.project && rp && !rp.playing && atEnd(rp) && !useExporting.getState()) void play();
  }, LOOP_REST_MS);
});

/** The whole app again around a design shown without it (`ui=none`). */
export function leaveBare(): void {
  const { playing } = useDemos.getState();
  if (playing) useDemos.setState({ playing: { ...playing, watch: { ...playing.watch, bare: false } } });
}

/** A linked design shown finished is played from its start: how it was built. */
export async function playViewed(): Promise<void> {
  const { playing } = useDemos.getState();
  if (!playing) return;
  useDemos.setState({ playing: { ...playing, watch: { ...playing.watch, view: false } } });
  await watchDemoAgain();
}

// The demo's replay ended (End Replay, Esc, Watch Recording, another demo, Take over): the person's pace comes back, and
// the banner goes.
useStore.subscribe((n, p) => {
  if (p.replay && !n.replay) {
    if (ownPace) usePace.setState(ownPace);
    ownPace = null;
    stray = false;
    if (useDemos.getState().playing) useDemos.setState({ playing: null });
  }
});

/** Stop: the demo halts at the step shown, to resume or take over from there. */
export function stopDemo(): void {
  pause();
}

/** Resume: the demo plays on from the step shown. */
export function resumeDemo(): void {
  void play();
}

/** Watch again: the demo from its start. */
export async function watchDemoAgain(): Promise<void> {
  await seek(0);
  void play();
}

/** Why Take over cannot hand over the design shown, or null. The final path leaves out entries the log still holds
 *  before the step shown (an undone dead end), so the log cut there may build something else than the screen shows. */
export function takeOverRefusal(rp: NonNullable<ReturnType<typeof useStore.getState>["replay"]>): string | null {
  return rp.history === "everything" ? null : "switch the replay's history to Every entry first: the final path skips entries the design still holds";
}

/** Take over: the design shown becomes the person's own, an unsaved design "<title> (from demo)" whose undo walks back
 *  through the demo's steps up to it. The rest of the demo is dropped (the plan's hand-over: a later step may need one
 *  undone before it), so it cannot be resumed. False when there is no demo, the person kept their own changes, or the
 *  history shown is the final path. */
export async function takeOverDemo(): Promise<boolean> {
  const playing = useDemos.getState().playing;
  const rp = useStore.getState().replay;
  if (!playing || !rp) return false;
  pause();
  const refusal = takeOverRefusal(rp);
  if (refusal) return useStore.getState().say(`Take over: ${refusal}`, true), false;
  const revision = shownRevision(rp);
  const demo = playing.watch.kind === "demo";
  const warnings = await openHandedOver(projectUpTo(playing.project, revision), demo ? `${playing.demo.title} (from demo)` : playing.demo.title);
  if (warnings) useStore.getState().say(`${playing.demo.title}: the design is yours from step ${rp.at} of ${rp.histories.everything.length}; undo walks back through ${demo ? "the demo's" : "its"} steps${warnings.length ? ` (${warnings.join("; ")})` : ""}`);
  return warnings !== null;
}
