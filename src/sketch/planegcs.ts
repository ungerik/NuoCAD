// PlanegcsSolver: the SketchSolver seam over @salusoft89/planegcs (FreeCAD's planegcs compiled to WASM,
// LGPL, loaded as a module; accepted by docs/design.md). Gate decision uc2b: this is the first solver;
// solidcraft's LM solver is ported later as a second one. Each ported ConstraintKind maps to the planegcs
// constraints that express it; a constraint that needs several (collinear, fix) gets `<id>#<n>` tags, and
// the report names the constraint itself.

import type { Vec2 } from "../kernel/types.js";
import { Algorithm, DebugMode, GcsWrapper, init_planegcs_module, SolveStatus } from "@salusoft89/planegcs";
import { coincidentGroups, curveById, isDimension, lineEnds, MODEL_RANGE_MM, pointById, radiusOf, refreshDriven, type SketchConstraint, type SketchCurve, type SketchModel } from "./model.js";
import type { Determination, SketchSolver, SolveOptions, SolveReport } from "./solver.js";
import { followPatternSeeds, prunePatterns } from "./pattern.js";
import { patternPlan, patternPrims } from "./planegcs-pattern.js";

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

let modulePromise: Promise<unknown> | null = null;
let moduleOptions: { locateFile?: (file: string) => string } | undefined;

/** Loads the module as the shared one; a load that fails is forgotten, so the next solver or restart loads it again
 *  rather than keep a rejected promise for the rest of the session. */
function loadModule(): Promise<unknown> {
  const p = moduleOptions ? init_planegcs_module(moduleOptions as never) : init_planegcs_module();
  modulePromise = p;
  p.catch(() => {
    if (modulePromise === p) modulePromise = null;
  });
  return p;
}

/** A browser bundle passes `locateFile` with the wasm URL its bundler emitted. */
export async function initPlanegcsSolver(options?: { locateFile?: (file: string) => string }): Promise<PlanegcsSolver> {
  if (!modulePromise) {
    moduleOptions = options;
    loadModule();
  }
  const mod = (await modulePromise) as { GcsSystem: new () => unknown };
  return new PlanegcsSolver(mod);
}

/** The most unknowns (point coordinates, radii, arc angles) planegcs takes in one connected group, and in one solve: its
 *  WebAssembly heap is fixed (about 22 MB), and past these it aborts out of memory (measured: a chain of 330 points
 *  solves and 340 do not; 500 separate lines solve and 600 do not). Past them a solve is refused saying so, as upstream
 *  refuses a group past its own solver's MAX_COMPONENT_VARS. */
export const MAX_GROUP_UNKNOWNS = 600;
export const MAX_SOLVE_UNKNOWNS = 2000;

interface System {
  gcs: GcsWrapper;
  system: { dof: () => number };
  /** Whether the solve holds pattern copies (pattern relations in it), and how many points it has. */
  patternCopies: boolean;
  points: number;
}

