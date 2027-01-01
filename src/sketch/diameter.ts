// Whether a dimension shows a radius or a diameter: a circle's or an arc's, or the distance of a point or a line from a
// construction line, which stands for a turned part's axis. Ported from solidcraft's toggle_diameter in
// crates/engine/src/cmd/sketch_constraints.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md).
//
// Where NuoCAD differs: upstream rewrites the dimension's parameter (`2 * (e)`), and refuses while anything else reads
// it. Here the dimension's own step keeps the value and the expression it was given, and the switch is the factor 2 or
// 1/2 on what that step says (SketchConstraint.scaled, as sketch.transform's): nothing else that reads the parameter
// changes, and the dimension goes on following it.

import { scaledTolerance } from "./annotation.js";
import { scaledDimension } from "./groups.js";
import { curveById, type SketchConstraint, type SketchModel } from "./model.js";

/** Whether `c` shows a diameter; null for a dimension that can show only one of the two, or that is none. */
export function showsDiameter(m: SketchModel, c: SketchConstraint): boolean | null {
  const k = c.kind;
  switch (k.kind) {
    case "diameter": return true;
    case "radius": return curveById(m, k.curve).type === "ellipse" ? null : false;
    case "point_line_distance": return k.across === true ? true : curveById(m, k.curve).construction ? false : null;
    default: return null;
  }
}

/** The dimension `id` with the convention asked for; null when it has it already. Throws where it has no choice. */
export function withDiameter(m: SketchModel, id: string, diameter: boolean): SketchConstraint | null {
  const c = m.constraints.find((x) => x.id === id);
  if (!c) throw new RangeError(`no constraint \`${id}\` in this sketch`);
  const now = showsDiameter(m, c);
  if (now === null) throw new RangeError(`\`${id}\` is no dimension that shows a radius or a diameter: a circle's or an arc's does, and a point's or a line's distance from a construction line`);
  if (now === diameter) return null;
  if (c.tolerance && "fit" in c.tolerance) throw new RangeError(`\`${id}\` has the fit ${c.tolerance.fit}, which stands for other limits at another size: take the tolerance away first (sketch.dimension_tolerance)`);
  const factor = diameter ? 2 : 0.5, k = c.kind;
  const tolerance = c.tolerance ? { tolerance: scaledTolerance(c.tolerance, (v) => v * factor) } : {};
  const grown = c.driven ? { ...c, kind: { ...k, value: (k as { value: number }).value * factor } as SketchConstraint["kind"] } : scaledDimension(c, factor);
  const g = grown.kind as Extract<SketchConstraint["kind"], { value: number }>;
  const kind: SketchConstraint["kind"] =
    g.kind === "radius" || g.kind === "diameter" ? { kind: diameter ? "diameter" : "radius", curve: g.curve, value: g.value }
    : g.kind === "point_line_distance" ? { kind: g.kind, point: g.point, curve: g.curve, value: g.value, ...(diameter ? { across: true as const } : {}) }
    : g;
  const { scaled, ...rest } = grown;
  return { ...rest, ...tolerance, kind, ...(scaled !== undefined && scaled !== 1 ? { scaled } : {}) };
}
