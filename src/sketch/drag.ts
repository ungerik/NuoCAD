// Dragging sketch geometry, ported in behaviour from solidcraft's crates/engine/src/cmd/sketch_drag.rs (drag_entity, plan,
// plan_group, step_count and its step guards) onto planegcs. The grabbed entity follows the cursor where it can: a point
// moves to it, a line slides by the cursor's move, a circle or arc grabbed on its edge takes the cursor's distance from its
// centre as its radius, and `with` slides the rest of a selection along as one. The rest of the sketch moves as little as it
// can and stays on the solution it started on.
//
// Upstream holds the dragged geometry exactly and, where that cannot be solved, halves the way and corrects toward the
// cursor in a second pass. planegcs has FreeCAD's drag built in instead: `temporary` targets solved as a least-squares
// subsystem under the constraints (SolveOptions.toward), so a step the constraints cannot follow exactly lands as near as
// they allow. What upstream's steps are for stays: a long move is walked in short steps, each solved from the last
// (continuation keeps the elbow of a two-link arm on its side), and a step that shrinks a line or circle to a point, sweeps
// an arc through its own start, or flings geometry far away is undone and the drag ends before it. One difference: a line
// slides both its ends by the move (FreeCAD's way), where upstream keeps the grabbed material point under the cursor
// through a rotation (LineGrab); a line pinned at one end turns toward the cursor either way.

import type { Vec2 } from "../kernel/types.js";
import { arcAngles, curveById, curvePoints, dist, lineEnds, radiusOf, resolvePoint, type SketchModel } from "./model.js";
import type { SolveOptions, SolveReport } from "./solver.js";

/** Longest step, as a fraction of the smallest length or radius of the dragged geometry (upstream STEP_FRACTION). */
export const STEP_FRACTION = 0.25;
/** Shortest step (mm), so a tiny feature cannot make a drag crawl (upstream MIN_STEP). */
export const MIN_STEP = 1e-3;
/** Most steps one drag is split into (upstream MAX_STEPS). */
export const MAX_STEPS = 64;
/** Halvings of the way to a step that could not be taken, to stop as close before it as that finds. */
const HALVINGS = 8;
/** An arc whose sweep gets this close (radians) to 0 or a full turn has run into its start (upstream SWEEP_EPS). */
const SWEEP_EPS = 1e-6;
/** A line or circle longer or wider than SHRINK_FROM before a step and under SHRINK_TO after it was shrunk to a point. */
const SHRINK_FROM = 1e-3;
const SHRINK_TO = 1e-4;
/** A step that moves some point further than this many times the sketch's size and the drag's way has thrown the
 *  geometry to a far solution (upstream FLUNG). */
const FLUNG = 1000;
/** The most entities `with` may name beside the grabbed one. */
export const MAX_WITH = 10_000;

export interface DragTarget {
  /** A point (an id, or `<curve>.start|end|center`) or a curve id. */
  readonly entity: string;
  /** Where the entity was grabbed (a line's material point; a circle's edge); a point's own position when absent. */
  readonly from?: Vec2;
  readonly to: Vec2;
  /** The rest of a selection, moved with the entity by the cursor's move as one; circles keep their radii. */
  readonly with?: readonly string[];
}

export interface Dragged {
  /** The part of the way from where it was grabbed to the cursor the grab followed (0..1, upstream `reached`). */
  readonly reached: number;
  /** Where the grab ended up (upstream `at`). */
  readonly at: Vec2;
  /** Solves the drag took (steps and halvings). */
  readonly solves: number;
}

type Solve = (m: SketchModel, options?: SolveOptions) => SolveReport;

/** What a drag moves from where it is (t = 0) to where the cursor puts it (t = 1) (upstream Path). */
type Path =
  /** Points slide by `d`; `radii` are held where they are (a selection's circles). */
  | { readonly kind: "slide"; readonly pts: readonly (readonly [string, Vec2])[]; readonly d: Vec2; readonly radii: readonly (readonly [string, number])[] }
  /** A circle's radius follows the cursor about its held centre. */
  | { readonly kind: "radius"; readonly circle: string; readonly center: readonly [string, Vec2]; readonly from: number; readonly to: number }
  /** An arc's ends move along their rays from the held centre to the cursor's radius. */
  | { readonly kind: "arc"; readonly center: readonly [string, Vec2]; readonly ends: readonly (readonly [string, Vec2])[]; readonly from: number; readonly to: number };

