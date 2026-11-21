// A negative distance dimension flips to the other side (upstream #17503, f35909ecb at 578451de: Sketch
// flip_for_negative_dimension): a distance, horizontal or vertical distance, or point-to-line distance typed negative
// moves its free side to the opposite side of its reference at the magnitude, and the dimension keeps the magnitude. A
// length, radius, diameter or arc length is never negative. The step records that it flipped (SketchDecision.flip), so
// a replay flips again from the sketch as it then stands, and an amend to a positive value lets the point stay.

import type { Vec2 } from "../kernel/types.js";
import { coincidentGroups, curveById, pointById, type DimensionKind, type SketchModel } from "./model.js";

/** The dimension kinds a negative value flips. */
export function flipsWhenNegative(k: DimensionKind): boolean {
  return k.kind === "distance" || k.kind === "distance_x" || k.kind === "distance_y" || k.kind === "point_line_distance";
}

/** Moves the free side of `k` to the opposite side of its reference at `mag`; false when neither side can move (both
 *  fixed) or the kind does not flip. */
export function flipForNegative(m: SketchModel, k: DimensionKind, mag: number): boolean {
  // Points tied by coincident constraints move together and are held together: NuoCAD ties a drawn end to the origin
  // where upstream shares the one point, so an end tied to a fixed point is as held as the point itself.
  const groups = coincidentGroups(m), root = (id: string) => groups.get(id) ?? id;
  const held = new Set(m.constraints.flatMap((c) => (!c.driven && c.kind.kind === "fix" ? [root(c.kind.point)] : [])));
  for (const p of m.points) if (p.fixed) held.add(root(p.id));
  const movable = (id: string) => !held.has(root(id));
  const at = (id: string) => pointById(m, id).pos;
  const put = (id: string, pos: Vec2) => {
    for (const p of m.points) if (p.id === id || root(p.id) === root(id)) p.pos = [pos[0], pos[1]];
  };
  const side = (d: number, none: number) => (Math.abs(d) > 1e-9 ? -Math.sign(d) : none);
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
      const p = at(k.a), q = at(k.b), d = [q[0] - p[0], q[1] - p[1]], l = Math.sqrt(d[0]! ** 2 + d[1]! ** 2);
      const u: Vec2 = l > 0 ? [d[0]! / l, d[1]! / l] : [1, 0];
      if (movable(k.b)) return put(k.b, [p[0] - u[0] * mag, p[1] - u[1] * mag]), true;
      if (movable(k.a)) return put(k.a, [q[0] + u[0] * mag, q[1] + u[1] * mag]), true;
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
