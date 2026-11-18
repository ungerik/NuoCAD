// PlanegcsSolver: the SketchSolver seam over @salusoft89/planegcs (FreeCAD's planegcs compiled to WASM,
// LGPL, loaded as a module; accepted by docs/design.md). Gate decision uc2b: this is the first solver;
// solidcraft's LM solver is ported later as a second one. Each ported ConstraintKind maps to the planegcs
// constraints that express it; a constraint that needs several (collinear, fix) gets `<id>#<n>` tags, and
// the report names the constraint itself.

import type { Vec2 } from "../kernel/types.js";
import { Algorithm, DebugMode, GcsWrapper, init_planegcs_module } from "@salusoft89/planegcs";
import { coincidentGroups, curveById, isDimension, lineEnds, pointById, radiusOf, refreshDriven, type SketchConstraint, type SketchCurve, type SketchModel } from "./model.js";
import type { Determination, SketchSolver, SolveOptions, SolveReport } from "./solver.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

/** Pins point `id` at `[x, y]` (`<tag>.x`, `<tag>.y`); a `temporary` pin is a drag target, met as nearly as the
 *  constraints allow. */
function pinPoint(tag: string, id: string, [x, y]: Vec2, temporary = false): Primitive[] {
  const t = temporary ? { temporary } : {};
  return [{ id: `${tag}.x`, type: "coordinate_x", p_id: id, x, ...t }, { id: `${tag}.y`, type: "coordinate_y", p_id: id, y, ...t }];
}

/** Pins a circle's or arc's radius (`<tag>.r`); none for a line. */
function pinRadius(tag: string, c: SketchCurve, radius: number, temporary = false): Primitive[] {
  if (c.type === "line") return [];
  return [{ id: `${tag}.r`, type: c.type === "circle" ? "circle_radius" : "arc_radius", [c.type === "circle" ? "c_id" : "a_id"]: c.id, radius, ...(temporary ? { temporary } : {}) }];
}

/** How far determined() steps off the pose to read the rank again, as a fraction of the largest coordinate (upstream
 *  NEARBY_STEP). */
const NEARBY_STEP = 1e-4;

let modulePromise: Promise<unknown> | null = null;

/** A browser bundle passes `locateFile` with the wasm URL its bundler emitted. */
export async function initPlanegcsSolver(options?: { locateFile?: (file: string) => string }): Promise<PlanegcsSolver> {
  if (!modulePromise) modulePromise = options ? init_planegcs_module(options as never) : init_planegcs_module();
  const mod = (await modulePromise) as { GcsSystem: new () => unknown };
  return new PlanegcsSolver(mod);
}

interface System {
  gcs: GcsWrapper;
  system: { dof: () => number };
}

