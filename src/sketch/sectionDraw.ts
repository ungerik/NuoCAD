// What sketch.fit_curves_to_section draws (sectionFit.ts works it out), and how far the curves of a sketch are from a
// section, which the command answers and sketch.section_deviation measures again.

import type { Vec2 } from "../kernel/types.js";
import { len } from "./curves.js";
import { ellipseQuarters } from "./ellipse.js";
import { addArc, addCircle, addEllipse, addLineAt, addSpline, curveById, pointById, type PointArg, type SketchCurve, type SketchModel } from "./model.js";
import { splineCourse, SPLINE_DEGREE } from "./spline.js";
import { chosenContours, cornersOf, farthestFrom, fitContour, lengthOf, MAX_FITTED_CURVES, Nearest, outline, pieceOf, whole, type Farthest, type FitCurves, type FittedContour, type FittedCurve, type SectionContour, type SectionPiece } from "./sectionFit.js";

/** The most places a measurement follows one contour at. */
const MAX_MEASURED = 200_000;
/** Curves drawn twice this close to one another are one (mm): joining ends moves them by half of it. */
const TWIN = 2e-5;

/** What one fitted contour is, and how far from the section: `mm` at its farthest place. */
export interface Measured extends Farthest {
  /** Of a mesh: how far the curves and the flat facets between the cut edges are from one another. */
  readonly facets?: Farthest;
}

export interface SectionFit {
  /** Per contour that was drawn, its curves by id, in order, and what it came out as. */
  readonly rows: readonly { readonly curves: number; readonly closed: boolean; readonly length: number; readonly exact: boolean; readonly measured: Measured }[];
  /** How many curves the sketch had before. */
  readonly after: number;
  /** Contours left out: too small for the tolerance, and those the sketch has already. */
  readonly small: number;
  readonly present: number;
  /** The sketch's curves that those contours are. */
  readonly twins: readonly string[];
}

/** A curve of a sketch as a piece of a section. */
export function sketchPiece(m: SketchModel, c: SketchCurve): SectionPiece {
  const at = (id: string) => pointById(m, id).pos;
  switch (c.type) {
    case "line": return { kind: "line", a: at(c.start), b: at(c.end) };
    case "circle": return { kind: "circle", c: at(c.center), r: c.r };
    case "arc": return { kind: "arc", c: at(c.center), a: at(c.start), b: at(c.end), ccw: true };
    case "ellipse": { const q = ellipseQuarters(m, c); return { kind: "free", beziers: q.pieces.map((points, i) => ({ points, weights: q.weights[i]! })) }; }
    case "spline": { const s = splineCourse(m, c); return { kind: "free", beziers: s.pieces.map((points, i) => ({ points, ...(s.weights ? { weights: s.weights[i]! } : {}) })) }; }
  }
}

/** How far `curves` and a section are from one another, whichever way is more: every place of the section from the curves,
 *  and every place of the curves from the section, to a sixty-fourth of `tolerance`. Of a mesh: the places where its edges
 *  are cut from the curves, and apart from that the two ways with the facets between them. */
export function measureSection(contours: readonly SectionContour[], curves: readonly SectionPiece[], tolerance: number): Measured {
  const follow = (ps: readonly SectionPiece[]) => ps.map((p) => outline(p, tolerance / 64, MAX_MEASURED));
  const section = contours.flatMap(whole), cut = follow(section), drawn = follow(curves), toCut = new Nearest(cut), toDrawn = new Nearest(drawn);
  const worse = (a: Farthest, b: Farthest): Farthest => (b.mm > a.mm ? b : a);
  const both = worse(farthestFrom(cut, toDrawn), farthestFrom(drawn, toCut));
  const facets = section.flatMap((p) => (p.kind === "facets" ? [cornersOf(p.points, tolerance)] : []));
  return facets.length ? { ...farthestFrom(facets, toDrawn, true), facets: both } : both;
}

const same = (a: Vec2, b: Vec2) => len(a[0] - b[0], a[1] - b[1]) <= TWIN;

