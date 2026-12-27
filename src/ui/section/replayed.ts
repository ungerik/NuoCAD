// The Section Analysis a replay shows. A log holds no section on show, only the saved ones, so the session track says what
// was on show (track.ts, the `section` event), and the replayed design is given it: the view, the browser, the status item
// and an agent's pictures then follow it as they follow the open design's. Whoever turns the camera away from the recorded
// one still sees the cut. Types only from the store, which calls this.

import type { SectionState } from "../../ops/section";
import type { Snapshot } from "../../runtime/protocol";
import type { AppState } from "../store";
import type { TrackEvent } from "../track";

/** The section on show at revision `rev`: what the last event at or before it says; null: none. */
export function replayedSection(track: readonly TrackEvent[], rev: number): SectionState | null {
  let on: SectionState | null = null;
  for (const e of track) {
    if (e.rev > rev) break;
    if (e.kind === "section") on = e.section;
  }
  return on;
}

/** `snap`, the first `upTo` entries of the replay `rp`, with the section its track has on show there. */
export function withReplayedSection(snap: Snapshot, rp: Pick<NonNullable<AppState["replay"]>, "histories" | "track">, history: NonNullable<AppState["replay"]>["history"], upTo: number): Snapshot {
  const last = upTo > 0 ? rp.histories[history][upTo - 1] : undefined;
  const on = replayedSection(rp.track, last ? last.index + 1 : 0);
  if (on === (snap.state.section ?? null)) return snap;
  const { section: _, ...state } = snap.state;
  void _;
  return { ...snap, state: on ? { ...state, section: on } : state };
}