export class PlanegcsSolver implements SketchSolver {
  constructor(private readonly mod: { GcsSystem: new () => unknown }) {}

  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
    const extra: Primitive[] = [];
    for (const id of options.hold ?? []) extra.push(...pinPoint(`#hold.${id}`, id, pointById(model, id).pos));
    for (const id of options.holdRadii ?? []) {
      const c = curveById(model, id);
      extra.push(...pinRadius(`#hold.${id}`, c, radiusOf(model, c)));
    }
    // planegcs solves `temporary` constraints as a second, least-squares subsystem under the others (FreeCAD's drag).
    for (const [id, at] of options.toward?.points ?? []) extra.push(...pinPoint(`#drag.${id}`, id, at, true));
    for (const [id, radius] of options.toward?.radii ?? []) extra.push(...pinRadius(`#drag.${id}`, curveById(model, id), radius, true));
    // Upstream 2f2cf36d3 (#17852, #18189): a mirror axis resists moving, so it stays put when the geometry it mirrors is
    // edited. planegcs has no per-variable weights: the solve first holds the axes' ends, and its result stands when it
    // solves; an edit the axis must follow (a dimension on the axis itself) falls through to the ordinary solve. Not
    // while something is dragged or held for apply_in_order: the drag of an axis moves it.
    const axes = options.toward || options.hold?.length || options.holdRadii?.length ? [] : mirrorAxisEnds(model);
    if (axes.length) {
      const trial = structuredClone(model);
      const held = this.solveOnce(trial, [...extra, ...axes.flatMap((id) => pinPoint(`#axis.${id}`, id, pointById(model, id).pos))]);
      if (held.status === "ok") {
        model.points = trial.points;
        model.curves = trial.curves;
      }
    }
    return this.solveOnce(model, extra);
  }

  /** One solve of `model` with `extra` primitives (holds, drag targets): positions written back on success. */
  private solveOnce(model: SketchModel, extra: Primitive[]): SolveReport {
    let s = this.system(model, extra);
    try {
      let status = s.gcs.solve();
      // FreeCAD's sketch solve: when DogLeg does not converge and nothing conflicts, Levenberg-Marquardt and then BFGS
      // try the same system afresh (a sketch with redundant constraints, such as a symmetry that already levels a
      // rectangle's sides, can stall DogLeg where both solve it). Their answer stands only when DogLeg, started from it,
      // converges too: either may report success at a least-squares compromise of equations that cannot all hold.
      const converged = (st: number) => st === 0 || st === 1;
      for (const algorithm of [Algorithm.LevenbergMarquardt, Algorithm.BFGS]) {
        if (converged(status) || s.gcs.get_gcs_conflicting_constraints().length) break;
        const alt = this.system(model, extra);
        let check: System | null = null;
        try {
          if (!converged(alt.gcs.solve(algorithm)) || alt.gcs.get_gcs_conflicting_constraints().length) continue;
          const trial = structuredClone(model);
          writeSolution(trial, alt);
          check = this.system(trial, extra);
          const st = check.gcs.solve();
          if (!converged(st)) continue;
          s.gcs.destroy_gcs_module();
          s = check;
          check = null;
          status = st;
        } finally {
          alt.gcs.destroy_gcs_module();
          check?.gcs.destroy_gcs_module();
        }
      }
      const conflicting = tags(s.gcs.get_gcs_conflicting_constraints());
      const redundant = tags(s.gcs.get_gcs_redundant_constraints());
      // Converged (1) is planegcs's answer for a system with redundant but consistent constraints.
      const ok = converged(status) && conflicting.length === 0;
      if (ok) {
        writeSolution(model, s);
        refreshDriven(model);
      }
      return { status: ok ? "ok" : "failed", dof: ok ? s.system.dof() : -1, redundant: ok ? redundant : [], conflicting, solver: "planegcs" };
    } finally {
      s.gcs.destroy_gcs_module();
    }
  }

  /**
   * A point is determined when holding it removes no degree of freedom; a circle's radius likewise. The rank this reads
   * is the Jacobian's at one pose: where a dimension is at a turning point along a freedom (a distance at its longest),
   * that freedom leaves it unchanged to first order and what it does move reads as fixed. So the sketch is measured again
   * a short step along its freedoms, solved back onto its constraints, and only what is determined at both poses counts
   * (upstream 91005b0bf, #17842, Nearby::determined).
   */
  determined(model: SketchModel): Determination {
    const here = this.determinedAt(model);
    if (here.base === 0 || (here.points.size === 0 && here.curves.size === 0)) return here;
    const near = structuredClone(model);
    const size = model.points.reduce((m, p) => Math.max(m, Math.abs(p.pos[0]), Math.abs(p.pos[1])), 1);
    const step = NEARBY_STEP * size;
    // Weights no simple relation ties together, so the step mixes every freedom (upstream null_mix's weights).
    let k = 0;
    const w = () => (k++ % 2 ? -1 : 1) * (1 + 0.5 * ((k * 0.618033988749895) % 1));
    for (const p of near.points) if (!p.fixed) p.pos = [p.pos[0] + step * w(), p.pos[1] + step * w()];
    for (const c of near.curves) if (c.type === "circle") c.r += step * w();
    const back = this.solveOnce(near, []);
    if (back.status !== "ok") return here;
    const there = this.determinedAt(near);
    if (there.base !== here.base) return here;
    return { points: new Set([...here.points].filter((p) => there.points.has(p))), curves: new Set([...here.curves].filter((c) => there.curves.has(c))) };
  }

  private determinedAt(model: SketchModel): Determination & { base: number } {
    const dofWith = (extra: Primitive[]): number => {
      const s = this.system(model, extra);
      try {
        s.gcs.solve();
        return s.system.dof();
      } finally {
        s.gcs.destroy_gcs_module();
      }
    };
    const base = dofWith([]);
    const points = new Set<string>();
    for (const p of model.points) {
      if (p.fixed || base === 0) {
        points.add(p.id);
        continue;
      }
      const d = dofWith(pinPoint("#probe", p.id, p.pos));
      if (d === base) points.add(p.id);
    }
    const curves = new Set<string>();
    for (const c of model.curves) {
      const own = c.type === "line" ? [c.start, c.end] : c.type === "circle" ? [c.center] : [c.center, c.start, c.end];
      if (!own.every((p) => points.has(p))) continue;
      if (c.type === "circle" && base !== 0 && dofWith(pinRadius("#probe", c, c.r)) !== base) continue;
      curves.add(c.id);
    }
    return { points, curves, base };
  }

  private system(model: SketchModel, extra: Primitive[]): System {
    const prims: Primitive[] = [];
    for (const p of model.points) prims.push({ id: p.id, type: "point", x: p.pos[0], y: p.pos[1], fixed: p.fixed });
    for (const c of model.curves) prims.push(...curvePrims(model, c));
    for (const c of model.constraints) prims.push(...constraintPrims(model, c));
    prims.push(...extra);
    const system = new this.mod.GcsSystem() as { dof: () => number };
    const gcs = new GcsWrapper(system as never);
    gcs.debug_mode = DebugMode.NoDebug; // FreeCAD's solver prints to stdout otherwise, which a stdio host cannot afford
    try {
      gcs.push_primitives_and_params(prims as never);
    } catch (e) {
      gcs.destroy_gcs_module();
      throw e;
    }
    return { gcs, system };
  }
}

