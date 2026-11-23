// CadRuntime: the document, kernel and solver behind the UI (docs/design.md "shared UI runtime"). It answers protocol
// requests with values and never throws; a Web Worker (src/runtime/worker.ts) carries it in the browser, and tests
// call it in-process. It knows no UI, and the UI knows no OCCT.

import type { Body, GeometryKernel, DisplayTessellation, Topology, Vec3 } from "../kernel/types.js";
import { COMMAND_IDS, loadedParamsError, PilotCadOps, type DisplayBody, type Meta, type OpResult, type OpsOptions, type State } from "../ops/cadops.js";
import { badParams, disabled, internal, type ErrorBase, type Result } from "../ops/errors.js";
import { parseLog, serializeLog } from "../log/file.js";
import type { Entry } from "../log/document.js";
import { historyOf, isHistory, LogPlayer, type History } from "../ops/player.js";
import type { SketchSolver } from "../sketch/solver.js";
import type { BodyView, OpCall, PickRef, PreviewSnapshot, ReplayEntry, Request, Response, Snapshot } from "./protocol.js";

/** Display tolerance in mm: fine enough for a part on screen, coarse enough to mesh a fillet quickly. */
const MESH_TOLERANCE = 0.01;

export class CadRuntime {
  private _ops: PilotCadOps;
  private readonly meshes = new WeakMap<Body, { id: string; mesh: DisplayTessellation }>();
  /** Each Body's pick references, with the name, step and extrude they were matched for (refsOf). */
  private readonly refs = new WeakMap<Body, { key: string; faces: PickRef[]; edges: PickRef[]; vertices: (PickRef & { point: Vec3 })[] }>();
  /** Mesh ids the client holds: those of the last committed snapshot (the client drops the rest). */
  private held = new Set<string>();
  private nextMesh = 0;
  private nextOp = 0;
  /** Prefixes the operationIds the UI's mutations get (from the options' randomness, so a recording is reproducible). */
  private readonly opPrefix: string;
  /** The replay running, if any: its histories, the player whose memo serves every prefix, and the prefix shown. */
  private replay: { histories: Record<History, Entry[]>; player: LogPlayer; shown: PilotCadOps } | null = null;

  constructor(
    private readonly kernel: GeometryKernel,
    private readonly solver: SketchSolver,
    private readonly options: OpsOptions = {},
  ) {
    this._ops = new PilotCadOps(kernel, solver, options);
    this.opPrefix = (options.random ?? Math.random)().toString(36).slice(2, 8);
  }

  /** The open document (Open and New Design replace it). */
  get ops(): PilotCadOps {
    return this._ops;
  }

  /** What snapshots and measures answer for: the prefix a replay shows, else the open document. */
  private get view(): PilotCadOps {
    return this.replay?.shown ?? this._ops;
  }

  /** Whether a replay is running (the document is locked). */
  get replaying(): boolean {
    return this.replay !== null;
  }

  /** Answers a request; a defect anywhere (the ops, a snapshot, a malformed request) comes back as `failed`. */
  handle(req: Request): Response {
    try {
      return this.answer(req);
    } catch (e) {
      this.forgetHeld(); // what the client holds is unknown now
      return { kind: "failed", error: internal(e instanceof Error ? e.message : String(e)) };
    }
  }

