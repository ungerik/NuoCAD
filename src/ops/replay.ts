// Replay: fold the log's effective path, then execute each step in order through the kernel and solver
// seams. Memoised on (stepId, resolved params, resolved binding refs, the step's own resolutions, input
// hashes of consumed steps); docs/design.md names the whole active resolution set, but a step's own
// resolutions suffice because its resolved refs and its producer's hash are already in the key. A step
// that fails lands as `failed` (the entry stays, downstream dependents are skipped, revision has already
// advanced); a binding that does not resolve is a `conflict` with a conflictKey the owner answers through
// a resolution entry.

import { closedLoop, emptySketch, rectangleTwoPoint, type Created, type SketchModel } from "../sketch/model.js";
import type { SketchSolver, SolveReport } from "../sketch/solver.js";
import { KernelFailure, MIN_LENGTH_MM, type Body, type Extent, type Frame, type GeometryKernel, type Measures, type Topology, type Vec2, type Vec3 } from "../kernel/types.js";
import { conflictKey, type EntityRef, type Folded, type FoldedStep } from "../log/document.js";
import { sha256 } from "./sha256.js";

export const NAMED_FRAMES: Record<string, Frame> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};

/** design.md: the memo is bounded (200 entries). Entries the current replay used are never evicted. */
const MEMO_LIMIT = 200;

export interface Conflict {
  readonly conflictKey: string;
  readonly ownerStep: string;
  readonly ref: EntityRef;
  readonly phrase: string;
  readonly reason: "orphan";
  /** Roles the referenced step exposes now, if it exists on the path. */
  readonly candidates: readonly string[];
}

export type StepStatus = "ok" | "failed" | "conflict" | "skipped" | "retracted";

export interface StepResult {
  readonly stepId: string;
  readonly command: string;
  readonly status: StepStatus;
  readonly error?: string;
  readonly conflict?: Conflict;
  readonly bodyName?: string;
  readonly topology?: Topology;
  /** Sketch steps: `curves` lists the sketch's curves on sketch.finish and the curves the op created on geometry ops;
   *  `report` only on sketch.finish (the step that solves); `created` on geometry ops. */
  readonly sketch?: { readonly report?: SolveReport; readonly curves: readonly string[]; readonly created?: Created };
  readonly memoHit: boolean;
}

export interface ReplayState {
  readonly steps: readonly StepResult[];
  readonly bodies: ReadonlyMap<string, { readonly body: Body; readonly step: string }>;
  readonly conflicts: readonly Conflict[];
  /** The sketch.create step whose sketch is open for editing (created on the path, not yet finished). */
  readonly openSketch: string | null;
  /** Every sketch on the path by its sketch.create step, with solved positions once finished; for display only. */
  readonly sketches: ReadonlyMap<string, Readonly<SketchState>>;
}

export interface SketchState {
  readonly stepId: string;
  readonly frame: Frame;
  model: SketchModel;
  /** sketch.finish ran on it: no more geometry goes in. */
  closed: boolean;
  /** Closed and solved: consumers may build from it. */
  finished: boolean;
}

interface Memo {
  result: StepResult;
  body?: Body;
  /** sketch.finish: the solved point positions, restored on a hit instead of solving again. */
  positions?: ReadonlyMap<string, Vec2>;
  /** The replay that last used the entry. */
  gen: number;
}

interface Ctx {
  sketches: Map<string, SketchState>;
  bodyOfStep: Map<string, { body: Body; name: string; topology: Topology; hash: string }>;
  stepHash: Map<string, string>;
  /** Steps on the effective path and not retracted (by an entry, or by a resolution as replay goes). */
  onPath: Set<string>;
  openSketch: SketchState | null;
  bodies: Map<string, { body: Body; step: string }>;
}

export class Replayer {
  /** Keyed by the full memo key (it includes the stepId), so both sides of an undo/redo stay cached. */
  private readonly memo = new Map<string, Memo>();
  private gen = 0;
  /** Bodies are immutable once built, so their measures are computed once. */
  private readonly measures = new WeakMap<Body, Measures>();