/** The free end points of every line a symmetry mirrors about. */
function mirrorAxisEnds(model: SketchModel): string[] {
  const out = new Set<string>();
  for (const c of model.constraints) {
    if (c.driven || c.kind.kind !== "symmetric") continue;
    const l = model.curves.find((x) => x.id === (c.kind as { curve: string }).curve);
    if (l?.type !== "line") continue;
    for (const p of [l.start, l.end]) if (!pointById(model, p).fixed) out.add(p);
  }
  return [...out];
}

/** The solved positions of a system into `model`: every free point's position and every circle's radius. */
function writeSolution(model: SketchModel, s: System): void {
  s.gcs.apply_solution();
  const solved = s.gcs.sketch_index.get_primitives() as unknown as Primitive[];
  const points = new Map(model.points.map((p) => [p.id, p]));
  const curves = new Map(model.curves.map((c) => [c.id, c]));
  for (const x of solved) {
    if (x.type === "point") {
      const p = points.get(x.id);
      if (p && !p.fixed) p.pos = [x["x"] as number, x["y"] as number];
    } else if (x.type === "circle") {
      const c = curves.get(x.id);
      if (c?.type === "circle") c.r = x["radius"] as number;
    }
  }
}

function curvePrims(m: SketchModel, c: SketchCurve): Primitive[] {
  switch (c.type) {
    case "line": return [{ id: c.id, type: "line", p1_id: c.start, p2_id: c.end }];
    case "circle": return [{ id: c.id, type: "circle", c_id: c.center, radius: c.r }];
    case "arc": {
      const ctr = pointById(m, c.center).pos, s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
      const a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]);
      let a1 = Math.atan2(e[1] - ctr[1], e[0] - ctr[0]);
      while (a1 <= a0) a1 += 2 * Math.PI;
      return [
        { id: c.id, type: "arc", c_id: c.center, start_id: c.start, end_id: c.end, radius: Math.hypot(s[0] - ctr[0], s[1] - ctr[1]), start_angle: a0, end_angle: a1 },
        { id: `${c.id}#rules`, type: "arc_rules", a_id: c.id },
      ];
    }
  }
}

