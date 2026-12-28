// What the sketch solver gate counts by (docs/kernel-gate-ks0.md, "Fixed before the run"): committed before the first
// comparison of the two solvers, so that no result is reached by choosing what counts. A change to a number here after
// that commit is named in the report.

import type { SketchModel } from "../../../src/sketch/model.js";

/**
 * How far a solved sketch may miss one of its own constraints, and how far a fully constrained sketch may come out from
 * where it did, in mm: upstream's solver accepts a solution at this largest residual (`ACCEPT` in its solver.rs) and
 * NuoCAD connects two points this close (`CONNECT_TOL` in src/sketch/model.ts).
 */
export const TOLERANCE_MM = 1e-6;

/** Past this extent (mm) the tolerance grows with the sketch, one part in 10^9 of it: a coordinate has about 16 digits. */
export const TOLERANCE_EXTENT_MM = 1000;

/** The tolerance for sketch `m`: TOLERANCE_MM, or a part in 10^9 of its largest coordinate where that is more. */
export function toleranceOf(m: SketchModel): number {
  let extent = 0;
  for (const p of m.points) extent = Math.max(extent, Math.abs(p.pos[0]), Math.abs(p.pos[1]));
  return TOLERANCE_MM * Math.max(1, extent / TOLERANCE_EXTENT_MM);
}

/**
 * A point of a fully constrained sketch that is past the tolerance but within this (mm) is reported as "the same place,
 * less exactly": it is what NuoCAD's golden files take for the same place (TOLERANCES.mm in src/ops/player.ts). Farther
 * is "another place". Both miss the bar; the two are listed apart.
 */
export const SAME_PLACE_MM = 1e-4;

/** No single solve of the timing set may take more than this many times as long as with PlaneGCS ... */
export const SINGLE_SOLVE_FACTOR = 5;
/** ... unless it stays under this many milliseconds. */
export const SINGLE_SOLVE_FREE_MS = 20;
/** All sketch solves of the recorded sessions together may take this many times as long as with PlaneGCS. */
export const SESSIONS_FACTOR = 2;

/** One entry of the timing set is solved this many times to warm up, then timed this many times; its time is the median. */
export const TIMING_WARM_UP = 5;
export const TIMING_RUNS = 15;
/** An entry whose timed runs pass this many milliseconds in all stops there, after three at least. */
export const TIMING_LIMIT_MS = 20_000;