/** The curve of the sketch that is `f` already. */
function drawnAlready(m: SketchModel, f: FittedCurve): SketchCurve | undefined {
  const at = (id: string) => pointById(m, id).pos;
  return m.curves.find((c) => {
    if (c.type !== f.kind) return false;
    switch (f.kind) {
      case "line": return c.type === "line" && ((same(at(c.start), f.a) && same(at(c.end), f.b)) || (same(at(c.start), f.b) && same(at(c.end), f.a)));
      case "arc": return c.type === "arc" && same(at(c.center), f.c) && same(at(c.start), f.a) && same(at(c.end), f.b);
      case "circle": return c.type === "circle" && same(at(c.center), f.c) && Math.abs(c.r - f.r) <= TWIN;
      case "ellipse": return c.type === "ellipse" && same(at(c.center), f.c) && Math.abs(c.r - f.r) <= TWIN && (same(at(c.major), f.major) || same(at(c.major), [2 * f.c[0] - f.major[0], 2 * f.c[1] - f.major[1]]));
      case "spline": return c.type === "spline" && !c.control && c.periodic === f.periodic && c.points.length === f.points.length + (f.periodic ? 1 : 0) && f.points.every((p, i) => same(at(c.points[i]!), p));
    }
  });
}

/** Draws one contour: its curves share the points they meet in, and those at its ends with the other contours there. */
function draw(m: SketchModel, { contour, curves }: FittedContour, joints: Map<string, string>): void {
  const ref = (id: string): PointArg => ({ ref: id, pos: pointById(m, id).pos });
  const known = (name: string, pos: Vec2): PointArg => { const id = joints.get(name); return id === undefined ? { pos } : ref(id); };
  const start = (f: FittedCurve): Vec2 => (f.kind === "arc" && f.back ? f.b : f.kind === "spline" ? f.points[0]! : f.kind === "line" || f.kind === "arc" ? f.a : f.c);
  const end = (f: FittedCurve): Vec2 => (f.kind === "arc" && f.back ? f.a : f.kind === "spline" ? f.points.at(-1)! : f.kind === "line" || f.kind === "arc" ? f.b : f.c);
  let from: PointArg = known(contour.from, start(curves[0]!)), begun: string | undefined;
  curves.forEach((f, k) => {
    if (f.kind === "circle") return void addCircle(m, { pos: f.c }, f.r);
    if (f.kind === "ellipse") return void addEllipse(m, { pos: f.c }, { pos: f.major }, f.r);
    if (f.kind === "spline" && f.periodic) return void addSpline(m, f.points.map((pos) => ({ pos })), false, SPLINE_DEGREE, true);
    const ends = k === curves.length - 1, to: PointArg = ends && contour.closed && begun !== undefined ? ref(begun) : ends && !contour.closed ? known(contour.to, end(f)) : { pos: end(f) };
    let made: { first: string; last: string };
    if (f.kind === "line") { const l = addLineAt(m, from, to); made = { first: l.start, last: l.end }; }
    else if (f.kind === "arc") {
      // Its centre as far from the one end as from the other, which were joined to the curves beside it.
      const d: Vec2 = [to.pos[0] - from.pos[0], to.pos[1] - from.pos[1]], l = len(d[0], d[1]), half: Vec2 = [(to.pos[0] + from.pos[0]) / 2, (to.pos[1] + from.pos[1]) / 2], n: Vec2 = [-d[1] / l, d[0] / l];
      const h = (f.c[0] - half[0]) * n[0] + (f.c[1] - half[1]) * n[1], center = { pos: [half[0] + n[0] * h, half[1] + n[1] * h] as Vec2 };
      const a = f.back ? addArc(m, center, to, from) : addArc(m, center, from, to);
      made = f.back ? { first: a.end, last: a.start } : { first: a.start, last: a.end };
    } else {
      const s = addSpline(m, f.points.map((pos, i) => (i === 0 ? from : i === f.points.length - 1 ? to : { pos })), false, SPLINE_DEGREE, false);
      made = { first: s.points[0]!, last: s.points.at(-1)! };
    }
    begun ??= made.first;
    if (k === 0) joints.set(contour.from, made.first);
    if (ends && !contour.closed) joints.set(contour.to, made.last);
    from = ref(made.last);
  });
}

