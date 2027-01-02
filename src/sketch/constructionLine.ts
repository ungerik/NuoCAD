// Construction lines placed by what they must meet (upstream crates/engine/src/cmd/sketch_construction.rs): through two points, at
// an angle, parallel or square to a line, tangent to circles and arcs, or halving the angle of two lines. Every solution
// is found first, in an order that never changes, and one of them drawn with the constraints that hold it.
// Upstream's line has no ends unless it is given a length; a NuoCAD sketch line always has two, so a line without a length
// runs across the drawing.

import type { Vec2 } from "../kernel/types.js";
import {
  addConstraint,
  addLineAt,
  addPoint,
  arcAngles,
  centerOf,
  CONNECT_TOL,
  curveById,
  curveEnds,
  curvePoints,
  dist,
  lineEnds,
  ORIGIN,
  pointById,
  radiusOf,
  type ConstraintKind,
  type PointArg,
  type SketchModel,
} from "./model.js";

export const LINE_MODES = ["free", "horizontal", "vertical", "angle", "parallel", "perpendicular", "tangent_external", "tangent_at", "tangent_two", "bisector"] as const;
export type LineMode = (typeof LINE_MODES)[number];
/** The modes whose line starts at `at` in a known direction, so that it may have a length. */
export const LENGTH_MODES: ReadonlySet<LineMode> = new Set(["horizontal", "vertical", "angle", "parallel", "perpendicular"]);
/** The modes that may stand a distance from what they are parallel to. */
export const OFFSET_MODES: ReadonlySet<LineMode> = new Set(["horizontal", "vertical", "parallel"]);
/** The modes that need `curve`, and `curve2` with it. */
export const CURVE_MODES: ReadonlySet<LineMode> = new Set(["parallel", "perpendicular", "tangent_external", "tangent_at", "tangent_two", "bisector"]);
export const SECOND_CURVE_MODES: ReadonlySet<LineMode> = new Set(["tangent_two", "bisector"]);

/** What a construction line is asked to be, its references resolved to ids (an axis to its line) and its angle in radians. */
export interface LineRequest {
  readonly mode: LineMode;
  readonly at: PointArg;
  readonly through?: PointArg;
  readonly curve?: string;
  readonly curve2?: string;
  readonly angle?: number;
  readonly offset?: number;
  readonly length?: number;
  readonly near?: Vec2;
  readonly solution?: number;
  readonly alternate?: boolean;
  readonly construction: boolean;
  /** It runs on past both its points without end. */
  readonly infinite?: boolean;
}

/** One line that meets the request: where it starts and its unit direction. */
export interface LineSolution {
  readonly start: Vec2;
  readonly direction: Vec2;
}

const plus = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + b[0] * k, a[1] + b[1] * k];
const minus = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const perp = (a: Vec2): Vec2 => [-a[1], a[0]];
const unit = (a: Vec2): Vec2 | null => {
  const l = Math.sqrt(a[0] * a[0] + a[1] * a[1]);
  return l > 1e-12 && Number.isFinite(l) ? [a[0] / l, a[1] / l] : null;
};
const off = (s: LineSolution, q: Vec2) => Math.abs(cross(minus(q, s.start), s.direction));

function round(m: SketchModel, id: string): { c: Vec2; r: number } {
  const c = curveById(m, id);
  if (c.type !== "circle" && c.type !== "arc") throw new RangeError("the reference must be a circle or circular arc");
  const r = radiusOf(m, c);
  if (!(r > 1e-9)) throw new RangeError("the reference must be a non-degenerate circle or circular arc");
  return { c: centerOf(m, c), r };
}

/** Whether `q`, on the whole circle, is on the drawn part of it (an arc's ends included). */
function onSweep(m: SketchModel, id: string, q: Vec2): boolean {
  const c = curveById(m, id);
  if (c.type !== "arc") return true;
  const o = centerOf(m, c), [from, to] = arcAngles(m, c), turn = 2 * Math.PI;
  const span = (((Math.atan2(q[1] - o[1], q[0] - o[0]) - from) % turn) + turn) % turn;
  return span <= to - from + 1e-8 || span > turn - 1e-8;
}

/** The end of `id` at `at` and the direction the curve leaves it in, or null. */
function endAt(m: SketchModel, id: string, at: Vec2, leaving: (point: string) => Vec2 | null): { point: string; direction: Vec2 } | null {
  for (const p of curveEnds(curveById(m, id)) ?? []) {
    if (dist(pointById(m, p).pos, at) > 1e-6) continue;
    const direction = leaving(p);
    if (direction) return { point: p, direction };
  }
  return null;
}

/** Every line that meets the request, in upstream's order (construction_line_solutions). `leaving`: the direction `curve`
 *  leaves one of its ends in. */