  private answer(req: Request): Response {
    // A replay is view-only: nothing that changes the construction runs until it ends (the UI refuses first).
    if (this.replay && (req.kind === "mutate" || req.kind === "preview" || req.kind === "open" || req.kind === "new" || req.kind === "replay.begin")) {
      const error = disabled(req.kind === "mutate" ? "mutate" : req.kind, "a replay is running", "replay.end");
      if (req.kind === "mutate") return { kind: "mutated", ok: false, error, snapshot: this.snapshot() };
      if (req.kind === "preview") return { kind: "preview", ok: false, error };
      if (req.kind === "replay.begin") return { kind: "replay.begun", ok: false, error };
      return { kind: "opened", ok: false, error };
    }
    switch (req.kind) {
      case "snapshot":
        this.held.clear(); // a fresh client holds nothing
        return { kind: "snapshot", snapshot: this.snapshot() };
      case "mutate": {
        const meta: Meta = { intent: req.mutation.intent, expected_revision: req.mutation.expectedRevision, operationId: this.operationId() };
        const r = this.guard(() => this.invoke(req.mutation.call, meta));
        const snapshot = this.snapshot();
        return r.ok ? { kind: "mutated", ok: true, result: r.value, snapshot } : { kind: "mutated", ok: false, error: r.error, snapshot };
      }
      case "preview": {
        const r = this.guard(() => this.ops.preview((m) => this.invoke(req.call, m)));
        if (!r.ok) return { kind: "preview", ok: false, error: r.error };
        const { bodies, meshes } = this.views(r.value.bodies, false);
        const preview: PreviewSnapshot = { result: r.value.result, sketches: r.value.sketches, bodies, meshes };
        return { kind: "preview", ok: true, preview };
      }
      case "measure": {
        const r = this.view.inspect.measure(req.body ? { body: req.body } : {});
        return r.ok ? { kind: "measured", ok: true, bodies: r.value.bodies } : { kind: "measured", ok: false, error: r.error };
      }
      case "sketch.inspect": {
        const r = this.view.sketch.inspect(req.sketch ? { sketch: req.sketch } : {});
        return r.ok ? { kind: "sketch.inspected", ok: true, report: r.value } : { kind: "sketch.inspected", ok: false, error: r.error };
      }
      case "read": {
        const r = this.guard(() => this.view.read(req.id, req.params));
        return r.ok ? { kind: "read", ok: true, value: r.value } : { kind: "read", ok: false, error: r.error };
      }
      case "log":
        return { kind: "log", log: serializeLog(this.ops.entries(), new Date((this.options.now ?? Date.now)()).toISOString()), revision: this.ops.getState().revision };
      case "open": {
        const parsed = parseLog(req.log, COMMAND_IDS, loadedParamsError);
        if (!parsed.ok) return { kind: "opened", ok: false, error: fileRefused(parsed.error.code, parsed.error.what, parsed.error.line) };
        // A fresh document on the same kernel and solver, adopted only once it has replayed.
        const ops = PilotCadOps.fromEntries(this.kernel, this.solver, parsed.log.entries.map((r) => r.entry), this.options);
        this._ops = ops;
        this.held.clear();
        return { kind: "opened", ok: true, snapshot: this.snapshot(), warnings: parsed.log.warnings };
      }
      case "new":
        this._ops = new PilotCadOps(this.kernel, this.solver, this.options);
        this.held.clear();
        return { kind: "snapshot", snapshot: this.snapshot() };
      case "replay.begin": {
        let entries = this._ops.entries();
        let warnings: readonly string[] = [];
        if (req.log !== undefined) {
          const parsed = parseLog(req.log, COMMAND_IDS, loadedParamsError);
          if (!parsed.ok) return { kind: "replay.begun", ok: false, error: fileRefused(parsed.error.code, parsed.error.what, parsed.error.line) };
          entries = parsed.log.entries;
          warnings = parsed.log.warnings;
        }
        const player = new LogPlayer(this.kernel, this.solver);
        const histories = { everything: historyOf(entries, "everything"), path: historyOf(entries, "path") };
        this.replay = { histories, player, shown: player.at(histories.everything, 0) };
        const index = new Map(entries.map((r) => [r.entry, r.index]));
        const list = (h: Entry[]): ReplayEntry[] => h.map((e) => ({ index: index.get(e)!, kind: e.kind, intent: e.intent, at: e.at, ...(e.kind === "op" ? { command: e.command } : {}) }));
        return { kind: "replay.begun", ok: true, histories: { everything: list(histories.everything), path: list(histories.path) }, warnings };
      }
      case "replay.show": {
        if (!this.replay) return { kind: "replay.shown", ok: false, error: disabled("replay.show", "no replay is running", "replay.begin") };
        const list = isHistory(req.history) ? this.replay.histories[req.history] : undefined;
        if (!list || !Number.isInteger(req.upTo) || req.upTo < 0 || req.upTo > list.length) return { kind: "replay.shown", ok: false, error: badParams("replay.show", "/upTo", `an entry count from 0 to ${list?.length ?? 0} of history everything or path`, [req.history, req.upTo]) };
        this.replay.shown = this.replay.player.at(list, req.upTo);
        return { kind: "replay.shown", ok: true, history: req.history, upTo: req.upTo, snapshot: this.snapshot() };
      }
      case "replay.grow": {
        const rp = this.replay;
        const list = isHistory(req.history) ? rp?.histories[req.history] : undefined;
        const e = list?.[req.upTo - 1];
        if (!rp || !e || !(req.fraction > 0 && req.fraction <= 1)) return { kind: "replay.grown", ok: false, error: badParams("replay.grow", "/upTo", "a running replay, an entry of its history and a fraction in (0, 1]", [req.history, req.upTo, req.fraction]) };
        const call = growCall(e, req.fraction);
        if (!call) return { kind: "replay.grown", ok: false, error: badParams("replay.grow", "/upTo", "an extrude or fillet entry", e.kind === "op" ? e.command : e.kind) };
        const before = rp.player.at(list!, req.upTo - 1);
        const r = this.guard(() => before.preview((m) => (call.op === "solid.extrude" ? before.solid.extrude(call.params, m) : before.solid.fillet(call.params, m))));
        if (!r.ok) return { kind: "replay.grown", ok: false, error: r.error };
        const { bodies, meshes } = this.views(r.value.bodies, false);
        return { kind: "replay.grown", ok: true, preview: { result: r.value.result, sketches: r.value.sketches, bodies, meshes } };
      }
      case "replay.end":
        this.replay = null;
        this.held.clear();
        return { kind: "snapshot", snapshot: this.snapshot() };
      default:
        return { kind: "failed", error: badParams("runtime", "/kind", "snapshot, mutate, preview, measure, read, log, open, new or replay.*", (req as { kind?: unknown }).kind) };
    }
  }

