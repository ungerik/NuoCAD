// Adapted from solidcraft crates/engine/src/cmd/sketch_import.rs at 54dafd856a4ca349dfce7ece7446447405a3a761
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// An imported drawing (svg.ts, dxfRead.ts) into a sketch: its box (bounds_of), simplified (simplify_lines, douglas_peucker), the
// smallest Simplify distance at which it fits a sketch (fit_simplify), placed (placement: sized, turned and moved), its
// ends joined within a tolerance (add_geometry's grid) and added as NuoCAD's own curve kinds: lines, circles, arcs,
// ellipses and control splines, a DXF POINT as a lone point. Upstream's insert, read as sketch.insert_svg's,
// sketch.insert_dxf's (read again at 0d753a903ace19a2d8c0ddee6f98d845df70b223) and sketch.drawing_bounds' handlers.
//
// Where NuoCAD differs: a conic (upstream's, which NuoCAD's sketch has no kind for) comes in as a cubic control spline:
// the same curve for an SVG's quadratic Bézier, within 2.7e-4 of the radius for a DXF elliptical arc's quarter-turn
// pieces (conicCubic); text is left out and counted (sketch text is not ported); the limits are
// NuoCAD's (MAX_ENTITIES counts points, curves and constraints together, and the solver takes 2000 unknowns in all and
// 600 in one connected outline, which Simplify's fit counts too), each refused before anything is added, as upstream refuses its own; a placed point outside the modelling range is refused.

import type { Vec2 } from "../kernel/types.js";
import { bezierExtremes, bsplineBeziers, fitBeziers, MAX_SPLINE_POINTS } from "./curves.js";
import { addArc, addCircle, addConstraint, addEllipse, addLineAt, addPoint, addSpline, MAX_ENTITIES, MODEL_RANGE_MM, radiusInRange, type SketchModel } from "./model.js";
import { DXF_NOTHING_TO_IMPORT, dxfTextOf, readDxfDrawing, type DxfDrawing } from "./dxfRead.js";
import { dxfLeavesPlane } from "./dxf3d.js";
import { DrawingError, readSvgDrawing, segmentDistance, SVG_DEFAULT_DPI, svgNothingToImport, svgSheetAt, type DrawingGeom } from "./svg.js";

/** The most a drawing may be simplified by, in mm: `simplify` is brought inside this. */
export const MAX_SIMPLIFY_MM = 100;
/** The join tolerance the insert uses when the caller gives none, in mm of the drawing's place. */
export const DEFAULT_TOLERANCE_MM = 1e-4;
/** The dots per inch `dpi` takes. */
export const MIN_DPI = 1;
export const MAX_DPI = 10_000;

/** The most unknowns the solver takes in one solve and in one connected group: planegcs.ts MAX_SOLVE_UNKNOWNS and
 *  MAX_GROUP_UNKNOWNS, which this module cannot import (planegcs.ts loads the solver's module; tests/svg-import.test.ts
 *  keeps them equal). A Fix constraint does not lower them: it holds a point with two equations, the point stays two
 *  unknowns. */
export const SOLVER_MAX_UNKNOWNS = 2000;
export const SOLVER_MAX_GROUP_UNKNOWNS = 600;

const TAU = 2 * Math.PI;

/** The box around a drawing's geometry (arcs, circles and curves by their extent), null when it has none. */
export function boundsOf(geom: readonly DrawingGeom[]): readonly [Vec2, Vec2] | null {
  let lo: [number, number] | null = null, hi: [number, number] = [0, 0];
  const add = (p: Vec2) => {
    if (!lo) (lo = [p[0], p[1]]), (hi = [p[0], p[1]]);
    else (lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]), (hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]);
  };
  for (const g of geom) {
    switch (g.kind) {
      case "point": add(g.p); break;
      case "line": add(g.a), add(g.b); break;
      case "circle": add([g.c[0] + g.r, g.c[1] + g.r]), add([g.c[0] - g.r, g.c[1] - g.r]); break;
      case "arc": {
        const r = Math.hypot(g.a[0] - g.c[0], g.a[1] - g.c[1]);
        const a0 = Math.atan2(g.a[1] - g.c[1], g.a[0] - g.c[0]);
        let a1 = Math.atan2(g.b[1] - g.c[1], g.b[0] - g.c[0]);
        while (a1 <= a0) a1 += TAU;
        add(g.a), add(g.b);
        // The four extreme directions that lie on the arc.
        for (let q = 0; q < 4; q++) {
          let d = (q * Math.PI) / 2;
          while (d < a0) d += TAU;
          if (d < a1) add([g.c[0] + Math.cos(d) * r, g.c[1] + Math.sin(d) * r]);
        }
        break;
      }
      case "ellipse": {
        // An ellipse reaches its two radii only along its axes: along x and y it reaches the length of the vector of
        // what each axis gives there.
        const ux = g.major[0] - g.c[0], uy = g.major[1] - g.c[1], a = Math.hypot(ux, uy), k = a > 0 ? g.minor / a : 0;
        const rx = Math.hypot(ux, uy * k), ry = Math.hypot(uy, ux * k);
        add([g.c[0] + rx, g.c[1] + ry]), add([g.c[0] - rx, g.c[1] - ry]);
        break;
      }
      // By the curve the sketch draws, which lies inside its control points' hull but seldom reaches it (#34125).
      case "spline": for (const p of splineExtremes(g)) add(p); break;
      // Points along the curve, not its apex, which can lie well outside it.
      case "conic":
        if (g.rho > 0 && g.rho < 1) for (let i = 0; i <= 64; i++) add(conicPoint(g.a, g.apex, g.b, g.rho / (1 - g.rho), i / 64));
        else add(g.a), add(g.apex), add(g.b);
        break;
      case "text": add(g.at); break;
    }
  }
  if (!lo) return null;
  const l: Vec2 = lo;
  return [l, hi].every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) ? [l, hi] : null;
}

