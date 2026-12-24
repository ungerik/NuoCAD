// A negative distance dimension flips to the other side (upstream #17503, f35909ecb at 578451de: Sketch
// flip_for_negative_dimension): a distance, horizontal or vertical distance, or point-to-line distance typed negative
// moves its free side to the opposite side of its reference at the magnitude, and the dimension keeps the magnitude. A
// length, radius, diameter or arc length is never negative. The step records that it flipped (SketchDecision.flip), so
// a replay flips again from the sketch as it then stands, and an amend to a positive value lets the point stay.

import type { Vec2 } from "../kernel/types.js";
import { coincidentGroups, curveById, pointById, type ConstraintKind, type DimensionKind, type SketchConstraint, type SketchModel } from "./model.js";

/** The dimension kinds a negative value flips. */
export function flipsWhenNegative(k: ConstraintKind): k is Extract<DimensionKind, { kind: "distance" | "distance_x" | "distance_y" | "point_line_distance" }> {
  return k.kind === "distance" || k.kind === "distance_x" || k.kind === "distance_y" || k.kind === "point_line_distance";
}

/** The points a distance that can be turned over is measured between: its two, or its point and its line's ends. Null for a
 *  kind without sides, and for a line that is gone. */
export function endsOf(m: SketchModel, k: DimensionKind): readonly string[] | null {
  if (!flipsWhenNegative(k)) return null;
  if (k.kind !== "point_line_distance") return [k.a, k.b];
  const l = m.curves.find((c) => c.id === k.curve);
  return l?.type === "line" ? [k.point, l.start, l.end] : null;
}

/** How a distance of `kind` runs between its `ends` (endsOf), from its reference to its free side: turned over it runs the
 *  other way, whichever way a line it is measured from is drawn. */
export function runBetween(kind: DimensionKind["kind"], [p, q, r]: readonly Vec2[]): Vec2 {
  const [x, y] = [q![0] - p![0], q![1] - p![1]];
  if (!r) return kind === "distance_x" ? [x, 0] : kind === "distance_y" ? [0, y] : [x, y];
  const [dx, dy] = [r[0] - q![0], r[1] - q![1]], across = (dx * y - dy * x) / (dx * dx + dy * dy);
  return [-dy * across, dx * across];
}

/** Moves the free side of `k` to the opposite side of its reference at `mag`; false when neither side can move (both
 *  fixed) or the kind does not flip. `zeroDrives: false` is how it was until 2026-12-24: a straight distance at zero, which
 *  the sketch then no longer needs a dimension for (SketchDecision.flipAnew). */
export function flipForNegative(m: SketchModel, k: DimensionKind, mag: number, zeroDrives = true): boolean {
  return placeFreeSide(m, k, mag, -1, [], zeroDrives);
}

/** Moves the free side of `k` to `mag` on the side of its reference it is on (`way` 1) or on the opposite one (-1); false as
 *  for flipForNegative. A solve that starts there does not take it past zero, as one may that starts from a much larger
 *  distance. A line whose middle it is by one of the constraints `along` goes with it, one held at an end turns about that,
 *  one measured to its own end grows from the other point, and the middle of one held at both is as fixed: the solve pulls
 *  the middle back to a line that stays. */
