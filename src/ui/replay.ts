// The replay player (docs/plans/2026-11-18-construction-replay.md step 3): plays a log's entries back as the logical
// steps its author took, paced as src/ui/pacing.ts says, over the store's replay requests. A replay is view-only: the
// camera, selection, hover and Measure work, everything that changes the construction is refused (store.ts REPLAYING).

import { create } from "zustand";
import type { History } from "../ops/player";
import type { TrackEvent } from "./track";
import { DEFAULT_PACE, GROW_FRACTIONS, GROW_MS, holdForAudio, recordedClock, waitBefore, type Pace } from "./pacing";
import { clearReplayAudio, setReplayAudio, silence, speakAt, useNarration } from "./narration";
import type { Project } from "../project/container";
import { endTool } from "./sketch/tools";
import { drawingMode, setDrawingMode, type DrawingMode } from "./sketch/lineType";
import { assetsOf, sessionsOf } from "../project/container";
import { hiddenNames, useStore, type AppState } from "./store";
import { logIdOf, mergeTracks, recorder, stateAt } from "./track";
import { camera, type OrbitCamera } from "./viewport/camera";
import { fitBodies, fitViewIfOutside } from "./viewport/Viewport";
import type { Snapshot } from "../runtime/protocol";
import { reloadOnHotUpdate } from "./hot";
import { lastLookAt, viewAfterSketch } from "./viewTurns";

/** How the player paces its steps; kept between replays. */
export const usePace = create<Pace>()(() => DEFAULT_PACE);

/** Bumped by every play, pause and end: a play loop that sees another number stops. */
let run = 0;
/** Bumped by every end (stopReplay): a start that sees another number was ended while it began. */
let ends = 0;

const now = (): number => (globalThis.performance?.now() ?? Date.now());
/** The waits of a play under way (a step's pause, a voice note's end): a pause or the replay's end cuts them short, so a
 *  stopped play returns at once rather than when a long note would have ended (the export waits for it). */
const sleepers = new Set<() => void>();
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    const done = () => (clearTimeout(timer), sleepers.delete(done), r());
    const timer = setTimeout(done, ms);
    sleepers.add(done);
  });
const wake = () => {
  for (const done of [...sleepers]) done();
};
/** Resolves once the step just adopted has been drawn (the next animation frame), or at once without a DOM. */
const drawn = () => new Promise<void>((r) => (globalThis.requestAnimationFrame ? globalThis.requestAnimationFrame(() => r()) : setTimeout(r, 0)));

/** How many replays that no pick asked for began or are beginning (demos.ts counts its picks itself, as they are made). */
let unpicked = 0;
export const unpickedReplays = (): number => unpicked;

/** Starts a replay of the open design (no `log`) or of a recording watched without replacing the design (`project`: the
 *  file it came from, whose voice notes play; `picked`: demos.ts asked for it). */
export async function startReplay(log?: { text: string; source: string; tracks?: readonly string[]; project?: Project; picked?: true }): Promise<boolean> {
  if (log?.picked) return beginReplay(log);
  // Counted from the start, as beginning one waits for the kernel, and not when it is refused.
  unpicked++;
  const began = await beginReplay(log);
  if (!began) unpicked--;
  return began;
}