/** Points that bound an imported spline as the sketch draws it. One with more control points than a curve takes is thinned
 *  or cut as it lands, so it is measured by its control points, as is one whose curve cannot be worked out. */
function splineExtremes(g: Extract<DrawingGeom, { kind: "spline" }>): readonly Vec2[] {
  if (g.pts.length > MAX_SPLINE_POINTS) return g.pts;
  const pts = (g.control ? bsplineBeziers(g.pts, g.degree) : fitBeziers(g.pts)).flatMap(bezierExtremes);
  return pts.length && pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) ? pts : g.pts;
}

/** The rational quadratic Bézier from `a` to `b` with middle weight `w`, at `t`. */
function conicPoint(a: Vec2, apex: Vec2, b: Vec2, w: number, t: number): Vec2 {
  const u = 1 - t, k0 = u * u, k1 = 2 * t * u * w, k2 = t * t, d = k0 + k1 + k2;
  return [(k0 * a[0] + k1 * apex[0] + k2 * b[0]) / d, (k0 * a[1] + k1 * apex[1] + k2 * b[1]) / d];
}

/** The points of `points` that keep their outline within `tol`: Douglas–Peucker on a stack, with a work budget. Its ends
 *  are always kept; when the budget runs out the run is kept as drawn and `complete` is false. */
export function douglasPeucker(points: readonly Vec2[], tol: number): { kept: Vec2[]; complete: boolean } {
  const n = points.length;
  if (n <= 2) return { kept: [...points], complete: true };
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const budget = n * 64 + 100_000;
  let work = 0, complete = true;
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (j <= i + 1) continue;
    const a = points[i]!, b = points[j]!;
    let farthest = 0, at = i;
    for (let k = i + 1; k < j; k++) {
      work++;
      const d = segmentDistance(points[k]!, a, b);
      if (d > farthest) (farthest = d), (at = k);
    }
    if (farthest > tol) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
    if (work > budget) {
      keep.fill(1);
      complete = false;
      break;
    }
  }
  return { kept: points.filter((_, k) => keep[k] === 1), complete };
}

/** `geom` with runs of consecutive lines that meet end to end (within `join`) replaced by fewer lines following the same
 *  outline within `tol` (file units). Every other piece is left as it is, and ends a run. `complete` is false when a run
 *  ran out of work budget and was kept as drawn. */
export function simplifyLines(geom: readonly DrawingGeom[], tol: number, join: number): { geom: DrawingGeom[]; complete: boolean } {
  if (!(tol > 0 && Number.isFinite(tol))) return { geom: [...geom], complete: true };
  const out: DrawingGeom[] = [];
  let complete = true;
  let run: Vec2[] = [];
  let origin: Pick<DrawingGeom, "source" | "via"> | null = null;
  const flush = () => {
    if (run.length >= 2) {
      const r = douglasPeucker(run, tol);
      complete &&= r.complete;
      for (let k = 1; k < r.kept.length; k++) out.push({ kind: "line", a: r.kept[k - 1]!, b: r.kept[k]!, ...origin! });
    }
    run = [];
  };
  for (const g of geom) {
    if (g.kind === "line") {
      const end = run[run.length - 1];
      if (end && Math.hypot(end[0] - g.a[0], end[1] - g.a[1]) > join) flush();
      if (!run.length) {
        run.push(g.a);
        origin = g.via === undefined ? { source: g.source } : { source: g.source, via: g.via };
      }
      run.push(g.b);
    } else {
      flush();
      out.push(g);
    }
  }
  flush();
  return { geom: out, complete };
}

/** Where a point of the drawing lands in the sketch: moved so `pivot` is at the origin, scaled by `k`, turned by `angle`
 *  (radians, counter-clockwise) and placed at `offset` (upstream placement). */
export function placement(pivot: Vec2, k: number, angle: number, offset: Vec2): (q: Vec2) => Vec2 {
  const sin = Math.sin(angle), cos = Math.cos(angle);
  return (q) => {
    const x = (q[0] - pivot[0]) * k, y = (q[1] - pivot[1]) * k;
    return [x * cos - y * sin + offset[0], x * sin + y * cos + offset[1]];
  };
}

/** A curve the insert adds, on the plan's points by index. */
export type PlannedCurve =
  | { readonly kind: "line"; readonly a: number; readonly b: number }
  | { readonly kind: "circle"; readonly c: number; readonly r: number }
  | { readonly kind: "arc"; readonly c: number; readonly a: number; readonly b: number }
  | { readonly kind: "ellipse"; readonly c: number; readonly m: number; readonly r: number }
  | { readonly kind: "spline"; readonly pts: readonly number[]; readonly control: boolean; readonly degree: number };

