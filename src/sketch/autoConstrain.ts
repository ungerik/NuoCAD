// sketch.auto_constrain (upstream crates/engine/src/cmd/sketch_constraints.rs auto, run_auto and try_add at 578451de):
// infer the constraints the drawing nearly has, then, with `dimensions`, dimension it until nothing is left free.
// Each candidate is kept only when the sketch still solves and loses a degree of freedom, in upstream's order:
// coincident points within `tolerance`, horizontal or vertical lines within `angle_tolerance`, tangent joints of a
// line or arc meeting an arc; then a diameter for each circle, a radius for each arc and a length for each line; then
// every point's horizontal and vertical distance from the datum. The step records what it added (SketchDecision), so a
// replay after an earlier change applies the same constraints instead of inferring again.
//
// sketch.auto_constrain_from_datum (upstream's runs the same inference) is NuoCAD's own way with the same candidates:
// what goes in and in which order is the caller's, and every one tried is answered for.

import type { Vec2 } from "../kernel/types.js";
import { groupGuard } from "./groups.js";
import { addConstraint, centerOf, coincidentGroups, curveById, pointById, resolvePoint, ORIGIN, type ConstraintKind, type SketchModel } from "./model.js";
import type { Solve } from "./solver.js";

/** The most candidates one run tries (upstream MAX_TRIALS): each costs a solve. */
export const MAX_AUTO_TRIALS = 2000;
const DEFAULT_TOLERANCE = 0.01;
const DEFAULT_ANGLE_TOLERANCE = 1;

export interface AutoConstrained {
  /** The constraint ids added, in the order they were tried. */
  readonly added: readonly string[];
  /** The degrees of freedom left. */
  readonly dof: number;
}

/** A tolerance as upstream reads it: a number above 0 and below 1e9, else the default. */
function tolerance(v: unknown, fallback: number): number {
  return typeof v === "number" && v > 0 && v < 1e9 ? v : fallback;
}

export function autoConstrain(m: SketchModel, p: Record<string, unknown>, solve: Solve): AutoConstrained {
  const tol = tolerance(p["tolerance"], DEFAULT_TOLERANCE);
  const atol = (tolerance(p["angle_tolerance"], DEFAULT_ANGLE_TOLERANCE) * Math.PI) / 180;
  if (p["dimensions"] !== undefined && typeof p["dimensions"] !== "boolean") throw new RangeError("dimensions must be true or false");
  const dims = p["dimensions"] !== false;
  const datum = p["datum"] === undefined ? ORIGIN : datumOf(m, p["datum"]);
  // The values of existing dimensions applied: a sketch whose constraints conflict is refused.
  let dof = solvable(m, solve);
  const added: string[] = [];
  let trials = 0;
  /** Upstream try_add: keep `k` when it removes a degree of freedom and the sketch still solves; else leave it as it was. */
  const attempt = (k: ConstraintKind) => {
    if (dof === 0 || trials >= MAX_AUTO_TRIALS) return;
    trials++;
    const trial = structuredClone(m), guard = groupGuard(trial);
    let id: string;
    try {
      id = addConstraint(trial, k).id;
      // Nothing may drive wholly inside a group, which holds its own shape.
      guard?.(trial, false);
    } catch {
      return;
    }
    const rep = solve(trial);
    if (rep.status !== "ok" || rep.dof >= dof) return;
    m.points = trial.points;
    m.curves = trial.curves;
    m.constraints = trial.constraints;
    m.counters = trial.counters;
    dof = rep.dof;
    added.push(id);
  };
  for (const phase of ["coincident", "direction", "tangent", ...(dims ? (["sizes", "positions"] as const) : [])] as const) candidates(m, phase, { tol, atol, datum }, attempt);
  return { added, dof };
}

/** The point a `datum` param names. */
export function datumOf(m: SketchModel, v: unknown): string {
  const d = typeof v === "string" ? resolvePoint(m, v) : null;
  if (!d) throw new RangeError(`unknown point ${String(v)}`);
  return d;
}

/** The freedom of a sketch that solves; throws for one that does not. */
export function solvable(m: SketchModel, solve: Solve): number {
  const start = solve(m);
  if (start.status !== "ok") throw new RangeError(`the sketch constraints conflict (${start.conflicting.join(", ") || "it does not solve"})`);
  return start.dof;
}

/** What a phase looks for: points that lie together, level and upright lines, curves that run on smoothly, the diameter of
 *  each circle with the radius of each arc (`round`) and the length of each line (`lengths`), both in the order drawn
 *  (`sizes`), and each point's distances along x and y from the datum. */
export type Phase = "coincident" | "direction" | "tangent" | "round" | "lengths" | "sizes" | "positions";

/** Offers `attempt` each candidate of a phase, read from the sketch as it stands then: `attempt` may change it. `only`: of
 *  candidates that name others than these curves and points, none. */
