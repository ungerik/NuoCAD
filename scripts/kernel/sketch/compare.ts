// One sketch, solved by both solvers, and what differs between their answers (step KS0 of
// docs/plans/2026-12-27-occt-kernel-module.md). `Beside` is PlaneGCS with upstream's Rust solver beside it: PlaneGCS answers,
// the Rust solver gets a copy of every input, and what differs is written down. Every run of the gate uses it: the tests, and
// the recorded sessions.

import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { collapsed } from "../../../src/ops/sketchops.js";
import { curveById, curvePoints, dist, pointById, radiusOf, type SketchModel } from "../../../src/sketch/model.js";
import type { Determination, Freedoms, SketchSolver, SolveOptions, SolveReport } from "../../../src/sketch/solver.js";
import { SAME_PLACE_MM, toleranceOf } from "./bar.js";
import { misses, type Miss } from "../../../src/sketch/constraint-error.js";

/** What a solver made of a sketch. */
export interface Outcome {
  /** Absent when the solver threw. */
  readonly report?: SolveReport;
  readonly thrown?: string;
  readonly ms: number;
  /** The constraint missed most by a solved sketch, by constraint-error.ts. */
  readonly worst?: Miss;
  /** A solved sketch in which a curve shrank to nothing (sketchops.ts `collapsed`): a line of no length meets every direction. */
  readonly collapsed?: true;
}

/** One solve by both, as a line of the record. */
export interface Compared {
  readonly where: string;
  /** The solve's number in its place, from 1. */
  readonly n: number;
  readonly call: "solve" | "determined" | "freedoms";
  /** The input's content, so that equal solves count once. */
  readonly input: string;
  readonly points: number;
  readonly constraints: number;
  readonly kinds: readonly string[];
  readonly options: string;
  readonly planegcs?: Outcome;
  readonly rust?: Outcome;
  readonly tolerance: number;
  /** What differs, by name. `place`: a fully constrained sketch comes out elsewhere, `mm` away. `moved`: one with freedoms does. */
  readonly differs: readonly string[];
  readonly mm?: number;
  /** For what differs in ids: theirs only, ours only. */
  readonly ids?: Readonly<Record<string, { planegcs: readonly string[]; rust: readonly string[] }>>;
  /** The sketch solved, when something but `moved` differs. */
  readonly model?: SketchModel;
}

/** The farthest any point or radius of `a` lies from its own in `b`, in mm; infinite when the two hold other geometry. */
export function apart(a: SketchModel, b: SketchModel): number {
  if (a.points.length !== b.points.length || a.curves.length !== b.curves.length) return Infinity;
  let mm = 0;
  a.points.forEach((p, i) => (mm = Math.max(mm, Math.hypot(p.pos[0] - b.points[i]!.pos[0], p.pos[1] - b.points[i]!.pos[1]))));
  a.curves.forEach((c, i) => {
    const d = b.curves[i]!;
    if ("r" in c && "r" in d) mm = Math.max(mm, Math.abs(c.r - d.r));
  });
  return mm;
}

/** What `after`, solved from `before` with `report`, shows besides the report. */
function shows(report: SolveReport, before: SketchModel, after: SketchModel): Pick<Outcome, "worst" | "collapsed"> {
  if (report.status !== "ok") return {};
  const worst = misses(after)[0];
  return { ...(worst ? { worst } : {}), ...(collapsed(before, after) ? { collapsed: true } : {}) };
}

export function run(solver: SketchSolver, model: SketchModel, options?: SolveOptions, caught?: (thrown: unknown) => void): Outcome {
  const before = structuredClone(model), t = performance.now();
  try {
    const report = solver.solve(model, options);
    const ms = performance.now() - t;
    return { report, ms, ...shows(report, before, model) };
  } catch (e) {
    caught?.(e);
    return { thrown: String(e).slice(0, 300), ms: performance.now() - t };
  }
}

/** Whether a solve moved a point or changed a radius it was told to hold. An offset's copies do not count: NuoCAD places
 *  them after the solve, whichever solver answered. */