  /** Forget which meshes the client holds (an answer it never received): the next snapshot sends every mesh. */
  forgetHeld(): void {
    this.held.clear();
  }

  /** The committed design as the client draws it. Meshes the client already holds are not sent again. */
  snapshot(): Snapshot {
    const shown = this.view;
    const state: State = shown.getState();
    const steps = shown.foldedSteps();
    const sketches = shown.sketches();
    // Last, so the held set changes only once everything else in the snapshot is built.
    const { bodies, meshes } = this.views(shown.displayBodies(), true);
    return { state, steps, sketches, bodies, meshes };
  }

  private invoke(call: OpCall, meta: Meta): Result<OpResult> {
    const ops = this.ops;
    switch (call.op) {
      case "sketch.create": return ops.sketch.create(call.params, meta);
      case "sketch.edit": return ops.execute(call.command, call.params as Record<string, unknown>, meta);
      case "sketch.finish": return ops.sketch.finish(call.params, meta);
      case "sketch.cancel": return ops.sketch.cancel(call.params, meta);
      case "solid.extrude": return ops.solid.extrude(call.params, meta);
      case "solid.fillet": return ops.solid.fillet(call.params, meta);
      case "execute": return ops.execute(call.id, call.params, meta);
      case "amend": return ops.amend(call.stepId, call.params, meta);
      case "retract": return ops.retract(call.stepId, meta);
      case "resolve": return ops.resolve(call.conflictKey, call.choice, meta);
      case "undo": return ops.undo(meta);
      case "redo": return ops.redo(meta);
      default: return { ok: false, error: badParams("mutate", "/call/op", "an op the runtime carries (sketch.create, sketch.edit, ..., undo, redo)", (call as { op?: unknown }).op) };
    }
  }

  /** A bug in the runtime or the ops must not kill the worker: it comes back as an Internal error value. */
  private guard<T>(run: () => Result<T>): Result<T> {
    try {
      return run();
    } catch (e) {
      return { ok: false, error: internal(e instanceof Error ? e.message : String(e)) };
    }
  }

  private operationId(): string {
    return `ui-${this.opPrefix}-${++this.nextOp}`;
  }

  /** Bodies with their mesh ids and pick references; `commit` makes the sent meshes the client's held set. */
  private views(display: readonly DisplayBody[], commit: boolean): { bodies: BodyView[]; meshes: Record<string, DisplayTessellation> } {
    const steps = this.view.getState().steps;
    const meshes: Record<string, DisplayTessellation> = {};
    const ids = new Set<string>();
    const bodies = display.map((b) => {
      const { id, mesh } = this.meshOf(b.body);
      ids.add(id);
      if (!this.held.has(id)) meshes[id] = mesh;
      // The extrude that made this body: its roles are what a fillet references, on whichever body is current.
      const extrude = steps.find((s) => s.command === "solid.extrude" && s.bodyName === b.name && s.topology);
      const { faces, edges, vertices } = this.refsOf(b, mesh, extrude?.stepId, extrude?.topology, commit);
      return { name: b.name, step: b.step, meshId: id, faces, edges, vertices };
    });
    if (commit) this.held = ids;
    return { bodies, meshes };
  }

  /** A body's pick references, kept with its Body: a Body is rebuilt whenever its step or anything it builds on changes,
   *  so the same Body under the same name, step and extrude has the same references (matching a filleted body's edges
   *  to its extrude's costs tens of ms on every snapshot and preview otherwise). Only a committed snapshot stores them:
   *  a preview matches against the committed extrude's topology, which the step it previews may change, and its commit
   *  reuses the preview's Body. */
  private refsOf(b: DisplayBody, mesh: DisplayTessellation, extrudeStep: string | undefined, topology: Topology | undefined, commit: boolean): { faces: PickRef[]; edges: PickRef[]; vertices: (PickRef & { point: Vec3 })[] } {
    const key = `${b.name}\n${b.step}\n${extrudeStep ?? ""}`;
    const hit = this.refs.get(b.body);
    if (hit?.key === key) return hit;
    const refs = { key, faces: faceRefs(b, mesh), edges: edgeRefs(b, mesh, extrudeStep, topology), vertices: vertexRefs(b, extrudeStep, topology) };
    if (commit) this.refs.set(b.body, refs);
    return refs;
  }

