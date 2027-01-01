#!/usr/bin/env -S node --import tsx
// Writes tests/shard-times.ts, by which the suite is divided over CI's jobs (tests/shards.ts), from a run of the whole suite.
// Worth doing when the shares of a pull request's run come out uneven again, over several runs: GitHub's machines differ by
// up to a factor of two among themselves. About 10 minutes on a computer with nothing else to do:
//
//   bun run test -- --reporter=json --outputFile=<report.json>
//   node --import tsx scripts/shard-times.ts <report.json>
//
// Exit 0 ok · 2 usage · 3 the report can't be read, or is not of a passed run of every test file.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDivided, isRecordedPart } from "../tests/shards.js";
import type { Times } from "../tests/shard-times.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** What takes less counts as short, in seconds. */
const LONG = 5;

/** What vitest's JSON reporter writes, as far as it is read here. */
export interface Report {
  readonly success: boolean;
  readonly testResults: readonly {
    readonly name: string;
    readonly assertionResults: readonly { readonly ancestorTitles: readonly string[]; readonly title: string; readonly duration?: number | null }[];
  }[];
}

/** The times of what takes `long` seconds or more: a file that runs whole, a test of a divided one by its full name, a
 *  recording by its name in each part of the recorded sessions. */
export function timesOf(report: Report, long = LONG): Times {
  const times: Record<string, number | Record<string, number>> = {};
  const round = (ms: number): number => Math.round(ms / 100) / 10;
  for (const { name, assertionResults } of [...report.testResults].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const by = new Map<string, number>();
    for (const t of assertionResults) {
      // A recording's checks are the tests of a suite of its name (tests/sessions-recorded.ts).
      const key = isRecordedPart(name) ? t.ancestorTitles[1] : isDivided(name) ? [...t.ancestorTitles, t.title].join(" > ") : "";
      if (key !== undefined) by.set(key, (by.get(key) ?? 0) + (t.duration ?? 0));
    }
    const known = [...by].map(([key, ms]) => [key, round(ms)] as const).filter(([, s]) => s >= long);
    if (known.length) times[path.basename(name)] = isRecordedPart(name) || isDivided(name) ? Object.fromEntries(known) : known[0]![1];
  }
  return times;
}

const text = (times: Times, date: string): string => `// What the long test files take, and the long tests and recordings of the divided ones, in seconds: tests/shards.ts divides
// the suite over CI's jobs by it. Written by scripts/shard-times.ts, which says how to measure again; what is not here took
// less than ${LONG} seconds (${date}). Nothing has to be entered by hand.

/** By file name: a whole file's time, or the times of a divided file's long tests, by full name or recording. */
export type Times = Readonly<Record<string, number | Readonly<Record<string, number>>>>;

export const TIMES: Times = ${JSON.stringify(times, null, 2)};
`;

function main(args: readonly string[]): number {
  if (args.length !== 1 || args[0]!.startsWith("-")) {
    console.error("usage: scripts/shard-times.ts <report of `bun run test -- --reporter=json --outputFile=<report>`>");
    return 2;
  }
  let report: Report;
  try {
    report = JSON.parse(readFileSync(args[0]!, "utf8")) as Report;
  } catch (e) {
    console.error(`${args[0]} can't be read: ${(e as Error).message}`);
    return 3;
  }
  const files = readdirSync(path.join(ROOT, "tests"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".test.ts")).length;
  if (!report.success || report.testResults.length < files) {
    console.error(`${args[0]} is not of a passed run of all ${files} test files: the times would be those of a part of the suite`);
    return 3;
  }
  writeFileSync(path.join(ROOT, "tests/shard-times.ts"), text(timesOf(report), new Date().toISOString().slice(0, 10)));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
