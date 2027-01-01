// NuoCAD's own kernel module as the Kernel the app, the package and the tests run on. What an operation needs besides its
// request is in operations.ts; here are the bodies, objects that are freed when nothing holds them, and how a kernel starts
// again after a crash.

import type { BodyLedger, KeepsBodies } from "./keeps.js";
import type { Restarts } from "./restarts.js";
import { triangleCount, type TriMesh } from "../mesh/trimesh.js";
import { KernelInstance, type AnswerTo, type KernelResult, type KernelSession, type ModuleSource, type StartModule } from "./client/instance.js";
import type { BodyId, Budget, Request } from "./generated/api.js";
import { bodiesOf, type AnswerOf, type Kernel, type KernelRequest, type Outcome } from "./kernel.js";
import { isMeshBody, meshBody, meshRefusal } from "./meshbody.js";
import { OPERATIONS, type Check, type Operation } from "./operations.js";
import { REQUESTS, type Bodies, type Method } from "./requests.js";
import { KernelFailure, type Body, type GeometryKernel } from "./types.js";

/** A body of the module: its id there, which a request carries as it is. That it is a body no request says. */
class ModuleBody implements BodyId {
  constructor(readonly session: number, readonly serial: number) {
    Object.freeze(this);
  }
  get __brand(): "Body" {
    return "Body";
  }
}

/** Closes the session of a kernel that nobody has any more, as that of a runtime a host dropped. The kernel's bodies went with
 *  it, and so did its own registry (`gone`), which then frees none of them; this one outlives every kernel. */
const dropped = new FinalizationRegistry<KernelSession>((session) => session.close());

/** How a kernel is made. */
export interface ModuleKernelOptions {
  /** As KernelInstance.open has it. */
  readonly trace?: boolean;
  /** False: only letGo and close free a body, and only close the session. */
  readonly finalizers?: boolean;
  /** Gives an instance that runs, to start again on after a crash; without it a crash is the end of the kernel. */
  readonly reload?: () => Promise<KernelInstance>;
}

export class ModuleKernel implements Kernel, KeepsBodies, Restarts {
  private running!: KernelInstance;
  private session!: KernelSession;
  /** The bodies of the instance that runs, and their ids in the ledgers: one from before a restart has a number that another
   *  has now. */
  private own = new WeakSet<object>();
  /** The net below letGo, for bodies that no holder was named for. Null where a test has it switched off. */
  private gone: FinalizationRegistry<{ readonly id: BodyId; readonly ledger: BodyLedger | null }> | null = null;
  /** Whose bodies are being made. */
  private maker: BodyLedger | null = null;
  private starts = 0;
  private starting: Promise<void> | null = null;

  constructor(instance: KernelInstance, private readonly options: ModuleKernelOptions = {}) {
    this.begin(instance);
  }

  /** Starts on `instance`, without bodies. What an instance before it had is left with it: its session and the
   *  finalizers of its bodies, all of which would keep its memory. */
  private begin(instance: KernelInstance): void {
    if (this.session) dropped.unregister(this.session);
    const session = instance.open(this.options);
    this.running = instance;
    this.session = session;
    this.own = new WeakSet();
    this.gone = this.options.finalizers === false ? null : new FinalizationRegistry(({ id, ledger }) => {
      ledger?.live.delete(id.serial);
      session.release(id);
    });
    if (this.gone) dropped.register(this, session, session);
  }

  get instance(): KernelInstance {
    return this.running;
  }

  get crashed(): string | null {
    return this.running.crash?.message ?? null;
  }

  get restarted(): number {
    return this.starts;
  }

  restart(): Promise<void> {
    if (this.crashed === null) return Promise.resolve();
    const { reload } = this.options;
    if (!reload) return Promise.reject(new Error("this kernel has no way to start again"));
    return (this.starting ??= reload().then((instance) => {
      this.begin(instance);
      this.starts++;
    }).finally(() => (this.starting = null)));
  }