/** The grab whose progress `reached` and `at` report. */
type Grab = { readonly kind: "point"; readonly point: string; readonly start: Vec2 } | { readonly kind: "line"; readonly line: string; readonly s: number } | { readonly kind: "round"; readonly curve: string };

/**
 * Drags `t.entity` in place in `m` (upstream drag_entity): the walk from where it is to where the cursor puts it, in steps
 * each solved from the last with the moved geometry as temporary targets. A step that fails or trips a guard is
 * approached by halving, and the drag ends at the last step that held. A sketch whose constraints do not solve at all
 * takes the move unsolved, as upstream leaves a step placed for the edit's ordinary solve to judge. Throws RangeError
 * for an entity the sketch does not have.
 */
export function dragEntity(m: SketchModel, t: DragTarget, solve: Solve): Dragged {
  const to = t.to;
  const { path, grab, from } = plan(m, t);
  const length = pathLength(path);
  const n = stepCount(m, path, length);
  const asFound = Geometry.take(m);
  const reach = FLUNG * Math.max(extent(m) + length, 1);
  let solves = 0;
  /** Whether the sketch follows the path to `s`; a step that does not is undone. */
  const step = (s: number): boolean => {
    const last = Geometry.take(m);
    solves++;
    const ok = solve(m, { toward: targets(path, s) }).status === "ok";
    if (ok && !last.shrank(m) && !last.sweepWrapped(m) && !last.flung(m, reach) && !asFound.squashed(m)) return true;
    last.restore(m);
    return false;
  };
  let done = 0;
  if (length > 0) {
    for (let i = 1; i <= n; i++) {
      const s = i / n;
      if (step(s)) {
        done = s;
        continue;
      }
      let hi = s;
      for (let h = 0; h < HALVINGS; h++) {
        const mid = (done + hi) / 2;
        if (step(mid)) done = mid;
        else hi = mid;
      }
      break;
    }
    // Nothing held, not even a short way: when the sketch does not solve as it is, the move is placed unsolved.
    if (done === 0 && solve(structuredClone(m)).status !== "ok") {
      solves++;
      place(m, path, 1);
    }
  }
  return { ...progress(m, grab, from, to), solves };
}

/** The path the drag takes and the grab it reports (upstream plan / plan_group). */
function plan(m: SketchModel, t: DragTarget): { path: Path; grab: Grab; from: Vec2 } {
  const point = resolvePoint(m, t.entity);
  const curve = point ? null : m.curves.find((c) => c.id === t.entity);
  if (!point && !curve) throw new RangeError(`unknown sketch entity ${t.entity}`);
  const pos = (id: string): Vec2 => m.points.find((p) => p.id === id)!.pos;
  const grab: Grab = point
    ? { kind: "point", point, start: pos(point) }
    : curve!.type === "line"
      ? { kind: "line", line: curve!.id, s: lineParam(m, curve!.id, t.from ?? midpoint(...lineEnds(m, curve!))) }
      : { kind: "round", curve: curve!.id };
  const from: Vec2 = t.from ?? (point ? pos(point) : curve!.type === "line" ? midpoint(...lineEnds(m, curve!)) : pos(curve!.center));
  if (t.with?.length) {
    // A selection slides as one by the cursor's move; a grabbed point's own way decides it (as plan does for a point).
    const d = sub(t.to, point ? pos(point) : from);
    const pts = new Set<string>();
    const radii: [string, number][] = [];
    for (const id of [t.entity, ...t.with]) {
      const q = resolvePoint(m, id);
      if (q) {
        pts.add(q);
        continue;
      }
      const c = m.curves.find((x) => x.id === id);
      if (!c) throw new RangeError(`unknown sketch entity ${id}`);
      for (const p of curvePoints(c)) pts.add(p);
      if (c.type === "circle") radii.push([c.id, c.r]);
    }
    return { path: { kind: "slide", pts: [...pts].map((q) => [q, pos(q)] as const), d, radii }, grab, from };
  }
  if (point) return { path: { kind: "slide", pts: [[point, pos(point)]], d: sub(t.to, pos(point)), radii: [] }, grab, from };
  const c = curve!;
  if (c.type === "line") return { path: { kind: "slide", pts: [[c.start, pos(c.start)], [c.end, pos(c.end)]], d: sub(t.to, from), radii: [] }, grab, from };
  // A cursor on the centre leaves the radius as it is.
  const o = pos(c.center), r = radiusOf(m, c);
  const r1 = dist(o, t.to) > 1e-9 ? dist(o, t.to) : r;
  if (c.type === "circle") return { path: { kind: "radius", circle: c.id, center: [c.center, o], from: r, to: r1 }, grab, from };
  const ends = [c.start, c.end].flatMap((q) => {
    const u = unit(sub(pos(q), o));
    return u ? [[q, u] as const] : [];
  });
  return { path: { kind: "arc", center: [c.center, o], ends, from: r, to: r1 }, grab, from };
}

