// References to what an earlier call made (docs/plans/2026-11-21-agent-interface.md, stage 5: one resolver for recorded
// sessions and batches): a string `$<n>` is the step id call n made (its result's `feature`), `$<n>.<path>` a value of its
// result (`$2.created.curves.0`), and in the name of a copy or a face made of step ids `$<n>` stands for each
// (`{step: "$6", role: "$6~3:top"}`) and `${<n>.<path>}` for a value, as a step a builder generated
// (`"${1.generated.body:<id>}:<id>:+x"`, a face of a linked design). src/runtime/record.ts and DesignOps.batch share it.

/** `$<n>` inside a name: a step id is followed there by `~` (a pattern's copy) or `:` (a role of the step's). */
const WITHIN = /\$(\d+)(?=[~:])/g;
/** `${<n>.<path>}` inside a name: a value of call n's result. */
const VALUE_WITHIN = /\$\{(\d+)\.([^}]+)\}/g;

/** A copy of `v` with each `$<n>[.<path>]` string replaced by what call n answered. Throws, naming the reference, for a
 *  call that is not an earlier one that landed (`results[n]` null or absent) or a path its result does not have. */
export function substituteRefs(v: unknown, results: readonly (Record<string, unknown> | null)[]): unknown {
  if (typeof v === "string") {
    const m = /^\$(\d+)(?:\.(.+))?$/.exec(v);
    const landed = (n: string) => results[Number(n)] ?? (() => { throw new Error(`${v} names call ${n}, which is not an earlier call that landed`); })();
    const valueAt = (n: string, path: string): unknown => {
      let x: unknown = landed(n);
      for (const k of path.split(".")) x = x !== null && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined;
      if (x === undefined) throw new Error(`${v}: call ${n}'s result has no ${path}`);
      return x;
    };
    if (!m) return /\s/.test(v) ? v : v.replace(VALUE_WITHIN, (_, n: string, path: string) => String(valueAt(n, path))).replace(WITHIN, (_, n: string) => String(landed(n)["feature"]));
    return m[2] ? valueAt(m[1]!, m[2]) : landed(m[1]!)["feature"];
  }
  if (Array.isArray(v)) return v.map((x) => substituteRefs(x, results));
  // The steps of a component.edit_in_place are another design's, and name one another: that edit reads them when it runs.
  // So do the edits of a sketch.group.open.
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (k === "steps" && Object.hasOwn(v, "expected_definition")) || (k === "edits" && Object.hasOwn(v, "group")) ? x : substituteRefs(x, results)]));
  return v;
}