export interface FitOptions {
  readonly tolerance: number;
  readonly curves: FitCurves;
  readonly near?: readonly Vec2[];
  readonly construction: boolean;
}

/** Draws the curves that fit a section's contours, each within the tolerance. `what`: the body, for a refusal. */
export function drawSection(m: SketchModel, all: readonly SectionContour[], { tolerance, curves, near, construction }: FitOptions, what: string): SectionFit {
  if (!all.length) throw new RangeError(`${what} does not meet this sketch's plane`);
  const after = m.curves.length, { taken, small } = chosenContours(all, tolerance / 8, 2 * tolerance, near);
  if (!taken.length) throw new RangeError(`every contour of ${what} on this sketch's plane is shorter than twice the tolerance (${tolerance} mm): give a smaller \`tolerance\``);
  const fitted = taken.map((contour) => {
    // Between its points a spline may leave the curve more than at them: then it is fitted closer.
    for (const part of [1, 0.5, 0.25]) {
      const f = fitContour(contour, tolerance * part, curves), measured = f.exact ? null : measureSection([contour], f.curves.map(pieceOf), tolerance);
      if (!measured || measured.mm <= tolerance) return { f, measured };
    }
    throw new RangeError(`the curves found leave a contour of ${what} by more than the tolerance (${tolerance} mm) between their points: give another \`tolerance\` or other \`curves\``);
  });
  const count = fitted.reduce((s, x) => s + x.f.curves.length, 0);
  if (count > MAX_FITTED_CURVES) throw new RangeError(`the section takes ${count} curves at this tolerance, more than the ${MAX_FITTED_CURVES} one call draws: give a larger \`tolerance\`, or \`near\` for the contours you need`);
  const fresh = fitted.filter((x) => !x.f.curves.every((c) => drawnAlready(m, c)));
  if (!fresh.length) throw new RangeError(`the sketch has these curves of ${what} already`);
  const twins = [...new Set(fitted.filter((x) => !fresh.includes(x)).flatMap((x) => x.f.curves.map((c) => drawnAlready(m, c)!.id)))];
  const joints = new Map<string, string>(), drawn = fresh.map((x) => ({ ...x, at: m.curves.length, count: (draw(m, x.f, joints), x.f.curves.length) }));
  const made = m.curves.slice(after);
  if (construction) for (const c of made) curveById(m, c.id).construction = true;
  const rows = drawn.map(({ f, measured, at, count }) => {
    const length = lengthOf(f.contour.pieces.map((p) => outline(p, tolerance / 64, MAX_MEASURED)));
    // The section's own curves only had their ends joined to one another.
    const own = measured ?? joinedBy(f.curves, m.curves.slice(at, at + count).map((c) => sketchPiece(m, c)));
    return { curves: count, closed: f.contour.closed, length, exact: f.exact, measured: own };
  });
  return { rows, after, small, present: fitted.length - fresh.length, twins };
}

/** How far the ends of curves went as they were joined. */
function joinedBy(asked: readonly FittedCurve[], drawn: readonly SectionPiece[]): Farthest {
  let best: Farthest = { mm: 0, at: [0, 0] };
  asked.forEach((f, i) => {
    const d = drawn[i]!, see = (p: Vec2, q: Vec2) => { const mm = len(p[0] - q[0], p[1] - q[1]); if (mm >= best.mm) best = { mm, at: q }; };
    if ((f.kind === "line" || f.kind === "arc") && (d.kind === "line" || d.kind === "arc")) {
      see(f.a, d.a), see(f.b, d.b);
      if (f.kind === "arc" && d.kind === "arc") see(f.c, d.c);
    } else if (f.kind === "circle" && d.kind === "circle") see(f.c, d.c);
  });
  return best;
}
