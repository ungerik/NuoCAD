// Gives each of CI's shards its test files, and starts the longest first (tests/shards.ts has the rules). For vitest.config.ts
// and scripts/kernel/vitest.config.ts, as `sequence.sequencer` and, for what tests/shard-runner.ts has to know, `globalSetup`.

import { BaseSequencer, type TestProject, type TestSpecification } from "vitest/node";
import { isDivided, isRecordedPart, turnOf } from "./shards.js";

const everywhere = (f: TestSpecification): boolean => isRecordedPart(f.moduleId) || isDivided(f.moduleId);

export class SuiteSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    return [...files.filter(everywhere), ...(await super.shard(files.filter((f) => !everywhere(f))))];
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return (await super.sort(files)).sort((a, b) => turnOf(a.moduleId) - turnOf(b.moduleId));
  }
}

/** Vitest's global setup: tells the test files which shard they run in. */
export default function setup(project: TestProject): void {
  const shard = project.vitest.config.shard;
  project.provide("shard", shard ? { index: shard.index, count: shard.count } : null);
}
