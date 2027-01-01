// sketch.constrainer: every constraint that one or two picked entities could take, as the call that makes it. Follows
// solidcraft's guess in crates/engine/src/cmd/sketch_constraints.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), which picks one of them and adds it. Here the caller
// chooses: the operations layer tries each on a copy of the sketch and ranks them by what they do and how near the
// drawing is to them.

import type { Vec2 } from "../kernel/types.js";
import { curveEnds, dist, lineEnds, pointById, resolvePoint, type SketchCurve, type SketchModel } from "./model.js";
import { extentOf } from "./tries.js";

/** A call that would add a constraint. */
export interface Candidate {
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** The angle between what it holds parallel, square or level and that, in degrees, where it holds a direction. */
  readonly angle?: number;
}

type Entity = { readonly point: string } | { readonly curve: SketchCurve };

/** The picked entities, each a point or a curve; throws for what the sketch does not have. */
export function pickedEntities(m: SketchModel, ids: readonly string[]): Entity[] {
  const found = ids.map((id): Entity => {
    const curve = m.curves.find((c) => c.id === id);
    if (curve) return { curve };
    const point = resolvePoint(m, id);
    if (point === null) throw new RangeError(`no curve or point \`${id}\` in this sketch`);
    return { point };
  });
  const same = (e: Entity) => ("point" in e ? e.point : e.curve.id);
  if (found.length === 2 && same(found[0]!) === same(found[1]!)) throw new RangeError("the two entities are one");
  return found;
}

const DEG = 180 / Math.PI;
const c = (name: string) => `sketch.constraint.${name}`;

/** Every constraint of one line or two entities that the sketch has a command for. */
export function plausible(m: SketchModel, picked: readonly Entity[]): Candidate[] {
  const at = (id: string): Vec2 => pointById(m, id).pos;
  const way = (l: SketchCurve): Vec2 => {
    const [a, b] = lineEnds(m, l);
    return [b[0] - a[0], b[1] - a[1]];
  };
  /** The angle between two directions as lines, 0 to 90 degrees. */
  const between = (u: Vec2, v: Vec2) => Math.atan2(Math.abs(u[0] * v[1] - u[1] * v[0]), Math.abs(u[0] * v[0] + u[1] * v[1])) * DEG;
  const [one, two] = picked;
  if (!one) return [];
  if (!two) {
    if ("point" in one || one.curve.type !== "line") return [];
    const d = way(one.curve);
    return [
      { command: c("horizontal_vertical"), params: { line: one.curve.id, mode: "horizontal" }, angle: between(d, [1, 0]) },
      { command: c("horizontal_vertical"), params: { line: one.curve.id, mode: "vertical" }, angle: between(d, [0, 1]) },
    ];
  }
  if ("point" in one && "point" in two) {
    const points = [one.point, two.point];
    return [
      { command: c("coincident"), params: { a: one.point, b: two.point } },
      { command: c("horizontal_vertical"), params: { points, mode: "horizontal" } },
      { command: c("horizontal_vertical"), params: { points, mode: "vertical" } },
    ];
  }
  if ("point" in one || "point" in two) {
    const point = "point" in one ? one.point : (two as { point: string }).point, curve = "curve" in one ? one.curve : (two as { curve: SketchCurve }).curve;
    return [
      { command: c("coincident"), params: { a: point, b: curve.id } },
      ...(curve.type === "line" ? [{ command: c("midpoint"), params: { point, line: curve.id } }] : []),
      ...("center" in curve && curve.center !== point ? [{ command: c("coincident"), params: { a: point, b: curve.center } }] : []),
    ];
  }
  const a = one.curve, b = two.curve, pair = { a: a.id, b: b.id }, out: Candidate[] = [];
  if (a.type === "line" && b.type === "line") {
    const off = between(way(a), way(b));
    out.push(
      { command: c("parallel"), params: pair, angle: off },
      { command: c("perpendicular"), params: pair, angle: 90 - off },
      { command: c("collinear"), params: pair, angle: off },
      { command: c("equal"), params: pair },
    );
  } else {
    out.push({ command: c("tangent"), params: pair });
    if ("center" in a && "center" in b) out.push({ command: c("concentric"), params: pair });
    if ((a.type === "circle" || a.type === "arc") && (b.type === "circle" || b.type === "arc")) out.push({ command: c("equal"), params: pair });
    const line = a.type === "line" ? a : b.type === "line" ? b : null, round = line === a ? b : a;
    if (line && "center" in round) out.push({ command: c("coincident"), params: { a: round.center, b: line.id } });
  }
  // The two ends nearest each other, and each curve's nearer end on the other curve.
  const ends = (curveEnds(a) ?? []).flatMap((p) => (curveEnds(b) ?? []).map((q) => ({ p, q, d: dist(at(p), at(q)) }))).sort((x, y) => x.d - y.d)[0];
  if (ends && ends.p !== ends.q) out.push({ command: c("coincident"), params: { a: ends.p, b: ends.q } });
  if (ends && !(a.type === "line" && b.type === "line") && a.type !== "ellipse" && b.type !== "ellipse") out.push({ command: c("curvature"), params: pair });
  return out;
}

/** The size the picked entities are judged against: the smaller curve's, or how far two points are apart. */
export function pickedSize(m: SketchModel, picked: readonly Entity[]): number {
  const curves = picked.flatMap((e) => ("curve" in e ? [extentOf(m, e.curve.id)] : []));
  if (curves.length) return Math.min(...curves);
  const points = picked.flatMap((e) => ("point" in e ? [pointById(m, e.point).pos] : []));
  return points.length === 2 ? dist(points[0]!, points[1]!) : 0;
}
