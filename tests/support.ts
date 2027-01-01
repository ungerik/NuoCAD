// Shared test helpers for the pilot slice: the kernel and solver (loaded once per test file), the Meta triad,
// Result unwrapping, refusals, tolerant comparison, and the sketch → rectangle → finish → extrude box.

import { beforeAll, expect, vi } from "vitest";
import { initKernel } from "../src/kernel/load-module.js";
import type { Budget } from "../src/kernel/generated/api.js";
import type { Kernel, KernelRequest, Op, RequestOf } from "../src/kernel/kernel.js";
import { KernelFailure } from "../src/kernel/types.js";
import { initSketchSolver } from "../src/sketch/load-solver.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError, type Meta, type OpResult } from "../src/ops/cadops.js";
import type { ErrorBase, ErrorCode, Result } from "../src/ops/errors.js";
import type { ToolContext } from "../src/mcp/context.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { gateFromEnvironment } from "./kernel-gate/switch.js";
import { withStandIns, type StandIns } from "./kernel-gate/wrapped.js";

export let kernel: Kernel;
export let solver: Awaited<ReturnType<typeof initSketchSolver>>;

beforeAll(async () => {
  const ships = await initKernel();
  kernel = gate ? await gate.kernel(ships) : ships;
  solver = await initSketchSolver();
});

/** The kernel gate's switches (tests/kernel-gate/switch.ts, docs/kernel-gate-km0-measuring.md): KERNEL=second or both runs
 *  the tests on another adapter in the module's place or beside it. None is set in an ordinary run, which is then as if this
 *  were not here. */
const gate = gateFromEnvironment();
gate?.hook();

/** Changes to the design of `ctx`, each on the revision it has then: the feature the change made, or an error with what
 *  refused it. */
export function driven(ctx: ToolContext): { run(id: string, params: Record<string, unknown>): Promise<string>; mutate(call: OpCall): Promise<string> } {
  const change = async (f: () => ReturnType<typeof ctx.execute>): Promise<string> => {
    await ctx.state(); // the revision the change is decided on
    const r = await f();
    if (!r.ok) throw new Error(r.error.what);
    return r.value.feature ?? "";
  };
  return { run: (id, params) => change(() => ctx.execute(id, params, ctx.meta(id))), mutate: (call) => change(() => ctx.mutate(call, ctx.meta(call.op))) };
}

let opCounter = 0;
/** Meta at the document's current revision with a fresh operationId. */
export function meta(ops: DesignOps, intent: string): Meta {
  return { intent, expected_revision: ops.getState().revision, operationId: `op-${++opCounter}` };
}

