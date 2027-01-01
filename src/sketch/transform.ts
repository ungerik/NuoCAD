// Mirror and Move/Copy, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (entities, copy_through, mirror,
// move_copy, transform_in_place, release_origin_holds, the rotation of axis-tied constraints) onto the sketch model.

import { heldByGroups } from "./groups.js";
import type { Vec2 } from "../kernel/types.js";
import { ellipseAxisLines, ellipseOfAxis } from "./ellipse.js";
import { addArc, addCircle, addConstraint, addEllipse, addLine, addPoint, addSpline, constraintRefs, curveById, curvePoints, ORIGIN, pointById, reflect, resolvePoint, type SketchCurve, type SketchModel } from "./model.js";

/** Within this (mm) a point is on the mirror line, so it is shared rather than copied (upstream TOL * 10). */
const ON_LINE = 1e-6;

/** The curves and points `entities` name (upstream entities): ids of curves, points or `<curve>.start|end|center`. */
export function entitiesOf(m: SketchModel, ids: readonly string[]): { curves: string[]; points: string[] } {
  const curves: string[] = [], points: string[] = [];
  for (const id of ids) {
    if (m.curves.some((c) => c.id === id)) {
      if (!curves.includes(id)) curves.push(id);
      continue;
    }
    const q = resolvePoint(m, id);
    if (!q) throw new RangeError(`unknown sketch entity ${id}`);
    if (!points.includes(q)) points.push(q);
  }
  if (!curves.length && !points.length) throw new RangeError("entities must name sketch curves or points");
  return { curves, points };
}

/**
 * Upstream copy_through: copies of `curves` and the standalone `points` through `f`, connected as the originals are.
 * `keep(q)`: a point that maps onto itself (on a mirror line) is shared rather than copied. `flips`: `f` reverses
 * orientation (a reflection), so a copied arc runs from its mirrored end to its mirrored start. Circles' radii scale by
 * `k`. Returns the new curves in order and the map from each original point to its image.
 */
export function copyThrough(m: SketchModel, curves: readonly string[], points: readonly string[], f: (q: Vec2) => Vec2, flips: boolean, keep: (q: Vec2) => boolean, k: number, construction?: boolean): { made: string[]; map: Map<string, string> } {
  const map = new Map<string, string>();
  const image = (q: string): string => {
    const known = map.get(q);
    if (known) return known;
    const p = pointById(m, q).pos;
    const to = keep(p) ? q : addPoint(m, f(p)).id;
    map.set(q, to);
    return to;
  };
  const made: string[] = [];
  for (const id of curves) {
    const c = curveById(m, id);
    let n: SketchCurve;
    if (c.type === "line") n = addLine(m, image(c.start), image(c.end));
    else if (c.type === "circle") n = addCircle(m, { pos: f(pointById(m, c.center).pos), ref: image(c.center) }, c.r * k);
    // A spline through (or over) the images of its points: the same curve moved, turned or mirrored.
    else if (c.type === "ellipse") n = addEllipse(m, { pos: pointById(m, image(c.center)).pos, ref: image(c.center) }, { pos: pointById(m, image(c.major)).pos, ref: image(c.major) }, c.r * k);
    else if (c.type === "spline") {
      const made = addSpline(m, c.points.map((q) => ({ pos: pointById(m, image(q)).pos, ref: image(q) })), c.control, c.degree, c.periodic, undefined, c.weights);
      // The tangents go along with the points they are at.
      n = c.handles ? { ...made, handles: c.handles.map(image) } : made;
      m.curves[m.curves.length - 1] = n;
    }
    else {
      const [s, e] = flips ? [image(c.end), image(c.start)] : [image(c.start), image(c.end)];
      // `<copy>.start` names the image of the seed's start (upstream copy_through: `reversed` kept, or turned over by a
      // reflection, which runs the arc the other way round: its ends were swapped above to keep it stored anticlockwise).
      n = addArc(m, { pos: pointById(m, image(c.center)).pos, ref: image(c.center) }, { pos: pointById(m, s).pos, ref: s }, { pos: pointById(m, e).pos, ref: e }, flips ? !c.reversed : c.reversed);
    }
    n.construction = construction ?? c.construction;
    if (n.type === "line" && c.type === "line" && c.lineType && n.construction) n.lineType = c.lineType;
    made.push(n.id);
  }
  for (const q of points) image(q);
  return { made, map };
}

