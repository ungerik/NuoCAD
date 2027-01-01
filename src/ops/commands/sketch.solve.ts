// sketch.solve (upstream solidcraft 578451de, crates/engine/src/schema/sketch_session.rs SolveResult): a sketch's solver
// status in a few fields. The reply is PR #23's (src/sketch/inspect.ts solvedReport, answered by DesignOps with #23's
// checks: ownChecks); this definition gives it its schemas. It does not solve again: every edit and finish already
// solved the sketch, so it reports the last solve.

import { defineCommand } from "../registry.js";
import { array, integer, nullable, object, oneOf, optional, sketchRef, string, text } from "../schema.js";

export const sketchSolve = defineCommand({
  id: "sketch.solve",
  effects: "read-only",
  summary: "The sketch's solver status: solved or failed, degrees of freedom, the conflicting and redundant constraints, and how many profiles it has.",
  params: object({ sketch: optional(sketchRef("the sketch's sketch.create stepId or its name; default the open sketch (refused when none is open)")) }),
  result: object({
    status: oneOf(["solved", "failed"], "upstream's values: the last solve converged without conflicts, or did not"),
    dof: nullable(integer(), "degrees of freedom left (0: fully constrained); null when the solve failed"),
    failing: array(text(), {}, "the constraints the solver names as conflicting"),
    reason: optional(string("why the last solve failed, where that is no conflict: its solution misses the constraints in `failing`, or the solver could not answer")),
    redundant: array(text(), {}, "constraints that hold but add nothing"),
    inactive: array(text(), {}, "constraints that hold nothing now: a Smooth (curvature) whose curves no longer share an end"),
    solver: text(undefined, "the solver that produced the positions"),
    profiles: integer("closed regions the sketch has now"),
  }),
  supported: ["sketch (a step id or a name; default the open sketch)"],
  rejected: [
    "solving again: every edit and finish already solved the sketch, so the status is the last entry's",
    "planar_dof and wires_solve (3D sketch curves are not ported)",
    "param_warnings (the warn parameter-check mode is not ported: bad params are refused)",
  ],
  ownChecks: "solveRead",
});