async function beginReplay(log: Parameters<typeof startReplay>[0]): Promise<boolean> {
  const s = useStore.getState();
  if (s.replay) await stopReplay();
  const ended = ends;
  endTool();
  // The session tracks: a watched file's own; for the open design, its file's and this sitting's so far.
  let tracks: TrackEvent[] = [];
  if (log) tracks = mergeTracks(log.tracks ?? [], logIdOf(log.text));
  else {
    const own = await s.fetchLog();
    if (own.ok) {
      const id = logIdOf(own.log);
      const live = recorder.text(id.first);
      // A Save wrote this sitting's track into the project too: the live one supersedes it.
      const saved = [...(s.doc.project ? sessionsOf(s.doc.project) : [])].filter(([sid]) => sid !== live?.id).map(([, text]) => text);
      tracks = mergeTracks([...saved, ...(live ? [live.text] : [])], id);
    }
  }
  // Kept before the replay begins, so an end while it begins (Esc once the store holds the replay) puts it back.
  const own = ownDisplay();
  kept = own;
  recordedShown = false;
  // A watched file's canvases show its own images.
  const r = await s.beginReplay(log && { text: log.text, source: log.source, ...(log.project ? { assets: assetsOf(log.project) } : {}) });
  if (ends !== ended) {
    // Ended while it began: this call stops rather than keep a snapshot no later end would match, and a replay the store
    // took up after that end is ended here, the person's display put back.
    if (useStore.getState().replay) {
      kept ??= own;
      await stopReplay();
    } else kept = null;
    return false;
  }
  if (!r.ok) {
    kept = null;
    return s.say(`Replay: ${r.error.what}`, true), false;
  }
  const rp = useStore.getState().replay;
  if (!rp) return (kept = null), false;
  // A watched file (a demo) is not the open design: the bodies, projections and sketch grids the person hid there, by
  // name, would hide the file's own of the same name. Its replay shows them all until a recorded display says otherwise.
  base = log ? { ...own, hiddenBodies: new Set(), hiddenMakers: new Set(), hiddenPlanes: new Set(), hiddenProjected: new Set(), hiddenGrid: new Set() } : own;
  if (log) showOwn(base);
  useStore.getState().setReplayTrack(tracks, tracks.length > 0);
  const n = rp.histories.everything.length;
  // The voice notes: a watched file's own; the open design's, this sitting's included (src/ui/voice.ts adds them there).
  const notes = replayAudio(log ? (log.project ?? null) : useStore.getState().doc.project, n);
  s.say(`Replaying ${log ? log.source : useStore.getState().doc.name}: ${n} ${n === 1 ? "entry" : "entries"}${tracks.length ? ", following the recorded view" : ""}${notes}; the design is locked until the replay ends (Esc)${r.warnings.length ? ` (${r.warnings.join("; ")})` : ""}`);
  return true;
}

/** Loads a replay's voice notes; what the status line says of them. */
export function replayAudio(project: Project | null, revision: number): string {
  const warnings = setReplayAudio(project, revision);
  const clips = useNarration.getState().clips.length;
  return `${clips ? `, ${clips} voice ${clips === 1 ? "note" : "notes"}` : ""}${warnings.length ? ` (${warnings.join("; ")})` : ""}`;
}

/** The log revision the replay shows: the last shown entry's index + 1 (0: the empty design). */
export function shownRevision(rp: NonNullable<AppState["replay"]>): number {
  const e = rp.at > 0 ? rp.histories[rp.history][rp.at - 1] : undefined;
  return e ? e.index + 1 : 0;
}

/** The display settings a replay follows from its track (the session track's `display` event): which bodies are
 *  hidden, the origin, the Projected Geometries and Sketch Grid switches per sketch, the construction drawing mode and
 *  the Sketch Report window. The theme and snapping stay the viewer's: the theme is a Preference the viewer chose, and
 *  snapping changes only drawing, which a replay refuses. */
type Display = { hiddenBodies: ReadonlySet<string>; hiddenMakers: ReadonlySet<string>; hiddenPlanes: ReadonlySet<string>; showOrigin: boolean; hiddenProjected: ReadonlySet<string>; hiddenGrid: ReadonlySet<string>; sketchReport: string | null; mode: DrawingMode };

/** The person's own display settings while a replay shows the recorded ones; put back when it ends. */
let kept: Display | null = null;
/** The display a replay shows before its track's first display event: the person's own, without what they hid in the
 *  open design when the replay is of a watched file. */
let base: Display | null = null;
/** Whether the display on the screen is a recorded one (showDisplay), which a revision before the track's first display
 *  event replaces by the person's own. */
let recordedShown = false;

/** Puts display settings `d` on the screen. */
function showOwn(d: Display): void {
  const { mode, ...display } = d;
  useStore.setState(display);
  setDrawingMode(mode);
}

function ownDisplay(): Display {
  const s = useStore.getState();
  return { hiddenBodies: s.hiddenBodies, hiddenMakers: s.hiddenMakers, hiddenPlanes: s.hiddenPlanes, showOrigin: s.showOrigin, hiddenProjected: s.hiddenProjected, hiddenGrid: s.hiddenGrid, sketchReport: s.sketchReport, mode: drawingMode() };
}

/** Shows a recorded display event. A track older than a field (no `planes`, `projected`, `grid`, `construction` or `report`)
 *  shows that field's default: nothing hidden, Normal, the report closed. The drawing mode belongs to the sketch the
 *  shown entry has open. */
