// PlanegcsSolver: the SketchSolver seam over @salusoft89/planegcs (FreeCAD's planegcs compiled to WASM,
// LGPL, loaded as a module; accepted by docs/design.md). Gate decision uc2b: this is the first solver;
// solidcraft's LM solver is ported later as a second one. Each ported ConstraintKind maps to the planegcs
// constraints that express it; a constraint that needs several (collinear, fix) gets `<id>#<n>` tags, and
// the report names the constraint itself.

import type { Vec2 } from "../kernel/types.js";
import { Algorithm, DebugMode, GcsWrapper, init_planegcs_module, is_sketch_geometry, SolveStatus } from "@salusoft89/planegcs";
import { connectedGroups } from "./groups.js";
import { coincidentGroups, constraintRefs, curveById, curvePoints, dist, isDimension, lineEnds, MODEL_RANGE_MM, pointById, radiusOf, refreshDriven, type SketchArc, type SketchCircle, type SketchConstraint, type SketchCurve, type SketchLine, type SketchModel } from "./model.js";
import { SolverRestarting, type Determination, type Freedoms, type SketchSolver, type SolveOptions, type SolveReport } from "./solver.js";
import { len } from "./curves.js";
import { ellipseEqualPrims, ellipsePrims, ellipseRadiusPrims, layoutFor, solvedEllipseRadius, type EllipseAim, type EllipseLayouts } from "./planegcs-ellipse.js";
import { FREE_PASS, fitTurnAngles, smoothPrims, solveFollowingFitEnds, splineTangentPrims, type FitPass } from "./planegcs-freeform.js";
import { offsetDetermination, offsetSolveTerms, solveFollowingSources, type OffsetSolveTerms, type SolvedOffset, type SolvedPiece } from "./offset.js";
import { followPatternSeeds, prunePatterns } from "./pattern.js";
import { patternPlan, patternPrims } from "./planegcs-pattern.js";
import { mirroredArcEnds } from "./planegcs-mirror.js";
import { cycleClosingArcs } from "./planegcs-arcs.js";
import { edgeSumPrims } from "./planegcs-edges.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

/** Pins point `id` at `[x, y]` (`<tag>.x`, `<tag>.y`); a `temporary` pin is a drag target, met as nearly as the
 *  constraints allow. */
function pinPoint(tag: string, id: string, [x, y]: Vec2, temporary = false): Primitive[] {
  const t = temporary ? { temporary } : {};
  return [{ id: `${tag}.x`, type: "coordinate_x", p_id: id, x, ...t }, { id: `${tag}.y`, type: "coordinate_y", p_id: id, y, ...t }];
}

/** Pins a circle's, an arc's or an ellipse's radius (`<tag>.r`); none for a line or a spline. */
function pinRadius(m: SketchModel, L: EllipseLayouts, tag: string, c: SketchCurve, radius: number, temporary = false): Primitive[] {
  if (c.type === "line" || c.type === "spline") return [];
  if (c.type === "ellipse") return ellipseRadiusPrims(c, L.get(c.id) ?? true, `${tag}.r`, radius, temporary ? { temporary } : {});
  return [{ id: `${tag}.r`, type: c.type === "circle" ? "circle_radius" : "arc_radius", [c.type === "circle" ? "c_id" : "a_id"]: c.id, radius, ...(temporary ? { temporary } : {}) }];
}

/** How far determined() and freedoms() step off the pose to read the rank again, as a fraction of the largest coordinate (upstream
 *  NEARBY_STEP). */
const NEARBY_STEP = 1e-4;

/** The most connected groups an answer is kept for. */
const GROUP_CACHE_LIMIT = 1000;

/** The fewest points of a sketch whose solves leave out what stands (PlanegcsSolver.solve): a smaller one solves whole in
 *  less than a millisecond. */
const STILL_POINTS = 64;
const NOTHING_STILL: ReadonlySet<string> = new Set();

/** A connected group's content: groups with equal texts solve and read alike. */
function contentOf({ counters: _, ...content }: SketchModel): string {
  return JSON.stringify(content);
}

/** Keeps `value` as the latest: the groups of the sketches being edited stay, those of earlier states go. */
function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > GROUP_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

/** What a connected group solves to where it stands: its degrees of freedom when nothing in it moves, "redundant" when some
 *  of its constraints are, null when it moves or does not solve. */
type Standing = number | "redundant" | null;

/** Whether `options` hold or drag something of a group. */
function namedIn(group: SketchModel, { hold, holdRadii, toward }: SolveOptions): boolean {
  if (!hold?.length && !holdRadii?.length && !toward) return false;
  const points = new Set(group.points.map((p) => p.id)), curves = new Set(group.curves.map((c) => c.id));
  return Boolean(hold?.some((id) => points.has(id)) || holdRadii?.some((id) => curves.has(id)) || toward?.points?.some(([id]) => points.has(id)) || toward?.radii?.some(([id]) => curves.has(id)));
}