/** Whether `e` is planegcs's WebAssembly module aborting (out of memory): the module is unusable afterwards. */
function isAbort(e: unknown): boolean {
  return e instanceof WebAssembly.RuntimeError || /Aborted\(/.test(String(e));
}

/** The most points a solve may have for the Levenberg–Marquardt fallback (planegcs's heap; measured: 300 points is
 *  slow, 350 runs out of memory on a chain of lines). */
const LM_FALLBACK_POINTS = 150;

export class PlanegcsSolver implements SketchSolver {
  /** A module that aborted (out of memory) keeps what the aborted solve allocated: it is replaced, and solves wait for the
   *  new one (they throw meanwhile, which a replay reports as an abort and never caches). */
  private restarting: Promise<void> | null = null;
  /** The aborted module could not be replaced (its load failed): the next solve tries again. */
  private broken = false;

  constructor(private mod: { GcsSystem: new () => unknown }) {}

  /** Replaces the module; a load that fails leaves the solver broken, to be restarted by the next solve. */
  private restart(): void {
    this.broken = false;
    this.restarting = loadModule().then(
      (m) => {
        this.mod = m as { GcsSystem: new () => unknown };
        this.restarting = null;
      },
      () => {
        this.restarting = null;
        this.broken = true;
      },
    );
  }

  /** Runs `f` on the module; an abort replaces the module and rethrows. */
  private guarded<T>(f: () => T): T {
    if (this.broken) this.restart();
    if (this.restarting) throw new Error("the sketch solver ran out of memory and is restarting; try the step again");
    try {
      return f();
    } catch (e) {
      if (isAbort(e)) {
        this.restart();
        throw new Error("the sketch solver ran out of memory and is restarting; make the sketch smaller or split it over several sketches");
      }
      throw e;
    }
  }

  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
    return this.guarded(() => this.solveNow(model, options));
  }

  private solveNow(model: SketchModel, options: SolveOptions): SolveReport {
    prunePatterns(model);
    const extra: Primitive[] = [];
    for (const id of options.hold ?? []) extra.push(...pinPoint(`#hold.${id}`, id, pointById(model, id).pos));
    for (const id of options.holdRadii ?? []) {
      const c = curveById(model, id);
      extra.push(...pinRadius(`#hold.${id}`, c, radiusOf(model, c)));
    }
    // planegcs solves `temporary` constraints as a second, least-squares subsystem under the others (FreeCAD's drag).
    for (const [id, at] of options.toward?.points ?? []) extra.push(...pinPoint(`#drag.${id}`, id, at, true));
    for (const [id, radius] of options.toward?.radii ?? []) extra.push(...pinRadius(`#drag.${id}`, curveById(model, id), radius, true));
    const s = this.system(model, extra);
    try {
      // FreeCAD's sketcher tries Levenberg–Marquardt when DogLeg does not converge (status Failed). Here only for a solve
      // that holds pattern copies, whose linear relations reached from afar can stall DogLeg, and only for a small
      // system: LM's dense matrices exhaust planegcs's fixed heap long before DogLeg's, and a sketch that cannot be met
      // would pay a second, slower failure on every refusal. LM succeeds only on a small residual; BFGS, which FreeCAD
      // tries next, reports success at a least-squares compromise that breaks constraints, so it is not tried.
      let status = s.gcs.solve();
      if (status === SolveStatus.Failed && s.patternCopies && s.points <= LM_FALLBACK_POINTS) {
        try {
          status = s.gcs.solve(Algorithm.LevenbergMarquardt);
        } catch (e) {
          // An abort leaves the module unusable: guarded replaces it. Anything else is LM failing to converge.
          if (isAbort(e)) throw e;
          status = SolveStatus.Failed;
        }
      }
      const conflicting = tags(s.gcs.get_gcs_conflicting_constraints());
      const redundant = tags(s.gcs.get_gcs_redundant_constraints());
      // Converged (1) is planegcs's answer for a system with redundant but consistent constraints.
      const ok = (status === 0 || status === 1) && conflicting.length === 0;
      // Copies placed after the solve must stay in the modelling range (pattern.ts updatePattern checks a new pattern's): a
      // solve that would put one out of it fails and leaves the model as it was. What the solver itself moves is the
      // caller's to judge (a drag refuses geometry it carries out of range).
      const before = ok ? structuredClone({ points: model.points.map((p) => p.pos), radii: model.curves.map((c) => (c.type === "circle" ? c.r : 0)) }) : null;
      if (ok) {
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
        followPatternSeeds(model);
        const copies = new Set((model.patterns ?? []).flatMap((p) => p.instances.flatMap((i) => i.points.map(([, q]) => q))));
        if (before && copies.size && !model.points.every((p) => !copies.has(p.id) || p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM))) {
          model.points.forEach((p, i) => (p.pos = before.points[i]!));
          model.curves.forEach((c, i) => {
            if (c.type === "circle") c.r = before.radii[i]!;
          });
          return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "planegcs" };
        }
        refreshDriven(model);
      }
      return { status: ok ? "ok" : "failed", dof: ok ? s.system.dof() : -1, redundant: ok ? redundant : [], conflicting, solver: "planegcs" };
    } finally {
      s.gcs.destroy_gcs_module();
    }
  }

  /** A point is determined when holding it removes no degree of freedom; a circle's radius likewise. */
  determined(model: SketchModel): Determination {
    return this.guarded(() => this.determinedNow(model));
  }

  private determinedNow(model: SketchModel): Determination {
    prunePatterns(model);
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
    return { points, curves };
  }

  private system(model: SketchModel, extra: Primitive[]): System {
    const prims: Primitive[] = [];
    // Pattern copies nothing else refers to are placed after the solve (planegcs-pattern.ts).
    const plan = patternPlan(model, extra);
    const { out } = plan;
    for (const p of model.points) if (!out.has(p.id)) prims.push({ id: p.id, type: "point", x: p.pos[0], y: p.pos[1], fixed: p.fixed });
    for (const c of model.curves) if (!out.has(c.id)) prims.push(...curvePrims(model, c));
    for (const c of model.constraints) if (!out.has(c.id)) prims.push(...(c.kind.kind === "pattern_point" ? patternPrims(model, c, plan.relaxed) : constraintPrims(model, c)));
    prims.push(...plan.extra);
    checkSize(prims);
    const system = new this.mod.GcsSystem() as { dof: () => number };
    const gcs = new GcsWrapper(system as never);
    gcs.debug_mode = DebugMode.NoDebug; // FreeCAD's solver prints to stdout otherwise, which a stdio host cannot afford
    try {
      gcs.push_primitives_and_params(prims as never);
    } catch (e) {
      gcs.destroy_gcs_module();
      throw e;
    }
    return { gcs, system, patternCopies: model.constraints.some((c) => c.kind.kind === "pattern_point" && !out.has(c.id)), points: prims.filter((x) => x.type === "point").length };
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
      const at = sharedEnd(m, k.a, k.b);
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
    case "angle": {
      if (!k.flip) return one({ type: "l2l_angle_ll", l1_id: k.a, l2_id: k.b, angle: k.value });
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (a.type !== "line" || b.type !== "line") throw new RangeError("an angle needs two lines");
      return one({ type: "l2l_angle_pppp", l1p1_id: a.start, l1p2_id: a.end, l2p1_id: b.end, l2p2_id: b.start, angle: k.value });
    }
    case "pattern_point":
    case "pattern_radius": return patternPrims(m, c);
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

/** Refuses a system past MAX_GROUP_UNKNOWNS in one connected group or MAX_SOLVE_UNKNOWNS in all (fixed points are
 *  constants and join nothing). A line has no unknowns of its own: a constraint naming it (equal length, parallel, a
 *  point on it) joins its ends. */
function checkSize(prims: readonly Primitive[]): void {
  const unknowns = new Map<string, number>();
  const fixed = new Set<string>();
  const lineEndsOf = new Map<string, string[]>();
  for (const x of prims) {
    if (x.type === "point") (x["fixed"] ? fixed.add(x.id) : unknowns.set(x.id, 2));
    else if (x.type === "circle") unknowns.set(x.id, 1);
    else if (x.type === "arc") unknowns.set(x.id, 3);
    else if (x.type === "line") lineEndsOf.set(x.id, [x["p1_id"], x["p2_id"]].filter((v): v is string => typeof v === "string"));
  }
  let total = 0;
  for (const n of unknowns.values()) total += n;
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    if (r !== a) parent.set(a, r);
    return r;
  };
  const refsOf = (x: Primitive): string[] => {
    const out: string[] = [];
    for (const [key, v] of Object.entries(x)) {
      if (key.endsWith("_id") && typeof v === "string") out.push(...(lineEndsOf.get(v) ?? [v]));
      else if (v !== null && typeof v === "object" && typeof (v as { o_id?: unknown }).o_id === "string") out.push((v as { o_id: string }).o_id);
    }
    return out;
  };
  for (const x of prims) {
    const ids = [...(unknowns.has(x.id) ? [x.id] : []), ...refsOf(x)].filter((id) => unknowns.has(id) && !fixed.has(id));
    for (let i = 1; i < ids.length; i++) {
      const a = find(ids[0]!), b = find(ids[i]!);
      if (a !== b) parent.set(a, b);
    }
  }
  const groups = new Map<string, number>();
  for (const [id, n] of unknowns) groups.set(find(id), (groups.get(find(id)) ?? 0) + n);
  const largest = Math.max(0, ...groups.values());
  if (largest > MAX_GROUP_UNKNOWNS) throw new RangeError(`the sketch joins ${largest} unknowns (point coordinates and radii) in one connected group, more than the ${MAX_GROUP_UNKNOWNS} the solver takes at once; a pattern's copies held by other constraints join their seeds: make fewer copies, or split them over several patterns or sketches`);
  if (total > MAX_SOLVE_UNKNOWNS) throw new RangeError(`the sketch has ${total} unknowns (point coordinates and radii), more than the ${MAX_SOLVE_UNKNOWNS} the solver takes at once: split it over several sketches`);
}