/** What the insert adds: its points (placed), its curves, the texts it leaves out, and how many of its pieces were lone
 *  points (a DXF POINT: a point and no curve). */
export interface DrawingPlan {
  readonly points: readonly Vec2[];
  readonly curves: readonly PlannedCurve[];
  readonly texts: number;
  readonly lone: number;
  /** The shapes that made no curve, by kind: with no length or size to draw, or with a size beyond the sketch's range. */
  readonly dropped: Dropped;
}

/** Shapes that made no curve, each kind with how many (upstream Dropped, #35517): `empty` ones had no length or size to
 *  draw, `refused` ones a size the sketch does not take. */
export interface Dropped {
  readonly empty: ReadonlyMap<string, number>;
  readonly refused: ReadonlyMap<string, number>;
}

/** The notes for the shapes of a DXF that came to nothing (upstream dropped_notes). */
function droppedNotes(d: Dropped): string[] {
  const list = (m: ReadonlyMap<string, number>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => `${n} ${name}(s)`).join(", ");
  return [
    ...(d.empty.size ? [`${list(d.empty)} with no length or size to draw were left out`] : []),
    ...(d.refused.size ? [`${list(d.refused)} the sketch would not take (a size beyond its range) were left out`] : []),
  ];
}

/** The cubic control polygon for the conic from `a` to `b` about `apex` with shape `rho` (the rational quadratic Bézier
 *  with middle weight w = rho / (1 − rho)): the inner points at λ = 4w / (3(1 + w)) of the way to the apex, which keeps
 *  the conic's ends, its end tangents and its middle point. For rho 0.5 (a parabola, w = 1) λ is 2/3 and the cubic is
 *  the quadratic exactly; for a quarter of a circle it is off the circle by 2.7e-4 of its radius at most. */
export function conicCubic(a: Vec2, apex: Vec2, b: Vec2, rho: number): Vec2[] {
  const w = rho > 0 && rho < 1 ? rho / (1 - rho) : 1;
  const l = (4 * w) / (3 * (1 + w));
  return [a, [a[0] + l * (apex[0] - a[0]), a[1] + l * (apex[1] - a[1])], [b[0] + l * (apex[0] - b[0]), b[1] + l * (apex[1] - b[1])], b];
}

/** How far from the origin a drawing planned before it is placed may reach (planDrawing's `inRange` false). */
const UNPLACED_RANGE_MM = 1e12;

/** Why a drawing placed reaches `p`, outside the modelling range. */
export const outsideRange = (p: Vec2) =>
  `the drawing placed reaches (${p[0]}, ${p[1]}), outside the modelling range of ±${MODEL_RANGE_MM} mm: give it a smaller width, height or scale, or place it nearer the origin`;

/** The plan of `geom` placed by `f` (`k` its scale, for radii): ends closer than `q` mm become one point, found on a grid
 *  of cells `q` wide, and a piece that would make no curve (its ends on one point, a radius out of range) is left out
 *  with the points it made, as upstream's add_geometry skips a curve the sketch refuses. A control spline past
 *  MAX_SPLINE_POINTS keeps every n-th point and always its last. A point placed outside the modelling range refuses the
 *  plan there (DrawingError), as upstream's add_point refuses it: the grid's cells are not told apart that far out, so
 *  going on would compare every point with every other (found by the SVG fuzzer). `inRange` false skips that check, for
 *  a plan the Insert dialog places afterwards (src/ui/dialogs/insertSvg.ts placeCheck checks each placed point), up to
 *  UNPLACED_RANGE_MM, past which the grid's cells would not be told apart either. */
