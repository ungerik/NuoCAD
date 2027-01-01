// SPDX-License-Identifier: MIT OR Apache-2.0
//
// The kernel module from JavaScript: one loaded module (KernelInstance) with its sessions, each a set of bodies. A request
// goes in as JSON with its bytes beside it and comes back the same way (kernel/wasm/src/lib.rs is the other side), and
// everything returned is a copy, so that nothing points into the module's memory.
//
// A trap ends the instance: what its memory holds can no longer be trusted. The request it happened in answers `crashed`,
// and so does every later one, without calling into the module again. A panic that left a session half changed ends it too.

import type { Answers, BodyId, BuildInfo, Budget, DebugRecord, Done, Failure, FailureKind, Request } from "../generated/api.js";
import { withBuffers, written, type Part } from "./jsonBuffers.js";
import { readDebugArea, type DebugArea } from "./debugRecord.js";
import { Trace } from "./reproduction.js";

/** What Emscripten's start function gives: the functions the module exports, and its memory. */
export interface KernelModule {
  readonly wasmMemory: WebAssembly.Memory;
  _nuocad_start(): number;
  _nuocad_alloc(length: number): number;
  _nuocad_free(at: number, length: number): void;
  _nuocad_open(): number;
  _nuocad_close(session: number): void;
  _nuocad_release(session: number, serial: number): void;
  _nuocad_run(session: number, text: number, length: number, buffers: number, count: number, deadlineMs: number): number;
  _nuocad_reply_free(reply: number): void;
  _nuocad_build_info(): number;
  _nk_debug_area(): number;
  _nk_debug_length(): number;
  _nk_memory_used(): number;
}

/** The start function of the module's JavaScript file. */
export type StartModule = (options?: object) => Promise<unknown>;

/** Where the module's code comes from, when not from beside its JavaScript file. */
export interface ModuleSource {
  /** Compiled already, or compiling. */
  readonly module?: Promise<WebAssembly.Module> | WebAssembly.Module;
}

export type AnswerTo<R extends Request> = Answers[R["op"]];
export type KernelResult<T> = ({ readonly ok: true } & Done<T>) | { readonly ok: false; readonly failure: Failure };

/** How an instance ended. */
export interface Crash {
  /** The engine's word for it: "unreachable", "memory access out of bounds". */
  readonly message: string;
  /** Where in the module, as the engine gives it: offsets that the module's symbols file gives names. */
  readonly stack: string;
  readonly debug: DebugArea | null;
}

/** An address in the module's memory. WebAssembly gives it as a signed number, which is negative past 2 GB. */
const place = (at: number): number => at >>> 0;

export class KernelInstance {
  readonly build: BuildInfo;
  private ended: Crash | null = null;
  /** Of the one that never moves: read once, it can still be found after a trap. */
  private readonly debugAt: number;
  private readonly debugLength: number;

  private constructor(private readonly module: KernelModule) {
    if (module._nuocad_start() !== 0) throw new Error("the kernel module did not start");
    this.debugAt = place(module._nk_debug_area());
    this.debugLength = module._nk_debug_length();
    this.build = JSON.parse(this.reply(module._nuocad_build_info()).text) as BuildInfo;
  }

