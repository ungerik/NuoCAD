// Voice notes (src/project/audio.ts): spoken comments recorded while building a design, or a tutorial's narration, added
// to the open design's project and saved with it. A keyboard key and a mouse button start and stop recording, each
// either while held (push to talk) or press to start and press again to stop; both are set in Voice Notes… and kept in
// the browser (localStorage, or the storage the host gives: prefs.ts). The microphone stays open for a minute after a note, so the next one does not lose its
// first word to the browser opening it again.
//
// A note belongs to the revision the design is at when recording starts. During a replay of the open design it belongs
// to the revision shown, so a tutorial can be narrated over a replay of the finished design; a watched recording is
// another design, and notes are not recorded over it.

import { inViewer } from "./inViewer";
import { create } from "zustand";
import { addAudio, MAX_CLIP_MS, removeAudio, audioOf, type AudioClip } from "../project/audio";
import { newProject } from "../project/container";
import { pause, replayAudio, shownRevision } from "./replay";
import { useStore } from "./store";
import { useExporting } from "./exporting";
import { appStorage, onStorageChanged } from "./prefs";
import { anyModalOpen } from "./modals";
import { errorText } from "../util/error";

export type VoiceMode = "hold" | "toggle";

export interface VoiceSettings {
  /** A keyboard key by its KeyboardEvent.code (the key's place, whatever the layout), or none. */
  readonly key: { readonly code: string | null; readonly mode: VoiceMode };
  /** A mouse button by its MouseEvent.button (1 middle, 3 back, 4 forward), or none. */
  readonly mouse: { readonly button: number | null; readonly mode: VoiceMode };
}

/** V held (no command uses V), and the mouse's forward side button held. */
export const DEFAULT_VOICE: VoiceSettings = { key: { code: "KeyV", mode: "hold" }, mouse: { button: 4, mode: "hold" } };

/** The mouse buttons a voice binding may take: the left and right buttons pick and open menus. */
export const VOICE_BUTTONS: ReadonlyMap<number, string> = new Map([
  [1, "Middle"],
  [3, "Back"],
  [4, "Forward"],
]);

/** A press shorter than this records nothing (a tap of a push-to-talk key). */
export const MIN_CLIP_MS = 300;
/** How long the microphone stays open after a note (ms). */
export const MIC_IDLE_MS = 60_000;

const STORAGE_KEY = "nuocad.voice";

/** Reads stored settings, falling back to the defaults for what is missing or of the wrong shape. */
export function parseVoiceSettings(text: string | null): VoiceSettings {
  let v: unknown;
  try {
    v = text ? JSON.parse(text) : null;
  } catch {
    v = null;
  }
  const o = (v ?? {}) as { key?: { code?: unknown; mode?: unknown }; mouse?: { button?: unknown; mode?: unknown } };
  const mode = (m: unknown, d: VoiceMode): VoiceMode => (m === "hold" || m === "toggle" ? m : d);
  const code = o.key && (o.key.code === null || (typeof o.key.code === "string" && o.key.code.length <= 40)) ? (o.key.code as string | null) : DEFAULT_VOICE.key.code;
  const button = o.mouse && (o.mouse.button === null || VOICE_BUTTONS.has(o.mouse.button as number)) ? (o.mouse.button as number | null) : DEFAULT_VOICE.mouse.button;
  return { key: { code, mode: mode(o.key?.mode, DEFAULT_VOICE.key.mode) }, mouse: { button, mode: mode(o.mouse?.mode, DEFAULT_VOICE.mouse.mode) } };
}

