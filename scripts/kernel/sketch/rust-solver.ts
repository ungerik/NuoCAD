// The sketch solver gate's adapter (docs/plans/2026-12-27-occt-kernel-module.md, step KS0): upstream solidcraft's Rust
// sketch solver behind NuoCAD's SketchSolver, for tests only. It writes a NuoCAD sketch in upstream's saved form, hands it
// to the module of kernel/gate-sketch, and puts the answer back.
//
// What differs between the two forms, and what is done about it:
// - Upstream names points and curves by index, NuoCAD by id.
// - Upstream's Fix holds a point where it is, NuoCAD's at a place: the point is put there first. A second Fix of a point, or
//   one of a point that is fixed anyway, ties it to a fixed point instead, so that two places are a conflict.
// - `radius_gap` is upstream's nested distance of two circles, which for circles about one centre is the gap of the radii. For
//   circles whose centres may part, the second is stood in for by a helper circle about the first one's centre, equal to it.
// - An offset's arc shares its source's centre in upstream's sketch and has its own in NuoCAD's: the copy's centre is read as
//   the source's. NuoCAD's own loop around a solve then moves the copies after their sources (offset.ts), as it does for
//   PlaneGCS.
// - Pattern copies are solved with their seeds, and then placed exactly by NuoCAD's own rule (pattern.ts).
// - Upstream holds the radii of circles and ellipses only; an arc's, which its three points give, is held by a radius of its own.
// - A point held for one solve that is not where its Fix puts it fails the solve, as with PlaneGCS.
// - SolveOptions.toward is upstream's way to drag: put there and held, or walked toward as near as the constraints allow.

import { readFileSync } from "node:fs";
import path from "node:path";
import { offsetDetermination, offsetSolveTerms, solveFollowingSources } from "../../../src/sketch/offset.js";
import { followPatternSeeds, prunePatterns } from "../../../src/sketch/pattern.js";
import { curvePoints, dist, MODEL_RANGE_MM, pointById, radiusOf, refreshDriven, type SketchModel } from "../../../src/sketch/model.js";
import { COPY_OUT_OF_RANGE } from "../../../src/sketch/planegcs.js";
import { TOLERANCE_MM } from "./bar.js";
import type { Determination, Freedoms, SketchSolver, SolveOptions, SolveReport } from "../../../src/sketch/solver.js";

export const SOLVER_NAME = "solidcraft";

/** How far freedoms() steps off the pose to read it again, of the largest coordinate: PlanegcsSolver's NEARBY_STEP. */
const NEARBY_STEP = 1e-4;

/** The ids of the radii that hold arcs. */
const HELD = "#held.";
/** The ids of the helper circles of `radius_gap`. */
const GAP = "#gap.";

export type Build = "solidcore" | "plain";

type Json = Record<string, unknown>;

/** A sketch in upstream's form, and where NuoCAD's ids are in it. */
export interface Upstream {
  readonly sketch: { points: Json[]; curves: Json[]; constraints: Json[]; offsets?: Json[] };
  readonly point: (id: string) => number;
  readonly curve: (id: string) => number;
}

/** What the module answers a solve. */
export interface Answer {
  readonly error?: string;
  readonly status: "solved" | "failed";
  readonly dof: number;
  readonly iterations: number;
  readonly max_residual: number;
  readonly failing: readonly string[];
  readonly folded: readonly string[];
  readonly redundant: readonly string[];
  readonly oversized: number | null;
  readonly point_determined: readonly boolean[];
  readonly curve_determined: readonly boolean[];
  readonly points: readonly (readonly [number, number])[];
  readonly radii: readonly (number | null)[];
  readonly spent: number;
  readonly exhausted: boolean;
  readonly met?: boolean;
}

