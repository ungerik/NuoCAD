// The spline tools, ported from ui-egui tools.rs (preview_curve's spline case, undo_spline_point) and sketch_tools.rs
// (periodic_start_snap, run_points, the Spline hint): click fit points; with three distinct points down, a click on the
// first closes the spline smoothly (periodic); right-click or Esc finishes it with the points so far; Backspace takes
// back the last point. The preview is the spline through the points and the cursor (a control spline's with its
// control polygon).

import type { P2 } from "../../sketch/geom";
import { ellipseMinorFromPoint, ellipsePolyline, splinePolyline } from "../../sketch/curves";
import { SPLINE_DEGREE } from "../../sketch/spline";

/** The spline tools and whether each is a control point spline. */
export const SPLINE_TOOLS: Readonly<Record<string, { readonly control: boolean }>> = {
  "sketch.spline.fit_point": { control: false },
  "sketch.spline.control_point": { control: true },
};

export function isSplineTool(cmd: string | null | undefined): boolean {
  return !!cmd && cmd in SPLINE_TOOLS;
}

/** How near (px) a click must land to the first point to close a fit spline (sketch_tools.rs periodic_start_snap). */
export const CLOSE_PX = 8;

/** Whether a click at screen distance `px` from the first of `pts` closes the spline: a fit spline, three distinct
 *  points placed, and the click within CLOSE_PX of the first. */
export function closesSpline(cmd: string, pts: readonly P2[], px: number): boolean {
  if (SPLINE_TOOLS[cmd]?.control !== false || pts.length < 3 || !(px <= CLOSE_PX)) return false;
  return new Set(pts.map((p) => `${p[0]},${p[1]}`)).size >= 3;
}

/** The spline the tool would draw with the cursor at `e` (tools.rs preview_curve): through the points and `e`, closed
 *  round when `closing`. None until there is a point to start from. */
export function splinePreview(cmd: string, pts: readonly P2[], e: P2 | null, closing = false): P2[][] {
  const tool = SPLINE_TOOLS[cmd];
  if (!tool || !pts.length || !e) return [];
  const all = closing ? [...pts, pts[0]!] : pts.at(-1)![0] === e[0] && pts.at(-1)![1] === e[1] ? [...pts] : [...pts, e];
  if (all.length < 2) return [];
  const line = splinePolyline(all, tool.control, SPLINE_DEGREE, closing);
  // A control spline's points lie off its curve: its control polygon shows where they are (NuoCAD's; upstream's
  // preview draws the curve alone).
  return [...(line.length ? [line] : []), ...(tool.control ? [all as P2[]] : [])];
}

/** The command's params for the points placed (sketch_tools.rs run_points): each as its snap, so a click on a point
 *  passes through it; `periodic` when the tool was closed on its first point. */
export function splineParams(cmd: string, args: readonly unknown[], periodic: boolean): Record<string, unknown> {
  return { points: [...args], ...(periodic && SPLINE_TOOLS[cmd]?.control === false ? { periodic: true } : {}) };
}

/** The Ellipse tool's preview with its centre, major end and the cursor on it (tools.rs preview_curve's ellipse): the
 *  ellipse through the cursor, or null where the command refuses (the cursor outside the major span). */
export function ellipseOutline(c: P2, major: P2, q: P2): P2[] | null {
  try {
    return ellipsePolyline(c, major, ellipseMinorFromPoint(c, major, q));
  } catch {
    return null;
  }
}