export function must<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.what}\n${r.error.recovery}`);
  return r.value;
}

/** The refusal of a failed Result: the expected code and nothing committed; throws when the call succeeded. */
export function refused<T>(r: Result<T>, code: ErrorCode): ErrorBase {
  if (r.ok) throw new Error(`expected a ${code} refusal, got a committed result at revision ${(r.value as { revision?: number }).revision}`);
  expect(r.error.code).toBe(code);
  expect(r.error.sideEffects).toBe("none");
  return r.error;
}

/** The KernelFailure that `f` ends with. */
export function kernelFailure(f: () => unknown): KernelFailure {
  try {
    f();
  } catch (e) {
    if (e instanceof KernelFailure) return e;
    throw e;
  }
  throw new Error("expected a KernelFailure");
}

/** The design as it opens from its saved log: with other `entries` than it holds, or its text changed by `edit`, as an
 *  older version saved it. */
export function reopened(ops: DesignOps, { entries = ops.entries(), edit = (text) => text }: { entries?: ReturnType<DesignOps["entries"]>; edit?: (text: string) => string } = {}): DesignOps {
  const saved = parseLog(edit(serializeLog(entries, "2026-12-23T00:00:00.000Z")), loadableCommands(), loadedParamsError);
  if (!saved.ok) throw new Error(saved.error.what);
  return DesignOps.fromEntries(kernel, solver, saved.log.entries.map((e) => e.entry));
}

/** `actual` within `tol` (relative past 1) of `expected`, element by element. A null `actual` (a surface body's volume
 *  or centre of mass) fails: the caller expected a number. */
export function expectClose(actual: readonly number[] | number | null, expected: readonly number[] | number, tol = 1e-6) {
  expect(actual).not.toBeNull();
  const a = Array.isArray(actual) ? actual : [actual as number];
  const e = Array.isArray(expected) ? expected : [expected as number];
  a.forEach((x, i) => expect(Math.abs(x - e[i]!)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(e[i]!))));
}

export interface BoxOptions {
  plane?: unknown;
  p0?: [number, number];
  p1?: [number, number];
  distance?: number;
  extent?: "symmetric";
  direction?: "positive" | "negative";
  name?: string;
}

/** A rectangle on a plane (default XY, 40 × 30 from the origin) extruded `distance` (default 20 mm) into a body (default "Box"). */
export function box(ops: DesignOps, o: BoxOptions = {}): { sketch: OpResult; rect: OpResult; extrude: OpResult } {
  const sketch = must(ops.sketch.create({ plane: o.plane ?? "XY" }, meta(ops, "a sketch")));
  const rect = must(ops.sketch.rectangleTwoPoint({ p0: o.p0 ?? [0, 0], p1: o.p1 ?? [40, 30] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done sketching")));
  const extrude = must(ops.solid.extrude({ distance: o.distance ?? 20, ...(o.extent ? { extent: o.extent } : {}), ...(o.direction ? { direction: o.direction } : {}), name: o.name ?? "Box" }, meta(ops, "thickness")));
  return { sketch, rect, extrude };
}

/** The outline of the plan's bracket fixture (docs/plans/2026-11-21-agent-interface.md, stage 1 acceptance): an L of six
 *  points, 60 × 40 with legs 10 wide. */
export const L_OUTLINE: [number, number][] = [[0, 0], [60, 0], [60, 10], [10, 10], [10, 40], [0, 40]];

/** The plan's "loose L": a sketch named Bracket on XY holding the L as one closed sketch.line, no constraints inferred. */
export function looseL(ops: DesignOps): { sketch: OpResult; line: OpResult } {
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Bracket" }, meta(ops, "the bracket's sketch")));
  const line = must(ops.sketch.line({ points: L_OUTLINE, closed: true }, meta(ops, "the L outline")));
  return { sketch, line };
}

/** The plan's "bracket": the L drawn with `infer: true` (horizontals, verticals and the tie to the origin, k1 to k7),
 *  l1 dimensioned to 60 (k8) and l5 to 10 (k9), and, unless `circle` is false, a circle of radius 2.5 at (45, 5). The
 *  sketch stays open. */
export function bracket(ops: DesignOps, o: { circle?: boolean } = {}): { sketch: OpResult } {
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Bracket" }, meta(ops, "the bracket's sketch")));
  must(ops.sketch.line({ points: L_OUTLINE, closed: true, infer: true }, meta(ops, "the L outline")));
  must(ops.sketch.dimension({ entities: ["l1"], value: 60 }, meta(ops, "the long leg is 60")));
  must(ops.sketch.dimension({ entities: ["l5"], value: 10 }, meta(ops, "the short leg's end is 10")));
  if (o.circle !== false) must(ops.sketch.circleCenter({ center: [45, 5], radius: 2.5 }, meta(ops, "a bolt hole")));
  return { sketch };
}

/** The shared kernel with `standIns` for the operations they name: each answers in its place as `take` does. */
export const standIn = (standIns: StandIns): Kernel => withStandIns(kernel, standIns);

/** Notes the requests for `op` that the shared kernel gets from now on, until `end`. */
export function requestsFor<O extends Op>(op: O): { readonly requests: RequestOf<O>[]; end(): void } {
  const requests: RequestOf<O>[] = [], run = kernel.run.bind(kernel);
  const spy = vi.spyOn(kernel, "run").mockImplementation(((request: KernelRequest, budget?: Budget) => {
    if (request.op === op) requests.push(request as RequestOf<O>);
    return run(request, budget);
  }) as Kernel["run"]);
  return { requests, end: () => spy.mockRestore() };
}
