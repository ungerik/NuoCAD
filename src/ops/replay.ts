// Replay: fold the log's effective path, then execute each step in order through the kernel and solver
// seams. Memoised per step on (stepId, resolved params, resolved binding refs, active resolution set,
// input hashes of consumed steps) as docs/design.md specifies. A step that fails lands as `failed`
// (the entry stays, downstream dependents are skipped, revision has already advanced); a binding that
// does not resolve is a `conflict` with a conflictKey the owner answers through a resolution entry.

import { closedLoop, cloneSketch, emptySketch, rectangleTwoPoint, type Created, type SketchModel } from "../sketch/model.js";
import type { SketchSolver, SolveReport } from "../sketch/solver.js";
import { KernelFailure, type Body, type Extent, type Frame, type GeometryKernel, type Measures, type Topology, type Vec2, type Vec3 } from "../kernel/types.js";
import { conflictKey, type EntityRef, type Folded, type FoldedStep, type ResolutionChoice } from "../log/document.js";

export const NAMED_FRAMES: Record<string, Frame> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};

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
  readonly sketch?: { readonly report: SolveReport; readonly curves: readonly string[] };
  readonly memoHit: boolean;
}

export interface ReplayState {
  readonly steps: readonly StepResult[];
  readonly bodies: ReadonlyMap<string, { readonly body: Body; readonly step: string }>;
  readonly conflicts: readonly Conflict[];
}

interface SketchState {
  readonly stepId: string;
  readonly frame: Frame;
  readonly name: string;
  model: SketchModel;
  finished: boolean;
}

interface Memo {
  key: string;
  result: StepResult;
  body?: Body;
  bodyName?: string;
}

export class Replayer {
  private readonly memo = new Map<string, Memo>();

  constructor(
    private readonly kernel: GeometryKernel,
    private readonly solver: SketchSolver,
  ) {}

  replay(folded: Folded): ReplayState {
    const steps: StepResult[] = [];
    const bodies = new Map<string, { body: Body; step: string }>();
    const bodyOfStep = new Map<string, { body: Body; name: string; topology: Topology; hash: string }>();
    const sketches = new Map<string, SketchState>();
    const stepHash = new Map<string, string>();
    const conflicts: Conflict[] = [];
    const activeResolutions = JSON.stringify([...folded.resolutions.entries()].sort());
    let openSketch: SketchState | null = null;

    // Steps run in log order, except that a step whose declared producers (after resolutions) sit
    // later on the path is deferred until they have run: a resolution may rebind a consumer to a
    // producer appended after it, and the dependency graph is the input-hash chain, not the log order.
    const onPath = new Set(folded.steps.filter((s) => !folded.retracted.has(s.stepId)).map((s) => s.stepId));
    const built = new Set<string>();
    const results = new Map<string, StepResult>();
    const run = (step: FoldedStep) => {
      const r = this.runStep(step, folded, { sketches, bodyOfStep, stepHash, activeResolutions, openSketch, bodies });
      if (r.openSketch !== undefined) openSketch = r.openSketch;
      results.set(step.stepId, r.result);
      built.add(step.stepId);
      if (r.result.conflict) conflicts.push(r.result.conflict);
    };
    const deferred: FoldedStep[] = [];
    for (const step of folded.steps) {
      if (folded.retracted.has(step.stepId)) {
        results.set(step.stepId, { stepId: step.stepId, command: step.command, status: "retracted", memoHit: false });
        continue;
      }
      const producers = this.producersOf(step, folded);
      if (producers.some((p) => onPath.has(p) && !built.has(p))) {
        deferred.push(step);
        continue;
      }
      run(step);
    }
    for (const step of deferred) run(step);
    for (const step of folded.steps) steps.push(results.get(step.stepId)!);
    return { steps, bodies, conflicts };
  }

