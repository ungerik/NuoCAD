// SPDX-License-Identifier: MIT OR Apache-2.0
//
// The sketch solver's file from JavaScript. A request goes in as JSON and comes back the same way (kernel/wasm-sketch is
// the other side), and nothing is kept between two requests.
//
// A trap ends the instance: what its memory holds can no longer be trusted. The request it happened in answers `crashed`,
// and is not asked again, as the same request would trap again. A fresh instance of the compiled file is started at once, so
// that the next request is answered; where that does not succeed, requests answer `refused` with `restarting`.

import type { DebugRecord, Done, Failure, FailureKind } from "../generated/api.js";
import type { SketchAnswers, SketchBuildInfo, SketchReproduction, SketchRequest } from "../generated/sketch.js";

export type SketchResult<T> = ({ readonly ok: true } & Done<T>) | { readonly ok: false; readonly failure: Failure };
export type SketchAnswerTo<R extends SketchRequest> = SketchAnswers[R["op"]];

/** What the file exports. An address is a signed number, which is negative past 2 GB. */
interface Exports {
  readonly memory: WebAssembly.Memory;
  start(): number;
  room(length: number): number;
  run(at: number, length: number): number;
  record(): number;
  build(): number;
}

/** Starts an instance of a compiled file, at once or when it can. */
export type Instantiate = (module: WebAssembly.Module, imports: WebAssembly.Imports) => WebAssembly.Instance | Promise<WebAssembly.Instance>;

/** At once: it takes a fraction of a millisecond, and a page may do so with a file below 8 MB. */
const atOnce: Instantiate = (module, imports) => new WebAssembly.Instance(module, imports);

/** A running instance. */
class Running {
  private readonly crashAt: number;
  readonly build: SketchBuildInfo;

  constructor(private readonly exports: Exports) {
    this.crashAt = exports.start();
    this.build = JSON.parse(this.text(exports.build())) as SketchBuildInfo;
  }

  get memoryBytes(): number {
    return this.exports.memory.buffer.byteLength;
  }

  /** The answer to a request, both as JSON. Whatever is thrown is the end of the instance: a trap, or a stack that ran out. */
  run(request: string): string {
    const bytes = new TextEncoder().encode(request);
    const at = this.exports.room(bytes.length);
    // The memory is asked for anew each time: taking more of it replaces its buffer.
    new Uint8Array(this.exports.memory.buffer, at >>> 0, bytes.length).set(bytes);
    return this.text(this.exports.run(at, bytes.length));
  }

  /** What the instance says of the request that ended it: written by the panic, or asked for, which an instance whose stack
   *  ran out may not answer any more. */
  lastRecord(): DebugRecord | null {
    for (const at of [() => this.crashAt, () => this.exports.record()]) {
      try {
        const text = this.text(at());
        if (text) return JSON.parse(text) as DebugRecord;
      } catch {
        // The next way, or none.
      }
    }
    return null;
  }

  /** The text whose address and length stand at `at`. */
  private text(at: number): string {
    const memory = this.exports.memory.buffer;
    const [from, length] = new Uint32Array(memory, at >>> 0, 2) as unknown as [number, number];
    // A copy: the text decoder takes no view of a memory that can grow.
    return length ? new TextDecoder().decode(new Uint8Array(memory, from, length).slice()) : "";
  }
}

export class SketchKernel {
  readonly build: SketchBuildInfo;
  /** Set while a fresh instance starts, where that takes time. */
  private starting: Promise<void> | null = null;
  /** How many instances a crash has ended. */
  crashes = 0;

  private constructor(private readonly module: WebAssembly.Module, private readonly instantiate: Instantiate, private running: Running | null) {
    this.build = running!.build;
  }

  /** Starts the compiled file. */
  static async load(module: WebAssembly.Module, instantiate: Instantiate = atOnce): Promise<SketchKernel> {
    return new SketchKernel(module, instantiate, await SketchKernel.start(module, instantiate));
  }

  private static start(module: WebAssembly.Module, instantiate: Instantiate): Running | Promise<Running> {
    const running = ({ exports }: WebAssembly.Instance) => new Running(exports as unknown as Exports);
    const started = instantiate(module, { nuocad: { now: () => performance.now() } });
    return started instanceof Promise ? started.then(running) : running(started);
  }

  /** The instance's memory, in bytes; null while there is none. */
  get memoryBytes(): number | null {
    return this.running?.memoryBytes ?? null;
  }

  /** Settles once the start that is under way has come to an end, well or not. */
  async settled(): Promise<void> {
    await this.starting;
  }

