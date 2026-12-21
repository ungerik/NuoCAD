// Voice Notes… (src/ui/voice.ts): which keyboard key and mouse button record a note, each held (push to talk) or pressed
// to start and again to stop, and the open design's notes, each to listen to or delete. A floating panel apart from the
// CAD dialogs: it changes no construction and is never part of the session track.

import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.js";
import { useStore } from "../store";
import { buttonName, buttonPhrase, deleteNote, designNotes, keyName, recordForStep, setVoiceSettings, startVoice, stopVoice, useVoice, VOICE_BUTTONS, type VoiceMode } from "../voice";
import { clipsAt, useNarration } from "../narration";
import { hearStep } from "../replay";
import { useExporting } from "../exporting";

const MODES: readonly { mode: VoiceMode; label: string }[] = [
  { mode: "hold", label: "Hold to speak" },
  { mode: "toggle", label: "Press to start, again to stop" },
];

/** A note's place in the history, as the list names it. */
export function noteWhere(rev: number): string {
  return rev === 0 ? "before the first step" : `after step ${rev}`;
}

export function VoicePanel() {
  const open = useVoice((v) => v.panel);
  const settings = useVoice((v) => v.settings);
  const capturing = useVoice((v) => v.capturing);
  useStore((s) => s.doc); // the notes follow the design
  const notes = open ? designNotes() : [];
  const [hint, setHint] = useState<string | null>(null);
  const playing = useRef<HTMLAudioElement | null>(null);

  // Waiting for a key or button to bind: the next one is taken (Esc cancels), before the app or the bindings see it.
  useEffect(() => {
    if (!capturing) return;
    const key = (e: KeyboardEvent) => {
      if (capturing !== "key" || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key !== "Escape") setVoiceSettings({ ...useVoice.getState().settings, key: { ...useVoice.getState().settings.key, code: e.code } });
      useVoice.setState({ capturing: null });
    };
    const down = (e: MouseEvent) => {
      if (capturing !== "mouse") return;
      if (!VOICE_BUTTONS.has(e.button)) return setHint("Left and right click pick and open menus: press the middle or a side button");
      e.preventDefault();
      e.stopPropagation();
      setHint(null);
      setVoiceSettings({ ...useVoice.getState().settings, mouse: { ...useVoice.getState().settings.mouse, button: e.button } });
      // The release still comes: keep the side button's from going back a page.
      setTimeout(() => useVoice.setState({ capturing: null }), 0);
    };
    const nav = (e: MouseEvent) => VOICE_BUTTONS.has(e.button) && (e.preventDefault(), e.stopPropagation());
    addEventListener("keydown", key, true);
    addEventListener("mousedown", down, true);
    addEventListener("mouseup", nav, true);
    addEventListener("auxclick", nav, true);
    return () => {
      removeEventListener("keydown", key, true);
      removeEventListener("mousedown", down, true);
      removeEventListener("mouseup", nav, true);
      removeEventListener("auxclick", nav, true);
    };
  }, [capturing]);
  useEffect(() => () => hush(), []);
  if (!open) return null;

  // Stops the note being listened to and frees its bytes (ended or not).
  function hush() {
    const a = playing.current;
    if (!a) return;
    a.pause();
    URL.revokeObjectURL(a.src);
    playing.current = null;
  }
  const listen = (asset: string, mime: string) => {
    const bytes = useStore.getState().doc.project?.files.get(asset);
    if (!bytes) return;
    hush();
    const a = new Audio(URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime })));
    a.onended = () => playing.current === a && hush();
    playing.current = a;
    a.play().catch(() => playing.current === a && hush());
  };
  const close = () => {
    hush();
    setHint(null);
    useVoice.setState({ panel: false, capturing: null });
  };

  return (
    <div className="voicepanel" role="dialog" aria-label="Voice Notes" onPointerDown={(e) => e.stopPropagation()}>
      <div className="title">Voice Notes</div>
      <div className="body">
        <span className="lbl">Keyboard key</span>
        <Button variant="unstyled" size="unstyled" className="btn bind" onClick={() => useVoice.setState({ capturing: capturing === "key" ? null : "key" })}>
          {capturing === "key" ? "Press a key… (Esc: cancel)" : keyName(settings.key.code)}
        </Button>
        <select aria-label="Keyboard key mode" value={settings.key.mode} onChange={(e) => setVoiceSettings({ ...settings, key: { ...settings.key, mode: e.target.value as VoiceMode } })}>
          {MODES.map((m) => <option key={m.mode} value={m.mode}>{m.label}</option>)}
        </select>
        <Button variant="unstyled" size="unstyled" className="btn clear" title="No key records" disabled={settings.key.code === null} onClick={() => setVoiceSettings({ ...settings, key: { ...settings.key, code: null } })}>None</Button>

        <span className="lbl">Mouse button</span>
        <Button variant="unstyled" size="unstyled" className="btn bind" onClick={() => useVoice.setState({ capturing: capturing === "mouse" ? null : "mouse" })}>
          {capturing === "mouse" ? "Press a mouse button…" : buttonName(settings.mouse.button)}
        </Button>
        <select aria-label="Mouse button mode" value={settings.mouse.mode} onChange={(e) => setVoiceSettings({ ...settings, mouse: { ...settings.mouse, mode: e.target.value as VoiceMode } })}>
          {MODES.map((m) => <option key={m.mode} value={m.mode}>{m.label}</option>)}
        </select>
        <Button variant="unstyled" size="unstyled" className="btn clear" title="No mouse button records" disabled={settings.mouse.button === null} onClick={() => setVoiceSettings({ ...settings, mouse: { ...settings.mouse, button: null } })}>None</Button>
        {hint && <span className="hint full">{hint}</span>}
        <span className="hint full">
          A note belongs to the step the design is at when you start speaking; a replay plays it there, and holds the next
          step until it ends. Notes are saved in the design's file with Save. During a replay of this design, a note
          belongs to the step shown.
        </span>
      </div>
      <div className="notes">
        {notes.length === 0 ? (
          <div className="hint">This design has no voice notes yet.</div>
        ) : (
          notes.map((n) => (
            <div key={n.id} className="note">
              <span className="where">{noteWhere(n.rev)}</span>
              <span className="len cad-num tabular-nums">{(n.durationMs / 1000).toFixed(1)} s</span>
              <Button variant="unstyled" size="unstyled" className="btn" title="Listen" onClick={() => listen(n.asset, n.mime)}>▶</Button>
              <Button variant="unstyled" size="unstyled" className="btn" title="Delete this note from the design" onClick={() => deleteNote(n.id)}>Delete</Button>
            </div>
          ))
        )}
      </div>
      <div className="footer">
        <Button variant="unstyled" size="unstyled" className="btn ok" onClick={close}>Close</Button>
      </div>
    </div>
  );
}

