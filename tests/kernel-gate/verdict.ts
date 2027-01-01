// What a run of the frozen set came to (scripts/kernel/compare.ts): which tests failed, which results differ, and which
// members of the set did not run. A member that did not run is no agreement, whether it was renamed, removed, skipped, or
// stands in a file that did not start; nor is one that passed without the harness round its kernel.

import path from "node:path";
import type { Moved } from "./compare.js";
import type { FrozenSet } from "./frozen.js";
import { newMethodTally, type MethodTally } from "./pair.js";
import type { GateReport } from "./switch.js";

/** Vitest's own result file, as far as it is read here. */
export interface VitestResult {
  readonly testResults: readonly {
    readonly name: string;
    readonly status: string;
    readonly message: string;
    readonly assertionResults: readonly { readonly fullName: string; readonly status: string; readonly failureMessages?: readonly string[] }[];
  }[];
}

export interface Verdict {
  /** Every member asked for ran and passed, and nothing differs. Without a set: a test passed, and a call was compared. */
  readonly ok: boolean;
  readonly passed: number;
  readonly failed: readonly { readonly file: string; readonly name: string; readonly why: string }[];
  readonly differing: readonly { readonly file: string; readonly name: string; readonly differs: string; readonly moved: Moved }[];
  /** Members of the set that did not run, as `file: title`. */
  readonly notRun: readonly string[];
  /** Members that passed and that no report of the harness names, as `file: title`: nothing of them was compared. */
  readonly notCompared: readonly string[];
  /** Files asked for that hold no member of the set: mistyped, or none of the gate's. */
  readonly noMember: readonly string[];
  /** Test files that did not start: vitest skips their tests and fails none. */
  readonly filesFailed: readonly { readonly file: string; readonly message: string }[];
  readonly methods: Readonly<Partial<Record<string, MethodTally>>>;
}

/** Vitest's result file joins the parts of a title with a space. */
const plain = (title: string): string => title.replaceAll(" > ", " ");

/** `set`: null for a run of every test, of which none is a member that has to run. `files`: the test files asked for; none,
 *  for the whole set. `exit`: how vitest's process ended. */
export function verdictOf(set: FrozenSet | null, result: VitestResult, reports: readonly GateReport[], files: readonly string[], root: string, exit: number | null): Verdict {
  const all = result.testResults.flatMap((f) => f.assertionResults.map((t) => ({ file: path.relative(root, f.name), ...t })));
  const differing = reports.flatMap((r) => r.tests.filter((t) => t.differs).map((t) => ({ file: r.file, name: t.name, differs: t.differs!, moved: t.moved ?? "geometry" })));
  const failed = all.filter((t) => t.status === "failed").map((t) => ({
    file: t.file,
    name: t.fullName,
    why: differing.find((d) => d.file === t.file && plain(d.name) === plain(t.fullName))?.differs ?? t.failureMessages?.[0] ?? "",
  }));
  const filesFailed = result.testResults.filter((f) => f.status === "failed" && !f.assertionResults.some((t) => t.status === "failed")).map((f) => ({ file: path.relative(root, f.name), message: f.message }));

  const ran = new Set(all.filter((t) => t.status === "passed" || t.status === "failed").map((t) => `${t.file}: ${plain(t.fullName)}`));
  const names = (f: string, file: string) => file.includes(path.normalize(f));
  const asked = (file: string) => !files.length || files.some((f) => names(f, file));
  const members = [
    ...Object.entries(set?.tests ?? {}).flatMap(([file, tests]) => Object.keys(tests).map((name) => [file, name] as const)),
    // Every check of a session: one of them alone may reach the methods the session is in the set for.
    ...Object.values(set?.checks ?? {}).flatMap((byFile) => Object.entries(byFile).flatMap(([file, names]) => names.map((name) => [file, name] as const))),
  ];
  const wanted = members.filter(([file]) => asked(file));
  const noMember = files.filter((f) => set && !members.some(([file]) => names(f, file)));
  const notRun = wanted.filter(([file, name]) => !ran.has(`${file}: ${plain(name)}`)).map(([file, name]) => `${file}: ${name}`);

  const reported = new Set(reports.flatMap((r) => r.tests.map((t) => `${r.file}: ${t.name}`))), passed = new Set(all.filter((t) => t.status === "passed").map((t) => `${t.file}: ${plain(t.fullName)}`));
  const notCompared = wanted.filter(([file, name]) => passed.has(`${file}: ${plain(name)}`) && !reported.has(`${file}: ${name}`)).map(([file, name]) => `${file}: ${name}`);

  const methods: Partial<Record<string, MethodTally>> = {};
  for (const r of reports) {
    for (const [m, t] of Object.entries(r.tallies)) {
      const sum = (methods[m] ??= newMethodTally());
      for (const k of Object.keys(sum) as (keyof MethodTally)[]) sum[k] = k === "worst" ? Math.max(sum[k], t[k]) : sum[k] + t[k];
    }
  }
  const compared = Object.values(methods).some((t) => t!.calls > 0);
  const count = all.filter((t) => t.status === "passed").length;
  const ok = exit === 0 && !failed.length && !differing.length && !filesFailed.length && !notRun.length && !notCompared.length && !noMember.length && (set ? wanted.length > 0 : count > 0 && compared);
  return { ok, passed: count, failed, differing, notRun, notCompared, noMember, filesFailed, methods };
}