function letsGo(before: SketchModel, after: SketchModel, options: SolveOptions | undefined): boolean {
  const copies = new Set((before.offsets ?? []).flatMap((o) => [...o.outputs, ...(o.roles ?? []).map((r) => r.output)]));
  const placed = new Set(before.curves.flatMap((c) => (copies.has(c.id) ? [c.id, ...curvePoints(c)] : [])));
  const tolerance = toleranceOf(before), stays = (off: number) => off <= tolerance;
  return !(
    (options?.hold ?? []).every((id) => placed.has(id) || stays(dist(pointById(before, id).pos, pointById(after, id).pos))) &&
    (options?.holdRadii ?? []).every((id) => placed.has(id) || stays(Math.abs(radiusOf(before, curveById(before, id)) - radiusOf(after, curveById(after, id)))))
  );
}

const only = (a: Iterable<string>, b: ReadonlySet<string>) => [...a].filter((x) => !b.has(x)).sort();
/** The ids in one list only, or undefined when both hold the same. */
function sides(planegcs: Iterable<string>, rust: Iterable<string>): { planegcs: string[]; rust: string[] } | undefined {
  const a = new Set(planegcs), b = new Set(rust);
  const out = { planegcs: only(a, b), rust: only(b, a) };
  return out.planegcs.length || out.rust.length ? out : undefined;
}

/** What differs between two solves of one input: `a` and `b` are the input after each. */
export function solvesDiffer(pg: Outcome, rs: Outcome, a: SketchModel, b: SketchModel): Pick<Compared, "differs" | "mm" | "ids" | "tolerance"> {
  const differs: string[] = [], ids: Record<string, { planegcs: string[]; rust: string[] }> = {};
  const tolerance = toleranceOf(a);
  const list = (what: string, p: readonly string[], r: readonly string[]) => {
    const s = sides(p, r);
    if (s) differs.push(what), (ids[what] = s);
  };
  if (pg.worst && !(pg.worst.error <= tolerance)) differs.push("planegcs misses");
  if (rs.worst && !(rs.worst.error <= tolerance)) differs.push("rust misses");
  if (pg.collapsed) differs.push("planegcs collapses");
  if (rs.collapsed) differs.push("rust collapses");
  if (!pg.report || !rs.report) {
    if (!!pg.report !== !!rs.report) differs.push(pg.report ? "rust throws" : "planegcs throws");
    return { differs, ids, tolerance };
  }
  if (pg.report.status !== rs.report.status) return { differs: [...differs, "status"], ids, tolerance };
  if (pg.report.status !== "ok") {
    list("conflicting", pg.report.conflicting, rs.report.conflicting);
    return { differs, ids, tolerance };
  }
  if (pg.report.dof !== rs.report.dof) differs.push("dof");
  list("redundant", pg.report.redundant, rs.report.redundant);
  const mm = apart(a, b);
  // Not `>`: a position that is no number is a difference too.
  if (!Number.isFinite(mm)) differs.push("no position");
  else if (!(mm <= tolerance)) differs.push(pg.report.dof !== 0 ? "moved" : mm <= SAME_PLACE_MM ? "same place, less exactly" : "place");
  return { differs, mm, ids, tolerance };
}

const coordinates = (f: Freedoms) => [...[...f.points].flatMap(([p, xy]) => xy.map((x) => `${p}.${x}`)), ...f.radii];

/** PlaneGCS with the Rust solver beside it, writing a line to `file` for every call. */
export class Beside implements SketchSolver {
  private n = 0;
  private place = "";
  private readonly seen = new Set<string>();

  /** `where` names the test or recording that is running; what the constraints determine is compared too for sketches of up to
   *  `determine` points, after every solve. */
  constructor(private readonly planegcs: Required<SketchSolver>, private readonly rust: Required<SketchSolver>, private readonly file: string, private readonly where: () => string, private readonly determine = 0) {}

