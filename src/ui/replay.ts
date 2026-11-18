// The replay player (docs/plans/2026-11-18-construction-replay.md step 3): plays a log's entries back as the logical
// steps its author took, paced as src/ui/pacing.ts says, over the store's replay requests. A replay is view-only: the
// camera, selection, hover and Measure work, everything that changes the construction is refused (store.ts REPLAYING).

import { create } from "zustand";
import type { History } from "../ops/player";
import { DEFAULT_PACE, recordedClock, waitBefore, type Pace } from "./pacing";
import { endTool } from "./sketch/tools";
import { useStore } from "./store";

/** How the player paces its steps; kept between replays. */
export const usePace = create<Pace>()(() => DEFAULT_PACE);

/** Bumped by every play, pause and end: a play loop that sees another number stops. */
let run = 0;

const now = (): number => (globalThis.performance?.now() ?? Date.now());
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Resolves once the step just adopted has been drawn (the next animation frame), or at once without a DOM. */
const drawn = () => new Promise<void>((r) => (globalThis.requestAnimationFrame ? globalThis.requestAnimationFrame(() => r()) : setTimeout(r, 0)));

/** Starts a replay of the open design (no `log`) or of a recording watched without replacing the design. */
export async function startReplay(log?: { text: string; source: string }): Promise<boolean> {
  const s = useStore.getState();
  if (s.replay) await stopReplay();
  endTool();
  const r = await s.beginReplay(log);
  if (!r.ok) return s.say(`Replay: ${r.error.what}`, true), false;
  const n = useStore.getState().replay!.histories.everything.length;
  s.say(`Replaying ${log ? log.source : useStore.getState().doc.name}: ${n} ${n === 1 ? "entry" : "entries"}; the design is locked until the replay ends (Esc)${r.warnings.length ? ` (${r.warnings.join("; ")})` : ""}`);
  return true;
}

/** Ends the replay and shows the open design again. */
export async function stopReplay(): Promise<void> {
  run++;
  await useStore.getState().endReplay();
}

/** The entries of the history shown. */
function entries() {
  const rp = useStore.getState().replay;
  return rp ? rp.histories[rp.history] : [];
}

/** Plays from the entry shown to the end (from the start when at the end). */
export async function play(): Promise<void> {
  const s = useStore.getState();
  const rp = s.replay;
  if (!rp || rp.playing) return;
  const id = ++run;
  const list = entries();
  if (rp.at >= list.length) await s.showReplay(0);
  if (id !== run) return;
  const from = useStore.getState().replay?.at ?? 0;
  s.setReplayPlaying(true);
  const pace = usePace.getState();
  const clock = recordedClock(list.map((e) => e.at), pace.maxGapMs);
  const startedAt = now();
  let drawnAt = startedAt;
  for (let next = from; next < list.length; next++) {
    const wait = waitBefore(pace, clock, next, from, startedAt, drawnAt, now());
    if (wait > 0) await sleep(wait);
    if (id !== run) return;
    if (!(await useStore.getState().showReplay(next + 1)) || id !== run) return;
    await drawn();
    drawnAt = now();
  }
  if (id === run) useStore.getState().setReplayPlaying(false);
}

export function pause(): void {
  run++;
  useStore.getState().setReplayPlaying(false);
}

/** Shows the first `upTo` entries (clamped), pausing a play. */
export async function seek(upTo: number): Promise<void> {
  if (!useStore.getState().replay) return;
  pause();
  await useStore.getState().showReplay(Math.max(0, Math.min(upTo, entries().length)));
}

/** One entry forwards (+1) or back (-1). */
export async function step(by: number): Promise<void> {
  const rp = useStore.getState().replay;
  if (rp) await seek(rp.at + by);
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