  /** The steps a step consumes, with resolutions applied: the entity set it declares (design.md, Replay). */
  private producersOf(step: FoldedStep, folded: Folded): string[] {
    const p = step.params;
    switch (step.command) {
      case "sketch.rectangle.two_point":
      case "sketch.finish":
      case "solid.extrude":
        return typeof p["sketch"] === "string" ? [p["sketch"]] : [];
      case "solid.fillet": {
        const edges = p["edges"];
        const refs: EntityRef[] = Array.isArray(edges)
          ? (edges as EntityRef[])
          : typeof edges === "object" && edges !== null && "all" in edges
            ? [{ step: String((edges as { all: unknown }).all) }]
            : [];
        return refs.map((ref) => {
          const res = folded.resolutions.get(conflictKey(step.stepId, ref));
          return res && "rebind" in res ? res.rebind.step : ref.step;
        });
      }
      default:
        return [];
    }
  }

  private runStep(
    step: FoldedStep,
    folded: Folded,
    ctx: {
      sketches: Map<string, SketchState>;
      bodyOfStep: Map<string, { body: Body; name: string; topology: Topology; hash: string }>;
      stepHash: Map<string, string>;
      activeResolutions: string;
      openSketch: SketchState | null;
      bodies: Map<string, { body: Body; step: string }>;
    },
  ): { result: StepResult; openSketch?: SketchState | null } {
    const p = step.params;
    const base = { stepId: step.stepId, command: step.command };
    switch (step.command) {
      case "sketch.create": {
        const frame = resolveFrame(p["plane"]);
        if (!frame) return { result: { ...base, status: "failed", error: `unknown plane ${JSON.stringify(p["plane"])}`, memoHit: false } };
        const name = typeof p["name"] === "string" ? p["name"] : `Sketch${ctx.sketches.size + 1}`;
        const s: SketchState = { stepId: step.stepId, frame, name, model: emptySketch(), finished: false };
        ctx.sketches.set(step.stepId, s);
        ctx.stepHash.set(step.stepId, hash([step.stepId, p]));
        return { result: { ...base, status: "ok", memoHit: false }, openSketch: s };
      }
      case "sketch.rectangle.two_point": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return { result: { ...base, status: "failed", error: `sketch ${String(p["sketch"])} is not on the path`, memoHit: false } };
        const p0 = asVec2(p["p0"]), p1 = asVec2(p["p1"]);
        if (!p0 || !p1) return { result: { ...base, status: "failed", error: "p0 and p1 must be [x, y]", memoHit: false } };
        let created: Created;
        try {
          created = rectangleTwoPoint(target.model, p0, p1);
        } catch (e) {
          return { result: { ...base, status: "failed", error: String((e as Error).message), memoHit: false } };
        }
        ctx.stepHash.set(step.stepId, hash([step.stepId, p, ctx.stepHash.get(target.stepId)]));
        return { result: { ...base, status: "ok", sketch: { report: { status: "ok", dof: -1, redundant: [], conflicting: [], solver: "none" }, curves: created.curves }, memoHit: false } };
      }
      case "sketch.finish": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return { result: { ...base, status: "failed", error: `sketch ${String(p["sketch"])} is not on the path`, memoHit: false } };
        const key = hash([step.stepId, serialiseSketch(target.model)]);
        const hit = this.memo.get(step.stepId);
        let report: SolveReport;
        if (hit && hit.key === key && hit.result.sketch) {
          report = hit.result.sketch.report;
          // positions were solved in place last time; the model is rebuilt from ops each replay, so re-solve cheaply
          report = this.solver.solve(target.model);
        } else {
          report = this.solver.solve(target.model);
        }
        target.finished = true;
        // The sketch's input hash is its solved content: consumers (extrude) key their memo on it.
        const contentHash = hash([key, serialiseSketch(target.model)]);
        ctx.stepHash.set(step.stepId, contentHash);
        ctx.stepHash.set(target.stepId, contentHash);
        const result: StepResult = {
          ...base,
          status: report.status === "ok" ? "ok" : "failed",
          ...(report.status === "ok" ? {} : { error: `sketch does not solve: conflicting ${report.conflicting.join(",") || "none"}` }),
          sketch: { report, curves: target.model.curves.map((c) => c.id) },
          memoHit: Boolean(hit && hit.key === key),
        };
        this.memo.set(step.stepId, { key, result });
        return { result, openSketch: null };
      }
      case "solid.extrude": {
        const target = ctx.sketches.get(String(p["sketch"]));
        if (!target) return { result: { ...base, status: "failed", error: `sketch ${String(p["sketch"])} is not on the path`, memoHit: false } };
        if (!target.finished) return { result: { ...base, status: "skipped", error: "sketch is not finished or did not solve", memoHit: false } };
        const extent = asExtent(p);
        if (!extent) return { result: { ...base, status: "failed", error: "distance must be a positive number", memoHit: false } };
        const inputHash = ctx.stepHash.get(target.stepId) ?? "";
        const key = hash([step.stepId, extent, inputHash]);
        const name = typeof p["name"] === "string" ? p["name"] : `Body${ctx.bodyOfStep.size + 1}`;
        const hit = this.memo.get(step.stepId);
        if (hit && hit.key === key && hit.body && hit.result.topology) {
          ctx.bodyOfStep.set(step.stepId, { body: hit.body, name, topology: hit.result.topology, hash: key });
          ctx.bodies.set(name, { body: hit.body, step: step.stepId });
          ctx.stepHash.set(step.stepId, key);
          return { result: { ...hit.result, bodyName: name, memoHit: true } };
        }
        try {
          const loop = closedLoop(target.model);
          const { body, topology } = this.kernel.extrude({ points: loop.points, curveIds: loop.curveIds }, target.frame, extent);
          ctx.bodyOfStep.set(step.stepId, { body, name, topology, hash: key });
          ctx.bodies.set(name, { body, step: step.stepId });
          ctx.stepHash.set(step.stepId, key);
          const result: StepResult = { ...base, status: "ok", bodyName: name, topology, memoHit: false };
          this.memo.set(step.stepId, { key, result, body, bodyName: name });
          return { result };
        } catch (e) {
          return { result: { ...base, status: "failed", error: describe(e), memoHit: false } };
        }
      }
      case "solid.fillet": {
        const radius = Number(p["radius"]);
        const edgesParam = p["edges"];
        // Resolve bindings: every ref must point at one step's exposed edge roles.
        let refs: EntityRef[];
        let all = false;
        if (edgesParam === "all" || (typeof edgesParam === "object" && edgesParam !== null && "all" in (edgesParam as object))) {
          all = true;
          const bodyStep = typeof edgesParam === "object" ? String((edgesParam as { all: unknown }).all) : "";
          refs = [{ step: bodyStep }];
        } else if (Array.isArray(edgesParam)) {
          refs = edgesParam as EntityRef[];
        } else {
          return { result: { ...base, status: "failed", error: "edges must be a list of references or {all: <step>}", memoHit: false } };
        }
        const stepIds = [...new Set(refs.map((r) => r.step))];
        if (stepIds.length !== 1) return { result: { ...base, status: "failed", error: "all edges must belong to one body", memoHit: false } };
        let producer = ctx.bodyOfStep.get(stepIds[0]!);
        const mids: Vec3[] = [];
        if (!all) {
          for (const ref of refs) {
            const key = conflictKey(step.stepId, ref);
            const resolution = folded.resolutions.get(key);
            let effective = ref;
            if (resolution && "retract" in resolution) {
              return { result: { ...base, status: "retracted", memoHit: false } };
            }
            if (resolution && "rebind" in resolution) effective = resolution.rebind;
            const prod = ctx.bodyOfStep.get(effective.step);
            const edge = prod?.topology.edges.find((e) => (effective.role !== undefined ? e.role === effective.role : e.index === effective.index));
            if (!prod || !edge) {
              const conflictInfo: Conflict = {
                conflictKey: key,
                ownerStep: step.stepId,
                ref,
                phrase: step.intent,
                reason: "orphan",
                candidates: prod ? prod.topology.edges.map((e) => e.role) : [],
              };
              return { result: { ...base, status: "conflict", conflict: conflictInfo, error: `edge ${effective.role ?? effective.index} of step ${effective.step} is not on the path`, memoHit: false } };
            }
            producer = prod;
            mids.push(edge.midpoint);
          }
        } else if (!producer) {
          return { result: { ...base, status: "conflict", conflict: { conflictKey: conflictKey(step.stepId, refs[0]!), ownerStep: step.stepId, ref: refs[0]!, phrase: step.intent, reason: "orphan", candidates: [] }, error: `body of step ${stepIds[0]} is not on the path`, memoHit: false } };
        }
        if (!producer) return { result: { ...base, status: "skipped", error: "producer did not build", memoHit: false } };
        const key = hash([step.stepId, radius, all ? "all" : mids, producer.hash, ctx.activeResolutions]);
        const hit = this.memo.get(step.stepId);
        if (hit && hit.key === key && hit.body) {
          ctx.bodyOfStep.set(step.stepId, { body: hit.body, name: producer.name, topology: this.kernel.topology(hit.body), hash: key });
          ctx.bodies.set(producer.name, { body: hit.body, step: step.stepId });
          ctx.stepHash.set(step.stepId, key);
          return { result: { ...hit.result, memoHit: true } };
        }
        try {
          const body = this.kernel.fillet(producer.body, all ? "all" : mids, radius);
          const topology = this.kernel.topology(body);
          ctx.bodyOfStep.set(step.stepId, { body, name: producer.name, topology, hash: key });
          ctx.bodies.set(producer.name, { body, step: step.stepId });
          ctx.stepHash.set(step.stepId, key);
          const result: StepResult = { ...base, status: "ok", bodyName: producer.name, topology, memoHit: false };
          this.memo.set(step.stepId, { key, result, body });
          return { result };
        } catch (e) {
          return { result: { ...base, status: "failed", error: describe(e), memoHit: false } };
        }
      }
      default:
        return { result: { ...base, status: "failed", error: `no evaluator for ${step.command}`, memoHit: false } };
    }
  }

  measure(body: Body): Measures {
    return this.kernel.measure(body);
  }
}