/** A pose's dof readings (PlanegcsSolver.prober). */
interface Prober {
  readonly model: SketchModel;
  readonly L: EllipseLayouts;
  readonly base: number;
  /** The pose's system with extra primitives; the caller destroys it. */
  system(extra: Primitive[]): System;
  dofWith(extra: Primitive[]): number;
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

/** The degrees of freedom planegcs reads for a system where it stands. */
function dofOf(s: System): number {
  s.gcs.solve();
  return s.system.dof();
}

/** A solve's reason for failing when a pattern copy it places would leave the modelling range. */
export const COPY_OUT_OF_RANGE = `the change would carry a pattern copy out of range (±${MODEL_RANGE_MM} mm): move or resize less, or edit the pattern`;

/** Whether `e` is planegcs's WebAssembly module aborting (out of memory): the module is unusable afterwards. */
function isAbort(e: unknown): boolean {
  return e instanceof WebAssembly.RuntimeError || /Aborted\(/.test(String(e));
}

/** The most points a solve may have for the Levenberg–Marquardt fallback (planegcs's heap; measured: 300 points is
 *  slow, 350 runs out of memory on a chain of lines). */
const LM_FALLBACK_POINTS = 150;

/** The most ellipses a failed solve tries the other layout of, one each, when planegcs names the constraints in
 *  conflict (only the ellipses they reach are tried). */
const MAX_LAYOUT_RETRIES = 8;
/** The same when planegcs names none (a solve that did not converge): any ellipse may be the one, and a failure the
 *  caller expects (a hold try, a conflict probe, a drag step) pays every retry, so only the first ones in retryOrder
 *  (those a constraint or a drag target names) are tried. */
const MAX_BLIND_LAYOUT_RETRIES = 2;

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
    if (this.restarting) throw new SolverRestarting("the sketch solver ran out of memory and is restarting; try the step again");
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

  /**
   * In a large sketch the connected groups that already stand solved, and that nothing holds or drags, are held as they
   * are and their constraints left out (`still`): a solve moves nothing in them, and planegcs looks for redundant
   * constraints over the whole system it is given, in time that grows with the cube of its size, until it runs out of
   * memory at about 1800 unknowns. What is left lands where it always did, for its unknowns keep their places in the
   * system (pushStill). The report can differ in rare cases: planegcs names some conflicts over the whole system that it
   * does not find with the solved groups left out (2 of 738 solves of random sketches of 16 to 25 groups, 2026-12-23).
   *
   * Whether a group is left out depends on its content alone (standing), so a sketch solves alike when it is edited and
   * when it is opened again. Nothing is left out of a sketch with patterns or offsets, whose copies are placed over the
   * whole sketch, of one with a constraint among fixed geometry alone, or of one with redundant constraints: which of
   * them planegcs names depends on the rest of the system.
   */
  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
    return this.guarded(() => {
      prunePatterns(model);
      const { still, dof } = this.stillIn(model, options);
      if (!still.size) return this.solveAsOne(model, options);
      const before = structuredClone({ points: model.points, curves: model.curves });
      const report = this.solveAsOne(model, options, still);
      if (report.status !== "ok") return report;
      if (!report.redundant.length) return { ...report, dof: report.dof + dof };
      model.points = before.points;
      model.curves = before.curves;
      return this.solveAsOne(model, options);
    });
  }

  /** The points, curves and constraints a solve may leave out (`solve`), by id, and the degrees of freedom they have. */
  private stillIn(model: SketchModel, options: SolveOptions): { still: ReadonlySet<string>; dof: number } {
    const none = { still: NOTHING_STILL, dof: 0 };
    if (model.points.length < STILL_POINTS || model.patterns?.length || model.offsets?.length) return none;
    const { groups, fixed } = connectedGroups(model);
    if (groups.length < 2 || fixed.length) return none;
    const still = new Set<string>();
    let dof = 0;
    for (const group of groups) {
      const stands = this.standing(group);
      if (stands === "redundant") return none;
      if (stands === null || namedIn(group, options)) continue;
      dof += stands;
      for (const p of group.points) if (!p.fixed) still.add(p.id);
      for (const x of [...group.curves, ...group.constraints]) still.add(x.id);
    }
    return { still, dof };
  }

  /** What was found for each connected group lately (standing), by the group's content, the latest last. */
  private readonly standings = new Map<string, Standing>();

  /** Whether a connected group solves where it stands, on its own, kept by its content. */
  private standing(group: SketchModel): Standing {
    const key = contentOf(group);
    let found = this.standings.get(key);
    if (found === undefined) {
      const own = structuredClone(group);
      try {
        const report = this.solveAsOne(own);
        found = report.redundant.length ? "redundant" : report.status === "ok" && contentOf(own) === key ? report.dof : null;
      } catch (e) {
        if (isAbort(e)) throw e;
        found = null; // the solve of the whole says what is wrong with it
      }
    }
    remember(this.standings, key, found);
    return found;
  }

  /** A sketch with offsets solves with their copies held, then the copies follow their sources (offset.ts). */
  private solveAsOne(model: SketchModel, options: SolveOptions = {}, still = NOTHING_STILL): SolveReport {
    prunePatterns(model);
    // A Tangent to a fit point spline holds the direction each solve starts from: solved again while it moves, some
    // passes holding the spline's points or turning its end chord (planegcs-freeform.ts). The pass's own holds are not
    // the caller's: a mirror axis still resists moving under them.
    return solveFollowingFitEnds(model, (pass) => {
      const once = (m: SketchModel, o: SolveOptions) => this.solveOnce(m, o, pass, still);
      return model.offsets?.length ? solveFollowingSources(model, options, once) : once(model, options);
    });
  }

  /** One solve, an ellipse's axes tried the other way round where the first layout fails; `pass` is a fit point spline
   *  Tangent's pass (solveFollowingFitEnds), `still` what is left out (`solve`). */
  private solveOnce(model: SketchModel, options: SolveOptions = {}, pass: FitPass = FREE_PASS, still = NOTHING_STILL): SolveReport {
    // Upstream 2f2cf36d3 (#17852, #18189): a mirror axis resists moving, so it stays put when the geometry it mirrors is
    // edited. planegcs has no per-variable weights: the solve first holds the axes' ends, and its result stands when it
    // solves; an edit the axis must follow (a dimension on the axis itself) falls through to the ordinary solve. Not
    // while something is dragged or held for apply_in_order: the drag of an axis moves it.
    const axes = options.toward || options.hold?.length || options.holdRadii?.length ? [] : mirrorAxisEnds(model);
    if (axes.length) {
      const trial = structuredClone(model);
      const trialAims = aimsOf(trial, options);
      const trialLayouts = new Map([...trialAims].map(([id, aim]) => [id, layoutFor(aim)]));
      const held = this.attempt(trial, options, pass, trialLayouts, trialAims, undefined, axes.flatMap((id) => (still.has(id) ? [] : pinPoint(`#axis.${id}`, id, pointById(model, id).pos))), still);
      if (held.status === "ok") {
        model.points = trial.points;
        model.curves = trial.curves;
        // The solve below starts where the held one ended: a fit point spline Tangent held by the direction the spline
        // has now would turn the other curve (and the axis) to it, so it is held by its chord angle as it stands, met
        // already (solveFollowingFitEnds follows a direction that moved).
        if (!pass.turn.size) pass = { ...pass, turn: fitTurnAngles(model) };
      }
    }
    const aims = aimsOf(model, options);
    const layouts = new Map([...aims].map(([id, aim]) => [id, layoutFor(aim)]));
    const raw: string[] = [];
    const first = this.attempt(model, options, pass, layouts, aims, raw, [], still);
    // A layout holds an ellipse's axes in their order through a solve (planegcs-ellipse.ts): a target past the other
    // half-axis fails in the one chosen, and may hold in the other. One ellipse is flipped per try, the others keeping
    // theirs: flipping all would reseed an ellipse the step never touched (and reshape it). Ellipses a constraint or a
    // drag target names go first, so a ninth ellipse a Tangent names is tried before eight it does not. When planegcs names
    // the constraints in conflict, only the ellipses they reach are tried: a conflict between two lines costs no retry.
    // When it names none, two at most. A failed attempt leaves the model as it was.
    if (first.status === "ok") return first;
    const reached = conflictReach(model, raw);
    const tries = reached ? retryOrder(model, options, layouts).filter((e) => reached.has(e)).slice(0, MAX_LAYOUT_RETRIES) : retryOrder(model, options, layouts).slice(0, MAX_BLIND_LAYOUT_RETRIES);
    // A layout that meets every constraint but carries a pattern copy out of range says so (its reason), rather than the first
    // layout's plain failure: the edit is then refused instead of landing unsolved.
    let ranged = first.reason ? first : null;
    for (const id of tries) {
      if (still.has(id)) continue; // its layout changes nothing in this solve
      const next = this.attempt(model, options, pass, new Map([...layouts].map(([e, major]) => [e, e === id ? !major : major])), aims, undefined, [], still);
      if (next.status === "ok") return next;
      ranged ??= next.reason ? next : null;
    }
    return ranged ?? first;
  }

