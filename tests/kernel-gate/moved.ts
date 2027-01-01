// What moved between two modules, sorted for a person to read (scripts/kernel/moved.ts).

import type { Verdict } from "./verdict.js";

/** What compare.ts writes with --json, as far as it is read here. */
export type Compared = Pick<Verdict, "ok" | "passed" | "failed" | "differing" | "notRun" | "notCompared" | "filesFailed" | "methods">;

const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** So many tests are shown with what differs in them; the rest by name. */
const SHOWN = 20;

export function sorted(v: Compared): { readonly text: string; readonly ok: boolean } {
  const out: string[] = [];
  const names = v.differing.filter((d) => d.moved === "names"), beyond = v.differing.filter((d) => d.moved === "geometry");
  const within = Object.entries(v.methods).filter(([, t]) => t && t.identical < t.values).map(([m, t]) => ({ m, t: t! })).sort((a, b) => b.t.worst - a.t.worst);
  const calls = Object.values(v.methods).reduce((n, t) => n + (t?.calls ?? 0), 0);
  out.push(`Compared in the frozen set: ${counted(calls, "call")} of the kernel; ${counted(v.passed, "test")} passed.`, "");
  if (!v.differing.length && !within.length) out.push("**Nothing moved:** every number is the same bit for bit.");
  const list = (title: string, found: typeof v.differing) => {
    out.push(`**${title}:** ${found.length ? `in ${counted(found.length, "test")}` : "none"}.`, "");
    for (const d of found.slice(0, SHOWN)) out.push(`- \`${d.file}\`: ${d.name}`, "", ...d.differs.split("\n").slice(0, 16).map((l) => `      ${l.slice(0, 300)}`), "");
    for (const d of found.slice(SHOWN)) out.push(`- \`${d.file}\`: ${d.name}`);
  };
  if (v.differing.length || within.length) {
    list("Names, on the same geometry", names);
    list("Geometry beyond the tolerance, or another answer", beyond);
    // A call that differs counts in its method's line too, with a share above 1.
    out.push(`**Geometry within the tolerance:** ${within.length ? "numbers that are not the same bit for bit, by operation." : "none."}`, "");
    if (within.length) out.push("| Operation | Numbers | Not the same bits | Largest share of the tolerance |", "| --- | --- | --- | --- |");
    for (const { m, t } of within) out.push(`| ${m} | ${t.values} | ${t.values - t.identical} | ${t.worst.toExponential(1)} |`);
  }
  // Tests that failed for another reason than a difference, and what was not compared at all.
  const differs = new Set(v.differing.map((d) => `${d.file}: ${d.name.replaceAll(" > ", " ")}`));
  const broken = [
    ...v.failed.filter((t) => !differs.has(`${t.file}: ${t.name.replaceAll(" > ", " ")}`)).map((t) => `failed: \`${t.file}\`: ${t.name}: ${t.why.split("\n")[0]!.slice(0, 300)}`),
    ...v.filesFailed.map((f) => `did not start: \`${f.file}\`: ${f.message.split("\n")[0]!.slice(0, 300)}`),
    ...v.notRun.map((t) => `did not run: ${t}`),
    ...v.notCompared.map((t) => `ran, but nothing of it was compared: ${t}`),
  ];
  if (broken.length) out.push("", "**Not compared:**", "", ...broken.map((b) => `- ${b}`));
  return { text: out.join("\n"), ok: v.ok };
}