export function planDrawing(geom: readonly DrawingGeom[], f: (q: Vec2) => Vec2, k: number, q: number, inRange = true): DrawingPlan {
  const points: Vec2[] = [];
  const grid = new Map<string, number[]>();
  const pt = (p0: Vec2): number => {
    const p = f(p0);
    const range = inRange ? MODEL_RANGE_MM : UNPLACED_RANGE_MM;
    if (!(Math.abs(p[0]) <= range && Math.abs(p[1]) <= range)) refuse(outsideRange(p));
    const kx = Math.floor(p[0] / q), ky = Math.floor(p[1] / q);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const near = grid.get(`${kx + dx},${ky + dy}`)?.find((i) => Math.hypot(points[i]![0] - p[0], points[i]![1] - p[1]) <= q);
        if (near !== undefined) return near;
      }
    }
    const i = points.push(p) - 1;
    const key = `${kx},${ky}`;
    const cell = grid.get(key);
    if (cell) cell.push(i);
    else grid.set(key, [i]);
    return i;
  };
  const far = (i: number, j: number) => Math.hypot(points[i]![0] - points[j]![0], points[i]![1] - points[j]![1]) >= 1e-9;
  const spline = (pts: readonly Vec2[], degree: number, control = true): PlannedCurve | null => {
    const cap = MAX_SPLINE_POINTS;
    const keep = pts.length > cap ? Array.from({ length: cap }, (_, i) => pts[Math.floor((i * (pts.length - 1) + Math.floor((cap - 1) / 2)) / (cap - 1))]!) : pts;
    const idx: number[] = [];
    for (const p of keep) {
      const i = pt(p);
      if (idx[idx.length - 1] !== i) idx.push(i);
    }
    return idx.length >= 2 ? { kind: "spline", pts: idx, control, degree } : null;
  };
  const curves: PlannedCurve[] = [];
  let texts = 0, lone = 0;
  const lonePoints = new Set<number>();
  const empty = new Map<string, number>(), refused = new Map<string, number>();
  for (const g of geom) {
    let made: PlannedCurve | null = null;
    switch (g.kind) {
      case "line": {
        const a = pt(g.a), b = pt(g.b);
        made = a !== b ? { kind: "line", a, b } : null;
        break;
      }
      case "circle": {
        const c = pt(g.c), r = g.r * k;
        made = radiusInRange(r) ? { kind: "circle", c, r } : null;
        break;
      }
      case "arc": {
        const c = pt(g.c), a = pt(g.a), b = pt(g.b);
        const r = Math.hypot(points[a]![0] - points[c]![0], points[a]![1] - points[c]![1]);
        made = a !== b && c !== a && c !== b && radiusInRange(r) && far(c, b) ? { kind: "arc", c, a, b } : null;
        break;
      }
      case "ellipse": {
        const c = pt(g.c), m = pt(g.major), r = g.minor * k;
        made = c !== m && far(c, m) && radiusInRange(r) ? { kind: "ellipse", c, m, r } : null;
        break;
      }
      case "spline": made = spline(g.pts, g.degree, g.control); break;
      case "conic": {
        // A cubic control spline, upstream's conic apart: NuoCAD's sketch has no conic. For an SVG's quadratic Bézier
        // (rho 0.5) it is the same curve; for a DXF elliptical arc's pieces (another rho, each at most a quarter turn)
        // the cubic that matches the conic's ends, tangents and middle (conicCubic). Skipped as upstream skips a conic
        // whose apex lands on an end.
        const ends = [f(g.a), f(g.b)], apex = f(g.apex);
        if (ends.some((e) => Math.hypot(e[0] - apex[0], e[1] - apex[1]) <= q)) break;
        const s = spline(conicCubic(g.a, g.apex, g.b, g.rho), 3);
        made = s && s.kind === "spline" && s.pts[0] !== s.pts[s.pts.length - 1] ? s : null;
        break;
      }
      case "text": texts++; break;
      case "point": lonePoints.add(pt(g.p)), lone++; break;
    }
    if (made) curves.push(made);
    else if (g.kind !== "text" && g.kind !== "point") {
      const size = g.kind === "circle" ? g.r * k : g.kind === "ellipse" ? g.minor * k : g.kind === "arc" ? Math.hypot(g.a[0] - g.c[0], g.a[1] - g.c[1]) * k : 0;
      const kinds = Number.isFinite(size) && size > MODEL_RANGE_MM ? refused : empty, name = g.kind === "conic" ? "elliptical arc" : g.kind;
      kinds.set(name, (kinds.get(name) ?? 0) + 1);
    }
  }
  return keepCurvePoints(points, curves, texts, lone, lonePoints, { empty, refused });
}

/** The plan with only the points its curves name and its lone points (a DXF POINT), renumbered in order: a piece left out
 *  made its points before it was found to make no curve, and those would land in the sketch as free points (upstream's
 *  add_geometry keeps them). */
function keepCurvePoints(points: readonly Vec2[], curves: readonly PlannedCurve[], texts: number, lone: number, lonePoints: ReadonlySet<number>, dropped: Dropped): DrawingPlan {
  const used = new Array<boolean>(points.length).fill(false);
  for (const c of curves) for (const i of curvePoints(c)) used[i] = true;
  for (const i of lonePoints) used[i] = true;
  if (used.every(Boolean)) return { points, curves, texts, lone, dropped };
  const to: number[] = [];
  const kept: Vec2[] = [];
  points.forEach((p, i) => {
    if (used[i]) to[i] = kept.push(p) - 1;
  });
  const n = (i: number) => to[i]!;
  const moved = curves.map((c): PlannedCurve => {
    switch (c.kind) {
      case "line": return { ...c, a: n(c.a), b: n(c.b) };
      case "circle": return { ...c, c: n(c.c) };
      case "arc": return { ...c, c: n(c.c), a: n(c.a), b: n(c.b) };
      case "ellipse": return { ...c, c: n(c.c), m: n(c.m) };
      case "spline": return { ...c, pts: c.pts.map(n) };
    }
  });
  return { points: kept, curves: moved, texts, lone, dropped };
}

/** The plan points a curve names. */
function curvePoints(c: PlannedCurve): readonly number[] {
  switch (c.kind) {
    case "line": return [c.a, c.b];
    case "circle": return [c.c];
    case "arc": return [c.c, c.a, c.b];
    case "ellipse": return [c.c, c.m];
    case "spline": return c.pts;
  }
}

/** An ellipse's unknowns: its minor radius, and the hidden foci planegcs-ellipse.ts places (two points at most). */
const ELLIPSE_UNKNOWNS = 5;
/** The equations an arc and an ellipse bring of their own (planegcs.ts arc_rules: each end at its angle and on the
 *  radius; planegcs-ellipse.ts: the major end on the ellipse and on its axis, the foci about the centre), and a
 *  constraint already in the sketch (two, as most are). */
