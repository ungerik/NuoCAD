// The session track (docs/plans/2026-11-18-construction-replay.md step 4): how a person worked, beside the log of what
// they built. One JSON line per event, keyed by the log revision it happened at: the camera at each commit and where a
// move stopped, the viewport size, the selection, the active tool and tab, a dialog and its field values, display
// settings, and attempts that never landed (a refusal the status line showed). It is a sidecar in the project file
// (`sessions/<id>.jsonl`), never log entries: a camera move in the log would advance the revision other writers check
// and make a regression replay depend on how someone orbited. Its header names the log (the operationId of its first
// entry) and the revisions it spans, so it is refused against another log. Deleting it loses nothing of the design.

import { useStore, type Dialog, type Sel } from "./store";
import { camera, type OrbitCamera } from "./viewport/camera";
import { view } from "./viewport/view";

export const TRACK_SCHEMA = 1;

export interface TrackHeader {
  readonly kind: "track";
  readonly schema: number;
  readonly id: string;
  /** When recording started (ISO). */
  readonly started: string;
  /** The log it belongs to: the operationId of its first entry, and the revisions the events span. */
  readonly log: { readonly first: string; readonly from: number; readonly to: number };
}

export type TrackEvent = { readonly rev: number; /** ms since the track started */ readonly t: number } & (
  | { readonly kind: "camera"; readonly camera: OrbitCamera }
  | { readonly kind: "viewport"; readonly width: number; readonly height: number }
  | { readonly kind: "selection"; readonly selection: readonly Sel[] }
  | { readonly kind: "tool"; readonly tool: string | null }
  | { readonly kind: "tab"; readonly tab: string }
  | { readonly kind: "dialog"; readonly dialog: Dialog | null }
  | { readonly kind: "display"; readonly hidden: readonly string[]; readonly origin: boolean; readonly theme: string; readonly snap: boolean }
  | { readonly kind: "refused"; readonly text: string }
);

/** An event without its revision and time (what the recorder fills in). */
type EventBody = TrackEvent extends infer E ? (E extends TrackEvent ? Omit<E, "rev" | "t"> : never) : never;

/** At most this many events in one track: past it, recording stops (a day of orbiting is not a design). */
export const MAX_TRACK_EVENTS = 100_000;

