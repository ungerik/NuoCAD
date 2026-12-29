// The sketch solver's file seen from JavaScript (src/kernel/client/sketch.ts) and SketchSolver over it
// (src/sketch/kernel-solver.ts), with stand-ins for the file: building the real one needs cargo, and
// scripts/kernel/lane-sketch.sh runs it (scripts/kernel/sketch/requests.ts).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readReproduction, SketchKernel, writeReproduction, type Instantiate } from "../src/kernel/client/sketch.js";
import type { Failure, FailureKind } from "../src/kernel/generated/api.js";
import type { SketchBuildInfo, SketchRequest, SolveSketch } from "../src/kernel/generated/sketch.js";
import { KernelSolver, requestSketch } from "../src/sketch/kernel-solver.js";
import { addCircle, addConstraint, addLine, addLineAt, addPoint, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import { applyPattern } from "../src/ops/sketchpattern.js";
import { SolverCrashed, SolverRestarting } from "../src/sketch/solver.js";

const BUILD: SketchBuildInfo = { id: "0123456789abcdef", solver: "a commit", kernel: "0.0.0", rust: "1.101", flags: "" };
type Solve = { op: "solveSketch" } & SolveSketch;
const EMPTY: Solve = { op: "solveSketch", sketch: { points: [], curves: [], constraints: [] } };
const DEBUG = { call: null, panic: null, stages: [], attempts: [], checks: [], given: [], built: null, messages: [], memoryBytes: 65536, liveBodies: null, build: BUILD.id };

/** An instance as the file is one: its text goes through its memory, by address and length. `answer` gets each request;
 *  what it throws is a trap. `panicked` is what the panic left written, `asked` what the instance says when it is asked. */
function instance(answer: (request: SketchRequest, memory: WebAssembly.Memory) => unknown, { panicked, asked }: { panicked?: unknown; asked?: () => unknown } = {}): WebAssembly.Instance {
  const memory = new WebAssembly.Memory({ initial: 1 });
  /** Puts a text at `at` + 8, and its address and length at `at`. */
  const say = (at: number, text: string) => {
    const bytes = new TextEncoder().encode(text);
    new Uint8Array(memory.buffer, at + 8, bytes.length).set(bytes);
    new Uint32Array(memory.buffer, at, 2).set([at + 8, bytes.length]);
    return at;
  };
  const CRASH = 8, ROOM = 16384, TEXT = 32768;
  const exports = {
    memory,
    start: () => CRASH,
    build: () => say(TEXT, JSON.stringify(BUILD)),
    room: () => ROOM,
    run: (at: number, length: number) => {
      const request = JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, at, length).slice())) as SketchRequest;
      try {
        return say(TEXT, JSON.stringify(answer(request, memory)));
      } catch (e) {
        if (panicked) say(CRASH, JSON.stringify(panicked));
        throw e;
      }
    },
    record: () => {
      if (!asked) throw new WebAssembly.RuntimeError("unreachable");
      return say(TEXT, JSON.stringify(asked()));
    },
  };
  return { exports } as unknown as WebAssembly.Instance;
}

const module = {} as WebAssembly.Module;
/** A kernel whose instances are, one after the other, `instances`; an error is a start that fails. */
async function kernelOf(...instances: (WebAssembly.Instance | Error)[]): Promise<SketchKernel & { starts: () => number }> {
  let n = 0;
  const instantiate: Instantiate = async () => {
    const next = instances[Math.min(n++, instances.length - 1)]!;
    if (next instanceof Error) throw next;
    return next;
  };
  return Object.assign(await SketchKernel.load(module, instantiate), { starts: () => n });
}
const trap = () => {
  throw new WebAssembly.RuntimeError("unreachable");
};
const done = (value: unknown) => ({ ok: true, value, history: { generated: "unknown", modified: "unknown", deleted: "unknown", faces: [] }, notices: [], spent: { ms: 0, stages: [], asked: null } });