  /** One solve in layouts `L` and fit pass `pass`, with `pins` held too; `raw` receives planegcs's conflicting ids as it
   *  gives them (hidden ones too). */
  private attempt(model: SketchModel, options: SolveOptions, pass: FitPass, L: EllipseLayouts, aims: ReadonlyMap<string, EllipseAim>, raw?: string[], pins: Primitive[] = [], still = NOTHING_STILL): SolveReport {
    const extra: Primitive[] = [];
    for (const id of new Set([...(options.hold ?? []), ...pass.hold])) extra.push(...pinPoint(`#hold.${id}`, id, pointById(model, id).pos));
    for (const id of options.holdRadii ?? []) {
      const c = curveById(model, id);
      extra.push(...pinRadius(model, L, `#hold.${id}`, c, radiusOf(model, c)));
    }
    // planegcs solves `temporary` constraints as a second, least-squares subsystem under the others (FreeCAD's drag).
    for (const [id, at] of options.toward?.points ?? []) extra.push(...pinPoint(`#drag.${id}`, id, at, true));
    for (const [id, radius] of options.toward?.radii ?? []) extra.push(...pinRadius(model, L, `#drag.${id}`, curveById(model, id), radius, true));
    extra.push(...pins);
    const terms = offsetSolveTerms(model);
    const built: SystemOptions = { turn: pass.turn, closing: closingArcsOnce(model, terms), still };
    let s = this.system(model, extra, L, aims, terms, built);
    try {
      let status: number = s.gcs.solve();
      const converged = (st: number) => st === 0 || st === 1;
      if (s.points <= LM_FALLBACK_POINTS && !converged(status)) {
        if (s.patternCopies) {
          // FreeCAD's sketcher tries Levenberg–Marquardt when DogLeg does not converge (status Failed). A solve that holds
          // pattern copies, whose linear relations reached from afar can stall DogLeg, takes LM's answer as it is: LM
          // succeeds only on a small residual. BFGS, which FreeCAD tries next, reports success at a least-squares
          // compromise that breaks constraints, so it is not tried here.
          if (status === SolveStatus.Failed) {
            try {
              status = s.gcs.solve(Algorithm.LevenbergMarquardt);
            } catch (e) {
              // An abort leaves the module unusable: guarded replaces it. Anything else is LM failing to converge.
              if (isAbort(e)) throw e;
              status = SolveStatus.Failed;
            }
          }
        } else {
          ({ s, status } = this.fallBack(s, status, model, extra, L, options, terms, built));
        }
      }
      const all = s.gcs.get_gcs_conflicting_constraints().map(String);
      raw?.push(...all);
      const conflicting = tags(all);
      // Constraints only: planegcs may also name an arc's own rules (tagged with the arc's id, curvePrims), which hold
      // whatever constraint is deleted (an offset copy's arc, its points held, beside an arc_length dimension).
      const ids = new Set(model.constraints.map((c) => c.id));
      const redundant = tags(s.gcs.get_gcs_redundant_constraints()).filter((id) => ids.has(id));
      // Converged (1) is planegcs's answer for a system with redundant but consistent constraints.
      const ok = converged(status) && conflicting.length === 0;
      // Copies placed after the solve must stay in the modelling range (pattern.ts updatePattern checks a new pattern's): a
      // solve that would put one out of it fails and leaves the model as it was. What the solver itself moves is the
      // caller's to judge (a drag refuses geometry it carries out of range).
      const before = ok ? structuredClone({ points: model.points.map((p) => p.pos), radii: model.curves.map((c) => (c.type === "circle" || c.type === "ellipse" ? c.r : 0)) }) : null;
      if (ok) {
        writeSolution(model, s, L);
        followPatternSeeds(model);
        // The copies are what the pattern relations hold, not what a (possibly hand-written) record lists.
        const copies = new Set(model.constraints.flatMap((c) => (c.kind.kind === "pattern_point" ? [c.kind.q] : [])));
        if (before && copies.size && !model.points.every((p) => !copies.has(p.id) || p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM))) {
          model.points.forEach((p, i) => (p.pos = before.points[i]!));
          model.curves.forEach((c, i) => {
            if (c.type === "circle" || c.type === "ellipse") c.r = before.radii[i]!;
          });
          return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "planegcs", reason: COPY_OUT_OF_RANGE };
        }
        refreshDriven(model);
      }
      return { status: ok ? "ok" : "failed", dof: ok ? s.system.dof() : -1, redundant: ok ? redundant : [], conflicting, solver: "planegcs" };
    } finally {
      s.gcs.destroy_gcs_module();
    }
  }

  /**
   * FreeCAD's sketch solve for a sketch without pattern copies: when DogLeg does not converge and nothing conflicts,
   * Levenberg-Marquardt and then BFGS try the same system afresh (a sketch with redundant constraints, such as a symmetry
   * that already levels a rectangle's sides, can stall DogLeg where both solve it). Their answer stands only when
   * DogLeg, started from it, converges too: either may report success at a least-squares compromise of equations that
   * cannot all hold, which DogLeg then does not accept. The caller keeps this to LM_FALLBACK_POINTS (LM's dense
   * matrices exhaust planegcs's fixed heap first); an abort is thrown on to `guarded`, which replaces the module, and any
   * other error is that algorithm failing. Returns the system that stands (the one given when nothing better solved) and
   * its status; a replaced system is destroyed here.
   */
  private fallBack(s: System, status: number, model: SketchModel, extra: Primitive[], L: EllipseLayouts, options: SolveOptions, terms: OffsetSolveTerms, built: SystemOptions): { s: System; status: number } {
    const converged = (st: number) => st === 0 || st === 1;
    for (const algorithm of [Algorithm.LevenbergMarquardt, Algorithm.BFGS]) {
      if (converged(status) || s.gcs.get_gcs_conflicting_constraints().length) break;
      const alt = this.system(model, extra, L, aimsOf(model, options), terms, built);
      let check: System | null = null;
      try {
        let st: number;
        try {
          st = alt.gcs.solve(algorithm);
        } catch (e) {
          if (isAbort(e)) throw e;
          continue;
        }
        if (!converged(st) || alt.gcs.get_gcs_conflicting_constraints().length) continue;
        const trial = structuredClone(model);
        writeSolution(trial, alt, L);
        // Each ellipse in the same layout, seeded where the other algorithm left it.
        check = this.system(trial, extra, L, aimsOf(trial, options), terms, built);
        const confirmed = check.gcs.solve();
        if (!converged(confirmed)) continue;
        s.gcs.destroy_gcs_module();
        s = check;
        check = null;
        status = confirmed;
      } finally {
        alt.gcs.destroy_gcs_module();
        check?.gcs.destroy_gcs_module();
      }
    }
    return { s, status };
  }

  /**
   * A point is determined when holding it removes no degree of freedom; a circle's radius likewise. The rank this reads
   * is the Jacobian's at one pose: where a dimension is at a turning point along a freedom (a distance at its longest),
   * that freedom leaves it unchanged to first order and what it does move reads as fixed. So the sketch is measured again
   * a short step along its freedoms, solved back onto its constraints, and only what is determined at both poses counts
   * (upstream 91005b0bf, #17842, Nearby::determined). Each connected group is read on its own, as upstream reads each
   * component, and its answer kept: an edit reads again only the group it touches.
   */
  determined(model: SketchModel): Determination {
    return this.guarded(() => {
      prunePatterns(model);
      const points = new Set<string>(), curves = new Set<string>();
      // Fixed points are determined, and so is what is built on them alone: neither is in a group on its own account.
      for (const p of model.points) if (p.fixed) points.add(p.id);
      for (const c of model.curves) if (c.type !== "circle" && c.type !== "ellipse" && curvePoints(c).every((p) => points.has(p))) curves.add(c.id);
      for (const group of connectedGroups(model).groups) {
        const found = this.determinedGroup(group);
        for (const p of found.points) points.add(p);
        for (const c of found.curves) curves.add(c);
      }
      const inOrder = (all: readonly { readonly id: string }[], of: Set<string>) => new Set(all.flatMap((x) => (of.has(x.id) ? [x.id] : [])));
      return offsetDetermination(model, { points: inOrder(model.points, points), curves: inOrder(model.curves, curves) });
    });
  }

  /** What was found for each connected group lately, by the group's content, the latest last. */
  private readonly determinedGroups = new Map<string, Determination>();

  /** determinedNow of a connected group, kept by its content. */
  private determinedGroup(group: SketchModel): Determination {
    const key = contentOf(group);
    const found = this.determinedGroups.get(key) ?? this.determinedNow(group);
    remember(this.determinedGroups, key, found);
    return found;
  }

  private determinedNow(model: SketchModel): Determination {
    const here = this.determinedAt(model);
    if (here.base === 0 || (here.points.size === 0 && here.curves.size === 0)) return here;
    const near = this.nearby(model);
    if (!near) return here;
    const there = this.determinedAt(near);
    if (there.base !== here.base) return here;
    return { points: new Set([...here.points].filter((p) => there.points.has(p))), curves: new Set([...here.curves].filter((c) => there.curves.has(c))) };
  }

  /** The sketch a short step along its freedoms, solved back onto its constraints (upstream Nearby): null when it does
   *  not solve back. */
  private nearby(model: SketchModel): SketchModel | null {
    const near = structuredClone(model);
    const size = model.points.reduce((m, p) => Math.max(m, Math.abs(p.pos[0]), Math.abs(p.pos[1])), 1);
    const step = NEARBY_STEP * size;
    // Weights no simple relation ties together, so the step mixes every freedom (upstream null_mix's weights).
    let k = 0;
    const w = () => (k++ % 2 ? -1 : 1) * (1 + 0.5 * ((k * 0.618033988749895) % 1));
    for (const p of near.points) if (!p.fixed) p.pos = [p.pos[0] + step * w(), p.pos[1] + step * w()];
    for (const c of near.curves) if (c.type === "circle" || c.type === "ellipse") c.r += step * w();
    return this.solve(near).status === "ok" ? near : null;
  }

  /**
   * A coordinate is free when pinning it where it is removes a degree of freedom (`coordinate_x`, `coordinate_y`), a
   * circle's or an ellipse's radius likewise; only what `determined` (when given) left open is probed. Like `determined`,
   * a reading at one pose can miss a freedom at a turning point (a point held on a circle, at its top, reads y held), so
   * each is read at the nearby pose first and, where it reads held there, again here: free at either pose is free.
   */
  freedoms(model: SketchModel, determined?: Determination): Freedoms {
    return this.guarded(() => {
      prunePatterns(model);
      const here = this.prober(model);
      const points = new Map<string, ("x" | "y")[]>();
      const radii = new Set<string>();
      if (here.base === 0) return { points, radii };
      const near = this.nearby(model);
      const there = near ? this.prober(near) : null;
      const poses = there && there.base === here.base ? [there, here] : [here];
      const freeAt = (pin: (pose: Prober) => Primitive[]) => poses.some((pose) => pose.dofWith(pin(pose)) < pose.base);
      for (const p of model.points) {
        if (p.fixed || determined?.points.has(p.id)) continue;
        const free: ("x" | "y")[] = [];
        if (freeAt((pose) => [{ id: "#probe.x", type: "coordinate_x", p_id: p.id, x: pointById(pose.model, p.id).pos[0] }])) free.push("x");
        if (freeAt((pose) => [{ id: "#probe.y", type: "coordinate_y", p_id: p.id, y: pointById(pose.model, p.id).pos[1] }])) free.push("y");
        if (free.length) points.set(p.id, free);
      }
      for (const c of model.curves) {
        if ((c.type !== "circle" && c.type !== "ellipse") || determined?.curves.has(c.id)) continue;
        if (freeAt((pose) => {
          const at = curveById(pose.model, c.id);
          return pinRadius(pose.model, pose.L, "#probe", at, at.type === "circle" || at.type === "ellipse" ? at.r : c.r);
        })) radii.add(c.id);
      }
      return { points, radii };
    });
  }

  /** The dof of `model` (`base`), and of it with extra primitives, each ellipse in its layout at this pose. */
  private prober(model: SketchModel): Prober {
    const aims = aimsOf(model, {});
    const L = new Map([...aims].map(([id, aim]) => [id, layoutFor(aim)]));
    const terms = offsetSolveTerms(model);
    // Built once per probe and pin: the arcs closing a cycle depend on the sketch's topology only. A fit point spline
    // Tangent is held by its chord angle as the sketch stands, an equation in both curves (planegcs-freeform.ts).
    const built: SystemOptions = { closing: closingArcsOnce(model, terms), turn: fitTurnAngles(model) };
    const system = (extra: Primitive[]) => this.system(model, extra, L, aims, terms, built);
    const dofWith = (extra: Primitive[]): number => {
      const s = system(extra);
      try {
        return dofOf(s);
      } finally {
        s.gcs.destroy_gcs_module();
      }
    };
    return { model, L, system, dofWith, base: dofWith([]) };
  }

  /**
   * `f` with a reading of `pose` that adds each pin to one system and takes it away again, which costs far less than
   * building the system once per pin (a solve leaves the system's positions as they were until apply_solution). A pin
   * that changes more than the constraints has a system of its own: a pattern copy it would bring into the solve
   * (patternPlan), an ellipse's radius (ellipseRadiusPrims may add geometry).
   */
  private probing<T>(pose: Prober, f: (dofWith: Prober["dofWith"]) => T): T {
    const shared = pose.system([]);
    const { gcs } = shared;
    try {
      return f((extra) => {
        if (pose.model.patterns?.length || !extra.every((x) => x.type === "coordinate_x" || x.type === "coordinate_y" || x.type === "circle_radius")) return pose.dofWith(extra);
        const tags: number[] = [];
        try {
          for (const x of extra) {
            tags.push(gcs.sketch_index.counter() + 1); // the tag push_constraint gives it
            gcs.push_primitive(x as never);
          }
          return dofOf(shared);
        } finally {
          for (const tag of tags) gcs.gcs.clear_by_id(tag);
          for (const x of extra) gcs.sketch_index.delete_primitive(x.id);
        }
      });
    } finally {
      gcs.destroy_gcs_module();
    }
  }

  /** What holding each point (and each circle's or ellipse's radius) in turn reads at this pose, and the dof (`base`). */
  private determinedAt(model: SketchModel): { points: Set<string>; curves: Set<string>; base: number } {
    prunePatterns(model);
    const pose = this.prober(model);
    const { L, base } = pose;
    if (base === 0) return { points: new Set(model.points.map((p) => p.id)), curves: new Set(model.curves.map((c) => c.id)), base };
    return this.probing(pose, (dofWith) => {
      const points = new Set<string>();
      for (const p of model.points) if (p.fixed || dofWith(pinPoint("#probe", p.id, p.pos)) === base) points.add(p.id);
      const curves = new Set<string>();
      for (const c of model.curves) {
        if (!curvePoints(c).every((p) => points.has(p))) continue;
        if ((c.type === "circle" || c.type === "ellipse") && dofWith(pinRadius(model, L, "#probe", c, c.r)) !== base) continue;
        curves.add(c.id);
      }
      return { points, curves, base };
    });
  }

  /** The planegcs system of the model and `extra`, each ellipse in its layout and seeded at its aim. */
  private system(model: SketchModel, extra: Primitive[], L: EllipseLayouts, aims: ReadonlyMap<string, EllipseAim>, terms: OffsetSolveTerms, built: SystemOptions = {}): System {
    const prims: Primitive[] = [];
    const still = new Set<Primitive>();
    const add = (id: string, of: Primitive[]) => {
      prims.push(...of);
      if (built.still?.has(id)) for (const x of of) still.add(x);
    };
    // Pattern copies nothing else refers to are placed after the solve (planegcs-pattern.ts).
    const plan = patternPlan(model, extra);
    const { out } = plan;
    // The copies of an offset the solve reads are unknowns, though the offset marks them fixed (offset.ts solvedOffsets).
    for (const p of model.points) if (!out.has(p.id)) add(p.id, [{ id: p.id, type: "point", x: p.pos[0], y: p.pos[1], fixed: p.fixed && !terms.freed.has(p.id) }]);
    // The arc closing a cycle about one centre is held without its end's radius, which the cycle already holds
    // (planegcs-arcs.ts).
    const closing = (built.closing ?? closingArcsOnce(model, terms))(out);
    for (const c of model.curves) if (!out.has(c.id)) add(c.id, curvePrims(model, c, L, aims, closing.has(c.id)));
    // Linked reference geometry keeps its size: its points are fixed, and a linked circle's radius is held (sketch/link.ts).
    for (const c of model.curves) if (c.link !== undefined && c.type === "circle") add(c.id, pinRadius(model, L, `#link.${c.id}`, c, c.r));
    // A mirrored arc's end its centre and other end already place is held by the arc's sweep (planegcs-mirror.ts).
    const mirrored = mirroredArcEnds(model, out);
    for (const c of model.constraints) {
      if (out.has(c.id) || terms.ignored.has(c.id)) continue;
      add(c.id, c.kind.kind === "pattern_point" ? patternPrims(model, c, plan.relaxed) : (mirrored.get(c.id) ?? constraintPrims(model, c, L, built.turn)));
    }
    prims.push(...plan.extra);
    for (const id of terms.heldRadii) prims.push(...pinRadius(model, L, `#offset.${id}`, curveById(model, id), radiusOf(model, curveById(model, id))));
    terms.solved.forEach((o, k) => prims.push(...solvedOffsetPrims(model, o, `#offset-solve.${k}`)));
    checkSize(prims);
    const system = new this.mod.GcsSystem() as { dof: () => number };
    const gcs = new GcsWrapper(system as never);
    gcs.debug_mode = DebugMode.NoDebug; // FreeCAD's solver prints to stdout otherwise, which a stdio host cannot afford
    try {
      for (const x of prims) still.has(x) ? pushStill(gcs, x) : gcs.push_primitive(x as never);
    } catch (e) {
      gcs.destroy_gcs_module();
      throw e;
    }
    return { gcs, system, patternCopies: model.constraints.some((c) => c.kind.kind === "pattern_point" && !out.has(c.id)), points: prims.filter((x) => x.type === "point").length };
  }
}