function showDisplay(d: Extract<TrackEvent, { kind: "display" }>): void {
  const s = useStore.getState();
  const same = (a: ReadonlySet<string>, b: readonly string[]) => a.size === b.length && b.every((x) => a.has(x));
  const projected = d.projected ?? [];
  const grid = d.grid ?? [];
  const planes = d.planes ?? [];
  useStore.setState({
    ...(same(s.hiddenBodies, d.hidden) ? {} : { hiddenBodies: new Set(d.hidden) }),
    // A track names bodies as they were called at its revision, which is the one shown.
    hiddenMakers: new Set((s.snapshot?.bodies ?? []).flatMap((b) => (d.hidden.includes(b.name) ? [b.maker] : []))),
    ...(same(s.hiddenPlanes, planes) ? {} : { hiddenPlanes: new Set(planes) }),
    ...(same(s.hiddenProjected, projected) ? {} : { hiddenProjected: new Set(projected) }),
    ...(same(s.hiddenGrid, grid) ? {} : { hiddenGrid: new Set(grid) }),
    showOrigin: d.origin,
    sketchReport: d.report ?? null,
  });
  const open = useStore.getState().snapshot?.state.activeSketch ?? null;
  setDrawingMode({ mode: d.construction && open !== null ? 1 : 0, sketch: d.construction ? open : null });
}

/** The camera the player last put on the view, as the projection rule showed it; another one there means the person
 *  moved it. */
let placed: OrbitCamera | null = null;

/** Whether two cameras stand in the same place. The projection is left out: the view settings decide it
 *  (viewSettings.ts), so a recorded camera drawn the other way is still reached. */
export function near(a: OrbitCamera, b: OrbitCamera): boolean {
  const d = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x));
  const turn = (x: number, y: number) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y))) <= 1e-6;
  return a.target.every((v, i) => d(v, b.target[i]!)) && turn(a.yaw, b.yaw) && d(a.pitch, b.pitch) && turn(a.roll ?? 0, b.roll ?? 0) && d(a.distance, b.distance);
}

/** Puts the recorded view of the revision shown on the screen: its camera (gliding there, or at once when the pace is
 *  as fast as possible), its selection and its display settings. */
export function applyTrack(): void {
  const rp = useStore.getState().replay;
  if (!rp?.follow || !rp.track.length) return;
  const at = stateAt(rp.track, shownRevision(rp));
  // Compared as the projection rule shows it: in perspective the rule may hold the eye back (holdMinDistance), and the
  // recorded camera would never match the one placed.
  const want = at.camera ? camera.projected(at.camera.camera) : null;
  if (want) placed = want;
  if (at.camera && want && !near(want, camera.goal())) {
    if (usePace.getState().mode === "fast") camera.set(at.camera.camera);
    else camera.animateTo(at.camera.camera);
  }
  if (at.selection) useStore.setState({ selection: at.selection.selection });
  // A revision before the track's first display event shows the person's own settings, not a later recorded one.
  if (at.display) {
    showDisplay(at.display);
    recordedShown = true;
  } else if (recordedShown && base) {
    // The bodies it hides, by their names in the prefix shown.
    showOwn({ ...base, hiddenBodies: hiddenNames(useStore.getState().snapshot?.bodies ?? [], base.hiddenMakers, base.hiddenBodies) });
    recordedShown = false;
  }
}

/** What the view should turn to after a step when no camera was recorded: a sketch that opened, else the bodies the
 *  step made or changed (by mesh), else nothing. */
export function newFeature(before: Snapshot | null, after: Snapshot | null): { sketch: true } | { bodies: string[] } | null {
  if (!after) return null;
  const open = after.state.activeSketch;
  if (open && open !== before?.state.activeSketch) return { sketch: true };
  const was = new Map((before?.bodies ?? []).map((b) => [b.name, b.meshId]));
  const bodies = after.bodies.filter((b) => was.get(b.name) !== b.meshId).map((b) => b.name);
  return bodies.length ? { bodies } : null;
}

/** For a track without cameras: the view the player last framed, and whether the person has turned it since (then a
 *  sketch growing past the view no longer moves it). `looking`: the Viewport's look-at count when the player asked it to
 *  face a sketch, until the step after (the look-at lands in a later frame, its view read then). */