/** The app bar's microphone: records a note (click to start, again to stop), red while one records. */
export function MicButton() {
  const recording = useVoice((v) => v.recording);
  const settings = useVoice((v) => v.settings);
  const exporting = useExporting();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [recording]);
  const how = [settings.key.code && `${settings.key.mode === "hold" ? "hold" : "press"} ${keyName(settings.key.code)}`, settings.mouse.button !== null && `${settings.mouse.mode === "hold" ? "hold" : "press"} ${buttonPhrase(settings.mouse.button)}`].filter(Boolean).join(", or ");
  const secs = recording ? Math.max(0, ((globalThis.performance?.now() ?? Date.now()) - recording.since) / 1000) : 0;
  return (
    <Button
      variant="unstyled"
      size="unstyled"
      className={`rbtn mic ${recording ? "on" : ""}`}
      disabled={exporting && !recording}
      title={recording ? `Recording a voice note at revision ${recording.rev}: click to stop` : `Record a voice note: click${how ? `, or ${how}` : ""} (Voice Notes… in Preferences sets the keys)`}
      onClick={() => void (recording ? stopVoice() : startVoice("button", "toggle"))}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={recording ? "currentColor" : "none"} />
        <path d="M3 7.5 a5 5 0 0 0 10 0 M8 12.5 V14.5 M5.5 14.5 H10.5" />
      </svg>
      {recording && <span className="secs cad-num tabular-nums">{secs.toFixed(0)} s</span>}
    </Button>
  );
}

/** The replay bar's notes for the step shown: hear them, and (replaying the open design) record one for this step after
 *  the design was built, to narrate it as a tutorial. A note recorded here plays after this step, and the next step
 *  waits for it. */
export function StepNotes({ disabled }: { disabled: boolean }) {
  const rp = useStore((s) => s.replay);
  const clips = useNarration((n) => n.clips);
  const recording = useVoice((v) => v.recording);
  if (!rp) return null;
  const list = rp.histories[rp.history];
  const here = clipsAt(clips, list, rp.at);
  const secs = here.reduce((t, c) => t + c.durationMs, 0) / 1000;
  const where = rp.at === 0 ? "before the first step" : `after step ${rp.at}`;
  return (
    <span className="stepnotes">
      {here.length > 0 && (
        <Button variant="unstyled" size="unstyled" className="btn cad-num tabular-nums" disabled={disabled || recording !== null} title={`Hear the voice ${here.length === 1 ? "note" : "notes"} ${where}`} onClick={() => void hearStep()}>
          ▶ {here.length} {here.length === 1 ? "note" : "notes"} · {secs.toFixed(1)} s
        </Button>
      )}
      {!rp.source && (
        <Button
          variant="unstyled"
          size="unstyled"
          className={`btn rec ${recording ? "on" : ""}`}
          disabled={disabled}
          title={recording ? "Stop the voice note and keep it with this step" : `Record a voice note ${where}: the replay pauses while you speak, plays the note here and waits for it before the next step. Save keeps it with the design.`}
          onClick={() => void (recording ? stopVoice() : recordForStep())}
        >
          {recording ? "■ Stop note" : "● Add note"}
        </Button>
      )}
    </span>
  );
}
