// Voice notes in the project file: spoken comments on how a design was built, or a tutorial's narration, kept beside the
// log. Each clip's bytes are an asset (`assets/<sha256>.<ext>`, src/project/container.ts), and `audio.jsonl` lists the
// clips:
//
//   line 1   {"kind":"audio","schema":1}
//   then     one clip per line: {"id","rev","at","durationMs","asset","mime"}
//
// A clip is keyed by the log revision the design was at when recording started, as the session track's events are
// (src/ui/track.ts): a replay plays it once it shows that revision, before the step after it, so a comment made after a
// step follows that step and narration spoken before a step comes before it. The log is append-only, so a revision
// never moves. Like a session track, a clip is never a log entry: it would advance the revision other writers check.
//
// These functions are the SDK for voice notes: the app records with them (src/ui/voice.ts), and a script adds a clip
// to a saved project with `bun scripts/project.ts audio`. Each takes a project and answers a new one; nothing is
// changed in place.

import { assetName, MAX_ENTRIES, MAX_PART_BYTES, PROJECT_FORMAT, type Project } from "./container.js";

export const AUDIO_INDEX = "audio.jsonl";
export const AUDIO_SCHEMA = 1;

/** The longest clip kept (ms): the recorder stops at it. */
export const MAX_CLIP_MS = 15 * 60_000;
/** The most clips a project holds: well below the 10,000 entries a project file may have (container.ts MAX_ENTRIES). */
export const MAX_CLIPS = 5_000;

export interface AudioClip {
  readonly id: string;
  /** The log revision the design was at when recording started: a replay plays the clip once it shows that revision. */
  readonly rev: number;
  /** When recording started (ISO). */
  readonly at: string;
  /** How long it plays (ms), measured while recording: a browser's WebM recording often names no duration itself. */
  readonly durationMs: number;
  /** The asset holding its bytes: `assets/<sha256>.<ext>`. */
  readonly asset: string;
  /** Its MIME type as recorded (`audio/webm;codecs=opus`). */
  readonly mime: string;
}

/** The audio types a clip may have, by base MIME type, with the extension its asset gets. */
const AUDIO_TYPES: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/aac": "aac",
  "audio/flac": "flac",
};

/** The extension a clip of type `mime` is stored with, or null when the type is not audio this app plays. */
export function audioExt(mime: string): string | null {
  return AUDIO_TYPES[mime.split(";")[0]!.trim().toLowerCase()] ?? null;
}

/** The MIME type of an audio file by its name's extension (the CLI's input), or null. */
export function audioMimeOf(fileName: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  if (ext === "m4a") return "audio/mp4";
  if (ext === "wav") return "audio/wav";
  const hit = Object.entries(AUDIO_TYPES).find(([, e]) => e === ext);
  return hit ? hit[0] : null;
}

/** A WAV file's duration in ms from its header (the CLI reads it so a WAV needs no --duration), or null. */
export function wavDurationMs(bytes: Uint8Array): number | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let byteRate = 0;
  for (let p = 12; p + 8 <= bytes.length; ) {
    const id = tag(p), size = v.getUint32(p + 4, true);
    if (id === "fmt " && p + 16 <= bytes.length) byteRate = v.getUint32(p + 16, true);
    if (id === "data") return byteRate > 0 ? Math.round((Math.min(size, bytes.length - p - 8) / byteRate) * 1000) : null;
    p += 8 + size + (size & 1);
  }
  return null;
}

export type AudioRead = { readonly clips: readonly AudioClip[]; readonly warnings: readonly string[] };

/** The index as this app reads it: none, readable (its clips, and every line it cannot use kept verbatim so a rewrite
 *  writes it back), or not readable at all (a header this app does not know, or a newer schema), which nothing may
 *  rewrite. */
type IndexRead =
  | { readonly state: "none" }
  | { readonly state: "ok"; readonly clips: readonly AudioClip[]; readonly kept: readonly string[]; readonly warnings: readonly string[] }
  | { readonly state: "unreadable"; readonly warning: string };

