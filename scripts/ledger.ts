#!/usr/bin/env bun
// Reads and edits docs/solidcraft-port-ledger.json for the sync and port steps (guide §13.3–13.4), so no run
// edits the JSON by hand. Every write keeps the file's formatting, validates the result (scripts/lib/validate-ledger.ts)
// and re-renders docs/solidcraft-port-ledger.md; both files are written to temp files first and renamed into place
// only when both succeed.
//
//   status                                             pin, UI baseline, pending events, status counts, ported rows
//   set-pin <sha> --date <YYYY-MM-DD> --version <v>    after solidcraft-extract.sh --publish (§13.4 step 5)
//   set-ui-baseline <sha>                              after a UI triage (§13.3 step 8)
//   reconcile <unit>... --head <sha> --note <text>     a read upstream change and its decision: status reconciled,
//                                                      lastReconciled <sha>, "; <sha12>: <text>" appended to notes
//   advance <unit>... --head <sha> --repo <path>       lastReconciled <sha> for units whose source file has no
//                                                      commit since their lastReconciled; refuses any that has one
//   port <unit> --head <sha> --target <path> --note <text>   a not_started row becomes ported
//   pending add <events.json>                          append new events (sync --keep writes the file); duplicates skipped
//   pending clear <unit> [--match <text>]              drop a unit's events (those whose `what` contains <text>)
//
// <unit> is `kind:id` or a bare id that names one row. Exit 0 ok, 1 refused (nothing written), 2 usage.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER = path.join(ROOT, "docs/solidcraft-port-ledger.json");
const LEDGER_MD = path.join(ROOT, "docs/solidcraft-port-ledger.md");
const USAGE = `usage: bun scripts/ledger.ts status
       bun scripts/ledger.ts set-pin <sha> --date <YYYY-MM-DD> --version <version>
       bun scripts/ledger.ts set-ui-baseline <sha>
       bun scripts/ledger.ts reconcile <unit>... --head <sha> --note <text>
       bun scripts/ledger.ts advance <unit>... --head <sha> --repo <path>
       bun scripts/ledger.ts port <unit> --head <sha> --target <path[#anchor]> --note <text>
       bun scripts/ledger.ts pending add <events.json>
       bun scripts/ledger.ts pending clear <unit> [--match <text>]
<unit> is kind:id (command:solid.extrude) or a bare id naming one row.
`;

interface Unit { id: string; kind: string; source: string | null; target: string | null; status: string; lastReconciled: string | null; workflowTag: string; notes: string }
interface PendingEvent { unit: string; what: string; seenAt: string; since?: string }
interface Ledger { pin: string; pinDate: string; pinVersion?: string; ui?: { baseline: string; paths: string[] }; pending: PendingEvent[]; units: Unit[]; [k: string]: unknown }

function usage(message: string): never {
  process.stderr.write(`${message}\n${USAGE}`);
  process.exit(2);
}
function refuse(message: string, fix: string): never {
  process.stderr.write(`E_LEDGER_DISCIPLINE: ${message}\nsee: docs/solidcraft-porting-guide.md#e_ledger_discipline\nfix: ${fix}\n`);
  process.exit(1);
}

// Positional arguments and --flag values; a flag listed in `known` takes one value.
function parse(args: string[], known: string[]): { pos: string[]; flags: Record<string, string> } {
  const pos: string[] = [], flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-h" || a === "--help") { process.stdout.write(USAGE); process.exit(0); }
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (!known.includes(name)) usage(`unknown argument: ${a}`);
      const v = args[++i];
      if (v === undefined) usage(`${a} needs a value`);
      flags[name] = v;
    } else pos.push(a);
  }
  return { pos, flags };
}
function need(flags: Record<string, string>, name: string): string {
  const v = flags[name];
  if (!v) usage(`--${name} is required`);
  return v;
}
function sha(v: string, what: string): string {
  if (!/^[0-9a-f]{40}$/.test(v)) usage(`${what} must be a full 40-character SHA: ${v}`);
  return v;
}

const ledger = JSON.parse(fs.readFileSync(LEDGER, "utf8")) as Ledger;