  constructor(
    private readonly kernel: GeometryKernel,
    private readonly solver: SketchSolver,
  ) {}

  replay(folded: Folded): ReplayState {
    this.gen++;
    const conflicts: Conflict[] = [];
    const ctx: Ctx = { sketches: new Map(), bodyOfStep: new Map(), stepHash: new Map(), onPath: onPathOf(folded), openSketch: null, bodies: new Map() };
    const results = new Map<string, StepResult>();
    const run = (step: FoldedStep) => {
      let r: { result: StepResult; openSketch?: SketchState | null };
      try {
        r = this.runStep(step, folded, ctx);
      } catch (e) {
        // A step never throws out of replay: it lands as failed.
        r = { result: { stepId: step.stepId, command: step.command, status: "failed", error: describe(e), memoHit: false } };
      }
      if (r.openSketch !== undefined) ctx.openSketch = r.openSketch;
      results.set(step.stepId, r.result);
      if (r.result.conflict) conflicts.push(r.result.conflict);
    };
    // Steps run in log order, except that a step whose declared producers (after resolutions) are on the
    // path and not built yet waits for them: a resolution may rebind a consumer to a producer appended
    // after it. A waiting step runs as soon as its producers have run, so it keeps its place among the
    // steps that build on the same body; what is left at the end (a cycle) runs as is.
    const waits = (step: FoldedStep) => this.producersOf(step, folded).some((p) => ctx.onPath.has(p) && !results.has(p));
    let waiting: FoldedStep[] = [];
    const drain = () => {
      for (let ready = waiting.filter((s) => !waits(s)); ready.length; ready = waiting.filter((s) => !waits(s))) {
        for (const s of ready) run(s);
        waiting = waiting.filter((s) => !results.has(s.stepId));
      }
    };
    for (const step of folded.steps) {
      if (folded.retracted.has(step.stepId)) {
        results.set(step.stepId, { stepId: step.stepId, command: step.command, status: "retracted", memoHit: false });
        continue;
      }
      if (waits(step)) waiting.push(step);
      else {
        run(step);
        drain();
      }
    }
    for (const step of waiting) run(step);
    this.evictStale();
    return { steps: folded.steps.map((s) => results.get(s.stepId)!), bodies: ctx.bodies, conflicts, openSketch: ctx.openSketch?.stepId ?? null, sketches: ctx.sketches };
  }

  /** The steps a step consumes, with resolutions applied: the entity set it declares (design.md, Replay). */
  private producersOf(step: FoldedStep, folded: Folded): string[] {
    const p = step.params;
    switch (step.command) {
      case "sketch.rectangle.two_point":
      case "sketch.finish":
        return typeof p["sketch"] === "string" ? [p["sketch"]] : [];
      case "solid.extrude": {
        // The sketch and its last finish on the path: a sketch finished again after its finish was retracted
        // must close before the extrude reads it.
        if (typeof p["sketch"] !== "string") return [];
        const finish = folded.steps.filter((s) => s.command === "sketch.finish" && s.params["sketch"] === p["sketch"] && !folded.retracted.has(s.stepId)).at(-1);
        return finish ? [p["sketch"], finish.stepId] : [p["sketch"]];
      }
      case "solid.fillet":
        return (parseFilletEdges(p["edges"])?.refs ?? []).map((ref) => {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          return res && "rebind" in res ? res.rebind.step : ref.step;
        });
      default:
        return [];
    }
  }

