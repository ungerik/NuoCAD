// Export a replay as a video (docs/plans/2026-11-18-construction-replay.md step 4): the replay plays from the start at
// the pace set, and every frame the viewport's 3D canvas, the drawn pointer and its drag trail, the recorded dialog card
// and the step's caption are painted onto a 2D canvas that MediaRecorder records. The file is downloaded when the replay
// reaches its end; nothing leaves the machine unless the file is shared (a recording holds when and how someone worked).
// When the replay plays voice notes (src/ui/narration.ts), the video carries them as its sound.

import { addAfterEffect, invalidate } from "@react-three/fiber";
import { entryCaption } from "./shell/ReplayBar";
import { useExporting } from "./exporting";
import { pause, play, seek, usePace } from "./replay";
import { narrationStream } from "./narration";
import { useStore } from "./store";
import { overlayFrame } from "./viewport/ReplayOverlay";
import { errorText } from "../util/error";

/** The container types tried, best first. */
export const VIDEO_TYPES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];

/** The types tried with sound, best first. */
export const VIDEO_AUDIO_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

/** The first type the browser records (with a sound track: `audio`), or null. */
export function videoType(supported: (type: string) => boolean, audio = false): string | null {
  return (audio ? VIDEO_AUDIO_TYPES : VIDEO_TYPES).find(supported) ?? null;
}

export { useExporting };

/** The longest video recorded (ms): a longer replay is saved up to it, and the status line says so. */
export const MAX_VIDEO_MS = 30 * 60_000;

/** The widest video written (px): a large or high-density window is scaled down to it. */
export const MAX_VIDEO_WIDTH = 1920;

/** The downloaded file's name. */
export function videoName(design: string, type: string): string {
  return `${design}-replay.${type.startsWith("video/mp4") ? "mp4" : "webm"}`;
}

interface Recorder {
  readonly state?: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(timeslice?: number): void;
  stop(): void;
}

/** What the export needs from the browser, replaceable in tests. */
export interface VideoDeps {
  readonly source: HTMLCanvasElement | null;
  readonly makeCanvas: (w: number, h: number) => HTMLCanvasElement;
  readonly makeRecorder: (stream: MediaStream, type: string) => Recorder;
  readonly supported: (type: string) => boolean;
  readonly frame: (f: () => void) => number;
  readonly cancelFrame: (id: number) => void;
  /** Calls `f` right after each render of the 3D view (while its frame is still on the canvas); answers the unsubscribe. */
  readonly afterRender: (f: () => void) => () => void;
  /** Asks the 3D view to render a frame (it renders on demand otherwise). */
  readonly invalidate: () => void;
  readonly download: (blob: Blob, name: string) => void;
  /** The replay's voice notes as a stream, or null when it plays none. */
  readonly audio?: () => MediaStream | null;
}

function browserDeps(): VideoDeps {
  const MR = (globalThis as unknown as { MediaRecorder?: { new (s: MediaStream, o: { mimeType: string }): Recorder; isTypeSupported(t: string): boolean } }).MediaRecorder;
  return {
    source: document.querySelector<HTMLCanvasElement>(".viewport canvas"),
    makeCanvas: (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h }),
    makeRecorder: (stream, type) => new MR!(stream, { mimeType: type }),
    supported: (t) => Boolean(MR?.isTypeSupported(t)),
    frame: (f) => requestAnimationFrame(f),
    cancelFrame: (id) => cancelAnimationFrame(id),
    afterRender: (f) => addAfterEffect(() => f()),
    invalidate: () => invalidate(),
    audio: () => (usePace.getState().audio ? narrationStream() : null),
    download: (blob, name) => {
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  };
}

