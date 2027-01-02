// The sketch solver of NuoCAD's kernel behind SketchSolver: a sketch becomes a request (kernel/api/src/sketch.rs), which
// upstream solidcraft's Rust solver answers in a WebAssembly file of its own (src/kernel/client/sketch.ts, load-solver.ts).
//
// What stays on this side is what NuoCAD does around any solver: the copies of an offset follow their sources after a
// solve (offset.ts), the pattern copies nothing refers to stay out of it (pattern-copies.ts), and measured dimensions are
// read off the result.

import { writeReproduction, type SketchKernel, type SketchAnswerTo, type SketchResult } from "../kernel/client/sketch.js";
import type { Failure } from "../kernel/generated/api.js";
import type { Sketch, SketchConstraint, SketchConstraintKind, SketchCurve, SketchRequest, SolvedState, SolveSketch, WireConstraintKind } from "../kernel/generated/sketch.js";
import type { Vec2 } from "../kernel/types.js";
import { missedBy, type Miss } from "./constraint-error.js";
import { heldByGroups, pruneGroups, requestGroups } from "./groups.js";
import { refreshDriven, type ConstraintKind, type SketchCurve as ModelCurve, type SketchModel } from "./model.js";
import { offsetDetermination, offsetSolveTerms, restoreSolveState, saveSolveState, solveFollowingSources } from "./offset.js";
import { prunePatterns } from "./pattern.js";
import { copiesInSolve, writeSolved } from "./pattern-copies.js";
import { isApart } from "./spline.js";
import { handleKeeper } from "./splineHandles.js";
import { SolverCrashed, SolverRestarting, type Determination, type SolverCrash, type Freedoms, type SketchSolver, type SolveOptions, type SolveReport, type WireSolveReport } from "./solver.js";
import { placeFits, wireConstraintsOf, wiresOf, type WireConstraint, type WireMoves } from "./wire.js";

/** The name its reports carry: upstream's, whose solver it is. */
export const SOLVER_NAME = "solidcraft";

/** Where the file of a crash is, for a user and for an agent. */
const REPORT = "Help › Save Sketch Solver Report (sketch.solver_report) saves the sketch it crashed on, to report the fault";

const NOTHING: ReadonlySet<string> = new Set();

/** `m` as a request has it, without the ids of `out`. A constraint the offsets answer for (offset.ts), a dimension that only
 *  measures and a join whose curves came apart (spline.ts isApart) hold nothing, and stay out as well. */
export function requestSketch(m: SketchModel, out: ReadonlySet<string> = NOTHING): Sketch {
  const { ignored } = offsetSolveTerms(m), held = heldByGroups(m);
  const constraints: SketchConstraint[] = [], groups = requestGroups(m);
  for (const { id, kind, driven } of m.constraints) if (!driven && !ignored.has(id) && !held.has(id) && !out.has(id) && isRequested(kind) && !isApart(m, kind)) constraints.push({ id, kind: requestKind(kind) });
  const offsets = m.offsets?.map((o) => ({
    sources: o.sources.map(({ curve, forward }) => ({ curve, forward })),
    copies: o.roles ? o.roles.map((r) => (r.retired ? null : r.output)) : [...o.outputs],
    distance: o.distance,
    closed: o.closed,
    ...(o.roles ? { rounded: true } : {}),
  }));
  return {
    points: m.points.flatMap(({ id, pos, fixed }) => (out.has(id) ? [] : [{ id, pos, fixed }])),
    curves: m.curves.flatMap((c) => (out.has(c.id) ? [] : [requestCurve(c)])),
    constraints,
    ...(offsets?.length ? { offsets } : {}),
    ...(groups.length ? { groups } : {}),
  };
}

/** A 3D constraint as a request has it: a plane by where it is, whatever it is the plane of. */
function requestWireKind(k: WireConstraint["kind"]): WireConstraintKind {
  return k.type === "on_plane" ? { type: "on_plane", point: k.point, origin: k.plane.origin, normal: k.plane.normal } : k;
}

