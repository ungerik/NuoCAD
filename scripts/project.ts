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
//
// Exit 0 ok · 1 the file is refused · 2 usage.

import fs from "node:fs";
import { parseLog } from "../src/log/file.js";
import { COMMAND_IDS } from "../src/ops/cadops.js";
import { checkGolden, goldenOf, goldenText, LogPlayer, type Golden } from "../src/ops/player.js";
import { initReplicadKernel } from "../src/kernel/replicad.js";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import { isZip, newProject, readProject, sessionsOf, writeProject, type Project } from "../src/project/container.js";
import { recordCalls, type CallsFile } from "../src/runtime/record.js";

const USAGE = "usage: bun scripts/project.ts check|golden|replay <file> | record <name>.calls.json\n";

function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}

function refuse(code: string, what: string): never {
  process.stderr.write(`${code}: ${what}\n`);
  process.exit(1);
}

/** A file's project: a zip as it is, a bare log as a project with nothing else in it. */
function readFile(file: string): { project: Project; zip: boolean } {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(file));
  } catch (e) {
    return usage(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isZip(bytes)) return { project: { manifest: {}, log: new TextDecoder().decode(bytes), files: new Map() }, zip: false };
  const r = readProject(bytes);
  if (!r.ok) return refuse(r.error.code, r.error.what);
  return { project: r.project, zip: true };
}

const [cmd, file, ...rest] = process.argv.slice(2);
if (cmd === "-h" || cmd === "--help") {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (!["check", "golden", "replay", "record"].includes(cmd ?? "") || !file || rest.length) usage(cmd ? `unknown arguments: ${process.argv.slice(2).join(" ")}` : "no command");
if (cmd === "record") {
  if (!file.endsWith(".calls.json")) usage(`record takes a <name>.calls.json file, not ${file}`);
  let calls: CallsFile;
  try {
    calls = JSON.parse(fs.readFileSync(file, "utf8")) as CallsFile;
  } catch (e) {
    usage(`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const [kernel, solver] = await Promise.all([initReplicadKernel(), initPlanegcsSolver()]);
  const r = recordCalls(kernel, solver, calls);
  if (!r.ok) refuse("E_RECORD_CALL", `${file}: ${r.what}`);
  const out = file.replace(/\.calls\.json$/, ".nuocad");
  fs.writeFileSync(out, writeProject(newProject(r.log)));
  const parsed = parseLog(r.log, COMMAND_IDS);
  if (!parsed.ok) refuse(parsed.error.code, parsed.error.what);
  const entries = parsed.log.entries.map((x) => x.entry);
  fs.writeFileSync(goldenPath(out), goldenText(goldenOf(new LogPlayer(kernel, solver), entries)));
  process.stdout.write(`wrote ${out} and ${goldenPath(out)}: ${entries.length} entries\n`);
  process.exit(0);
}
const { project, zip } = readFile(file);
const parsed = parseLog(project.log, COMMAND_IDS);
if (!parsed.ok) refuse(parsed.error.code, parsed.error.what);
const kinds = new Map<string, number>();
for (const r of parsed.log.entries) kinds.set(r.entry.kind, (kinds.get(r.entry.kind) ?? 0) + 1);
const summary = [...kinds].map(([k, n]) => `${n} ${k}`).join(", ") || "no entries";
process.stdout.write(`${zip ? "project" : "log"} ${file}: schema ${parsed.log.header.schema}, ${parsed.log.entries.length} entries (${summary})`);
if (zip) process.stdout.write(`, ${project.files.size} other files, ${sessionsOf(project).size} session tracks`);
process.stdout.write("\n");
for (const w of parsed.log.warnings) process.stderr.write(`warning: ${w}\n`);

/** Where a recording's golden file lives: beside it, `<name>.golden.json`. */
function goldenPath(file: string): string {
  return file.replace(/\.(nuocad|jsonl)$/, "") + ".golden.json";
}

if (cmd === "golden" || cmd === "replay") {
  const [kernel, solver] = await Promise.all([initReplicadKernel(), initPlanegcsSolver()]);
  const player = new LogPlayer(kernel, solver);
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
      usage(`no golden file ${out}: write it with \`bun scripts/project.ts golden ${file}\` (${e instanceof Error ? e.message : String(e)})`);
    }
    const failed = checkGolden(player, entries, golden);
    if (failed) refuse("E_REPLAY_DIFFERS", `${file}: ${failed}`);
    process.stdout.write(`${file}: all ${entries.length} entries build what they recorded\n`);
  }
}