  /** Answers a request. It throws nothing: a crash is a failure like any other. */
  run<R extends SketchRequest>(request: R): SketchResult<SketchAnswerTo<R>> {
    // A start that failed is tried again by the next request.
    if (!this.running && !this.starting) this.restart();
    if (!this.running) {
      return this.failed(request, { type: "refused", refusal: "restarting" }, "the sketch solver crashed and is starting again; try the step again");
    }
    const text = JSON.stringify(request);
    // JSON has no word for a number that is none, and writes null.
    const odd = text.includes("null") ? notFinite(request) : null;
    if (odd) return this.failed(request, { type: "refused", refusal: "input" }, `${odd} is not a finite number`);
    try {
      return JSON.parse(this.running.run(text)) as SketchResult<SketchAnswerTo<R>>;
    } catch (thrown) {
      const { message, stack } = thrown instanceof Error ? thrown : new Error(String(thrown));
      const record = this.running.lastRecord(), memoryBytes = this.running.memoryBytes;
      this.crashes++;
      this.running = null;
      this.restart();
      const debug = { ...(record ?? this.record()), memoryBytes, messages: [message, ...(stack ? [stack] : [])] };
      return this.failed(request, { type: "crashed", retried: false }, `the sketch solver crashed (${record?.panic?.message ?? message})`, debug);
    }
  }

  /** The failed request for a file (writeReproduction): the same build answers it with the same failure. */
  reproduction(request: SketchRequest, failure: Failure): SketchReproduction {
    return { format: REPRODUCTION, version: 1, build: this.build, request, failure };
  }

  private restart(): void {
    try {
      const started = SketchKernel.start(this.module, this.instantiate);
      if (started instanceof Running) this.running = started;
      else {
        this.starting = started.then(
          (running) => {
            this.running = running;
            this.starting = null;
          },
          () => {
            this.starting = null;
          },
        );
      }
    } catch {
      // No memory for it, say: `running` stays null.
    }
  }

  private record(): DebugRecord {
    return { call: null, panic: null, stages: [], attempts: [], checks: [], given: [], built: null, messages: [], memoryBytes: this.memoryBytes ?? 0, liveBodies: null, build: this.build.id };
  }

  private failed(request: SketchRequest, kind: FailureKind, detail: string, debug: DebugRecord = this.record()): { readonly ok: false; readonly failure: Failure } {
    return { ok: false, failure: { operation: request.op, kind, detail, input: inShort(request), debug } };
  }
}

const REPRODUCTION = "nuocad-sketch-reproduction";

/** A reproduction as the text of its file. A number that is none, for which JSON has no word, is named in an object. */
export function writeReproduction(file: SketchReproduction): string {
  return JSON.stringify(file, (_, v: unknown) => (typeof v === "number" && !Number.isFinite(v) ? { notFinite: String(v) } : v));
}

/** The reproduction of a file's text; throws a sentence for a file that is none. */
export function readReproduction(text: string): SketchReproduction {
  const file = JSON.parse(text, (_, v: { notFinite?: unknown } | null) => (typeof v?.notFinite === "string" ? Number(v.notFinite) : v)) as Partial<SketchReproduction> | null;
  if (file?.format !== REPRODUCTION) throw new Error("not a reproduction file of NuoCAD's sketch solver");
  if (file.version !== 1) throw new Error(`a reproduction file of version ${file.version}, which this NuoCAD does not read`);
  return file as SketchReproduction;
}

/** What a request was given, as the file itself says it (kernel/sketch/src/lib.rs in_short). */
function inShort(request: SketchRequest): string {
  if (request.op === "crashSketch") return "";
  if (request.op === "solveWires") return `${request.wires.length} 3D curves, ${request.constraints.length} constraints, ${request.moves?.length ?? 0} moves`;
  const { points, curves, constraints, offsets } = request.sketch;
  return `${points.length} points, ${curves.length} curves, ${constraints.length} constraints, ${offsets?.length ?? 0} offsets`;
}

/** Where in `value` the first number that is none is, by its keys and, where it has one, the id of what it belongs to. */
function notFinite(value: unknown, at = ""): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? null : `${at || "the request"} (${value})`;
  if (value === null || typeof value !== "object") return null;
  const { id } = value as { id?: unknown };
  const own = typeof id === "string" ? id : at;
  for (const [key, v] of Object.entries(value)) {
    const found = notFinite(v, own ? `${own}.${key}` : key);
    if (found) return found;
  }
  return null;
}