const ARC_EQUATIONS = 4;
const ELLIPSE_EQUATIONS = 3;
const CONSTRAINT_EQUATIONS = 2;
/** The most work, unknowns × (equations + unknowns), planegcs's fixed heap takes once there are equations: its
 *  diagnosis holds dense matrices of those sizes, which planegcs.ts checkSize does not count (measured: 230 lines
 *  inserted fixed, 920 unknowns and 920 equations, solve; 240, 960 and 960, abort out of memory; 120 free arcs solve and
 *  150 abort). Below the abort with a margin. A system with redundant equations is diagnosed again to name them, at
 *  REDUNDANT_WORK times the cost (measured: 60 arcs inserted fixed, each one Fix redundant as an arc's rules hold its
 *  end on its circle, solve; 70 abort). */
export const SOLVER_MAX_WORK = 1_600_000;
const REDUNDANT_WORK = 2.5;

/** What the solver gets: unknowns (planegcs.ts checkSize's count, an ellipse with its foci; a Fix leaves a point two
 *  unknowns) and equations. A line, a circle and a free point bring none. */
interface SolverSize {
  readonly unknowns: number;
  readonly equations: number;
}

function sizeOf(m: SketchModel): SolverSize {
  let unknowns = 0, equations = CONSTRAINT_EQUATIONS * m.constraints.length;
  for (const p of m.points) if (!p.fixed) unknowns += 2;
  for (const c of m.curves) {
    if (c.type === "arc") (unknowns += 3), (equations += ARC_EQUATIONS);
    else if (c.type === "circle") unknowns += 1;
    else if (c.type === "ellipse") (unknowns += ELLIPSE_UNKNOWNS), (equations += ELLIPSE_EQUATIONS);
  }
  return { unknowns, equations };
}

/** The unknowns and equations a plan gives the solver, and its largest connected group's unknowns (planegcs.ts
 *  checkSize): a line, an arc, a circle and an ellipse join the points they name; a spline's points are not in the
 *  solver's curve, so they join nothing. With `fixed`, each point's Fix is two equations. The plan's points are new, so
 *  its groups never join the sketch's. */
export function solverLoad(plan: DrawingPlan, fixed: boolean): SolverSize & { largest: number; redundant: number } {
  const parent = plan.points.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const join = (ids: readonly number[]) => {
    for (const j of ids.slice(1)) parent[find(j)] = find(ids[0]!);
  };
  const own = new Map<number, number>();
  const add = (i: number, n: number) => own.set(i, (own.get(i) ?? 0) + n);
  let equations = fixed ? 2 * plan.points.length : 0;
  for (const c of plan.curves) {
    switch (c.kind) {
      case "line": join([c.a, c.b]); break;
      case "arc": join([c.c, c.a, c.b]), add(c.c, 3), (equations += ARC_EQUATIONS); break;
      case "circle": add(c.c, 1); break;
      case "ellipse": join([c.c, c.m]), add(c.c, ELLIPSE_UNKNOWNS), (equations += ELLIPSE_EQUATIONS); break;
      case "spline": break;
    }
  }
  const groups = new Map<number, number>();
  let unknowns = 0;
  for (let i = 0; i < plan.points.length; i++) {
    const n = 2 + (own.get(i) ?? 0);
    unknowns += n;
    groups.set(find(i), (groups.get(find(i)) ?? 0) + n);
  }
  // A fixed arc's three Fixes and its rules are one equation more than it has unknowns.
  const redundant = fixed ? plan.curves.filter((c) => c.kind === "arc").length : 0;
  return { unknowns, equations, largest: Math.max(0, ...groups.values()), redundant };
}

/** Why the solver could not take `plan` added to a sketch of size `has`, null when it can: past one of these the sketch
 *  would land unsolved (or abort the solver), and an unsolved sketch finishes without its consumers. */
function solverRefusal(plan: DrawingPlan, fixed: boolean, has: SolverSize): string | null {
  const load = solverLoad(plan, fixed);
  const unknowns = has.unknowns + load.unknowns, equations = has.equations + load.equations;
  const fewer = `insert it with \`simplify\` (mm) so it is followed with fewer edges, or split it across sketches${fixed ? " (each point's Fix adds to the solver's work)" : ""}`;
  if (load.largest > SOLVER_MAX_GROUP_UNKNOWNS) return `the drawing joins ${load.largest} unknowns (point coordinates and radii) in one connected outline, more than the ${SOLVER_MAX_GROUP_UNKNOWNS} the solver takes at once: ${fewer}`;
  if (unknowns > SOLVER_MAX_UNKNOWNS) return `the drawing would give the sketch ${unknowns} unknowns (point coordinates and radii), more than the ${SOLVER_MAX_UNKNOWNS} the solver takes at once: ${fewer}`;
  if (equations > 0 && unknowns * (equations + unknowns) * (load.redundant ? REDUNDANT_WORK : 1) > SOLVER_MAX_WORK) return `the drawing would give the sketch ${unknowns} unknowns and ${equations} equations, more than the solver's memory takes at once: ${fewer}`;
  return null;
}

