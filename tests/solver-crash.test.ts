// The sketch solver's file crashing and loading, seen from the design and from the app's end (src/kernel/client/sketch.ts,
// src/sketch/load-solver.ts). The crash is a real one: the file panics when it is asked to (`crashSketch`), and here it is
// asked in the place of a solve. What the file's own memory does then is scripts/kernel/sketch/requests.ts's.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compileWasm } from "../src/kernel/client/compile.js";
import { readReproduction, SketchKernel, type Instantiate } from "../src/kernel/client/sketch.js";
import type { Sketch } from "../src/kernel/generated/sketch.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/lib/mcp-server.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { serveLoading, type WorkerScope } from "../src/runtime/answer.js";
import { RuntimeClient, type Transport } from "../src/runtime/client.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { KernelSolver } from "../src/sketch/kernel-solver.js";
import { initSketchSolver } from "../src/sketch/load-solver.js";
import { addLineAt, emptySketch } from "../src/sketch/model.js";
import { SolverRestarting } from "../src/sketch/solver.js";
import { SOLVER_FILE } from "../src/sketch/solver-file.js";
import { saveSolverReport } from "../src/ui/solverReport.js";
import * as files from "../src/ui/file.js";
import { useStore } from "../src/ui/store.js";
import { box, converted, documentOf, extrude, outlines, square, XY } from "./solidcraft-support.js";
import { kernel, meta, must } from "./support.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-solver-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let module: WebAssembly.Module;
beforeAll(async () => void (module = await compileWasm(SOLVER_FILE)));

/** A solver on an instance of its own whose next `crashes.due` solves crash it, or those of the sketches `on` names. */
async function fragile(instantiate?: Instantiate, on: (sketch: Sketch) => boolean = () => true) {
  const real = await SketchKernel.load(module, instantiate), crashes = { due: 0 };
  const solver = new KernelSolver({
    run: ((request) => (request.op === "solveSketch" && crashes.due > 0 && on(request.sketch) ? (crashes.due--, real.run({ op: "crashSketch" })) : real.run(request))) as SketchKernel["run"],
    reproduction: (request, failure) => real.reproduction(request, failure),
  });
  return { real, solver, crashes };
}

/** A design with an open sketch of one slanted line. */
function drawing(solver: KernelSolver) {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  const line = must(ops.execute("sketch.line", { points: [[0, 0], [30, 4]] }, meta(ops, "a line"))).created!.curves[0]!;
  return { ops, line, at: () => ops.sketches()[0]!.points.map((p) => p.pos) };
}

describe("a crash of the sketch solver", () => {
  it("refuses the edit that crashed it and leaves the sketch, and the next one is answered, a second time as well", async () => {
    const { real, solver, crashes } = await fragile();
    const { ops, line, at } = drawing(solver);
    const before = at(), revision = ops.revision;
    for (const n of [1, 2]) {
      crashes.due = 1;
      const r = ops.execute("sketch.constraint.horizontal_vertical", { line: line, mode: "horizontal" }, meta(ops, "level"));
      expect(!r.ok && r.error.what).toMatch(/the sketch solver crashed \(a panic on request\); undo the last change, or make it another way.*sketch\.solver_report/);
      expect([real.crashes, ops.revision, at()]).toEqual([n, revision, before]);
      expect(solver.crash).toMatchObject({ count: n });
    }
    must(ops.execute("sketch.constraint.horizontal_vertical", { line: line, mode: "horizontal" }, meta(ops, "level")));
    expect(at().at(-1)![1]).toBeCloseTo(at().at(-2)![1], 9);
  });

  it("costs one sketch of a design that is opened, not the ones after it", async () => {
    const { solver, crashes } = await fragile();
    const { ops, line } = drawing(solver);
    must(ops.execute("sketch.constraint.horizontal_vertical", { line: line, mode: "horizontal" }, meta(ops, "level")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "another")));
    const other = must(ops.execute("sketch.line", { points: [[0, 0], [30, 4]] }, meta(ops, "a line"))).created!.curves[0]!;
    must(ops.execute("sketch.constraint.horizontal_vertical", { line: other, mode: "horizontal" }, meta(ops, "level")));
    crashes.due = 1;
    const opened = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    expect(solver.crash).toMatchObject({ count: 1 });
    const failed = opened.getState().steps.filter((s) => s.status === "failed");
    expect(failed.length).toBeLessThanOrEqual(1);
    expect(opened.sketches()[1]!.points.map((p) => p.pos)).toEqual(ops.sketches()[1]!.points.map((p) => p.pos));
  });

  it("puts a solve off where a fresh instance takes time to start, and tries a start that failed again", async () => {
    let refuse = false;
    const { real, solver, crashes } = await fragile(async (m, imports) => {
      if (refuse) throw new RangeError("no memory");
      return new WebAssembly.Instance(m, imports);
    });
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 3] });
    crashes.due = 1;
    refuse = true;
    expect(() => solver.solve(m)).toThrow("a panic on request");
    await real.settled();
    expect(() => solver.solve(m)).toThrow(SolverRestarting);
    refuse = false;
    await real.settled();
    expect(() => solver.solve(m)).toThrow(SolverRestarting);
    await real.settled();
    expect(solver.solve(m)).toMatchObject({ status: "ok", dof: 4 });
  });
});

