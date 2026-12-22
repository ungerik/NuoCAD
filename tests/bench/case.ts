// One BenchCAD case with every check it has, for `scripts/test.sh --bench`: tests/bench/run.ts starts this file once per
// case, in a process of its own with a time limit, since a boolean that does not return cannot be stopped from inside.
// NUOCAD_BENCH_CASE names the record.

import { describe, it } from "vitest";
import { CHECKS, type CheckKind } from "../sessions-recorded.js";
import { casesIn, CORE, describeCase, describeScorer, OPTIONAL, recordingOf } from "./checks.js";

const id = process.env["NUOCAD_BENCH_CASE"] ?? "";
const dir = [CORE, OPTIONAL].find((d) => casesIn(d).includes(id));
if (!dir) throw new Error(`NUOCAD_BENCH_CASE names no case: ${JSON.stringify(id)}`);
const file = recordingOf(dir, id);

describeCase(dir, id);
// The recorded-session checks, which every session in tests/sessions/ gets. Every case is made from a calls file, so
// each kind applies.
describe("recorded session", () => {
  for (const kind of Object.keys(CHECKS) as CheckKind[]) it(CHECKS[kind].title, () => CHECKS[kind].run(file));
});
describe("scorer", () => describeScorer(id));
