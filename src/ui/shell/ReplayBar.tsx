// The replay bar (docs/plans/2026-11-18-construction-replay.md step 3), 40 px in place of the timeline while a replay
// runs: to the start, a step back, play or pause, a step forward, to the end; a scrubber over the entries; the pace
// (as fast as possible, recorded time with a speed factor, or evenly spaced) and the history (every entry, or only the
// path the final design is built from); the entry shown with its intent; and End (Esc). The timeline's own four buttons
// stay with the history marker (timeline.roll_to), which a replay never moves.

import { Button } from "../components/ui/button.js";
import { useStore } from "../store";
import { pause, play, seek, setFollow, setHistory, setPace, shownRevision, step, stopReplay, usePace } from "../replay";
import { label } from "../commands";
import { dialogTitle, stateAt } from "../track";
import { exportReplayVideo, useExporting } from "../video";
import type { PaceMode } from "../pacing";
import { useNarration } from "../narration";
import { StepNotes } from "./VoicePanel";

const MODES: readonly { mode: PaceMode; label: string }[] = [
  { mode: "fast", label: "As fast as possible" },
  { mode: "recorded", label: "Recorded time" },
  { mode: "even", label: "Evenly spaced" },
];
const SPEEDS = [0.5, 1, 2, 4, 8, 16];
const INTERVALS = [250, 500, 1000, 1500, 2000]; // 1.5 s: the demo pace (demos.ts DEMO_PACE)

function Glyph({ d, bar }: { d: string; bar?: "left" | "right" }) {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="currentColor">
      {bar === "left" && <rect x="6" y="6" width="1.6" height="10" />}
      <path d={d} />
      {bar === "right" && <rect x="14.4" y="6" width="1.6" height="10" />}
    </svg>
  );
}

/** What an entry did, for the bar's caption: its command or kind, and its intent. */
export function entryCaption(e: { kind: string; intent: string; command?: string }): string {
  const what = e.command ?? (e.kind === "head" ? "undo/redo" : e.kind);
  return `${what}: ${e.intent}`;
}

/** What the person had out at a point of the recording, for the caption's "then:": the dialog by its title (as the
 *  replay's card names it), else the tool by its label, else the Design Properties window (it stays open beside a tool,
 *  so a step drawn with the tool names the tool); null for none. */
export function outLabel(was: ReturnType<typeof stateAt>): string | null {
  const d = was.dialog?.dialog;
  if (d) return `the ${dialogTitle(d)} dialog`;
  if (was.tool?.tool) return label(was.tool.tool);
  return was.properties?.open ? "the Design Properties window" : null;
}