/**
 * Adds a primitive that is left out of the solve: its unknowns as constants, a constraint as one that drives nothing, which
 * planegcs neither solves nor looks at for redundancy. It is still added, for planegcs orders a group's unknowns by where
 * they lie in memory, and which way an under-constrained group gives depends on that order: with everything allocated as
 * for the whole solve, the unknowns that are left lie where they would lie there.
 */
function pushStill(gcs: GcsWrapper, x: Primitive): void {
  const params = gcs.gcs;
  const from = params.params_size();
  gcs.push_primitive((is_sketch_geometry(x as never) ? x : { ...x, driving: false }) as never);
  for (let i = from, end = params.params_size(); i < end; i++) params.set_p_param(i, params.get_p_param(i), true);
}

/**
 * The rows that keep a solved offset's copies one offset of their sources at its distance (upstream DrivenOffset::rows
 * with the distance held, #32863), in planegcs's terms: a copy point at the distance from a source line is a
 * `p2l_distance`; one on a source's normal at its end a `perpendicular_pppp` (a line) or a `point_on_line_ppp` through the
 * centre (an arc). A copy arc keeps its source's centre and the gap between their radii; its ends are on its circle by its
 * own rules, which stand for upstream's rows on an arc (upstream leaves an offset arc's own rules out of the solve). Where
 * an arc runs on tangent into a line, the line's start is held by the arc's normal alone: the line at the distance there
 * would hold it twice.
 */