export function lineSolutions(m: SketchModel, p: LineRequest, leaving: (point: string) => Vec2 | null): LineSolution[] {
  const at = p.at.pos, out: LineSolution[] = [];
  const push = (start: Vec2, d: Vec2) => {
    const direction = unit(d);
    if (direction) out.push({ start, direction });
  };
  const line = (id: string): [Vec2, Vec2] => {
    const c = curveById(m, id);
    if (c.type !== "line") throw new RangeError("the reference must be a straight line");
    return lineEnds(m, c);
  };
  const along = (id: string): { a: Vec2; d: Vec2 } => {
    const [a, b] = line(id), d = unit(minus(b, a));
    if (!d) throw new RangeError("the reference has no direction");
    return { a, d };
  };
  const side = (v: number) => (v < 0 ? -1 : 1);
  switch (p.mode) {
    case "free": push(at, minus(p.through!.pos, at)); break;
    case "horizontal": push([at[0], p.offset === undefined ? at[1] : side(at[1]) * p.offset], [1, 0]); break;
    case "vertical": push([p.offset === undefined ? at[0] : side(at[0]) * p.offset, at[1]], [0, 1]); break;
    case "angle": push(at, [Math.cos(p.angle!), Math.sin(p.angle!)]); break;
    case "perpendicular": push(at, perp(along(p.curve!).d)); break;
    case "parallel": {
      const { a, d } = along(p.curve!);
      if (p.offset === undefined) push(at, d);
      else {
        const n = perp(d), origin = plus(a, n, side(dot(n, minus(at, a))) * p.offset);
        push(plus(origin, d, dot(minus(at, origin), d)), d);
      }
      break;
    }
    case "bisector": {
      const u = along(p.curve!), v = along(p.curve2!), k = cross(u.d, v.d);
      if (Math.abs(k) < 1e-9) throw new RangeError("the two lines must intersect");
      const origin = plus(u.a, u.d, cross(minus(v.a, u.a), v.d) / k);
      push(origin, plus(u.d, v.d));
      push(origin, minus(u.d, v.d));
      break;
    }
    case "tangent_at": {
      const c = curveById(m, p.curve!);
      if (c.type === "circle" || c.type === "arc") {
        const { c: o, r } = round(m, c.id), radial = unit(minus(at, o));
        if (!radial) throw new RangeError("the point must differ from the centre");
        const q = plus(o, radial, r);
        if (onSweep(m, c.id, q)) push(q, perp(radial));
      } else {
        const end = endAt(m, c.id, at, leaving);
        if (!end || c.type === "line") throw new RangeError("pick a point on a circle or arc, or an end of an open spline");
        push(pointById(m, end.point).pos, end.direction);
      }
      break;
    }
    case "tangent_external": {
      const { c, r } = round(m, p.curve!), d = dist(at, c);
      if (d <= r + 1e-9) throw new RangeError("the point must be outside the circle or arc");
      const u = unit(minus(at, c))!, ratio = r / d, rise = Math.sqrt(Math.max(1 - ratio * ratio, 0));
      for (const s of [1, -1]) {
        const contact = plus(c, plus([u[0] * ratio, u[1] * ratio], perp(u), s * rise), r);
        if (onSweep(m, p.curve!, contact)) push(at, minus(contact, at));
      }
      break;
    }
    case "tangent_two": {
      if (p.curve === p.curve2) throw new RangeError("choose two different curves");
      const a = round(m, p.curve!), b = round(m, p.curve2!), d = dist(a.c, b.c), u = unit(minus(b.c, a.c));
      if (!u) throw new RangeError("concentric curves have no unique common tangent");
      for (const sign of [1, -1]) {
        const k = (a.r - sign * b.r) / d;
        if (Math.abs(k) > 1 + 1e-12) continue;
        const near = Math.min(Math.max(k, -1), 1), rise = Math.sqrt(Math.max(1 - near * near, 0));
        for (const s of [1, -1]) {
          const n = plus([u[0] * near, u[1] * near], perp(u), s * rise), q1 = plus(a.c, n, a.r), q2 = plus(b.c, n, sign * b.r);
          // From the first curve to the second, so that the drawn line reaches both.
          if (onSweep(m, p.curve!, q1) && onSweep(m, p.curve2!, q2)) push(q1, dist(q1, q2) > CONNECT_TOL ? minus(q2, q1) : perp(n));
        }
      }
      break;
    }
  }
  const lines = out.filter((s, i) => i === 0 || !(Math.abs(cross(out[i - 1]!.direction, s.direction)) < 1e-9 && off(out[i - 1]!, s.start) < 1e-8));
  if (!lines.length) throw new RangeError("no construction line satisfies these inputs");
  return lines;
}

/** Which of the solutions the request picks: `solution` by its place, `near` the line nearest that point, `alternate` the
 *  second; else the first (upstream construction_line_choice). */
export function chosenLine(lines: readonly LineSolution[], p: LineRequest): number {
  if (p.solution !== undefined) {
    if (p.solution >= lines.length) throw new RangeError(`\`solution\` is outside the available solutions: there ${lines.length === 1 ? "is 1" : `are ${lines.length}`} (the first is 0)`);
    return p.solution;
  }
  if (p.near !== undefined) return lines.reduce((best, s, i) => (off(s, p.near!) < off(lines[best]!, p.near!) ? i : best), 0);
  return p.alternate === true ? Math.min(1, lines.length - 1) : 0;
}