let framed: OrbitCamera | null = null;
let turned = false;
let looking: number | null = null;
/** The view from before the player turned to the open sketch: it goes back there when the sketch ends, unless the person
 *  turned it meanwhile, so what the sketch is used for next is not seen flat from the sketch's front. */
let beforeSketch: OrbitCamera | null = null;

// The view follows the shown entry; a camera the player did not place lets go of the recording. With no camera recorded,
// it turns to each new feature instead. The store moves the position in the same update that adopts the prefix's
// snapshot, so the previous state holds the design before the step.
useStore.subscribe((n, p) => {
  const a = n.replay, b = p.replay;
  // A replay that begins or ends forgets the camera the last one placed: it is not this replay's to compare against.
  if (!a !== !b) (placed = null), (framed = null), (turned = false), (looking = null), (beforeSketch = null);
  if (a && (a.at !== b?.at || a.history !== b?.history || (a.follow && !b?.follow) || a.track !== b?.track)) applyTrack();
  if (!a || !b || a.at === b.at) return;
  if (a.track.some((e) => e.kind === "camera")) return;
  let goal = camera.goal();
  // The Look At asked for at the step before has landed: the view it turned to is the one the player framed, so an orbit
  // since then counts as the person's turn.
  const look = lastLookAt();
  if (looking !== null && look.count !== looking && look.view) framed = look.view;
  looking = null;
  if (beforeSketch && !n.snapshot?.state.activeSketch) {
    const to = look.view && viewAfterSketch("unless_rotated", beforeSketch, look.view, goal);
    if (to) camera.animateTo(to), (framed = goal = camera.goal());
    beforeSketch = null;
  }
  if (framed && !near(goal, framed) && !near(goal, camera.projected(framed))) turned = true;
  const f = newFeature(p.snapshot, n.snapshot);
  if (f && "sketch" in f) {
    looking = lastLookAt().count;
    beforeSketch ??= goal;
    n.requestLookAtSketch();
    framed = null; // the Look At lands in a later frame: its view is taken as the player's at the next step
  } else if (f) {
    fitBodies(f.bodies);
    framed = camera.goal();
  } else if (!turned && fitViewIfOutside()) framed = camera.goal();
  // Neither: the view stays as it is; a step after a Look At takes the view it finds as the one the player framed.
  else if (!framed) framed = goal;
});
camera.subscribe(() => {
  const rp = useStore.getState().replay;
  if (!rp?.follow || !placed) return;
  const goal = camera.goal();
  if (near(goal, placed)) return;
  // The projection rule moved it (a setting, a sketch or the design's bounds changed; CameraController.reproject), not
  // the person: follow it.
  if (near(goal, camera.projected(placed))) return void (placed = goal);
  placed = null;
  useStore.getState().setReplayTrack(null, false);
});

/** Follow the recorded view again, or let go of it. */
export function setFollow(follow: boolean): void {
  useStore.getState().setReplayTrack(null, follow);
}

/** Ends the replay and shows the open design again. */
export async function stopReplay(): Promise<void> {
  run++;
  ends++;
  wake();
  clearReplayAudio();
  // The person's own display comes back while the replay still stands, so the session recorder (which ignores what
  // happens during a replay) does not take it for a change of theirs.
  if (kept && useStore.getState().replay) showOwn(kept);
  kept = null;
  base = null;
  recordedShown = false;
  await useStore.getState().endReplay();
}

/** The entries of the history shown. */
function entries() {
  const rp = useStore.getState().replay;
  return rp ? rp.histories[rp.history] : [];
}

/** Plays from the entry shown to the end (from the start when at the end): true when it got there itself, false when a
 *  pause, a seek, a pace change or the end of the replay stopped it first. */
