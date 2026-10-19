// CadOps for the pilot slice: sketch.create → sketch.rectangle.two_point → sketch.finish → solid.extrude
// → solid.fillet → inspect.measure, plus the log-level verbs every mutation needs (amend, retract,
// resolve, undo, redo, get_state, get_operation) and the generic execute(id, params). Every mutation
// takes `intent`, `expected_revision` (required) and `operationId` (idempotency key).
//
// Method names are the upstream id with the part after the namespace camel-cased
// (`sketch.rectangle.two_point` → ops.sketch.rectangleTwoPoint). Results and errors are values.

import { DocumentLog, mintStepId, type Entry, type EntityRef, type LogEntry, type ResolutionChoice } from "../log/document.js";
import type { GeometryKernel, Measures, Topology } from "../kernel/types.js";
import type { SketchSolver, SolveReport } from "../sketch/solver.js";
import { Replayer, resolveFrame, type Conflict, type ReplayState, type StepResult } from "./replay.js";
import { badParams, conflict, disabled, evaluationFailed, fail, ok, unknownCommand, unresolvedReference, type ErrorBase, type Result } from "./errors.js";

export interface Meta {
  readonly intent: string;
  readonly expected_revision: number;
  readonly operationId: string;
}

export interface OpResult {
  readonly revision: number;
  readonly head: number;
  readonly feature: string;
  readonly name?: string;
  readonly created_bodies: readonly string[];
  readonly changed_bodies: readonly string[];
  readonly removed_bodies: readonly string[];
  readonly created?: { points: string[]; curves: string[]; constraints: string[]; dimensions: string[] };
  readonly faces?: readonly { index: number; role: string }[];
  readonly edges?: readonly { index: number; role: string }[];
  readonly evaluation: { readonly status: StepResult["status"]; readonly error?: ErrorBase; readonly conflict?: Conflict; readonly sketch?: SolveReport };
  readonly warnings: readonly string[];
  readonly operationId: string;
}

export interface State {
  readonly revision: number;
  readonly head: number;
  readonly steps: readonly (StepResult & { readonly intent: string })[];
  readonly bodies: readonly { readonly name: string; readonly step: string; readonly measures: Measures }[];
  readonly conflicts: readonly Conflict[];
  readonly activeSketch: string | null;
}

export type OperationStatus =
  | { readonly status: "committed"; readonly revision: number; readonly result: OpResult }
  | { readonly status: "unknown" };

export interface CadOps {
  readonly sketch: {
    create(params: { plane: unknown; name?: string }, meta: Meta): Result<OpResult>;
    rectangleTwoPoint(params: { p0: [number, number]; p1: [number, number]; sketch?: string }, meta: Meta): Result<OpResult>;
    finish(params: { sketch?: string }, meta: Meta): Result<OpResult>;
  };
  readonly solid: {
    extrude(params: { sketch?: string; distance: number; extent?: "distance" | "symmetric"; direction?: "positive" | "negative"; name?: string }, meta: Meta): Result<OpResult>;
    fillet(params: { edges: EntityRef[] | { all: string }; radius: number }, meta: Meta): Result<OpResult>;
  };
  readonly inspect: {
    measure(params: { body?: string }): Result<{ bodies: { name: string; measures: Measures }[] }>;
  };
  execute(id: string, params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  amend(stepId: string, params: Record<string, unknown>, meta: Meta): Result<OpResult>;
  retract(stepId: string, meta: Meta): Result<OpResult>;
  resolve(conflictKey: string, choice: ResolutionChoice, meta: Meta): Result<OpResult>;
  undo(meta: Meta): Result<OpResult>;
  redo(meta: Meta): Result<OpResult>;
  getState(): State;
  getOperation(operationId: string): OperationStatus;
  listCommands(): readonly { id: string; method: string }[];
}

const COMMANDS: readonly { id: string; method: string }[] = [
  { id: "sketch.create", method: "sketch.create" },
  { id: "sketch.rectangle.two_point", method: "sketch.rectangleTwoPoint" },
  { id: "sketch.finish", method: "sketch.finish" },
  { id: "solid.extrude", method: "solid.extrude" },
  { id: "solid.fillet", method: "solid.fillet" },
  { id: "inspect.measure", method: "inspect.measure" },
];

export class PilotCadOps implements CadOps {
  private readonly log = new DocumentLog();
  private readonly replayer: Replayer;
  private state: ReplayState = { steps: [], bodies: new Map(), conflicts: [] };
  private readonly committed = new Map<string, OpResult>();
  private activeSketch: string | null = null;
  private undone: number[] = []; // entry indices moved off by undo, for redo