  private runStep(step: FoldedStep, folded: Folded, ctx: Ctx): { result: StepResult; openSketch?: SketchState | null } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    /** A sketch op whose sketch is missing: skipped when the sketch.create is on the path but did not build. */
    const noSketch = (): { result: StepResult } => {
      const id = String(p["sketch"]);
      return ctx.onPath.has(id)
        ? { result: { ...base, status: "skipped", error: `sketch ${id} did not build`, memoHit: false } }
        : { result: { ...base, status: "failed", error: `sketch ${id} is not on the path`, memoHit: false } };
    };
    switch (step.command) {
      case "sketch.create": {
        const frame = resolveFrame(p["plane"]);
        if (!frame) return { result: { ...base, status: "failed", error: `unknown plane ${JSON.stringify(p["plane"])}`, memoHit: false } };
        const s: SketchState = { stepId: step.stepId, frame, model: emptySketch(), closed: false, finished: false };
        ctx.sketches.set(step.stepId, s);
        ctx.stepHash.set(step.stepId, hash([step.stepId, p]));
        return { result: { ...base, status: "ok", memoHit: false }, openSketch: s };
      }
      case "sketch.rectangle.two_point": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        if (target.closed) return { result: { ...base, status: "failed", error: `sketch ${target.stepId} is already finished`, memoHit: false } };
        const p0 = asVec2(p["p0"]), p1 = asVec2(p["p1"]);
        if (!p0 || !p1) return { result: { ...base, status: "failed", error: "p0 and p1 must be [x, y]", memoHit: false } };
        let created: Created;
        try {
          created = rectangleTwoPoint(target.model, p0, p1);
        } catch (e) {
          return { result: { ...base, status: "failed", error: String((e as Error).message), memoHit: false } };
        }
        ctx.stepHash.set(step.stepId, hash([step.stepId, p, ctx.stepHash.get(target.stepId)]));
        return { result: { ...base, status: "ok", sketch: { curves: created.curves, created }, memoHit: false } };
      }
      case "sketch.finish": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        const key = hash([step.stepId, serialiseSketch(target.model)]);
        const hit = this.memoGet(step.stepId, key);
        // The model is rebuilt from its ops on every replay: a hit restores the solved positions, a miss solves.
        let report: SolveReport;
        let thrown: string | undefined;
        if (hit?.result.sketch?.report && hit.positions) {
          report = hit.result.sketch.report;
          for (const pt of target.model.points) {
            const pos = hit.positions.get(pt.id);
            if (pos) pt.pos = [pos[0], pos[1]];
          }
        } else {
          try {
            report = this.solver.solve(target.model);
          } catch (e) {
            // A solver abort is a failed solve: the sketch closes like any finish, and nothing is cached.
            thrown = describe(e);
            report = { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "error" };
          }
        }
        // A sketch that does not solve is closed but not finished: its consumers are skipped.
        target.closed = true;
        target.finished = report.status === "ok";
        // The sketch's input hash is its solved content on its plane: consumers (extrude) key their memo on it.
        const contentHash = hash([key, serialiseSketch(target.model), target.frame]);
        ctx.stepHash.set(step.stepId, contentHash);
        ctx.stepHash.set(target.stepId, contentHash);
        const error = thrown ? `the solver aborted: ${thrown}` : `sketch does not solve: conflicting ${report.conflicting.join(",") || "none"}`;
        const result: StepResult = {
          ...base,
          status: report.status === "ok" ? "ok" : "failed",
          ...(report.status === "ok" ? {} : { error }),
          sketch: { report, curves: target.model.curves.map((c) => c.id) },
          memoHit: Boolean(hit),
        };
        if (!hit && !thrown) this.memoSet(step.stepId, key, { result: { ...result, memoHit: false }, positions: new Map(target.model.points.map((pt) => [pt.id, pt.pos])), gen: this.gen });
        return ctx.openSketch === target ? { result, openSketch: null } : { result };
      }
      case "solid.extrude": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return noSketch();
        if (!target.finished) return { result: { ...base, status: "skipped", error: "sketch is not finished or did not solve", memoHit: false } };
        const extent = asExtent(p);
        if (!extent) return { result: { ...base, status: "failed", error: "distance must be a positive finite number and extent/direction a known value", memoHit: false } };
        // Names are minted when the op is appended and amends are validated, so the fallback only serves a log
        // written by hand.
        const name = typeof p["name"] === "string" ? p["name"] : `Body${ctx.bodyOfStep.size + 1}`;
        const holder = ctx.bodies.get(name);
        if (holder) return { result: { ...base, status: "failed", error: `body name ${name} is already used by step ${holder.step}`, memoHit: false } };
        const key = hash([step.stepId, extent, ctx.stepHash.get(target.stepId) ?? ""]);
        return this.buildBody(step, ctx, key, name, () => {
          const loop = closedLoop(target.model);
          return this.kernel.extrude({ points: loop.points, curveIds: loop.curveIds }, target.frame, extent);
        });
      }
      case "solid.fillet": {
        const radius = p["radius"];
        if (!(typeof radius === "number" && Number.isFinite(radius) && radius >= MIN_LENGTH_MM)) return { result: { ...base, status: "failed", error: `radius must be a finite number of at least ${MIN_LENGTH_MM} mm`, memoHit: false } };
        const parsed = parseFilletEdges(p["edges"]);
        if (!parsed) return { result: { ...base, status: "failed", error: "edges must be a list of {step, role|index} references or {all: <step>}", memoHit: false } };
        const { refs, all } = parsed;
        const conflictOf = (ref: EntityRef, candidates: readonly string[], error: string): { result: StepResult } => ({
          result: { ...base, status: "conflict", conflict: { conflictKey: conflictKey(step.stepId, ref), ownerStep: step.stepId, ref: { ...ref }, phrase: step.intent, reason: "orphan", candidates }, error, memoHit: false },
        });
        // Resolutions first: a retract drops the fillet (its consumers then see it off the path), a rebind
        // replaces the reference it answers.
        const effective: EntityRef[] = [];
        for (const ref of refs) {
          const resolution = folded.resolutions.get(conflictKey(step.stepId, ref));
          if (resolution && "retract" in resolution) {
            ctx.onPath.delete(step.stepId);
            return { result: { ...base, status: "retracted", memoHit: false } };
          }
          effective.push(resolution && "rebind" in resolution ? (all ? { step: resolution.rebind.step } : resolution.rebind) : ref);
        }
        // A producer that left the path orphans its reference; one on the path that did not build skips the fillet.
        for (let i = 0; i < refs.length; i++) {
          const eff = effective[i]!;
          if (!ctx.onPath.has(eff.step)) return conflictOf(refs[i]!, [], `${all ? "body" : `edge ${eff.role ?? eff.index}`} of step ${eff.step} is not on the path`);
        }
        const stepIds = [...new Set(effective.map((r) => r.step))];
        for (const id of stepIds) {
          if (!ctx.bodyOfStep.has(id)) return { result: { ...base, status: "skipped", error: `producer step ${id} did not build`, memoHit: false } };
        }
        if (stepIds.length !== 1) return { result: { ...base, status: "failed", error: `all edges must belong to one body; the references (after resolutions) name steps ${stepIds.join(", ")}`, memoHit: false } };
        const producer = ctx.bodyOfStep.get(stepIds[0]!)!;
        const mids: Vec3[] = [];
        if (!all) {
          for (let i = 0; i < refs.length; i++) {
            const eff = effective[i]!;
            const edge = producer.topology.edges.find((e) => (eff.role !== undefined ? e.role === eff.role : e.index === eff.index));
            if (!edge) return conflictOf(refs[i]!, producer.topology.edges.map((e) => e.role), `edge ${eff.role ?? eff.index} does not exist on step ${eff.step}`);
            // Each edge once: the API refuses a repeat, and a hand-written log must not make OCCT scan it again.
            if (!mids.some((m) => m === edge.midpoint)) mids.push(edge.midpoint);
          }
        }
        // The fillet applies to the body as it is now (after earlier fillets on it), located by the producer's roles.
        const current = ctx.bodies.get(producer.name) ?? { body: producer.body, step: stepIds[0]! };
        const ownResolutions = refs.map((r) => folded.resolutions.get(conflictKey(step.stepId, r)) ?? null);
        const key = hash([step.stepId, radius, all ? "all" : mids, ctx.stepHash.get(current.step) ?? producer.hash, ownResolutions]);
        return this.buildBody(step, ctx, key, producer.name, () => {
          const body = this.kernel.fillet(current.body, all ? "all" : mids, radius);
          return { body, topology: this.kernel.topology(body) };
        });
      }
      default:
        return { result: { ...base, status: "failed", error: `no evaluator for ${step.command}`, memoHit: false } };
    }
  }

  /** A step that produces a body: memo hit, or build through the kernel; either way the body becomes `name`'s current shape. */
  private buildBody(step: FoldedStep, ctx: Ctx, key: string, name: string, build: () => { body: Body; topology: Topology }): { result: StepResult } {
    const settle = (body: Body, topology: Topology) => {
      ctx.bodyOfStep.set(step.stepId, { body, name, topology, hash: key });
      ctx.bodies.set(name, { body, step: step.stepId });
      ctx.stepHash.set(step.stepId, key);
    };
    const hit = this.memoGet(step.stepId, key);
    if (hit?.body && hit.result.topology) {
      settle(hit.body, hit.result.topology);
      return { result: { ...hit.result, bodyName: name, memoHit: true } };
    }
    // A build that failed fails again on the same inputs: it is cached too, so a failing step (a kernel trap
    // among them) does not run again on every later replay.
    if (hit?.result.status === "failed") return { result: { ...hit.result, memoHit: true } };
    try {
      const { body, topology } = build();
      // Measured as part of the build, so reads never call the kernel: a body the kernel cannot measure is a
      // failed (and cached) build like any other, and the body before it stays.
      this.measure(body);
      settle(body, topology);
      const result: StepResult = { stepId: step.stepId, command: step.command, status: "ok", bodyName: name, topology, memoHit: false };
      this.memoSet(step.stepId, key, { result, body, gen: this.gen });
      return { result };
    } catch (e) {
      const result: StepResult = { stepId: step.stepId, command: step.command, status: "failed", error: describe(e), memoHit: false };
      this.memoSet(step.stepId, key, { result, gen: this.gen });
      return { result };
    }
  }

  measure(body: Body): Measures {
    let m = this.measures.get(body);
    if (!m) {
      m = this.kernel.measure(body);
      this.measures.set(body, m);
    }
    return m;
  }

  /** Entries are keyed by step and key together, so two steps with equal inputs never share an entry. */
  private memoGet(stepId: string, key: string): Memo | undefined {
    const k = `${stepId}\u0000${key}`;
    const m = this.memo.get(k);
    if (m) {
      m.gen = this.gen;
      this.memo.delete(k);
      this.memo.set(k, m); // the young end: eviction walks from the old end
    }
    return m;
  }

  private memoSet(stepId: string, key: string, m: Memo): void {
    const k = `${stepId}\u0000${key}`;
    this.memo.delete(k);
    this.memo.set(k, m);
  }

  /** Past MEMO_LIMIT, drop the oldest entries the last replay did not use; a long path keeps all it needs. */
  private evictStale(): void {
    if (this.memo.size <= MEMO_LIMIT) return;
    for (const [key, m] of this.memo) {
      if (this.memo.size <= MEMO_LIMIT) break;
      if (m.gen < this.gen) this.memo.delete(key);
    }
  }

  /** For tests and diagnostics: how many entries the memo holds. */
  memoSize(): number {
    return this.memo.size;
  }
}