export function ReplayBar() {
  const rp = useStore((s) => s.replay);
  const pace = usePace();
  const notes = useNarration((n) => n.clips.length);
  // While an export records, only End Replay (which cancels it) stays live.
  const exporting = useExporting();
  if (!rp) return null;
  const list = rp.histories[rp.history];
  const shown = rp.at > 0 ? list[rp.at - 1] : null;
  // What the person had out at this point of the recording: the tool, or the dialog.
  const out = outLabel(rp.track.length ? stateAt(rp.track, shownRevision(rp)) : {});
  return (
    <div className="timeline replaybar">
      <Button variant="unstyled" size="unstyled" className="play" title="To the start (the empty design)" disabled={exporting || rp.at === 0} onClick={() => void seek(0)}>
        <Glyph d="M14.5 6 L8.5 11 L14.5 16 Z" bar="left" />
      </Button>
      <Button variant="unstyled" size="unstyled" className="play" title="One step back" disabled={exporting || rp.at === 0} onClick={() => void step(-1)}>
        <Glyph d="M14 6 L8 11 L14 16 Z" />
      </Button>
      <Button variant="unstyled" size="unstyled" className="play" title={rp.playing ? "Pause" : "Play"} disabled={exporting || !list.length} onClick={() => (rp.playing ? pause() : void play())}>
        {rp.playing ? <Glyph d="M7 6 H10 V16 H7 Z M12 6 H15 V16 H12 Z" /> : <Glyph d="M8 6 L15 11 L8 16 Z" />}
      </Button>
      <Button variant="unstyled" size="unstyled" className="play" title="One step forward" disabled={exporting || rp.at >= list.length} onClick={() => void step(1)}>
        <Glyph d="M8 6 L14 11 L8 16 Z" />
      </Button>
      <Button variant="unstyled" size="unstyled" className="play" title="To the end (the design as recorded)" disabled={exporting || rp.at >= list.length} onClick={() => void seek(list.length)}>
        <Glyph d="M7.5 6 L13.5 11 L7.5 16 Z" bar="right" />
      </Button>
      <input className="scrub" type="range" disabled={exporting} min={0} max={list.length} value={rp.at} aria-label="Replay position" onChange={(e) => void seek(Number(e.target.value))} />
      <span className="count cad-num tabular-nums">{rp.at} / {list.length}</span>
      <span className="caption" title={shown ? `${entryCaption(shown)}\n${shown.at}` : "the empty design"}>
        {shown ? entryCaption(shown) : "Start: the empty design"}
        {out && <span className="was"> · then: {out}</span>}
      </span>
      <StepNotes disabled={exporting} />
      {rp.track.length > 0 && (
        <label className="follow" title="Move the camera and the selection as they were recorded; moving the view yourself lets go">
          <input type="checkbox" checked={rp.follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow recording
        </label>
      )}
      <select aria-label="Pace" disabled={exporting} value={pace.mode} onChange={(e) => setPace({ mode: e.target.value as PaceMode })}>
        {MODES.map((m) => <option key={m.mode} value={m.mode}>{m.label}</option>)}
      </select>
      {pace.mode === "recorded" && (
        <select aria-label="Speed" disabled={exporting} title="How many times faster than it was recorded (pauses longer than 2 s play as 2 s)" value={pace.speed} onChange={(e) => setPace({ speed: Number(e.target.value) })}>
          {SPEEDS.map((v) => <option key={v} value={v}>{v}×</option>)}
        </select>
      )}
      {pace.mode === "even" && (
        <select aria-label="Interval" disabled={exporting} title="The pause after each step is drawn" value={pace.intervalMs} onChange={(e) => setPace({ intervalMs: Number(e.target.value) })}>
          {INTERVALS.map((v) => <option key={v} value={v}>{v / 1000} s</option>)}
        </select>
      )}
      <select aria-label="History" disabled={exporting} title="Every entry in the order it was made (undo shows as undo), or only the steps the final design is built from" value={rp.history} onChange={(e) => void setHistory(e.target.value as "everything" | "path")}>
        <option value="everything">Every entry</option>
        <option value="path">The final path</option>
      </select>
 <label className="follow" title="An extrude or fillet grows to its size before it lands (not when as fast as possible)">
        <input type="checkbox" disabled={exporting} checked={pace.grow} onChange={(e) => setPace({ grow: e.target.checked })} />
        Grow
      </label>
      {notes > 0 && (
        <label className="follow" title={`Play the ${notes} voice ${notes === 1 ? "note" : "notes"} recorded with the design; each step lasts at least as long as its notes`}>
          <input type="checkbox" disabled={exporting} checked={pace.audio} onChange={(e) => setPace({ audio: e.target.checked })} />
          Audio
        </label>
      )}
      <Button variant="unstyled" size="unstyled" className="btn ml-2" title="Play the replay from the start and save it as a video (WebM): the viewport, the pointer and the captions. The video is made and saved on this machine; nothing leaves it unless you share the file" disabled={exporting || rp.playing || !list.length} onClick={() => void exportReplayVideo()}>
        Export Video
      </Button>
      <Button variant="unstyled" size="unstyled" className="btn end" title={`End the replay (Esc)${rp.source ? `: back to ${useStore.getState().doc.name}` : ""}`} onClick={() => void stopReplay()}>
        End Replay
      </Button>
    </div>
  );
}
