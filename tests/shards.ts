// How the suite is divided over CI's jobs. CI runs `vitest run --shard=<i>/<n>`, a job per shard
// (.github/workflows/checks.yml, and kernel-occt.yml for the kernel module's own checks); without --shard everything runs,
// as ever.
//
// Vitest's own split keeps a file whole, and a file's tests run one after another: whole, one long file sets the length of
// the shard that got it, however many shards there are. So the long files go to every shard, and each runs its share of them:
//
//   the recorded sessions' (tests/sessions-<part>.test.ts)   of the recordings (tests/sessions-recorded.ts)
//   the longest of the others (LONGEST)                      of the tests
//   the kernel module's own checks (*.check.ts), all         of the tests
//
// Every other file runs whole in one shard. What is known to take long goes out by its time (tests/shard-times.ts), the
// longest first, each to the shard that has the least by then: first the long tests and recordings of the divided files, by
// name, then the whole files. The other tests of a divided file go round, one in n.
//
// Nobody has to enter a new test or a new file anywhere: what has no time there counts as a short one. Times that no longer
// fit, or whose test or file is gone, only make the shards less even; scripts/shard-times.ts writes them anew. A whole file
// that turns out far longer than the others is entered in LONGEST. Each shard works out the split for itself, so it may hang on
// nothing but the files of the commit.
//
// The rules are here; tests/shard-sequencer.ts gives each shard its files and their order, tests/shard-runner.ts leaves out
// the tests that are the other shards'. This file imports nothing that runs: every test file's worker loads it.

import type {} from "vitest";
import { TIMES, type Times } from "./shard-times.js";

export interface Shard {
  /** From 1. */
  readonly index: number;
  readonly count: number;
}

declare module "vitest" {
  interface ProvidedContext {
    /** The shard this run is, null for the whole suite. */
    shard: Shard | null;
    /** In place of tests/shard-times.ts, for tests/fixtures/shards/. */
    times?: Times;
  }
}

const nameOf = (file: string): string => file.split(/[\\/]/).at(-1)!;

/** The recorded sessions' test files, which every shard runs. */
export const isRecordedPart = (file: string): boolean => /^sessions-[\w-]+\.test\.ts$/.test(nameOf(file)) && /[\\/]/.test(file);

/** The longest of the other test files, longest first (measured in CI on 2027-01-01: 240 to 46 seconds). Each shard runs its
 *  share of their tests, in a process without the others: a test in one of these files builds on no other test of it. A file
 *  that starts a browser stays whole (browser-live-view, 88 seconds): every shard would start one, and on a busy machine the
 *  browser is at times not there before the time limit. */
export const LONGEST: readonly string[] = [
  "sweep-twist", "thread", "compare", "fillet-features", "mesh-compare", "thread-start", "dxf-fuzz", "sessions", "shell", "ui-helix", "coil-sketch",
].map((name) => `${name}.test.ts`);

/** The longest of the kernel module's own checks, longest first (on the build with the address sanitizer, 2027-01-01). */
export const LONGEST_CHECKS: readonly string[] = ["reads", "cases", "rounds", "runtimes", "surfaces"].map((name) => `${name}.check.ts`);

/** Whether every shard runs the file, on its share of the tests. */
export const isDivided = (file: string): boolean => LONGEST.includes(nameOf(file)) || file.endsWith(".check.ts");

/** Whether the file starts a browser, which stays whole (LONGEST). Two of them go to one shard only when every shard has one. */
const startsBrowser = (file: string): boolean => /^browser-.*\.test\.ts$/.test(nameOf(file));

/** What a file takes that is not in tests/shard-times.ts, in seconds: 0.8 on average (2027-01-01), and the time to load it. */
const SHORT = 1;
/** What the short tests of a divided file take a shard, in seconds, about. */
const SHORT_TESTS = 5;

/** What a whole file takes, in seconds. A file divided when it was measured has the times of its long tests. */
function secondsOf(file: string, times: Times): number {
  const known = times[nameOf(file)] ?? SHORT;
  return typeof known === "number" ? known : Object.values(known).reduce((sum, t) => sum + t, 0);
}

