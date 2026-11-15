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
import { along, arcAngles, centerOf, curveById, curvePoints, dist, lineEnds, pointById, radiusOf, resolvePoint, sub, type SketchCurve, type SketchModel } from "./model.js";
import type { Solve, SolveOptions } from "./solver.js";

/** Longest step, as a fraction of the smallest length or radius of the dragged geometry (upstream STEP_FRACTION). */
const STEP_FRACTION = 0.25;
/** Shortest step (mm), so a tiny feature cannot make a drag crawl (upstream MIN_STEP). */
const MIN_STEP = 1e-3;
/** Most steps one drag is split into (upstream MAX_STEPS). */
const MAX_STEPS = 64;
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

export interface DragTarget {
  /** A point (an id, or `<curve>.start|end|center`) or a curve id. */
  readonly entity: string;
  /** Where a curve was grabbed (a line's material point; a circle's edge); a line's midpoint or a round curve's centre
   *  when absent. Ignored for a point, which moves from where it is. */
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
}

/** What a drag moves from where it is (t = 0) to where the cursor puts it (t = 1) (upstream Path). */
type Path =
  /** Points slide by `d`; `radii` are held where they are (a selection's circles). */
  | { readonly kind: "slide"; readonly pts: readonly (readonly [string, Vec2])[]; readonly d: Vec2; readonly radii: readonly (readonly [string, number])[] }
  /** A circle's radius follows the cursor about its held centre. */
  | { readonly kind: "radius"; readonly circle: string; readonly center: readonly [string, Vec2]; readonly from: number; readonly to: number }
  /** An arc's ends move along their rays from the held centre to the cursor's radius. */
  | { readonly kind: "arc"; readonly center: readonly [string, Vec2]; readonly ends: readonly (readonly [string, Vec2])[]; readonly from: number; readonly to: number };

/** The grab whose progress `reached` and `at` report. */
type Grab = { readonly kind: "point"; readonly point: string } | { readonly kind: "line"; readonly line: string; readonly s: number } | { readonly kind: "round"; readonly curve: string; readonly center: string };

/**
 * Drags `t.entity` in place in `m` (upstream drag_entity): the walk from where it is to where the cursor puts it, in steps
 * each solved from the last with the moved geometry as temporary targets. A step that fails or trips a guard is
 * approached by halving, and the drag ends at the last step that held. A sketch whose constraints do not solve at all
 * takes the move unsolved, as upstream leaves a step placed for the edit's ordinary solve to judge. Throws RangeError
 * for an entity the sketch does not have.
 */
export function dragEntity(m: SketchModel, t: DragTarget, solve: Solve): Dragged {
  const { path, grab, start } = plan(m, t);
  const length = pathLength(path);
  const n = stepCount(m, path, length);
  const found = Geometry.take(m);
  const reach = FLUNG * Math.max(extent(m) + length, 1);
  /** The geometry after the last step that held. */
  let last = found;
  /** Whether the sketch follows the path to `s`; a step that does not is undone. */
  const step = (s: number): boolean => {
    if (solve(m, { toward: targets(path, s) }).status === "ok") {
      const now = Geometry.take(m);
      if (!now.shrankSince(last) && !now.wrappedSince(last) && !now.flungSince(last, reach) && !now.squashedSince(found)) {
        last = now;
        return true;
      }
    }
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
    if (done === 0 && solve(structuredClone(m)).status !== "ok") place(m, path, 1);
  }
  return progress(m, grab, start, t.to);
}

/** The path the drag takes, the grab it reports, and where the grab starts (upstream plan / plan_group): a point where
 *  it is, a curve where it was grabbed (when not given, a line's midpoint or a round curve's centre). */
