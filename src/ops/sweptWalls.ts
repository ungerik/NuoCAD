// How many walls a section makes when it is swept or wound, and when a twisted sweep has too many.

import type { ProfileLoop } from "../kernel/types.js";

/** Most walls times turns of a twisted sweep that goes through a boolean (with a body, for its holes, or to join its
 *  profiles): as many as a coil's (coil.ts), since OCCT's boolean takes about 45 ms for each and cannot be stopped
 *  once it runs (100 walls over 4 turns cut at every flank took 18 s, 2026-12-23). One loop swept to a body of its own may
 *  have twice as many. */
const MAX_TOOL_WALLS = 400;

/** The walls a loop makes along one piece of a path, or in one turn: one a curve, and one for each piece of a spline. */
export const wallsOf = (loop: ProfileLoop): number => loop.segments.reduce((n, s) => n + (s.kind === "bezier" ? s.pieces.length : 1), 0);

/** Why profiles of these loops (the walls of each) cannot be swept with this twist along `pieces` pieces of path, or
 *  null. */
export function twistWallsError(loops: readonly number[], pieces: number, twistDeg: number, operation: string): string | null {
  if (twistDeg === 0) return null;
  const alone = operation === "new" && loops.length === 1, curves = loops.reduce((a, b) => a + b, 0);
  const turns = Math.max(1, Math.abs(twistDeg) / 360), most = alone ? 2 * MAX_TOOL_WALLS : MAX_TOOL_WALLS, walls = curves * pieces;
  if (walls * turns <= most) return null;
  return `a twisted sweep of ${curves} profile curves along ${pieces} path curves has ${walls} walls${turns > 1 ? ` over ${+turns.toFixed(2)} turns` : ""}, more than the kernel can work with in reasonable time (${most} walls times turns${alone ? "" : " for one with holes, of several profiles, or joined to, cut from or intersected with a body"}): use a simpler profile, fewer path curves or less twist`;
}