/** The steps on the effective path that are not retracted by an entry. */
export function onPathOf(folded: Folded): Set<string> {
  return new Set(folded.steps.filter((s) => !folded.retracted.has(s.stepId)).map((s) => s.stepId));
}

/** An edge reference: exactly `{step, role}` or `{step, index}` (a non-negative integer); any other key is refused. */
export function isEdgeRef(r: unknown): r is EntityRef {
  if (r === null || typeof r !== "object" || Array.isArray(r)) return false;
  const o = r as Record<string, unknown>;
  if (typeof o["step"] !== "string" || Object.keys(o).some((k) => k !== "step" && k !== "role" && k !== "index")) return false;
  if (o["role"] !== undefined) return typeof o["role"] === "string" && o["index"] === undefined;
  return Number.isInteger(o["index"]) && (o["index"] as number) >= 0;
}

/** Fillet edges: a non-empty list of edge references, or `{all: <step>}` (one reference naming the body's step); null otherwise. */
export function parseFilletEdges(edges: unknown): { refs: EntityRef[]; all: boolean } | null {
  if (Array.isArray(edges)) return edges.length > 0 && edges.every(isEdgeRef) ? { refs: edges as EntityRef[], all: false } : null;
  if (edges !== null && typeof edges === "object" && Object.keys(edges).length === 1 && typeof (edges as { all?: unknown }).all === "string") return { refs: [{ step: (edges as { all: string }).all }], all: true };
  return null;
}

