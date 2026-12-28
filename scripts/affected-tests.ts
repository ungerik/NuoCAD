#!/usr/bin/env -S node --import tsx
// Runs the vitest files a change can affect, for use while working (`scripts/test.sh --affected`): what differs from the
// merge base with origin/main in the working tree, committed or not, new files included.
//
// Vitest finds the test files that import a changed file, over any number of steps (what `vitest related` does; its
// `--changed` passes over the old name of a renamed file). It cannot see a file that a test opens by its path or a
// program that a test starts, so tests/affected.ts lists those. A changed file that neither knows runs the full suite.
//
//   node --import tsx scripts/affected-tests.ts [--since <ref>] [--list]
//
// --list prints the choice and runs nothing. Exit 0 ok (also when no test is affected, which it says) · 1 a test failed ·
// 2 usage.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createVitest, type TestSpecification, type Vitest } from "vitest/node";
import { choose, type Choice } from "../tests/affected.js";
import { buildViewerHtml } from "./lib/mcpAppViewer.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const USAGE = "usage: scripts/test.sh --affected [--since <ref>] [--list]";
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 2 ** 20, stdio: ["ignore", "pipe", "pipe"] });
/** A path as git writes it: from the repository's root, with forward slashes. */
const nameOf = (file: string) => path.relative(ROOT, file).replaceAll("\\", "/");
const paths = (out: string) => out.split("\0").filter(Boolean);
const say = (line: string) => process.stderr.write(`${line}\n`);

function usage(problem?: string): never {
  if (problem) say(problem);
  say(USAGE);
  process.exit(2);
}

/** What differs from the merge base of `since` and HEAD in the working tree, new files included; a renamed file under both
 *  names. */
function changedSince(since: string): string[] {
  const base = git("merge-base", since, "HEAD").trim();
  return [...new Set([...paths(git("diff", "--name-only", "--no-renames", "-z", base)), ...paths(git("ls-files", "--others", "--exclude-standard", "-z"))])].sort();
}

/** The test files that import `file`, by vitest's module graph, which the first call builds and the run then reuses. */
async function importing(vitest: Vitest, file: string): Promise<TestSpecification[]> {
  vitest.config.related = [path.join(ROOT, file)];
  try {
    return await vitest.getRelevantTestSpecifications();
  } finally {
    delete vitest.config.related;
  }
}

/** What the agents' live 3D view is bundled from; nothing when no source changed. When it cannot be built (a half-finished
 *  edit), every changed source counts as part of it, so that its tests run and show the error. */
async function viewerFiles(changed: readonly string[]): Promise<string[]> {
  if (!changed.some((f) => f.startsWith("src/"))) return [];
  const files = new Set<string>();
  try {
    await buildViewerHtml((f) => files.add(nameOf(f)));
  } catch {
    return changed.filter((f) => f.startsWith("src/"));
  }
  return [...files];
}

function report(choice: Choice, changed: readonly string[], total: number): void {
  say(`affected tests: ${changed.length} changed file${changed.length === 1 ? "" : "s"} since the merge base`);
  if (choice.full) {
    say(`FULL SUITE (${total} test files), because of:`);
    for (const why of choice.full.slice(0, 10)) say(`  ${why}`);
    if (choice.full.length > 10) say(`  and ${choice.full.length - 10} more`);
    return;
  }
  say(`${choice.tests.size} of ${total} test files:`);
  for (const [test, because] of [...choice.tests].sort()) say(`  ${test}  ← ${because.slice(0, 3).join(", ")}${because.length > 3 ? ` and ${because.length - 3} more` : ""}`);
  if (choice.unread.length) say(`no test reads: ${choice.unread.slice(0, 10).join(", ")}${choice.unread.length > 10 ? ` and ${choice.unread.length - 10} more` : ""}`);
}

let since = "origin/main";
let list = false;
for (let args = process.argv.slice(2); args.length; args = args.slice(1)) {
  if (args[0] === "--list") list = true;
  else if (args[0] === "--since" && args[1]) (since = args[1]), (args = args.slice(1));
  else if (args[0] === "--help" || args[0] === "-h") say(USAGE), process.exit(0);
  else usage(args[0] === "--since" ? "--since takes a commit, branch or tag" : `unknown argument: ${args[0]}`);
}
let changed: string[];
try {
  changed = changedSince(since);
} catch (e) {
  usage(`no merge base of HEAD with ${since}: ${String((e as { stderr?: string }).stderr ?? e).trim().split("\n")[0]}`);
}

if (!changed.length) {
  say(`NO TEST RAN: nothing differs from the merge base with ${since}. This is no pass; scripts/test.sh --all runs every test.`);
  process.exit(0);
}
// As vitest's command line sets them for every test, before Vite reads them.
process.env.TEST = process.env.VITEST = "true";
process.env.NODE_ENV ??= "test";
// Without vitest's own triggers for the full suite, which take the plugin's package.json for the repository's
// (EVERYTHING in tests/affected.ts stands in for them).
const vitest = await createVitest("test", { root: ROOT, watch: false, reporters: ["dot"], forceRerunTriggers: [] });
let failed = false;
try {
  const all = await vitest.getRelevantTestSpecifications();
  const choice = await choose(changed, {
    tests: all.map((s) => nameOf(s.moduleId)),
    exists: (f) => existsSync(path.join(ROOT, f)),
    // Vitest's own list of what its configuration was read from; tests/affected.ts names these files too.
    config: (vitest.vite.config.configFileDependencies ?? []).map(nameOf),
    viewer: await viewerFiles(changed),
    importing: async (file) => (await importing(vitest, file)).map((s) => nameOf(s.moduleId)),
  });
  report(choice, changed, all.length);
  const specs = choice.full ? all : all.filter((s) => choice.tests.has(nameOf(s.moduleId)));
  if (list) say("--list: nothing ran");
  else if (!specs.length) say("NO TEST RAN: no test is affected. This is no pass; scripts/test.sh --all runs every test.");
  else {
    await vitest.standalone(); // starts the reporters
    const r = await vitest.runTestSpecifications(specs, specs.length === all.length);
    failed = r.unhandledErrors.length > 0 || r.testModules.length < specs.length || r.testModules.some((m) => !m.ok());
    // Vitest counts a skipped test (no Chrome, no Electron) as ok, and a file of nothing else too.
    const skips = r.testModules.map((m) => ({ name: nameOf(m.moduleId), count: [...m.children.allTests("skipped")].length })).filter((m) => m.count);
    if (skips.length) say(`skipped here, so not tested: ${skips.map((m) => `${m.count} in ${m.name}`).sort().join(", ")}`);
    const ran = r.testModules.filter((m) => m.state() !== "skipped").length;
    if (!failed && !ran) say("NO TEST RAN: every chosen test is skipped here. This is no pass.");
    else if (!failed) say(`${choice.full ? "the full suite passed: " : ""}${ran} of ${all.length} test files passed. Before a pull request, scripts/test.sh --all runs every test and check.`);
  }
} finally {
  await vitest.close();
}
process.exit(failed ? 1 : 0);