/** A distance shown as a diameter (`across`) as the solver has it: half its value. */
const requestKind = <K extends ConstraintKind>(kind: K): K => (kind.kind === "point_line_distance" && kind.across ? { kind: kind.kind, point: kind.point, curve: kind.curve, value: kind.value / 2 } as unknown as K : kind);

/** An offset's distance is the offset's own, and no request has it as a constraint. */
const isRequested = (kind: ConstraintKind): kind is ConstraintKind & SketchConstraintKind => kind.kind !== "offset_distance";

function requestCurve(c: ModelCurve): SketchCurve {
  const own = { id: c.id, ...(c.link === undefined ? {} : { linked: true }) };
  switch (c.type) {
    case "line": return { ...own, type: "line", start: c.start, end: c.end };
    case "circle": return { ...own, type: "circle", center: c.center, r: c.r };
    case "arc": return { ...own, type: "arc", center: c.center, start: c.start, end: c.end };
    case "ellipse": return { ...own, type: "ellipse", center: c.center, major: c.major, r: c.r };
    case "spline": return { ...own, type: "spline", points: c.points, control: c.control, degree: c.degree, periodic: c.periodic, ...(c.weights ? { weights: c.weights } : {}), ...(c.handles ? { handles: c.handles } : {}) };
  }
}

/** Where a solved sketch stands, and the values it stands for. */
export function solvedState(m: SketchModel): SolvedState {
  return {
    points: Object.fromEntries(m.points.map((p) => [p.id, p.pos])),
    radii: Object.fromEntries(m.curves.flatMap((c) => (c.type === "circle" || c.type === "ellipse" ? [[c.id, c.r]] : []))),
    values: Object.fromEntries(m.constraints.flatMap(({ id, kind, driven }) => (!driven && "value" in kind ? [[id, (requestKind(kind) as { value: number }).value]] : []))),
  };
}

export class KernelSolver implements SketchSolver {
  crash: SolverCrash | null = null;

