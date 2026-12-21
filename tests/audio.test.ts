// Voice notes: the project file's audio index and its SDK (src/project/audio.ts), the replay's pacing around them
// (src/ui/pacing.ts holdForAudio, src/ui/narration.ts), the recorder and its key and button bindings (src/ui/voice.ts),
// and Export Video's sound track. The browser's microphone, MediaRecorder and Web Audio are stand-ins; the store runs
// over an in-process CadRuntime as in tests/ui.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";
import { addAudio, AUDIO_INDEX, audioExt, audioIndexText, audioMimeOf, audioOf, MAX_CLIP_MS, PROJECT_HEADROOM_BYTES, PROJECT_HEADROOM_ENTRIES, removeAudio, wavDurationMs } from "../src/project/audio.js";
import { MAX_ENTRIES, MAX_PART_BYTES, newProject, readProject, writeProject, type Project } from "../src/project/container.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import type { Transport } from "../src/runtime/client.js";
import { UNTITLED, unsaved, useStore } from "../src/ui/store.js";
import { endTool } from "../src/ui/sketch/tools.js";
import { holdForAudio } from "../src/ui/pacing.js";
import { clearReplayAudio, clipsAt, setAudioBackend, setReplayAudio, useNarration, type AudioBackend } from "../src/ui/narration.js";
import { useMcpTutorial } from "../src/ui/mcpTutorial.js";
import { DEFAULT_VOICE, installVoice, MIC_IDLE_MS, MIN_CLIP_MS, parseVoiceSettings, setMicDeps, setVoiceSettings, startVoice, stopVoice, useVoice, voiceAction, type MicDeps } from "../src/ui/voice.js";
import { kernel, solver } from "./support.js";

const enc = (s: string) => new TextEncoder().encode(s);

/** A project with a log of `n` ops' worth of revisions is not needed here: the index is checked against a revision. */
function withClips(...clips: { rev: number; ms: number; byte: number }[]): Project {
  let p = newProject("");
  for (const c of clips) {
    const r = addAudio(p, new Uint8Array([c.byte, 1, 2]), { mime: "audio/webm;codecs=opus", rev: c.rev, durationMs: c.ms, at: `2026-11-18T10:00:0${c.byte}.000Z` });
    if (!r.ok) throw new Error(r.what);
    p = r.project;
  }
  return p;
}