  constructor(kernel: GeometryKernel, solver: SketchSolver) {
    this.replayer = new Replayer(kernel, solver);
  }

  readonly sketch = {
    create: (params: { plane: unknown; name?: string }, meta: Meta): Result<OpResult> => {
      if (!resolveFrame(params.plane)) return fail(badParams("sketch.create", "/plane", "XY, XZ, YZ or {origin, x_dir, y_dir}", params.plane));
      return this.appendOp("sketch.create", { plane: params.plane, ...(params.name ? { name: params.name } : {}) }, meta, (r) => {
        this.activeSketch = r.stepId;
      });
    },
    rectangleTwoPoint: (params: { p0: [number, number]; p1: [number, number]; sketch?: string }, meta: Meta): Result<OpResult> => {
      const sketch = params.sketch ?? this.activeSketch;
      if (!sketch) return fail(disabled("sketch.rectangle.two_point", "no sketch is being edited", "sketch.create"));
      for (const k of ["p0", "p1"] as const) {
        const v = params[k];
        if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => Number.isFinite(x))) return fail(badParams("sketch.rectangle.two_point", `/${k}`, "[x, y] in mm", v));
      }
      if (params.p0[0] === params.p1[0] || params.p0[1] === params.p1[1]) return fail(badParams("sketch.rectangle.two_point", "/p1", "a corner differing from p0 in both x and y", params.p1));
      return this.appendOp("sketch.rectangle.two_point", { sketch, p0: params.p0, p1: params.p1 }, meta);
    },
    finish: (params: { sketch?: string }, meta: Meta): Result<OpResult> => {
      const sketch = params.sketch ?? this.activeSketch;
      if (!sketch) return fail(disabled("sketch.finish", "no sketch is being edited", "sketch.create"));
      return this.appendOp("sketch.finish", { sketch }, meta, () => {
        this.activeSketch = null;
      });
    },
  };

  readonly solid = {
    extrude: (params: { sketch?: string; distance: number; extent?: "distance" | "symmetric"; direction?: "positive" | "negative"; name?: string }, meta: Meta): Result<OpResult> => {
      if (this.activeSketch) return fail(disabled("solid.extrude", "a sketch is being edited", "sketch.finish"));
      const sketch = params.sketch ?? this.lastFinishedSketch();
      if (!sketch) return fail(disabled("solid.extrude", "no finished sketch on the path", "sketch.create, sketch.rectangle.two_point, sketch.finish"));
      if (!(Number(params.distance) > 0)) return fail(badParams("solid.extrude", "/distance", "a positive number in mm", params.distance));
      const p: Record<string, unknown> = { sketch, distance: params.distance };
      if (params.extent) p["extent"] = params.extent;
      if (params.direction) p["direction"] = params.direction;
      if (params.name) p["name"] = params.name;
      return this.appendOp("solid.extrude", p, meta);
    },
    fillet: (params: { edges: EntityRef[] | { all: string }; radius: number }, meta: Meta): Result<OpResult> => {
      if (this.activeSketch) return fail(disabled("solid.fillet", "a sketch is being edited", "sketch.finish"));
      if (!(Number(params.radius) > 0)) return fail(badParams("solid.fillet", "/radius", "a positive number in mm", params.radius));
      const refs = Array.isArray(params.edges) ? params.edges : [{ step: params.edges.all }];
      for (const ref of refs) {
        const producer = this.state.steps.find((s) => s.stepId === ref.step);
        if (!producer || !producer.topology) return fail(unresolvedReference(ref, ref.step, []));
        if (Array.isArray(params.edges) && !producer.topology.edges.some((e) => (ref.role !== undefined ? e.role === ref.role : e.index === ref.index))) {
          return fail(unresolvedReference(ref, ref.step, producer.topology.edges.map((e) => e.role)));
        }
      }
      return this.appendOp("solid.fillet", { edges: params.edges, radius: params.radius }, meta);
    },
  };

  readonly inspect = {
    measure: (params: { body?: string }): Result<{ bodies: { name: string; measures: Measures }[] }> => {
      const out: { name: string; measures: Measures }[] = [];
      for (const [name, b] of this.state.bodies) {
        if (params.body && params.body !== name) continue;
        out.push({ name, measures: this.replayer.measure(b.body) });
      }
      if (params.body && out.length === 0) return fail(badParams("inspect.measure", "/body", `one of ${[...this.state.bodies.keys()].join(", ") || "(no bodies)"}`, params.body));
      return ok({ bodies: out });
    },
  };

  execute(id: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    switch (id) {
      case "sketch.create": return this.sketch.create(params as { plane: unknown; name?: string }, meta);
      case "sketch.rectangle.two_point": return this.sketch.rectangleTwoPoint(params as { p0: [number, number]; p1: [number, number]; sketch?: string }, meta);
      case "sketch.finish": return this.sketch.finish(params as { sketch?: string }, meta);
      case "solid.extrude": return this.solid.extrude(params as { sketch?: string; distance: number }, meta);
      case "solid.fillet": return this.solid.fillet(params as { edges: EntityRef[]; radius: number }, meta);
      case "inspect.measure": return fail(badParams("inspect.measure", "/", "a read: call ops.inspect.measure, it takes no meta", undefined));
      default: {
        const nearest = COMMANDS.map((c) => c.id).sort((a, b) => lev(a, id) - lev(b, id))[0] ?? null;
        return fail(unknownCommand(id, nearest));
      }
    }
  }

  amend(stepId: string, params: Record<string, unknown>, meta: Meta): Result<OpResult> {
    if (!this.state.steps.some((s) => s.stepId === stepId)) return fail(badParams("amend", "/stepId", "a step on the path", stepId));
    return this.appendEntry({ kind: "amend", stepId, params, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, stepId);
  }

  retract(stepId: string, meta: Meta): Result<OpResult> {
    if (!this.state.steps.some((s) => s.stepId === stepId)) return fail(badParams("retract", "/stepId", "a step on the path", stepId));
    return this.appendEntry({ kind: "retract", stepId, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, stepId);
  }

  resolve(conflictKey: string, choice: ResolutionChoice, meta: Meta): Result<OpResult> {
    const c = this.state.conflicts.find((x) => x.conflictKey === conflictKey);
    if (!c) return fail(badParams("resolve", "/conflictKey", `one of ${this.state.conflicts.map((x) => x.conflictKey).join(", ") || "(no open conflicts)"}`, conflictKey));
    return this.appendEntry({ kind: "resolution", conflictKey, choice, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, c.ownerStep);
  }

  undo(meta: Meta): Result<OpResult> {
    const from = this.log.head;
    if (from < 0) return fail(disabled("edit.undo", "nothing to undo", "any mutation"));
    const to = this.log.previousOnPath();
    const r = this.appendEntry({ kind: "head", to, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, "");
    if (r.ok) this.undone.push(from);
    return r;
  }

  redo(meta: Meta): Result<OpResult> {
    const to = this.undone[this.undone.length - 1];
    if (to === undefined) return fail(disabled("edit.redo", "nothing to redo, or something was appended since", "edit.undo"));
    const r = this.appendEntry({ kind: "head", to, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, "");
    if (r.ok) this.undone.pop();
    return r;
  }

  getState(): State {
    const folded = this.log.fold();
    const intents = new Map(folded.steps.map((s) => [s.stepId, s.intent]));
    return {
      revision: this.log.revision,
      head: this.log.head,
      steps: this.state.steps.map((s) => ({ ...s, intent: intents.get(s.stepId) ?? "" })),
      bodies: [...this.state.bodies].map(([name, b]) => ({ name, step: b.step, measures: this.replayer.measure(b.body) })),
      conflicts: this.state.conflicts,
      activeSketch: this.activeSketch,
    };
  }

  getOperation(operationId: string): OperationStatus {
    const r = this.committed.get(operationId);
    return r ? { status: "committed", revision: r.revision, result: r } : { status: "unknown" };
  }

  listCommands(): readonly { id: string; method: string }[] {
    return COMMANDS;
  }

  /** The log itself, for tests and for a future get_history. */
  entries(): readonly LogEntry[] {
    return this.log.all();
  }

  private lastFinishedSketch(): string | null {
    const finished = this.state.steps.filter((s) => s.command === "sketch.finish" && s.status === "ok");
    const last = finished[finished.length - 1];
    if (!last) return null;
    const entry = this.log.fold().steps.find((s) => s.stepId === last.stepId);
    return entry ? String(entry.params["sketch"]) : null;
  }

  private appendOp(command: string, params: Record<string, unknown>, meta: Meta, after?: (r: { stepId: string }) => void): Result<OpResult> {
    const stepId = mintStepId();
    const r = this.appendEntry({ kind: "op", stepId, command, params, intent: meta.intent, operationId: meta.operationId, at: now() }, meta, stepId);
    if (r.ok && after) after({ stepId });
    return r;
  }

  private appendEntry(entry: Entry, meta: Meta, feature: string): Result<OpResult> {
    const prior = this.committed.get(meta.operationId);
    if (prior) return ok(prior); // idempotent retry: the same operationId never applies twice
    if (!meta.intent || typeof meta.intent !== "string") return fail(badParams(entry.kind, "/intent", "a non-empty sentence", meta.intent));
    if (meta.expected_revision !== this.log.revision) {
      return fail(conflict(meta.expected_revision, this.log.revision, this.log.since(meta.expected_revision).map((e) => ({ revision: e.revision, kind: e.entry.kind, intent: e.entry.intent }))));
    }
    const before = new Set(this.state.bodies.keys());
    const beforeHashes = new Map([...this.state.bodies].map(([n, b]) => [n, b.body]));
    const rec = this.log.append(entry);
    if (entry.kind !== "head") this.undone = [];
    this.state = this.replayer.replay(this.log.fold());
    const after = new Set(this.state.bodies.keys());
    const step = this.state.steps.find((s) => s.stepId === feature);
    const created_bodies = [...after].filter((n) => !before.has(n));
    const removed_bodies = [...before].filter((n) => !after.has(n));
    const changed_bodies = [...after].filter((n) => before.has(n) && beforeHashes.get(n) !== this.state.bodies.get(n)!.body);
    const evaluation: OpResult["evaluation"] = step
      ? {
          status: step.status,
          ...(step.status === "failed" && step.error ? { error: evaluationFailed(step.stepId, step.command, step.error) } : {}),
          ...(step.conflict ? { conflict: step.conflict } : {}),
          ...(step.sketch ? { sketch: step.sketch.report } : {}),
        }
      : { status: "ok" };
    const warnings: string[] = [];
    for (const c of this.state.conflicts) if (c.ownerStep !== feature) warnings.push(`open conflict ${c.conflictKey}: ${c.phrase}`);
    for (const s of this.state.steps) if (s.status === "failed" && s.stepId !== feature) warnings.push(`step ${s.stepId} (${s.command}) is unbuildable: ${s.error}`);
    const result: OpResult = {
      revision: rec.revision,
      head: this.log.head,
      feature,
      ...(step?.bodyName ? { name: step.bodyName } : {}),
      created_bodies,
      changed_bodies,
      removed_bodies,
      ...(entry.kind === "op" && entry.command === "sketch.rectangle.two_point" && step?.sketch ? { created: createdOf(step) } : {}),
      ...(step?.topology ? { faces: step.topology.faces.map((f) => ({ index: f.index, role: f.role })), edges: step.topology.edges.map((e) => ({ index: e.index, role: e.role })) } : {}),
      evaluation,
      warnings,
      operationId: meta.operationId,
    };
    this.committed.set(meta.operationId, result);
    return ok(result);
  }
}

function createdOf(step: StepResult): NonNullable<OpResult["created"]> {
  const curves = step.sketch?.curves ?? [];
  const n = curves.length;
  const last = curves[n - 1] ?? "l0";
  const k = Number(last.slice(1));
  return {
    points: Array.from({ length: n }, (_, i) => `p${k - n + 1 + i}`),
    curves: [...curves],
    constraints: Array.from({ length: n }, (_, i) => `c${k - n + 1 + i}`),
    dimensions: [],
  };
}

function now(): string {
  return new Date().toISOString();
}

function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  const d: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[n]!;
}

export type { Topology };