function find(spec: string): Unit {
  const hits = ledger.units.filter((u) => `${u.kind}:${u.id}` === spec || u.id === spec);
  if (hits.length === 0) refuse(`no ledger row ${spec}`, "name the row as kind:id (bun scripts/ledger.ts status lists the ported ones)");
  if (hits.length > 1) refuse(`${spec} names ${hits.length} rows (${hits.map((u) => `${u.kind}:${u.id}`).join(", ")})`, "name the row as kind:id");
  return hits[0]!;
}
// The rows the arguments name, each once: `sketch.finish command:sketch.finish` is one row.
function findAll(specs: string[]): Unit[] {
  return [...new Set(specs.map(find))];
}
function appendNote(u: Unit, head: string, note: string): void {
  const entry = `${head.slice(0, 12)}: ${note.trim()}`;
  u.notes = u.notes ? `${u.notes.replace(/[;\s]+$/, "")}; ${entry}` : entry;
}
function write(what: string): void {
  const tmpJson = `${LEDGER}.${process.pid}.tmp`, tmpMd = `${LEDGER_MD}.${process.pid}.tmp`;
  const fail = (step: string, r: ReturnType<typeof spawnSync>): never => {
    fs.rmSync(tmpJson, { force: true }); fs.rmSync(tmpMd, { force: true });
    process.stderr.write(`${r.stderr?.toString() ?? ""}${r.error ? `${r.error.message}\n` : ""}${step} failed; the ledger and its render are unchanged\n`);
    process.exit(1);
  };
  fs.writeFileSync(tmpJson, JSON.stringify(ledger, null, 2) + "\n");
  const v = spawnSync("bun", [path.join(ROOT, "scripts/lib/validate-ledger.ts"), tmpJson, "--root", ROOT], { stdio: ["ignore", "ignore", "pipe"] });
  if (v.status !== 0) fail("validating the edited ledger", v);
  const r = spawnSync("bash", ["-c", '. "$1" && render_ledger "$2" "$3"', "render", path.join(ROOT, "scripts/lib/render.sh"), tmpJson, tmpMd], { stdio: ["ignore", "ignore", "pipe"] });
  if (r.status !== 0) fail("rendering docs/solidcraft-port-ledger.md", r);
  fs.renameSync(tmpMd, LEDGER_MD);
  fs.renameSync(tmpJson, LEDGER);
  process.stderr.write(`${what}; docs/solidcraft-port-ledger.md re-rendered\n`);
}
function git(repo: string, ...args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case undefined: usage("a subcommand is required");
  case "-h": case "--help": process.stdout.write(USAGE); process.exit(0);
  case "status": {
    const { pos } = parse(rest, []);
    if (pos.length) usage(`unexpected argument: ${pos[0]}`);
    const counts = new Map<string, number>();
    for (const u of ledger.units) counts.set(u.status, (counts.get(u.status) ?? 0) + 1);
    const lines = [
      `pin ${ledger.pin} (${ledger.pinVersion ?? "version unknown"}, ${ledger.pinDate})`,
      `ui.baseline ${ledger.ui?.baseline ?? "none"}`,
      `units ${ledger.units.length}: ${[...counts].map(([s, n]) => `${s} ${n}`).join(", ")}`,
      `pending ${ledger.pending.length}`,
      ...ledger.pending.map((e) => `  ${e.unit}: ${e.what} (seen at ${e.seenAt.slice(0, 12)})`),
      "ported and reconciled rows (status, kind:id, lastReconciled, source):",
      ...ledger.units.filter((u) => u.status === "ported" || u.status === "reconciled")
        .map((u) => `  ${u.status.padEnd(10)} ${`${u.kind}:${u.id}`.padEnd(44)} ${(u.lastReconciled ?? "–").slice(0, 12)}  ${u.source ?? "–"}`),
    ];
    process.stdout.write(lines.join("\n") + "\n");
    break;
  }
  case "set-pin": {
    const { pos, flags } = parse(rest, ["date", "version"]);
    if (pos.length !== 1) usage("set-pin takes one SHA");
    const date = need(flags, "date");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) usage(`--date must be YYYY-MM-DD: ${date}`);
    ledger.pin = sha(pos[0]!, "the pin");
    ledger.pinDate = date;
    ledger.pinVersion = need(flags, "version");
    write(`pin set to ${ledger.pin.slice(0, 12)} (${ledger.pinVersion}, ${date})`);
    break;
  }
  case "set-ui-baseline": {
    const { pos } = parse(rest, []);
    if (pos.length !== 1) usage("set-ui-baseline takes one SHA");
    if (!ledger.ui) refuse("the ledger has no ui block", "add {\"baseline\", \"paths\"} under \"ui\" first");
    ledger.ui.baseline = sha(pos[0]!, "the UI baseline");
    write(`ui.baseline set to ${ledger.ui.baseline.slice(0, 12)}`);
    break;
  }
  case "reconcile": {
    const { pos, flags } = parse(rest, ["head", "note"]);
    if (!pos.length) usage("reconcile needs at least one unit");
    const head = sha(need(flags, "head"), "--head");
    const note = need(flags, "note");
    const rows = findAll(pos);
    for (const u of rows) {
      if (u.status !== "ported" && u.status !== "reconciled") refuse(`${u.kind}:${u.id} is ${u.status}`, "reconcile only ported or reconciled rows; a not_started row is ported with `port`");
    }
    for (const u of rows) { u.status = "reconciled"; u.lastReconciled = head; appendNote(u, head, note); }
    write(`reconciled ${rows.map((u) => `${u.kind}:${u.id}`).join(", ")} at ${head.slice(0, 12)}`);
    break;
  }
  case "advance": {
    const { pos, flags } = parse(rest, ["head", "repo"]);
    if (!pos.length) usage("advance needs at least one unit");
    const head = sha(need(flags, "head"), "--head");
    const repo = need(flags, "repo");
    const rows = findAll(pos);
    const problems: string[] = [];
    for (const u of rows) {
      if (u.status !== "ported" && u.status !== "reconciled") { problems.push(`${u.kind}:${u.id} is ${u.status}`); continue; }
      if (!u.source || !u.lastReconciled) { problems.push(`${u.kind}:${u.id} has no source or lastReconciled to compare`); continue; }
      const file = u.source.replace(/:\d+$/, "");
      // A missing path counts zero commits and would read as unchanged (a typo, or a file moved upstream).
      if (!git(repo, "cat-file", "-e", `${head}:${file}`).ok) { problems.push(`${u.kind}:${u.id}: source ${file} does not exist at ${head.slice(0, 12)} in ${repo}`); continue; }
      if (!git(repo, "merge-base", "--is-ancestor", u.lastReconciled, head).ok) { problems.push(`${u.kind}:${u.id}: ${u.lastReconciled.slice(0, 12)} is not an ancestor of ${head.slice(0, 12)} in ${repo}`); continue; }
      const n = Number(git(repo, "rev-list", "--count", `${u.lastReconciled}..${head}`, "--", file).out || "0");
      if (n > 0) problems.push(`${u.kind}:${u.id}: ${n} commits touch ${file} since ${u.lastReconciled.slice(0, 12)}`);
    }
    if (problems.length) refuse(problems.join("\n"), "read those commits and record a decision with `reconcile`; advance only moves rows whose source did not change");
    for (const u of rows) u.lastReconciled = head;
    write(`advanced ${rows.length} rows to ${head.slice(0, 12)} (no commit to their source files)`);
    break;
  }
  case "port": {
    const { pos, flags } = parse(rest, ["head", "target", "note"]);
    if (pos.length !== 1) usage("port takes one unit");
    const head = sha(need(flags, "head"), "--head");
    const target = need(flags, "target"), note = need(flags, "note");
    const u = find(pos[0]!);
    if (u.status !== "not_started") refuse(`${u.kind}:${u.id} is ${u.status}`, "a ported row changes with `reconcile`; a dropped row is never revived (add a new row)");
    if (!fs.existsSync(path.join(ROOT, target.split("#")[0]!))) refuse(`target ${target.split("#")[0]} does not exist`, "point --target at the file the port lives in");
    u.status = "ported"; u.lastReconciled = head; u.target = target; appendNote(u, head, note);
    write(`ported ${u.kind}:${u.id} at ${head.slice(0, 12)}`);
    break;
  }
  case "pending": {
    const [sub, ...args] = rest;
    if (sub === "add") {
      const { pos } = parse(args, []);
      if (pos.length !== 1) usage("pending add takes one events file");
      const events = JSON.parse(fs.readFileSync(pos[0]!, "utf8")) as PendingEvent[];
      if (!Array.isArray(events) || events.some((e) => !e.unit || !e.what || !/^[0-9a-f]{7,40}$/.test(e.seenAt ?? ""))) refuse(`${pos[0]} is not an array of {unit, what, seenAt}`, "pass the events.json that solidcraft-sync.sh --keep wrote");
      const seen = new Set(ledger.pending.map((e) => `${e.unit}\u0000${e.what}`));
      const fresh = events.filter((e) => !seen.has(`${e.unit}\u0000${e.what}`));
      ledger.pending.push(...fresh.map((e) => ({ unit: e.unit, what: e.what, seenAt: e.seenAt, ...(e.since ? { since: e.since } : {}) })));
      write(`added ${fresh.length} pending events (${events.length - fresh.length} already there)`);
    } else if (sub === "clear") {
      const { pos, flags } = parse(args, ["match"]);
      if (pos.length !== 1) usage("pending clear takes one unit");
      const u = find(pos[0]!);
      const key = `${u.kind}:${u.id}`;
      const keep = ledger.pending.filter((e) => e.unit !== key || (flags.match !== undefined && !e.what.includes(flags.match)));
      const n = ledger.pending.length - keep.length;
      if (n === 0) refuse(`no pending event for ${key}${flags.match ? ` containing "${flags.match}"` : ""}`, "bun scripts/ledger.ts status lists the pending events");
      ledger.pending = keep;
      write(`cleared ${n} pending events of ${key}`);
    } else usage(`unknown pending subcommand: ${sub ?? "(none)"}`);
    break;
  }
  default: usage(`unknown subcommand: ${cmd}`);
}