function readIndex(project: Project): IndexRead {
  const bytes = project.files.get(AUDIO_INDEX);
  if (!bytes) return { state: "none" };
  const lines = new TextDecoder().decode(bytes).split("\n").filter((l) => l.trim() !== "");
  let header: unknown;
  try {
    header = JSON.parse(lines[0] ?? "");
  } catch {
    header = null;
  }
  const h = header as { kind?: unknown; schema?: unknown } | null;
  if (h?.kind !== "audio" || !Number.isInteger(h.schema)) return { state: "unreadable", warning: `${AUDIO_INDEX}: line 1 is not its header; no voice notes are played` };
  if ((h.schema as number) > AUDIO_SCHEMA) return { state: "unreadable", warning: `${AUDIO_INDEX} is schema ${String(h.schema)}, newer than this app's ${AUDIO_SCHEMA}: open it with a newer NuoCAD to hear its voice notes` };
  const clips: AudioClip[] = [];
  const kept: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  const skip = (i: number, why: string) => (warnings.push(`${AUDIO_INDEX} line ${i + 1}${why}; skipped`), kept.push(lines[i]!));
  for (let i = 1; i < lines.length; i++) {
    let c: unknown;
    try {
      c = JSON.parse(lines[i]!);
    } catch {
      skip(i, " is not JSON");
      continue;
    }
    const bad = clipError(c);
    if (bad) {
      skip(i, `: ${bad}`);
      continue;
    }
    const clip = c as AudioClip;
    if (clips.length >= MAX_CLIPS) skip(i, `: more than ${MAX_CLIPS} voice notes`);
    else if (ids.has(clip.id)) skip(i, `: clip ${clip.id} again`);
    else if (!project.files.has(clip.asset)) skip(i, `: clip ${clip.id}'s ${clip.asset} is not in the project`);
    else {
      ids.add(clip.id);
      clips.push({ id: clip.id, rev: clip.rev, at: clip.at, durationMs: clip.durationMs, asset: clip.asset, mime: clip.mime });
    }
  }
  return { state: "ok", clips: sortClips(clips), kept, warnings };
}

/** The project's clips in the order they play (by revision, then by when they were recorded). A clip the app cannot play
 *  as it is (a line of the wrong shape, an asset the project lacks, a revision past the log's `revision` when given) is
 *  skipped with a warning; an index from a newer app gives none. */
export function audioOf(project: Project | null, revision?: number): AudioRead {
  const r = project ? readIndex(project) : ({ state: "none" } as const);
  if (r.state === "none") return { clips: [], warnings: [] };
  if (r.state === "unreadable") return { clips: [], warnings: [r.warning] };
  if (revision === undefined) return { clips: r.clips, warnings: r.warnings };
  const late = r.clips.filter((c) => c.rev > revision);
  return { clips: r.clips.filter((c) => c.rev <= revision), warnings: [...r.warnings, ...late.map((c) => `${AUDIO_INDEX}: clip ${c.id} is at revision ${c.rev}, past the log's ${revision}; skipped`)] };
}

/** What is wrong with a clip line's shape, or null. */
function clipError(c: unknown): string | null {
  if (c === null || typeof c !== "object" || Array.isArray(c)) return "not a clip";
  const x = c as Record<string, unknown>;
  const str = (k: string, max: number) => typeof x[k] === "string" && (x[k] as string).length > 0 && (x[k] as string).length <= max;
  if (!str("id", 200)) return "its id is not a short string";
  if (!Number.isInteger(x["rev"]) || (x["rev"] as number) < 0) return "its rev is not a revision";
  if (!str("at", 64)) return "its at is not a time";
  if (typeof x["durationMs"] !== "number" || !(x["durationMs"] > 0 && x["durationMs"] <= MAX_CLIP_MS)) return `its durationMs is not within 0 to ${MAX_CLIP_MS}`;
  if (!str("mime", 200) || !audioExt(x["mime"] as string)) return "its mime is not an audio type this app plays";
  if (!str("asset", 300) || !/^assets\/[0-9a-f]{64}\.[a-z0-9]{1,8}$/.test(x["asset"] as string)) return "its asset is not assets/<sha256>.<ext>";
  return null;
}