/** `m` in upstream's saved form. */
export function toUpstream(m: SketchModel): Upstream {
  const pointAt = new Map(m.points.map((p, i) => [p.id, i]));
  const curveAt = new Map(m.curves.map((c, i) => [c.id, i]));
  const curves = new Map(m.curves.map((c) => [c.id, c]));
  // An offset arc's centre is its source's, which may be a copy's itself.
  const shared = new Map<string, string>();
  for (const o of m.offsets ?? []) {
    o.sources.forEach((s, i) => {
      const src = curves.get(s.curve), out = curves.get(o.roles ? o.roles[i]!.output : o.outputs[i]!);
      if (src?.type === "arc" && out?.type === "arc") shared.set(out.center, src.center);
    });
  }
  const point = (id: string): number => {
    for (let n = 0, next = shared.get(id); next !== undefined && n <= shared.size; n++, next = shared.get(id)) id = next;
    const i = pointAt.get(id);
    if (i === undefined) throw new RangeError(`no point ${id}`);
    return i;
  };
  const curve = (id: string): number => {
    const i = curveAt.get(id);
    if (i === undefined) throw new RangeError(`no curve ${id}`);
    return i;
  };
  const points: Json[] = m.points.map((p) => ({ id: p.id, pos: p.pos, fixed: p.fixed }));
  const constraints: Json[] = [], helpers: Json[] = [];
  const { ignored } = offsetSolveTerms(m);
  const fixedAt = new Set<number>();
  for (const c of m.constraints) {
    if (c.driven || ignored.has(c.id)) continue;
    const k = c.kind;
    const push = (type: string, of: Json) => constraints.push({ id: c.id, type, ...of });
    switch (k.kind) {
      case "horizontal":
      case "vertical": push(k.kind, { l: curve(k.curve) }); break;
      case "horizontal_points":
      case "vertical_points":
      case "coincident": push(k.kind, { p: point(k.a), q: point(k.b) }); break;
      case "point_on_curve": push(k.kind, { p: point(k.point), c: curve(k.curve) }); break;
      case "midpoint": push(k.kind, { p: point(k.point), l: curve(k.curve) }); break;
      case "parallel":
      case "perpendicular":
      case "collinear":
      case "tangent":
      case "equal":
      case "concentric":
      case "smooth": push(k.kind, { a: curve(k.a), b: curve(k.b) }); break;
      case "symmetric": push(k.kind, { p: point(k.a), q: point(k.b), l: curve(k.curve) }); break;
      case "fix": {
        const p = point(k.point);
        if (!points[p]!["fixed"] && !fixedAt.has(p)) {
          fixedAt.add(p);
          points[p] = { ...points[p]!, pos: k.at };
          push("fix", { p });
        } else {
          points.push({ id: `#fix.${c.id}`, pos: k.at, fixed: true });
          push("coincident", { p, q: points.length - 1 });
        }
        break;
      }
      case "distance":
      case "distance_x":
      case "distance_y": push(k.kind, { p: point(k.a), q: point(k.b), value: k.value }); break;
      case "point_line_distance": push(k.kind, { p: point(k.point), l: curve(k.curve), value: k.value }); break;
      case "length":
      case "line_angle": push(k.kind, { l: curve(k.curve), value: k.value }); break;
      case "radius":
      case "diameter":
      case "arc_length": push(k.kind, { c: curve(k.curve), value: k.value }); break;
      case "angle": push(k.kind, { a: curve(k.a), b: curve(k.b), value: k.value, flip: k.flip ?? false }); break;
      case "line_circle_distance": push(k.kind, { l: curve(k.a), c: curve(k.b), value: k.value, inside: k.inside ?? false, far: k.far ?? false }); break;
      case "point_circle_distance": push(k.kind, { p: point(k.point), c: curve(k.curve), value: k.value, inside: k.inside ?? false, far: k.far ?? false, axis: k.axis ?? "aligned" }); break;
      case "circle_distance": push("circle_circle_distance", { a: curve(k.a), b: curve(k.b), value: k.value, circles: k.circles ?? "apart", axis: k.axis ?? "aligned" }); break;
      case "radius_gap": {
        const a = curves.get(k.a)!, b = curves.get(k.b)!;
        // Upstream reads a distance of zero between circles as one lying on the other.
        if (k.value === 0 && a.type !== "ellipse" && b.type !== "ellipse") {
          push("equal", { a: curve(k.a), b: curve(k.b) });
          break;
        }
        let second = curve(k.b);
        const about = m.constraints.some(({ kind: x, driven }) => !driven && x.kind === "concentric" && ((x.a === k.a && x.b === k.b) || (x.a === k.b && x.b === k.a)));
        // Of two equal circles neither is the inner one, and the solve finds no way: a helper starts as the outer one.
        const r = radiusOf(m, b), alike = r === radiusOf(m, a);
        if ("center" in a && "center" in b && (alike || (point(a.center) !== point(b.center) && !about))) {
          second = m.curves.length + helpers.length;
          helpers.push({ id: `${GAP}${c.id}`, construction: true, type: "circle", c: point(a.center), r: alike ? r + k.value : r });
          constraints.push({ id: `${GAP}${c.id}`, type: "equal", a: curve(k.b), b: second });
        }
        push("circle_circle_distance", { a: curve(k.a), b: second, value: k.value, circles: "nested" });
        break;
      }
      case "pattern_point": {
        const directions = [0, 1].map((i) => {
          const d = k.directions[i];
          return d ? [curve(d[0]), d[1]] : null;
        });
        push(k.kind, { p: point(k.p), q: point(k.q), center: k.center === null ? null : point(k.center), angle: k.angle, offset: k.offset, directions });
        break;
      }
      case "pattern_radius": push(k.kind, { a: curve(k.a), b: curve(k.b) }); break;
      case "offset_distance": break;
    }
  }
  const upstreamCurves: Json[] = m.curves.map((c) => {
    const own = { id: c.id, construction: c.construction, ...(c.link === undefined ? {} : { link: c.link }) };
    switch (c.type) {
      case "line": return { ...own, type: "line", a: point(c.start), b: point(c.end) };
      case "circle": return { ...own, type: "circle", c: point(c.center), r: c.r };
      case "arc": return { ...own, type: "arc", c: point(c.center), a: point(c.start), b: point(c.end), reversed: c.reversed };
      case "ellipse": return { ...own, type: "ellipse", c: point(c.center), m: point(c.major), r: c.r };
      case "spline": return { ...own, type: "spline", pts: c.points.map(point), control: c.control, degree: c.degree, periodic: c.periodic };
    }
  });
  const offsets: Json[] = (m.offsets ?? []).map((o, i) => ({
    sources: o.sources.map((s) => [s.curve, s.forward]),
    outputs: o.outputs,
    distance: o.distance,
    closed: o.closed,
    // A rounded convex outline's copy: NuoCAD keeps its roles itself; upstream only has to know that it is one.
    ...(o.roles ? { topology: { version: 1, id: `offset${i}`, roles: [] } } : {}),
  }));
  return { sketch: { points, curves: [...upstreamCurves, ...helpers], constraints, ...(offsets.length ? { offsets } : {}) }, point, curve };
}