/** The temporary targets of the path at `s` (SolveOptions.toward). */
function targets(path: Path, s: number): NonNullable<SolveOptions["toward"]> {
  switch (path.kind) {
    case "slide": return { points: path.pts.map(([q, p]) => [q, [p[0] + path.d[0] * s, p[1] + path.d[1] * s]] as const), radii: path.radii };
    case "radius": return { points: [path.center], radii: [[path.circle, lerp(path.from, path.to, s)]] };
    case "arc": {
      const r = lerp(path.from, path.to, s), o = path.center[1];
      return { points: [path.center, ...path.ends.map(([q, u]) => [q, [o[0] + u[0] * r, o[1] + u[1] * r]] as const)] };
    }
  }
}

/** Puts the moved geometry where it is at `s` along the path, unsolved. */
function place(m: SketchModel, path: Path, s: number): void {
  const { points = [], radii = [] } = targets(path, s);
  for (const [q, p] of points) {
    const pt = m.points.find((x) => x.id === q)!;
    if (!pt.fixed) pt.pos = [p[0], p[1]];
  }
  for (const [id, r] of radii) {
    const c = curveById(m, id);
    if (c.type === "circle") c.r = r;
  }
}

function pathLength(path: Path): number {
  return path.kind === "slide" ? Math.hypot(path.d[0], path.d[1]) : Math.abs(path.to - path.from);
}

/** Steps of at most STEP_FRACTION of the smallest length or radius among the curves the drag moves (upstream
 *  step_count): at least one, at most MAX_STEPS. */
function stepCount(m: SketchModel, path: Path, length: number): number {
  const moved = new Set(path.kind === "slide" ? path.pts.map(([q]) => q) : [path.center[0], ...(path.kind === "arc" ? path.ends.map(([q]) => q) : [])]);
  let size = Infinity;
  for (const c of m.curves) {
    if (!curvePoints(c).some((q) => moved.has(q))) continue;
    const s = c.type === "line" ? dist(...lineEnds(m, c)) : radiusOf(m, c);
    if (s > 1e-9) size = Math.min(size, s);
  }
  if (!Number.isFinite(size)) return 1;
  const n = Math.ceil(length / Math.max(STEP_FRACTION * size, MIN_STEP));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_STEPS) : 1;
}

/** How far the grab got toward the cursor, and where it is (upstream Dragged::at and reached). */
function progress(m: SketchModel, grab: Grab, from: Vec2, to: Vec2): { reached: number; at: Vec2 } {
  let at: Vec2;
  let start = from;
  if (grab.kind === "point") {
    at = m.points.find((p) => p.id === grab.point)!.pos;
    start = grab.start;
  } else if (grab.kind === "line") {
    const [a, b] = lineEnds(m, curveById(m, grab.line));
    at = [a[0] + (b[0] - a[0]) * grab.s, a[1] + (b[1] - a[1]) * grab.s];
  } else {
    const c = curveById(m, grab.curve);
    const o = m.points.find((p) => p.id === (c as { center: string }).center)!.pos;
    const u = unit(sub(to, o)) ?? unit(sub(from, o)) ?? [1, 0];
    const r = radiusOf(m, c);
    at = [o[0] + u[0] * r, o[1] + u[1] * r];
  }
  const way = sub(to, start), len2 = way[0] * way[0] + way[1] * way[1];
  const reached = len2 < 1e-24 ? 1 : Math.max(0, Math.min(1, ((at[0] - start[0]) * way[0] + (at[1] - start[1]) * way[1]) / len2));
  return { reached, at: [at[0], at[1]] };
}

