// References to what an earlier call made (docs/plans/2026-11-21-agent-interface.md, stage 5: one resolver for recorded
// sessions and batches): a string `$<n>` is the step id call n made (its result's `feature`), `$<n>.<path>` a value of its
// result (`$2.created.curves.0`). src/runtime/record.ts and PilotCadOps.batch share it.

/** A copy of `v` with each `$<n>[.<path>]` string replaced by what call n answered. Throws, naming the reference, for a
 *  call that is not an earlier one that landed (`results[n]` null or absent) or a path its result does not have. */
export function substituteRefs(v: unknown, results: readonly (Record<string, unknown> | null)[]): unknown {
  if (typeof v === "string") {
    const m = /^\$(\d+)(?:\.(.+))?$/.exec(v);
    if (!m) return v;
    const r = results[Number(m[1])];
    if (!r) throw new Error(`${v} names call ${m[1]}, which is not an earlier call that landed`);
    if (!m[2]) return r["feature"];
    let x: unknown = r;
    for (const k of m[2].split(".")) x = x !== null && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined;
    if (x === undefined) throw new Error(`${v}: call ${m[1]}'s result has no ${m[2]}`);
    return x;
  }
  if (Array.isArray(v)) return v.map((x) => substituteRefs(x, results));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substituteRefs(x, results)]));
  return v;
}