  constructor(readonly kernel: Pick<SketchKernel, "run" | "reproduction">) {}

  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
    const keep = handleKeeper(model, new Set(options.toward?.points?.map(([id]) => id)));
    const report = this.held(model, options);
    if (!keep || report.status !== "ok") return report;
    const there = saveSolveState(model);
    // What holds a handle or the curve is met again from where the handles went with their points.
    if (!keep(model)) return report;
    const again = this.held(model, options);
    if (again.status === "ok") return again;
    restoreSolveState(model, there);
    return report;
  }

  /** A solve whose result holds every constraint, or the model as it was. */
  private held(model: SketchModel, options: SolveOptions): SolveReport {
    pruneGroups(model);
    prunePatterns(model);
    const before = saveSolveState(model), { constraints } = model;
    const report = model.offsets?.length ? solveFollowingSources(model, options, (m, o) => this.once(m, o)) : this.once(model, options);
    if (report.status !== "ok") return report;
    // Held against the constraints here and not in each round: an offset's copies are where they belong only now.
    const missed = missedBy(model, offsetSolveTerms(model).ignored);
    if (!missed[0]) return report;
    restoreSolveState(model, before);
    model.constraints = constraints;
    const own = new Set(constraints.map((c) => c.id));
    return { status: "failed", dof: -1, redundant: [], conflicting: missed.flatMap(({ id }) => (own.has(id) ? [id] : [])), solver: SOLVER_NAME, reason: missReason(missed[0], missed.length) };
  }

  private once(model: SketchModel, options: SolveOptions): SolveReport {
    const request = solveRequest(model, options);
    const first = this.ask(request);
    if (first.ok) return write(model, request.sketch, first.value);
    const aside = offTheLines(request.sketch);
    const moved = aside && this.ask({ ...request, sketch: aside });
    if (moved?.ok) return write(model, request.sketch, moved.value);
    if (options.solved && !request.hold && !request.holdRadii && !request.toward) {
      const from = options.solved();
      const again = from && this.ask({ ...request, solved: solvedState(from) });
      if (again?.ok) return write(model, request.sketch, again.value);
    }
    return report(first.failure);
  }

  solveWires(model: SketchModel, moves: WireMoves = []): WireSolveReport {
    // A curve with exact pieces has no points a constraint could hold.
    const drawn = wiresOf(model).filter((w) => w.fit.length);
    const constraints = wireConstraintsOf(model).map(({ id, kind }) => ({ id, kind: requestWireKind(kind) }));
    const result = this.ask({
      op: "solveWires",
      wires: drawn.map((w) => ({ id: w.id, fit: w.fit, ...(w.arc ? { arc: true } : {}), ...(w.control ? { control: w.control.degree } : {}) })),
      constraints,
      ...(moves.length ? { moves: moves.map(({ wire, index, to }) => ({ point: { wire, index }, to })) } : {}),
    });
    if (!result.ok) return { ok: false, dof: -1, failing: [], reason: result.failure.detail };
    const { fits, dof, failing, reason } = result.value;
    const ok = !failing.length && reason === undefined;
    if (ok) placeFits(model, new Map(drawn.map((w, i) => [w.id, fits[i]!])));
    return { ok, dof, failing, ...(reason !== undefined ? { reason } : {}) };
  }

  determined(model: SketchModel): Determination {
    pruneGroups(model);
    prunePatterns(model);
    const { points, curves } = this.answer({ op: "sketchDetermined", sketch: requestSketch(model) });
    return offsetDetermination(model, { points: new Set(points), curves: new Set(curves) });
  }

  freedoms(model: SketchModel, determined?: Determination): Freedoms {
    pruneGroups(model);
    prunePatterns(model);
    const known = determined && { points: [...determined.points], curves: [...determined.curves] };
    const { points, radii } = this.answer({ op: "sketchFreedoms", sketch: requestSketch(model), ...(known ? { determined: known } : {}) });
    return { points: new Map(points.map(({ point, x, y }) => [point, [...(x ? ["x" as const] : []), ...(y ? ["y" as const] : [])]])), radii: new Set(radii) };
  }

  /** The answer, or the failure of a sketch that does not solve; throws for every other failure. */
  private ask<R extends SketchRequest>(request: R): SketchResult<SketchAnswerTo<R>> {
    const result = this.kernel.run(request);
    if (result.ok) return result;
    const { kind, detail } = result.failure;
    if (kind.type === "notBuilt" || (kind.type === "refused" && kind.refusal === "unsupported")) return result;
    if (kind.type === "refused" && kind.refusal === "restarting") throw new SolverRestarting(detail);
    if (kind.type === "crashed") {
      this.crash = { count: (this.crash?.count ?? 0) + 1, what: detail, file: writeReproduction(this.kernel.reproduction(request, result.failure)) };
      throw new SolverCrashed(`${detail}; undo the last change, or make it another way. ${REPORT}`);
    }
    throw kind.type === "refused" ? new RangeError(detail) : new Error(detail);
  }

  private answer<R extends SketchRequest>(request: R): SketchAnswerTo<R> {
    const result = this.ask(request);
    if (!result.ok) throw new Error(result.failure.detail);
    return result.value;
  }
}

/** The request for a solve of `m`. */
function solveRequest(m: SketchModel, { hold = [], holdRadii = [], toward }: SolveOptions): { op: "solveSketch" } & SolveSketch {
  const { points = [], radii = [], grabbed } = toward ?? {};
  // What a drag moves and what an offset runs along are in the solve though no constraint names them.
  const along = (m.offsets ?? []).flatMap((o) => [...o.sources.map((s) => s.curve), ...o.outputs]);
  const out = copiesInSolve(m, [...points.map(([id]) => id), ...radii.map(([id]) => id), ...(grabbed ? [grabbed.line] : []), ...along])?.out ?? NOTHING;
  const there = (id: string) => !out.has(id);
  const held = hold.filter(there), heldRadii = holdRadii.filter(there);
  return {
    op: "solveSketch",
    sketch: requestSketch(m, out),
    ...(held.length ? { hold: held } : {}),
    ...(heldRadii.length ? { holdRadii: heldRadii } : {}),
    ...(points.length || radii.length ? { toward: { points, radii, ...(grabbed ? { grabbed } : {}) } } : {}),
  };
}