describe("the sketch solver's file", () => {
  it("hands a request over and its answer back, also when the memory grows meanwhile", async () => {
    const seen: SketchRequest[] = [];
    const kernel = await kernelOf(instance((request, memory) => (seen.push(request), memory.grow(1), done("ümlaut"))));
    const request: Solve = { ...EMPTY, sketch: { ...EMPTY.sketch, points: [{ id: "pä", pos: [1 / 3, -1e-300], fixed: false }] } };
    expect(kernel.run(request)).toEqual(done("ümlaut"));
    expect(kernel.run(request)).toEqual(done("ümlaut"));
    expect(seen).toEqual([request, request]);
    expect(kernel.memoryBytes).toBe(3 * 65536);
    expect(kernel.build).toEqual(BUILD);
  });

  it("makes a crash a failure with the panic's record, and starts again", async () => {
    const panicked = { ...DEBUG, panic: { message: "index out of bounds", place: "solve.rs:7" }, attempts: [{ what: "as it stands", outcome: "running" }] };
    const kernel = await kernelOf(instance(trap, { panicked }), instance(() => done(2)));
    const crash = kernel.run(EMPTY);
    expect(crash).toMatchObject({ ok: false, failure: { operation: "solveSketch", kind: { type: "crashed", retried: false }, input: "0 points, 0 curves, 0 constraints, 0 offsets", debug: { panic: panicked.panic, attempts: panicked.attempts, memoryBytes: 65536 } } });
    expect(!crash.ok && crash.failure.detail).toContain("index out of bounds");
    expect(!crash.ok && crash.failure.debug.messages[0]).toBe("unreachable");
    // It is asked nothing before the fresh instance runs, and answers by name.
    expect(kernel.memoryBytes).toBeNull();
    expect(kernel.run(EMPTY)).toMatchObject({ ok: false, failure: { kind: { type: "refused", refusal: "restarting" } } });
    await kernel.settled();
    expect(kernel.run(EMPTY)).toEqual(done(2));
    expect([kernel.crashes, kernel.starts()]).toEqual([1, 2]);
  });

  it("asks the instance itself where no panic wrote a record, and does without where it does not answer", async () => {
    const attempts = [{ what: "as near as the constraints let it", outcome: "running" }];
    const asked = await kernelOf(instance(trap, { asked: () => ({ ...DEBUG, attempts }) }));
    expect(asked.run(EMPTY)).toMatchObject({ failure: { kind: { type: "crashed" }, debug: { attempts, panic: null } } });
    const silent = await kernelOf(instance(trap));
    expect(silent.run(EMPTY)).toMatchObject({ failure: { kind: { type: "crashed" }, detail: "the sketch solver crashed (unreachable)", debug: { attempts: [], build: BUILD.id } } });
  });

  it("tries a start that failed again with the next request", async () => {
    const kernel = await kernelOf(instance(trap), new Error("no memory"), instance(() => done(3)));
    kernel.run(EMPTY);
    await kernel.settled();
    expect(kernel.starts()).toBe(2);
    expect(kernel.run(EMPTY)).toMatchObject({ failure: { kind: { refusal: "restarting" } } });
    // The start that is under way is the only one.
    expect(kernel.run(EMPTY)).toMatchObject({ failure: { kind: { refusal: "restarting" } } });
    await kernel.settled();
    expect(kernel.starts()).toBe(3);
    expect(kernel.run(EMPTY)).toEqual(done(3));
  });

  it("refuses a number that is none by its place, without asking the file", async () => {
    let asked = 0;
    const kernel = await kernelOf(instance(() => (asked++, done(1))));
    const at = (pos: [number, number]): Solve => ({ ...EMPTY, sketch: { ...EMPTY.sketch, points: [{ id: "p1", pos: [0, 0], fixed: true }, { id: "p2", pos, fixed: false }] } });
    expect(kernel.run(at([0, NaN]))).toMatchObject({ failure: { kind: { type: "refused", refusal: "input" }, detail: "p2.pos.1 (NaN) is not a finite number" } });
    expect(kernel.run({ ...EMPTY, solved: { points: {}, radii: { c1: Infinity }, values: {} } })).toMatchObject({ failure: { detail: "solved.radii.c1 (Infinity) is not a finite number" } });
    expect(asked).toBe(0);
    // A null that belongs there is none of them, nor is an id that reads like one.
    const copies: Solve = { ...EMPTY, sketch: { ...EMPTY.sketch, points: [{ id: "null", pos: [0, 0], fixed: false }], offsets: [{ sources: [{ curve: "l1", forward: true }], copies: [null], distance: 1, closed: false }] } };
    expect(kernel.run(copies).ok).toBe(true);
  });

  it("saves a failure with everything its answer depends on, and reads such a file only", async () => {
    const kernel = await kernelOf(instance(trap));
    const crash = kernel.run(EMPTY);
    if (crash.ok) throw new Error("no crash");
    const file = kernel.reproduction(EMPTY, crash.failure);
    expect(readReproduction(writeReproduction(file))).toEqual({ format: "nuocad-sketch-reproduction", version: 1, build: BUILD, request: EMPTY, failure: crash.failure });
    // JSON has no word for a number that is none: the file has one, and fails the same way.
    const odd: Solve = { ...EMPTY, solved: { points: { a: [NaN, 1] }, radii: { c: Infinity, d: -Infinity }, values: {} } };
    expect(readReproduction(writeReproduction({ ...file, request: odd })).request).toEqual(odd);
    expect(() => readReproduction("null")).toThrow("not a reproduction file");
    expect(() => readReproduction('{"format":"nuocad"}')).toThrow("not a reproduction file");
    expect(() => readReproduction(JSON.stringify({ ...file, version: 2 }))).toThrow("version 2");
  });
});