describe("the voice notes in a project file", () => {
  // Value: protects=a clip is an asset named by its hash plus a line in audio.jsonl, read back in play order through the
  // zip, ids count up, an identical recording shares its asset, and removing a clip drops an asset no other clip plays;
  // fails_when=a clip is lost or reordered by Save and Open, or removal leaves an orphan asset or takes a shared one;
  // why_new=voice notes are new; seam=src/project/audio.ts over writeProject/readProject; no_claim=the audio's content.
  it("adds, reads back through the zip and removes clips", () => {
    let p = withClips({ rev: 3, ms: 1500, byte: 2 }, { rev: 0, ms: 800, byte: 1 });
    const r = addAudio(p, new Uint8Array([1, 1, 2]), { mime: "audio/webm", rev: 3, durationMs: 200.4, at: "2026-11-18T10:00:00.000Z" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    p = r.project;
    expect(r.clip).toMatchObject({ id: "v3", rev: 3, durationMs: 200, mime: "audio/webm" });
    const back = readProject(writeProject(p));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const { clips, warnings } = audioOf(back.project, 3);
    expect(warnings).toEqual([]);
    // In play order: by revision, then by when they were recorded.
    expect(clips.map((c) => [c.id, c.rev, c.durationMs])).toEqual([["v2", 0, 800], ["v3", 3, 200], ["v1", 3, 1500]]);
    // The same bytes, one asset; it stays while another clip plays it.
    expect(clips[0]!.asset).toBe(clips[1]!.asset);
    expect(clips[0]!.asset).toMatch(/^assets\/[0-9a-f]{64}\.webm$/);
    const removed = (p: Project, id: string): Project => {
      const r = removeAudio(p, id);
      if (!r.ok) throw new Error(r.what);
      return r.project;
    };
    let q = removed(back.project, "v2");
    expect(q.files.has(clips[0]!.asset)).toBe(true);
    q = removed(q, "v3");
    expect([q.files.has(clips[0]!.asset), audioOf(q).clips.map((c) => c.id)]).toEqual([false, ["v1"]]);
    q = removed(q, "v1");
    expect([q.files.has(AUDIO_INDEX), [...q.files.keys()].filter((k) => k.startsWith("assets/"))]).toEqual([false, []]);
    expect(removed(q, "nope")).toBe(q);
  });

  // Value: protects=addAudio refuses what a replay could not play (not audio, an empty clip, a duration out of range, a
  // negative revision, a taken id); fails_when=a bad clip lands in the index; why_new=voice notes are new; seam=addAudio;
  // no_claim=the CLI's messages (scripts/tests/run.sh).
  it("refuses a clip a replay could not play", () => {
    const p = withClips({ rev: 0, ms: 500, byte: 1 });
    const bytes = new Uint8Array([9]);
    const what = (r: ReturnType<typeof addAudio>) => (r.ok ? "landed" : r.what);
    expect(what(addAudio(p, bytes, { mime: "video/mp4", rev: 0, durationMs: 100 }))).toMatch(/not an audio type/);
    expect(what(addAudio(p, new Uint8Array(), { mime: "audio/ogg", rev: 0, durationMs: 100 }))).toMatch(/empty/);
    expect(what(addAudio(p, bytes, { mime: "audio/ogg", rev: 0, durationMs: 0 }))).toMatch(/at least 1 ms/);
    // A duration that rounds to 0 ms: refused, not written as a note every reader skips.
    expect(what(addAudio(p, bytes, { mime: "audio/ogg", rev: 0, durationMs: 0.4 }))).toMatch(/at least 1 ms/);
    expect(what(addAudio(p, bytes, { mime: "audio/ogg", rev: 0, durationMs: MAX_CLIP_MS + 1 }))).toMatch(/at most 15 minutes/);
    expect(what(addAudio(p, bytes, { mime: "audio/ogg", rev: -1, durationMs: 100 }))).toMatch(/not a log revision/);
    expect(what(addAudio(p, bytes, { mime: "audio/ogg", rev: 0, durationMs: 100, id: "v1" }))).toMatch(/taken/);
    expect([audioExt("audio/mp4"), audioExt("AUDIO/OGG; codecs=opus"), audioExt("text/plain"), audioMimeOf("a.M4A"), audioMimeOf("a.flac"), audioMimeOf("a.txt")]).toEqual(["m4a", "ogg", null, "audio/mp4", "audio/flac", null]);
  });

  // Value: protects=an index from a file is read defensively: a line of the wrong shape, a clip whose asset is missing, a
  // repeated id and a revision past the log are skipped with a warning naming the line, and an index from a newer app
  // plays nothing; fails_when=a hostile line reaches the player or one bad line drops every clip; why_new=voice notes are
  // new; seam=audioOf; no_claim=the zip's own refusals (tests/project.test.ts).
  it("skips what it cannot play in an index from a file, with a warning", () => {
    const p = withClips({ rev: 1, ms: 500, byte: 1 });
    const good = audioOf(p).clips[0]!;
    const lines = [
      JSON.stringify({ kind: "audio", schema: 1 }),
      JSON.stringify(good),
      "{not json",
      JSON.stringify({ ...good, id: "v2", durationMs: -5 }),
      JSON.stringify({ ...good, id: "v3", asset: "assets/../../x.webm" }),
      JSON.stringify({ ...good, id: "v4", asset: `assets/${"a".repeat(64)}.webm` }),
      JSON.stringify({ ...good }),
      JSON.stringify({ ...good, id: "v5", rev: 9 }),
      JSON.stringify({ ...good, id: "v6", mime: "text/html" }),
    ];
    const files = new Map(p.files);
    files.set(AUDIO_INDEX, enc(lines.join("\n")));
    const r = audioOf({ ...p, files }, 5);
    expect(r.clips.map((c) => c.id)).toEqual(["v1"]);
    expect(r.warnings.slice(0, -1).map((w) => /line (\d+)/.exec(w)![1])).toEqual(["3", "4", "5", "6", "7", "9"]);
    expect(r.warnings.at(-1)).toMatch(/clip v5 is at revision 9, past the log's 5/);
    files.set(AUDIO_INDEX, enc(`${JSON.stringify({ kind: "audio", schema: 2 })}\n${JSON.stringify(good)}\n`));
    expect(audioOf({ ...p, files })).toMatchObject({ clips: [], warnings: [expect.stringMatching(/newer than this app's 1/)] });
    files.set(AUDIO_INDEX, enc("garbage"));
    expect(audioOf({ ...p, files }).clips).toEqual([]);
    expect(audioIndexText([]).trim()).toBe('{"kind":"audio","schema":1}');
  });

  // Value: protects=adding or deleting a note never erases notes this app cannot read: an index from a newer app or with
  // an unknown header is refused (CLI: E_AUDIO), and lines it skips are written back as they were, their ids and assets
  // kept; fails_when=a rewrite builds the index from the readable clips alone (a newer app's notes vanish on the next
  // note); why_new=/ship review pass 1 (testing + targeted readers, QA captures 002/003); seam=none; no_claim=what a
  // newer app does with the lines.
  it("keeps notes it cannot read when a note is added or deleted", () => {
    const p = withClips({ rev: 1, ms: 500, byte: 1 });
    const good = audioOf(p).clips[0]!;
    const odd = JSON.stringify({ ...good, id: "v7", mime: "audio/x-future" });
    const files = new Map(p.files);
    files.set(AUDIO_INDEX, enc(`${JSON.stringify({ kind: "audio", schema: 1 })}\n${JSON.stringify(good)}\n${odd}\n`));
    const added = addAudio({ ...p, files }, new Uint8Array([9]), { mime: "audio/ogg", rev: 2, durationMs: 100 });
    if (!added.ok) throw new Error(added.what);
    expect(added.clip.id).toBe("v8"); // past the unreadable line's v7 too
    const text = () => new TextDecoder().decode(q.files.get(AUDIO_INDEX)!);
    let q = added.project;
    expect(text()).toContain(odd);
    // Deleting the readable notes keeps the unreadable line, and the asset it names.
    for (const id of ["v1", "v8"]) {
      const r = removeAudio(q, id);
      if (!r.ok) throw new Error(r.what);
      q = r.project;
    }
    expect([text().trim().split("\n").length, q.files.has(good.asset)]).toEqual([2, true]);
    // An index this app cannot rewrite: nothing is added or deleted.
    for (const header of [JSON.stringify({ kind: "audio", schema: 2 }), "garbage"]) {
      files.set(AUDIO_INDEX, enc(`${header}\n${JSON.stringify(good)}\n`));
      const r = addAudio({ ...p, files }, new Uint8Array([9]), { mime: "audio/ogg", rev: 0, durationMs: 100 });
      expect(r.ok ? "added" : r.what).toMatch(/its notes would be lost/);
      const d = removeAudio({ ...p, files }, "v1");
      expect(d.ok ? "deleted" : d.what).toMatch(/its notes would be lost/);
    }
  });

  // Value: protects=a note that would make the design's file larger, or hold more parts, than Open accepts (less the
  // headroom for the log and session tracks) is refused, so a saved design always opens again; fails_when=addAudio
  // checks no bound (a 280 MiB project is written and then refused whole by readProject, log included);
  // why_new=/ship review pass 1 (red team); seam=none; no_claim=the zip's compression (the bound counts parts as they
  // expand).
  it("refuses a note that would make the design too large to open", () => {
    const p = withClips({ rev: 0, ms: 500, byte: 1 });
    // Stand-ins that only say how large they are: no real 250 MiB buffer in a test.
    const big = new Map(p.files);
    big.set("assets/big.bin", { length: MAX_PART_BYTES - PROJECT_HEADROOM_BYTES - 10 } as unknown as Uint8Array);
    const r = addAudio({ ...p, files: big }, new Uint8Array(64), { mime: "audio/ogg", rev: 0, durationMs: 100 });
    expect(r.ok ? "added" : r.what).toMatch(/more than the 240 MiB a design may hold and still open/);
    const many = new Map(p.files);
    for (let i = many.size + 2; i < MAX_ENTRIES - PROJECT_HEADROOM_ENTRIES; i++) many.set(`other/${i}`, new Uint8Array());
    const m = addAudio({ ...p, files: many }, new Uint8Array([5]), { mime: "audio/ogg", rev: 0, durationMs: 100 });
    expect(m.ok ? "added" : m.what).toMatch(/parts, more than the 9900/);
    // Just under both bounds it lands.
    many.delete("other/9000");
    expect(addAudio({ ...p, files: many }, new Uint8Array([5]), { mime: "audio/ogg", rev: 0, durationMs: 100 }).ok).toBe(true);
    // Value (extension): protects=the manifest counts too (writeProject writes its unknown keys back); fails_when=the
    // check sums the log and files only, so a large manifest passes and Save writes a file Open refuses; why_new=/ship
    // outside-voice review; seam=none; no_claim=compression.
    const near = new Map(p.files);
    near.set("assets/big.bin", { length: MAX_PART_BYTES - PROJECT_HEADROOM_BYTES - 2 ** 20 } as unknown as Uint8Array);
    expect(addAudio({ ...p, files: near }, new Uint8Array(64), { mime: "audio/ogg", rev: 0, durationMs: 100 }).ok).toBe(true);
    const r2 = addAudio({ ...p, manifest: { ...p.manifest, extra: "x".repeat(2 ** 20) }, files: near }, new Uint8Array(64), { mime: "audio/ogg", rev: 0, durationMs: 100 });
    expect(r2.ok ? "added" : r2.what).toMatch(/a design may hold and still open/);
  });

  // Value: protects=a note's id is chosen without spreading every id into one call (an index of any length), counts past
  // ids in lines this app could not read and past ids that do not count up, and deleting a note also deletes a second line
  // with its id; fails_when=Math.max(...ids) overflows the stack on a large index, a new note repeats a taken id, or a
  // deleted note comes back from its duplicate line; why_new=/ship adversarial reviews (Claude and Codex); seam=none;
  // no_claim=what a newer app writes.
  it("picks a free id for any index, and deletes every line of a note", () => {
    const p = withClips({ rev: 0, ms: 500, byte: 1 });
    const good = audioOf(p).clips[0]!;
    const lines = [JSON.stringify({ kind: "audio", schema: 1 }), JSON.stringify(good)];
    for (let i = 0; i < 200_000; i++) lines.push(JSON.stringify({ id: `x${i}`, rev: "bad" }));
    lines.push(JSON.stringify({ id: "v999999999999999999", rev: "bad" }), JSON.stringify({ id: "v2", rev: "bad" }));
    const files = new Map(p.files);
    files.set(AUDIO_INDEX, enc(lines.join("\n")));
    const r = addAudio({ ...p, files }, new Uint8Array([9]), { mime: "audio/ogg", rev: 0, durationMs: 100 });
    expect(r.ok ? r.clip.id : r.what).toBe("v3");
    // A duplicate of v1 later in the index: deleting v1 deletes both lines.
    files.set(AUDIO_INDEX, enc([lines[0], lines[1], JSON.stringify({ ...good, rev: 3 })].join("\n")));
    const d = removeAudio({ ...p, files }, "v1");
    expect(d.ok ? audioOf(d.project).clips : d.what).toEqual([]);
  });

  // Value: protects=the CLI reads a WAV's duration from its header (data length over byte rate) and nothing else as WAV;
  // fails_when=the header walk misreads a chunk and a note plays for the wrong time; why_new=voice notes are new;
  // seam=wavDurationMs; no_claim=compressed formats (their duration is given by --duration).
  it("reads a WAV's duration from its header", () => {
    const wav = (rate: number, frames: number) => {
      const data = frames * 2;
      const b = new Uint8Array(44 + data);
      const v = new DataView(b.buffer);
      b.set(enc("RIFF"), 0), v.setUint32(4, 36 + data, true), b.set(enc("WAVE"), 8);
      b.set(enc("fmt "), 12), v.setUint32(16, 16, true), v.setUint16(20, 1, true), v.setUint16(22, 1, true), v.setUint32(24, rate, true), v.setUint32(28, rate * 2, true), v.setUint16(32, 2, true), v.setUint16(34, 16, true);
      b.set(enc("data"), 36), v.setUint32(40, data, true);
      return b;
    };
    expect(wavDurationMs(wav(8000, 12000))).toBe(1500);
    expect(wavDurationMs(wav(44100, 441))).toBe(10);
    expect(wavDurationMs(enc("OggS not a wav"))).toBeNull();
    // Value (extension): protects=a WAV whose fmt chunk is cut short reads as no duration (the CLI then asks for
    // --duration) instead of throwing; fails_when=the header walk reads the byte rate past the end of the bytes;
    // why_new=/ship final review (testing specialist, reproduced); seam=none; no_claim=none beyond protects.
    expect(wavDurationMs(wav(8000, 12000).subarray(0, 28))).toBeNull();
  });
});

describe("pacing a replay around its voice notes", () => {
  // Value: protects=a step lasts at least as long as its notes: the wait stretches to the audio's end and says how much it
  // added (recorded time moves later steps by that much), and a longer paced wait is kept; fails_when=a fast or sped-up
  // replay cuts a note off, or the hold counts twice; why_new=voice notes are new; seam=holdForAudio; no_claim=frame timing.
  it("holds the next step until the notes end", () => {
    expect(holdForAudio(0, 1000, 0)).toEqual({ wait: 0, added: 0 });
    expect(holdForAudio(0, 1000, 1800)).toEqual({ wait: 800, added: 800 });
    expect(holdForAudio(300, 1000, 1200)).toEqual({ wait: 300, added: 0 });
    expect(holdForAudio(100, 1000, 1500)).toEqual({ wait: 500, added: 400 });
    expect(holdForAudio(-50, 1000, 900)).toEqual({ wait: 0, added: 0 });
  });

  // Value: protects=each clip plays at the replay position that shows the revision it was recorded at, and with only the
  // final path shown, a clip recorded during a left-out entry plays with the step before it, and one past the last entry
  // at the end; fails_when=a clip plays a step late, twice, or never on the path; why_new=voice notes are new;
  // seam=clipsAt; no_claim=the audio itself.
  it("puts each clip at the position showing its revision, on either history", () => {
    const clips = audioOf(withClips({ rev: 0, ms: 1, byte: 1 }, { rev: 2, ms: 1, byte: 2 }, { rev: 3, ms: 1, byte: 3 }, { rev: 5, ms: 1, byte: 4 }, { rev: 6, ms: 1, byte: 5 })).clips;
    const at = (list: { index: number }[], k: number) => clipsAt(clips, list, k).map((c) => c.rev);
    const everything = [0, 1, 2, 3, 4, 5].map((index) => ({ index }));
    expect([0, 1, 2, 3, 4, 5, 6].map((k) => at(everything, k))).toEqual([[0], [], [2], [3], [], [5], [6]]);
    // The path skips entries 2 and 3 (an undone step and its undo): their notes play after entry 1.
    const path = [0, 1, 4, 5].map((index) => ({ index }));
    expect([0, 1, 2, 3, 4].map((k) => at(path, k))).toEqual([[0], [], [2, 3], [5], [6]]);
  });
});

/** The worker transport in-process (tests/ui.test.ts). */
function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null, doc: UNTITLED });
  await useStore.getState().connect(inProcess(rt));
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<void> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
}

/** A plate in three steps: revision 3. */
async function plate(): Promise<void> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the plate");
  await mutated({ op: "sketch.finish", params: {} }, "done");
}

/** A microphone that records `bytes`, on a clock the test moves. */
function fakeMic(clock: { now: number }, bytes = new Uint8Array([7, 7, 7])): MicDeps & { opened: number; closed: number } {
  const d = {
    opened: 0,
    /** How many times the microphone's track was stopped (the browser's recording indicator goes off). */
    closed: 0,
    open: async () => (d.opened++, { getTracks: () => [{ stop: () => void d.closed++ }] } as unknown as MediaStream),
    makeRecorder: () => {
      const r = {
        mimeType: "audio/webm;codecs=opus",
        ondataavailable: null as ((e: { data: Blob }) => void) | null,
        onstop: null as (() => void) | null,
        start: () => undefined,
        stop: () => (r.ondataavailable?.({ data: new Blob([bytes as BlobPart]) }), r.onstop?.()),
      };
      return r;
    },
    supported: (t: string) => t === "audio/webm;codecs=opus",
    now: () => clock.now,
  };
  return d;
}

afterEach(() => {
  setMicDeps(null);
  setAudioBackend(null);
  useVoice.setState({ recording: null, capturing: null, settings: DEFAULT_VOICE });
});

describe("recording voice notes", () => {
  // Value: protects=a note records at the design's revision, lands in the open design's project with the duration
  // measured, makes the design unsaved, survives Save and Open, and a tap shorter than MIN_CLIP_MS is dropped; the
  // microphone is opened once for several notes; fails_when=a note is lost by Save, lands at the wrong revision, or does
  // not count as a change to save; why_new=voice notes are new; seam=src/ui/voice.ts with a stand-in microphone, file.ts
  // with a stand-in FileIO; no_claim=the browser's permission prompt.
  it("records a note at the design's revision and saves it with the design", async () => {
    const clock = { now: 1000 };
    const mic = fakeMic(clock);
    setMicDeps(mic);
    await plate();
    expect(await startVoice("key", "hold")).toBe(true);
    expect(useVoice.getState().recording).toMatchObject({ rev: 3, by: "key" });
    clock.now += 2500;
    await stopVoice();
    let notes = audioOf(useStore.getState().doc.project).clips;
    expect(notes.map((n) => [n.rev, n.durationMs, n.mime])).toEqual([[3, 2500, "audio/webm;codecs=opus"]]);
    expect(unsaved(useStore.getState())).toBe(true);
    // A tap: dropped, and said so.
    await startVoice("key", "hold");
    clock.now += MIN_CLIP_MS - 1;
    await stopVoice();
    expect([audioOf(useStore.getState().doc.project).clips.length, useStore.getState().status?.text]).toEqual([1, expect.stringMatching(/dropped: shorter/)]);
    expect(mic.opened).toBe(1);
    // Save, then a fresh app opens the file: the note is there.
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => null, save: async (name, bytes) => ((disk = bytes), { name, handle: null }), confirm: () => true });
    expect(await saveDesign()).toBe(true);
    expect(unsaved(useStore.getState())).toBe(false);
    await connected();
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
    notes = audioOf(useStore.getState().doc.project).clips;
    expect(notes.map((n) => [n.id, n.rev, n.durationMs])).toEqual([["v1", 3, 2500]]);
    expect(unsaved(useStore.getState())).toBe(false);
    setFileIO(null);
  });

  // Value: protects=during a replay of the open design a note belongs to the revision shown (narrating a finished design)
  // and the replay plays it at once; a watched recording is another design and takes no note, but plays the notes its
  // own file holds (not the open design's); fails_when=a narration lands at the design's last revision, a note is added
  // to the open design while another file is watched, or Watch Recording stops handing startReplay the file's project
  // and a watched tutorial plays silent; why_new=voice notes are new; seam=startVoice and watchRecording over
  // src/ui/replay.ts; no_claim=the bar's rendering.
  it("narrates a replay of the open design at the step shown, and not a watched one", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    setAudioBackend({ load: async () => 100, start: () => undefined, stopAll: () => undefined, stream: () => null });
    await plate();
    const { seek, startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(await startReplay()).toBe(true);
    await seek(1);
    await startVoice();
    clock.now += 1000;
    await stopVoice();
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.rev)).toEqual([1]);
    expect(useNarration.getState().clips.map((c) => c.rev)).toEqual([1]);
    await stopReplay();
    const { setFileIO, watchRecording } = await import("../src/ui/file.js");
    // The watched file holds one note of its own, at revision 0 (its log is empty).
    const other = addAudio(newProject(`{"kind":"header","schema":1,"saved":"2026-01-01T00:00:00.000Z"}\n`), new Uint8Array([5, 5]), { mime: "audio/ogg", rev: 0, durationMs: 700 });
    if (!other.ok) throw new Error(other.what);
    setFileIO({ pick: async () => ({ name: "other.nuocad", bytes: writeProject(other.project) }), save: async () => null, confirm: () => true });
    expect(await watchRecording()).toBe(true);
    expect(useNarration.getState().clips.map((c) => [c.rev, c.durationMs, c.mime])).toEqual([[0, 700, "audio/ogg"]]);
    expect(useStore.getState().status?.text).toMatch(/Replaying other\.nuocad: 0 entries, 1 voice note;/);
    expect(await startVoice()).toBe(false);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringMatching(/watched recording \(other\.nuocad\) is another design/) });
    await stopReplay();
    setFileIO(null);
  });

  // Value: protects=the bindings: a held key or button records while down and stops on its release (only a recording it
  // started), a toggle starts and stops on presses, an unbound input is not taken, and stored settings of the wrong
  // shape fall back to the defaults; the window listener ignores a key typed into a field and Ctrl+V, swallows the bound
  // key's repeats, and a blur ends a held note; fails_when=typing V in a field records, a toggle's release stops it,
  // a hold release stops a toggled note, or a held note runs on after the window loses focus; why_new=voice notes are new;
  // seam=voiceAction and installVoice with stand-in window listeners; no_claim=the browser's side-button navigation.
  // Value: protects=removing the app (installVoice's cleanup, which mountNuoCAD's unmount runs) stops a note whose
  // microphone is still opening: it never records, nothing is shown as recording, and the microphone it opened is
  // closed; fails_when=the cleanup only releases the microphone kept open, so the pending start records after the app
  // is gone; why_new=review finding (Codex structured review): unmount is new; seam=MicDeps and stand-in window listeners;
  // no_claim=the browser's permission prompt.
  it("records nothing after the app is removed while the microphone opens", async () => {
    const clock = { now: 0 };
    const mic = fakeMic(clock);
    let grant: (s: MediaStream) => void = () => undefined;
    const open = mic.open;
    mic.open = () => new Promise<MediaStream>((resolve) => (grant = resolve));
    setMicDeps(mic);
    await plate();
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown };
    const saved = [g.addEventListener, g.removeEventListener];
    g.addEventListener = () => undefined;
    g.removeEventListener = () => undefined;
    let cleanup: () => void;
    try {
      cleanup = installVoice();
    } finally {
      [g.addEventListener, g.removeEventListener] = saved;
    }
    const started = startVoice("button", "toggle");
    expect(useVoice.getState().recording).not.toBeNull();
    const removeEvent = g.removeEventListener;
    g.removeEventListener = () => undefined;
    try {
      cleanup();
    } finally {
      g.removeEventListener = removeEvent;
    }
    grant(await open());
    expect(await started).toBe(false);
    expect(useVoice.getState().recording).toBeNull();
    expect(mic.closed).toBe(1);
  });

  // Value: protects=removing the app while a note records stops the note and adds it to the design, which the store
  // keeps for the next mount, without a "design closed" message; fails_when=the cleanup drops the note under way (as
  // dropVoice does when a design is replaced); why_new=fix-check of the unmount cleanup (review decision D5); seam=MicDeps
  // and stand-in window listeners; no_claim=a real MediaRecorder's flush timing.
  it("keeps a note that records when the app is removed", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown };
    const saved = [g.addEventListener, g.removeEventListener];
    g.addEventListener = () => undefined;
    g.removeEventListener = () => undefined;
    try {
      const cleanup = installVoice();
      expect(await startVoice("button", "toggle")).toBe(true);
      clock.now += 1500;
      cleanup();
    } finally {
      [g.addEventListener, g.removeEventListener] = saved;
    }
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1500]));
    expect(useVoice.getState().recording).toBeNull();
    expect(useStore.getState().status?.text ?? "").not.toMatch(/was closed/);
  });

  it("records while a bound key or button is held, or between presses", async () => {
    const hold = DEFAULT_VOICE;
    const toggle = { key: { code: "Backquote", mode: "toggle" as const }, mouse: { button: 3, mode: "toggle" as const } };
    const rec = (by: "key" | "mouse" | "button", mode: "hold" | "toggle") => ({ since: 0, rev: 0, by, mode });
    expect(voiceAction(hold, { kind: "key", code: "KeyV", down: true }, null)).toBe("start");
    expect(voiceAction(hold, { kind: "key", code: "KeyV", down: false }, rec("key", "hold"))).toBe("stop");
    expect(voiceAction(hold, { kind: "key", code: "KeyV", down: false }, rec("button", "toggle"))).toBe("swallow");
    expect(voiceAction(hold, { kind: "key", code: "KeyB", down: true }, null)).toBeNull();
    expect(voiceAction(hold, { kind: "mouse", button: 4, down: true }, null)).toBe("start");
    expect(voiceAction(hold, { kind: "mouse", button: 4, down: false }, rec("key", "hold"))).toBe("swallow");
    expect(voiceAction(hold, { kind: "mouse", button: 0, down: true }, null)).toBeNull();
    expect(voiceAction(toggle, { kind: "key", code: "Backquote", down: true }, null)).toBe("start");
    expect(voiceAction(toggle, { kind: "key", code: "Backquote", down: false }, rec("key", "toggle"))).toBe("swallow");
    expect(voiceAction(toggle, { kind: "mouse", button: 3, down: true }, rec("key", "toggle"))).toBe("stop");
    expect(parseVoiceSettings(null)).toEqual(DEFAULT_VOICE);
    expect(parseVoiceSettings("{bad")).toEqual(DEFAULT_VOICE);
    expect(parseVoiceSettings('{"key":{"code":null,"mode":"toggle"},"mouse":{"button":0,"mode":"sing"}}')).toEqual({ key: { code: null, mode: "toggle" }, mouse: { button: 4, mode: "hold" } });

    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
    g.removeEventListener = () => undefined;
    try {
      installVoice();
    } finally {
      [g.addEventListener, g.removeEventListener] = saved;
    }
    let stopped = 0;
    const key = (type: "keydown" | "keyup", over: Record<string, unknown> = {}) =>
      handlers.get(`${type}:capture`)!({ code: "KeyV", key: "v", repeat: false, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: "DIV" }, preventDefault: () => undefined, stopPropagation: () => stopped++, ...over });
    key("keydown", { target: { tagName: "INPUT" } });
    key("keydown", { ctrlKey: true });
    expect([useVoice.getState().recording, stopped]).toEqual([null, 0]);
    key("keydown");
    expect(useVoice.getState().recording).toMatchObject({ by: "key", mode: "hold", rev: 3 });
    key("keydown", { repeat: true });
    expect(stopped).toBe(2); // the press and its repeat go no further (the app's V key, the browser)
    await vi.waitFor(() => expect(useStore.getState().status?.text).toMatch(/Recording a voice note/));
    clock.now += 1200;
    key("keyup");
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1200]));
    // A held note ends when the window loses focus.
    key("keydown");
    await vi.waitFor(() => expect(useStore.getState().status?.text).toMatch(/Recording a voice note/));
    clock.now += 800;
    handlers.get("blur")!({});
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1200, 800]));
    expect(useVoice.getState().recording).toBeNull();
    // Behind the in-app MCP Tutorial window (a modal like Preferences) the voice key is not a note: this listener runs
    // before the window's own, so only its modal check (modals.ts anyModalOpen) keeps V from recording there.
    useMcpTutorial.setState({ open: true });
    try {
      key("keydown");
      expect(useVoice.getState().recording).toBeNull();
    } finally {
      useMcpTutorial.setState({ open: false });
    }
    // Value (extension): protects=a held note ends when Cmd goes down (macOS sends no keyup for a key released while Cmd
    // is held), and a release with a modifier held still ends it; fails_when=the handler drops every event with a
    // modifier, so the note runs on for up to 15 minutes; why_new=/ship review pass 1 (red team); seam=none;
    // no_claim=the browser's own key events.
    key("keydown");
    await vi.waitFor(() => expect(useStore.getState().status?.text).toMatch(/Recording a voice note/));
    clock.now += 500;
    key("keydown", { key: "Meta", code: "MetaLeft", metaKey: true });
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.length).toBe(3));
    key("keydown");
    await vi.waitFor(() => expect(useStore.getState().status?.text).toMatch(/Recording a voice note/));
    clock.now += 600;
    key("keyup", { ctrlKey: true });
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1200, 800, 500, 600]));
    // Value (extension): protects=the bound mouse button (forward, hold) records from its own press to its own release
    // with the left button pressed and released in between, the left button reaches the app, and the bound button's
    // pointer events stay away from the viewport without being cancelled (that would cancel its mouse events);
    // fails_when=the binding listens to pointerdown/pointerup, which a chord fires only for the first button down and
    // the last one up, so the note runs on; why_new=/ship final review (red team); seam=none; no_claim=each browser's
    // side-button navigation.
    let mStopped = 0, mPrevented = 0;
    const mouse = (type: string, button: number) =>
      handlers.get(`${type}:capture`)!({ button, pointerType: "mouse", preventDefault: () => mPrevented++, stopPropagation: () => mStopped++ });
    mouse("pointerdown", 4);
    expect([mStopped, mPrevented]).toEqual([1, 0]);
    mouse("pointerup", 4);
    expect(mStopped).toBe(2);
    // A chord the left button began ends with the bound button's pointerup: that one is the viewport's (its drag ends).
    mouse("pointerdown", 0);
    mouse("pointerup", 4);
    expect([mStopped, mPrevented]).toEqual([2, 0]);
    mouse("mousedown", 4);
    await vi.waitFor(() => expect(useVoice.getState().recording).toMatchObject({ by: "mouse", mode: "hold" }));
    const before = mStopped;
    mouse("mousedown", 0);
    clock.now += 700;
    mouse("mouseup", 4);
    mouse("mouseup", 0);
    expect(mStopped).toBe(before + 1); // only the bound button's release is kept from the app
    await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1200, 800, 500, 600, 700]));
    // Behind a modal window (here the in-app MCP Tutorial) the bound button starts no note, as the voice key does not;
    // its press stays away from the page all the same, so a side button does not go Back behind the window.
    useMcpTutorial.setState({ open: true });
    try {
      const prevented = mPrevented;
      mouse("mousedown", 4);
      expect(useVoice.getState().recording).toBeNull();
      expect(mPrevented).toBe(prevented + 1);
      mouse("mouseup", 4);
      // Any other button passes through untouched: the window's own clicks keep working.
      const afterBound = mPrevented;
      mouse("mousedown", 0);
      mouse("mouseup", 0);
      expect(mPrevented).toBe(afterBound);
    } finally {
      useMcpTutorial.setState({ open: false });
    }
    // A note running when a modal window opens still ends there: a held one by its release, a toggled one by the next
    // press, which the modal check must let through, or the microphone stays on for up to 15 minutes.
    mouse("mousedown", 4);
    await vi.waitFor(() => expect(useVoice.getState().recording).toMatchObject({ by: "mouse", mode: "hold" }));
    useMcpTutorial.setState({ open: true });
    try {
      clock.now += 300;
      mouse("mouseup", 4);
      await vi.waitFor(() => expect(useVoice.getState().recording).toBeNull());
    } finally {
      useMcpTutorial.setState({ open: false });
    }
    setVoiceSettings({ ...DEFAULT_VOICE, mouse: { button: 4, mode: "toggle" } });
    try {
      mouse("mousedown", 4);
      mouse("mouseup", 4);
      await vi.waitFor(() => expect(useVoice.getState().recording).toMatchObject({ by: "mouse", mode: "toggle" }));
      useMcpTutorial.setState({ open: true });
      clock.now += 400;
      mouse("mousedown", 4);
      mouse("mouseup", 4);
      await vi.waitFor(() => expect(useVoice.getState().recording).toBeNull());
      await vi.waitFor(() => expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1200, 800, 500, 600, 700, 300, 400]));
    } finally {
      useMcpTutorial.setState({ open: false });
      setVoiceSettings(DEFAULT_VOICE);
    }
  });

  // Value: protects=a note added after the design was built: replaying the open design, the slider moved to a step and
  // Add note pressed while the replay plays, the play pauses and the note belongs to the step shown; it is saved with
  // the design (also while the replay still runs) and a later replay plays it there; fails_when=the note lands at the
  // design's last revision, the play runs on past the step while the person speaks, or Save during a replay loses it;
  // why_new=the owner asked for tutorials narrated after the construction was finished; seam=none; no_claim=the replay
  // bar's rendering (StepNotes).
  it("adds a note to a step of a finished design from the replay", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    setAudioBackend({ load: async () => 50, start: () => undefined, stopAll: () => undefined, stream: () => null });
    await plate();
    const { play, seek, setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    const { recordForStep } = await import("../src/ui/voice.js");
    const { openFile, saveDesign, setFileIO } = await import("../src/ui/file.js");
    let disk: Uint8Array | null = null;
    setFileIO({ pick: async () => null, save: async (name, bytes) => ((disk = bytes), { name, handle: null }), confirm: () => true });
    expect(await startReplay()).toBe(true);
    await seek(1);
    // gstack-timing-ok: an even pace slow enough that the play is still waiting at step 1 when the note starts.
    setPace({ mode: "even", intervalMs: 5000, grow: false });
    const playing = play();
    expect(useStore.getState().replay!.playing).toBe(true);
    expect(await recordForStep()).toBe(true);
    await playing;
    expect([useStore.getState().replay!.playing, useStore.getState().replay!.at, useVoice.getState().recording?.rev]).toEqual([false, 1, 1]);
    clock.now += 3000;
    await stopVoice();
    expect(await saveDesign()).toBe(true); // while the replay still runs
    await stopReplay();
    await connected();
    expect(await openFile({ name: "plate.nuocad", bytes: disk! })).toBe(true);
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => [c.rev, c.durationMs])).toEqual([[1, 3000]]);
    expect(await startReplay()).toBe(true);
    expect(useNarration.getState().clips.map((c) => c.rev)).toEqual([1]);
    await stopReplay();
    setPace({ mode: "recorded", intervalMs: 1000, grow: true });
    setFileIO(null);
  });

  // Value: protects=a note being recorded is an unsaved change: New Design ends it, adds it to the design it was
  // recorded on, and asks before dropping that design, so declining keeps the note; it never lands in the design that
  // replaced it; fails_when=New drops a recording note unasked (it was not counted as unsaved), or the take runs on and
  // lands in the next design; why_new=/ship final review (Codex, the adversarial reader and the red team agreed);
  // seam=none; no_claim=the browser's MediaRecorder stopping, the beforeunload prompt.
  it("counts a note under way as unsaved: New Design ends it and asks first", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    const { newDesign, setFileIO } = await import("../src/ui/file.js");
    const { voiceBusy } = await import("../src/ui/voice.js");
    const asked: string[] = [];
    let agree = false;
    setFileIO({ pick: async () => null, save: async () => null, confirm: (q) => (asked.push(q), agree) });
    expect(voiceBusy()).toBe(false);
    expect(await startVoice("button", "toggle")).toBe(true);
    expect(voiceBusy()).toBe(true);
    clock.now += 2000;
    expect(await newDesign()).toBe(false);
    expect([asked.length, voiceBusy(), useVoice.getState().recording]).toEqual([1, false, null]);
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => [c.rev, c.durationMs])).toEqual([[3, 2000]]);
    agree = true;
    expect(await newDesign()).toBe(true);
    expect(useStore.getState().doc.project).toBeNull();
    await stopVoice(); // nothing under way: no note lands anywhere
    expect(useStore.getState().doc.project).toBeNull();
    // Value (extension): protects=a note stopped just before the design is replaced, still being read when it is, lands
    // nowhere; fails_when=land() adds it to whichever design is open once its bytes are read; why_new=/ship adversarial
    // reviews (Claude and Codex); seam=none (dropVoice is what New and Open call); no_claim=MediaRecorder timing.
    const { dropVoice } = await import("../src/ui/voice.js");
    expect(await startVoice("button", "toggle")).toBe(true);
    clock.now += 1000;
    const landing = stopVoice();
    dropVoice();
    await landing;
    expect([useStore.getState().doc.project, useStore.getState().status?.text]).toEqual([null, "Voice note dropped: the design it was recorded on was closed"]);
    setFileIO(null);
  });

  // Value: protects=an Open the runtime refuses leaves the design open with the note Open ended in it; fails_when=Open
  // drops the note before it knows the file opens; why_new=/ship adversarial reviews; seam=openFile; no_claim=the file
  // picker.
  it("keeps the note it ended when Open refuses the file", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    const { openFile, setFileIO } = await import("../src/ui/file.js");
    // A stand-in with no `read`: the file is read in-process, not in the browser's worker.
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    expect(await startVoice("button", "toggle")).toBe(true);
    clock.now += 900;
    expect(await openFile({ name: "bad.jsonl", bytes: enc('{"kind":"header","schema":99}\n') })).toBe(false);
    expect(useVoice.getState().recording).toBeNull();
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([900]);
    // Value (extension): protects=a note that lands while Open reads the file (a held note ended by the picker taking
    // focus) makes Open ask, and declining keeps it; fails_when=Open rechecks only the log's revision and replaces the
    // design with the note in it unasked, after its status line said it was saved with the design; why_new=/ship final
    // review (Codex, the adversarial reader); seam=FileIO.read; no_claim=the browser's worker.
    const asked: string[] = [];
    const { readDesignFile } = await import("../src/project/container.js");
    setFileIO({
      pick: async () => null,
      save: async () => null,
      confirm: (q) => (asked.push(q), false),
      read: async (bytes) => {
        await startVoice("key", "hold");
        clock.now += 700;
        await stopVoice();
        return readDesignFile(bytes);
      },
    });
    expect(await openFile({ name: "plate.jsonl", bytes: enc(useStore.getState().doc.project?.log ?? "") })).toBe(false);
    expect(asked.length).toBe(1);
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([900, 700]);
    setFileIO(null);
  });

  // Value: protects=no note starts while Export Video records (a note would pause the replay and the export would be
  // thrown away); a recorder that cannot start leaves nothing recording and the next note works; a microphone kept open
  // since the last note that has gone dead is opened again; fails_when=the record key cancels an export, a failed
  // start leaves the app showing a recording for 15 minutes, or every note within a minute of an unplug fails;
  // why_new=/ship final review (red team, adversarial reader, Codex); seam=MicDeps; no_claim=the browser's MediaRecorder
  // errors themselves.
  it("refuses a note during an export, and recovers from a recorder or microphone that fails", async () => {
    const clock = { now: 0 };
    const mic = fakeMic(clock);
    setMicDeps(mic);
    await plate();
    const { useExporting } = await import("../src/ui/exporting.js");
    useExporting.setState(true, true);
    expect(await startVoice("key", "hold")).toBe(false);
    expect([useVoice.getState().recording, useStore.getState().status?.text]).toEqual([null, "Voice note: a video is being exported (End Replay cancels it)"]);
    useExporting.setState(false, true);
    // The recorder refuses to start.
    const made = mic.makeRecorder;
    mic.makeRecorder = (s, m) => Object.assign(made(s, m), { start: () => { throw new Error("NotSupportedError: no live track"); } });
    expect(await startVoice("button", "toggle")).toBe(false);
    expect([useVoice.getState().recording, useStore.getState().status?.text]).toEqual([null, "Voice note: NotSupportedError: no live track"]);
    mic.makeRecorder = made;
    // A kept microphone that went dead is opened again.
    const openedBefore = mic.opened;
    expect(await startVoice("button", "toggle")).toBe(true);
    clock.now += 1000;
    await stopVoice();
    expect(mic.opened).toBe(openedBefore + 1);
    const open = mic.open;
    let dead: { active: boolean } | null = null;
    mic.open = async () => {
      const st = (await open()) as unknown as { active: boolean };
      st.active = true;
      return (dead = st) as unknown as MediaStream;
    };
    setMicDeps(mic);
    expect(await startVoice("button", "toggle")).toBe(true);
    clock.now += 1000;
    await stopVoice();
    const opened = mic.opened;
    dead!.active = false;
    expect(await startVoice("button", "toggle")).toBe(true);
    expect(mic.opened).toBe(opened + 1);
    clock.now += 1000;
    await stopVoice();
    expect(audioOf(useStore.getState().doc.project).clips.length).toBe(3);
    // Value (extension): protects=a recorder that stopped by itself (its microphone went away mid-note) still has its
    // note added when the note is stopped, so New Design and Open, which wait for notes under way, go on; fails_when=the
    // stop handler is attached only by stopVoice, after the recorder's own stop event, so the note never lands and
    // New and Open wait forever; why_new=/ship fix-check of the review fixes; seam=MicDeps; no_claim=which browsers stop
    // a recorder when its track ends.
    mic.makeRecorder = (st, m) => {
      const r = made(st, m) as ReturnType<typeof made> & { state: string };
      r.state = "recording";
      r.stop = () => undefined; // an inactive recorder ignores stop()
      queueMicrotask(() => (r.ondataavailable?.({ data: new Blob([new Uint8Array([9, 9])]) }), (r.state = "inactive"), r.onstop?.()));
      return r;
    };
    expect(await startVoice("button", "toggle")).toBe(true);
    await Promise.resolve();
    clock.now += 1000;
    const { voiceBusy } = await import("../src/ui/voice.js");
    await stopVoice();
    expect([voiceBusy(), audioOf(useStore.getState().doc.project).clips.length]).toEqual([false, 4]);
    mic.makeRecorder = made;
  });

  // Value: protects=a start overtaken while the microphone opens (the design was replaced, and a new note started) gives
  // up and closes the microphone it opened, so one recorder and one stream run; fails_when=the stale start goes on with a
  // second recorder and stream that nothing ever stops (the browser's recording indicator stays on); why_new=/ship
  // adversarial reviews; seam=MicDeps; no_claim=the browser's permission prompt.
  it("closes a microphone a replaced start opened", async () => {
    const clock = { now: 0 };
    const mic = fakeMic(clock);
    const pending: ((s: MediaStream) => void)[] = [];
    const tracks: { stopped: number }[] = [];
    mic.open = () => new Promise<MediaStream>((resolve) => pending.push(resolve));
    setMicDeps(mic);
    await plate();
    const { dropVoice } = await import("../src/ui/voice.js");
    const stream = () => {
      const t = { stopped: 0 };
      tracks.push(t);
      return { getTracks: () => [{ stop: () => void t.stopped++ }] } as unknown as MediaStream;
    };
    const first = startVoice("button", "toggle");
    dropVoice(); // the design was replaced while the browser asked
    const second = startVoice("button", "toggle");
    pending[0]!(stream());
    expect(await first).toBe(false);
    pending[1]!(stream());
    expect(await second).toBe(true);
    expect(tracks.map((t) => t.stopped)).toEqual([1, 0]);
    clock.now += 4000;
    await stopVoice();
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([4000]);
  });

  // Value: protects=a note stopped by its 15-minute limit is kept (at the limit), not refused for running a few ms past
  // it; fails_when=the limit timer's lateness makes addAudio refuse the longest notes; why_new=/ship adversarial review;
  // seam=none; no_claim=the browser's timer throttling.
  it("keeps a note that ran to its time limit", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    expect(await startVoice("button", "toggle")).toBe(true);
    clock.now += MAX_CLIP_MS + 40;
    await stopVoice();
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([MAX_CLIP_MS]);
  });

  // Value: protects=a microphone that cannot be opened (permission denied, no device) or a recorder the browser refuses
  // ends the note at once with an error that says why, leaves no recording shown, and the next press asks for the
  // microphone again; a second start while one records is refused; fails_when=a denied permission leaves the mic button
  // stuck on recording (every later press swallowed), the reason is lost, or a failed open is cached and never retried;
  // why_new=the existing tests only use a microphone that opens; seam=startVoice over MicDeps; no_claim=the browser's
  // permission prompt.
  // Value (extension): protects=a microphone opened for a note whose recorder the browser refuses still closes after
  // MIC_IDLE_MS; fails_when=the early return skips the idle release (the browser's recording indicator stays on until the
  // next note); why_new=found by the /ship coverage audit; seam=none; no_claim=the browser's indicator itself.
  it("says why a note cannot be recorded and lets the next press try again", async () => {
    const clock = { now: 0 };
    const mic = fakeMic(clock);
    const open = mic.open;
    mic.open = async () => {
      mic.opened++;
      throw new Error("Permission denied");
    };
    setMicDeps(mic);
    await plate();
    expect(await startVoice("key", "hold")).toBe(false);
    expect(useVoice.getState().recording).toBeNull();
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Voice note: no microphone: Permission denied" });
    // The recorder refused: the same, with the browser's reason.
    mic.open = open;
    const makeRecorder = mic.makeRecorder;
    mic.makeRecorder = () => {
      throw new Error("NotSupportedError: no audio encoder");
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await startVoice()).toBe(false);
      expect([useVoice.getState().recording, mic.opened, mic.closed]).toEqual([null, 2, 0]);
      vi.advanceTimersByTime(MIC_IDLE_MS);
      expect(mic.closed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Voice note: NotSupportedError: no audio encoder" });
    // Working again: a note records, and a second start while it does is refused.
    mic.makeRecorder = makeRecorder;
    expect(await startVoice()).toBe(true);
    expect(await startVoice()).toBe(false);
    clock.now += 1000;
    await stopVoice();
    expect(audioOf(useStore.getState().doc.project).clips.map((c) => c.durationMs)).toEqual([1000]);
  });

  // Value: protects=a release that comes while the microphone is still opening (the first press waits on the browser's
  // permission prompt) stops the note as soon as it starts, instead of leaving it running; fails_when=stopVoice before
  // the recorder exists is ignored and the note records until MAX_CLIP_MS with no key held; why_new=the existing tests
  // stop only after startVoice resolved; seam=startVoice/stopVoice over a microphone that opens when the test says;
  // no_claim=whether such a note is worth keeping (it is dropped as a tap).
  it("stops a note released while the microphone was still opening", async () => {
    const clock = { now: 0 };
    const mic = fakeMic(clock);
    let grant!: () => void;
    const opening = mic.open;
    mic.open = () => new Promise<MediaStream>((resolve) => (grant = () => void opening().then(resolve)));
    setMicDeps(mic);
    await plate();
    const started = startVoice("key", "hold");
    await vi.waitFor(() => expect(grant).toBeTypeOf("function"));
    expect(useVoice.getState().recording).toMatchObject({ by: "key", mode: "hold" });
    void stopVoice(); // the key comes up before the browser hands over the microphone
    grant();
    expect(await started).toBe(true);
    expect(useVoice.getState().recording).toBeNull();
    expect(useStore.getState().status?.text).toMatch(/dropped: shorter/);
    expect(audioOf(useStore.getState().doc.project).clips).toEqual([]);
  });

  // Value: protects=deleting a note takes it and its asset out of the open design, counts as a change to save, and a
  // replay of the open design stops playing it at once; an unknown id or a design without a project changes nothing;
  // fails_when=a deleted note still plays in the running replay, the deletion is not saved (no unsaved mark), or a stray
  // delete marks the design changed; why_new=deleteNote had no test; seam=deleteNote over the store; no_claim=the
  // panel's button (VoicePanel.tsx).
  it("deletes a note from the open design and from the replay playing it", async () => {
    setAudioBackend({ load: async () => 100, start: () => undefined, stopAll: () => undefined, stream: () => null });
    await plate();
    const { deleteNote, designNotes } = await import("../src/ui/voice.js");
    const project = withClips({ rev: 0, ms: 500, byte: 1 }, { rev: 2, ms: 500, byte: 2 });
    const revision = useStore.getState().snapshot!.state.revision;
    useStore.getState().setDoc({ ...useStore.getState().doc, project, savedRevision: revision });
    expect(unsaved(useStore.getState())).toBe(false);
    const { startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(await startReplay()).toBe(true);
    expect(useNarration.getState().clips.map((c) => c.id)).toEqual(["v1", "v2"]);
    const doc = useStore.getState().doc;
    deleteNote("nope");
    expect(useStore.getState().doc).toBe(doc);
    deleteNote("v1");
    expect(designNotes().map((c) => c.id)).toEqual(["v2"]);
    expect(useStore.getState().doc.project!.files.has(audioOf(project).clips[0]!.asset)).toBe(false);
    expect(useNarration.getState().clips.map((c) => c.id)).toEqual(["v2"]);
    expect(unsaved(useStore.getState())).toBe(true);
    await stopReplay();
    const bare = { ...useStore.getState().doc, project: null, changed: false };
    useStore.getState().setDoc(bare);
    deleteNote("v2");
    expect(useStore.getState().doc).toBe(bare);
  });

  // Value: protects=a note that lands while Save is writing the file is kept in the open design (with the log just
  // saved) and still counts as unsaved, so the next Save writes it; fails_when=Save installs the project it wrote over the
  // newer one and the note vanishes, or marks the design saved while the file lacks the note; why_new=the save-meanwhile
  // branch in saveDesign had no test; seam=saveDesign over a stand-in FileIO that records a note while it writes;
  // no_claim=a deletion during Save (the same branch).
  it("keeps a note recorded while the design was being saved", async () => {
    const clock = { now: 0 };
    setMicDeps(fakeMic(clock));
    await plate();
    const { saveDesign, setFileIO } = await import("../src/ui/file.js");
    const disk: Uint8Array[] = [];
    let during: (() => Promise<void>) | null = async () => {
      expect(await startVoice()).toBe(true);
      clock.now += 900;
      await stopVoice();
    };
    setFileIO({
      pick: async () => null,
      save: async (name, bytes) => {
        disk.push(bytes);
        const d = during;
        during = null;
        await d?.();
        return { name, handle: null };
      },
      confirm: () => true,
    });
    try {
      expect(await saveDesign()).toBe(true);
      const first = readProject(disk[0]!);
      if (!first.ok) throw new Error(first.error.what);
      expect(audioOf(first.project).clips).toEqual([]);
      // The note is kept, with the log the file holds, and the design is still unsaved.
      expect(audioOf(useStore.getState().doc.project).clips.map((c) => [c.rev, c.durationMs])).toEqual([[3, 900]]);
      expect(useStore.getState().doc.project!.log).toBe(first.project.log);
      expect(unsaved(useStore.getState())).toBe(true);
      // The next Save writes it.
      expect(await saveDesign()).toBe(true);
      const second = readProject(disk[1]!);
      if (!second.ok) throw new Error(second.error.what);
      expect(audioOf(second.project).clips.map((c) => c.durationMs)).toEqual([900]);
      expect(unsaved(useStore.getState())).toBe(false);
    } finally {
      setFileIO(null);
    }
  });
});

