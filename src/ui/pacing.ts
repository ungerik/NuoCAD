// How a replay paces its steps (docs/plans/2026-11-18-construction-replay.md, "Pacing"), apart from the code that
// shows a step, so it is tested without a kernel. Three modes:
//
//   fast       no wait: each step is shown as soon as the one before it is drawn (a test, or a quick look)
//   recorded   the gaps between the entries' timestamps, divided by a speed factor, with long idle gaps capped (a coffee
//              break plays as two seconds). Scheduled against the recording's own clock: step k starts at
//              start + (t[k] − t[first]) / speed, so a slow rebuild delays one step and is not added to every later one
//   even       a fixed interval, counted from when the step before was drawn (a demo of hand work without the waiting)

export type PaceMode = "fast" | "recorded" | "even";

export interface Pace {
  readonly mode: PaceMode;
  /** recorded: how many times faster than it happened. */
  readonly speed: number;
  /** recorded: the longest a gap between two entries plays, in ms of recording time (before the speed). */
  readonly maxGapMs: number;
  /** even: the pause after each drawn step, in ms. */
  readonly intervalMs: number;
  /** An extrude or fillet grows to its size before it lands (not when as fast as possible). */
  readonly grow: boolean;
}

export const DEFAULT_PACE: Pace = { mode: "recorded", speed: 1, maxGapMs: 2000, intervalMs: 1000, grow: true };

/** The fractions a growing step is drawn at, and how long the growth takes in total (ms). */
export const GROW_FRACTIONS: readonly number[] = [0.2, 0.4, 0.6, 0.8, 1];
export const GROW_MS = 600;

/** The recording's clock for each entry, in ms from the first, with every gap capped at `maxGapMs` (and a gap that runs
 *  backwards, a clock set back, counted as none). Unparseable stamps count as no gap. */
export function recordedClock(ats: readonly string[], maxGapMs: number): number[] {
  const out: number[] = [];
  let t = 0;
  for (let i = 0; i < ats.length; i++) {
    if (i > 0) {
      const gap = Date.parse(ats[i]!) - Date.parse(ats[i - 1]!);
      t += Number.isFinite(gap) ? Math.min(Math.max(gap, 0), maxGapMs) : 0;
    }
    out.push(t);
  }
  return out;
}

/**
 * How long to wait before showing entry `next` (0-based; showing it makes `next + 1` entries visible), given the time
 * now, when the play started (`startedAt`, wall clock) and which entry it started from (`from`), and when the step
 * before was drawn (`drawnAt`). The recorded mode measures from the start, so delays do not add up; even mode from the
 * last drawing.
 */
export function waitBefore(pace: Pace, clock: readonly number[], next: number, from: number, startedAt: number, drawnAt: number, now: number): number {
  switch (pace.mode) {
    case "fast":
      return 0;
    case "even":
      return Math.max(0, drawnAt + pace.intervalMs - now);
    case "recorded": {
      const due = startedAt + ((clock[next] ?? 0) - (clock[from] ?? 0)) / Math.max(pace.speed, 1e-6);
      return Math.max(0, due - now);
    }
  }
}