function storedVoiceSettings(): VoiceSettings {
  try {
    return parseVoiceSettings(appStorage()?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return DEFAULT_VOICE;
  }
}

export interface VoiceState {
  readonly settings: VoiceSettings;
  /** A note being recorded: since when (performance.now), at which revision, and which input started it in which mode. */
  readonly recording: { readonly since: number; readonly rev: number; readonly by: "key" | "mouse" | "button"; readonly mode: VoiceMode } | null;
  /** The settings panel is open; while it waits for a key or button to bind, the bindings do nothing. */
  readonly panel: boolean;
  readonly capturing: "key" | "mouse" | null;
}

export const useVoice = create<VoiceState>()(() => ({ settings: storedVoiceSettings(), recording: null, panel: false, capturing: null }));
// Mounted with another storage (mountNuoCAD's `preferences`), the bindings are read from there.
onStorageChanged(() => useVoice.setState({ settings: storedVoiceSettings() }));

export function setVoiceSettings(settings: VoiceSettings): void {
  useVoice.setState({ settings });
  try {
    appStorage()?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // private browsing or a full storage: the settings last until the page closes
  }
}

/** The name of a key code for the UI ("KeyV" → "V", "Backquote" → "`" stays its code otherwise). */
export function keyName(code: string | null): string {
  if (!code) return "none";
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  return m ? m[1]! : code.replace(/^Numpad/, "Numpad ").replace(/(Left|Right)$/, " $1");
}

export function buttonName(button: number | null): string {
  return button === null ? "none" : (VOICE_BUTTONS.get(button) ?? `Button ${button + 1}`);
}

/** A mouse button in a sentence: "the forward mouse button". */
export function buttonPhrase(button: number): string {
  return `the ${buttonName(button).toLowerCase()} mouse button`;
}

/** An input as the bindings read it. */
export type VoiceInput = { readonly kind: "key"; readonly code: string; readonly down: boolean } | { readonly kind: "mouse"; readonly button: number; readonly down: boolean };

/** What an input does with these settings and this recording: start, stop, or nothing (null: not a bound input). A
 *  held binding starts on its press and stops on its release (only a recording it started); a toggle binding starts or
 *  stops on its press. "swallow": the input is bound but does nothing now (a toggle's release), and goes nowhere else. */
export function voiceAction(settings: VoiceSettings, input: VoiceInput, recording: VoiceState["recording"]): "start" | "stop" | "swallow" | null {
  const bound = input.kind === "key" ? settings.key.code !== null && input.code === settings.key.code : settings.mouse.button !== null && input.button === settings.mouse.button;
  if (!bound) return null;
  const mode = input.kind === "key" ? settings.key.mode : settings.mouse.mode;
  if (mode === "toggle") return input.down ? (recording ? "stop" : "start") : "swallow";
  if (input.down) return recording ? "swallow" : "start";
  return recording?.by === input.kind && recording.mode === "hold" ? "stop" : "swallow";
}

interface RecorderLike {
  readonly state?: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}

/** What recording needs from the browser, replaceable in tests. */
export interface MicDeps {
  /** Opens the microphone (asks permission the first time). */
  open(): Promise<MediaStream>;
  makeRecorder(stream: MediaStream, mime: string | null): RecorderLike & { readonly mimeType?: string };
  supported(mime: string): boolean;
  now(): number;
}

/** The types tried, best first: Opus in WebM (Chromium, Firefox) or Ogg, then MP4 (Safari). */
export const VOICE_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm", "audio/mp4"];

function browserMic(): MicDeps {
  const MR = (globalThis as unknown as { MediaRecorder?: { new (s: MediaStream, o?: { mimeType: string }): RecorderLike & { mimeType: string }; isTypeSupported(t: string): boolean } }).MediaRecorder;
  return {
    open: async () => {
      const md = (globalThis as { navigator?: Navigator }).navigator?.mediaDevices;
      if (!md?.getUserMedia || !MR) throw new Error("this browser cannot record audio here (it needs a secure page: https or localhost)");
      return md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    },
    makeRecorder: (stream, mime) => new MR!(stream, mime ? { mimeType: mime } : undefined),
    supported: (t) => Boolean(MR?.isTypeSupported(t)),
    now: () => globalThis.performance?.now() ?? Date.now(),
  };
}

let mic: MicDeps | null = null;
let stream: MediaStream | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let take: { rec: RecorderLike; startedAt: number; at: string; rev: number; mime: string; chunks: Blob[]; limit: ReturnType<typeof setTimeout>; design: number } | null = null;
/** Bumped by each start, each drop and the app's removal (installVoice's cleanup): a start whose microphone opens after
 *  another start, a drop or the removal gives up. */
let attempt = 0;
/** Bumped each time the design is replaced (dropVoice): a note recorded on an earlier design never lands on this one. */
let design = 0;
/** A release that came while the microphone was still opening: the note stops as soon as it starts. */
let stopWanted = false;
/** Resolves when the note under way has been added (tests wait on it). */
let landing: Promise<void> = Promise.resolve();
/** Notes stopped and not yet added to the design (their bytes are still being read), each until it is. */
const pending = new Set<Promise<void>>();

/** Sets the browser's part (tests pass a stand-in; null: the browser's). */
export function setMicDeps(d: MicDeps | null): void {
  releaseMic();
  mic = d;
}

function deps(): MicDeps {
  return (mic ??= browserMic());
}

/** Closes the microphone once it has been idle MIC_IDLE_MS (a note starting meanwhile keeps it). */
function releaseLater(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(releaseMic, MIC_IDLE_MS);
}

/** Whether a stream still delivers sound (a stand-in without `active` counts as live). */
function live(s: MediaStream): boolean {
  return (s as { active?: boolean }).active !== false;
}

function releaseMic(): void {
  if (idle) clearTimeout(idle);
  idle = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

/** The revision a note recorded now belongs to, or why none can be recorded. */
function noteRevision(): number | string {
  const s = useStore.getState();
  if (!s.ready) return "the app has not started yet";
  if (s.replay?.source) return `a watched recording (${s.replay.source}) is another design: end it to record notes on this one`;
  return s.replay ? shownRevision(s.replay) : (s.snapshot?.state.revision ?? 0);
}

/** Starts recording a note. */
export async function startVoice(by: "key" | "mouse" | "button" = "button", mode: VoiceMode = "toggle"): Promise<boolean> {
  if (useVoice.getState().recording || take) return false;
  const rev = noteRevision();
  if (typeof rev === "string") return useStore.getState().say(`Voice note: ${rev}`, true), false;
  // An export records the replay playing: a note would pause it, and the export would be lost.
  if (useExporting.getState()) return useStore.getState().say("Voice note: a video is being exported (End Replay cancels it)", true), false;
  const d = deps();
  const mine = ++attempt;
  stopWanted = false;
  // A playing replay pauses, whatever started the note: it belongs to the step shown when it started.
  if (useStore.getState().replay?.playing) pause();
  useVoice.setState({ recording: { since: d.now(), rev, by, mode } });
  if (idle) clearTimeout(idle);
  idle = null;
  let opened: MediaStream;
  try {
    // The microphone kept open since the last note may have gone (unplugged, permission revoked): open it again.
    if (stream && !live(stream)) releaseMic();
    opened = stream ?? (await d.open());
  } catch (e) {
    if (mine === attempt) useVoice.setState({ recording: null });
    return useStore.getState().say(`Voice note: no microphone: ${errorText(e)}`, true), false;
  }
  // Overtaken while the microphone opened (a drop, or a newer start): this start gives up, and a microphone it opened
  // that no note uses is closed.
  if (mine !== attempt || !useVoice.getState().recording) {
    if (opened !== stream) opened.getTracks().forEach((t) => t.stop());
    else if (!take) releaseLater();
    return false;
  }
  stream = opened;
  const mime = VOICE_TYPES.find((t) => d.supported(t)) ?? null;
  let rec: RecorderLike & { readonly mimeType?: string };
  try {
    rec = d.makeRecorder(stream, mime);
  } catch (e) {
    useVoice.setState({ recording: null });
    releaseLater();
    return useStore.getState().say(`Voice note: ${errorText(e)}`, true), false;
  }
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => void (e.data.size && chunks.push(e.data));
  const startedAt = d.now();
  try {
    rec.start(1000);
  } catch (e) {
    useVoice.setState({ recording: null });
    releaseMic();
    return useStore.getState().say(`Voice note: ${errorText(e)}`, true), false;
  }
  take = { rec, startedAt, at: new Date().toISOString(), rev, mime: rec.mimeType || mime || "audio/webm", chunks, limit: setTimeout(() => void stopVoice(), MAX_CLIP_MS), design };
  useVoice.setState({ recording: { since: startedAt, rev, by, mode } });
  useStore.getState().say(`Recording a voice note at revision ${rev}…`);
  if (stopWanted) await stopVoice();
  return true;
}

/** Records a note for the step the replay shows (the replay bar's slider), so a finished design can be narrated step by
 *  step: a play pauses first, so the note stays with the step it was started on. Outside a replay, a note at the
 *  design's revision. */
export async function recordForStep(): Promise<boolean> {
  return startVoice("button", "toggle");
}

/** Stops the note under way and adds it to the open design (a press shorter than MIN_CLIP_MS is dropped). */
export function stopVoice(): Promise<void> {
  const t = take;
  if (!t) {
    // Still opening the microphone: stop as soon as it is open.
    if (useVoice.getState().recording) stopWanted = true;
    return landing;
  }
  take = null;
  clearTimeout(t.limit);
  const d = deps();
  const durationMs = d.now() - t.startedAt;
  useVoice.setState({ recording: null });
  let resolve!: () => void;
  const added = new Promise<void>((r) => (resolve = r));
  pending.add(added);
  landing = added;
  const done = () => {
    pending.delete(added);
    resolve();
  };
  // A recorder that stopped by itself (its microphone went away) has fired its stop event already and ignores stop():
  // what it recorded is added now.
  if (t.rec.state === "inactive") void land(t, durationMs).finally(done);
  else {
    t.rec.onstop = () => void land(t, durationMs).finally(done);
    try {
      t.rec.stop();
    } catch {
      done();
    }
  }
  releaseLater();
  return landing;
}

async function land(t: NonNullable<typeof take>, durationMs: number): Promise<void> {
  const s = useStore.getState();
  if (durationMs < MIN_CLIP_MS) return s.say(`Voice note dropped: shorter than ${MIN_CLIP_MS / 1000} s (hold the key while you speak)`);
  const bytes = new Uint8Array(await new Blob(t.chunks, { type: t.mime }).arrayBuffer());
  if (!bytes.length) return s.say("Voice note dropped: the microphone gave no sound", true);
  // The design was replaced while the note was being stopped: it belongs to the design that closed.
  if (t.design !== design) return s.say("Voice note dropped: the design it was recorded on was closed");
  const doc = useStore.getState().doc;
  // A note stopped by its time limit ends a little past it (timers run late): it is kept at the limit.
  const r = addAudio(doc.project ?? newProject(""), bytes, { mime: t.mime, rev: t.rev, durationMs: Math.min(durationMs, MAX_CLIP_MS), at: t.at });
  if (!r.ok) return s.say(`Voice note: ${r.what}`, true);
  useStore.getState().setDoc({ ...doc, project: r.project, changed: true });
  // A replay of the open design plays the new note at once.
  const rp = useStore.getState().replay;
  if (rp && !rp.source) replayAudio(r.project, rp.histories.everything.length);
  s.say(`Voice note ${r.clip.id}: ${(durationMs / 1000).toFixed(1)} s at revision ${t.rev} (saved with the design)`);
}

/** Whether a note is being recorded, or was stopped and is not yet part of the design: the design has a change its file
 *  does not hold yet (New Design, Open and leaving the page count it). */
export function voiceBusy(): boolean {
  return useVoice.getState().recording !== null || take !== null || pending.size > 0;
}

/** Ends the note under way, if any, and waits until it is part of the design (a change Save keeps). */
export async function settleVoice(): Promise<void> {
  if (useVoice.getState().recording || take) await stopVoice();
  await Promise.all(pending);
}

/** Drops the note under way without adding it anywhere (the design it belonged to is being closed). */
export function dropVoice(): void {
  const t = take;
  design++;
  attempt++;
  stopWanted = false;
  if (!t && !useVoice.getState().recording) return;
  take = null;
  useVoice.setState({ recording: null });
  if (!t) return; // still opening the microphone: startVoice sees the recording gone and closes it
  clearTimeout(t.limit);
  t.rec.onstop = null;
  try {
    t.rec.stop();
  } catch {
    // already stopped: nothing to drop
  }
  releaseLater();
  useStore.getState().say("Voice note dropped: the design it was recorded on was closed");
}

/** The open design's notes. */
export function designNotes(): readonly AudioClip[] {
  return audioOf(useStore.getState().doc.project).clips;
}

/** Deletes note `id` from the open design. */
export function deleteNote(id: string): void {
  const doc = useStore.getState().doc;
  if (!doc.project) return;
  const r = removeAudio(doc.project, id);
  if (!r.ok) return useStore.getState().say(`Delete voice note: ${r.what}`, true);
  const project = r.project;
  if (project === doc.project) return;
  useStore.getState().setDoc({ ...doc, project, changed: true });
  const rp = useStore.getState().replay;
  if (rp && !rp.source) replayAudio(project, rp.histories.everything.length);
}

/** Handles a bound input; whether it was one (the caller keeps it from the rest of the app then). */
export function voiceInput(input: VoiceInput): boolean {
  const v = useVoice.getState();
  if (v.capturing) return false;
  const a = voiceAction(v.settings, input, v.recording);
  if (a === "start") void startVoice(input.kind, input.kind === "key" ? v.settings.key.mode : v.settings.mouse.mode);
  else if (a === "stop") void stopVoice();
  return a !== null;
}

/** Listens for the bound key and button on the window, ahead of the app's own keys and the viewport. */
export function installVoice(): () => void {
  const typing = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    return Boolean(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable));
  };
  const key = (down: boolean) => (e: KeyboardEvent) => {
    // A key released while Cmd is down sends no keyup (macOS): a note held by a key ends when Cmd goes down.
    const r = useVoice.getState().recording;
    if (down && e.key === "Meta" && r?.by === "key" && r.mode === "hold") return void stopVoice();
    // A release always counts, with or without a modifier held; a press with one is a shortcut (Ctrl+V), not a note.
    if (down && (e.ctrlKey || e.metaKey || e.altKey || typing(e.target))) return;
    // Modal windows (Preferences, Demos, About, MCP Tutorial, Save/Open) take the keyboard: V there is a letter or ignored, not a
    // voice note. This listener runs before the windows' own, so they cannot stop it.
    if (down && (inViewer(e) || anyModalOpen())) return;
    if (down && e.repeat) {
      if (useVoice.getState().settings.key.code === e.code) e.preventDefault(), e.stopPropagation();
      return;
    }
    if (voiceInput({ kind: "key", code: e.code, down })) e.preventDefault(), e.stopPropagation();
  };
  const bound = (e: MouseEvent) => useVoice.getState().settings.mouse.button === e.button && !useVoice.getState().capturing;
  // Mouse events, not pointer events: a pointer's down and up come only for its first button pressed and its last
  // released, so a button pressed while another is held (the left one, to orbit while speaking) would be missed.
  const button = (down: boolean) => (e: MouseEvent) => {
    if (inViewer(e) && (down || !useVoice.getState().recording)) return;
    // A modal window takes the bound button's press as it takes the key's: no note starts behind it (the browser's
    // own action for the button, Back for a side button, stays suppressed). A note already running still ends: by its
    // release (hold) or by the next press (toggle), so a window opened while speaking cannot leave the microphone on.
    if (down && anyModalOpen() && !useVoice.getState().recording) {
      if (bound(e)) e.preventDefault(), e.stopPropagation();
      return;
    }
    if (voiceInput({ kind: "mouse", button: e.button, down })) e.preventDefault(), e.stopPropagation();
    else if (bound(e)) e.preventDefault(), e.stopPropagation();
  };
  // The bound button's pointer events stay away from the viewport (not prevented: that would cancel its mouse events). A
  // pointerup is kept only when its pointerdown was: one that ends a chord the left button began is the viewport's.
  let downKept = false;
  const pointerDown = (e: PointerEvent) => {
    downKept = !inViewer(e) && (!e.pointerType || e.pointerType === "mouse") && bound(e);
    if (downKept) e.stopPropagation();
  };
  const pointerUp = (e: PointerEvent) => {
    if (downKept && bound(e)) e.stopPropagation();
    downKept = false;
  };
  // The side buttons go back and forward in the page's history on their mouseup (Chromium) or auxclick: a bound one is
  // kept from it.
  const nav = (e: MouseEvent) => {
    if (!inViewer(e) && bound(e)) e.preventDefault(), e.stopPropagation();
  };
  // A window that loses focus gets no release: a held note ends there.
  const blur = () => {
    const r = useVoice.getState().recording;
    if (r?.mode === "hold") void stopVoice();
  };
  const keyDown = key(true), keyUp = key(false), down = button(true), up = button(false);
  addEventListener("keydown", keyDown, true);
  addEventListener("keyup", keyUp, true);
  addEventListener("mousedown", down, true);
  addEventListener("mouseup", up, true);
  addEventListener("pointerdown", pointerDown, true);
  addEventListener("pointerup", pointerUp, true);
  addEventListener("auxclick", nav, true);
  addEventListener("blur", blur);
  return () => {
    removeEventListener("keydown", keyDown, true);
    removeEventListener("keyup", keyUp, true);
    removeEventListener("mousedown", down, true);
    removeEventListener("mouseup", up, true);
    removeEventListener("pointerdown", pointerDown, true);
    removeEventListener("pointerup", pointerUp, true);
    removeEventListener("auxclick", nav, true);
    removeEventListener("blur", blur);
    // The app is going (mountNuoCAD's unmount); its design stays in the store for the next mount. A note being recorded
    // stops and is added to that design; a start still opening the microphone gives up (it sees its attempt overtaken)
    // and closes what it opened, so nothing records after the app is gone.
    if (take) void stopVoice();
    else if (useVoice.getState().recording) {
      attempt++;
      stopWanted = false;
      useVoice.setState({ recording: null });
    }
    releaseMic();
  };
}