/** A named plane, or `{origin?, x_dir, y_dir}` with non-zero perpendicular axes (normalised here); null otherwise. */
export function resolveFrame(plane: unknown): Frame | null {
  if (typeof plane === "string") return Object.hasOwn(NAMED_FRAMES, plane) ? NAMED_FRAMES[plane]! : null;
  if (typeof plane === "object" && plane !== null) {
    const o = plane as Record<string, unknown>;
    const origin = o["origin"] === undefined ? ([0, 0, 0] as Vec3) : asVec3(o["origin"]);
    const x = asVec3(o["x_dir"]), y = asVec3(o["y_dir"]);
    if (!origin || !x || !y) return null;
    const lx = Math.hypot(...x), ly = Math.hypot(...y);
    // An axis whose length overflows would normalise to zero and slip past the checks below.
    if (!(lx > 1e-9) || !(ly > 1e-9) || !Number.isFinite(lx) || !Number.isFinite(ly)) return null;
    const xDir: Vec3 = [x[0] / lx, x[1] / lx, x[2] / lx], yDir: Vec3 = [y[0] / ly, y[1] / ly, y[2] / ly];
    // Parallel axes are the extreme case of non-perpendicular ones.
    if (Math.abs(xDir[0] * yDir[0] + xDir[1] * yDir[1] + xDir[2] * yDir[2]) > 1e-6) return null;
    const normal: Vec3 = [xDir[1] * yDir[2] - xDir[2] * yDir[1], xDir[2] * yDir[0] - xDir[0] * yDir[2], xDir[0] * yDir[1] - xDir[1] * yDir[0]];
    return { origin, xDir, yDir, normal };
  }
  return null;
}