/**
 * Upstream mirror: copies of the entities reflected about line `l`, each copied point held symmetric to its original
 * about the line, a point on the line kept on it, and each copied circle or ellipse equal to its original. The line
 * itself is not copied. Returns the copies.
 */
export function mirror(m: SketchModel, ids: readonly string[], l: string): string[] {
  const line = curveById(m, l);
  if (line.type !== "line") throw new RangeError("the mirror must be a straight line of this sketch");
  const a = pointById(m, line.start).pos, b = pointById(m, line.end).pos;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(len > 1e-12)) throw new RangeError("degenerate mirror line");
  const u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const refl = (q: Vec2): Vec2 => reflect(a, b, q);
  const onLine = (q: Vec2) => Math.abs(u[0] * (q[1] - a[1]) - u[1] * (q[0] - a[0])) < ON_LINE;
  const { curves, points } = entitiesOf(m, ids);
  const own = curves.filter((c) => c !== l);
  if (!own.length && !points.length) throw new RangeError("nothing to mirror besides the mirror line");
  const { made, map } = copyThrough(m, own, points, refl, true, onLine, 1);
  for (const [o, n] of map) {
    if (o !== n) addConstraint(m, { kind: "symmetric", a: o, b: n, curve: l });
    // A shared point must stay on the mirror line as the source changes.
    else if (!curvePoints(line).includes(o) && o !== ORIGIN && !m.constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === o && k.kind.curve === l)) addConstraint(m, { kind: "point_on_curve", point: o, curve: l });
  }
  own.forEach((o, i) => {
    // An ellipse too (upstream ties circles only): its symmetric centre and major end leave its radius across free.
    const t = curveById(m, o).type;
    if (t === "circle" || t === "ellipse") addConstraint(m, { kind: "equal", a: o, b: made[i]! });
  });
  return made;
}

/** A turn by `angle` radians about `c`, then a move by `t`. */
export function rigid(c: Vec2, angle: number, t: Vec2): (q: Vec2) => Vec2 {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return (q) => {
    const d: Vec2 = [q[0] - c[0], q[1] - c[1]];
    return [c[0] + d[0] * cos - d[1] * sin + t[0], c[1] + d[0] * sin + d[1] * cos + t[1]];
  };
}

/** `curves` with the ellipse of every axis line in it and the axis lines of every ellipse in it (upstream
 *  with_ellipse_axes): an ellipse moved alone left its axes behind, and the Midpoint and point-on-ellipse holds that tie
 *  them pulled it out of shape. */
export function withEllipseAxes(m: SketchModel, curves: readonly string[]): string[] {
  const out = [...curves];
  for (const l of curves) {
    const e = ellipseOfAxis(m, l);
    if (e !== undefined && !out.includes(e)) out.push(e);
  }
  for (const id of [...out]) {
    const e = curveById(m, id);
    if (e.type !== "ellipse") continue;
    const { major, minor } = ellipseAxisLines(m, e);
    for (const l of [major, minor]) if (l !== undefined && !out.includes(l)) out.push(l);
  }
  return out;
}

/** The points the entities move: their curves' points and the points named. */
export function involvedPoints(m: SketchModel, curves: readonly string[], points: readonly string[]): string[] {
  return [...new Set([...curves.flatMap((c) => curvePoints(curveById(m, c))), ...points])];
}