interface Portion {
  readonly key: string;
  readonly seconds: number;
  readonly browser?: boolean;
}

/** Gives out `portions`, the longest first, each to the shard that has the least by then, from what each has already
 *  (`load`, which it adds to). Returns each one's shard, from 1, by key. */
function giveOut(portions: readonly Portion[], load: number[]): Map<string, number> {
  const browsers = load.map(() => 0), to = new Map<string, number>();
  for (const { key, seconds, browser } of [...portions].sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const before = (a: number, b: number): boolean => (browser && browsers[a] !== browsers[b] ? browsers[a]! < browsers[b]! : load[a]! < load[b]!);
    const at = load.reduce((best, _, i) => (before(i, best) ? i : best), 0);
    load[at]! += seconds;
    if (browser) browsers[at]!++;
    to.set(key, at + 1);
  }
  return to;
}

/** The shard of each long test or recording of the divided files, by file and name, and the seconds each shard has of them. */
function longTests(count: number, times: Times): { to: Map<string, number>; load: number[] } {
  const load = Array.from({ length: count }, () => 0);
  const portions = Object.entries(times).flatMap(([file, tests]): Portion[] =>
    typeof tests === "number" || !(isDivided(file) || isRecordedPart(`/${file}`)) ? [] : Object.entries(tests).map(([name, seconds]) => ({ key: `${file}\n${name}`, seconds })));
  return { to: giveOut(portions, load), load };
}

/** The shard of each of `files`, the ones that run whole, by path. */
export function wholeFiles(files: readonly string[], count: number, times: Times = TIMES): Map<string, number> {
  // The short tests of the divided files are not counted: they go round, about as many seconds to each shard.
  return giveOut(files.map((file) => ({ key: file, seconds: secondsOf(file, times), browser: startsBrowser(file) })), longTests(count, times).load);
}

/** What a shard has to do of a file, in seconds: by this its files start, the longest first. Of a divided file that is the
 *  shard's long tests and about the time of its short ones. */
export function secondsIn(shard: Shard, file: string, times: Times = TIMES): number {
  const name = nameOf(file);
  if (!isDivided(file) && !isRecordedPart(file)) return secondsOf(file, times);
  const { to } = longTests(shard.count, times), known = times[name];
  const long = Object.entries(typeof known === "object" ? known : {}).filter(([test]) => to.get(`${name}\n${test}`) === shard.index);
  return long.reduce((sum, [, t]) => sum + t, SHORT_TESTS);
}

/** When a file starts in a run of the whole suite, and among files that take a shard equally long (secondsIn): the longest
 *  first. Without the times of an earlier run vitest starts the largest files first, and the recorded sessions' are a few
 *  lines long: they would run last, one worker each. */
export function turnOf(file: string): number {
  const long = [...LONGEST, ...LONGEST_CHECKS], at = long.indexOf(nameOf(file));
  return at >= 0 ? at : isRecordedPart(file) ? long.length : long.length + 1;
}

/** A shard's share of `items` of the file `of`. One that is known to take long, by what `named` calls it, has its shard from
 *  its time. Of the others it is one of every `count` in a row, so neighbours of a kind (the surface recordings) are spread out.
 *  From one such row to the next the place moves on by one: of a list that alternates between short and long tests (the demos'
 *  in tests/sessions.test.ts) every second shard would otherwise get all the long ones. Of another file a shard takes
 *  others: a list that is longest at its start, and a recording that is long in every part, do not go to the same shard each
 *  time. */
export function shardOf<T>(items: readonly T[], shard: Shard | null | undefined, of = "", named: (item: T) => string = String, times: Times = TIMES): T[] {
  if (!shard) return [...items];
  const { to } = longTests(shard.count, times), file = nameOf(of), from = [...file].reduce((sum, c) => sum + c.charCodeAt(0), 0);
  let i = -1;
  return items.filter((item) => {
    const long = to.get(`${file}\n${named(item)}`);
    if (long) return long === shard.index;
    i++;
    return (i + Math.floor(i / shard.count) + from) % shard.count === shard.index - 1;
  });
}