function asExtent(p: Record<string, unknown>): Extent | null {
  const d = p["distance"], ext = p["extent"], dir = p["direction"];
  if (!(typeof d === "number" && Number.isFinite(d) && d >= MIN_LENGTH_MM)) return null;
  if (ext !== undefined && ext !== "distance" && ext !== "symmetric") return null;
  if (dir !== undefined && dir !== "positive" && dir !== "negative") return null;
  if (ext === "symmetric") return { type: "symmetric", distance: d };
  return { type: "distance", distance: d, direction: dir === "negative" ? "negative" : "positive" };
}

function asVec2(v: unknown): Vec2 | null {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1]] : null;
}
function asVec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null;
}

function serialiseSketch(m: SketchModel): unknown {
  return { points: m.points, curves: m.curves, constraints: m.constraints };
}

function describe(e: unknown): string {
  if (e instanceof KernelFailure) return `${e.operation}: ${e.detail} (${e.inputSummary})`;
  return e instanceof Error ? e.message : String(e);
}

/** Canonical JSON: object keys sorted at every level; numbers rounded to 1e-9 when `round` (memo keys), exact otherwise. */
export function canonical(value: unknown, round = false): string {
  return JSON.stringify(value, (_k, v) => {
    if (typeof v === "number" && round) return Number(v.toFixed(9));
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return v;
  });
}

/** Content hash for memo keys: SHA-256 over canonical JSON with rounded numbers. A memo hit returns a stored body
 *  as the step's geometry, so the key must not collide: a 32-bit hash let an amend find a colliding value in under a
 *  second and get the previous body back with status ok (/ship adversarial review, 2026-10-19). */
export function hash(value: unknown): string {
  return sha256(canonical(value, true));
}
