// The SketchSolver seam (plan §7), which kernel-solver.ts fills with upstream's own solver. The report's shape follows
// upstream's SolveReport (dof, redundant, failing).

import type { Vec2 } from "../kernel/types.js";
import type { SketchModel } from "./model.js";
import type { WireMoves } from "./wire.js";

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
  /** Why a failed solve failed, where that is not a conflict of the constraints named above (kernel-solver.ts): the solution
   *  misses one of them (`conflicting` names those it misses), puts a pattern copy outside the modelling range or has a
   *  place that is no number, or the sketch is too large. A solution with a part of the sketch turned over has none: it
   *  names the constraints that turned as conflicting. */
  readonly reason?: string;
  /** Every later solve of the sketch would fail for the same `reason`, whatever is changed next: a pattern copy outside the
   *  modelling range, or a sketch too large for the solver. An edit whose solve fails so is refused (replay.ts). */
  readonly lasting?: true;
}

export interface SolveOptions {
  /** Points held where they are for this solve only (upstream Hold: the first-picked entity of a constraint
   *  stays put while the second moves). */
  readonly hold?: readonly string[];
  /** Circles whose radius is held for this solve only. */
  readonly holdRadii?: readonly string[];
  /** Temporary targets for this solve only (FreeCAD's drag): points pulled toward a position and circles toward a radius,
   *  met as nearly as the constraints allow. They are never constraints of the sketch: they add no equations to the
   *  degrees of freedom, and a target the constraints cannot meet is not a conflict. */
  readonly toward?: {
    readonly points?: readonly (readonly [string, Vec2])[];
    readonly radii?: readonly (readonly [string, number])[];
    /** The points are the two ends of `line`, grabbed at one spot of it (along it from its start, then across it to its
     *  left, each of its length): where the constraints do not let both ends go there, that spot is what follows. */
    readonly grabbed?: { readonly line: string; readonly spot: Vec2 };
  };
  /** The sketch as it was last solved, for a solver that solves from there what it cannot solve from where the sketch
   *  stands. A caller that knows it gives this function; finding the state costs, so a solver calls it only when it needs
   *  it, and its answer may depend on what it is told. Undefined: there is none. Only for a solve that holds and drags
   *  nothing. */
  readonly solved?: () => SketchModel | undefined;
}

/** What the constraints determine: points with no freedom left, and curves whose points (and radius) are all
 *  determined. Upstream's SolveReport carries these as point_determined / curve_determined. */
export interface Determination {
  readonly points: ReadonlySet<string>;
  readonly curves: ReadonlySet<string>;
}

/** Which coordinates the constraints leave free (NuoCAD's addition to upstream's report): per point that is not
 *  determined, the coordinates whose pinning removes a degree of freedom (a point held on a slanted line has one freedom
 *  and both coordinates free); and the circles and ellipses whose (minor) radius is free. A point or circle absent here has nothing free. */
export interface Freedoms {
  readonly points: ReadonlyMap<string, readonly ("x" | "y")[]>;
  readonly radii: ReadonlySet<string>;
}

/** The solver crashed before and has not started again yet; a retry may find it running. A caller that caches answers by
 *  sketch content caches nothing for this. */
export class SolverRestarting extends Error {}

/** The solver crashed on this solve: it was started again, and the same solve would crash it again. */
export class SolverCrashed extends Error {}

/** The last crash of a solver, for whoever looks into it (sketch.solver_report). */
export interface SolverCrash {
  /** How many there were since the solver was loaded, this one included. */
  readonly count: number;
  /** What happened, in a sentence. */
  readonly what: string;
  /** The text of a file that reproduces it (src/kernel/client/sketch.ts readReproduction): the sketch it was given, what the
   *  solver was doing, and which build it is. */
  readonly file: string;
}

/** What the solve of a sketch's 3D curves came to (upstream WireReport). */
export interface WireSolveReport {
  /** False: the constraints in `failing` cannot hold together, or `reason` says why there is no answer; the curves are then
   *  as they were. */
  readonly ok: boolean;
  /** The degrees of freedom the 3D constraints leave the 3D curves. */
  readonly dof: number;
  readonly failing: readonly string[];
  readonly reason?: string;
}

/** Solves the 3D curves of the model in place, with `moves` taking drawn points toward new places first. Throws RangeError
 *  for a move the 3D constraints do not allow. */
export type SolveWires = (model: SketchModel, moves?: WireMoves) => WireSolveReport;

/** A solve as callers hand it on: SketchSolver.solve, bound, with the solve of the 3D curves beside it. */
export interface Solve {
  (model: SketchModel, options?: SolveOptions): SolveReport;
  readonly wires?: SolveWires;
}

export interface SketchSolver {
  /** Its last crash; null or absent when it had none. */
  readonly crash?: SolverCrash | null;
  /** Solves the model in place (point positions and radii updated on success) and reports. Never throws for a
   *  solvable-or-not sketch; only for a malformed model (unknown ids). */
  solve(model: SketchModel, options?: SolveOptions): SolveReport;
  /** Solves the 3D curves, which the sketch's own solve never reads (upstream solve_wires). */
  solveWires?(model: SketchModel, moves?: WireMoves): WireSolveReport;
  /** Which points and curves the constraints determine, at the model's current (solved) positions. */
  determined?(model: SketchModel): Determination;
  /** Which coordinates and radii are free, at the model's current (solved) positions; only the points and circles
   *  `determined` (when given) did not find determined are probed. */
  freedoms?(model: SketchModel, determined?: Determination): Freedoms;
}