export function serializeTrack(header: TrackHeader, events: readonly TrackEvent[]): string {
  return [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n";
}

export type TrackParse = { readonly ok: true; readonly header: TrackHeader; readonly events: TrackEvent[] } | { readonly ok: false; readonly what: string };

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

/** Reads a track for a log: refused when it belongs to another log or names revisions the log does not have. */
export function parseTrack(text: string, log: LogId): TrackParse {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  let header: TrackHeader;
  try {
    header = JSON.parse(lines[0] ?? "") as TrackHeader;
  } catch {
    return { ok: false, what: "line 1 is not a track header" };
  }
  if (header?.kind !== "track" || !Number.isInteger(header.schema)) return { ok: false, what: "line 1 is not a track header" };
  if (header.schema > TRACK_SCHEMA) return { ok: false, what: `the track is schema ${header.schema}, newer than this app's ${TRACK_SCHEMA}` };
  const { first, revision } = log;
  if (!header.log || header.log.first !== first) return { ok: false, what: `the track belongs to another log (its first entry ${JSON.stringify(header.log?.first)}, this log's ${JSON.stringify(first)})` };
  if (!(header.log.from >= 0 && header.log.to >= header.log.from && header.log.to <= revision)) return { ok: false, what: `the track spans revisions ${header.log.from} to ${header.log.to}, and the log has ${revision}` };
  const events: TrackEvent[] = [];
  for (let i = 1; i < lines.length && events.length < MAX_TRACK_EVENTS; i++) {
    let e: TrackEvent;
    try {
      e = JSON.parse(lines[i]!) as TrackEvent;
    } catch {
      return { ok: false, what: `line ${i + 1} is not an event` };
    }
    if (!Number.isInteger(e?.rev) || e.rev < header.log.from || e.rev > header.log.to || typeof e.kind !== "string") return { ok: false, what: `line ${i + 1} is not an event within revisions ${header.log.from} to ${header.log.to}` };
    events.push(e);
  }
  return { ok: true, header, events };
}

/** The events of every track that belongs to the log, in revision order (a design saved and opened several times has
 *  one track per sitting). Tracks that belong elsewhere are skipped. */
export function mergeTracks(texts: readonly string[], log: LogId): TrackEvent[] {
  const tracks = texts.map((t) => parseTrack(t, log)).flatMap((r) => (r.ok ? [r] : []));
  tracks.sort((a, b) => a.header.log.from - b.header.log.from || a.header.started.localeCompare(b.header.started));
  return tracks.flatMap((t) => t.events).sort((a, b) => a.rev - b.rev);
}

/** What the track says at revision `rev`: the last event of each kind at or before it. */
export function stateAt(events: readonly TrackEvent[], rev: number): Partial<{ [K in TrackEvent["kind"]]: Extract<TrackEvent, { kind: K }> }> {
  const out: Record<string, TrackEvent> = {};
  for (const e of events) {
    if (e.rev > rev) break;
    out[e.kind] = e;
  }
  return out;
}

/** Records the session as it happens: started once the app has connected, paused while a replay plays (the player moves
 *  the camera then, not the person). */
export class TrackRecorder {
  private events: TrackEvent[] = [];
  private header: Omit<TrackHeader, "log"> & { from: number } = { kind: "track", schema: TRACK_SCHEMA, id: "", started: "", from: 0 };
  private t0 = 0;
  private stop: (() => void) | null = null;
  private settle: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** Starts a new track at the design's current revision, dropping the one recorded so far. */
  start(): void {
    this.stop?.();
    const t = this.now();
    this.t0 = t;
    this.events = [];
    this.header = { kind: "track", schema: TRACK_SCHEMA, id: `s${new Date(t).toISOString().replace(/[-:.TZ]/g, "")}`, started: new Date(t).toISOString(), from: this.revision() };
    const s = useStore.getState();
    this.push({ kind: "viewport", width: view.width, height: view.height });
    this.push({ kind: "camera", camera: camera.goal() });
    this.push({ kind: "display", hidden: [...s.hiddenBodies], origin: s.showOrigin, theme: s.theme, snap: s.snap });
    const offStore = useStore.subscribe((n, p) => {
      if (n.replay) return;
      if (n.snapshot?.state.revision !== p.snapshot?.state.revision) this.push({ kind: "camera", camera: camera.goal() });
      if (n.selection !== p.selection) this.push({ kind: "selection", selection: n.selection });
      if (n.tool !== p.tool) this.push({ kind: "tool", tool: n.tool });
      if (n.tab !== p.tab) this.push({ kind: "tab", tab: n.tab });
      if (n.dialog !== p.dialog) this.push({ kind: "dialog", dialog: n.dialog });
      if (n.hiddenBodies !== p.hiddenBodies || n.showOrigin !== p.showOrigin || n.theme !== p.theme || n.snap !== p.snap) this.push({ kind: "display", hidden: [...n.hiddenBodies], origin: n.showOrigin, theme: n.theme, snap: n.snap });
      if (n.status !== p.status && n.status?.error) this.push({ kind: "refused", text: n.status.text });
    });
    // Where a camera move stopped: the view after a quarter of a second without change.
    const offCamera = camera.subscribe(() => {
      if (useStore.getState().replay) return;
      if (this.settle) clearTimeout(this.settle);
      this.settle = setTimeout(() => this.push({ kind: "camera", camera: camera.goal() }), 250);
    });
    this.stop = () => {
      offStore();
      offCamera();
      if (this.settle) clearTimeout(this.settle);
    };
  }

  dispose(): void {
    this.stop?.();
    this.stop = null;
  }

  /** The track so far for a log whose first entry has `firstOperationId`, or null when nothing was recorded. */
  text(firstOperationId: string | undefined): { id: string; text: string } | null {
    if (!firstOperationId || this.events.length === 0) return null;
    const to = Math.max(this.header.from, ...this.events.map((e) => e.rev));
    const { from, ...h } = this.header;
    return { id: h.id, text: serializeTrack({ ...h, log: { first: firstOperationId, from, to } }, this.events) };
  }

  /** The events recorded so far (the player reads the open design's own sitting from here). */
  recorded(): readonly TrackEvent[] {
    return this.events;
  }

  private revision(): number {
    return useStore.getState().snapshot?.state.revision ?? 0;
  }

  private push(e: EventBody): void {
    if (this.events.length >= MAX_TRACK_EVENTS) return;
    const last = this.events.at(-1);
    const rev = this.revision();
    const event = { rev, t: this.now() - this.t0, ...e } as TrackEvent;
    // A camera that did not move since its last event is not worth a line.
    if (e.kind === "camera" && last?.kind === "camera" && last.rev === rev && JSON.stringify(last.camera) === JSON.stringify((e as { camera: OrbitCamera }).camera)) return;
    this.events.push(event);
  }
}

/** The app's recorder. */
export const recorder = new TrackRecorder();
