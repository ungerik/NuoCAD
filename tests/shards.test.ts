// The suite's split over CI's jobs (tests/shards.ts): nothing is left out, whatever the number of shards.

import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TestSpecification, Vitest } from "vitest/node";
import { isRecordedPart, LONGEST, shardOf, SuiteSequencer, type Shard } from "./shards.js";
import { PARTS as RECORDED, recordings } from "./sessions-recorded.js";

const shards = (count: number): Shard[] => Array.from({ length: count }, (_, i) => ({ index: i + 1, count }));
const PARTS = Object.keys(RECORDED).map((p) => `/repo/tests/sessions-${p}.test.ts`);
const OTHERS = ["sessions", "sketch", "mesh", "bridge", "hole", "words", "ui"].map((f) => `/repo/tests/${f}.test.ts`);
const LONG = LONGEST.map((f) => `/repo/tests/${f}`);
const project = { name: "", config: { sequence: { groupOrder: 0 }, isolate: true } };
const specs = [...OTHERS, ...LONG, ...PARTS].map((moduleId) => ({ moduleId, project }) as unknown as TestSpecification);
/** A sequencer as vitest makes one, for a shard; `times` what an earlier run took, by file. */
const sequencer = (shard?: Shard, times: Readonly<Record<string, number>> = {}) =>
  new SuiteSequencer({ config: { root: "/repo", shard }, cache: { getTestSpecificationResult: (s: TestSpecification) => ({ failed: false, duration: times[s.moduleId] ?? 1 }) } } as unknown as Vitest);

describe("the suite's shards", () => {
  // Value: protects=every recording is checked in exactly one shard and every other test file runs in exactly one, so
  // CI's jobs together are the whole suite; fails_when=the split drops or repeats a recording or a file, or a recorded
  // part is given to one shard only while its recordings are still divided; why_new=the split is new (CI took 10 to 16
  // minutes, 2026-12-22); seam=SuiteSequencer over a stand-in for vitest's context; no_claim=how even the shards are.
  it.each([1, 3, 4, 6, 7])("together run everything once, split in %i", async (count) => {
    expect(shards(count).flatMap((s) => shardOf(recordings, s)).sort()).toEqual([...recordings].sort());
    const runs = await Promise.all(shards(count).map(async (s) => (await sequencer(s).shard(specs)).map((f) => f.moduleId)));
    for (const files of runs) expect(files.filter(isRecordedPart)).toEqual(PARTS);
    expect(runs.flat().filter((f) => !isRecordedPart(f)).sort()).toEqual([...OTHERS, ...LONG].sort());
  });

  // CI's jobs are six (.github/workflows/checks.yml). A file renamed or removed would drop out of the list unnoticed.
  it("hold one of the longest files each, split in 6", async () => {
    const runs = await Promise.all(shards(6).map(async (s) => (await sequencer(s).shard(specs)).map((f) => f.moduleId)));
    expect(runs.map((files) => files.filter((f) => LONG.includes(f)))).toEqual(LONG.map((f) => [f]));
    for (const file of LONGEST) expect(existsSync(new URL(file, import.meta.url)), file).toBe(true);
  });

  it("give the whole suite without a shard", () => {
    expect(shardOf(recordings, null)).toEqual(recordings);
    expect(shardOf(recordings, undefined)).toEqual(recordings);
  });

  // Value: protects=the longest files start first, on a machine that has no times of an earlier run and on one that has;
  // fails_when=they are left to vitest's order, which goes by file size there; why_new=they ran last in CI; seam=as
  // above; no_claim=the order of the other files, which stays vitest's.
  it("start the longest files first, then the recorded sessions'", async () => {
    const sorted = (await sequencer(undefined, { [OTHERS[2]!]: 9 }).sort(specs)).map((f) => f.moduleId);
    expect(sorted.slice(0, LONG.length)).toEqual(LONG);
    expect(sorted.slice(LONG.length, LONG.length + PARTS.length)).toEqual(PARTS);
    expect(sorted[LONG.length + PARTS.length]).toBe(OTHERS[2]);
    expect(sorted).toHaveLength(specs.length);
  });
});