function sortClips(clips: readonly AudioClip[]): AudioClip[] {
  return [...clips].sort((a, b) => a.rev - b.rev || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** The index file's text for `clips`, then the lines a reader could not use (`kept`), as they were. */
export function audioIndexText(clips: readonly AudioClip[], kept: readonly string[] = []): string {
  const lines = [JSON.stringify({ kind: "audio", schema: AUDIO_SCHEMA }), ...sortClips(clips).map((c) => JSON.stringify({ id: c.id, rev: c.rev, at: c.at, durationMs: c.durationMs, asset: c.asset, mime: c.mime })), ...kept];
  return lines.join("\n") + "\n";
}

/** The id a line this app could not read names, or null (not JSON, or no string id). */
function keptId(line: string): string | null {
  try {
    const v = JSON.parse(line) as { id?: unknown } | null;
    return v !== null && typeof v === "object" && typeof v.id === "string" ? v.id : null;
  } catch {
    return null;
  }
}

/** Room a project keeps below the bounds Open enforces (container.ts readProject), for the log, the session tracks and
 *  the zip's own records to grow after a note is added. */
export const PROJECT_HEADROOM_BYTES = 16 * 2 ** 20;
export const PROJECT_HEADROOM_ENTRIES = 100;

/** The project's parts in bytes as they expand, and how many zip entries it writes (manifest and log included). */
function projectSize(project: Project): { bytes: number; entries: number } {
  const enc = new TextEncoder();
  // The manifest as writeProject writes it, unknown keys included.
  let bytes = enc.encode(project.log).length + enc.encode(JSON.stringify({ ...project.manifest, format: PROJECT_FORMAT }) + "\n").length;
  for (const data of project.files.values()) bytes += data.length;
  return { bytes, entries: project.files.size + 2 };
}

/** What a new clip says about itself; the asset and, unless given, the id are derived. */
export interface NewClip {
  readonly mime: string;
  /** The log revision it belongs to (see AudioClip.rev). */
  readonly rev: number;
  readonly durationMs: number;
  /** When recording started (ISO); now when not given. */
  readonly at?: string;
  readonly id?: string;
}

export type AudioAdded = { readonly ok: true; readonly project: Project; readonly clip: AudioClip } | { readonly ok: false; readonly what: string };

/** The project with clip `bytes` added: the bytes as an asset (an identical recording shares one), the clip in the
 *  index (lines it cannot read kept as they are). The id is `v<n>`, one past the highest such id, unless given. Refused:
 *  a type that is not audio, a revision or duration out of range, a taken id, an empty clip, an index this app cannot
 *  rewrite (a newer schema or an unknown header), MAX_CLIPS notes already, or a project Open would then refuse as too
 *  large (its bounds less PROJECT_HEADROOM_*). */
export function addAudio(project: Project, bytes: Uint8Array, clip: NewClip): AudioAdded {
  const ext = audioExt(clip.mime);
  if (!ext) return { ok: false, what: `${JSON.stringify(clip.mime)} is not an audio type this app plays (${[...new Set(Object.values(AUDIO_TYPES))].join(", ")})` };
  if (!Number.isInteger(clip.rev) || clip.rev < 0) return { ok: false, what: `revision ${clip.rev} is not a log revision (an integer from 0)` };
  // Stored in whole ms: the rounded value is the one a reader checks.
  const durationMs = Math.round(clip.durationMs);
  if (!(durationMs > 0 && durationMs <= MAX_CLIP_MS)) return { ok: false, what: `a clip plays at least 1 ms and at most ${MAX_CLIP_MS / 60_000} minutes; this one ${clip.durationMs} ms` };
  if (bytes.length === 0) return { ok: false, what: "the clip is empty" };
  const index = readIndex(project);
  if (index.state === "unreadable") return { ok: false, what: `${index.warning}; its notes would be lost, so no note is added` };
  const clips = index.state === "ok" ? index.clips : [];
  const kept = index.state === "ok" ? index.kept : [];
  if (clips.length >= MAX_CLIPS) return { ok: false, what: `the project holds ${MAX_CLIPS} voice notes already` };
  // Ids in lines this app could not read count as taken too.
  const taken = new Set(clips.map((c) => c.id));
  for (const l of kept) {
    const kid = keptId(l);
    if (kid !== null) taken.add(kid);
  }
  if (clip.id !== undefined && (clip.id.length === 0 || clip.id.length > 200 || taken.has(clip.id))) return { ok: false, what: `the id ${JSON.stringify(clip.id)} is empty, too long or taken` };
  // One past the highest v<n> (a loop, not a spread: an index may hold any number of lines), then on past any taken.
  let free = 1;
  for (const t of taken) {
    const n = Number(/^v(\d{1,15})$/.exec(t)?.[1] ?? 0);
    if (n >= free) free = n + 1;
  }
  while (taken.has(`v${free}`)) free++;
  const id = clip.id ?? `v${free}`;
  const asset = assetName(bytes, ext);
  const added: AudioClip = { id, rev: clip.rev, at: clip.at ?? new Date().toISOString(), durationMs, asset, mime: clip.mime };
  const files = new Map(project.files);
  files.set(asset, bytes);
  files.set(AUDIO_INDEX, new TextEncoder().encode(audioIndexText([...clips, added], kept)));
  const next: Project = { ...project, files };
  const size = projectSize(next);
  if (size.bytes > MAX_PART_BYTES - PROJECT_HEADROOM_BYTES) return { ok: false, what: `the design's file would hold ${Math.ceil(size.bytes / 2 ** 20)} MiB, more than the ${(MAX_PART_BYTES - PROJECT_HEADROOM_BYTES) / 2 ** 20} MiB a design may hold and still open: delete notes it no longer needs` };
  if (size.entries > MAX_ENTRIES - PROJECT_HEADROOM_ENTRIES) return { ok: false, what: `the design's file would hold ${size.entries} parts, more than the ${MAX_ENTRIES - PROJECT_HEADROOM_ENTRIES} a design may hold and still open` };
  return { ok: true, project: next, clip: added };
}

export type AudioRemoved = { readonly ok: true; readonly project: Project } | { readonly ok: false; readonly what: string };

/** The project without clip `id`; its asset goes too unless another clip, or a line this app could not read, names the
 *  same bytes. Unchanged when no clip has that id; refused for an index this app cannot rewrite. */
export function removeAudio(project: Project, id: string): AudioRemoved {
  const index = readIndex(project);
  if (index.state === "unreadable") return { ok: false, what: `${index.warning}; its notes would be lost, so none is deleted` };
  if (index.state === "none") return { ok: true, project };
  const gone = index.clips.find((c) => c.id === id);
  if (!gone) return { ok: true, project };
  const rest = index.clips.filter((c) => c !== gone);
  // A second line with the same id goes too: kept, it would be read as the note again once this one is gone.
  const kept = index.kept.filter((l) => keptId(l) !== id);
  const files = new Map(project.files);
  if (!rest.some((c) => c.asset === gone.asset) && !kept.some((l) => l.includes(gone.asset))) files.delete(gone.asset);
  if (rest.length || kept.length) files.set(AUDIO_INDEX, new TextEncoder().encode(audioIndexText(rest, kept)));
  else files.delete(AUDIO_INDEX);
  return { ok: true, project: { ...project, files } };
}