/** A line from (0, 0) to (30, 1) whose start is fixed and whose end is 30 to the right, and a circle of radius 5. */
function drawn(right = 30): SketchModel {
  const m = emptySketch(), a = addPoint(m, [0, 0], "a", true).id, b = addPoint(m, [30, 1], "b").id;
  addLine(m, a, b, false, "l1");
  addCircle(m, { pos: [50, 0] }, 5, "c1");
  addConstraint(m, { kind: "distance_x", a, b, value: right });
  return m;
}
const failure = (kind: FailureKind, detail = "why"): Failure => ({ operation: "solveSketch", kind, detail, input: "", debug: DEBUG });

/** A solver whose requests are kept in `asked` and answered in turn by `answers`; an answer is a failure, or how far
 *  every point that is not fixed moves up. */
function solverOf(...answers: (Failure | number)[]) {
  const asked: Solve[] = [];
  const kernel = {
    run: (request: SketchRequest) => {
      if (request.op !== "solveSketch") throw new Error(request.op);
      const answer = answers[asked.push(request) - 1]!;
      if (typeof answer !== "number") return { ok: false, failure: answer };
      const { points, curves } = request.sketch;
      return done({ points: points.map((p) => (p.fixed ? p.pos : [p.pos[0], p.pos[1] + answer])), radii: curves.map((c) => (c.type === "circle" ? c.r + answer : null)), dof: 4, redundant: ["k9"] });
    },
    reproduction: (request: SketchRequest, failed: Failure) => ({ format: "nuocad-sketch-reproduction", version: 1, build: BUILD, request, failure: failed }),
  };
  return { asked, solver: new KernelSolver(kernel as unknown as SketchKernel) };
}