const refuse = (why: string): never => {
  throw new DrawingError(why);
};

/** The parameters sketch.insert_svg reads, as cadops.ts checks them (paramsError): `text` a string, numbers finite. */
export interface SvgInsertParams {
  readonly text: string;
  readonly at?: Vec2 | null;
  readonly scale?: number | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly dpi?: number | null;
  readonly size_from?: "geometry" | "viewbox" | null;
  readonly angle?: number | null;
  readonly align?: "origin" | "center" | null;
  readonly tolerance?: number | null;
  readonly simplify?: number | null;
  readonly fixed?: boolean | null;
}

/** An insert worked out from its file and its params, before anything is added: the plan, and what the reply warns. */
export interface SvgInsertPlan extends DrawingPlan {
  readonly fixed: boolean;
  readonly warnings: readonly string[];
  /** How many SPLINEs of a DXF the plan holds whole that a thinned plan (planThinned) would thin. */
  readonly longSplines: number;
}

/** The warning for a DXF whose long splines were thinned because it could not be `done` ("read", "added") with them
 *  whole, and `why` (upstream thinned_note, #32880). */
const thinnedNote = (done: "read" | "added", why: string) =>
  `the drawing could not be ${done} with its long SPLINEs kept whole (${why}), so each SPLINE with more than ${MAX_SPLINE_POINTS} control points was thinned to ${MAX_SPLINE_POINTS}, as before`;

/** A thinned plan (planThinned) with the warning that says so and `why` the whole one could not be added. */
export const withThinnedNote = (plan: SvgInsertPlan, why: string): SvgInsertPlan => ({ ...plan, warnings: [...plan.warnings, thinnedNote("added", why)] });