export function placeFreeSide(m: SketchModel, k: DimensionKind, mag: number, way: 1 | -1, along: readonly SketchConstraint[], zeroDrives = true): boolean {
  // Points tied by coincident constraints move together and are held together: NuoCAD ties a drawn end to the origin
  // where upstream shares the one point, so an end tied to a fixed point is as held as the point itself.
  const groups = coincidentGroups(m), root = (id: string) => groups.get(id) ?? id;
  const held = new Set(m.constraints.flatMap((c) => (!c.driven && c.kind.kind === "fix" ? [root(c.kind.point)] : [])));
  for (const p of m.points) if (p.fixed) held.add(root(p.id));
  const free = (id: string) => !held.has(root(id));
  const lines = (id: string) => along.flatMap(({ kind }) => {
    const l = kind.kind === "midpoint" && root(kind.point) === root(id) ? m.curves.find((c) => c.id === kind.curve) : undefined;
    return l?.type === "line" ? [l] : [];
  });
  const movable = (id: string) => free(id) && !lines(id).some((l) => !free(l.start) && !free(l.end));
  const at = (id: string) => pointById(m, id).pos, from = new Set(endsOf(m, k)?.map(root));
  const move = (id: string, [x, y]: Vec2) => {
    for (const p of m.points) if (p.id === id || root(p.id) === root(id)) p.pos = [x, y];
  };
  const put = (id: string, pos: Vec2) => {
    const was = at(id);
    move(id, pos);
    for (const l of lines(id)) {
      const ends = [l.start, l.end].filter((end) => free(end) && !from.has(root(end))), by = 2 / ends.length;
      for (const end of ends) move(end, [at(end)[0] + by * (pos[0] - was[0]), at(end)[1] + by * (pos[1] - was[1])]);
    }
    for (const mid of from) for (const l of lines(mid)) {
      const other = root(l.start) === root(id) ? l.end : root(l.end) === root(id) ? l.start : undefined, [x, y] = at(mid);
      if (other && free(other)) move(other, [2 * x - pos[0], 2 * y - pos[1]]);
    }
  };
  const side = (d: number, none: number) => (Math.abs(d) > 1e-9 ? way * Math.sign(d) : none);
  switch (k.kind) {
    case "distance_x":
    case "distance_y": {
      const i = k.kind === "distance_x" ? 0 : 1;
      const set = (id: string, v: number) => {
        const q = at(id);
        put(id, i === 0 ? [v, q[1]] : [q[0], v]);
      };
      if (movable(k.b)) return set(k.b, at(k.a)[i] + side(at(k.b)[i] - at(k.a)[i], -1) * mag), true;
      if (movable(k.a)) return set(k.a, at(k.b)[i] + side(at(k.a)[i] - at(k.b)[i], 1) * mag), true;
      return false;
    }
    case "distance": {
      // At zero both sides are one place, and put there before the solve the points would leave it no direction to move
      // them along.
      if (mag === 0 && zeroDrives) return movable(k.b) || movable(k.a);
      const p = at(k.a), q = at(k.b), d = [q[0] - p[0], q[1] - p[1]], l = Math.sqrt(d[0]! ** 2 + d[1]! ** 2);
      const u: Vec2 = l > 0 ? [d[0]! / l, d[1]! / l] : [1, 0];
      const to = way * mag;
      if (movable(k.b)) return put(k.b, [p[0] + u[0] * to, p[1] + u[1] * to]), true;
      if (movable(k.a)) return put(k.a, [q[0] - u[0] * to, q[1] - u[1] * to]), true;
      return false;
    }
    case "point_line_distance": {
      const l = curveById(m, k.curve);
      if (l.type !== "line") return false;
      const la = at(l.start), lb = at(l.end), d = [lb[0] - la[0], lb[1] - la[1]], len = Math.sqrt(d[0]! ** 2 + d[1]! ** 2);
      if (!(len > 0)) return false;
      const n: Vec2 = [-d[1]! / len, d[0]! / len], p = at(k.point);
      const signed = n[0] * (p[0] - la[0]) + n[1] * (p[1] - la[1]), s = side(signed, -1);
      if (movable(k.point)) {
        const foot: Vec2 = [p[0] - n[0] * signed, p[1] - n[1] * signed];
        return put(k.point, [foot[0] + n[0] * s * mag, foot[1] + n[1] * s * mag]), true;
      }
      if (movable(l.start) && movable(l.end)) {
        const shift = signed - s * mag;
        put(l.start, [la[0] + n[0] * shift, la[1] + n[1] * shift]);
        put(l.end, [lb[0] + n[0] * shift, lb[1] + n[1] * shift]);
        return true;
      }
      return false;
    }
    default:
      return false;
  }
}
