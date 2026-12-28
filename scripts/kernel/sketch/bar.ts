// What the sketch solver gate counts by (docs/kernel-gate-ks0.md, "Fixed before the run"): committed before the first
// comparison of the two solvers, so that no result is reached by choosing what counts. A change to a number here after
// that commit is named in the report.

/** How far a solved sketch may miss one of its own constraints, and how far a fully constrained sketch may come out from where
 *  it did. The app holds the solver's answers against the same measure. */
export { TOLERANCE_EXTENT_MM, TOLERANCE_MM, toleranceOf } from "../../../src/sketch/constraint-error.js";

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