/** Entity kinds with their counts, as words: `2 HATCH and 1 SOLID` (upstream entity_list). */
function entityList(kinds: readonly (readonly [string, number])[]): string {
  const parts = kinds.map(([name, n]) => `${n} ${name}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]!}` : parts.join("");
}

/** An SVG's geometry (src/sketch/svg.ts), its box, and what it holds that is no outline (upstream SvgLeftOut, #34852);
 *  one with nothing to import says so. */
export function readSvgForInsert(text: string, dpi: number): { geom: readonly DrawingGeom[]; bounds: readonly [Vec2, Vec2]; notes: readonly string[] } {
  const { geometry: geom, leftOut } = readSvgDrawing(text, dpi);
  const bounds = boundsOf(geom);
  if (!bounds) refuse(svgNothingToImport(text));
  const notes = [
    ...(leftOut.pictures ? [`${leftOut.pictures} <image> picture(s) are not outlines and were left out`] : []),
    ...(leftOut.otherFiles ? [`${leftOut.otherFiles} <use> element(s) point into another file, which is not followed, and were left out`] : []),
    ...(leftOut.missingIds ? [`${leftOut.missingIds} <use> element(s) point at an id the file does not hold and were left out`] : []),
  ];
  return { geom, bounds: bounds!, notes };
}

/** A DXF's geometry (src/sketch/dxfRead.ts; a binary DXF's bytes in base64 read too), its box, and what the reading says
 *  of what it left out; a DXF with nothing to import says so. One that passes the reader's work limit only for its long
 *  splines kept whole (an INSERT array repeats them) is read with them thinned. */
export function readDxfForInsert(text: string, thin = false): { geom: readonly DrawingGeom[]; bounds: readonly [Vec2, Vec2]; notes: readonly string[]; unitNote: string | null; longSplines: number } {
  const ascii = dxfTextOf(text);
  const notes: string[] = [];
  let d: DxfDrawing;
  try {
    d = readDxfDrawing(ascii, thin);
  } catch (e) {
    if (thin || !(e instanceof DrawingError)) throw e;
    try {
      d = readDxfDrawing(ascii, true);
    } catch {
      throw e;
    }
    notes.push(thinnedNote("read", e.message));
  }
  if (d.leftOut.length) notes.unshift(`${entityList(d.leftOut)} entities are not read (a flat import takes lines, arcs, circles, polylines, ellipses, splines and points in model space)`);
  const bounds = boundsOf(d.geometry);
  if (!bounds) refuse(DXF_NOTHING_TO_IMPORT);
  return { geom: d.geometry, bounds: bounds!, notes, unitNote: d.unitNote, longSplines: d.longSplines };
}

/** What a flat DXF insert says of a drawing whose Z spreads (upstream's words, without its `three_d` hint). */
export const DXF_LEAVES_PLANE = "the drawing leaves one plane; it was flattened onto the sketch plane";

/** The two drawing formats an insert reads: sketch.insert_svg's and sketch.insert_dxf's. */
export type DrawingFormat = "svg" | "dxf";

/** Upstream `insert` up to the edit for an SVG (planDrawingInsert). */
export const planSvgInsert = (p: SvgInsertParams, inRange = true): SvgInsertPlan => planDrawingInsert(p, "svg", inRange);

/** Upstream `insert` up to the edit: read (an SVG at `dpi`, or a DXF, which has neither pixels nor a sheet), sized,
 *  turned, placed, simplified, and checked against the sketch's limits. `inRange` false leaves the modelling range
 *  unchecked (planDrawing), for a plan that is placed afterwards; `thin` reads a DXF with its long SPLINEs thinned. */
export function planDrawingInsert(p: SvgInsertParams, format: DrawingFormat, inRange = true, thin = false): SvgInsertPlan {
  const svg = format === "svg";
  if (!svg && p.dpi !== undefined && p.dpi !== null) refuse("`dpi` is for SVG drawings; a DXF has no pixels");
  if (!svg && p.size_from === "viewbox") refuse("`size_from: viewbox` is for SVG drawings; a DXF has no sheet");
  const dpi = p.dpi ?? SVG_DEFAULT_DPI;
  const dxf = svg ? null : readDxfForInsert(p.text, thin);
  const { geom: drawn, bounds, notes } = dxf ?? readSvgForInsert(p.text, dpi);
  const warnings: string[] = [...notes];
  // Upstream 4bcd94bf28: a flat insert says when the drawing leaves one plane. Upstream goes on "Pass `three_d: true` to
  // keep its Z in a 3D sketch"; NuoCAD refuses `three_d` (no 3D sketches), so the hint is left out.
  if (!svg && dxfLeavesPlane(dxfTextOf(p.text))) warnings.push(DXF_LEAVES_PLANE);
  if (dxf?.unitNote) warnings.push(dxf.unitNote);
  let [lo, hi] = bounds;
  // The drawing's own span, for `simplify`'s cap: `size_from` may replace the box with the sheet, which is not simplified.
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  if ((p.size_from ?? "geometry") === "viewbox") [lo, hi] = svgSheetAt(p.text, dpi) ?? refuse("the SVG has no viewBox or width and height to size by");
  // A size in millimetres wins over a factor; the aspect ratio is always kept.
  const natural: Vec2 = [hi[0] - lo[0], hi[1] - lo[1]];
  const sized = (key: "width" | "height", have: number): number | null => {
    const want = p[key];
    if (want === undefined || want === null) return null;
    if (!(have > 1e-9)) refuse(`the drawing has no ${key} to size`);
    return want / have;
  };
  const fromSize = sized("width", natural[0]) ?? sized("height", natural[1]);
  const kGiven = fromSize ?? p.scale ?? 1;
  const k = kGiven > 1e-9 && kGiven < 1e6 ? kGiven : 1;
  const angle = ((p.angle ?? 0) * Math.PI) / 180;
  const pivot: Vec2 = (p.align ?? "origin") === "center" ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] : [0, 0];
  const tolGiven = p.tolerance ?? DEFAULT_TOLERANCE_MM;
  const tol = Math.min(10, Math.max(1e-9, Number.isFinite(tolGiven) && tolGiven > 0 ? tolGiven : DEFAULT_TOLERANCE_MM));
  const f = placement(pivot, k, angle, p.at ?? [0, 0]);
  // Measured on the drawing as drawn, so it means the same at any size factor, and never more than a hundredth of the
  // drawing's own span, so a drawing cannot be simplified away.
  const simplify = (p.simplify ?? 0) > 0 ? Math.min(p.simplify!, MAX_SIMPLIFY_MM) : 0;
  let geom = drawn;
  if (simplify > 0) {
    const s = simplifyLines(drawn, Math.min(simplify, span * 0.01), tol / k);
    if (!s.complete) warnings.push("part of the drawing has too many edges to simplify within the time allowed; that part was inserted as drawn");
    geom = s.geom;
  }
  // A dense drawing yields far more curves than a sketch takes: refused before anything is added, naming the cap and
  // what reduces it (#10874). Scale alone does not shrink the count; `simplify` does.
  const tooMany = (n: number, what: string) =>
    `the drawing has ${n} ${what}, and a sketch takes at most ${MAX_ENTITIES} points, curves and constraints: insert it with \`simplify\` (mm) so it is followed with fewer edges, or split it across sketches; changing scale does not reduce how many curves it has`;
  if (geom.length > MAX_ENTITIES) refuse(tooMany(geom.length, "curves"));
  const plan = planDrawing(geom, f, k, tol, inRange);
  // Upstream adds the text, so a drawing of text only lands; NuoCAD would land an empty step.
  if (plan.curves.length === 0 && plan.lone === 0) refuse(plan.texts ? "the drawing has only text, and sketch text is not ported yet: nothing to insert" : "the drawing has no piece large enough to make a curve at this size: nothing to insert");
  // Said of a DXF only, as upstream says it.
  if (!svg) warnings.push(...droppedNotes(plan.dropped));
  if (plan.texts) warnings.push(`the drawing's ${plan.texts === 1 ? "text was" : `${plan.texts} texts were`} left out: sketch text is not ported yet`);
  return { ...plan, fixed: p.fixed === true, warnings, longSplines: dxf?.longSplines ?? 0 };
}

/** The insert as the sketch `m` takes it (upstream insert's `place`, #32880): planned whole (planDrawingInsert), and a DXF
 *  that could not be added so, whatever the reason, planned with its long SPLINEs thinned, as they were read before, with
 *  a warning that says why. A drawing the thinned plan does not help keeps the whole plan and its refusal. */