  static async load(start: StartModule, source: ModuleSource = {}): Promise<KernelInstance> {
    const { module: compiled } = source;
    // Emscripten's instantiateWasm answers through a callback and hears of no failure, so the load is raced against one.
    let fail: (e: unknown) => void = () => undefined;
    const failed = new Promise<never>((_, reject) => (fail = reject));
    const given = compiled && {
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
        Promise.resolve(compiled).then(async (m) => done(await WebAssembly.instantiate(m, imports), m)).catch(fail);
        return {};
      },
    };
    // The module writes nothing to standard output: where an agent's server runs, that is its protocol's stream.
    const module = await Promise.race([failed, start({ ...given, print: () => undefined })]);
    return new KernelInstance(module as KernelModule);
  }

  /** How the instance ended; null while it runs. */
  get crash(): Crash | null {
    return this.ended;
  }

  get memoryBytes(): number {
    return this.module.wasmMemory.buffer.byteLength;
  }

  /** Bytes of its memory that the instance has taken so far. What it frees stays taken, so this is the most it ever needed. */
  get memoryTaken(): number {
    return this.alive(() => place(this.module._nk_memory_used())) ?? this.memoryBytes;
  }

  /** What the instance noted of its last calls. It can be read after a crash. */
  debugArea(): DebugArea | null {
    return readDebugArea(this.module.wasmMemory.buffer, this.debugAt, this.debugLength);
  }

  /** The least that crosses into the module and back. */
  emptyCall(): void {
    if (!this.ended) this.module._nk_debug_length();
  }

  /** Takes memory in the instance and answers what frees it: for tests that an answer does not depend on where the module's
   *  memory places a shape. */
  reserve(length: number): () => void {
    const at = this.alive(() => place(this.module._nuocad_alloc(length)));
    return () => {
      if (at) this.alive(() => this.module._nuocad_free(at, length));
    };
  }

  /** A session of its own. With `trace` it keeps every request, so that a failure can be reproduced after a trap too; that
   *  holds on to every file it was given. */
  open({ trace = false } = {}): KernelSession {
    return new KernelSession(this, this.alive(() => this.module._nuocad_open()) ?? 0, trace ? new Trace() : null);
  }

  /** @internal */
  run(session: number, text: Uint8Array, buffers: readonly Uint8Array[], deadlineMs: number): { readonly text: string; readonly buffers: readonly Part[] } | "noMemory" | null {
    return this.alive(() => {
      const m = this.module, given: [at: number, length: number][] = [];
      const give = (bytes: Uint8Array): number => {
        const at = place(m._nuocad_alloc(bytes.length));
        if (at) given.push([at, bytes.length]);
        // The memory is asked for anew: taking more of it may have replaced its buffer.
        if (at) new Uint8Array(m.wasmMemory.buffer, at, bytes.length).set(bytes);
        return at;
      };
      const at = give(text), places = buffers.map((b) => [give(b), b.length] as const);
      const list = places.length ? give(new Uint8Array(new Uint32Array(places.flat()).buffer)) : 0;
      if (!at || (places.length && !list) || places.some(([p]) => !p)) {
        for (const [p, n] of given) m._nuocad_free(p, n);
        return "noMemory";
      }
      const reply = m._nuocad_run(session, at, text.length, list, places.length, deadlineMs);
      if (list) m._nuocad_free(list, 8 * places.length);
      return this.reply(reply);
    });
  }

  /** Ends the instance: a fault in the kernel left a session half changed, so what the instance holds can't be trusted.
   *  @internal */
  end(message: string): void {
    this.ended ??= { message, stack: "", debug: this.debugArea() };
  }

  /** @internal */
  release(session: number, serial: number): void {
    this.alive(() => this.module._nuocad_release(session, serial));
  }

  /** @internal */
  close(session: number): void {
    this.alive(() => this.module._nuocad_close(session));
  }

  /** Copies an answer out of the module and frees it there. */
  private reply(given: number): { readonly text: string; readonly buffers: readonly Part[] } {
    const memory = this.module.wasmMemory.buffer, at = place(given);
    const [parts, count] = new Uint32Array(memory, at, 2) as unknown as [number, number];
    const words = new Uint32Array(memory, parts, 3 * count);
    const copy = (i: number) => memory.slice(words[3 * i]!, words[3 * i]! + words[3 * i + 1]!);
    const text = new TextDecoder().decode(copy(0));
    const buffers: Part[] = [];
    for (let i = 1; i < count; i++) {
      const kind = words[3 * i + 2], bytes = copy(i);
      buffers.push(kind === 2 ? new Float32Array(bytes) : kind === 3 ? new Uint32Array(bytes) : kind === 4 ? new Float64Array(bytes) : new Uint8Array(bytes));
    }
    this.module._nuocad_reply_free(at);
    return { text, buffers };
  }

  /** Runs `f` unless the instance has ended; null when it has, or ends in `f`. The module lets no exception out, so
   *  whatever comes out is the end of it: a trap, or a stack that ran over. */
  private alive<T>(f: () => T): T | null {
    if (this.ended) return null;
    try {
      return f();
    } catch (e) {
      const { message, stack } = e instanceof Error ? e : new Error(String(e));
      this.ended = { message, stack: stack ?? "", debug: this.debugArea() };
      return null;
    }
  }
}

