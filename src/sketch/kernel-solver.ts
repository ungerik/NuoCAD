// The sketch solver of NuoCAD's kernel behind SketchSolver: a sketch becomes a request (kernel/api/src/sketch.rs), which
// upstream solidcraft's Rust solver answers in a WebAssembly file of its own (src/kernel/client/sketch.ts). The app still
// solves with PlaneGCS; the kernel's lane runs this one (scripts/kernel/lane-sketch.sh).
//
// What stays on this side is what NuoCAD does around any solver: the copies of an offset follow their sources after a
// solve (offset.ts), the pattern copies nothing refers to stay out of it (pattern-copies.ts), and measured dimensions are
// read off the result.

import { writeReproduction, type SketchKernel, type SketchAnswerTo, type SketchResult } from "../kernel/client/sketch.js";
import type { Failure } from "../kernel/generated/api.js";
import type { Sketch, SketchConstraint, SketchConstraintKind, SketchCurve, SketchRequest, SolvedState, SolveSketch } from "../kernel/generated/sketch.js";
import { missedBy, type Miss } from "./constraint-error.js";
import { refreshDriven, type ConstraintKind, type SketchCurve as ModelCurve, type SketchModel } from "./model.js";
import { offsetDetermination, offsetSolveTerms, restoreSolveState, saveSolveState, solveFollowingSources } from "./offset.js";
import { prunePatterns } from "./pattern.js";
import { copiesInSolve, writeSolved } from "./pattern-copies.js";
import { SolverCrashed, SolverRestarting, type Determination, type Freedoms, type SketchSolver, type SolveOptions, type SolveReport } from "./solver.js";

/** The name its reports carry: upstream's, whose solver it is. */
export const SOLVER_NAME = "solidcraft";

const NOTHING: ReadonlySet<string> = new Set();

/** `m` as a request has it, without the ids of `out`. A constraint the offsets answer for (offset.ts) and a dimension that
 *  only measures hold nothing, and stay out as well. */
export function requestSketch(m: SketchModel, out: ReadonlySet<string> = NOTHING): Sketch {
  const { ignored } = offsetSolveTerms(m);
  const constraints: SketchConstraint[] = [];
  for (const { id, kind, driven } of m.constraints) if (!driven && !ignored.has(id) && !out.has(id) && isRequested(kind)) constraints.push({ id, kind });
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
  };
}

/** An offset's distance is the offset's own, and no request has it as a constraint. */
const isRequested = (kind: ConstraintKind): kind is ConstraintKind & SketchConstraintKind => kind.kind !== "offset_distance";

function requestCurve(c: ModelCurve): SketchCurve {
  const own = { id: c.id, ...(c.link === undefined ? {} : { linked: true }) };
  switch (c.type) {
    case "line": return { ...own, type: "line", start: c.start, end: c.end };
    case "circle": return { ...own, type: "circle", center: c.center, r: c.r };
    case "arc": return { ...own, type: "arc", center: c.center, start: c.start, end: c.end };
    case "ellipse": return { ...own, type: "ellipse", center: c.center, major: c.major, r: c.r };
    case "spline": return { ...own, type: "spline", points: c.points, control: c.control, degree: c.degree, periodic: c.periodic };
  }
}

/** Where a solved sketch stands, and the values it stands for. */
export function solvedState(m: SketchModel): SolvedState {
  return {
    points: Object.fromEntries(m.points.map((p) => [p.id, p.pos])),
    radii: Object.fromEntries(m.curves.flatMap((c) => (c.type === "circle" || c.type === "ellipse" ? [[c.id, c.r]] : []))),
    values: Object.fromEntries(m.constraints.flatMap(({ id, kind, driven }) => (!driven && "value" in kind ? [[id, kind.value]] : []))),
  };
}

export class KernelSolver implements SketchSolver {
  constructor(readonly kernel: Pick<SketchKernel, "run" | "reproduction">) {}

  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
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
    if (options.solved && !request.hold && !request.holdRadii && !request.toward) {
      const from = options.solved();
      const again = from && this.ask({ ...request, solved: solvedState(from) });
      if (again?.ok) return write(model, request.sketch, again.value);
    }
    return report(first.failure);
  }

  determined(model: SketchModel): Determination {
    prunePatterns(model);
    const { points, curves } = this.answer({ op: "sketchDetermined", sketch: requestSketch(model) });
    return offsetDetermination(model, { points: new Set(points), curves: new Set(curves) });
  }

  freedoms(model: SketchModel, determined?: Determination): Freedoms {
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
    if (kind.type === "crashed") throw new SolverCrashed(`${detail}; undo the last change, or make it another way`, writeReproduction(this.kernel.reproduction(request, result.failure)));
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

/** Puts an answer's positions and radii, which are in the order of `sketch`, into the model. */
function write(m: SketchModel, sketch: Sketch, { points, radii, dof, redundant }: SketchAnswerTo<{ op: "solveSketch" } & SolveSketch>): SolveReport {
  const at = new Map(sketch.points.map((p, i) => [p.id, points[i]!])), wide = new Map(sketch.curves.map((c, i) => [c.id, radii[i]!]));
  const reason = writeSolved(m, () => {
    for (const p of m.points) p.pos = at.get(p.id) ?? p.pos;
    for (const c of m.curves) if (c.type === "circle" || c.type === "ellipse") c.r = wide.get(c.id) ?? c.r;
  });
  if (reason) return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: SOLVER_NAME, reason };
  refreshDriven(m);
  return { status: "ok", dof, redundant, conflicting: [], solver: SOLVER_NAME };
}

/** Why a solution that misses something is not taken, whatever the solver says of it. */
function missReason({ id, kind, error }: Miss, count: number): string {
  const by = Number.isFinite(error) ? ` by ${Number(error.toPrecision(2))} mm` : "";
  const more = count > 1 ? ` and ${count - 1} more` : "";
  return `the sketch solver's solution misses ${id} (${kind.replaceAll("_", " ")})${by}${more}, so it is not used; make the change in smaller steps or another way`;
}

/** A failure as the report of a solve: the constraints it names, or why it failed when no constraint is at fault. */
function report({ kind, detail }: Failure): SolveReport {
  const conflicting = kind.type === "notBuilt" ? [...new Set(kind.alerts.flatMap((a) => a.parts))] : [];
  return { status: "failed", dof: -1, redundant: [], conflicting, solver: SOLVER_NAME, ...(conflicting.length ? {} : { reason: detail }) };
}