function constraintPrims(m: SketchModel, c: SketchConstraint): Primitive[] {
  const k = c.kind;
  // A driven (reference) dimension measures and constrains nothing: planegcs would count its value as one more
  // free parameter, so it stays out of the system and refreshDriven sets its value after the solve.
  if (c.driven && isDimension(k)) return [];
  const driving = !c.driven;
  const one = (p: Record<string, unknown> & { type: string }): Primitive[] => [{ ...p, id: c.id, driving }];
  const type = (id: string) => curveById(m, id).type;
  switch (k.kind) {
    case "horizontal": return one({ type: "horizontal_l", l_id: k.curve });
    case "vertical": return one({ type: "vertical_l", l_id: k.curve });
    case "horizontal_points": return one({ type: "horizontal_pp", p1_id: k.a, p2_id: k.b });
    case "vertical_points": return one({ type: "vertical_pp", p1_id: k.a, p2_id: k.b });
    case "coincident": return one({ type: "p2p_coincident", p1_id: k.a, p2_id: k.b });
    case "point_on_curve": {
      const t = type(k.curve);
      return one(t === "line" ? { type: "point_on_line_pl", p_id: k.point, l_id: k.curve } : t === "circle" ? { type: "point_on_circle", p_id: k.point, c_id: k.curve } : { type: "point_on_arc", p_id: k.point, a_id: k.curve });
    }
    case "midpoint": {
      const l = curveById(m, k.curve);
      if (l.type !== "line") throw new RangeError(`${k.curve} is not a line`);
      return one({ type: "p2p_symmetric_ppp", p1_id: l.start, p2_id: l.end, p_id: k.point });
    }
    case "symmetric": return one({ type: "p2p_symmetric_ppl", p1_id: k.a, p2_id: k.b, l_id: k.curve });
    case "parallel": return one({ type: "parallel", l1_id: k.a, l2_id: k.b });
    case "perpendicular": return one({ type: "perpendicular_ll", l1_id: k.a, l2_id: k.b });
    case "collinear": {
      const b = curveById(m, k.b);
      if (b.type !== "line") throw new RangeError(`${k.b} is not a line`);
      return [
        { id: `${c.id}#1`, type: "point_on_line_pl", p_id: b.start, l_id: k.a, driving },
        { id: `${c.id}#2`, type: "point_on_line_pl", p_id: b.end, l_id: k.a, driving },
      ];
    }
    case "tangent": {
      const at = sharedEnd(m, k.a, k.b) ?? endOnCurve(m, k.a, k.b);
      if (at) return one({ type: "angle_via_point", crv1_id: k.a, crv2_id: k.b, p_id: at.point, angle: at.angle });
      let [a, b] = [k.a, k.b];
      const order = { line: 0, circle: 1, arc: 2 } as const;
      if (order[type(a)] > order[type(b)]) [a, b] = [b, a];
      const ta = type(a), tb = type(b);
      if (ta === "line" && tb === "circle") return one({ type: "tangent_lc", l_id: a, c_id: b });
      if (ta === "line" && tb === "arc") return one({ type: "tangent_la", l_id: a, a_id: b });
      if (ta === "circle" && tb === "circle") return one({ type: "tangent_cc", c1_id: a, c2_id: b });
      if (ta === "circle" && tb === "arc") return one({ type: "tangent_ca", c_id: a, a_id: b });
      if (ta === "arc" && tb === "arc") return one({ type: "tangent_aa", a1_id: a, a2_id: b });
      throw new RangeError("tangent needs a circle or an arc");
    }
    case "equal": {
      let [a, b] = [k.a, k.b];
      if (type(a) === "line") return one({ type: "equal_length", l1_id: a, l2_id: b });
      if (type(a) === "arc" && type(b) === "circle") [a, b] = [b, a];
      const ta = type(a), tb = type(b);
      if (ta === "circle" && tb === "circle") return one({ type: "equal_radius_cc", c1_id: a, c2_id: b });
      if (ta === "circle" && tb === "arc") return one({ type: "equal_radius_ca", c1_id: a, a2_id: b });
      return one({ type: "equal_radius_aa", a1_id: a, a2_id: b });
    }
    case "concentric": {
      const ca = curveById(m, k.a), cb = curveById(m, k.b);
      if (ca.type === "line" || cb.type === "line") throw new RangeError("concentric needs circles or arcs");
      return one({ type: "p2p_coincident", p1_id: ca.center, p2_id: cb.center });
    }
    case "fix":
      return [
        { id: `${c.id}#1`, type: "coordinate_x", p_id: k.point, x: k.at[0], driving },
        { id: `${c.id}#2`, type: "coordinate_y", p_id: k.point, y: k.at[1], driving },
      ];
    case "distance": return one({ type: "p2p_distance", p1_id: k.a, p2_id: k.b, distance: k.value });
    case "distance_x":
    case "distance_y": {
      const prop = k.kind === "distance_x" ? "x" : "y";
      const axis = prop === "x" ? 0 : 1;
      // |b − a| along the axis: the sign the points have now.
      const flip = pointById(m, k.b).pos[axis] < pointById(m, k.a).pos[axis];
      const [p, q] = flip ? [k.b, k.a] : [k.a, k.b];
      return one({ type: "difference", param1: { o_id: p, prop }, param2: { o_id: q, prop }, difference: k.value });
    }
    case "point_line_distance": return one({ type: "p2l_distance", p_id: k.point, l_id: k.curve, distance: k.value });
    case "length": {
      const l = curveById(m, k.curve);
      if (l.type !== "line") throw new RangeError(`${k.curve} is not a line`);
      lineEnds(m, l);
      return one({ type: "p2p_distance", p1_id: l.start, p2_id: l.end, distance: k.value });
    }
    case "line_angle": {
      const l = curveById(m, k.curve);
      if (l.type !== "line") throw new RangeError(`${k.curve} is not a line`);
      return one({ type: "p2p_angle", p1_id: l.start, p2_id: l.end, angle: k.value });
    }
    case "radius": return one(type(k.curve) === "circle" ? { type: "circle_radius", c_id: k.curve, radius: k.value } : { type: "arc_radius", a_id: k.curve, radius: k.value });
    case "diameter": return one(type(k.curve) === "circle" ? { type: "circle_diameter", c_id: k.curve, diameter: k.value } : { type: "arc_diameter", a_id: k.curve, diameter: k.value });
    // The distances to a circle's edge (upstream #4064). planegcs reads p2cdistance as |d − r| and c2ldistance as
    // |d| − r, so a point inside or a line cutting the circle keeps its side by continuity, and the cut's reach is the
    // negative gap; c2cdistance reads crossing circles as apart, so an overlap is the negative gap too.
    case "point_circle_distance": return one({ type: "p2cdistance", p_id: k.point, c_id: k.curve, distance: k.value });
    case "line_circle_distance": return one({ type: "c2ldistance", c_id: k.b, l_id: k.a, dist: k.inside ? -k.value : k.value });
    case "circle_distance": return one({ type: "c2cdistance", c1_id: k.a, c2_id: k.b, dist: k.circles === "crossing" ? -k.value : k.value });
    case "arc_length": return one({ type: "arc_length", a_id: k.curve, dist: k.value });
    case "angle": {
      if (!k.flip) return one({ type: "l2l_angle_ll", l1_id: k.a, l2_id: k.b, angle: k.value });
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (a.type !== "line" || b.type !== "line") throw new RangeError("an angle needs two lines");
      return one({ type: "l2l_angle_pppp", l1p1_id: a.start, l1p2_id: a.end, l2p1_id: b.end, l2p2_id: b.start, angle: k.value });
    }
  }
}