interface Exports {
  readonly memory: WebAssembly.Memory;
  start(): void;
  room(len: number): number;
  call(at: number, len: number): number;
  answer(): number;
  panicked(): number;
  panicked_len(): number;
}

/** The module, with a fresh instance after every crash. */
export class SketchModule {
  private exports: Exports;
  /** Asked while a solve with `ask` runs; true ends it. */
  stop: () => boolean = () => false;
  /** How many instances a crash has ended. */
  crashes = 0;

  constructor(private readonly module: WebAssembly.Module) {
    this.exports = this.instance();
  }

  static load(file: string): SketchModule {
    return new SketchModule(new WebAssembly.Module(readFileSync(file)));
  }

  private instance(): Exports {
    const { exports } = new WebAssembly.Instance(this.module, { gate: { stop_requested: () => (this.stop() ? 1 : 0), now: () => performance.now() } });
    const e = exports as unknown as Exports;
    e.start();
    return e;
  }

  /** The instance's memory now, in bytes. */
  get bytes(): number {
    return this.exports.memory.buffer.byteLength;
  }

  request<T>(request: Json): T {
    const bytes = new TextEncoder().encode(JSON.stringify(request));
    const e = this.exports;
    try {
      const at = e.room(bytes.length);
      new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
      const len = e.call(at, bytes.length);
      return JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.answer(), len))) as T;
    } catch (thrown) {
      // `stop` threw through the running solve: nothing of the instance is to be trusted.
      if (!(thrown instanceof WebAssembly.RuntimeError)) {
        this.exports = this.instance();
        throw thrown;
      }
      const said = new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.panicked(), e.panicked_len()));
      this.crashes++;
      this.exports = this.instance();
      throw new Error(`the sketch solver crashed and was started again: ${said || thrown.message}`);
    }
  }
}