describe("a crash while a solidcraft design is converted", () => {
  /** A square of 10 mm with two sides held equal. */
  const held = (name = "Sketch1") => {
    const sketch = outlines(1, XY, square(0, 0, 10));
    (sketch["sketch"] as { constraints: unknown[] }).constraints = [{ id: "k0", type: "equal", a: 0, b: 1 }];
    return { ...sketch, name };
  };
  const plate = extrude(2, 1, { distance: "2" }, "Plate"), cube = box(3, "Cube", [50, 0, 0], [1, 1, 1]);

  it("draws the sketch without its constraints, says why, and builds what follows", async () => {
    // A sketch that crashes the solver does so each time it is solved.
    const { real, solver, crashes } = await fragile(undefined, (s) => s.constraints.length > 0);
    crashes.due = Infinity;
    const { report, volumes } = await converted(documentOf([held(), plate, cube]), solver);
    expect(real.crashes).toBeGreaterThan(0);
    expect(volumes).toEqual({ Plate: expect.closeTo(200, 6), Cube: expect.closeTo(1, 9) });
    expect(report.left_out).toEqual([]);
    expect(report.changed).toEqual([{ feature: "Sketch1", what: expect.stringMatching(/^NuoCAD's sketch solver crashed on it: its 1 constraints/) }]);
  });

  it("leaves out a sketch that crashes it without them too, and only what is made of it", async () => {
    const { real, solver, crashes } = await fragile(undefined, (s) => s.curves.length > 0);
    crashes.due = Infinity;
    const { ops, report, volumes } = await converted(documentOf([held(), plate, cube]), solver);
    expect(real.crashes).toBeLessThan(20);
    expect(volumes).toEqual({ Cube: expect.closeTo(1, 9) });
    expect(ops.sketches()).toEqual([]);
    expect(report.left_out.map((l) => l.feature)).toEqual(["Sketch1", "Extrude2"]);
    expect(report.left_out[0]!.why).toBe("NuoCAD's sketch solver crashed on it; without its constraints it crashed the solver");
  });

  it("waits for a solver that starts again after an earlier crash, and keeps the constraints", async () => {
    let starts = 0;
    const { solver, crashes } = await fragile(async (m, imports) => {
      if (starts++) await new Promise((r) => setTimeout(r, 80));
      return WebAssembly.instantiate(m, imports);
    });
    const m = emptySketch();
    addLineAt(m, { pos: [0, 0] }, { pos: [10, 3] });
    crashes.due = 1;
    expect(() => solver.solve(m)).toThrow("a panic on request");
    expect(() => solver.solve(m)).toThrow(SolverRestarting);
    const { ops, report } = await converted(documentOf([held()]), solver);
    expect(report).toMatchObject({ left_out: [], changed: [] });
    expect(ops.sketches()[0]!.constraints.map((k) => k.kind.kind)).toEqual(["equal"]);
  });

  it("is not taken for one, nor a sketch for too large, because a name in the file says so", async () => {
    // A name that differs in its case only is refused in a sentence that quotes the other.
    for (const name of ["the sketch solver crashed", "the sketch joins 10 unknowns (point coordinates and radii)"]) {
      const { solver, crashes } = await fragile();
      const m = emptySketch();
      addLineAt(m, { pos: [0, 0] }, { pos: [10, 3] });
      crashes.due = 1;
      expect(() => solver.solve(m)).toThrow("a panic on request");
      const { ops, report } = await converted(documentOf([held(name), { ...held(name.toUpperCase()), id: 4 }], { params: [{ name, expression: "1 mm" }] }), solver);
      expect(report.left_out.map((l) => l.type)).toEqual(["parameter"]);
      expect(ops.sketches().map((s) => s.constraints.length)).toEqual([1, 1]);
    }
  });
});

describe("the report of a crash (sketch.solver_report)", () => {
  it("is a file that says what the solver was given, for an agent to read or to write, and there is none before", async () => {
    const { solver, crashes } = await fragile();
    const runtime = new CadRuntime(kernel, solver), ctx = toolContext(runtime);
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir }) });
    const call = (tool: string, params: Record<string, unknown> = {}) => callTool(tools, tool, { id: "sketch.solver_report", params }, ctx);
    expect((await call("read")).structured).toMatchObject({ value: { crashes: 0, what: null, file: null } });
    expect((await call("file", { path: "crash.json" })).structured).toMatchObject({ error: { what: "the sketch solver has not crashed since NuoCAD started, so there is nothing to report" } });
    expect((await call("read", { path: "crash.json" })).structured).toMatchObject({ error: { code: "BadParams" } });

    const m = emptySketch(), line = addLineAt(m, { pos: [0, 0] }, { pos: [10, 3] });
    crashes.due = 1;
    expect(() => solver.solve(m)).toThrow("a panic on request");
    const { value } = (await call("read")).structured as { value: { crashes: number; what: string; file: string } };
    expect(value).toMatchObject({ crashes: 1, what: "the sketch solver crashed (a panic on request)" });
    const file = readReproduction(value.file);
    expect(file).toMatchObject({ request: { op: "solveSketch" }, failure: { kind: { type: "crashed" }, debug: { panic: { message: "a panic on request" } } } });
    expect(file.request.op === "solveSketch" && file.request.sketch.curves.map((c) => c.id)).toEqual([line.id]);
    // The place in the source, and no folder of the computer the file was built on.
    expect(file.failure.debug.panic!.place).toMatch(/^[\w./-]+\.rs:\d+/);
    expect(file.failure.debug.panic!.place.startsWith("/")).toBe(false);

    const written = await call("file", { path: "crash.json" });
    expect(written.structured).toMatchObject({ path: "crash.json", crashes: 1 });
    // It is no export of the design: the design keeps no record of it.
    expect(written.structured).not.toHaveProperty("evidence");
    expect(written.structured).not.toHaveProperty("file");
    expect(fs.readFileSync(path.join(dir, "crash.json"), "utf8")).toBe(value.file);
  });

  it("is saved from the app's Help menu, which says where there is none", async () => {
    const save = vi.spyOn(files, "saveExport").mockResolvedValue({ name: "sketch-solver-report.json", design: 0 });
    const said: string[] = [], { read, say } = useStore.getState();
    let file: string | null = null;
    useStore.setState({ read: async () => ({ ok: true as const, value: { crashes: 1, what: "", file }, revision: 0 }), say: (text) => void said.push(text) });
    try {
      await saveSolverReport();
      expect(save).not.toHaveBeenCalled();
      file = '{"a":1}';
      await saveSolverReport();
    } finally {
      useStore.setState({ read, say });
    }
    expect(said).toEqual([expect.stringContaining("has not crashed"), expect.stringContaining("Saved sketch-solver-report.json")]);
    expect(new TextDecoder().decode(save.mock.calls[0]![1])).toBe('{"a":1}');
    save.mockRestore();
  });
});