/**
 * Two curves (lines or arcs) that meet at an end: FreeCAD's endpoint-to-endpoint tangency, the angle between their
 * tangents at that point held at 0 or π (whichever they are nearer). Tangency to the whole circle (tangent_la) would
 * let the solver satisfy it by shrinking an arc to a point on the line.
 */
function sharedEnd(m: SketchModel, aId: string, bId: string): { point: string; angle: number } | null {
  const a = curveById(m, aId), b = curveById(m, bId);
  if (a.type === "circle" || b.type === "circle") return null;
  const groups = coincidentGroups(m);
  const root = (p: string) => groups.get(p) ?? p;
  for (const p of [a.start, a.end]) {
    const q = [b.start, b.end].find((x) => root(x) === root(p));
    if (!q) continue;
    const ta = tangentAt(m, a, p), tb = tangentAt(m, b, q);
    const angle = Math.atan2(ta[0] * tb[1] - ta[1] * tb[0], ta[0] * tb[0] + ta[1] * tb[1]);
    return { point: p, angle: Math.abs(angle) > Math.PI / 2 ? Math.PI : 0 };
  }
  return null;
}

/**
 * A line's or an arc's end held on the other curve (a driving point-on-curve, the touch Tangent from an end adds,
 * upstream #12092): FreeCAD's endpoint-to-curve tangency, the angle between the tangents at that end held at 0 or π.
 * tangent_lc there is degenerate with the point-on-curve (both read the same distance at the touch), so planegcs would
 * call the tangent redundant although it removes a degree of freedom.
 */