  private meshOf(body: Body): { id: string; mesh: DisplayTessellation } {
    let m = this.meshes.get(body);
    if (!m) {
      let mesh: DisplayTessellation;
      try {
        mesh = this.kernel.tessellate(body, "display", MESH_TOLERANCE);
      } catch {
        // A body the kernel cannot mesh is drawn as nothing; its step and measures still show it exists.
        mesh = { purpose: "display", positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], lines: new Float32Array(), edges: [] };
      }
      m = { id: `m${++this.nextMesh}`, mesh };
      this.meshes.set(body, m);
    }
    return m;
  }
}

/** An extrude or fillet entry's call at `fraction` of its distance or radius (how it grows in a replay), or null. */
export function growCall(e: Entry, fraction: number): Extract<OpCall, { op: "solid.extrude" | "solid.fillet" }> | null {
  if (e.kind !== "op") return null;
  const p = e.params as Record<string, unknown>;
  if (e.command === "solid.extrude" && typeof p["distance"] === "number") return { op: "solid.extrude", params: { ...(p as Extract<OpCall, { op: "solid.extrude" }>["params"]), distance: p["distance"] * fraction } };
  if (e.command === "solid.fillet" && typeof p["radius"] === "number") return { op: "solid.fillet", params: { ...(p as Extract<OpCall, { op: "solid.fillet" }>["params"]), radius: p["radius"] * fraction } };
  return null;
}

/** A file Open refused: what is wrong with it, with the loader's code and line in the context. */
export function fileRefused(code: string, what: string, line?: number): ErrorBase {
  return {
    code: "BadParams",
    what: `${code}: ${what}`,
    recovery: "open another file; the design that was open stays as it was",
    sideEffects: "none",
    context: { code, ...(line ? { line } : {}) },
  };
}

function faceRefs(b: DisplayBody, mesh: DisplayTessellation): PickRef[] {
  return mesh.faces.map((f, k) => {
    const face = b.topology?.faces.find((t) => near(t.center, f.center, 1e-6));
    const ref = face ? { step: b.step, index: face.index, role: face.role } : { step: b.step, index: k };
    return { ref, label: `${b.name} · face ${k + 1}` };
  });
}

/**
 * Edge `k` of the current body refers to the extrude edge whose midpoint lies on it: the rule the replayer uses to find
 * a role on a later (filleted) body. An edge the extrude did not make (a fillet's own edge) has no stable reference yet.
 */
function edgeRefs(b: DisplayBody, mesh: DisplayTessellation, extrudeStep: string | undefined, topology: Topology | undefined): PickRef[] {
  return mesh.edges.map((e, k) => {
    const label = `${b.name} · edge ${k + 1}`;
    if (!extrudeStep || !topology) return { ref: null, label };
    const own = extrudeStep === b.step ? topology.edges.find((t) => near(t.midpoint, e.midpoint, 1e-6)) : undefined;
    // A curved edge's mesh is a chord polyline within the display tolerance of it.
    const found = own ?? topology.edges.find((t) => onPolyline(t.midpoint, mesh.lines, e.start, e.count, 2 * MESH_TOLERANCE));
    return found ? { ref: { step: extrudeStep, role: found.role }, label } : { ref: null, label };
  });
}

/** The body's corners: each the extrude vertex at its place (named by the faces that meet there), or none for a corner
 *  the extrude did not make (a fillet's). */
function vertexRefs(b: DisplayBody, extrudeStep: string | undefined, topology: Topology | undefined): (PickRef & { point: Vec3 })[] {
  return (b.topology?.vertices ?? []).map((v, k) => {
    const label = `${b.name} · vertex ${k + 1}`;
    const own = extrudeStep && topology ? topology.vertices?.find((t) => near(t.point, v.point, 1e-6)) : undefined;
    return { ref: own ? { step: extrudeStep!, role: own.role } : null, label, point: v.point };
  });
}

function near(a: Vec3, b: Vec3, tol: number): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

/** Whether point p lies within `tol` of the segments [start, start+count) of a segment-pair buffer. */
export function onPolyline(p: Vec3, lines: Float32Array, start: number, count: number, tol: number): boolean {
  for (let i = start; i + 1 < start + count; i += 2) {
    const ax = lines[3 * i]!, ay = lines[3 * i + 1]!, az = lines[3 * i + 2]!;
    const bx = lines[3 * i + 3]!, by = lines[3 * i + 4]!, bz = lines[3 * i + 5]!;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy + (p[2] - az) * dz) / len2)) : 0;
    const cx = ax + t * dx - p[0], cy = ay + t * dy - p[1], cz = az + t * dz - p[2];
    // Mesh coordinates are float32: allow their precision on top of the tolerance.
    if (Math.hypot(cx, cy, cz) <= tol + 1e-6 * Math.max(1, Math.hypot(p[0], p[1], p[2]))) return true;
  }
  return false;
}