describe("replaying voice notes", () => {
  // Value: protects=a replay plays each note at the step it belongs to, one after the other, and holds the next step until
  // they end even as fast as possible; with Audio off it plays none and does not wait; a pause silences what plays;
  // fails_when=a note is cut off by the next step, plays at the wrong step, or plays with Audio off; why_new=voice notes
  // are new; seam=src/ui/replay.ts play over a stand-in AudioBackend; no_claim=Web Audio's decoding.
  it("plays the notes at their steps and holds each step until they end", async () => {
    await plate();
    const durations = new Map<number, number>([[1, 120], [2, 100], [3, 100], [4, 80]]);
    const project = withClips({ rev: 0, ms: 999, byte: 1 }, { rev: 2, ms: 999, byte: 2 }, { rev: 2, ms: 999, byte: 3 }, { rev: 3, ms: 999, byte: 4 });
    const keyOf = new Map(audioOf(project).clips.map((c, i) => [c.asset, i + 1]));
    useStore.getState().setDoc({ ...useStore.getState().doc, project });
    const played: string[] = [];
    let stops = 0;
    const backend: AudioBackend = {
      // The decoded duration counts, not the index's.
      load: async (key) => durations.get(keyOf.get(key)!)!,
      start: (key, delay) => played.push(`clip ${keyOf.get(key)} at step ${useStore.getState().replay!.at} +${delay}`),
      stopAll: () => void stops++,
      stream: () => null,
      clear: () => void cleared++,
    };
    let cleared = 0;
    setAudioBackend(backend);
    const { pause, play, setPace, startReplay, stopReplay, step } = await import("../src/ui/replay.js");
    setPace({ mode: "fast", grow: false, audio: true });
    expect(await startReplay()).toBe(true);
    expect(useStore.getState().status?.text).toMatch(/4 voice notes/);
    let t0 = performance.now();
    await play();
    const took = performance.now() - t0;
    expect(played).toEqual(["clip 1 at step 0 +0", "clip 2 at step 2 +0", "clip 3 at step 2 +100", "clip 4 at step 3 +0"]);
    // 120 ms before step 1, 200 ms at step 2, 80 ms at the end: as fast as possible still waits for every note.
    // gstack-timing-ok: a lower bound only (the replay waits for the stand-in's 400 ms of notes); load makes it longer, never shorter.
    expect(took).toBeGreaterThanOrEqual(390);
    expect(useStore.getState().replay!.playing).toBe(false);
    // A step forwards plays where it lands.
    played.length = 0;
    await useStore.getState().showReplay(1);
    await step(1);
    expect(played).toEqual(["clip 2 at step 2 +0", "clip 3 at step 2 +100"]);
    // Value (extension): protects=clips whose decoding was overtaken (a pause, a seek, the end of the replay) never start;
    // fails_when=speakAt starts clips after its await without asking whether it was stopped; why_new=/ship review pass
    // 1 (red team); seam=none; no_claim=Web Audio's own scheduling.
    played.length = 0;
    // The replay bar's play-notes button: the step's notes, and none when a pause comes while they decode.
    const { hearStep } = await import("../src/ui/replay.js");
    await hearStep();
    expect(played).toEqual(["clip 2 at step 2 +0", "clip 3 at step 2 +100"]);
    played.length = 0;
    const heard = hearStep();
    pause();
    await heard;
    expect(played).toEqual([]);
    const { speakAt } = await import("../src/ui/narration.js");
    expect(await speakAt(useStore.getState().replay!.histories.everything, 2, () => true)).toBe(0);
    expect(played).toEqual([]);
    // A pause silences.
    const before = stops;
    pause();
    expect(stops).toBe(before + 1);
    // Audio off: nothing plays and nothing waits.
    played.length = 0;
    setPace({ audio: false });
    await useStore.getState().showReplay(0);
    t0 = performance.now();
    await play();
    // gstack-timing-ok: the same three steps without the notes' 400 ms of holds; only a play that still waited for them takes 400 ms.
    expect([played, performance.now() - t0 < 400]).toEqual([[], true]);
    // Ending the replay frees the decoded clips, not only silences them.
    await stopReplay();
    expect([useNarration.getState().clips, cleared]).toEqual([[], 1]);
    setPace({ mode: "recorded", grow: true, audio: true });
  });

  // Value: protects=Export Video carries the notes as its sound: the replay's audio stream joins the canvas stream and
  // the recorder gets a type with an audio codec; fails_when=the video is silent or the recorder is given a video-only
  // type with an audio track; why_new=voice notes are new; seam=VideoDeps.audio; no_claim=the encoded sound.
  it("exports the notes as the video's sound", async () => {
    await plate();
    useStore.getState().setDoc({ ...useStore.getState().doc, project: withClips({ rev: 1, ms: 50, byte: 1 }) });
    setAudioBackend({ load: async () => 20, start: () => undefined, stopAll: () => undefined, stream: () => null });
    const { exportReplayVideo, videoType } = await import("../src/ui/video.js");
    const { setPace, startReplay, stopReplay } = await import("../src/ui/replay.js");
    expect(videoType((t) => t.endsWith("opus"), true)).toBe("video/webm;codecs=vp9,opus");
    setPace({ mode: "fast", grow: false });
    expect(await startReplay()).toBe(true);
    const log: string[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : () => undefined) });
    const canvas = { width: 800, height: 600, clientWidth: 800, getContext: () => ctx, captureStream: () => ({ addTrack: (t: { kind: string }) => log.push(`track ${t.kind}`) }) } as unknown as HTMLCanvasElement;
    const ok = await exportReplayVideo({
      source: canvas,
      makeCanvas: () => canvas,
      supported: (t) => t === "video/webm;codecs=vp8,opus" || t === "video/webm;codecs=vp9",
      makeRecorder: (_s, type) => {
        log.push(type);
        const r = { ondataavailable: null as ((e: { data: Blob }) => void) | null, onstop: null as (() => void) | null, start: () => undefined, stop: () => (r.ondataavailable?.({ data: new Blob(["x"]) }), r.onstop?.()) };
        return r;
      },
      frame: () => 0,
      cancelFrame: () => undefined,
      afterRender: () => () => undefined,
      invalidate: () => undefined,
      download: () => undefined,
      audio: () => ({ getAudioTracks: () => [{ kind: "audio", clone: () => ({ kind: "audio" }) }] }) as unknown as MediaStream,
    });
    expect([ok, log]).toEqual([true, ["track audio", "video/webm;codecs=vp8,opus"]]);
    await stopReplay();
    setPace({ mode: "recorded", grow: true });
  });

  // Value: protects=the Web Audio backend decodes each clip once and keeps it, but a decoding that finishes after the
  // replay ended keeps nothing (it would never be freed, and the next replay would play the old decoding);
  // fails_when=load caches a buffer whose decoding a clear overtook, or stops caching decoded clips at all;
  // why_new=every other test replaces the backend with a stand-in, so the Web Audio backend's cache was never run;
  // seam=none (a stand-in AudioContext global; the backend is chosen again by resetting it to "not chosen yet");
  // no_claim=the browser's decoding and scheduling.
  it("keeps no clip whose decoding outlived the end of the replay", async () => {
    const decodings: ((b: { duration: number }) => void)[] = [];
    class FakeContext {
      decodeAudioData() {
        return new Promise((resolve) => decodings.push(resolve));
      }
    }
    vi.stubGlobal("AudioContext", FakeContext);
    try {
      setAudioBackend(undefined as unknown as null); // choose the browser's backend again: the stand-in context
      const project = withClips({ rev: 0, ms: 100, byte: 1 });
      const settle = () => new Promise((r) => setTimeout(r, 0));
      setReplayAudio(project);
      expect(decodings.length).toBe(1);
      clearReplayAudio(); // the replay ended while the clip decoded
      decodings[0]!({ duration: 0.1 });
      await settle();
      setReplayAudio(project); // the next replay decodes it again: the late decoding was not kept
      expect(decodings.length).toBe(2);
      decodings[1]!({ duration: 0.1 });
      await settle();
      setReplayAudio(project); // a decoding nothing overtook is kept
      expect(decodings.length).toBe(2);
      clearReplayAudio();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