/** The point positions and circle radii a step changes, kept to undo it, and the guards that judge it (upstream Geometry). */
class Geometry {
  private constructor(
    private readonly pos: ReadonlyMap<string, Vec2>,
    private readonly radii: ReadonlyMap<string, number>,
    private readonly lengths: ReadonlyMap<string, number>,
    private readonly sweeps: ReadonlyMap<string, number>,
  ) {}

  static take(m: SketchModel): Geometry {
    const lengths = new Map<string, number>(), sweeps = new Map<string, number>(), radii = new Map<string, number>();
    for (const c of m.curves) {
      if (c.type === "line") lengths.set(c.id, dist(...lineEnds(m, c)));
      else radii.set(c.id, radiusOf(m, c));
      if (c.type === "arc") sweeps.set(c.id, sweep(m, c.id));
    }
    return new Geometry(new Map(m.points.map((p) => [p.id, p.pos])), radii, lengths, sweeps);
  }

  restore(m: SketchModel): void {
    for (const p of m.points) {
      const at = this.pos.get(p.id);
      if (at) p.pos = at;
    }
    for (const c of m.curves) {
      const r = this.radii.get(c.id);
      if (c.type === "circle" && r !== undefined) c.r = r;
    }
  }

  /** Did the step shrink a line or circle to a point? A line with no length has no direction left for the constraints on
   *  it (upstream #9062: a horizontal line pressed to 1e-5 mm let a point it could not reach sit on it). */
  shrank(m: SketchModel): boolean {
    for (const c of m.curves) {
      const was = c.type === "line" ? this.lengths.get(c.id) : this.radii.get(c.id);
      if (was === undefined || was <= SHRINK_FROM) continue;
      const now = c.type === "line" ? dist(...lineEnds(m, c)) : radiusOf(m, c);
      if (!(now >= SHRINK_TO)) return true;
    }
    return false;
  }

  /** Did the step drive an arc's end through its start: the sweep jumped through 0 or a full turn, or ran onto one? */
  sweepWrapped(m: SketchModel): boolean {
    for (const [id, was] of this.sweeps) {
      if (!m.curves.some((c) => c.id === id)) continue;
      const now = sweep(m, id);
      const near = (x: number) => x < SWEEP_EPS || x > 2 * Math.PI - SWEEP_EPS;
      if (Math.abs(now - was) > Math.PI || (near(now) && !near(was))) return true;
    }
    return false;
  }

  /** Did the step throw some point further than `reach` (or to no number at all)? */
  flung(m: SketchModel, reach: number): boolean {
    return m.points.some((p) => {
      const was = this.pos.get(p.id);
      return was !== undefined && !(dist(was, p.pos) <= reach);
    });
  }

  /** Was a line pressed to under 1/1000 of the length it had when the drag found it? */
  squashed(m: SketchModel): boolean {
    return m.curves.some((c) => {
      const was = c.type === "line" ? this.lengths.get(c.id) : undefined;
      return was !== undefined && was > SHRINK_FROM && !(dist(...lineEnds(m, c)) >= was * 1e-3);
    });
  }
}

/** An arc's sweep in (0, 2π]. */
function sweep(m: SketchModel, id: string): number {
  const a = curveById(m, id);
  if (a.type !== "arc") return 0;
  const [a0, a1] = arcAngles(m, a);
  return a1 - a0;
}

/** Where `q` lies along a line, as a fraction of the way from its start to its end (clamped to the line). */
function lineParam(m: SketchModel, id: string, q: Vec2): number {
  const [a, b] = lineEnds(m, curveById(m, id));
  const d = sub(b, a), len2 = d[0] * d[0] + d[1] * d[1];
  return len2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / len2)) : 0.5;
}

/** The radius of the smallest circle about the sketch origin that holds every point (the sketch's size). */
function extent(m: SketchModel): number {
  return m.points.reduce((r, p) => Math.max(r, Math.hypot(p.pos[0], p.pos[1])), 0);
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function sub(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

function unit(v: Vec2): Vec2 | null {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : null;
}

function lerp(a: number, b: number, s: number): number {
  return a + (b - a) * s;
}
