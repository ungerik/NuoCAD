// The SketchSolver seam (plan §7). The report shape follows upstream's SolveReport (dof, redundant,
// failing) so a second implementation (the ported LM solver, later) is a drop-in.

import type { SketchModel } from "./model.js";

export interface SolveReport {
  /** "ok": converged; "failed": did not converge or constraints conflict; the positions are then unchanged. */
  readonly status: "ok" | "failed";
  readonly dof: number;
  /** Constraint ids the solver reports as redundant (consistent but adding no rank). */
  readonly redundant: readonly string[];
  /** Constraint ids the solver reports as conflicting. */
  readonly conflicting: readonly string[];
  /** Solver that produced the positions; oracle values that depend on it are tagged with this name. */
  readonly solver: string;
}

export interface SketchSolver {
  /** Solves the model in place (point positions updated on success) and reports. Never throws for a
   *  solvable-or-not sketch; only for a malformed model (unknown ids). */
  solve(model: SketchModel): SolveReport;
}