describe("loading the sketch solver's file", () => {
  it("says where a load failed, and tries again for the next solver", async () => {
    const wasm = path.join(dir, "solver.wasm");
    await expect(initSketchSolver({ wasm })).rejects.toThrow(`the sketch solver did not load from ${wasm}: ENOENT`);
    fs.writeFileSync(wasm, "no WebAssembly");
    await expect(initSketchSolver({ wasm })).rejects.toThrow(`the sketch solver did not load from ${wasm}`);
    fs.copyFileSync(new URL(SOLVER_FILE), wasm);
    expect((await initSketchSolver({ wasm })).solve(emptySketch()).status).toBe("ok");
  });

  it("asks for a download that broke off once more, and compiles one of another content type", async () => {
    const bytes = fs.readFileSync(new URL(SOLVER_FILE));
    const get = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("network error")).mockImplementation(async () => new Response(bytes, { headers: { "content-type": "application/octet-stream" } }));
    try {
      expect((await initSketchSolver({ wasm: "https://example.invalid/solver.wasm" })).solve(emptySketch()).status).toBe("ok");
      expect(get).toHaveBeenCalledTimes(2);
      get.mockReset().mockImplementation(async () => new Response("", { status: 404 }));
      await expect(initSketchSolver({ wasm: "https://example.invalid/none.wasm" })).rejects.toThrow("https://example.invalid/none.wasm: HTTP 404");
    } finally {
      get.mockRestore();
    }
  });

  it("answers what was asked while it still loads once it is there, or says why it did not load", async () => {
    const serve = (coming: Promise<KernelSolver>) => {
      const listeners: ((e: MessageEvent) => void)[] = [];
      const transport: Transport = { postMessage: (data) => queueMicrotask(() => listeners.forEach((l) => l({ data } as MessageEvent))), onmessage: null };
      const scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })), addEventListener: (_t, l) => void listeners.push(l) };
      void serveLoading({ kernel: Promise.resolve(kernel), solver: coming }, {}, scope);
      return new RuntimeClient(transport);
    };
    const sketch = { kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "test", expectedRevision: 0 } } as const;
    let arrive!: (s: KernelSolver) => void;
    const early = serve(new Promise((resolve) => (arrive = resolve))).request(sketch);
    expect(await Promise.race([early, new Promise((r) => setTimeout(() => r("waits"), 20))])).toBe("waits");
    arrive(await initSketchSolver());
    expect(await early).toMatchObject({ kind: "mutated", ok: true });
    const never = await serve(initSketchSolver({ wasm: path.join(dir, "none.wasm") })).request(sketch);
    expect(never).toMatchObject({ kind: "failed", error: { what: expect.stringContaining("the sketch solver did not load") } });
  });
});
