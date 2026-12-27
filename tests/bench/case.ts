// One BenchCAD case with every check it has, for `scripts/test.sh --bench`: tests/bench/run.ts starts this file once per
// case, in a process of its own with a time limit, since a boolean that does not return cannot be stopped from inside.
// NUOCAD_BENCH_CASE names the record.

import { describe, it } from "vitest";
import { CHECKS, type Check } from "../sessions-recorded.js";
import { casesIn, CORE, describeCase, describeScorer, OPTIONAL, recordingOf } from "./checks.js";

const id = process.env["NUOCAD_BENCH_CASE"] ?? "";
const dir = [CORE, OPTIONAL].find((d) => casesIn(d).includes(id));
if (!dir) throw new Error(`NUOCAD_BENCH_CASE names no case: ${JSON.stringify(id)}`);
const file = recordingOf(dir, id);

describeCase(dir, id);
// The recorded-session checks, as a session in tests/sessions/ gets them: each kind that applies to the recording. Not
// "reopen": it builds the part once more per sketch, which takes a twisted drill past the time limit. The core cases get it
// from tests/sessions-reopen.test.ts; the optional ones were compared by hand when it was written (2026-12-27).
describe("recorded session", () => {
  for (const check of Object.values<Check>(CHECKS)) if (check !== CHECKS.reopen && (!check.when || check.when(file))) it(check.title, () => check.run(file));
});
describe("scorer", () => describeScorer(id));
