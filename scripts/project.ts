#!/usr/bin/env bun
// Reads NuoCAD project files and logs outside the app (docs/plans/2026-11-18-construction-replay.md).
//
//   check <file>     reads a project (.nuocad zip) or a bare log (.jsonl) as Open does, without replaying it:
//                    prints what it holds; a refusal prints `<code>: <what>` on stderr
//
// Exit 0 ok · 1 the file is refused · 2 usage.

import fs from "node:fs";
import { parseLog } from "../src/log/file.js";
import { COMMAND_IDS } from "../src/ops/cadops.js";
import { isZip, readProject, sessionsOf, type Project } from "../src/project/container.js";

const USAGE = "usage: bun scripts/project.ts check <file>\n";

function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}

function refuse(code: string, what: string): never {
  process.stderr.write(`${code}: ${what}\n`);
  process.exit(1);
}

/** A file's project: a zip as it is, a bare log as a project with nothing else in it. */
export function readFile(file: string): { project: Project; zip: boolean } {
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
if (cmd !== "check" || !file || rest.length) usage(cmd ? `unknown arguments: ${process.argv.slice(2).join(" ")}` : "no command");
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
