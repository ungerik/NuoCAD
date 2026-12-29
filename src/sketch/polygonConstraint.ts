// sketch.constraint.polygon (upstream crates/engine/src/cmd/sketch_constraints.rs c_polygon, 578451de): the lines of a
// closed chain become a regular polygon. Every side is made equal to the next, and every corner is put on one new
// construction circle about the corners' centroid, of their mean distance from it.

import { addCircle, addConstraint, coincidentGroups, curveById, pointById, type SketchConstraint, type SketchModel } from "./model.js";

/** The fewest and most lines the constraint takes (upstream). */
export const MIN_POLYGON_LINES = 3;
export const MAX_POLYGON_LINES = 200;

/** The circle about the corners' centroid, of their mean distance from it. */
function circleOfCorners(m: SketchModel, corners: readonly string[]): { center: [number, number]; r: number } {
  const pts = corners.map((q) => pointById(m, q).pos);
  const c: [number, number] = [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
  // sqrt, not Math.hypot: the radius is recorded in the step, and hypot's last bit differs between JavaScript engines
  // (bun's recorder and node's tests), so a recording would not record the same again.
  const r = pts.reduce((s, q) => s + Math.sqrt((q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2), 0) / pts.length;
  return { center: c, r: Math.max(r, 1e-6) };
}

/** Puts a recorded polygon's circle `id` about its corners as they stand when the step replays, as the step did when it
 *  landed (upstream runs the command again): started at its recorded size it would pull a drawing made larger since back
 *  to that. Corners an earlier change took leave it as recorded. */
export function followCorners(m: SketchModel, id: string, constraints: readonly SketchConstraint[]): void {
  const circle = m.curves.find((c) => c.id === id);
  const corners = constraints.flatMap(({ kind: k }) => (k.kind === "point_on_curve" && k.curve === id ? [k.point] : []));
  if (circle?.type !== "circle" || !corners.length || !corners.every((q) => m.points.some((p) => p.id === q))) return;
  const { center, r } = circleOfCorners(m, corners);
  pointById(m, circle.center).pos = center;
  circle.r = r;
}

/** Adds the constraints and the construction circle; the constraint ids (equals first, then the corners' holds). */
export function constrainPolygon(m: SketchModel, lines: readonly string[]): { circle: string; constraints: string[] } {
  if (lines.length < MIN_POLYGON_LINES || lines.length > MAX_POLYGON_LINES) throw new RangeError(`lines must list ${MIN_POLYGON_LINES} to ${MAX_POLYGON_LINES} lines of a closed chain`);
  if (new Set(lines).size !== lines.length) throw new RangeError("a line is listed twice");
  // A corner is a point or a group of points held together (NuoCAD ties ends with coincident constraints where upstream
  // shares one point); one point of each group goes on the circle, so no hold is redundant.
  const group = coincidentGroups(m);
  const corners = new Map<string, string>();
  for (const id of lines) {
    const l = curveById(m, id);
    if (l.type !== "line") throw new RangeError("the polygon must be made of lines");
    for (const q of [l.start, l.end]) {
      const root = group.get(q) ?? q;
      if (!corners.has(root)) corners.set(root, q);
    }
  }
  // One loop: every corner joins exactly two of the lines, and walking from line to line through the corners reaches
  // them all (as many corners as lines alone lets a triangle with a line hanging off a corner through).
  const at = new Map<string, string[]>();
  for (const id of lines) {
    const l = curveById(m, id);
    if (l.type !== "line") continue;
    for (const q of [l.start, l.end]) at.set(group.get(q) ?? q, [...(at.get(group.get(q) ?? q) ?? []), id]);
  }
  const reached = new Set<string>([lines[0]!]);
  for (const todo = [lines[0]!]; todo.length > 0; ) {
    const l = curveById(m, todo.pop()!);
    if (l.type !== "line") continue;
    for (const q of [l.start, l.end]) for (const next of at.get(group.get(q) ?? q)!) if (!reached.has(next)) reached.add(next), todo.push(next);
  }
  if (corners.size !== lines.length || [...at.values()].some((ls) => ls.length !== 2) || reached.size !== lines.length) throw new RangeError("the lines must form one closed chain");
  const { center, r } = circleOfCorners(m, [...corners.values()]);
  const circle = addCircle(m, { pos: center }, r);
  circle.construction = true;
  const constraints: string[] = [];
  for (let i = 0; i + 1 < lines.length; i++) constraints.push(addConstraint(m, { kind: "equal", a: lines[i]!, b: lines[i + 1]! }).id);
  for (const q of corners.values()) constraints.push(addConstraint(m, { kind: "point_on_curve", point: q, curve: circle.id }).id);
  return { circle: circle.id, constraints };
}
