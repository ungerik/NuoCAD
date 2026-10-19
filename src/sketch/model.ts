// Sketch model, ported in shape from solidcraft's crates/sketch/src/model.rs (SPoint, Curve, Constraint,
// Sketch) and reduced to what the pilot slice needs: points, lines, five constraint kinds, dimensions.
// Entity ids follow upstream (`p1`, `l1`, `c1`, `d1`), minted from per-kind counters and never reused.

import type { Vec2 } from "../kernel/types.js";

export interface SketchPoint {
  readonly id: string;
  pos: Vec2;
  readonly fixed: boolean;
}

export interface SketchLine {
  readonly id: string;
  readonly type: "line";
  readonly start: string; // point id
  readonly end: string; // point id
  readonly construction: boolean;
}

export type SketchCurve = SketchLine;

export type ConstraintKind =
  | { readonly kind: "horizontal"; readonly curve: string }
  | { readonly kind: "vertical"; readonly curve: string }
  | { readonly kind: "coincident"; readonly a: string; readonly b: string }
  | { readonly kind: "fix"; readonly point: string; readonly at: Vec2 }
  | { readonly kind: "distance"; readonly a: string; readonly b: string; readonly value: number };

export interface SketchConstraint {
  readonly id: string;
  readonly kind: ConstraintKind;
  /** A reference (non-driving) constraint: sent to the solver with `driving: false`. */
  readonly driven: boolean;
}

export interface SketchModel {
  points: SketchPoint[];
  curves: SketchCurve[];
  constraints: SketchConstraint[];
  counters: { p: number; l: number; c: number; d: number };
}

export interface Created {
  points: string[];
  curves: string[];
  constraints: string[];
  dimensions: string[];
}

export function emptySketch(): SketchModel {
  return { points: [], curves: [], constraints: [], counters: { p: 0, l: 0, c: 0, d: 0 } };
}

/** A dimension is a value-carrying constraint (upstream: `is_dimension = value().is_some()`). */
export function isDimension(kind: ConstraintKind): boolean {
  return kind.kind === "distance";
}

function mint(m: SketchModel, kind: "p" | "l" | "c" | "d"): string {
  m.counters[kind] += 1;
  return `${kind}${m.counters[kind]}`;
}

export function addPoint(m: SketchModel, pos: Vec2, fixed = false): SketchPoint {
  const p: SketchPoint = { id: mint(m, "p"), pos, fixed };
  m.points.push(p);
  return p;
}

export function addLine(m: SketchModel, start: string, end: string, construction = false): SketchLine {
  const l: SketchLine = { id: mint(m, "l"), type: "line", start, end, construction };
  m.curves.push(l);
  return l;
}

export function addConstraint(m: SketchModel, kind: ConstraintKind, driven = false): SketchConstraint {
  const c: SketchConstraint = { id: mint(m, isDimension(kind) ? "d" : "c"), kind, driven };
  m.constraints.push(c);
  return c;
}

/** `sketch.rectangle.two_point`: four points, four lines closing the loop, horizontal/vertical constraints
 *  on the sides. Shared corner points make the loop closed without coincident constraints (upstream's
 *  `connect: true` default makes a point landing on an existing point coincident; the rectangle's own
 *  corners are shared by construction). Returns the ids it created, in upstream's `created` shape. */
export function rectangleTwoPoint(m: SketchModel, p0: Vec2, p1: Vec2): Created {
  const [x0, y0] = p0, [x1, y1] = p1;
  if (x0 === x1 || y0 === y1) throw new RangeError("rectangle corners must differ in both x and y");
  const a = addPoint(m, [x0, y0]), b = addPoint(m, [x1, y0]), c = addPoint(m, [x1, y1]), d = addPoint(m, [x0, y1]);
  const l1 = addLine(m, a.id, b.id), l2 = addLine(m, b.id, c.id), l3 = addLine(m, c.id, d.id), l4 = addLine(m, d.id, a.id);
  const cs = [
    addConstraint(m, { kind: "horizontal", curve: l1.id }),
    addConstraint(m, { kind: "vertical", curve: l2.id }),
    addConstraint(m, { kind: "horizontal", curve: l3.id }),
    addConstraint(m, { kind: "vertical", curve: l4.id }),
  ];
  return { points: [a.id, b.id, c.id, d.id], curves: [l1.id, l2.id, l3.id, l4.id], constraints: cs.map((x) => x.id), dimensions: [] };
}

export function pointById(m: SketchModel, id: string): SketchPoint {
  const p = m.points.find((x) => x.id === id);
  if (!p) throw new RangeError(`no sketch point ${id}`);
  return p;
}

/** The single closed loop of a pilot sketch: every non-construction line, chained start→end. A sketch with
 *  more than one loop is refused (the pilot extrudes one profile; holes and multi-profile sketches are not ported). */
export function closedLoop(m: SketchModel): { points: Vec2[]; curveIds: string[] } {
  const lines = m.curves.filter((c) => !c.construction);
  if (lines.length < 3) throw new RangeError(`profile needs at least three curves, has ${lines.length}`);
  const byStart = new Map(lines.map((l) => [l.start, l]));
  const first = lines[0]!;
  const points: Vec2[] = [], curveIds: string[] = [];
  let cur = first;
  do {
    points.push(pointById(m, cur.start).pos);
    curveIds.push(cur.id);
    const next = byStart.get(cur.end);
    if (!next) throw new RangeError(`profile is open at ${cur.id}.end`);
    cur = next;
    if (curveIds.length > lines.length) throw new RangeError("profile does not close");
  } while (cur !== first);
  if (curveIds.length !== lines.length) {
    throw new RangeError(`sketch has ${lines.length} curves but the loop through ${first.id} uses ${curveIds.length}: the pilot extrudes a sketch with exactly one closed loop`);
  }
  return { points, curveIds };
}