function solvedOffsetPrims(m: SketchModel, o: SolvedOffset, tag: string): Primitive[] {
  const prims: Primitive[] = [];
  const n = o.pieces.length, gap = Math.abs(o.distance);
  const signed = (x: SolvedPiece, q: string, id: string) => {
    if (x.kind === "line") prims.push({ id, type: "p2l_distance", p_id: q, l_id: x.source, distance: gap });
  };
  const normal = (x: SolvedPiece, q: string, end: boolean, id: string) => {
    const at = end ? x.to : x.from;
    if (x.kind === "line") prims.push({ id, type: "perpendicular_pppp", l1p1_id: x.from, l1p2_id: x.to, l2p1_id: at, l2p2_id: q });
    else prims.push({ id, type: "point_on_line_ppp", p_id: q, lp1_id: (curveById(m, x.source) as SketchArc).center, lp2_id: at });
  };
  o.pieces.forEach((piece, i) => {
    const before = o.pieces[(i + n - 1) % n]!, t = `${tag}.${i}`;
    if (piece.kind === "arc") {
      const src = curveById(m, piece.source) as SketchArc, out = curveById(m, piece.output) as SketchArc;
      prims.push({ id: `${t}.centre`, type: "p2p_coincident", p1_id: out.center, p2_id: src.center });
      // Signed as the offset's distance: a forward arc's copy is `distance` inside it, a backward one's outside.
      const [p1, p2] = piece.forward ? [out.id, src.id] : [src.id, out.id];
      prims.push({ id: `${t}.radius`, type: "difference", param1: { o_id: p1, prop: "radius" }, param2: { o_id: p2, prop: "radius" }, difference: o.distance });
    }
    if (piece.join === "open") normal(piece, piece.start, false, `${t}.start`);
    else if (piece.join === "corner") signed(before, piece.start, `${t}.start`);
    else normal(before, piece.start, true, `${t}.start`);
    if (!(piece.join === "smooth" && before.kind === "arc")) signed(piece, piece.start, `${t}.on`);
    if (piece.openEnd) {
      normal(piece, piece.end, true, `${t}.end`);
      signed(piece, piece.end, `${t}.end-on`);
    }
  });
  return prims;
}

