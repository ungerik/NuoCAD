#!/usr/bin/env bun
// Reads NuoCAD project files and logs outside the app (docs/plans/2026-11-18-construction-replay.md).
//
//   check <file>     reads a project (.nuocad zip) or a bare log (.jsonl) as Open does, without replaying it:
//                    prints what it holds; a refusal prints `<code>: <what>` on stderr
//   golden <file>    replays the log entry by entry and writes each entry's fingerprint to <file>.golden.json
//                    (beside it, without the extension): run on purpose, review like any fixture change
//   replay <file>    replays the log entry by entry against its golden file; names the first entry that builds
//                    something else (exit 1)
//   record <name>.calls.json
//                    sends the calls through the runtime as the app does (src/runtime/record.ts) and writes
//                    <name>.nuocad and <name>.golden.json beside it: how a script adds a session to tests/sessions/
//                    or a demo to demos/ (a calls file with a title: demos/README.md). A demo's project also holds
//                    the session track generated for it (sessions/demo.jsonl: captions, tools, dialogs, clicks); its
//                    voice notes are kept when the log comes out the same, and a changed log refuses (E_AUDIO) until
//                    they are removed, since they are keyed to the old revisions; and <name>.png, the gallery's
//                    picture of the finished part (src/runtime/thumbnail.ts)
//   audio <file.nuocad> <clip> --at <revision> [--duration <seconds>] [--id <id>]
//                    adds a voice note to a project (src/project/audio.ts addAudio): the clip (webm, ogg, m4a, mp3,
//                    wav, aac, flac) as an asset, played by a replay once it shows <revision>, before the step after
//                    it; a WAV's duration is read from it, other types need --duration
//   evidence <file.nuocad> [<exported file>...]
//                    lists the project's export records (src/project/evidence.ts: each exported file's SHA-256 and the
//                    log revision it came from); with files, says which record each came from (exit 1 when one has
//                    none: it was not exported from this design, or was changed since)
//
// Exit 0 ok · 1 the file is refused · 2 usage.

import fs from "node:fs";
import { parseLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError } from "../src/ops/cadops.js";
import { checkGolden, goldenOf, goldenText, LogPlayer, type Golden } from "../src/ops/player.js";
import { initSketchSolver } from "../src/sketch/load-solver.js";
import { AssetStore } from "../src/ops/assets.js";
import { assetsOf, newProject, readDesignFile, sessionsOf, writeProject, type Project } from "../src/project/container.js";
import { loadDirectory, localLocator, saveDirectory } from "../src/storage/localFs.js";
import { StorageError } from "../src/storage/types.js";
import { recordCalls, type CallsFile } from "../src/runtime/record.js";
import { addAudio, AUDIO_INDEX, audioMimeOf, audioOf, wavDurationMs } from "../src/project/audio.js";
import { evidenceOf, findEvidence } from "../src/project/evidence.js";
import { DEMO_TRACK_ID, lastSection } from "../src/runtime/demo-track.js";
import { demoThumbnail } from "../src/runtime/thumbnail.js";
import { errorText } from "../src/util/error.js";

const USAGE = "usage: bun scripts/project.ts check|golden|replay <file> | record <name>.calls.json | audio <file.nuocad> <clip> --at <revision> [--duration <seconds>] [--id <id>] | evidence <file.nuocad> [<exported file>...]\n";

function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}

function refuse(code: string, what: string): never {
  process.stderr.write(`${code}: ${what}\n`);
  process.exit(1);
}

/** The kernel that the commands which build run on (NUOCAD_KERNEL, src/runtime/chosen.ts). Loaded by those alone: the others
 *  work in a checkout that has no kernel module yet. */
const kernelToRun = async () => (await import("../src/runtime/chosen.js")).chosenKernel();