/**
 * Upstream move_copy without copy (transform_in_place): the entities' points move through the turn and move. A fixed
 * point refuses the move (#16164); the origin does not move, and a point the origin held is let go (#5034). With a turn,
 * the constraints tied to the sketch axes whose points all move turn too (upstream rotate_constraints): horizontal and
 * vertical swap at odd quarter turns and stay at half turns, are removed at any other angle, and a line's angle turns
 * with the line. An ellipse moves with its axis lines and an axis line with its ellipse (withEllipseAxes). Returns the
 * points moved.
 */
export function moveInPlace(m: SketchModel, ids: readonly string[], f: (q: Vec2) => Vec2, angle: number, rotateConstraints: boolean): string[] {
  const { curves: named, points } = entitiesOf(m, ids);
  const curves = withEllipseAxes(m, named);
  const pts = involvedPoints(m, curves, points);
  const fixed = pts.find((q) => q === ORIGIN || m.constraints.some((k) => k.kind.kind === "fix" && k.kind.point === q));
  if (fixed) throw new RangeError(fixed === ORIGIN ? "the sketch origin cannot move" : `point ${fixed} is fixed and cannot move`);
  const moved = new Set(pts.filter((q) => {
    const p = pointById(m, q).pos, to = f(p);
    return Math.hypot(to[0] - p[0], to[1] - p[1]) > 1e-9;
  }));
  // A point the origin held goes where the move takes it.
  m.constraints = m.constraints.filter((k) => !(k.kind.kind === "coincident" && ((k.kind.a === ORIGIN && moved.has(k.kind.b)) || (k.kind.b === ORIGIN && moved.has(k.kind.a)))));
  for (const q of pts) pointById(m, q).pos = f(pointById(m, q).pos);
  if (angle !== 0 && rotateConstraints) turnAxisConstraints(m, new Set(pts), new Set(curves), angle);
  return [...moved];
}

/** Upstream's rotation of axis-tied constraints: see moveInPlace. */
export function turnAxisConstraints(m: SketchModel, pts: ReadonlySet<string>, curves: ReadonlySet<string>, angle: number): void {
  const quarter = angle / (Math.PI / 2), q = Math.round(quarter);
  const exact = Math.abs(quarter - q) < 1e-9, odd = exact && Math.abs(q) % 2 === 1;
  const all = (k: SketchModel["constraints"][number]) => {
    const r = constraintRefs(k.kind);
    return r.points.every((p) => pts.has(p)) && r.curves.every((c) => curves.has(c) || curvePoints(curveById(m, c)).every((p) => pts.has(p)));
  };
  const swap: Record<string, string> = { horizontal: "vertical", vertical: "horizontal", horizontal_points: "vertical_points", vertical_points: "horizontal_points", distance_x: "distance_y", distance_y: "distance_x" };
  // What a group holds stays as it is: ungrouped, it drives again where it holds.
  const held = heldByGroups(m);
  m.constraints = m.constraints.flatMap((k) => {
    if (held.has(k.id) || !all(k)) return [k];
    if (k.kind.kind === "line_angle") {
      let v = k.kind.value + angle;
      while (v > Math.PI) v -= 2 * Math.PI;
      while (v <= -Math.PI) v += 2 * Math.PI;
      return [{ ...k, kind: { ...k.kind, value: v } }];
    }
    // A distance to a circle's edge along x or y turns with the geometry too (3680647ea1).
    if ((k.kind.kind === "point_circle_distance" || k.kind.kind === "circle_distance") && k.kind.axis) {
      if (!exact) return [];
      return odd ? [{ ...k, kind: { ...k.kind, axis: k.kind.axis === "horizontal" ? "vertical" : "horizontal" } }] : [k];
    }
    const to = swap[k.kind.kind];
    if (!to) return [k];
    if (!exact) return [];
    return odd ? [{ ...k, kind: { ...k.kind, kind: to } as typeof k.kind }] : [k];
  });
}