export function candidates(m: SketchModel, phase: Phase, { tol, atol, datum, only }: { tol: number; atol: number; datum: string; only?: ReadonlySet<string> }, attempt: (k: ConstraintKind) => void): void {
  const at = (q: string) => pointById(m, q).pos;
  const may = (id: string) => !only || only.has(id);
  const curveIds = m.curves.map((c) => c.id).filter(may);
  switch (phase) {
    case "coincident": {
      const ids = m.points.map((q) => q.id);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          if (!may(ids[i]!) && !may(ids[j]!)) continue;
          const a = at(ids[i]!), b = at(ids[j]!);
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= tol) attempt({ kind: "coincident", a: ids[i]!, b: ids[j]! });
        }
      }
      return;
    }
    // Horizontal and vertical lines.
    case "direction":
      for (const id of curveIds) {
        const c = curveById(m, id);
        if (c.type !== "line") continue;
        const a = at(c.start), b = at(c.end), ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        if (Math.asin(Math.abs(Math.sin(ang))) <= atol) attempt({ kind: "horizontal", curve: id });
        else if (Math.asin(Math.abs(Math.cos(ang))) <= atol) attempt({ kind: "vertical", curve: id });
      }
      return;
    case "tangent": return tangentJoints(m, curveIds, atol, attempt);
    // Construction curves have degrees of freedom too: they are dimensioned like profile curves.
    case "round":
    case "lengths":
    case "sizes":
      for (const id of curveIds) {
        const c = curveById(m, id);
        if (c.type === "line" ? phase === "round" : phase === "lengths") continue;
        if (c.type === "circle") attempt({ kind: "diameter", curve: id, value: 2 * c.r });
        // sqrt, not Math.hypot (model.ts radiusOf): the value is recorded, and hypot's last bit differs between engines.
        else if (c.type === "arc") {
          const o = at(c.center), s = at(c.start);
          attempt({ kind: "radius", curve: id, value: Math.sqrt((s[0] - o[0]) ** 2 + (s[1] - o[1]) ** 2) });
        }
        else if (c.type === "line") {
          const a = at(c.start), b = at(c.end);
          // sqrt, not Math.hypot: the value is recorded, and hypot's last bit differs between JavaScript engines.
          attempt({ kind: "length", curve: id, value: Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) });
        }
      }
      return;
    case "positions": {
      const d = at(datum);
      for (const q of m.points.map((x) => x.id)) {
        if (q === datum || !may(q)) continue;
        const pos = at(q);
        attempt({ kind: "distance_x", a: datum, b: q, value: Math.abs(pos[0] - d[0]) });
        attempt({ kind: "distance_y", a: datum, b: q, value: Math.abs(pos[1] - d[1]) });
      }
    }
  }
}

/** Tangent joints: a line or an arc and an arc meeting at an end, their directions there parallel. NuoCAD joins drawn
 *  ends with a coincident tie where upstream shares one point, so an end meets another when the two are one point or
 *  tied (the ties the coincident pass just added included). */
function tangentJoints(m: SketchModel, curveIds: readonly string[], atol: number, attempt: (k: ConstraintKind) => void): void {
  const at = (q: string) => pointById(m, q).pos;
  const groups = coincidentGroups(m), group = (q: string) => groups.get(q) ?? q;
  for (let i = 0; i < curveIds.length; i++) {
    for (let j = i + 1; j < curveIds.length; j++) {
      const ci = curveById(m, curveIds[i]!), cj = curveById(m, curveIds[j]!);
      // A line or an arc and an arc (an ellipse or a spline is not tried, as upstream's run_auto does not).
      if (ci.type !== "line" && ci.type !== "arc") continue;
      if (cj.type !== "line" && cj.type !== "arc") continue;
      if (ci.type !== "arc" && cj.type !== "arc") continue;
      let ends: [string, string] | undefined;
      for (const p of [ci.start, ci.end]) for (const q of [cj.start, cj.end]) if (!ends && group(p) === group(q)) ends = [p, q];
      if (!ends) continue;
      const dir = (c: typeof ci, end: string): Vec2 | null => {
        let d: Vec2;
        if (c.type === "line") {
          const a = at(c.start), b = at(c.end);
          d = [b[0] - a[0], b[1] - a[1]];
        } else {
          const q = at(end), o = centerOf(m, c);
          d = [-(q[1] - o[1]), q[0] - o[0]];
        }
        const l = Math.hypot(d[0], d[1]);
        return l > 0 ? [d[0] / l, d[1] / l] : null;
      };
      const u = dir(ci, ends[0]), v = dir(cj, ends[1]);
      if (u && v && Math.abs(u[0] * v[1] - u[1] * v[0]) <= Math.sin(atol)) attempt({ kind: "tangent", a: ci.id, b: cj.id });
    }
  }
}