describe("SketchSolver over the sketch solver's file", () => {
  it("asks for what holds the sketch, and writes positions and radii back", () => {
    const m = drawn();
    addConstraint(m, { kind: "radius", curve: "c1", value: 5 }, true);
    const { asked, solver } = solverOf(2);
    expect(solver.solve(m)).toEqual({ status: "ok", dof: 4, redundant: ["k9"], conflicting: [], solver: "solidcraft" });
    expect(asked[0]!.sketch.constraints.map((c) => c.kind.kind)).toEqual(["distance_x"]);
    expect(Object.keys(asked[0]!)).toEqual(["op", "sketch"]);
    expect([pointById(m, "a").pos, pointById(m, "b").pos]).toEqual([[0, 0], [30, 3]]);
    expect(m.curves.find((c) => c.id === "c1")).toMatchObject({ r: 7 });
    // The dimension that only measures says what is there now.
    expect(m.constraints.at(-1)!.kind).toMatchObject({ value: 7 });
  });

  it("leaves pattern copies nothing refers to out, places them after, and brings one that is dragged in", () => {
    const m = drawn();
    applyPattern("sketch.pattern.rectangular", { entities: ["c1"], dir: [1, 0], count: 3, spacing: 20 }, m);
    const copies = m.curves.slice(2), centre = (copies[0] as { center: string }).center;
    expect(copies).toHaveLength(2);
    const free = solverOf(2);
    free.solver.solve(m, { hold: ["a", centre] });
    expect(free.asked[0]!.sketch.curves.map((c) => c.id)).toEqual(["l1", "c1"]);
    expect(free.asked[0]!.hold).toEqual(["a"]);
    expect(copies.map((c) => (c as { r: number }).r)).toEqual([7, 7]);
    expect(pointById(m, centre).pos).toEqual([70, 2]);
    const dragged = solverOf(0);
    dragged.solver.solve(m, { toward: { points: [[centre, [80, 0]]] } });
    expect(dragged.asked[0]!.sketch.points.map((p) => p.id)).toContain(centre);
    expect(dragged.asked[0]!.toward).toEqual({ points: [[centre, [80, 0]]], radii: [] });
    // A line grabbed between its ends is there itself, not its ends alone.
    applyPattern("sketch.pattern.rectangular", { entities: ["l1"], dir: [0, 1], count: 2, spacing: 20 }, m);
    const copy = m.curves.at(-1)! as { id: string; start: string; end: string }, grabbed = { line: copy.id, spot: [0.5, 0] as [number, number] };
    const pulled = solverOf(0);
    pulled.solver.solve(m, { toward: { points: [[copy.start, [0, 25]], [copy.end, [30, 26]]], grabbed } });
    expect(pulled.asked[0]!.sketch.curves.map((c) => c.id)).toContain(copy.id);
    expect(pulled.asked[0]!.toward!.grabbed).toEqual(grabbed);
  });

  it("starts from the last solved state where the sketch does not solve as it stands", () => {
    const conflict = failure({ type: "notBuilt", alerts: [{ code: "conflict", parts: [], constraints: ["k1", "k1"] }] }), last = drawn(20);
    pointById(last, "b").pos = [0, 30];
    let looked = 0;
    const solved = () => (looked++, last);
    const m = drawn(), { asked, solver } = solverOf(conflict, 1);
    expect(solver.solve(m, { solved }).status).toBe("ok");
    expect(asked[1]).toEqual({ ...asked[0], solved: { points: Object.fromEntries(last.points.map((p) => [p.id, p.pos])), radii: { c1: 5 }, values: { k1: 20 } } });
    expect(pointById(m, "b").pos).toEqual([30, 2]);
    // It is looked up only then, and what the sketch as it stands failed for is what is said.
    solverOf(1).solver.solve(drawn(), { solved });
    expect(looked).toBe(1);
    const both = solverOf(conflict, failure({ type: "notBuilt", alerts: [{ code: "conflict", parts: [], constraints: ["k2"] }] }));
    expect(both.solver.solve(drawn(), { solved })).toMatchObject({ status: "failed", dof: -1, conflicting: ["k1"] });
    // Without such a state, and while something is held or dragged, it is one question.
    for (const options of [{ solved: () => undefined }, { solved, hold: ["b"] }, { solved, holdRadii: ["c1"] }, { solved, toward: { points: [["b", [1, 1]]] as const } }]) {
      const one = solverOf(conflict);
      expect(one.solver.solve(drawn(), options).status).toBe("failed");
      expect(one.asked).toHaveLength(1);
    }
  });

  it("tries again from beside the line where a circle to be tangent to it has its centre on it", () => {
    const m = emptySketch(), wall = addLineAt(m, { pos: [0, 0] }, { pos: [40, 0] }), hole = addCircle(m, { pos: [20, 0] }, 5);
    addConstraint(m, { kind: "tangent", a: wall.id, b: hole.id });
    const last = { solved: () => m }, stuck = failure({ type: "notBuilt", alerts: [] }, "no way found");
    const { asked, solver } = solverOf(stuck, stuck, stuck);
    expect(solver.solve(structuredClone(m), last).status).toBe("failed");
    // As it stands, a hair to the line's left, then from the last solved state.
    expect(asked.map((a) => a.sketch.points.find((p) => p.id === hole.center)!.pos[1])).toEqual([0, 1e-6, 0]);
    expect(asked[2]!.solved).toBeDefined();
    // The centre held, the line goes the other way instead.
    const held = structuredClone(m);
    held.points = held.points.map((p) => (p.id === hole.center ? { ...p, fixed: true } : p));
    const other = solverOf(stuck, stuck);
    other.solver.solve(held);
    expect(["start", "end"].map((e) => other.asked[1]!.sketch.points.find((p) => p.id === wall[e as "start"])!.pos[1])).toEqual([-1e-6, -1e-6]);
  });

  it("reports what the solver does not take with its reason, and throws what says nothing of the sketch", () => {
    const m = drawn(), before = structuredClone(m);
    expect(solverOf(failure({ type: "refused", refusal: "unsupported" }, "too large")).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: "too large" });
    expect(solverOf(failure({ type: "notBuilt", alerts: [] }, "no way found")).solver.solve(m)).toMatchObject({ status: "failed", conflicting: [], reason: "no way found" });
    expect(() => solverOf(failure({ type: "refused", refusal: "restarting" })).solver.solve(m)).toThrow(SolverRestarting);
    expect(() => solverOf(failure({ type: "refused", refusal: "missing" })).solver.solve(m)).toThrow(RangeError);
    const crash = failure({ type: "crashed", retried: false }, "it crashed"), { solver } = solverOf(crash, crash);
    expect(solver.crash).toBeNull();
    expect(() => solver.solve(m)).toThrow(SolverCrashed);
    expect(() => solver.solve(m)).toThrow(/^it crashed; undo the last change.*sketch\.solver_report/);
    expect(solver.crash).toMatchObject({ count: 2, what: "it crashed" });
    expect(readReproduction(solver.crash!.file).request).toEqual({ op: "solveSketch", sketch: requestSketch(m) });
    expect(m).toEqual(before);
  });
});

describe("the crate that answers the sketch requests", () => {
  it("is at the ledger's pin, and built from the source at that commit with NuoCAD's patches (docs/solidcraft-porting-guide.md §13.4)", () => {
    const read = (f: string) => readFileSync(path.resolve(import.meta.dirname, "..", f), "utf8");
    const { pin } = JSON.parse(read("docs/solidcraft-port-ledger.json")) as { pin: string };
    expect(read("kernel/sketch/Cargo.toml")).toContain(`rev = "${pin}"`);
    // Without this cargo would build the commit as it is, without the patches, and the lock file would name it.
    expect(read("kernel/wasm-sketch/Cargo.toml")).toContain('solidcraft-sketch = { path = "../build/solidcraft/crates/sketch" }');
    expect(read("kernel/wasm-sketch/Cargo.lock")).not.toContain("git+");
  });
});