function endOnCurve(m: SketchModel, aId: string, bId: string): { point: string; angle: number } | null {
  for (const [own, other] of [[aId, bId], [bId, aId]] as const) {
    const c = curveById(m, own), o = curveById(m, other);
    if (c.type === "circle") continue;
    for (const p of [c.start, c.end]) {
      if (!m.constraints.some((k) => !k.driven && k.kind.kind === "point_on_curve" && k.kind.point === p && k.kind.curve === other)) continue;
      const ta = tangentAt(m, c, p), tb = tangentOn(m, o, pointById(m, p).pos);
      // 0 or π: parallel either way, so the order the curves are read in does not matter.
      const angle = Math.atan2(ta[0] * tb[1] - ta[1] * tb[0], ta[0] * tb[0] + ta[1] * tb[1]);
      return { point: p, angle: Math.abs(angle) > Math.PI / 2 ? Math.PI : 0 };
    }
  }
  return null;
}

/** A curve's direction at a point on it, as planegcs parametrises it: a line from start to end, a circle or an arc
 *  counter-clockwise. */
function tangentOn(m: SketchModel, c: SketchCurve, q: Vec2): [number, number] {
  if (c.type === "line") {
    const [s, e] = lineEnds(m, c);
    return [e[0] - s[0], e[1] - s[1]];
  }
  const ctr = pointById(m, c.center).pos;
  return [-(q[1] - ctr[1]), q[0] - ctr[0]];
}

/** A curve's direction at one of its ends, as planegcs parametrises it: a line from start to end, an arc counter-clockwise. */
function tangentAt(m: SketchModel, c: SketchCurve, p: string): [number, number] {
  if (c.type === "line") {
    const [s, e] = lineEnds(m, c);
    return [e[0] - s[0], e[1] - s[1]];
  }
  if (c.type === "circle") throw new RangeError(`${c.id} has no ends`);
  const ctr = pointById(m, c.center).pos, q = pointById(m, p).pos;
  return [-(q[1] - ctr[1]), q[0] - ctr[0]];
}

/** planegcs tags back to constraint ids: `<id>#<n>` is part of `<id>`; temporary holds and probes are dropped. */
function tags(ids: readonly unknown[]): string[] {
  return [...new Set(ids.map(String).filter((i) => !i.startsWith("#")).map((i) => i.replace(/#.*$/, "")))];
}
