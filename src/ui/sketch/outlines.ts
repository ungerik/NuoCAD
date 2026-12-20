// Outlines of the shapes the CREATE tools preview while drawing, ported from ui-egui tools.rs (polygon_outline,
// preview_sketch's slot, 3-point rectangle and circle cases) and sketch_create.rs tangent_arc_preview. Each returns
// sketch-coordinate polylines in the same orientation the command will draw, or null where the command would refuse.

import { edgePolygon, leavingDir, polygonCorners, slotCentrePointCentres, slotOverallCentres, tangentArcCentre, tangentStart } from "../../ops/sketchops";
import { circumcircle, type SketchModel } from "../../sketch/model";
import { arcPoints, type P2 } from "../../sketch/geom";

/** The polygon a polygon tool draws from its first click `a` to the cursor `e` with `sides` sides, closed (upstream
 *  polygon_outline): inscribed and circumscribed about `a`, or an edge polygon on the side from `a` to `e`. */
export function polygonOutline(cmd: string, a: P2, e: P2, sides: number): P2[] | null {
  const dist = Math.hypot(e[0] - a[0], e[1] - a[1]);
  if (!(dist > 1e-9) || !Number.isInteger(sides) || sides < 3 || sides > 200) return null;
  const half = Math.PI / sides, toward = Math.atan2(e[1] - a[1], e[0] - a[0]);
  let at: { c: P2; rv: number; start: number } | null;
  if (cmd === "sketch.polygon.inscribed") at = { c: a, rv: dist, start: toward };
  else if (cmd === "sketch.polygon.circumscribed") at = { c: a, rv: dist / Math.cos(half), start: toward + half };
  else if (cmd === "sketch.polygon.edge") at = edgePolygon(a, e, sides);
  else return null;
  if (!at) return null;
  const corners = polygonCorners(at.c, at.rv, at.start, sides);
  const out = [...corners, corners[0]!];
  return out.every((q) => q.every(Number.isFinite)) ? out : null;
}

/** A straight slot with round-end centres `c0` and `c1` and width `w`, closed. */
export function slotOutline(c0: P2, c1: P2, w: number): P2[] | null {
  const len = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);
  if (!(len > 1e-9) || !(w > 1e-9)) return null;
  const t = Math.atan2(c1[1] - c0[1], c1[0] - c0[0]), h = w / 2;
  return [...arcPoints(c1, h, t - Math.PI / 2, t + Math.PI / 2), ...arcPoints(c0, h, t + Math.PI / 2, t + (3 * Math.PI) / 2), [c1[0] + h * Math.sin(t), c1[1] - h * Math.cos(t)]];
}

/** The arc centres a slot tool's first two clicks stand for: the centres themselves, the overall ends moved in by half the
 *  width, or the middle and one end (whose mirror is the other). */
export function slotCentres(cmd: string, a: P2, b: P2, w: number): [P2, P2] | null {
  if (cmd === "sketch.slot.center_point") return slotCentrePointCentres(a, b);
  return cmd === "sketch.slot.overall" ? slotOverallCentres(a, b, w) : [a, b];
}

/** A slot's width for the third click `e`: twice its distance from the line through the first two (at least 1e-3 mm). */
export function slotWidthAt(a: P2, b: P2, e: P2): number {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(len > 1e-12)) return 1e-3;
  return Math.max(1e-3, (2 * Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0]))) / len);
}

/** A 3-point rectangle: the first edge `a` to `b`, the opposite edge through `c`, closed; null on a degenerate one. */
export function rectangle3Outline(a: P2, b: P2, c: P2): P2[] | null {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(len > 1e-9)) return null;
  const n: P2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
  const w = (c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1];
  if (!(Math.abs(w) > 1e-9)) return null;
  return [a, b, [b[0] + n[0] * w, b[1] + n[1] * w], [a[0] + n[0] * w, a[1] + n[1] * w], a];
}

/** A rectangle from corner `a` to `e` with its corners rounded by `r`, closed; null when `r` does not fit. */
export function roundedOutline(a: P2, e: P2, r: number): P2[] | null {
  const lo: P2 = [Math.min(a[0], e[0]), Math.min(a[1], e[1])], hi: P2 = [Math.max(a[0], e[0]), Math.max(a[1], e[1])];
  if (!(r > 0) || 2 * r >= Math.min(hi[0] - lo[0], hi[1] - lo[1])) return null;
  const q = Math.PI / 2;
  return [
    ...arcPoints([hi[0] - r, lo[1] + r], r, -q, 0),
    ...arcPoints([hi[0] - r, hi[1] - r], r, 0, q),
    ...arcPoints([lo[0] + r, hi[1] - r], r, q, 2 * q),
    ...arcPoints([lo[0] + r, lo[1] + r], r, 2 * q, 3 * q),
    [hi[0] - r, lo[1]],
  ];
}

/** The circle through three places, closed; null when they are collinear. */
export function circle3Outline(a: P2, b: P2, c: P2): P2[] | null {
  const cc = circumcircle(a, b, c);
  return cc ? arcPoints(cc.center, cc.r, 0, 2 * Math.PI) : null;
}

/** Whether a tangent arc can start at point `start` of the sketch: the end of a drawn line or arc there (upstream
 *  tangent_arc_starts_at, #10653). */
export function tangentArcStartsAt(m: SketchModel, start: string | undefined): boolean {
  if (!start || start.includes(":") || !m.points.some((q) => q.id === start)) return false;
  return tangentStart(m, start) !== null;
}

/** The arc sketch.arc.tangent would draw from point `start` to `end` (upstream tangent_arc_preview); null where the
 *  command would refuse. */
export function tangentArcOutline(m: SketchModel, start: string, end: P2): P2[] | null {
  if (!tangentArcStartsAt(m, start)) return null;
  const from = tangentStart(m, start)!;
  const s = m.points.find((q) => q.id === from.point)!.pos;
  const dir = leavingDir(m, from.curve, from.point);
  const t = dir && tangentArcCentre(dir, s, end);
  if (!t) return null;
  const r = Math.hypot(s[0] - t.center[0], s[1] - t.center[1]);
  const a0 = Math.atan2(s[1] - t.center[1], s[0] - t.center[0]), a1 = Math.atan2(end[1] - t.center[1], end[0] - t.center[0]);
  const ccwSpan = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return arcPoints(t.center, r, a0, t.ccw ? a0 + ccwSpan : a0 - (2 * Math.PI - ccwSpan));
}