export async function play(): Promise<boolean> {
  const s = useStore.getState();
  const rp = s.replay;
  if (!rp || rp.playing) return false;
  const id = ++run;
  const list = entries();
  if (rp.at >= list.length) await s.showReplay(0);
  if (id !== run) return false;
  const from = useStore.getState().replay?.at ?? 0;
  s.setReplayPlaying(true);
  const pace = usePace.getState();
  const clock = recordedClock(list.map((e) => e.at), pace.maxGapMs);
  const startedAt = now();
  let drawnAt = startedAt;
  // The voice notes of the position shown, then of each step as it lands; the next step waits for them to end, and in
  // recorded time every later step moves by the same wait (`shift`), so the gaps after it keep their length.
  const speak = async (k: number): Promise<number> => (pace.audio ? speakAt(list, k, () => id !== run) : 0);
  let audioEnd = await speak(from);
  let shift = 0;
  for (let next = from; next < list.length; next++) {
    const held = holdForAudio(waitBefore(pace, clock, next, from, startedAt + shift, drawnAt, now()), now(), audioEnd);
    if (pace.mode === "recorded") shift += held.added;
    const wait = held.wait;
    if (wait > 0) await sleep(wait);
    if (id !== run) return false;
    if (pace.mode !== "fast" && pace.grow) await grow(next + 1, () => id !== run);
    if (id !== run) return false;
    const shown = await useStore.getState().showReplay(next + 1);
    if (id !== run) return false;
    // The runtime refused or failed the step (it said why): the play stops there, and the bar says so.
    if (!shown) return useStore.getState().setReplayPlaying(false), false;
    await drawn();
    drawnAt = now();
    audioEnd = await speak(next + 1);
  }
  // The last step's notes are heard to their end before the play is over.
  const rest = audioEnd - now();
  if (rest > 0 && id === run) await sleep(rest);
  if (id !== run) return false;
  useStore.getState().setReplayPlaying(false);
  return true;
}

/** Entry `upTo` growing to its size (an extrude's distance, a fillet's radius, a chamfer's distances) over GROW_MS, drawn as a preview over
 *  the design before it; other entries, or a step the runtime cannot build small, do not grow. */
export async function grow(upTo: number, stopped: () => boolean = () => false): Promise<void> {
  const e = entries()[upTo - 1];
  if (e?.command !== "solid.extrude" && e?.command !== "solid.fillet" && e?.command !== "solid.chamfer") return;
  for (const f of GROW_FRACTIONS) {
    if (stopped()) break;
    const t0 = now();
    if (!(await useStore.getState().growReplay(upTo, f))) continue;
    await drawn();
    const rest = GROW_MS / GROW_FRACTIONS.length - (now() - t0);
    if (rest > 0) await sleep(rest);
  }
}

export function pause(): void {
  run++;
  wake();
  silence();
  useStore.getState().setReplayPlaying(false);
  void useStore.getState().growReplay(0, null);
}

/** Shows the first `upTo` entries (clamped), pausing a play. */
export async function seek(upTo: number): Promise<void> {
  if (!useStore.getState().replay) return;
  pause();
  await useStore.getState().showReplay(Math.max(0, Math.min(upTo, entries().length)));
}

/** One entry forwards (+1) or back (-1); a step forwards plays the voice notes of where it lands. */
export async function step(by: number): Promise<void> {
  const rp = useStore.getState().replay;
  if (!rp) return;
  await seek(rp.at + by);
  const id = run, at = useStore.getState().replay?.at;
  if (by > 0 && at !== undefined && usePace.getState().audio) await speakAt(entries(), at, () => id !== run);
}

/** Plays the voice notes of the step shown (the replay bar's play-notes button): a play pauses, and what plays stops
 *  first; a pause, a seek or the replay's end meanwhile keeps clips still decoding from starting. */
export async function hearStep(): Promise<void> {
  if (!useStore.getState().replay) return;
  pause();
  const id = run;
  await speakAt(entries(), useStore.getState().replay?.at ?? 0, () => id !== run || !useStore.getState().replay);
}

/** Switches between every entry and the path, keeping the place: the same design where both have it. */
export async function setHistory(history: History): Promise<void> {
  const rp = useStore.getState().replay;
  if (!rp || rp.history === history) return;
  pause();
  const shown = rp.histories[rp.history].slice(0, rp.at);
  const lastIndex = shown.at(-1)?.index ?? -1;
  // The entries of the other history up to the last one shown, by their index in the log.
  const upTo = rp.histories[history].filter((e) => e.index <= lastIndex).length;
  await useStore.getState().showReplay(upTo, history);
}

/** Changes the pace; a play under way goes on at the new one from where it is. */
export function setPace(patch: Partial<Pace>): void {
  usePace.setState(patch);
  if (useStore.getState().replay?.playing) {
    pause();
    void play();
  }
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