/** A file's or unpacked project directory's project, read as Open reads it. */
function readFile(file: string): { project: Project; zip: boolean; isDirectory: boolean } {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch (e) {
    return usage(`cannot read ${file}: ${errorText(e)}`);
  }
  if (st.isDirectory()) {
    try {
      const loaded = loadDirectory(file, localLocator(file, "directory"));
      return { project: loaded.project, zip: true, isDirectory: true };
    } catch (e) {
      return refuse(e instanceof StorageError ? e.code : "IO", errorText(e));
    }
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(file));
  } catch (e) {
    return usage(`cannot read ${file}: ${errorText(e)}`);
  }
  const r = readDesignFile(bytes);
  if (!r.ok) return refuse(r.code, r.what);
  return { project: r.project, zip: r.zip, isDirectory: false };
}

const [cmd, file, ...rest] = process.argv.slice(2);
if (cmd === "-h" || cmd === "--help") {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (cmd === "audio") addAudioCommand(file, rest);
if (cmd === "evidence") evidenceCommand(file, rest);
if (!["check", "golden", "replay", "record"].includes(cmd ?? "") || !file || rest.length) usage(cmd ? `unknown arguments: ${process.argv.slice(2).join(" ")}` : "no command");
if (cmd === "record") {
  if (!file.endsWith(".calls.json")) usage(`record takes a <name>.calls.json file, not ${file}`);
  let calls: CallsFile;
  try {
    calls = JSON.parse(fs.readFileSync(file, "utf8")) as CallsFile;
  } catch (e) {
    usage(`cannot read ${file}: ${errorText(e)}`);
  }
  const [kernel, solver] = await Promise.all([kernelToRun(), initSketchSolver()]);
  const r = recordCalls(kernel, solver, calls);
  if (!r.ok) refuse("E_RECORD_CALL", `${file}: ${r.what}`);
  const out = file.replace(/\.calls\.json$/, ".nuocad");
  const parsed = parseLog(r.log, loadableCommands());
  if (!parsed.ok) refuse(parsed.error.code, parsed.error.what);
  const entries = parsed.log.entries.map((x) => x.entry);
  // Everything is made before anything is written: a refusal leaves the files of the recording before as they were.
  const project = writeProject(recordedProject(out, r.log, r.assets, r.track));
  const golden = goldenText(goldenOf(new LogPlayer(kernel, solver, storeOf(r.assets)), entries));
  const picture = r.track === undefined ? null : out.replace(/\.nuocad$/, ".png");
  let png: Uint8Array | null = null;
  try {
    png = picture ? demoThumbnail(kernel, solver, r.log, r.assets, lastSection(r.track!)) : null;
  } catch (e) {
    refuse("E_RECORD_THUMBNAIL", `${file}: the gallery picture: ${errorText(e)}`);
  }
  fs.writeFileSync(out, project);
  fs.writeFileSync(goldenPath(out), golden);
  if (picture && png) fs.writeFileSync(picture, png);
  process.stdout.write(`wrote ${out}, ${goldenPath(out)}${picture ? ` and ${picture}` : ""}: ${entries.length} entries\n`);
  process.exit(0);
}
const { project, zip } = readFile(file);
const parsed = parseLog(project.log, loadableCommands(), loadedParamsError);
if (!parsed.ok) refuse(parsed.error.code, parsed.error.what);
const kinds = new Map<string, number>();
for (const r of parsed.log.entries) kinds.set(r.entry.kind, (kinds.get(r.entry.kind) ?? 0) + 1);
const summary = [...kinds].map(([k, n]) => `${n} ${k}`).join(", ") || "no entries";
process.stdout.write(`${zip ? "project" : "log"} ${file}: schema ${parsed.log.header.schema}, ${parsed.log.entries.length} entries (${summary})`);
const audio = zip ? audioOf(project, parsed.log.entries.length) : null;
if (zip) process.stdout.write(`, ${project.files.size} other files, ${sessionsOf(project).size} session tracks, ${audio!.clips.length} voice notes`);
process.stdout.write("\n");
for (const w of [...parsed.log.warnings, ...(audio?.warnings ?? [])]) process.stderr.write(`warning: ${w}\n`);

/** The project `record` writes: the log, the assets its canvas steps name, and a demo's generated track. A project
 *  recorded before keeps its other files (voice notes, a recording's own tracks) while its log comes out the same, demo
 *  or not (a calls file that lost its title drops only the demo track); a changed log with voice notes is refused, as
 *  they would play at the wrong steps. A project file that cannot be read is recorded afresh, with a warning. */
function recordedProject(out: string, log: string, assets: Readonly<Record<string, Uint8Array>>, track: string | undefined): Project {
  const fresh = newProject(log);
  const before = previousProject(out);
  const same = before !== null && before.log === log;
  if (before && !same && before.files.has(AUDIO_INDEX)) refuse("E_AUDIO", `${out} has voice notes for the log as it was, and the calls now record another: remove ${out} (or its ${AUDIO_INDEX}) and add the notes again`);
  const files = new Map(same ? before.files : []);
  for (const [name, bytes] of Object.entries(assets)) files.set(name, bytes);
  if (track === undefined) files.delete(`sessions/${DEMO_TRACK_ID}.jsonl`);
  else files.set(`sessions/${DEMO_TRACK_ID}.jsonl`, new TextEncoder().encode(track));
  return { ...fresh, ...(same ? { manifest: before.manifest } : {}), files };
}

/** The project a recording was written to before, or null: none there, or one that cannot be read (a warning says so; the
 *  new recording replaces it, keeping none of its files). */
function previousProject(out: string): Project | null {
  if (!fs.existsSync(out)) return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(out));
  } catch (e) {
    process.stderr.write(`warning: cannot read ${out} (${errorText(e)}): recording it afresh\n`);
    return null;
  }
  const r = readDesignFile(bytes);
  if (r.ok) return r.project;
  process.stderr.write(`warning: ${out} is refused (${r.code}: ${r.what}): recording it afresh, without its other files\n`);
  return null;
}

