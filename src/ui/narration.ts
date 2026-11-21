// Voice notes in a replay (src/project/audio.ts): the player (src/ui/replay.ts) asks for the clips of each position it
// shows and waits for them to end before the next step (pacing.ts holdForAudio). Position k shows the history's first k
// entries, so the design at the revision after entry k-1; it plays every clip recorded from that revision up to the one
// position k+1 shows. With every entry shown that is exactly the clips at revision k; with only the final path, the
// clips recorded during entries the path leaves out play with the step before them, so none is lost.
//
// Clips play through Web Audio, decoded once per replay. Export Video records what plays from a stream the player feeds
// alongside the speakers (narrationStream).

import { create } from "zustand";
import { audioOf, type AudioClip } from "../project/audio";
import type { Project } from "../project/container";
import { overtaking } from "./latest";

/** What plays the clips, replaceable in tests. */
export interface AudioBackend {
  /** Decodes clip `key`; its duration in ms, or null when it cannot be played. */
  load(key: string, bytes: Uint8Array, mime: string): Promise<number | null>;
  /** Starts clip `key` (loaded) `delayMs` from now. */
  start(key: string, delayMs: number): void;
  /** Stops every clip playing or due. */
  stopAll(): void;
  /** A stream of what plays from now on, or null when the browser has none (Export Video records it). */
  stream(): MediaStream | null;
  /** Stops every clip and forgets the decoded ones (the replay ended). */
  clear?(): void;
}

/** The clips of the replay running, for the replay bar. */
export const useNarration = create<{ readonly clips: readonly AudioClip[] }>(() => ({ clips: [] }));

let backend: AudioBackend | null | undefined;
let files: ReadonlyMap<string, Uint8Array> = new Map();
/** Each asset's decoding, started when the replay begins: its duration in ms, or null. */
let loads = new Map<string, Promise<number | null>>();
const now = (): number => globalThis.performance?.now() ?? Date.now();

/** Sets the audio backend (tests pass a stand-in; null: no audio). */
export function setAudioBackend(b: AudioBackend | null): void {
  backend?.stopAll();
  backend = b;
}

function audio(): AudioBackend | null {
  if (backend === undefined) backend = webAudio();
  return backend;
}

/** The clips a replay of `project`'s log (at `revision`) plays, and starts decoding them. */
export function setReplayAudio(project: Project | null, revision?: number): readonly string[] {
  const { clips, warnings } = audioOf(project, revision);
  files = project?.files ?? new Map();
  loads = new Map();
  const b = clips.length ? audio() : null;
  if (b) for (const c of clips) if (!loads.has(c.asset)) loads.set(c.asset, b.load(c.asset, files.get(c.asset)!, c.mime).catch(() => null));
  useNarration.setState({ clips });
  return warnings;
}

/** No replay audio: silence, and the clips dropped. */
export function clearReplayAudio(): void {
  if (backend?.clear) backend.clear();
  else silence();
  files = new Map();
  loads = new Map();
  useNarration.setState({ clips: [] });
}

/** The revision a position of a history shows: the revision after its last entry (0: the empty design). */
function revisionAt(list: readonly { readonly index: number }[], k: number): number {
  return k > 0 ? list[k - 1]!.index + 1 : 0;
}

/** The clips position `k` of a history plays (see the top of this file), in the order they were recorded. */
export function clipsAt(clips: readonly AudioClip[], list: readonly { readonly index: number }[], k: number): AudioClip[] {
  const lo = revisionAt(list, k);
  const hi = k < list.length ? revisionAt(list, k + 1) : Infinity;
  return clips.filter((c) => c.rev >= lo && c.rev < hi);
}

/** Plays position `k`'s clips one after the other; answers when the last ends (on performance.now's clock), or 0 when
 *  none plays. A clip that does not decode is passed over; nothing starts when `stopped` says the play, step or replay
 *  that asked was overtaken while the clips decoded. */
export async function speakAt(list: readonly { readonly index: number }[], k: number, stopped: () => boolean = () => false): Promise<number> {
  const due = clipsAt(useNarration.getState().clips, list, k);
  const b = due.length ? audio() : null;
  if (!b) return 0;
  const durations = await Promise.all(due.map((c) => loads.get(c.asset) ?? Promise.resolve(null)));
  if (stopped()) return 0;
  let offset = 0;
  due.forEach((c, i) => {
    if (durations[i] == null) return;
    b.start(c.asset, offset);
    offset += durations[i]!;
  });
  return offset > 0 ? now() + offset : 0;
}

/** Stops what plays. */
export function silence(): void {
  backend?.stopAll();
}

/** What the replay's clips play from now on as a stream (Export Video adds it to the recording), or null. */
export function narrationStream(): MediaStream | null {
  return useNarration.getState().clips.length ? (audio()?.stream() ?? null) : null;
}

/** Web Audio: one context, each clip decoded once; every clip goes to the speakers and, once asked for, to a stream. */
function webAudio(): AudioBackend | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const AC = g.AudioContext ?? g.webkitAudioContext;
  if (!AC) return null;
  let ctx: AudioContext | null = null;
  let dest: MediaStreamAudioDestinationNode | null = null;
  const buffers = new Map<string, AudioBuffer>();
  const playing = new Set<AudioBufferSourceNode>();
  /** Each clear overtakes the decodings started before it: they are dropped. */
  const decodings = overtaking();
  const context = () => (ctx ??= new AC());
  return {
    async load(key, bytes) {
      const known = buffers.get(key);
      if (known) return known.duration * 1000;
      const kept = decodings.watch();
      try {
        // decodeAudioData takes (and detaches) its buffer: hand it a copy.
        const buf = await context().decodeAudioData(bytes.slice().buffer);
        // A decoding that outlived a clear (the replay ended) keeps nothing: it would never be freed.
        if (kept()) buffers.set(key, buf);
        return buf.duration * 1000;
      } catch {
        return null;
      }
    },
    start(key, delayMs) {
      const buf = buffers.get(key);
      if (!buf) return;
      const c = context();
      void c.resume();
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      if (dest) src.connect(dest);
      src.onended = () => playing.delete(src);
      playing.add(src);
      src.start(c.currentTime + delayMs / 1000);
    },
    stopAll() {
      for (const src of playing) {
        try {
          src.stop();
        } catch {
          // not started yet in some browsers: nothing to stop
        }
      }
      playing.clear();
    },
    stream() {
      const c = context();
      dest ??= c.createMediaStreamDestination();
      return dest.stream;
    },
    clear() {
      this.stopAll();
      decodings.cancel();
      buffers.clear();
    },
  };
}