export function resolveFrame(plane: unknown): Frame | null {
  if (typeof plane === "string") return NAMED_FRAMES[plane] ?? null;
  if (typeof plane === "object" && plane !== null) {
    const o = plane as Record<string, unknown>;
    const origin = asVec3(o["origin"]) ?? [0, 0, 0], xDir = asVec3(o["x_dir"]), yDir = asVec3(o["y_dir"]);
    if (!xDir || !yDir) return null;
    const normal: Vec3 = [xDir[1] * yDir[2] - xDir[2] * yDir[1], xDir[2] * yDir[0] - xDir[0] * yDir[2], xDir[0] * yDir[1] - xDir[1] * yDir[0]];
    return { origin, xDir, yDir, normal };
  }
  return null;
}

function asExtent(p: Record<string, unknown>): Extent | null {
  const d = Number(p["distance"]);
  if (!(d > 0)) return null;
  const ext = p["extent"];
  if (ext === "symmetric") return { type: "symmetric", distance: d };
  const direction = p["direction"] === "negative" ? "negative" : "positive";
  return { type: "distance", distance: d, direction };
}

function asVec2(v: unknown): Vec2 | null {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1]] : null;
}
function asVec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null;
}

function serialiseSketch(m: SketchModel): unknown {
  const c = cloneSketch(m);
  return { points: c.points, curves: c.curves, constraints: c.constraints };
}

function describe(e: unknown): string {
  if (e instanceof KernelFailure) return `${e.operation}: ${e.detail} (${e.inputSummary})`;
  return e instanceof Error ? e.message : String(e);
}

/** Stable content hash (FNV-1a over canonical JSON); a real implementation uses SHA-256. */
export function hash(value: unknown): string {
  const s = JSON.stringify(value, (_k, v) => (typeof v === "number" ? Number(v.toFixed(9)) : v));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0") + s.length.toString(16);
}