/** Text from a project file as the terminal shows it: control characters (C0, DEL, C1) escaped, so a crafted record
 *  cannot rewrite or hide lines of the report. */
function plain(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** `evidence`: lists a project's export records, or traces each exported file given to its record. */
function evidenceCommand(file: string | undefined, exported: readonly string[]): never {
  if (!file) usage("evidence takes a project file");
  const { project } = readFile(file);
  const { records, warnings } = evidenceOf(project);
  for (const w of warnings) process.stderr.write(`warning: ${plain(w)}\n`);
  if (!exported.length) {
    for (const r of records) {
      process.stdout.write(`${plain(r.id)} rev ${r.rev} ${plain(r.at)} ${plain(r.command)} ${plain(JSON.stringify(r.params))}\n`);
      for (const f of r.files) {
        process.stdout.write(`  ${f.sha256} ${f.bytes} ${plain(f.name)}\n`);
        for (const m of f.members ?? []) process.stdout.write(`    ${m.sha256} ${m.bytes} ${plain(m.name)}\n`);
      }
    }
    if (!records.length) process.stdout.write("no export records\n");
    process.exit(0);
  }
  let missing = 0;
  for (const x of exported) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(fs.readFileSync(x));
    } catch (e) {
      return usage(`cannot read ${x}: ${errorText(e)}`);
    }
    const found = findEvidence(project, bytes);
    if (!found.length) missing++;
    process.stdout.write(found.length ? found.map(({ record: r, file: f }) => `${x}: ${plain(r.id)}, revision ${r.rev}, ${plain(r.command)} at ${plain(r.at)} (as ${plain(f.name)})\n`).join("") : `${x}: no record: not exported from this design, or changed since\n`);
  }
  process.exit(missing ? 1 : 0);
}