  ledger(): BodyLedger {
    return { live: new Map() };
  }

  madeFor<T>(ledger: BodyLedger, f: () => T): T {
    const before = this.maker;
    this.maker = ledger;
    try {
      return f();
    } finally {
      this.maker = before;
    }
  }

  takeOver(ledger: BodyLedger, bodies: ReadonlySet<Body>): void {
    for (const body of bodies) {
      const id = this.idIn(body);
      if (id) ledger.live.set(id.serial, this.noted(id));
    }
  }

  letGo(ledger: BodyLedger, held: ReadonlySet<Body>): number {
    const kept = new Set<number>();
    for (const body of held) {
      const id = this.idIn(body);
      if (id) kept.add(id.serial);
    }
    const before = ledger.live.size;
    for (const [serial, id] of ledger.live) {
      if (kept.has(serial)) continue;
      ledger.live.delete(serial);
      if (this.own.has(id)) this.session.release(id);
    }
    return before - ledger.live.size;
  }

  /** Ends the kernel: every body of it is freed, whoever has it. */
  close(): void {
    this.session.close();
  }

  memoryBytes(): number {
    return this.instance.memoryBytes;
  }

  run<const R extends KernelRequest>(request: R, budget?: Budget): Outcome<AnswerOf<R>> {
    // Which operation it is the type of the table knows and a request of any kind does not.
    const op = OPERATIONS[request.op] as unknown as Operation<R>;
    const name = op.name === undefined ? request.op : typeof op.name === "string" ? op.name : op.name(request);
    // A crashed instance refuses everything, before anything else is said of a request.
    if (this.crashed !== null) return this.told(request as unknown as Request, budget, name, "") as Outcome<never>;
    const input = typeof op.input === "string" ? op.input : op.input(request);
    let sent: KernelRequest;
    try {
      const check = this.check(name, input);
      if (op.first) op.refused?.(request, check);
      sent = op.sent?.(request) ?? request;
      for (const body of bodiesOf(sent)) {
        if (isMeshBody(body)) {
          if (op.mesh) return { ok: true, value: op.mesh(body, request), history: null, notices: [], spent: null };
          const what = op.meshName ?? request.op;
          this.refuse(what, meshRefusal(what), `a mesh ${body.kind === "body" ? "body" : "surface"} of ${triangleCount(body.mesh)} triangles`);
        }
        if (!this.own.has(body)) this.refuse(request.op, "the body is not of this kernel", "1 body");
      }
      if (!op.first) op.refused?.(request, check);
    } catch (e) {
      if (e instanceof KernelFailure && e.failure) return { ok: false, failure: e.failure };
      throw e;
    }
    const r = this.told(sent as unknown as Request, budget, name, input);
    if (!r.ok) return r;
    const value = op.makes ? this.held(r.value) : r.value instanceof Uint8Array ? new TextDecoder().decode(r.value) : r.value;
    return { ...r, value: value as AnswerOf<R> };
  }

  take<const R extends KernelRequest>(request: R): AnswerOf<R> {
    const r = this.run(request);
    if (r.ok) return r.value;
    throw KernelFailure.of(r.failure, request);
  }

  /** Bodies as bytes that `readBodies` takes, also in another instance of the same module. Parts they share stay shared. */
  writeBodies(bodies: readonly Body[]): Uint8Array {
    return this.asked({ op: "writeBodies", bodies: bodies.map((x) => this.idOf(x, "writeBodies")) }, `${bodies.length} bodies`);
  }

  /** `apart`: the bytes hold one compound, and its parts are the bodies. */
  readBodies(bytes: Uint8Array, { apart = false } = {}): Body[] {
    return this.asked({ op: "readBodies", file: bytes, ...(apart ? { apart } : {}) }, `${bytes.length} bytes`).map((id) => this.body(id));
  }

  /** Runs a request as the module has it, bodies as ids: for the session's own operations and the module's tests. */
  request<R extends Request>(request: R, budget?: Budget): KernelResult<AnswerTo<R>> {
    return this.session.run(request, budget);
  }

