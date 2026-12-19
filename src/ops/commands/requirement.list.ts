// requirement.list (NuoCAD's own read; docs/plans/2026-12-16-clearance-requirements.md, requirements.ts): every
// requirement on the path as the last replay found it, with the counts get_state summarises. With `history`, each
// requirement's amends that loosened it, with their reasons and the status it had then ("weakened while failing").

import { defineCommand } from "../registry.js";
import { requirementListParams } from "../requirement-params.js";
import { requirementCounts } from "../requirements.js";
import { array, integer, object, type Schema } from "../schema.js";

/** A requirement as requirements.ts reports it (RequirementVerdict): an object of its fields. */
const verdict: Schema<Record<string, unknown>> = {
  kind: "object",
  optional: false,
  description: "a requirement: step, command, prose, source, status (pass, fail, conflict, unknown, inert), why, a and b ({maker, body}), min_mm, max_mm, allowances_mm, measured, along, nominal_mm, worst_mm, margin_mm, shortest_mm, overlap_mm3, from, to, a_side, b_side; with history, `weakened`",
  check: (v, at) => (v !== null && typeof v === "object" && !Array.isArray(v) ? null : { pointer: at, expected: "an object", got: v }),
  json: () => ({ type: "object", "x-kind": "object" }),
};

export const requirementList = defineCommand({
  id: "requirement.list",
  effects: "read-only",
  summary: "Every requirement of the design and how it stands now (pass, fail, conflict, unknown, inert): the gap measured, the worst gap after the allowances, the margin, the faces closest; with history, each loosening and its reason.",
  params: requirementListParams,
  result: object({
    requirements: array(verdict),
    counts: object({ pass: integer(), fail: integer(), conflict: integer(), unknown: integer(), inert: integer() }),
    revision: integer("the revision the verdicts cover"),
  }),
  supported: ["history (each loosening, its reason and the status it had then)"],
  rejected: [],
  read: (p, doc) => {
    const counts = requirementCounts(doc.state.requirements);
    const requirements = doc.state.requirements.map((v) => {
      const step = doc.folded.requirements?.find((s) => s.stepId === v.step);
      const weakened = Array.isArray(step?.decided?.["weakened"]) ? structuredClone(step.decided["weakened"]) : [];
      return { ...(structuredClone(v) as unknown as Record<string, unknown>), ...(p.history ? { weakened } : {}) };
    });
    return { ok: true, value: { requirements, counts, revision: doc.revision } };
  },
});
