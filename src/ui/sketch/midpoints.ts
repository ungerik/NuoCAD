// A line's midpoint as something to select with no tool out (ui-egui viewport.rs pick_hits, upstream #5159): within
// 8 px of the middle of a line of the open sketch, the midpoint ("MID") is what a hover lights and a click selects, ahead
// of a point held there and of a constraint glyph. Selecting it makes no geometry; Horizontal/Vertical takes several
// of them (or points among them) as `{midpoint: <line>}`, and Coincident one with a point or a curve (sketch_selection.rs
// coincident_operands, #10311). A drag that starts on it moves the point a driving MidPoint holds there, else the line
// (viewport.rs point_at_midpoint, #10510).
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import type { SketchView } from "../../ops/cadops";
import { MAX_ALIGN_POINTS } from "../../ops/sketchops";
import type { SketchCurve } from "../../sketch/model";
import { curveAt, pointAt, type P2, type Projector } from "../../sketch/geom";

/** How near (screen px) the pointer takes a line's midpoint (viewport.rs: `distance < 8.0`). */
export const MID_PICK_PX = 8;

/** The middle of line `id` of the sketch, or null when it is not a line. */
export function lineMidpoint(sk: SketchView, id: string): P2 | null {
  const c = curveAt(sk, id);
  return c ? midpointOf(sk, c) : null;
}

/** The middle of curve `c` of the sketch, or null when it is not a line. */
function midpointOf(sk: SketchView, c: SketchCurve): P2 | null {
  if (c.type !== "line") return null;
  const a = pointAt(sk, c.start), b = pointAt(sk, c.end);
  return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null;
}

/** The line whose midpoint is nearest (x, y) within MID_PICK_PX, with where the midpoint is and how far (px). */
export function lineMidpointAt(sk: SketchView, p: Projector, x: number, y: number, skipLinked = false): { line: string; at: P2; d: number } | null {
  let best: { line: string; at: P2; d: number } | null = null;
  for (const c of sk.curves) {
    if (skipLinked && c.link !== undefined) continue;
    const at = midpointOf(sk, c);
    const s = at && p(at);
    if (!at || !s) continue;
    const d = Math.hypot(s.x - x, s.y - y);
    if (d < MID_PICK_PX && (!best || d < best.d)) best = { line: c.id, at, d };
  }
  return best;
}

/** The point a driving MidPoint constraint holds at the middle of `line`, which a drag from the midpoint moves. */
export function heldMidpoint(sk: SketchView, line: string): string | null {
  const c = sk.constraints.find((k) => !k.driven && k.kind.kind === "midpoint" && k.kind.curve === line);
  return c ? (c.kind as { point: string }).point : null;
}

/** Horizontal/Vertical's points for a selection of 2 to 200 distinct points or midpoints (sketch_selection.rs
 *  alignment_points); null when anything else is among them. */
export function alignmentPoints(sel: readonly { kind: string; id?: string }[]): (string | { midpoint: string })[] | null {
  if (sel.length < 2 || sel.length > MAX_ALIGN_POINTS) return null;
  const points = sel.flatMap((s): (string | { midpoint: string })[] => (s.kind === "skpoint" ? [s.id!] : s.kind === "skmid" ? [{ midpoint: s.id! }] : []));
  return points.length === sel.length && new Set(points.map((p) => JSON.stringify(p))).size === points.length ? points : null;
}