function plan(m: SketchModel, t: DragTarget): { path: Path; grab: Grab; start: Vec2 } {
  const pos = (id: string): Vec2 => pointById(m, id).pos;
  /** The point an id resolves to, or the curve it names. */
  const entity = (id: string): string | SketchCurve => {
    const e = resolvePoint(m, id) ?? m.curves.find((c) => c.id === id);
    if (!e) throw new RangeError(`unknown sketch entity ${id}`);
    return e;
  };
  const e = entity(t.entity);
  const start = typeof e === "string" ? pos(e) : (t.from ?? (e.type === "line" ? midpoint(...lineEnds(m, e)) : centerOf(m, e)));
  const grab: Grab =
    typeof e === "string" ? { kind: "point", point: e } : e.type === "line" ? { kind: "line", line: e.id, s: along(...lineEnds(m, e), start, 0.5) } : { kind: "round", curve: e.id, center: e.center };
  // A selection, a point and a line slide by the cursor's move from where the grab starts.
  const d = sub(t.to, start);
  if (t.with?.length) {
    const pts = new Set<string>();
    const radii: [string, number][] = [];
    for (const x of [e, ...t.with.map(entity)]) {
      if (typeof x === "string") {
        pts.add(x);
        continue;
      }
      for (const q of curvePoints(x)) pts.add(q);
      if (x.type === "circle") radii.push([x.id, x.r]);
    }
    return { path: { kind: "slide", pts: [...pts].map((q) => [q, pos(q)] as const), d, radii }, grab, start };
  }
  if (typeof e === "string" || e.type === "line") {
    const pts = typeof e === "string" ? [e] : [e.start, e.end];
    return { path: { kind: "slide", pts: pts.map((q) => [q, pos(q)] as const), d, radii: [] }, grab, start };
  }
  // A cursor on the centre leaves the radius as it is.
  const o = pos(e.center), r = radiusOf(m, e);
  const r1 = dist(o, t.to) > 1e-9 ? dist(o, t.to) : r;
  if (e.type === "circle") return { path: { kind: "radius", circle: e.id, center: [e.center, o], from: r, to: r1 }, grab, start };
  const ends = [e.start, e.end].flatMap((q) => {
    const u = unit(sub(pos(q), o));
    return u ? [[q, u] as const] : [];
  });
  return { path: { kind: "arc", center: [e.center, o], ends, from: r, to: r1 }, grab, start };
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
    const pt = pointById(m, q);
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
  const moved = new Set(targets(path, 0).points?.map(([q]) => q));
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
function progress(m: SketchModel, grab: Grab, start: Vec2, to: Vec2): Dragged {
  let at: Vec2;
  if (grab.kind === "point") at = pointById(m, grab.point).pos;
  else if (grab.kind === "line") {
    const [a, b] = lineEnds(m, curveById(m, grab.line));
    at = [a[0] + (b[0] - a[0]) * grab.s, a[1] + (b[1] - a[1]) * grab.s];
  } else {
    const o = pointById(m, grab.center).pos;
    const u = unit(sub(to, o)) ?? unit(sub(start, o)) ?? [1, 0];
    const r = radiusOf(m, curveById(m, grab.curve));
    at = [o[0] + u[0] * r, o[1] + u[1] * r];
  }
  return { reached: along(start, to, at, 1), at: [at[0], at[1]] };
}

/** The point positions, line lengths, radii and arc sweeps after a step: kept to undo the next one, and compared by the
 *  guards that judge it (upstream Geometry). Measured once per step from one position map. */
class Geometry {
  private constructor(
    private readonly pos: ReadonlyMap<string, Vec2>,
    private readonly lengths: ReadonlyMap<string, number>,
    private readonly radii: ReadonlyMap<string, number>,
    private readonly sweeps: ReadonlyMap<string, number>,
  ) {}

  static take(m: SketchModel): Geometry {
    const pos = new Map(m.points.map((p) => [p.id, p.pos]));
    const at = (id: string): Vec2 => pos.get(id)!;
    const lengths = new Map<string, number>(), radii = new Map<string, number>(), sweeps = new Map<string, number>();
    for (const c of m.curves) {
      if (c.type === "line") lengths.set(c.id, dist(at(c.start), at(c.end)));
      else if (c.type === "circle") radii.set(c.id, c.r);
      else {
        radii.set(c.id, dist(at(c.center), at(c.start)));
        const [a0, a1] = arcAngles(m, c);
        sweeps.set(c.id, a1 - a0);
      }
    }
    return new Geometry(pos, lengths, radii, sweeps);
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

  /** Did a line or circle shrink to a point since `before`? A line with no length has no direction left for the
   *  constraints on it (upstream #9062: a horizontal line pressed to 1e-5 mm let a point it could not reach sit on it). */
  shrankSince(before: Geometry): boolean {
    const shrank = (was: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>) => [...was].some(([id, w]) => w > SHRINK_FROM && !(now.get(id)! >= SHRINK_TO));
    return shrank(before.lengths, this.lengths) || shrank(before.radii, this.radii);
  }

  /** Did an arc's end run through its start since `before`: the sweep jumped through 0 or a full turn, or ran onto one? */
  wrappedSince(before: Geometry): boolean {
    return [...before.sweeps].some(([id, was]) => {
      const now = this.sweeps.get(id)!;
      return Math.abs(now - was) > Math.PI || (nearFullOrNone(now) && !nearFullOrNone(was));
    });
  }

  /** Was some point thrown further than `reach` (or to no number at all) since `before`? */
  flungSince(before: Geometry, reach: number): boolean {
    return [...this.pos].some(([id, p]) => {
      const was = before.pos.get(id);
      return was !== undefined && !(dist(was, p) <= reach);
    });
  }

  /** Was a line pressed to under 1/1000 of the length it had when the drag found it (`found`)? */
  squashedSince(found: Geometry): boolean {
    return [...found.lengths].some(([id, was]) => was > SHRINK_FROM && !(this.lengths.get(id)! >= was * 1e-3));
  }
}

/** Whether an arc's sweep is about 0 or a full turn. */
function nearFullOrNone(sweep: number): boolean {
  return sweep < SWEEP_EPS || sweep > 2 * Math.PI - SWEEP_EPS;
}

/** The radius of the smallest circle about the sketch origin that holds every point (the sketch's size). */
function extent(m: SketchModel): number {
  return m.points.reduce((r, p) => Math.max(r, Math.hypot(p.pos[0], p.pos[1])), 0);
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function unit(v: Vec2): Vec2 | null {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : null;
}

function lerp(a: number, b: number, s: number): number {
  return a + (b - a) * s;
}
