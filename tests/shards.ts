// How the suite is divided over CI's jobs. CI runs `vitest run --shard=<i>/<n>`, a job per shard
// (.github/workflows/checks.yml, and kernel-occt.yml for the kernel module's own checks); without --shard everything runs,
// as ever.
//
// Vitest's own split keeps a file whole, and a file's tests run one after another: whole, one long file sets the length of
// the shard that got it, however many shards there are. So the long files go to every shard, and each runs its share of them:
//
//   the recorded sessions' (tests/sessions-<part>.test.ts)   of the recordings (tests/sessions-recorded.ts)
//   the longest of the others (LONGEST)                      of the tests, one in n
//   the kernel module's own checks (*.check.ts), all         of the tests, one in n
//
// Every other file runs whole in one shard, by vitest's split. So nobody has to enter a new test or a new file anywhere: one
// that turns out long is entered in LONGEST to make the shards even again.
//
// The rules are here; tests/shard-sequencer.ts gives each shard its files and their order, tests/shard-runner.ts leaves out
// the tests that are the other shards'. This file imports nothing that runs: every test file's worker loads it.

import type {} from "vitest";

export interface Shard {
  /** From 1. */
  readonly index: number;
  readonly count: number;
}

declare module "vitest" {
  interface ProvidedContext {
    /** The shard this run is, null for the whole suite. */
    shard: Shard | null;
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

/** When a file starts: the longest first. Without the times of an earlier run, as on every CI machine, vitest starts the
 *  largest files first, and the recorded sessions' are a few lines long: they would run last, one worker each. */
export function turnOf(file: string): number {
  const long = [...LONGEST, ...LONGEST_CHECKS], at = long.indexOf(nameOf(file));
  return at >= 0 ? at : isRecordedPart(file) ? long.length : long.length + 1;
}

/** A shard's share of `items`, one of every `count` in a row, so neighbours of a kind (the surface recordings) are spread out.
 *  From one such row to the next the place moves on by one: of a list that alternates between short and long tests (the demos'
 *  in tests/sessions.test.ts) every second shard would otherwise get all the long ones. Of another file `of` a shard takes
 *  others: a list that is longest at its start, and a recording that is long in every part, do not go to the same shard each
 *  time. */
export function shardOf<T>(items: readonly T[], shard: Shard | null | undefined, of = ""): T[] {
  if (!shard) return [...items];
  const from = [...nameOf(of)].reduce((sum, c) => sum + c.charCodeAt(0), 0);
  return items.filter((_, i) => (i + Math.floor(i / shard.count) + from) % shard.count === shard.index - 1);
}
