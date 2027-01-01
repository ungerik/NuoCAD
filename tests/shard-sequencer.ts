// Gives each of CI's shards its test files, and starts the longest first (tests/shards.ts has the rules). For vitest.config.ts
// and scripts/kernel/vitest.config.ts, as `sequence.sequencer` and, for what tests/shard-runner.ts has to know, `globalSetup`.

import { BaseSequencer, type TestProject, type TestSpecification } from "vitest/node";
import { isDivided, isRecordedPart, secondsIn, turnOf, wholeFiles } from "./shards.js";

const everywhere = (f: TestSpecification): boolean => isRecordedPart(f.moduleId) || isDivided(f.moduleId);

export class SuiteSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const to = wholeFiles(files.filter((f) => !everywhere(f)).map((f) => f.moduleId), count);
    return files.filter((f) => everywhere(f) || to.get(f.moduleId) === index);
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    const seconds = new Map(files.map((f) => [f, shard ? secondsIn(shard, f.moduleId) : 0]));
    return (await super.sort(files)).sort((a, b) => seconds.get(b)! - seconds.get(a)! || turnOf(a.moduleId) - turnOf(b.moduleId));
  }
}

/** Vitest's global setup: tells the test files which shard they run in. */
export default function setup(project: TestProject): void {
  const shard = project.vitest.config.shard;
  project.provide("shard", shard ? { index: shard.index, count: shard.count } : null);
}