/** `audio`: adds a voice note to a project file, in place. */
function addAudioCommand(file: string | undefined, args: readonly string[]): never {
  const [clipFile, ...flags] = args;
  if (!file || !clipFile) usage("audio takes a project file and a clip");
  const opts = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const k = flags[i]!, v = flags[i + 1];
    if (!["--at", "--duration", "--id"].includes(k) || v === undefined) usage(`audio: unknown or incomplete option ${k}`);
    opts.set(k, v);
  }
  // A blank value is no number (Number("") is 0): only digits name a revision.
  const at = /^\d+$/.test(opts.get("--at") ?? "") ? Number(opts.get("--at")) : NaN;
  if (!opts.has("--at") || !Number.isInteger(at) || at < 0) usage("audio needs --at <revision>: the log revision the note belongs to (0: before the first step)");
  const { project, zip, isDirectory } = readFile(file);
  if (!zip) usage(`audio adds to a project (.nuocad); ${file} is a bare log: open it in the app and Save it as a project first`);
  const parsed = parseLog(project.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) refuse(parsed.error.code, parsed.error.what);
  if (at > parsed.log.entries.length) refuse("E_AUDIO", `revision ${at} is past the log's ${parsed.log.entries.length}`);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(clipFile));
  } catch (e) {
    return usage(`cannot read ${clipFile}: ${errorText(e)}`);
  }
  const mime = audioMimeOf(clipFile);
  if (!mime) refuse("E_AUDIO", `${clipFile}: not an audio file this app plays (webm, ogg, m4a, mp3, wav, aac, flac)`);
  const seconds = opts.has("--duration") ? (/^\s*\d*\.?\d+\s*$/.test(opts.get("--duration")!) ? Number(opts.get("--duration")) : NaN) : null;
  const durationMs = seconds !== null ? seconds * 1000 : mime === "audio/wav" ? wavDurationMs(bytes) : null;
  if (durationMs === null || !Number.isFinite(durationMs)) usage(`audio: ${clipFile} needs --duration <seconds> (only a WAV's is read from the file)`);
  const r = addAudio(project, bytes, { mime, rev: at, durationMs, ...(opts.has("--id") ? { id: opts.get("--id")! } : {}) });
  if (!r.ok) refuse("E_AUDIO", `${clipFile}: ${r.what}`);
  if (isDirectory) saveDirectory(file, localLocator(file, "directory"), r.project);
  else fs.writeFileSync(file, writeProject(r.project));
  process.stdout.write(`added voice note ${r.clip.id} to ${file}: ${(r.clip.durationMs / 1000).toFixed(1)} s at revision ${at} (${r.clip.asset})\n`);
  process.exit(0);
}

/** An asset store holding `files` (hash-checked as Open checks them). */
function storeOf(files: Readonly<Record<string, Uint8Array>>): AssetStore {
  const store = new AssetStore();
  store.load(Object.entries(files));
  return store;
}

/** Where a recording's golden file lives: beside it, `<name>.golden.json`. */
function goldenPath(file: string): string {
  return file.replace(/[\\/]+$/, "").replace(/\.(nuocad|jsonl)$/, "") + ".golden.json";
}

if (cmd === "golden" || cmd === "replay") {
  const [kernel, solver] = await Promise.all([kernelToRun(), initSketchSolver()]);
  // The assets its steps name (canvas images, STEP files), as Open loads them.
  const player = new LogPlayer(kernel, solver, storeOf(assetsOf(project)));
  const entries = parsed.log.entries.map((r) => r.entry);
  const out = goldenPath(file);
  if (cmd === "golden") {
    fs.writeFileSync(out, goldenText(goldenOf(player, entries)));
    process.stdout.write(`wrote ${out}: ${entries.length} fingerprints\n`);
  } else {
    let golden: Golden;
    try {
      golden = JSON.parse(fs.readFileSync(out, "utf8")) as Golden;
    } catch (e) {
      usage(`no golden file ${out}: write it with \`bun scripts/project.ts golden ${file}\` (${errorText(e)})`);
    }
    const failed = checkGolden(player, entries, golden);
    if (failed) refuse("E_REPLAY_DIFFERS", `${file}: ${failed}`);
    process.stdout.write(`${file}: all ${entries.length} entries build what they recorded\n`);
  }
}
