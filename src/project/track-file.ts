// The session track's file shape (docs/plans/2026-11-18-construction-replay.md step 4), without the browser: its header,
// how a track is written, and which log it belongs to. The events and the recorder live in src/ui/track.ts; this part is
// here so a script (scripts/project.ts record, src/runtime/demo-track.ts) can write a track without loading the UI.

export const TRACK_SCHEMA = 1;

/** At most this many events in one track: past it, recording stops (a day of orbiting is not a design), and a reader
 *  takes no more (src/ui/track.ts parseTrack). */
export const MAX_TRACK_EVENTS = 100_000;

export interface TrackHeader {
  readonly kind: "track";
  readonly schema: number;
  readonly id: string;
  /** When recording started (ISO). */
  readonly started: string;
  /** The log it belongs to: the operationId of its first entry, and the revisions the events span. */
  readonly log: { readonly first: string; readonly from: number; readonly to: number };
}

/** A track as its file holds it: the header line, then one line per event. */
export function serializeTrack(header: TrackHeader, events: readonly object[]): string {
  return [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n";
}

/** Which log a track belongs to: the operationId of its first entry, and its revision. */
export interface LogId {
  readonly first: string | undefined;
  readonly revision: number;
}

/** A log file's LogId, read from its text (line 2 is the first entry; a log has one line per revision after its header). */
export function logIdOf(log: string): LogId {
  const lines = log.split("\n").filter((l) => l.trim() !== "");
  let first: string | undefined;
  try {
    first = (JSON.parse(lines[1] ?? "null") as { entry?: { operationId?: string } } | null)?.entry?.operationId;
  } catch {
    first = undefined;
  }
  return { first, revision: Math.max(0, lines.length - 1) };
}