/** Plays the replay from the start and records it; false (with a status message) when it could not. */
export async function exportReplayVideo(deps: VideoDeps = browserDeps()): Promise<boolean> {
  const s = useStore.getState();
  if (!s.replay) return false;
  const voice = deps.audio?.() ?? null;
  const type = videoType(deps.supported, voice !== null);
  if (!deps.source || !type) return s.say("Export Video: this browser cannot record the viewport (no MediaRecorder for WebM or MP4)", true), false;
  const src = deps.source;
  const fit = Math.min(1, MAX_VIDEO_WIDTH / Math.max(1, src.width));
  // Even sizes: video encoders refuse odd ones.
  const out = deps.makeCanvas(2 * Math.round((src.width * fit) / 2), 2 * Math.round((src.height * fit) / 2));
  const scale = (src.width / Math.max(1, src.clientWidth || src.width)) * fit;
  const ctx = out.getContext("2d")!;
  // The 3D view is copied right after it renders (its drawing buffer is not kept past the frame), and it is asked to
  // render every frame meanwhile, so the pointer's glide is recorded too.
  const stopPainting = deps.afterRender(() => {
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.drawImage(src, 0, 0, out.width, out.height);
    drawOverlay(ctx, scale, out.width, out.height);
  });
  // The cap: past MAX_VIDEO_MS the play is paused and what was recorded is saved.
  let capped = false;
  const t0 = Date.now();
  const tick = () => {
    deps.invalidate();
    if (!capped && Date.now() - t0 > MAX_VIDEO_MS) {
      capped = true;
      pause();
    }
    raf = deps.frame(tick);
  };
  let raf = deps.frame(tick);
  // A watched recording is named after its file, the open design's own replay after the design.
  const source = s.replay.source;
  const name = videoName(source ? source.replace(/\.[^.]+$/, "") : s.doc.name, type);
  let rec: Recorder | null = null;
  let stream: MediaStream | null = null;
  useExporting.setState(true, true);
  try {
    const chunks: Blob[] = [];
    stream = (out as unknown as { captureStream(fps: number): MediaStream }).captureStream(30);
    // A copy of the notes' track: stopping the recording's tracks at the end must not end the player's own.
    voice?.getAudioTracks().forEach((t) => stream!.addTrack(t.clone()));
    const r = (rec = deps.makeRecorder(stream, type));
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((done) => (r.onstop = () => done()));
    await seek(0);
    r.start(1000);
    s.say("Export Video: recording the replay…");
    let finished = (await play()) || capped;
    // Hold the last frame a moment, so the design is seen built; a seek or the end meanwhile still cancels.
    const held = useStore.getState().replay;
    if (finished) await new Promise((done) => setTimeout(done, 1000));
    // By position: following the recorded view or not (Follow recording, a gesture) changes the replay, not what was shown.
    const now = useStore.getState().replay;
    finished = finished && held !== null && now !== null && now.at === held.at && now.history === held.history;
    r.stop();
    await stopped;
    // A pause, a seek, Esc or End Replay during the export: the recording is incomplete and is not saved.
    if (!finished) return useStore.getState().say("Export Video: cancelled (the replay was stopped before its end)", true), false;
    deps.download(new Blob(chunks, { type }), name);
    // The plan's privacy promise is said where the recording lands, not only in this file's header.
    const local = "on this machine only, until you share it";
    useStore.getState().say(capped ? `Export Video: saved the first ${MAX_VIDEO_MS / 60_000} minutes as ${name} (the replay is longer), ${local}` : `Export Video: saved ${name}, ${local}`);
    return true;
  } catch (e) {
    return useStore.getState().say(`Export Video: ${errorText(e)}`, true), false;
  } finally {
    deps.cancelFrame(raf);
    stopPainting();
    if (rec && rec.state !== undefined && rec.state !== "inactive") rec.stop();
    (stream as { getTracks?: () => { stop(): void }[] } | null)?.getTracks?.().forEach((t) => t.stop());
    useExporting.setState(false, true);
  }
}

/** The overlay as the replay shows it, drawn onto the video frame (CSS pixels times `scale`). */
function drawOverlay(ctx: CanvasRenderingContext2D, scale: number, width: number, height: number): void {
  ctx.save();
  ctx.scale(scale, scale);
  const t = overlayFrame.trail;
  if (t.length > 1) {
    ctx.strokeStyle = "rgba(38,120,218,0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    t.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  }
  const p = overlayFrame.pointer;
  if (p) {
    if (p.pressing) {
      ctx.fillStyle = "rgba(38,120,218,0.35)";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 1;
    ctx.beginPath();
    [[0, 0], [0, 17], [4.5, 13], [8, 20.5], [11, 19], [7.5, 11.8], [13, 11.8]].forEach(([x, y], i) => (i ? ctx.lineTo(p.x + x!, p.y + y!) : ctx.moveTo(p.x + x!, p.y + y!)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.font = "13px system-ui, sans-serif";
  const card = overlayFrame.card;
  if (card) {
    const lines = [card.title, ...card.fields.map(([k, v]) => `${k}: ${v}`)];
    ctx.fillStyle = "rgba(20,22,28,0.8)";
    ctx.fillRect(12, 12, 230, 10 + 18 * lines.length);
    ctx.fillStyle = "#fff";
    lines.forEach((l, i) => ctx.fillText(l, 22, 30 + 18 * i));
  }
  const caption = overlayFrame.caption;
  if (caption) {
    const w = Math.min(520, Math.max(200, width / scale - 420));
    const lines = wrapText(ctx, caption, w - 24);
    const x = (width / scale - w) / 2;
    ctx.fillStyle = "rgba(20,22,28,0.8)";
    ctx.fillRect(x, 12, w, 12 + 18 * lines.length);
    ctx.fillStyle = "#fff";
    lines.forEach((l, i) => ctx.fillText(l, x + 12, 30 + 18 * i));
  }
  const rp = useStore.getState().replay;
  const e = rp && rp.at > 0 ? rp.histories[rp.history][rp.at - 1] : null;
  if (rp) {
    const text = `${rp.at}/${rp.histories[rp.history].length}  ${e ? entryCaption(e) : "the empty design"}`;
    ctx.fillStyle = "rgba(20,22,28,0.8)";
    ctx.fillRect(12, height / scale - 36, ctx.measureText(text).width + 20, 26);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, 22, height / scale - 18);
  }
  ctx.restore();
}

/** `text` broken into lines no wider than `max` pixels in the context's font (a word longer than a line keeps its own). */
export function wrapText(ctx: Pick<CanvasRenderingContext2D, "measureText">, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}