/** How a system is built beyond the model: a fit point spline Tangent's turn pass (planegcs-freeform.ts), and the arcs
 *  closing a cycle for each set of pattern copies left out (closingArcsOnce), shared by the systems of one solve or probe. */
interface SystemOptions {
  /** Points, curves and constraints left out, held as they are (PlanegcsSolver.solve). */
  readonly still?: ReadonlySet<string>;
  readonly turn?: ReadonlyMap<string, number>;
  readonly closing?: (out: ReadonlySet<string>) => ReadonlySet<string>;
}

/** cycleClosingArcs of `model`, computed once for each set of pattern copies left out (sketches without patterns leave
 *  none out): the systems of one solve or probe differ by their pins only. */
function closingArcsOnce(model: SketchModel, terms: OffsetSolveTerms): (out: ReadonlySet<string>) => ReadonlySet<string> {
  const known = new Map<string, Set<string>>();
  return (out) => {
    const key = [...out].sort().join("\n");
    let closing = known.get(key);
    if (!closing) known.set(key, (closing = cycleClosingArcs(model, out, (id) => !terms.ignored.has(id))));
    return closing;
  };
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

/** The solved positions of a system built in layouts `L` into `model`: every free point's position, every circle's
 *  radius and every ellipse's radius across. */
function writeSolution(model: SketchModel, s: System, L: EllipseLayouts): void {
  s.gcs.apply_solution();
  const solved = s.gcs.sketch_index.get_primitives() as unknown as Primitive[];
  const points = new Map(model.points.map((p) => [p.id, p]));
  const curves = new Map(model.curves.map((c) => [c.id, c]));
  // An ellipse's radius across, read in the layout its primitives were built in.
  const byId = new Map(solved.map((x) => [x.id, x]));
  // Ellipses left out of the solve (pattern copies placed after it) keep theirs.
  const radii = model.curves.flatMap((c) => (c.type === "ellipse" && byId.has(c.id) ? [[c, solvedEllipseRadius(model, c, L.get(c.id) ?? true, byId)] as const] : []));
  for (const x of solved) {
    if (x.type === "point") {
      const p = points.get(x.id);
      if (p && !p.fixed) p.pos = [x["x"] as number, x["y"] as number];
    } else if (x.type === "circle") {
      const c = curves.get(x.id);
      if (c?.type === "circle") c.r = x["radius"] as number;
    }
  }
  for (const [c, r] of radii) c.r = r;
}

/** The ellipses a failed solve flips one at a time: those a driving constraint or a drag target names first, each group
 *  in sketch order. */
function retryOrder(m: SketchModel, options: SolveOptions, layouts: EllipseLayouts): string[] {
  const named = new Set<string>();
  for (const k of m.constraints) if (!k.driven) for (const id of constraintRefs(k.kind).curves) named.add(id);
  for (const [id] of options.toward?.radii ?? []) named.add(id);
  const targeted = new Set((options.toward?.points ?? []).map(([id]) => id));
  for (const c of m.curves) if (c.type === "ellipse" && (targeted.has(c.center) || targeted.has(c.major))) named.add(c.id);
  const ids = [...layouts.keys()];
  return [...ids.filter((id) => named.has(id)), ...ids.filter((id) => !named.has(id))];
}

/** The ellipses planegcs's conflicting ids reach: a constraint naming the ellipse, its centre or its major end (or a
 *  point coincident with either), one of its hidden primitives (`#<ellipse>.<role>`), or a hold or drag target on it
 *  (`#hold.<id>.`, `#drag.<id>.`). Null when planegcs named no conflict (a solve that did not converge): every ellipse
 *  may be the one. */
function conflictReach(m: SketchModel, raw: readonly string[]): Set<string> | null {
  if (!raw.length) return null;
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  const ids = new Set(raw.filter((i) => !i.startsWith("#")).map((i) => i.replace(/#.*$/, "")));
  const named = m.constraints.filter((k) => ids.has(k.id)).map((k) => constraintRefs(k.kind));
  const out = new Set<string>();
  for (const e of m.curves) {
    if (e.type !== "ellipse") continue;
    const own = [e.id, e.center, e.major], ends = new Set([root(e.center), root(e.major)]);
    const hit =
      named.some((r) => r.curves.includes(e.id) || r.points.some((p) => ends.has(root(p)))) ||
      raw.some((i) => i.startsWith(`#${e.id}.`) || own.some((x) => i.startsWith(`#hold.${x}.`) || i.startsWith(`#drag.${x}.`)));
    if (hit) out.add(e.id);
  }
  return out;
}

/** What the solve aims each ellipse at (EllipseAim): a drag's radius target or a driving radius dimension for its radius
 *  across, the drag targets of its centre and major end (each where it is when it has none) for its major half-axis; else
 *  what the model has now. */
function aimsOf(m: SketchModel, options: SolveOptions): Map<string, EllipseAim> {
  const out = new Map<string, EllipseAim>();
  for (const e of m.curves) {
    if (e.type !== "ellipse") continue;
    const dim = m.constraints.find((k) => !k.driven && k.kind.kind === "radius" && k.kind.curve === e.id);
    const r = options.toward?.radii?.find(([id]) => id === e.id)?.[1] ?? (dim ? (dim.kind as { value: number }).value : e.r);
    const target = (id: string) => options.toward?.points?.find(([p]) => p === id)?.[1] ?? pointById(m, id).pos;
    const c = target(e.center), mj = target(e.major);
    out.set(e.id, { r, a: len(mj[0] - c[0], mj[1] - c[1]) });
  }
  return out;
}

/** The planegcs primitives of curve `c`; an arc that `closesCycle` (planegcs-arcs.ts) is held by its rules but its end's
 *  distance from the centre. */
function curvePrims(m: SketchModel, c: SketchCurve, L: EllipseLayouts, aims: ReadonlyMap<string, EllipseAim>, closesCycle = false): Primitive[] {
  switch (c.type) {
    case "line": return [{ id: c.id, type: "line", p1_id: c.start, p2_id: c.end }];
    case "circle": return [{ id: c.id, type: "circle", c_id: c.center, radius: c.r }];
    case "arc": {
      const ctr = pointById(m, c.center).pos, s = pointById(m, c.start).pos, e = pointById(m, c.end).pos;
      const a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]);
      let a1 = Math.atan2(e[1] - ctr[1], e[0] - ctr[0]);
      while (a1 <= a0) a1 += 2 * Math.PI;
      const arc = { id: c.id, type: "arc", c_id: c.center, start_id: c.start, end_id: c.end, radius: Math.hypot(s[0] - ctr[0], s[1] - ctr[1]), start_angle: a0, end_angle: a1 };
      if (!closesCycle) return [arc, { id: `${c.id}#rules`, type: "arc_rules", a_id: c.id }];
      // arc_rules less its last term (FreeCAD's System::addConstraintArcRules: each end at its angle, each at the radius).
      const param = (prop: string) => ({ o_id: c.id, prop });
      return [
        arc,
        { id: `${c.id}#rules1`, type: "p2p_angle", p1_id: c.center, p2_id: c.start, angle: param("start_angle") },
        { id: `${c.id}#rules2`, type: "p2p_angle", p1_id: c.center, p2_id: c.end, angle: param("end_angle") },
        { id: `${c.id}#rules3`, type: "p2p_distance", p1_id: c.center, p2_id: c.start, distance: param("radius") },
      ];
    }
    // A spline's curve is not in the solver: its points are (model.ts splineRefusal keeps constraints off the curve).
    case "spline": return [];
    case "ellipse": return ellipsePrims(m, c, L.get(c.id) ?? true, aims.get(c.id)!);
  }
}

function constraintPrims(m: SketchModel, c: SketchConstraint, L: EllipseLayouts, turn?: ReadonlyMap<string, number>): Primitive[] {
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
      return one(t === "line" ? { type: "point_on_line_pl", p_id: k.point, l_id: k.curve } : t === "circle" ? { type: "point_on_circle", p_id: k.point, c_id: k.curve } : t === "ellipse" ? { type: "point_on_ellipse", p_id: k.point, e_id: k.curve } : { type: "point_on_arc", p_id: k.point, a_id: k.curve });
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
      // A control point spline, through its end leg (planegcs-freeform.ts).
      if (type(k.a) === "spline" || type(k.b) === "spline") return splineTangentPrims(m, c as SketchConstraint & { kind: { kind: "tangent" } }, driving, turn);
      const at = sharedEnd(m, k.a, k.b) ?? endOnCurve(m, k.a, k.b);
      if (at) return one({ type: "angle_via_point", crv1_id: k.a, crv2_id: k.b, p_id: at.point, angle: at.angle });
      let [a, b] = [k.a, k.b];
      const order = { line: 0, circle: 1, arc: 2, spline: 3, ellipse: 4 } as const;
      if (order[type(a)] > order[type(b)]) [a, b] = [b, a];
      const ta = type(a), tb = type(b);
      if (ta === "line" && tb === "ellipse") return one({ type: "tangent_le", l_id: a, e_id: b });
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
      const ea = curveById(m, a), eb = curveById(m, b);
      if (ea.type === "ellipse" && eb.type === "ellipse") return ellipseEqualPrims(ea, L.get(a) ?? true, eb, L.get(b) ?? true, c.id, driving);
      if (type(a) === "arc" && type(b) === "circle") [a, b] = [b, a];
      const ta = type(a), tb = type(b);
      if (ta === "circle" && tb === "circle") return one({ type: "equal_radius_cc", c1_id: a, c2_id: b });
      if (ta === "circle" && tb === "arc") return one({ type: "equal_radius_ca", c1_id: a, a2_id: b });
      return one({ type: "equal_radius_aa", a1_id: a, a2_id: b });
    }
    case "concentric": {
      const ca = curveById(m, k.a), cb = curveById(m, k.b);
      if (ca.type === "line" || cb.type === "line" || ca.type === "spline" || cb.type === "spline") throw new RangeError("concentric needs circles or arcs");
      return one({ type: "p2p_coincident", p1_id: ca.center, p2_id: cb.center });
    }
    case "smooth": return smoothPrims(m, c as SketchConstraint & { kind: { kind: "smooth" } }, driving);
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
    case "radius": {
      const e = curveById(m, k.curve);
      // On an ellipse, its minor radius (upstream).
      if (e.type === "ellipse") return ellipseRadiusPrims(e, L.get(e.id) ?? true, c.id, k.value, { driving });
      return one(e.type === "circle" ? { type: "circle_radius", c_id: k.curve, radius: k.value } : { type: "arc_radius", a_id: k.curve, radius: k.value });
    }
    case "diameter": return one(type(k.curve) === "circle" ? { type: "circle_diameter", c_id: k.curve, diameter: k.value } : { type: "arc_diameter", a_id: k.curve, diameter: k.value });
    // The distances to a circle's edge (upstream #4064). planegcs reads c2ldistance as |d| − r, so a line cutting the
    // circle keeps its side by continuity, and the cut's reach is the negative gap; c2cdistance reads crossing circles as
    // apart, so an overlap is the negative gap too.
    // A far edge (#26202) is a sum of the centres' separation and the radii (planegcs-edges.ts).
    case "point_circle_distance": return edgeSumPrims(m, c, driving) ?? pointCirclePrims(m, c as SketchConstraint & { kind: { kind: "point_circle_distance" } }, driving);
    case "line_circle_distance": return edgeSumPrims(m, c, driving) ?? one({ type: "c2ldistance", c_id: k.b, l_id: k.a, dist: k.inside ? -k.value : k.value });
    case "circle_distance": return edgeSumPrims(m, c, driving) ?? one({ type: "c2cdistance", c1_id: k.a, c2_id: k.b, dist: k.circles === "crossing" ? -k.value : k.value });
    case "arc_length": return one({ type: "arc_length", a_id: k.curve, dist: k.value });
    case "angle": {
      if (!k.flip) return one({ type: "l2l_angle_ll", l1_id: k.a, l2_id: k.b, angle: k.value });
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (a.type !== "line" || b.type !== "line") throw new RangeError("an angle needs two lines");
      return one({ type: "l2l_angle_pppp", l1p1_id: a.start, l1p2_id: a.end, l2p1_id: b.end, l2p2_id: b.start, angle: k.value });
    }
    case "pattern_point": return patternPrims(m, c);
    case "pattern_radius": {
      // An ellipse's radius across as Equal holds it (planegcs-ellipse.ts); a circle's as equal_radius_cc.
      const a = curveById(m, k.a), b = curveById(m, k.b);
      if (a.type === "ellipse" && b.type === "ellipse") return ellipseEqualPrims(a, L.get(a.id) ?? true, b, L.get(b.id) ?? true, c.id, driving);
      return patternPrims(m, c);
    }
    case "offset_distance": return [];
    case "radius_gap": {
      // |r(b) − r(a)|: the sign the radii have now, as distance_x keeps its points' order.
      const [p, q] = radiusOf(m, curveById(m, k.b)) < radiusOf(m, curveById(m, k.a)) ? [k.b, k.a] : [k.a, k.b];
      return one({ type: "difference", param1: { o_id: p, prop: "radius" }, param2: { o_id: q, prop: "radius" }, difference: k.value });
    }
  }
}

