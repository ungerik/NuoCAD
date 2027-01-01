// Getting over a crash of the kernel (CadRuntime.request, DesignOps.rebuild, src/kernel/restarts.ts): the design outlives
// the instance of the module that built it, a change whose build crashed lands on the second try or not at all, and a
// design with a step that crashes still opens. The crashes are real: the module runs into a trap when it is asked to.

import { describe, expect, it, vi } from "vitest";
import { initKernel } from "../src/kernel/load-module.js";
import type { Budget } from "../src/kernel/generated/api.js";
import type { KernelRequest, Op, RequestOf } from "../src/kernel/kernel.js";
import type { ModuleKernel } from "../src/kernel/module.js";
import { serveLoading, type WorkerScope } from "../src/runtime/answer.js";
import { RuntimeClient, type Transport } from "../src/runtime/client.js";
import type { OpCall, Pushed, Request, Response, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { serializeLog } from "../src/log/file.js";
import { heldBodies } from "../src/ops/held.js";
import { toolContext } from "../src/mcp/context.js";
import { convertSolidcraft } from "../src/solidcraftImport/convert.js";
import { readSolidcraftFile } from "../src/solidcraftImport/file.js";
import { DesignOps } from "../src/ops/cadops.js";
import { Replayer } from "../src/ops/replay.js";
import { documentOf, extrude, outlines, square, XY } from "./solidcraft-support.js";

import { useStore } from "../src/ui/store.js";
import { solver } from "./support.js";

/** A kernel that runs into a trap on requests for `op` as often as `times` says, on those that `when` picks. `trapped` counts. */
async function crashing<O extends Op>(op: O, times: number, when: (request: RequestOf<O>) => boolean = () => true) {
  const kernel = await initKernel(), run = kernel.run.bind(kernel);
  const trap = { kernel, left: times, trapped: 0 };
  kernel.run = ((request: KernelRequest, budget?: Budget) => {
    if (request.op === op && trap.left > 0 && kernel.crashed === null && when(request as RequestOf<O>)) {
      trap.left--;
      trap.trapped++;
      kernel.request({ op: "fail", how: "trap" });
    }
    return run(request, budget);
  }) as typeof kernel.run;
  return trap;
}

const cylinder = (radius: number, name: string, at = 0): OpCall => ({ op: "execute", id: "solid.cylinder", params: { radius, height: 10, base: [at, 0, 0], name } });
const mutation = (rt: CadRuntime, call: OpCall): Request => ({ kind: "mutate", mutation: { call, intent: "test", expectedRevision: rt.ops.revision } });
const change = async (rt: CadRuntime, call: OpCall): Promise<Extract<Response, { kind: "mutated" }>> => {
  const r = await rt.request(mutation(rt, call));
  if (r.kind !== "mutated") throw new Error(JSON.stringify(r).slice(0, 400));
  return r;
};
const landed = async (rt: CadRuntime, call: OpCall): Promise<Snapshot> => {
  const r = await change(rt, call);
  if (!r.ok) throw new Error(r.error.what);
  return r.snapshot;
};
const names = (s: Snapshot) => s.bodies.map((b) => b.name);
const triangles = (s: Snapshot) => Object.fromEntries(s.bodies.map((b) => [b.name, (s.meshes[b.meshId]?.indices.length ?? 0) / 3]));
/** Every body the design holds is one of the instance that runs. */
const sound = (rt: CadRuntime, kernel: ModuleKernel) => {
  const held = heldBodies([rt.ops], [kernel, solver]);
  expect(held.size).toBeGreaterThan(0);
  for (const b of held) expect(() => kernel.idOf(b)).not.toThrow();
};
const radius = (r: number) => ({ solid }: RequestOf<"primitive">) => solid.kind === "cylinder" && solid.radius === r;

describe("a kernel", () => {
  it("starts again after a crash, without the bodies it had, beside the others on its instance", async () => {
    const [a, b] = [await initKernel(), await initKernel()];
    const flat = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
    const old = a.take({ op: "primitive", solid: { kind: "box", size: [1, 1, 1] }, frame: flat }).body, first = a.instance;
    const ledger = a.ledger();
    a.madeFor(ledger, () => a.take({ op: "primitive", solid: { kind: "box", size: [1, 1, 1] }, frame: flat }));
    a.request({ op: "fail", how: "trap" });
    expect([a.crashed, b.crashed]).toEqual([expect.any(String), expect.any(String)]);
    await Promise.all([a.restart(), a.restart(), b.restart()]);
    expect([a.restarted, b.restarted, a.crashed]).toEqual([1, 1, null]);
    expect(a.instance).not.toBe(first);
    expect(b.instance).toBe(a.instance);
    expect(() => a.take({ op: "measure", body: old })).toThrow("not of this kernel");
    // A ledger from before says nothing of the bodies made since.
    const now = [1, 2, 3].map((n) => a.take({ op: "primitive", solid: { kind: "box", size: [n, 1, 1] }, frame: flat }).body);
    a.letGo(ledger, new Set());
    expect(now.map((x) => a.take({ op: "measure", body: x }).volume_mm3)).toEqual([1, 2, 3].map((n) => expect.closeTo(n, 9)));
    await a.restart();
    expect(a.restarted).toBe(1);
  });
});

describe("a change that crashes the kernel", () => {
  it("lands when the second try works, and every client is told", async () => {
    const trap = await crashing("primitive", 1, radius(2)), rt = new CadRuntime(trap.kernel, solver);
    const told: Pushed[] = [];
    rt.connect((p) => told.push(p));
    await landed(rt, cylinder(1, "One"));
    const s = await landed(rt, cylinder(2, "Two", 20));
    expect(trap.trapped).toBe(1);
    expect(names(s)).toEqual(["One", "Two"]);
    expect(Object.values(triangles(s)).every((n) => n > 0)).toBe(true);
    expect(rt.ops.revision).toBe(2);
    expect(told.filter((p) => p.kind === "kernel.restarted")).toEqual([{ kind: "kernel.restarted", crash: expect.any(String) }]);
    sound(rt, trap.kernel);
  });

  it("is refused when it crashes again, and leaves the design, its undo and its redo as they were", async () => {
    const trap = await crashing("primitive", Infinity, radius(2)), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    await landed(rt, cylinder(3, "Three", 20));
    await landed(rt, { op: "undo", params: {} } as unknown as OpCall);
    const before = JSON.stringify(rt.ops.entries());
    const r = await change(rt, cylinder(2, "Two", 40));
    expect(r).toMatchObject({ ok: false, error: { code: "KernelFailed", sideEffects: "none", what: expect.stringMatching(/^solid\.cylinder: OpenCascade crashed on it/) } });
    expect(trap.trapped).toBe(2);
    expect(names(r.snapshot)).toEqual(["One"]);
    expect(triangles(r.snapshot)["One"]).toBeGreaterThan(0);
    expect(JSON.stringify(rt.ops.entries())).toBe(before);
    expect(names(await landed(rt, { op: "redo", params: {} } as unknown as OpCall))).toEqual(["One", "Three"]);
    expect(names(await landed(rt, cylinder(4, "Four", 60)))).toEqual(["One", "Three", "Four"]);
    sound(rt, trap.kernel);
  });

  // Found by trying random plates (TODOS.md, "OCCT can trap on an offset that has no answer"). Where a later OCCT refuses
  // or builds it, another such plate has to be found, or this test goes.
  it("is refused where OpenCascade crashes by itself: a shell of a plate with bosses and a hole too close together", async () => {
    const kernel = await initKernel(), rt = new CadRuntime(kernel, solver);
    const run = (id: string, params: Record<string, unknown>): OpCall => ({ op: "execute", id, params });
    await landed(rt, run("solid.box", { length: 100, width: 60, height: 14.4, corner: [0, 0, 0], name: "Plate" }));
    for (const [x, y, z, height, operation] of [[50, 30, 14.4, 4, "join"], [62, 30, 6.7, 7.7, "cut"], [50, 42, 14.4, 4, "join"], [62, 42, 14.4, 4, "join"]] as const)
      await landed(rt, run("solid.cylinder", { diameter: 8.7, height, base: [x, y, z], operation }));
    const { faces } = rt.snapshot().bodies[0]!, top = faces.find((f) => f.flat && f.flat.normal[2] > 0.9 && Math.abs(f.flat.origin[2] - 14.4) < 1e-6)!.ref!;
    const volume = rt.ops.getState().bodies[0]!.measures.volume_mm3;
    const r = await change(rt, run("solid.shell", { faces: [{ step: top.step, role: top.role }], thickness: 3 }));
    expect(r).toMatchObject({ ok: false, error: { code: "KernelFailed", what: expect.stringMatching(/^solid\.shell: OpenCascade crashed on it/) } });
    expect(kernel.restarted).toBe(2);
    expect(rt.ops.getState().bodies.map((b) => b.measures.volume_mm3)).toEqual([expect.closeTo(volume!, 6)]);
    await landed(rt, run("solid.fillet", { edges: [{ step: top.step, role: `${top.role!.replace("+z", "+x")}|${top.role}` }], radius: 1 }));
  }, 60_000);

  it("is tried again, and leaves the design whole, where the crash comes as an exception", async () => {
    const trap = await crashing("primitive", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const { replayer } = rt.ops as unknown as { replayer: { replay(...a: unknown[]): unknown } };
    replayer.replay = () => {
      trap.kernel.request({ op: "fail", how: "trap" });
      throw new Error("not reached: the trap throws");
    };
    // Without the second try: what handle() leaves can still be read.
    expect(rt.handle(mutation(rt, cylinder(2, "Two", 20)))).toMatchObject({ kind: "mutated", ok: false, error: { code: "KernelFailed" } });
    expect(rt.ops.getState().steps).toHaveLength(1);
    expect(names(await landed(rt, cylinder(2, "Two", 20)))).toEqual(["One", "Two"]);
    sound(rt, trap.kernel);
  });

  it("takes the rest of its batch with it", async () => {
    const trap = await crashing("primitive", Infinity, radius(2)), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const steps = [cylinder(3, "Three", 20), cylinder(2, "Two", 40)].map((c) => (c.op === "execute" ? { command: c.id, params: c.params } : never()));
    const r = await rt.request({ kind: "apply", mutation: { call: { op: "batch", steps } as OpCall, intent: "test", expectedRevision: 1 } });
    expect(r).toMatchObject({ kind: "applied", ok: false, revision: 1, error: { code: "KernelFailed" } });
    expect(names(rt.snapshot())).toEqual(["One"]);
  });

  it("is made once though what drew it crashed, and a retry of it answers what landed", async () => {
    const trap = await crashing("tessellate", 1), rt = new CadRuntime(trap.kernel, solver);
    const req = { kind: "mutate", mutation: { call: cylinder(1, "One"), intent: "test", expectedRevision: 0, operationId: "mine" } } as const;
    const r = await rt.request(req);
    expect(trap.trapped).toBe(1);
    expect(r).toMatchObject({ kind: "mutated", ok: true, result: { revision: 1 } });
    expect(triangles((r as { snapshot: Snapshot }).snapshot)["One"]).toBeGreaterThan(0);
    expect(rt.ops.revision).toBe(1);
    expect(await rt.request(req)).toMatchObject({ kind: "mutated", ok: true, result: { revision: 1 } });
  });

  it("keeps what is asked meanwhile waiting, in order", async () => {
    const trap = await crashing("primitive", 1, radius(2)), rt = new CadRuntime(trap.kernel, solver), order: string[] = [];
    const ask = async (name: string, req: Request) => {
      const r = await rt.request(req);
      order.push(name);
      return r;
    };
    const two = ask("two", mutation(rt, cylinder(2, "Two")));
    const all = [ask("shown", { kind: "snapshot" }), ask("three", { kind: "mutate", mutation: { call: cylinder(3, "Three", 20), intent: "test", expectedRevision: 1 } }), ask("log", { kind: "log" })];
    expect(await two).toMatchObject({ kind: "mutated", ok: true });
    const [shown, three, log] = await Promise.all(all);
    expect(order).toEqual(["two", "shown", "three", "log"]);
    expect(shown?.kind === "snapshot" && names(shown.snapshot)).toEqual(["Two"]);
    expect(three).toMatchObject({ kind: "mutated", ok: true });
    expect(log).toMatchObject({ kind: "log", revision: 2 });
    // Afterwards an answer is there at once again.
    expect(rt.request({ kind: "state" })).not.toBeInstanceOf(Promise);
  });
});

describe("a design", () => {
  const logOf = async (...calls: OpCall[]): Promise<string> => {
    const rt = new CadRuntime(await initKernel(), solver);
    for (const c of calls) await landed(rt, c);
    const r = rt.handle({ kind: "log" });
    return r.kind === "log" ? r.log : never();
  };

  it("opens without the steps that crash the kernel, which are not run again until they change", async () => {
    const log = await logOf(cylinder(1, "One"), cylinder(2, "Two", 20), cylinder(3, "Three", 40), cylinder(4, "Four", 60));
    const trap = await crashing("primitive", Infinity, (s) => radius(2)(s) || radius(4)(s)), rt = new CadRuntime(trap.kernel, solver);
    const r = await rt.request({ kind: "open", log });
    if (r.kind !== "opened" || !r.ok) throw new Error(JSON.stringify(r));
    expect(names(r.snapshot)).toEqual(["One", "Three"]);
    expect(r.warnings).toEqual([expect.stringContaining("crashed on it and was started again")]);
    const steps = r.snapshot.state.steps;
    expect(steps.map((s) => s.status)).toEqual(["ok", "failed", "ok", "failed"]);
    expect(steps[1]!.error).toContain("OpenCascade crashes on it");
    expect(trap.trapped).toBe(4);
    expect(names(await landed(rt, cylinder(5, "Five", 80)))).toEqual(["One", "Three", "Five"]);
    expect(names(await landed(rt, { op: "amend", stepId: steps[1]!.stepId, params: { radius: 2.5 } }))).toEqual(["One", "Two", "Three", "Five"]);
    expect(trap.trapped).toBe(4);
    sound(rt, trap.kernel);
  });

  it.each(["edgesAt", "edgeTopology"] as const)("lets a fillet be put on another edge where the kernel crashes in %s on finding the one it had", async (method) => {
    const trap = await crashing(method, 0), rt = new CadRuntime(trap.kernel, solver);
    const slot = async (...xs: number[]) => {
      for (const x of xs) await landed(rt, { op: "execute", id: "sketch.rectangle.two_point", params: { p0: [x, -5], p1: [x + 2, 35] } });
      await landed(rt, { op: "execute", id: "sketch.finish", params: {} });
    };
    await landed(rt, { op: "execute", id: "solid.box", params: { length: 40, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" } });
    await landed(rt, { op: "execute", id: "sketch.create", params: { plane: { origin: [0, 0, 7], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } });
    await slot(18);
    const sketch = rt.ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId;
    await landed(rt, { op: "execute", id: "solid.extrude", params: { sketch, distance: 5, operation: "cut" } });
    const cut = rt.ops.getState().steps.at(-1)!.stepId;
    const pick = (mid: number[]) => ({ step: cut, role: rt.ops.getState().steps.find((s) => s.stepId === cut)!.topology!.edges.find((e) => Math.hypot(...e.midpoint.map((c, i) => c - mid[i]!)) < 1e-3)!.role });
    await landed(rt, { op: "execute", id: "solid.fillet", params: { edges: [pick([30, 30, 10])], radius: 1 } });
    const fillet = () => rt.ops.getState().steps.find((s) => s.command === "solid.fillet")!;
    await landed(rt, { op: "execute", id: "sketch.edit", params: { sketch } });
    await slot(6, 27);
    expect(fillet().status).toBe("ok");
    const log = serializeLog(rt.ops.entries(), "2026-12-30T00:00:00.000Z");
    trap.left = Infinity;
    expect(await rt.request({ kind: "open", log })).toMatchObject({ ok: true });
    expect(trap.trapped).toBeGreaterThan(0);
    expect(fillet().status).toBe("failed");
    // The name it recorded is another edge's now: that one is taken, and the answer says so. One alone with its name is not
    // looked up.
    const before = trap.trapped, stepId = fillet().stepId;
    for (const [mid, warnings] of [[[0, 15, 10], []], ...(method === "edgesAt" ? [[[13, 30, 10], [expect.stringContaining("could not tell which edge")]] as const] : [])] as const) {
      expect(await rt.request({ kind: "open", log })).toMatchObject({ ok: true });
      const edge = pick([...mid]), r = await change(rt, { op: "amend", stepId, params: { edges: [edge], radius: 1 } });
      expect(r).toMatchObject({ ok: true, result: { warnings } });
      expect(fillet().status, fillet().error).toBe("ok");
      const at = rt.ops.entries().at(-1)!.entry as { decided?: { edge_places?: { at: number[] }[] } };
      expect(at.decided!.edge_places![0]!.at.map((c, i) => Math.abs(c - mid[i]!) < 1e-3)).toEqual([true, true, true]);
    }
    expect(trap.trapped).toBe(before);
  });

  it("keeps where a fillet's edge was picked where the kernel crashes on looking for it and no edge has its name", async () => {
    const trap = await crashing("edgeTopology", 0), rt = new CadRuntime(trap.kernel, solver);
    const slot = (x0: number, y0: number, x1: number) => landed(rt, { op: "execute", id: "sketch.rectangle.two_point", params: { p0: [x0, y0], p1: [x1, 35] } });
    await landed(rt, { op: "execute", id: "solid.box", params: { length: 40, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" } });
    await landed(rt, { op: "execute", id: "sketch.create", params: { plane: { origin: [0, 0, 7], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } });
    await slot(18, -5, 22);
    await landed(rt, { op: "execute", id: "sketch.finish", params: {} });
    const sketch = rt.ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId;
    await landed(rt, { op: "execute", id: "solid.extrude", params: { sketch, distance: 5, operation: "cut" } });
    const cut = rt.ops.getState().steps.at(-1)!.stepId;
    const edges = () => rt.ops.getState().steps.find((s) => s.stepId === cut)!.topology!.edges;
    const role = edges().find((e) => Math.hypot(e.midpoint[0] - 31, e.midpoint[1], e.midpoint[2] - 10) < 1e-3)!.role;
    await landed(rt, { op: "execute", id: "solid.fillet", params: { edges: [{ step: cut, role }], radius: 1 } });
    const fillet = () => rt.ops.getState().steps.find((s) => s.command === "solid.fillet")!;
    // The slot ends before the front, whose edge is whole and has no number.
    const reslot = async (...slots: [number, number, number][]) => {
      await landed(rt, { op: "execute", id: "sketch.edit", params: { sketch } });
      const curves = rt.ops.sketches().find((s) => s.stepId === sketch)!.curves.map((c) => c.id);
      await landed(rt, { op: "execute", id: "sketch.delete", params: { entities: curves } });
      for (const s of slots) await slot(...s);
      await landed(rt, { op: "execute", id: "sketch.finish", params: {} });
    };
    await reslot([18, 5, 22]);
    expect(edges().some((e) => e.role === role)).toBe(false);
    const log = serializeLog(rt.ops.entries(), "2026-12-30T00:00:00.000Z");
    // The edges are sent back while the kernel still crashes on them, or once it does only now and then.
    for (const again of [Infinity, 1]) {
      trap.left = Infinity;
      expect(await rt.request({ kind: "open", log })).toMatchObject({ ok: true });
      expect(fillet()).toMatchObject({ status: "failed", edgesLost: "unknown" });
      trap.left = again;
      const { stepId } = fillet(), size = rt.ops.entries().length, r = await change(rt, { op: "amend", stepId, params: { edges: [{ step: cut, role }], radius: 2 } });
      if (again === Infinity) {
        // Refused with the reason, and nothing is changed.
        expect(r).toMatchObject({ ok: false, error: { code: "KernelFailed" } });
        expect(rt.ops.entries().length).toBe(size);
      } else expect(r).toMatchObject({ ok: true });
      trap.left = 0;
      // The slots are cut again: the fillet, which was left out, is tried as its sketch is another.
      await reslot([10, -5, 12], [18, -5, 22]);
      expect(fillet().status, fillet().error).toBe("ok");
      // The piece right of both slots, 18 mm long, as it was picked.
      const volume = rt.ops.getState().bodies.reduce((v, b) => v + b.measures.volume_mm3!, 0);
      expect(volume).toBeCloseTo(12_000 - 6 * 30 * 3 - 18 * (again === Infinity ? 1 : 4) * (1 - Math.PI / 4), 3);
    }
  });

  it("draws a body that cannot be meshed as nothing, and the others as they are", async () => {
    const trap = await crashing("tessellate", Infinity, ({ body }): boolean => trap.kernel.take({ op: "measure", body }).volume_mm3! > 1000), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const s = await landed(rt, cylinder(20, "Large", 60));
    expect(trap.trapped).toBe(2);
    const drawn = triangles(s);
    expect(drawn["Large"]).toBe(0);
    expect(drawn["One"]).toBeGreaterThan(0);
    await landed(rt, cylinder(3, "Three", 100));
    expect(trap.trapped).toBe(2);
  });

  it("is drawn without what cannot be read of a face, and answers what is asked afterwards", async () => {
    const trap = await crashing("faceSurfaces", Infinity), rt = new CadRuntime(trap.kernel, solver);
    const s = await landed(rt, cylinder(1, "One"));
    expect(trap.trapped).toBe(2);
    expect(triangles(s)["One"]).toBeGreaterThan(0);
    expect(await rt.request({ kind: "log" })).toMatchObject({ kind: "log", revision: 1 });
  });

  it("is given up, and can still be saved, where drawing it crashes in a way nothing can be left out for", async () => {
    const trap = await crashing("primitive", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const draw = rt.snapshot.bind(rt);
    rt.snapshot = (session) => {
      if (trap.kernel.crashed === null) trap.kernel.request({ op: "fail", how: "trap" });
      return draw(session);
    };
    const shown = rt.request({ kind: "snapshot" }), log = rt.request({ kind: "log" });
    await shown;
    expect(await log).toMatchObject({ kind: "log", revision: 1 });
    expect(trap.kernel.restarted).toBeLessThan(6);
  });

  it("answers a read that crashes with a refusal, and a preview without a second try", async () => {
    const reads = await crashing("distance", Infinity), rt = new CadRuntime(reads.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    await landed(rt, cylinder(1, "Two", 20));
    expect(await rt.request({ kind: "read", id: "inspect.clearance", params: { clearance: 100 } })).toMatchObject({ kind: "read", ok: false, error: { code: "KernelFailed" } });
    expect(reads.trapped).toBe(2);
    const previews = await crashing("primitive", Infinity, radius(2)), other = new CadRuntime(previews.kernel, solver);
    expect(await other.request({ kind: "preview", call: cylinder(2, "Two") })).toMatchObject({ kind: "preview", ok: false, error: { code: "KernelFailed" } });
    expect(previews.trapped).toBe(1);
    expect(await other.request({ kind: "preview", call: cylinder(3, "Three") })).toMatchObject({ kind: "preview", ok: true });
    expect(other.ops.revision).toBe(0);
  });

  it("keeps its requirements, of which one that crashes is unknown", async () => {
    const trap = await crashing("distance", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    await landed(rt, cylinder(1, "Two", 20));
    await landed(rt, { op: "execute", id: "requirement.clearance", params: { a: "One", b: "Two", min_mm: 1, prose: "apart" } });
    expect(rt.ops.getState().requirements).toMatchObject({ pass: 1, unknown: 0 });
    const log = rt.handle({ kind: "log" });
    trap.left = Infinity;
    const r = await rt.request({ kind: "open", log: log.kind === "log" ? log.log : "" });
    expect(r).toMatchObject({ kind: "opened", ok: true, snapshot: { state: { requirements: { pass: 0, unknown: 1 } } } });
    expect(names(rt.snapshot())).toEqual(["One", "Two"]);
  });

  it("measures a requirement again on other bodies than those it crashed on", async () => {
    const trap = await crashing("distance", Infinity, ({ a }): boolean => trap.kernel.take({ op: "measure", body: a }).volume_mm3! > 100), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    await landed(rt, cylinder(1, "Two", 20));
    await landed(rt, { op: "execute", id: "requirement.clearance", params: { a: "One", b: "Two", min_mm: 1, prose: "apart" } });
    const { stepId } = rt.ops.getState().steps[0]!;
    expect(await change(rt, { op: "amend", stepId, params: { radius: 2 } })).toMatchObject({ ok: false, error: { code: "KernelFailed", sideEffects: "none" } });
    expect(trap.trapped).toBe(2);
    expect(rt.ops.getState().requirements, "as it was before the refused change").toMatchObject({ pass: 1, unknown: 0 });
  });

  it("is saved, and its requirements unknown, where the kernel crashes on putting a component's bodies in their place", async () => {
    const trap = await crashing("transform", 0), rt = new CadRuntime(trap.kernel, solver);
    const run = (id: string, params: Record<string, unknown>): OpCall => ({ op: "execute", id, params });
    const made = await change(rt, run("component.create", { name: "Part", activate: true }));
    const part = made.ok ? made.result.component! : never();
    await landed(rt, cylinder(1, "One"));
    await landed(rt, cylinder(1, "Two", 20));
    await landed(rt, run("occurrence.copy", { component: part, translate: [0, 0, 50] }));
    await landed(rt, run("requirement.clearance", { a: "One", b: "Two", min_mm: 1, prose: "apart" }));
    expect(rt.ops.getState().requirements).toMatchObject({ pass: 1 });
    trap.left = Infinity;
    trap.kernel.request({ op: "fail", how: "trap" });
    expect(await rt.request({ kind: "log" })).toMatchObject({ kind: "log", revision: 5 });
    expect(trap.trapped).toBe(2);
    expect(rt.ops.getState().requirements).toMatchObject({ pass: 0, unknown: 1 });
    expect([...new Set(names(await landed(rt, cylinder(1, "Three", 40))))]).toEqual(["One", "Two", "Three"]);
  });

  it("does not take a change where it could not be built anew, and opens again as it was", async () => {
    const trap = await crashing("transform", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const rebuild = rt.ops.rebuild.bind(rt.ops);
    rt.ops.rebuild = () => {
      throw new Error("not built");
    };
    trap.kernel.request({ op: "fail", how: "trap" });
    expect(await change(rt, cylinder(2, "Two", 20))).toMatchObject({ ok: false, error: { code: "KernelFailed", sideEffects: "none" } });
    expect(await rt.request({ kind: "apply", mutation: { call: cylinder(2, "Two", 20), intent: "test", expectedRevision: 1 } })).toMatchObject({ kind: "applied", ok: false, revision: 1 });
    const log = await rt.request({ kind: "log" });
    expect(log).toMatchObject({ kind: "log", revision: 1 });
    rt.ops.rebuild = rebuild;
    const again = await rt.request({ kind: "open", log: log.kind === "log" ? log.log : never() });
    expect(again.kind === "opened" && again.ok && names(again.snapshot)).toEqual(["One"]);
  });

  it("takes changes again once it can be built, and tells a retry of an earlier change that it landed", async () => {
    const trap = await crashing("transform", 0), rt = new CadRuntime(trap.kernel, solver);
    const first: Request = { kind: "apply", mutation: { call: cylinder(1, "One"), intent: "test", expectedRevision: 0, operationId: "mine" } };
    expect(await rt.request(first)).toMatchObject({ kind: "applied", ok: true, revision: 1 });
    const replay = vi.spyOn(Replayer.prototype, "replay").mockImplementation(() => {
      throw new Error("not built");
    });
    try {
      trap.kernel.request({ op: "fail", how: "trap" });
      const refused = { code: "KernelFailed", what: expect.stringContaining("could not be built again"), sideEffects: "none" };
      expect(await change(rt, cylinder(2, "Two", 20))).toMatchObject({ ok: false, error: refused });
      expect(await rt.request({ kind: "preview", call: cylinder(2, "Two", 20) })).toMatchObject({ ok: false, error: refused });
      expect(await rt.request(first)).toMatchObject({ kind: "applied", ok: true, revision: 1 });
    } finally {
      replay.mockRestore();
    }
    // Also for whoever asks without waiting.
    const r = rt.handle(mutation(rt, cylinder(2, "Two", 20)));
    expect(r.kind === "mutated" && r.ok && names(r.snapshot)).toEqual(["One", "Two"]);
    sound(rt, trap.kernel);
  });

  /** A runtime whose design was given up as the kernel crashed at each try to build it, and what ends that. */
  const givenUp = async () => {
    const trap = await crashing("transform", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const replay = vi.spyOn(Replayer.prototype, "replay").mockImplementation(() => {
      trap.kernel.request({ op: "fail", how: "trap" });
      throw new Error("not built");
    });
    trap.kernel.request({ op: "fail", how: "trap" });
    await rt.request({ kind: "snapshot" });
    expect([trap.kernel.crashed !== null, trap.kernel.restarted]).toEqual([true, 3]);
    await rt.request({ kind: "snapshot" });
    expect(trap.kernel.restarted, "not for merely looking").toBe(3);
    return { rt, trap, ends: () => replay.mockRestore() };
  };

  it("takes changes again although the kernel crashed at the last try, and tells the others", async () => {
    const { rt, ends } = await givenUp(), told: Pushed[] = [];
    rt.connect((p) => told.push(p));
    ends();
    expect(names(await landed(rt, cylinder(2, "Two", 20)))).toEqual(["One", "Two"]);
    expect(told.map((p) => p.kind)).toEqual(["kernel.restarted", "revision"]);
  });

  it("is not changed by a client told of the restart before the design it opened is answered", async () => {
    const { rt, ends } = await givenUp();
    ends();
    rt.connect((p) => p.kind === "kernel.restarted" && rt.handle(mutation(rt, cylinder(2, "Two", 20))));
    const made = new CadRuntime(await initKernel(), solver);
    await landed(made, cylinder(3, "Three"));
    const log = await made.request({ kind: "log" });
    const opened = await rt.request({ kind: "open", log: log.kind === "log" ? log.log : never() });
    expect(opened.kind === "opened" && opened.ok && names(opened.snapshot)).toEqual(["Three"]);
    expect(rt.ops.displayBodies().map((b) => b.name)).toEqual(["Three", "Two"]);
  });

  it("leaves its replay at the end although it cannot be built anew then", async () => {
    const trap = await crashing("primitive", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    rt.handle({ kind: "replay.begin" });
    trap.kernel.request({ op: "fail", how: "trap" });
    await trap.kernel.restart();
    const replay = vi.spyOn(Replayer.prototype, "replay").mockImplementation(() => {
      throw new Error("not built");
    });
    rt.handle({ kind: "replay.end" });
    replay.mockRestore();
    expect(rt.handle({ kind: "replay.show", history: "path", upTo: 0 })).toMatchObject({ kind: "replay.shown", ok: false });
    expect(rt.handle({ kind: "snapshot" })).toMatchObject({ kind: "snapshot", snapshot: { state: { revision: 1 }, bodies: [{ name: "One" }] } });
  });

  it("opens whole after one that was given up", async () => {
    const { rt, ends } = await givenUp(), told: Pushed[] = [];
    const log = await rt.request({ kind: "log" });
    ends();
    rt.connect((p) => told.push(p));
    expect(await rt.request({ kind: "open", log: "not a log" })).toMatchObject({ kind: "opened", ok: false });
    expect(told, "nothing is built anew yet").toEqual([]);
    const again = await rt.request({ kind: "open", log: log.kind === "log" ? log.log : never() });
    expect(again.kind === "opened" && again.ok && names(again.snapshot)).toEqual(["One"]);
    expect(told.map((p) => p.kind)).toEqual(["kernel.restarted", "revision"]);
  });

  it("is shown whole at the end of a replay whose drawing crashes the kernel each time", async () => {
    const trap = await crashing("primitive", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    await rt.request({ kind: "replay.begin" });
    const draw = rt.snapshot.bind(rt);
    rt.snapshot = (session) => {
      if (trap.kernel.crashed === null) trap.kernel.request({ op: "fail", how: "trap" });
      return draw(session);
    };
    await rt.request({ kind: "replay.show", history: "path", upTo: 1 });
    expect(trap.kernel.crashed).not.toBeNull();
    rt.snapshot = draw;
    const end = await rt.request({ kind: "replay.end" });
    expect(end.kind === "snapshot" && triangles(end.snapshot)).toEqual({ One: expect.any(Number) });
    expect(end.kind === "snapshot" && triangles(end.snapshot)["One"]).toBeGreaterThan(0);
  });

  it("is not given up for a replay that was", async () => {
    const trap = await crashing("primitive", 0), rt = new CadRuntime(trap.kernel, solver), other = rt.connect();
    await landed(rt, cylinder(1, "One"));
    await rt.request({ kind: "replay.begin" }, other);
    const draw = rt.snapshot.bind(rt);
    rt.snapshot = (session) => {
      if (trap.kernel.crashed === null) trap.kernel.request({ op: "fail", how: "trap" });
      return draw(session);
    };
    await rt.request({ kind: "replay.show", history: "path", upTo: 1 }, other);
    expect(trap.kernel.crashed).not.toBeNull();
    rt.snapshot = draw;
    rt.disconnect(other);
    expect(names(await landed(rt, cylinder(2, "Two", 20)))).toEqual(["One", "Two"]);
  });

  it("opens without a hole whose tool crashes the kernel as it is put in its component's place", async () => {
    const run = (id: string, params: Record<string, unknown>): OpCall => ({ op: "execute", id, params });
    const trap = await crashing("transform", 0), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, run("component.create", { name: "Part", activate: true }));
    await landed(rt, run("solid.box", { length: 20, width: 20, height: 10, corner: [0, 0, 0], name: "Plate" }));
    const occurrence = rt.ops.getState().occurrences![0]!.id;
    await landed(rt, run("occurrence.ground", { occurrence, grounded: false }));
    await landed(rt, run("occurrence.move", { occurrence, translate: [100, 0, 0] }));
    await landed(rt, run("component.activate", { component: "root" }));
    await landed(rt, run("solid.cylinder", { radius: 3, height: 10, base: [105, 5, 0], operation: "cut", targets: ["Plate"] }));
    const log = await rt.request({ kind: "log" });
    trap.left = Infinity;
    const r = await rt.request({ kind: "open", log: log.kind === "log" ? log.log : never() });
    if (r.kind !== "opened" || !r.ok) throw new Error(JSON.stringify(r));
    expect(trap.trapped).toBeGreaterThan(0);
    expect(r.snapshot.state.steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual(["solid.cylinder"]);
    expect(trap.kernel.crashed).toBeNull();
  });

  it("is drawn anew by a view that asks only when something changed", async () => {
    const trap = await crashing("primitive", 0, radius(2)), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(2, "Two"));
    const key = rt.drawnKey;
    trap.left = Infinity;
    trap.kernel.request({ op: "fail", how: "trap" });
    expect(await rt.request({ kind: "state" })).toMatchObject({ kind: "state" });
    expect(names(rt.snapshot())).toEqual([]);
    expect(rt.ops.revision).toBe(1);
    expect(rt.drawnKey).not.toBe(key);
  });

  it("is not left in the replay of a client that went while its request waited", async () => {
    const trap = await crashing("primitive", 1, radius(2)), rt = new CadRuntime(trap.kernel, solver), gone = rt.connect();
    const two = change(rt, cylinder(2, "Two"));
    const begun = rt.request({ kind: "replay.begin" }, gone);
    rt.disconnect(gone);
    await two;
    await begun;
    expect(names(await landed(rt, cylinder(3, "Three", 20)))).toEqual(["Two", "Three"]);
  });

  it("goes on in a runtime whose neighbour crashed the instance both are on", async () => {
    const trap = await crashing("primitive", 1, radius(2)), a = new CadRuntime(trap.kernel, solver), b = new CadRuntime(await initKernel(), solver), c = new CadRuntime(trap.kernel, solver);
    const told: string[] = [];
    c.connect((p) => told.push(p.kind));
    await landed(b, cylinder(1, "One"));
    await landed(c, cylinder(1, "One"));
    await landed(a, cylinder(2, "Two"));
    expect(names(await landed(b, cylinder(3, "Three", 20)))).toEqual(["One", "Three"]);
    // On the very same kernel, which runs again already: handle() can do that much too.
    expect(names(c.snapshot())).toEqual(["One"]);
    const r = c.handle(mutation(c, cylinder(3, "Three", 20)));
    expect(r.kind === "mutated" && r.ok && names(r.snapshot)).toEqual(["One", "Three"]);
    sound(c, trap.kernel);
    expect(told, "after its own first change").toEqual(["revision", "kernel.restarted", "revision"]);
  });

  it("is shown in a replay as before the crash", async () => {
    const trap = await crashing("primitive", 0, radius(3)), rt = new CadRuntime(trap.kernel, solver);
    for (const [n, r] of [["One", 1], ["Two", 2], ["Three", 3]] as const) await landed(rt, cylinder(r, n, 20 * r));
    const log = rt.handle({ kind: "log" });
    await rt.request({ kind: "replay.begin", log: log.kind === "log" ? log.log : "" });
    await rt.request({ kind: "replay.show", history: "path", upTo: 2 });
    trap.left = Infinity;
    const r = await rt.request({ kind: "replay.show", history: "path", upTo: 3 });
    expect(r.kind === "replay.shown" && r.ok && [names(r.snapshot), r.snapshot.state.steps.map((s) => s.status)]).toEqual([["One", "Two"], ["ok", "ok", "failed"]]);
    expect(await rt.request({ kind: "replay.end" })).toMatchObject({ kind: "snapshot" });
  });

  it("can still be read and saved when the kernel does not start again, and stops trying on one that always crashes it", async () => {
    const trap = await crashing("primitive", Infinity, radius(2)), rt = new CadRuntime(trap.kernel, solver);
    await landed(rt, cylinder(1, "One"));
    const restart = trap.kernel.restart.bind(trap.kernel);
    let asked = 0;
    trap.kernel.restart = () => (asked++, Promise.reject(new Error("no memory")));
    expect(await change(rt, cylinder(2, "Two"))).toMatchObject({ ok: false, error: { code: "KernelFailed" } });
    expect(await rt.request({ kind: "log" })).toMatchObject({ kind: "log", revision: 1 });
    trap.kernel.restart = restart;
    expect(names(await landed(rt, cylinder(3, "Three", 20)))).toEqual(["One", "Three"]);
    // A crash that is nobody's: as the bodies are looked at after every replay.
    trap.kernel.restart = async () => (asked++, await restart(), void trap.kernel.request({ op: "fail", how: "trap" }));
    trap.kernel.request({ op: "fail", how: "trap" });
    asked = 0;
    expect(await rt.request({ kind: "log" })).toMatchObject({ kind: "log", revision: 2 });
    expect(await rt.request({ kind: "log" })).toMatchObject({ kind: "log", revision: 2 });
    expect(asked).toBe(3);
  });
});

describe("whoever asks the runtime", () => {
  /** A runtime on `kernel`, served as a worker serves it. */
  const served = (kernel: ModuleKernel): Transport => {
    const listeners: ((e: MessageEvent) => void)[] = [];
    const transport: Transport = { postMessage: (data) => queueMicrotask(() => listeners.forEach((l) => l({ data } as MessageEvent))), onmessage: null };
    const scope: WorkerScope = { postMessage: (data) => queueMicrotask(() => transport.onmessage?.({ data })), addEventListener: (_t, l) => void listeners.push(l) };
    queueMicrotask(() => void serveLoading({ kernel: Promise.resolve(kernel), solver: Promise.resolve(solver) }, {}, scope));
    return transport;
  };

  it("in the app sees the design as it was, and why the change is not there", async () => {
    const trap = await crashing("primitive", Infinity, radius(2)), store = useStore;
    await store.getState().connect(served(trap.kernel));
    await store.getState().mutate(cylinder(1, "One"), "test");
    await store.getState().mutate(cylinder(2, "Two", 20), "test");
    expect(store.getState().snapshot?.bodies.map((b) => b.name)).toEqual(["One"]);
    const said = store.getState().messages.map((m) => m.text);
    expect(said).toContainEqual(expect.stringContaining("crashed and was started again"));
    expect(store.getState().status).toMatchObject({ error: true, text: expect.stringContaining("OpenCascade crashed on it") });
    await store.getState().mutate(cylinder(3, "Three", 20), "test");
    expect(store.getState().snapshot?.bodies.map((b) => b.name)).toEqual(["One", "Three"]);
  });

  it("in a replay still sees the section that was on show at its step", async () => {
    const trap = await crashing("primitive", 0), store = useStore;
    await store.getState().connect(served(trap.kernel));
    await store.getState().mutate(cylinder(1, "One"), "test");
    await store.getState().beginReplay();
    await store.getState().showReplay(1);
    const section = { planes: [], hatch: true } as never;
    store.getState().setReplayTrack([{ rev: 0, t: 0, kind: "section", section }], true);
    trap.kernel.request({ op: "fail", how: "trap" });
    const said = store.getState().messages.length;
    await store.getState().readLog(false);
    await vi.waitFor(() => expect(store.getState().messages.length).toBeGreaterThan(said));
    await store.getState().settled();
    expect([store.getState().replay?.at, store.getState().snapshot?.state.section]).toEqual([1, section]);
    await store.getState().endReplay();
  });

  it("over a worker gets the answers in their order", async () => {
    const trap = await crashing("primitive", 1, radius(2));
    const client = new RuntimeClient(served(trap.kernel)), told: Pushed["kind"][] = [];
    client.onPush((p) => told.push(p.kind));
    await client.kernel;
    const [a, b] = await Promise.all([cylinder(2, "Two"), cylinder(3, "Three", 20)].map((call, i) => client.request({ kind: "mutate", mutation: { call, intent: "test", expectedRevision: i } })));
    expect([a, b]).toMatchObject([{ kind: "mutated", ok: true }, { kind: "mutated", ok: true }]);
    expect(told).toEqual(["kernel.restarted"]);
  });

  it("as an agent does hears that the design was built anew, which can lack a step now", async () => {
    const trap = await crashing("primitive", 1, radius(2)), context = toolContext(new CadRuntime(trap.kernel, solver)), told: Pushed["kind"][] = [];
    context.onPush((p) => told.push(p.kind));
    expect(await context.mutate(cylinder(2, "Two"), context.meta("test"))).toMatchObject({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(told).toContain("kernel.restarted");
  });

  it("as an agent does is refused with what to do", async () => {
    const trap = await crashing("primitive", Infinity, radius(2)), context = toolContext(new CadRuntime(trap.kernel, solver));
    const run = (call: OpCall) => context.mutate(call, context.meta("test"));
    expect(await run(cylinder(1, "One"))).toMatchObject({ ok: true });
    expect(await run(cylinder(2, "Two", 20))).toMatchObject({ ok: false, error: { code: "KernelFailed", fix: expect.any(String), recovery: expect.stringContaining("nothing was changed") } });
    expect(await run(cylinder(3, "Three", 20))).toMatchObject({ ok: true });
  });

  it("to convert a solidcraft file gets it although the design could not be built anew at once", async () => {
    const depth = (d: number) => ({ extent }: RequestOf<"extrude">) => JSON.stringify(extent).includes(String(d));
    const trap = await crashing("extrude", 1, depth(7)), ops = new DesignOps(trap.kernel, solver);
    const rebuild = ops.rebuild.bind(ops);
    let threw = 0;
    ops.rebuild = () => {
      if (threw++ === 0) throw new Error("not built");
      rebuild();
    };
    const read = readSolidcraftFile(documentOf([outlines(1, XY, square(0, 0, 10)), extrude(2, 1, { distance: "7" }, "Body7")]));
    if (!read.ok) throw new Error(read.what);
    const report = await convertSolidcraft(read.file, ops, trap.kernel);
    expect(threw).toBe(2);
    expect(report.left_out).toEqual([]);
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Body7"]);
  });

  it("to convert a solidcraft file is told of all that is not in it where the design cannot be built anew", async () => {
    const trap = await crashing("extrude", 1), ops = new DesignOps(trap.kernel, solver);
    let threw = 0;
    ops.rebuild = () => {
      threw++;
      throw new Error("not built");
    };
    const read = readSolidcraftFile(documentOf([5, 7].flatMap((d, i) => [outlines(2 * i + 1, XY, square(30 * i, 0, 10)), extrude(2 * i + 2, 2 * i + 1, { distance: String(d) }, `Body${d}`)]), { metadata: { author: "Ada" }, canvases: [{ name: "Photo", plane: XY }] }));
    if (!read.ok) throw new Error(read.what);
    const report = await convertSolidcraft(read.file, ops, trap.kernel);
    expect(threw).toBe(20);
    const before = "OpenCascade crashed before it, and the design could not be built again";
    expect(report.left_out.map((x) => [x.type, x.why])).toEqual([["extrude", "OpenCascade crashed on it"], ["sketch", before], ["extrude", before], ["metadata", before], ["canvas", before]]);
    expect(ops.entries().filter((e) => e.entry.kind === "op" && e.entry.command === "solid.extrude")).toEqual([]);
  });

  it("to convert a damaged solidcraft file gets what was built before the kernel was gone", async () => {
    const trap = await crashing("extrude", 1, ({ extent }) => JSON.stringify(extent).includes("7")), ops = new DesignOps(trap.kernel, solver);
    trap.kernel.restart = () => Promise.reject(new Error("no new instance"));
    const read = readSolidcraftFile(documentOf([5, 7].flatMap((d, i) => [outlines(2 * i + 1, XY, square(30 * i, 0, 10)), extrude(2 * i + 2, 2 * i + 1, { distance: String(d) }, `Body${d}`)]), {
      components: [{ id: { toString: 0 } }, { id: 1, name: "Arm", parent: 0 }],
      occurrences: [1, 2].map((id) => ({ id, name: `Arm ${id}`, component: 1, parent: 0 })),
    }));
    if (!read.ok) throw new Error(read.what);
    const report = await convertSolidcraft(read.file, ops, trap.kernel);
    expect(report).toMatchObject({ features: 4, converted: 3 });
    expect(report.left_out.map((x) => x.type)).toEqual(expect.arrayContaining(["extrude", "occurrence"]));
  });

  it("to convert a solidcraft file gets it without the feature that crashes", async () => {
    const depth = (d: number) => ({ extent }: RequestOf<"extrude">) => JSON.stringify(extent).includes(String(d));
    const trap = await crashing("extrude", Infinity, depth(7)), ops = new DesignOps(trap.kernel, solver);
    const features = [5, 7, 9].flatMap((d, i) => [outlines(2 * i + 1, XY, square(30 * i, 0, 10)), extrude(2 * i + 2, 2 * i + 1, { distance: String(d) }, `Body${d}`)]);
    const read = readSolidcraftFile(documentOf(features));
    if (!read.ok) throw new Error(read.what);
    const report = await convertSolidcraft(read.file, ops, trap.kernel);
    expect(trap.trapped).toBe(2);
    expect(report.left_out).toEqual([expect.objectContaining({ why: "OpenCascade crashed on it" })]);
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Body5", "Body9"]);
    expect(ops.displayBodies().map((b) => trap.kernel.take({ op: "measure", body: b.body }).volume_mm3)).toEqual([expect.closeTo(500, 6), expect.closeTo(900, 6)]);
  });
});

function never(): never {
  throw new Error("not that");
}
