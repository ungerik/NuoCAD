// One change of a sketch tried on a copy: whether the solver can keep it, what freedom it takes, what moves for it and, where
// it cannot be kept, what is in the way. Nothing of a try reaches the sketch it was made from.

import type { Vec2 } from "../kernel/types.js";
import { groupGuard } from "./groups.js";
import { curveById, dist, pointById, type SketchModel } from "./model.js";
import type { Solve, SolveReport } from "./solver.js";

/** What a change does to a sketch's freedom: it `adds` a hold, is `redundant` (true already and kept by other constraints),
 *  or is in `conflict` with what holds the sketch. */
export type Effect = "adds" | "redundant" | "conflict";

export interface Try {
  readonly effect: Effect;
  /** The sketch with the change, solved; absent in a conflict. */
  readonly model?: SketchModel;
  readonly dof?: number;
  /** How many degrees of freedom it takes. */
  readonly removes: number;
  /** The farthest any point went, or any circle's radius changed, in mm, and which; 0 where nothing did. */
  readonly moved: number;
  readonly mover?: string;
  /** In a conflict: the constraints in the way, and why in words. */
  readonly conflicting?: readonly string[];
  readonly reason?: string;
}

/** What a try asks of the operations layer: the constraints a failed solve conflicts with (sketchops.ts inTheWay), and
 *  whether a solve shrank a curve to nothing (collapsed). */
export interface Judge {
  readonly solve: Solve;
  readonly inTheWay: (m: SketchModel, before: SketchModel, report: SolveReport, solve: Solve) => string[];
  readonly collapsed: (before: SketchModel, after: SketchModel) => boolean;
}

/** How far what `before` holds went in `after`: points and radii the two share, `except` those named. */
export function farthest(before: SketchModel, after: SketchModel, except: ReadonlySet<string> = new Set()): { moved: number; mover?: string } {
  let moved = 0, mover: string | undefined;
  const take = (d: number, id: string) => {
    if (d > moved) [moved, mover] = [d, id];
  };
  const at = new Map(after.points.map((p) => [p.id, p.pos]));
  for (const p of before.points) {
    const q = at.get(p.id);
    if (q && !except.has(p.id)) take(dist(p.pos, q), p.id);
  }
  const wide = new Map(after.curves.flatMap((c) => (c.type === "circle" || c.type === "ellipse" ? [[c.id, c.r] as const] : [])));
  for (const c of before.curves) if (c.type === "circle" || c.type === "ellipse") take(Math.abs((wide.get(c.id) ?? c.r) - c.r), c.id);
  return mover === undefined || moved < 1e-9 ? { moved: 0 } : { moved, mover };
}

/** `change` on a copy of `m`, which solves with `dof` left. `run` solves it, the plain solve when it is absent. Throws what
 *  `change` throws. */
export function tryChange(m: SketchModel, dof: number, judge: Judge, change: (copy: SketchModel) => void, run: (copy: SketchModel) => SolveReport = judge.solve, names = true): Try {
  const copy = structuredClone(m), guard = groupGuard(copy);
  change(copy);
  try {
    guard?.(copy, false);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return { effect: "conflict", removes: 0, moved: 0, conflicting: [], reason: e.message };
  }
  const drawn = structuredClone(copy), report = run(copy);
  if (report.status !== "ok") {
    const conflicting = names ? judge.inTheWay(drawn, m, report, judge.solve) : report.conflicting.filter((id) => m.constraints.some((c) => c.id === id));
    return { effect: "conflict", removes: 0, moved: 0, conflicting, reason: report.reason ?? "the sketch has no solution with it" };
  }
  if (judge.collapsed(m, copy)) return { effect: "conflict", removes: 0, moved: 0, conflicting: names ? judge.inTheWay(drawn, m, { ...report, status: "failed" }, judge.solve) : [], reason: "it holds only by shrinking a curve to nothing" };
  const removes = dof - report.dof;
  return { effect: removes > 0 ? "adds" : "redundant", model: copy, dof: report.dof, removes: Math.max(0, removes), ...farthest(m, copy) };
}

/** Puts a tried sketch in the place of the one it was made from. */
export function adopt(m: SketchModel, tried: SketchModel): void {
  for (const key of Object.keys(m) as (keyof SketchModel)[]) if (!(key in tried)) delete m[key];
  Object.assign(m, tried);
}

/** The size an entity is judged by: a curve's extent, and none for a point. */
export function extentOf(m: SketchModel, curve: string): number {
  const c = curveById(m, curve);
  if (c.type === "circle") return c.r;
  const ids = c.type === "line" ? [c.start, c.end] : c.type === "arc" ? [c.center, c.start] : c.type === "ellipse" ? [c.center, c.major] : [...c.points];
  const at = ids.map((id): Vec2 => pointById(m, id).pos);
  return Math.max(...at.map((p) => dist(p, at[0]!)));
}