export function planForSketch(m: SketchModel, p: SvgInsertParams, format: DrawingFormat): SvgInsertPlan {
  let whole: SvgInsertPlan | null = null, why: string | null;
  let error: unknown;
  try {
    whole = planDrawingInsert(p, format);
    why = whole.longSplines ? drawingRefusal(m, whole) : null;
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    (error = e), (why = e.message);
  }
  const thin = why === null ? null : planThinned(p, format, true);
  if (thin && drawingRefusal(m, thin) === null) return withThinnedNote(thin, why!);
  if (!whole) throw error;
  return whole;
}

/** The plan of a DXF with its long SPLINEs thinned; null when that plans no other drawing. */
export function planThinned(p: SvgInsertParams, format: DrawingFormat, inRange: boolean): SvgInsertPlan | null {
  if (format !== "dxf") return null;
  try {
    if (readDxfForInsert(p.text).longSplines === 0) return null;
    return planDrawingInsert(p, format, inRange, true);
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    return null;
  }
}

/** Why the sketch `m` could not take `plan`, null when it can (addDrawing's refusals, which the Insert SVG dialog shows
 *  before anything is sent): more entities than MAX_ENTITIES, or more unknowns than the solver takes (solverRefusal). */
export function drawingRefusal(m: SketchModel, plan: SvgInsertPlan): string | null {
  const adds = plan.points.length + plan.curves.length + (plan.fixed ? plan.points.length : 0);
  const has = m.points.length + m.curves.length + m.constraints.length;
  if (has + adds > MAX_ENTITIES) {
    return `the drawing adds ${plan.points.length} points and ${plan.curves.length} curves${plan.fixed ? `, and as many Fix constraints as points` : ""}; with the ${has} the sketch has that is more than the ${MAX_ENTITIES} a sketch takes: insert it with \`simplify\` (mm) so it has fewer edges, or into a sketch of its own`;
  }
  return solverRefusal(plan, plan.fixed, sizeOf(m));
}

/** Adds an insert's plan to the open sketch `m` (upstream add_geometry, then a Fix on every point it added with `fixed`).
 *  Refused before anything is added when the sketch could not hold it: more entities than MAX_ENTITIES, or more unknowns
 *  than the solver takes in all or in one connected outline (solverLoad). */
export function addDrawing(m: SketchModel, plan: SvgInsertPlan): void {
  const why = drawingRefusal(m, plan);
  if (why) refuse(why);
  const ids = plan.points.map((q) => addPoint(m, q).id);
  const arg = (i: number) => ({ pos: plan.points[i]!, ref: ids[i]! });
  for (const c of plan.curves) {
    switch (c.kind) {
      case "line": addLineAt(m, arg(c.a), arg(c.b)); break;
      case "circle": addCircle(m, arg(c.c), c.r); break;
      case "arc": addArc(m, arg(c.c), arg(c.a), arg(c.b)); break;
      case "ellipse": addEllipse(m, arg(c.c), arg(c.m), c.r); break;
      case "spline": addSpline(m, c.pts.map(arg), c.control, c.degree, false); break;
    }
  }
  if (plan.fixed) for (let i = 0; i < ids.length; i++) addConstraint(m, { kind: "fix", point: ids[i]!, at: plan.points[i]! });
}

/** Upstream fit_simplify: the smallest Simplify distance (mm on the drawing, to 0.01) at which the insert would add
 *  `geom` to an empty sketch, 0 when it fits as drawn, null when no distance up to the cap (a hundredth of its span, and
 *  MAX_SIMPLIFY_MM) does. Counted as the insert adds it, with the join tolerance it uses by default: points and curves
 *  past MAX_ENTITIES (the sketch's origin is one) do not fit, nor a point outside the modelling range as drawn, nor
 *  (NuoCAD's) more unknowns than the solver takes (solverLoad), which `fixed` does not change. */
export function fitSimplify(geom: readonly DrawingGeom[], span: number): number | null {
  const cap = Math.min(MAX_SIMPLIFY_MM, span * 0.01);
  if (!(cap > 0 && Number.isFinite(cap))) return null;
  const same = (q: Vec2) => q;
  const fits = (d: number) => {
    const cut = d > 0 ? simplifyLines(geom, d, DEFAULT_TOLERANCE_MM).geom : geom;
    if (cut.length > MAX_ENTITIES) return false;
    let plan: DrawingPlan;
    try {
      plan = planDrawing(cut, same, 1, DEFAULT_TOLERANCE_MM);
    } catch (e) {
      // A point outside the modelling range, as drawn: upstream's add_geometry fails there too, so nothing fits.
      if (e instanceof DrawingError) return false;
      throw e;
    }
    return 1 + plan.points.length + plan.curves.length <= MAX_ENTITIES && solverRefusal(plan, false, { unknowns: 0, equations: 0 }) === null;
  };
  if (fits(0)) return 0;
  if (!fits(cap)) return null;
  // Bisect for the smallest distance that fits, on the 0.01 mm the window's box steps in.
  let no = 0, yes = cap;
  for (let i = 0; i < 40; i++) {
    if (yes - no <= 0.005) break;
    const mid = Math.ceil(((no + yes) / 2) * 100) / 100;
    if (mid <= no || mid >= yes) break;
    if (fits(mid)) yes = mid;
    else no = mid;
  }
  return cap >= 0.01 ? Math.ceil(yes * 100) / 100 : yes;
}
