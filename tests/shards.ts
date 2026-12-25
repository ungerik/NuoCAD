// How vitest orders and splits the suite (vitest.config.ts). CI runs `vitest run --shard=<i>/<n>`, a job per shard
// (.github/workflows/checks.yml); without --shard everything runs, as ever.
//
// Vitest's own split keeps a file whole, and the recorded sessions' test files (tests/sessions-<part>.test.ts) are the
// longest by far: whole, one of them would set the length of the shard that got it. So every shard runs each of them on
// its share of the recordings (`shardOf`, called by tests/sessions-recorded.ts), and only the other files are split.
// Vitest splits those by a hash of their names, which can put the longest together, so those are dealt out as well (LONGEST).
//
// Both also start first. Without the times of an earlier run, as on every CI machine, vitest starts the largest files
// first, and the recorded sessions' are a few lines long: the longest files of the suite ran last, one worker each.

import { BaseSequencer, type TestProject, type TestSpecification } from "vitest/node";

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

/** The recorded sessions' test files, which every shard runs. */
export const isRecordedPart = (file: string): boolean => /[\\/]sessions-[\w-]+\.test\.ts$/.test(file);

/** The longest of the other test files, longest first (measured 2026-12-25). A file's tests run one after another, so a shard
 *  takes at least as long as its longest file: one of these goes to each shard. */
export const LONGEST: readonly string[] = ["thread", "sweep-twist", "compare", "thread-start", "fillet-features", "browser-input"].map((name) => `${name}.test.ts`);

const longest = (file: string): number => LONGEST.indexOf(file.split(/[\\/]/).at(-1)!);

/** A shard's share of `items`: every count-th one, so neighbours of a kind (the surface recordings) are spread out. */
export function shardOf<T>(items: readonly T[], shard: Shard | null | undefined): T[] {
  return shard ? items.filter((_, i) => i % shard.count === shard.index - 1) : [...items];
}

export class SuiteSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const long = files.filter((f) => longest(f.moduleId) >= 0).sort((a, b) => longest(a.moduleId) - longest(b.moduleId));
    const others = files.filter((f) => !isRecordedPart(f.moduleId) && longest(f.moduleId) < 0);
    return [...files.filter((f) => isRecordedPart(f.moduleId)), ...shardOf(long, this.ctx.config.shard), ...(await super.shard(others))];
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const turn = (f: TestSpecification) => (longest(f.moduleId) >= 0 ? 0 : isRecordedPart(f.moduleId) ? 1 : 2);
    return (await super.sort(files)).sort((a, b) => turn(a) - turn(b));
  }
}

/** Vitest's global setup: tells the test files which shard they run in. */
export default function setup(project: TestProject): void {
  const shard = project.vitest.config.shard;
  project.provide("shard", shard ? { index: shard.index, count: shard.count } : null);
}