/**
 * A point's distance to a circle's or an arc's edge on the side it was placed on (upstream solver.rs point_circle_gap:
 * d − r outside, r − d with `inside`). planegcs's p2cdistance reads |d − r| and picks the branch by the side the point
 * is on at each iteration, so a solve that moved the point through the edge (a step adding a line's distance to the same
 * circle did) landed it on the other side with the dimension still met. Here the point lies on a ring about the
 * circle's centre (`<id>#ring`, a radius of its own) whose radius differs from the circle's by the value, outward or
 * inward: one equation, as p2cdistance is, and no branch to change.
 */
function pointCirclePrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "point_circle_distance" } }, driving: boolean): Primitive[] {
  const k = c.kind;
  const round = curveById(m, k.curve);
  if (round.type !== "circle" && round.type !== "arc") throw new RangeError(`${k.curve} is not a circle or an arc`);
  const ring = `${c.id}#ring`;
  const [outer, inner] = k.inside ? [k.curve, ring] : [ring, k.curve];
  return [
    { id: ring, type: "circle", c_id: round.center, radius: dist(pointById(m, k.point).pos, pointById(m, round.center).pos) },
    { id: `${c.id}#1`, type: "difference", param1: { o_id: inner, prop: "radius" }, param2: { o_id: outer, prop: "radius" }, difference: k.value, driving },
    { id: `${c.id}#2`, type: "point_on_circle", p_id: k.point, c_id: ring, driving },
  ];
}

/**
 * Two curves (lines or arcs) that meet at an end: FreeCAD's endpoint-to-endpoint tangency, the angle between their
 * tangents at that point held at 0 or π (whichever they are nearer). Tangency to the whole circle (tangent_la) would
 * let the solver satisfy it by shrinking an arc to a point on the line.
 */
function sharedEnd(m: SketchModel, aId: string, bId: string): { point: string; angle: number } | null {
  const a = curveById(m, aId), b = curveById(m, bId);
  if (a.type === "circle" || b.type === "circle" || a.type === "spline" || b.type === "spline" || a.type === "ellipse" || b.type === "ellipse") return null;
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
    // A line's or an arc's end on a line, a circle or an arc (an ellipse or a spline takes its own tangent terms).
    if ((c.type !== "line" && c.type !== "arc") || o.type === "ellipse" || o.type === "spline") continue;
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
function tangentOn(m: SketchModel, c: SketchLine | SketchCircle | SketchArc, q: Vec2): [number, number] {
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
  if (c.type === "circle" || c.type === "spline" || c.type === "ellipse") throw new RangeError(`${c.id} has no ends planegcs parametrises`);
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
    else if (x.type === "circle" || x.type === "ellipse") unknowns.set(x.id, 1);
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