  /** What the module calls a body, for `request`. */
  idOf(body: Body, operation = "request"): BodyId {
    if (isMeshBody(body)) this.refuse(operation, meshRefusal(operation), `a mesh ${body.kind === "body" ? "body" : "surface"} of ${triangleCount(body.mesh)} triangles`);
    return this.idIn(body) ?? this.refuse(operation, "the body is not of this kernel", "1 body");
  }

  /** The id of a body of the instance that runs. */
  private idIn(body: Body): BodyId | null {
    return this.own.has(body) ? (body as unknown as BodyId) : null;
  }

  private asked<R extends Request>(request: R, input: string): AnswerTo<R> {
    const r = this.told(request, undefined, request.op, input);
    if (r.ok) return r.value;
    throw KernelFailure.of(r.failure);
  }

  /** `input` and `name` are what a crash in the call names; the module names them itself in any other failure. */
  private told<R extends Request>(request: R, budget: Budget | undefined, name: string, input: string): KernelResult<AnswerTo<R>> {
    const r = this.session.run(request, budget, input);
    return r.ok || r.failure.kind.type !== "crashed" ? r : { ok: false, failure: { ...r.failure, operation: name } };
  }

  /** An answer with a body where the module has an id, and with a mesh body where a file held triangles. */
  private held(x: unknown): unknown {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return x;
    if (Array.isArray(x)) return typeof x[0] === "object" ? x.map((v) => this.held(v)) : x;
    if ("serial" in x) return this.body(x as BodyId);
    if ("positions" in x) return meshBody(x as TriMesh);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) out[k] = k === "topology" || k === "report" ? v : this.held(v);
    return out;
  }

  private body({ session, serial }: BodyId): Body {
    const body = new ModuleBody(session, serial), id = this.noted(body);
    this.own.add(body);
    this.maker?.live.set(serial, id);
    this.gone?.register(body, { id, ledger: this.maker });
    return body;
  }

  /** The id of a body for a ledger or a finalizer: not the body itself, which would never go then. */
  private noted({ session, serial }: BodyId): BodyId {
    const id = { session, serial };
    this.own.add(id);
    return id;
  }

  private check(operation: string, input: string): Check {
    const refuse = (detail: string): never => this.refuse(operation, detail, input);
    return {
      refuse,
      finite: (numbers, detail, before = {}) => {
        if (numbers.some((x) => typeof x === "number" && !Number.isFinite(x))) refuse(Object.keys(before).find((why) => before[why]) ?? detail);
      },
      faces: (body) => this.take({ op: "topology", body }).faces.length,
    };
  }

  private refuse(operation: string, detail: string, input: string): never {
    throw KernelFailure.of(this.session.refusal(operation, detail, input));
  }
}

/** The methods of GeometryKernel, each as its request, until nothing calls them any more. */
export interface ModuleKernel extends GeometryKernel {}
const AS_THEY_ARE: Bodies = { id: (body) => body as unknown as BodyId, body: (id) => id as unknown as Body, mesh: (body) => (isMeshBody(body) ? body.mesh : null), meshBody };
for (const m of Object.keys(REQUESTS) as Method[]) {
  Object.defineProperty(ModuleKernel.prototype, m, {
    writable: true, configurable: true,
    value(this: ModuleKernel, ...args: unknown[]) {
      const request = (REQUESTS[m].request as (...a: unknown[]) => unknown)(AS_THEY_ARE, ...args) as KernelRequest, r = this.run(request);
      if (!r.ok) throw KernelFailure.of(r.failure, request);
      return m === "chamfer" && r.notices.length ? { ...(r.value as object), notices: r.notices } : r.value;
    },
  });
}

export async function initModuleKernel(start: StartModule, source?: ModuleSource, options?: { readonly trace?: boolean }): Promise<ModuleKernel> {
  const reload = () => KernelInstance.load(start, source);
  return new ModuleKernel(await reload(), { reload, ...options });
}