/** How far a line without a length runs: from side to side of the drawing with the line's start in it, 10 mm at least. */
function acrossDrawing(m: SketchModel, start: Vec2): number {
  let [x0, y0, x1, y1] = [start[0], start[1], start[0], start[1]];
  const grow = (q: Vec2, r = 0) => ((x0 = Math.min(x0, q[0] - r)), (y0 = Math.min(y0, q[1] - r)), (x1 = Math.max(x1, q[0] + r)), (y1 = Math.max(y1, q[1] + r)));
  const used = new Set(m.curves.flatMap(curvePoints));
  for (const q of m.points) if (used.has(q.id)) grow(q.pos);
  for (const c of m.curves) if (c.type === "circle" || c.type === "ellipse") grow(centerOf(m, c), c.r);
  return Math.max(Math.hypot(x1 - x0, y1 - y0), 10);
}

/**
 * Draws the construction line the request asks for (upstream run): the line, from its start, and the constraints that hold
 * it where it was found. Returns how many lines met the request, and which was drawn.
 */
export function drawConstructionLine(m: SketchModel, p: LineRequest, leaving: (point: string) => Vec2 | null): { line: string; solutions: number; solution: number } {
  const lines = lineSolutions(m, p, leaving), pick = chosenLine(lines, p), chosen = lines[pick]!;
  let ref = p.at.ref;
  if (p.offset !== undefined || p.mode === "tangent_two" || p.mode === "bisector") ref = undefined;
  else if (p.mode === "tangent_at") {
    if (ref !== undefined && dist(p.at.pos, chosen.start) > 1e-6) throw new RangeError("the referenced point must lie on the curve");
    ref ??= endAt(m, p.curve!, chosen.start, leaving)?.point;
  }
  const behind = p.near !== undefined && dot(minus(p.near, chosen.start), chosen.direction) < 0;
  const direction: Vec2 = behind && p.mode !== "tangent_external" && p.mode !== "tangent_two" ? [-chosen.direction[0], -chosen.direction[1]] : chosen.direction;
  const end: PointArg = p.mode === "free" ? p.through! : { pos: plus(chosen.start, direction, p.length ?? acrossDrawing(m, chosen.start)) };
  const l = addLineAt(m, { pos: chosen.start, ...(ref !== undefined ? { ref } : {}) }, end);
  l.construction = p.construction;
  if (p.infinite) l.lineType = "infinite";
  const start = l.start, id = l.id;
  const held: ConstraintKind | null =
    p.mode === "horizontal" || p.mode === "vertical" ? { kind: p.mode, curve: id }
    : p.mode === "angle" ? { kind: "line_angle", curve: id, value: Math.atan2(direction[1], direction[0]) }
    : p.mode === "parallel" || p.mode === "perpendicular" ? { kind: p.mode, a: id, b: p.curve! }
    : p.mode.startsWith("tangent_") ? { kind: "tangent", a: id, b: p.curve! }
    : null;
  if (held) addConstraint(m, held);
  if (p.length !== undefined) addConstraint(m, { kind: "length", curve: id, value: p.length });
  if (p.mode === "tangent_two") addConstraint(m, { kind: "tangent", a: id, b: p.curve2! });
  if (p.offset !== undefined) {
    addConstraint(m, p.mode === "parallel" ? { kind: "point_line_distance", point: start, curve: p.curve!, value: p.offset } : { kind: p.mode === "horizontal" ? "distance_y" : "distance_x", a: ORIGIN, b: start, value: p.offset });
  }
  if (p.mode === "tangent_at") {
    const c = curveById(m, p.curve!);
    const on = curvePoints(c).includes(start) || m.constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === start && k.kind.curve === c.id);
    if (!on && (c.type === "circle" || c.type === "arc")) addConstraint(m, { kind: "point_on_curve", point: start, curve: c.id });
  }
  if (p.mode === "bisector") {
    const a = curveById(m, p.curve!) as { start: string; end: string };
    const pa = dist(pointById(m, a.end).pos, chosen.start) > 1e-6 ? a.end : a.start;
    const rel = minus(pointById(m, pa).pos, chosen.start), k = 2 * dot(rel, chosen.direction);
    const pb = addPoint(m, plus(chosen.start, minus([chosen.direction[0] * k, chosen.direction[1] * k], rel))).id;
    for (const c of [p.curve!, p.curve2!]) addConstraint(m, { kind: "point_on_curve", point: start, curve: c });
    addConstraint(m, { kind: "point_on_curve", point: pb, curve: p.curve2! });
    addConstraint(m, { kind: "symmetric", a: pa, b: pb, curve: id });
  }
  return { line: id, solutions: lines.length, solution: pick };
}