  private record(call: Compared["call"], input: SketchModel, options: SolveOptions | undefined, found: Partial<Compared> & Pick<Compared, "differs" | "tolerance">): void {
    const where = this.where();
    if (where !== this.place) (this.place = where), (this.n = 0);
    if (call === "solve") this.n++;
    const { counters: _, ...content } = input;
    const keep = found.differs.some((d) => d !== "moved");
    const line: Compared = {
      where, n: this.n, call,
      input: createHash("sha256").update(JSON.stringify([call, content, options ?? {}])).digest("hex").slice(0, 16),
      points: input.points.length, constraints: input.constraints.length,
      kinds: [...new Set(input.constraints.map((c) => c.kind.kind))].sort(),
      options: options && (options.hold?.length || options.holdRadii?.length || options.toward) ? JSON.stringify(options) : "",
      ...found,
      ...(keep ? { model: input } : {}),
    };
    appendFileSync(this.file, `${JSON.stringify(line)}\n`);
  }

  solve(model: SketchModel, options?: SolveOptions): SolveReport {
    const input = structuredClone(model), beside = structuredClone(model);
    let thrown: unknown;
    const pg = run(this.planegcs, model, options, (e) => (thrown = e));
    const rs = run(this.rust, beside, options);
    const found = solvesDiffer(pg, rs, model, beside);
    const loose = [...(pg.report?.status === "ok" && letsGo(input, model, options) ? ["planegcs lets go"] : []), ...(rs.report?.status === "ok" && letsGo(input, beside, options) ? ["rust lets go"] : [])];
    this.record("solve", input, options, { planegcs: pg, rust: rs, ...found, differs: [...found.differs, ...loose] });
    if (!pg.report) throw thrown;
    if (pg.report.status === "ok" && !options?.toward && !options?.hold?.length && !options?.holdRadii?.length && model.points.length <= this.determine) this.both(model);
    return pg.report;
  }

  /** What the constraints of a solved sketch determine and leave free, by both. */
  private both(model: SketchModel): void {
    // By place: which recordings show a difference must not depend on which others ran before them in the same process.
    const key = `${this.where()}\n${JSON.stringify(model)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const pg = this.planegcs.determined(structuredClone(model));
    this.compareDetermined(model, pg);
    this.compareFreedoms(model, pg, this.planegcs.freedoms(structuredClone(model), pg));
  }

  private compareDetermined(model: SketchModel, pg: Determination): void {
    const tolerance = toleranceOf(model);
    try {
      const rs = this.rust.determined(structuredClone(model));
      const points = sides(pg.points, rs.points), curves = sides(pg.curves, rs.curves);
      this.record("determined", model, undefined, { tolerance, differs: [...(points ? ["determined points"] : []), ...(curves ? ["determined curves"] : [])], ids: { ...(points ? { points } : {}), ...(curves ? { curves } : {}) } });
    } catch (e) {
      this.record("determined", model, undefined, { tolerance, differs: ["rust throws"], rust: { thrown: String(e), ms: 0 } });
    }
  }

  private compareFreedoms(model: SketchModel, determined: Determination | undefined, pg: Freedoms): void {
    const tolerance = toleranceOf(model);
    try {
      // Each solver's own: what one leaves out because the other found it determined would not be a difference.
      const rs = this.rust.freedoms(structuredClone(model), determined && this.rust.determined(structuredClone(model)));
      const free = sides(coordinates(pg), coordinates(rs));
      this.record("freedoms", model, undefined, { tolerance, differs: free ? ["free coordinates"] : [], ids: free ? { free } : {} });
    } catch (e) {
      this.record("freedoms", model, undefined, { tolerance, differs: ["rust throws"], rust: { thrown: String(e), ms: 0 } });
    }
  }

  determined(model: SketchModel): Determination {
    const pg = this.planegcs.determined(structuredClone(model));
    this.compareDetermined(model, pg);
    return pg;
  }

  freedoms(model: SketchModel, determined?: Determination): Freedoms {
    const pg = this.planegcs.freedoms(structuredClone(model), determined);
    this.compareFreedoms(model, determined, pg);
    return pg;
  }
}