export class KernelSession {
  private closed = false;
  private readonly after = new WeakSet<Failure>();

  constructor(private readonly instance: KernelInstance, private readonly id: number, readonly trace: Trace | null = null) {}

  get build(): BuildInfo {
    return this.instance.build;
  }

  /** Whether `failure` came of a request it was asked after it was closed. */
  isLate(failure: Failure): boolean {
    return this.after.has(failure);
  }

  /** Runs one operation. `input` is what a crash says it was given. */
  run<R extends Request>(request: R, budget: Budget = {}, input = ""): KernelResult<AnswerTo<R>> {
    // What an instance is asked after its end does nothing, and the trace stays the way to the crash.
    const had = this.instance.crash, result = this.untraced(request, budget, input);
    if (had) return result;
    if (!this.closed) this.trace?.ran(request, budget, result);
    else if (!result.ok) this.after.add(result.failure);
    return result;
  }

  /** The same, and the trace does not hear of it.
   *  @internal */
  untraced<R extends Request>(request: R, budget: Budget = {}, input = ""): KernelResult<AnswerTo<R>> {
    const had = this.instance.crash;
    if (had) return this.failed(request, { type: "crashed", retried: false }, `the OCCT module trapped earlier (${had.message}); restart the process before building again`, "module state");
    const given = written(request);
    if ("broken" in given) return this.failed(request, { type: "refused", refusal: "input" }, `every number must be finite, and ${given.broken} is not`, input);
    // To the module a negative number is no deadline, and a caller's time that has run out is one.
    const deadlineMs = budget.deadlineMs === undefined ? -1 : Math.max(0, budget.deadlineMs);
    const answer = this.instance.run(this.id, new TextEncoder().encode(given.text), given.buffers, deadlineMs);
    if (answer === "noMemory") return this.failed(request, { type: "outOfMemory" }, "the kernel has not enough memory for the request", input);
    if (!answer) return this.failed(request, { type: "crashed", retried: false }, this.instance.crash!.message, input);
    const result = JSON.parse(answer.text) as KernelResult<AnswerTo<R>>;
    if (!result.ok && result.failure.kind.type === "internal" && result.failure.kind.unusable) this.instance.end(result.failure.detail);
    return result.ok && answer.buffers.length ? { ...result, value: withBuffers(result.value, answer.buffers) } : result;
  }

  /** Frees a body of this session. Another session's stays, and one of a crashed instance is left as it is. */
  release(body: BodyId): void {
    if (body.session !== this.id) return;
    if (!this.instance.crash) this.trace?.released(body);
    this.instance.release(body.session, body.serial);
  }

  /** Frees the session's bodies. */
  close(): void {
    this.closed = true;
    this.instance.close(this.id);
  }

  /** A refusal in the client's own words: of what a request can't hold, which the module never sees. */
  refusal(operation: string, detail: string, input: string): Failure {
    return this.failed({ op: operation }, { type: "refused", refusal: "input" }, detail, input).failure;
  }

  private failed(request: { readonly op: string }, kind: FailureKind, detail: string, input: string): { readonly ok: false; readonly failure: Failure } {
    const area = this.instance.crash?.debug;
    const debug: DebugRecord = {
      call: null,
      panic: null,
      stages: [],
      attempts: [],
      checks: [],
      given: [],
      built: null,
      messages: area ? [...area.notes, ...area.calls.slice(-1).map((c) => ({ ...c, text: `last call into the C++ side: ${c.text ?? "being written"}` }))].map((n) => n.text ?? "a note that was being written") : [],
      memoryBytes: this.instance.memoryBytes,
      liveBodies: null,
      build: this.instance.build.id,
    };
    return { ok: false, failure: { operation: request.op, kind, detail, input, debug } };
  }
}
