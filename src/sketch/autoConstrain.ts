// sketch.auto_constrain (upstream crates/engine/src/cmd/sketch_constraints.rs auto, run_auto and try_add at 578451de):
// infer the constraints the drawing nearly has, then, with `dimensions`, dimension it until nothing is left free.
// Each candidate is kept only when the sketch still solves and loses a degree of freedom, in upstream's order:
// coincident points within `tolerance`, horizontal or vertical lines within `angle_tolerance`, tangent joints of a
// line or arc meeting an arc; then a diameter for each circle, a radius for each arc and a length for each line; then
// every point's horizontal and vertical distance from the datum. The step records what it added (SketchDecision), so a
// replay after an earlier change applies the same constraints instead of inferring again.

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
  let datum = ORIGIN;
  if (p["datum"] !== undefined) {
    const d = typeof p["datum"] === "string" ? resolvePoint(m, p["datum"]) : null;
    if (!d) throw new RangeError(`unknown point ${String(p["datum"])}`);
    datum = d;
  }
  // The values of existing dimensions applied: a sketch whose constraints conflict is refused.
  const start = solve(m);
  if (start.status !== "ok") throw new RangeError(`the sketch constraints conflict (${start.conflicting.join(", ") || "it does not solve"})`);
  let dof = start.dof;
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
  const at = (q: string) => pointById(m, q).pos;
  // Coincident points.
  const ids = m.points.map((q) => q.id);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = at(ids[i]!), b = at(ids[j]!);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= tol) attempt({ kind: "coincident", a: ids[i]!, b: ids[j]! });
    }
  }
  // Horizontal and vertical lines.
  const curveIds = m.curves.map((c) => c.id);
  for (const id of curveIds) {
    const c = curveById(m, id);
    if (c.type !== "line") continue;
    const a = at(c.start), b = at(c.end), ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (Math.asin(Math.abs(Math.sin(ang))) <= atol) attempt({ kind: "horizontal", curve: id });
    else if (Math.asin(Math.abs(Math.cos(ang))) <= atol) attempt({ kind: "vertical", curve: id });
  }
  // Tangent joints: a line or an arc and an arc meeting at an end, their directions there parallel. NuoCAD joins drawn
  // ends with a coincident tie where upstream shares one point, so an end meets another when the two are one point or
  // tied (the ties the coincident pass just added included).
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
  if (dims) {
    // Construction curves have degrees of freedom too: they are dimensioned like profile curves.
    for (const id of curveIds) {
      const c = curveById(m, id);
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
    // Positions from the datum.
    const d = at(datum);
    for (const q of m.points.map((x) => x.id)) {
      if (q === datum) continue;
      const pos = at(q);
      attempt({ kind: "distance_x", a: datum, b: q, value: Math.abs(pos[0] - d[0]) });
      attempt({ kind: "distance_y", a: datum, b: q, value: Math.abs(pos[1] - d[1]) });
    }
  }
  return { added, dof };
}