/** How far a circle's centre is moved off a line it is on, for a solve to start from: less than anything can tell. */
const ASIDE_MM = 1e-6;

/** `sketch` with each circle and arc that is to touch a line through its centre a hair to the line's left; null when it has
 *  none. The solver finds no way out of that place, where either side is as good as the other. */
function offTheLines(sketch: Sketch): Sketch | null {
  const curves = new Map(sketch.curves.map((c) => [c.id, c])), at = new Map(sketch.points.map((p) => [p.id, p]));
  const moved = new Map<string, Vec2>();
  for (const { kind } of sketch.constraints) {
    if (kind.kind !== "tangent") continue;
    const a = curves.get(kind.a), b = curves.get(kind.b);
    const line = a?.type === "line" ? a : b, round = line === a ? b : a;
    if (line?.type !== "line" || (round?.type !== "circle" && round?.type !== "arc")) continue;
    const [p, q, centre] = [at.get(line.start)!, at.get(line.end)!, at.get(round.center)!];
    const [x, y] = [q.pos[0] - p.pos[0], q.pos[1] - p.pos[1]], length = Math.hypot(x, y);
    if (!(length > 0) || Math.abs(x * (centre.pos[1] - p.pos[1]) - y * (centre.pos[0] - p.pos[0])) / length >= ASIDE_MM) continue;
    const by: Vec2 = [(-y / length) * ASIDE_MM, (x / length) * ASIDE_MM];
    // The circle where it can move, else the line.
    for (const [point, way] of centre.fixed ? ([[p, -1], [q, -1]] as const) : ([[centre, 1]] as const)) {
      if (!point.fixed) moved.set(point.id, [point.pos[0] + way * by[0], point.pos[1] + way * by[1]]);
    }
  }
  return moved.size ? { ...sketch, points: sketch.points.map((p) => (moved.has(p.id) ? { ...p, pos: moved.get(p.id)! } : p)) } : null;
}

/** Puts an answer's positions and radii, which are in the order of `sketch`, into the model. */
function write(m: SketchModel, sketch: Sketch, { points, radii, dof, redundant }: SketchAnswerTo<{ op: "solveSketch" } & SolveSketch>): SolveReport {
  const at = new Map(sketch.points.map((p, i) => [p.id, points[i]!])), wide = new Map(sketch.curves.map((c, i) => [c.id, radii[i]!]));
  const reason = writeSolved(m, () => {
    for (const p of m.points) p.pos = at.get(p.id) ?? p.pos;
    for (const c of m.curves) if (c.type === "circle" || c.type === "ellipse") c.r = wide.get(c.id) ?? c.r;
  });
  if (reason) return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: SOLVER_NAME, reason, lasting: true };
  refreshDriven(m);
  return { status: "ok", dof, redundant, conflicting: [], solver: SOLVER_NAME };
}

/** Why a solution that misses something is not taken, whatever the solver says of it. */
function missReason({ id, kind, error }: Miss, count: number): string {
  const by = Number.isFinite(error) ? ` by ${Number(error.toPrecision(2))} mm` : "";
  const more = count > 1 ? ` and ${count - 1} more` : "";
  return `the sketch solver's solution misses ${id} (${kind.replaceAll("_", " ")})${by}${more}, so it is not used; make the change in smaller steps or another way`;
}

/** A failure as the report of a solve: the constraints it names, or why it failed when no constraint is at fault. A sketch
 *  too large for the solver (the one refusal that comes here, ask) stays so. */
function report({ kind, detail }: Failure): SolveReport {
  const conflicting = kind.type === "notBuilt" ? [...new Set(kind.alerts.flatMap((a) => a.constraints))] : [];
  return { status: "failed", dof: -1, redundant: [], conflicting, solver: SOLVER_NAME, ...(conflicting.length ? {} : { reason: detail }), ...(kind.type === "refused" ? { lasting: true } : {}) };
}