export class RustSolver implements SketchSolver {
  /** Solves that hold and drag nothing go through upstream's solve after an edit (`edit`; KS0_EDIT=0: its plain solve). It
   *  takes the dimensions' values before the edit, which SketchSolver does not hand over; those it is not given it measures
   *  on the geometry as it stands, which is the same for a sketch that was solved before the edit and whose links did not
   *  move. */
  constructor(readonly module: SketchModule, private readonly edit = process.env["KS0_EDIT"] !== "0") {}

  solve(model: SketchModel, options: SolveOptions = {}): SolveReport {
    prunePatterns(model);
    return model.offsets?.length ? solveFollowingSources(model, options, (m, o) => this.once(m, o)) : this.once(model, options);
  }

  /** The module's own answer for `model`, which is left as it is. */
  ask(up: Upstream, options: SolveOptions = {}, more: Json = {}): Answer {
    const hold = (options.hold ?? []).map(up.point), hold_radii = (options.holdRadii ?? []).map(up.curve);
    const { points = [], radii = [] } = options.toward ?? {};
    const answer =
      points.length || radii.length
        ? this.module.request<Answer>({ op: "toward", sketch: up.sketch, hold, hold_radii, points: points.map(([id, at]) => [up.point(id), at]), radii: radii.map(([id, r]) => [up.curve(id), r]), ...more })
        : this.module.request<Answer>({ op: "solve", sketch: up.sketch, hold, hold_radii, ...more });
    if (answer.error !== undefined) throw new Error(`the sketch solver did not read the sketch: ${answer.error}`);
    return answer;
  }

  private once(model: SketchModel, options: SolveOptions): SolveReport {
    const elsewhere = model.constraints.flatMap(({ id, kind: k, driven }) => (!driven && k.kind === "fix" && options.hold?.includes(k.point) && !(dist(pointById(model, k.point).pos, k.at) <= TOLERANCE_MM) ? [id] : []));
    if (elsewhere.length) return { status: "failed", dof: -1, redundant: [], conflicting: elsewhere, solver: SOLVER_NAME };
    const up = toUpstream(model);
    for (const id of options.holdRadii ?? []) {
      const c = model.curves[up.curve(id)]!;
      if (c.type === "arc") up.sketch.constraints.push({ id: `${HELD}${id}`, type: "radius", c: up.curve(id), value: dist(pointById(model, c.center).pos, pointById(model, c.start).pos) });
    }
    const held = options.hold?.length || options.holdRadii?.length || options.toward;
    const answer = this.ask(up, options, this.edit && !held ? { old: {} } : {});
    const failed = (reason?: string): SolveReport => {
      const known = new Set(model.constraints.map((c) => c.id)), own = (id: string) => (id.startsWith(GAP) ? id.slice(GAP.length) : id);
      return { status: "failed", dof: -1, redundant: [], conflicting: reason === COPY_OUT_OF_RANGE ? [] : [...new Set([...answer.failing, ...answer.folded].map(own))].filter((id) => known.has(id)), solver: SOLVER_NAME, ...(reason === undefined ? {} : { reason }) };
    };
    if (answer.oversized != null) return failed(`${answer.oversized} unknowns in one connected group are more than the sketch solver takes`);
    // `folded`: solved by turning part of the sketch over, which upstream's commands refuse.
    if (answer.status !== "solved" || answer.folded.length) return failed();
    const before = { points: model.points.map((p) => p.pos), radii: model.curves.map((c) => (c.type === "circle" || c.type === "ellipse" ? c.r : 0)) };
    write(model, up, answer);
    followPatternSeeds(model);
    const copies = new Set(model.constraints.flatMap((c) => (c.kind.kind === "pattern_point" ? [c.kind.q] : [])));
    if (copies.size && !model.points.every((p) => !copies.has(p.id) || p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM))) {
      model.points.forEach((p, i) => (p.pos = before.points[i]!));
      model.curves.forEach((c, i) => {
        if (c.type === "circle" || c.type === "ellipse") c.r = before.radii[i]!;
      });
      return failed(COPY_OUT_OF_RANGE);
    }
    refreshDriven(model);
    return { status: "ok", dof: answer.dof, redundant: answer.redundant.filter((id) => !id.startsWith(HELD) && !id.startsWith(GAP)), conflicting: [], solver: SOLVER_NAME };
  }

  determined(model: SketchModel): Determination {
    prunePatterns(model);
    const up = toUpstream(model);
    const answer = this.ask(up, {}, { analysis: "freedom" });
    const points = new Set(model.points.flatMap((p) => (p.fixed || answer.point_determined[up.point(p.id)] ? [p.id] : [])));
    const curves = new Set(model.curves.flatMap((c, i) => (answer.curve_determined[i] || (c.type !== "circle" && c.type !== "ellipse" && curvePoints(c).every((p) => points.has(p))) ? [c.id] : [])));
    return offsetDetermination(model, { points, curves });
  }

  /** The sketch a short step along its freedoms, solved back onto its constraints: PlanegcsSolver's own pose. */
  private nearby(model: SketchModel): SketchModel | null {
    const near = structuredClone(model);
    const step = NEARBY_STEP * model.points.reduce((m, p) => Math.max(m, Math.abs(p.pos[0]), Math.abs(p.pos[1])), 1);
    let k = 0;
    const w = () => (k++ % 2 ? -1 : 1) * (1 + 0.5 * ((k * 0.618033988749895) % 1));
    for (const p of near.points) if (!p.fixed) p.pos = [p.pos[0] + step * w(), p.pos[1] + step * w()];
    for (const c of near.curves) if (c.type === "circle" || c.type === "ellipse") c.r += step * w();
    return this.solve(near).status === "ok" ? near : null;
  }

  freedoms(model: SketchModel, determined?: Determination): Freedoms {
    prunePatterns(model);
    const up = toUpstream(model);
    const open = model.points.filter((p) => !p.fixed && !determined?.points.has(p.id));
    const round = model.curves.filter((c) => (c.type === "circle" || c.type === "ellipse") && !determined?.curves.has(c.id));
    const read = (sketch: Upstream["sketch"]) => {
      const free = this.module.request<{ error?: string; dof: number | null; points: [boolean, boolean][]; radii: boolean[] }>({ op: "freedoms", sketch, points: open.map((p) => up.point(p.id)), radii: round.map((c) => up.curve(c.id)) });
      if (free.error !== undefined) throw new Error(`the sketch solver did not read the sketch: ${free.error}`);
      return free;
    };
    const free = read(up.sketch), near = this.nearby(model);
    if (near) {
      // Free at either pose is free, as with PlaneGCS: at a turning point a freedom reads as held.
      const there = read(toUpstream(near).sketch);
      if (there.dof === free.dof) {
        free.points.forEach((f, i) => there.points[i]!.forEach((x, axis) => (f[axis as 0 | 1] ||= x)));
        free.radii.forEach((f, i) => (free.radii[i] = f || there.radii[i]!));
      }
    }
    const points = new Map<string, ("x" | "y")[]>();
    open.forEach((p, i) => {
      const [x, y] = free.points[i]!;
      if (x || y) points.set(p.id, [...(x ? ["x" as const] : []), ...(y ? ["y" as const] : [])]);
    });
    return { points, radii: new Set(round.flatMap((c, i) => (free.radii[i] ? [c.id] : []))) };
  }
}

/** The answer's positions and radii in `model`. */
export function write(model: SketchModel, up: Upstream, answer: Answer): void {
  // The module's JSON has null for what is no number, and arithmetic would read it as 0.
  const round = answer.radii.filter((_, i) => ["circle", "ellipse"].includes(model.curves[i]?.type ?? ""));
  if (![...answer.points.flat(), ...round].every((x) => Number.isFinite(x))) throw new Error("the sketch solver answered a position that is no number");
  model.points.forEach((p, i) => {
    // An offset arc's own centre is not in the solve: the offsets' refresh puts it on its source's.
    if (up.point(p.id) === i) p.pos = [...answer.points[i]!];
  });
  model.curves.forEach((c, i) => {
    if (c.type === "circle" || c.type === "ellipse") c.r = answer.radii[i]!;
  });
}

/** The built module's file: KS0_WASM, or the build with upstream's kernel (`plain`: without). */
export function moduleFile(build: Build = "solidcore"): string {
  return process.env["KS0_WASM"] ?? path.resolve(import.meta.dirname, "../../../kernel/gate-sketch/target", build, "wasm32-unknown-unknown/release/nuocad_gate_sketch.wasm");
}

/** The value of `--build` in `args`. */
export function buildOf(args: readonly string[]): Build {
  const build = args.includes("--build") ? args[args.indexOf("--build") + 1] : "solidcore";
  if (build !== "solidcore" && build !== "plain") throw new Error("--build is solidcore or plain");
  return build;
}
