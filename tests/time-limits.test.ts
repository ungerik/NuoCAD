// Time limits (src/kernel/limits.ts, CadRuntime): a call that runs into its caller's limit is refused as Stopped, and
// leaves the design, its revision and what was built of it as they were. Where a call stops is made exact by a clock that
// moves by one whenever it is read.

import { afterEach, describe, expect, it, vi } from "vitest";
import { KernelStopped } from "../src/kernel/limits.js";
import { initKernel } from "../src/kernel/load-module.js";
import { toolContext } from "../src/mcp/context.js";
import { callTool } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { OpCall, Response } from "../src/runtime/protocol.js";
import { solver } from "./support.js";

const execute = (id: string, params: Record<string, unknown>): OpCall => ({ op: "execute", id, params });
const runtime = async () => new CadRuntime(await initKernel(), solver);

function apply(rt: CadRuntime, call: OpCall, limitMs?: number): Extract<Response, { kind: "applied" }> {
  const r = rt.handle({ kind: "apply", mutation: { call, intent: "test", expectedRevision: rt.ops.revision, ...(limitMs !== undefined ? { limitMs } : {}) } });
  if (r.kind !== "applied") throw new Error(JSON.stringify(r).slice(0, 400));
  return r;
}
const landed = (rt: CadRuntime, call: OpCall) => {
  const r = apply(rt, call);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
};

/** A plate with a boss joined to it, rounded, with holes cut through, a clearance to keep and a split: steps whose own code
 *  gets over failures of the kernel, and steps that read bodies of others. Answers the plate's step. */
function plate(rt: CadRuntime): string {
  const { feature } = landed(rt, execute("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 6, name: "Plate" }));
  landed(rt, execute("solid.cylinder", { base: [20, 15, 0], radius: 8, height: 15, operation: "join", targets: ["Plate"] }));
  landed(rt, execute("solid.fillet", { edges: [{ step: feature, role: "+x|+y" }], radius: 3 }));
  landed(rt, execute("solid.cylinder", { base: [20, 15, -1], radius: 3, height: 30, operation: "cut", targets: ["Plate"] }));
  landed(rt, execute("solid.box", { corner: [60, 0, 0], length: 5, width: 5, height: 5, name: "Peg" }));
  landed(rt, execute("requirement.clearance", { prose: "the peg stands clear", a: "Plate", b: "Peg", min_mm: 5 }));
  return feature;
}

/** The design without what differs from one runtime to another: ids, in the order they come, and whether a step was built
 *  again. */
const shown = (rt: CadRuntime): unknown => {
  const text = JSON.stringify(rt.ops.getState(), (k, v: unknown) => (k === "memoHit" ? undefined : v)), ids: string[] = [];
  return JSON.parse(text.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, (id) => `id-${ids.includes(id) ? ids.indexOf(id) : ids.push(id) - 1}`));
};

/** Makes the clock move by one ms whenever it is read. */
function steppedClock(): void {
  let t = 0;
  vi.spyOn(performance, "now").mockImplementation(() => ++t);
}
afterEach(() => void vi.restoreAllMocks());

describe("a call with a time limit", () => {
  it("leaves the design as it was wherever it stops, and the next one builds what it would have", async () => {
    const rt = await runtime(), step = plate(rt), other = await runtime();
    const amend = (stepId: string, width: number): OpCall => ({ op: "amend", stepId, params: { width } });
    landed(other, amend(plate(other), 34));
    const before = shown(rt), log = JSON.stringify(rt.ops.entries());
    let stops = 0;
    for (let limit = 1; ; limit++) {
      steppedClock();
      const r = apply(rt, amend(step, 34), limit);
      vi.restoreAllMocks();
      if (r.ok) break;
      expect(r.error, `a limit of ${limit}`).toMatchObject({ code: "Stopped", sideEffects: "none", context: { limit_s: limit / 1000 } });
      expect(shown(rt), `a limit of ${limit}`).toEqual(before);
      expect(JSON.stringify(rt.ops.entries())).toBe(log);
      stops++;
    }
    expect(stops).toBeGreaterThan(5);
    expect(shown(rt)).toEqual(shown(other));
  });

  it("holds for a preview with its meshes, and for a read", async () => {
    const rt = await runtime(), step = plate(rt), before = shown(rt);
    const call: OpCall = { op: "amend", stepId: step, params: { width: 36 } };
    const wanted = rt.handle({ kind: "preview", call });
    if (wanted.kind !== "preview" || !wanted.ok) throw new Error("no preview");
    const size = (r: typeof wanted) => r.preview.bodies.map((b) => r.preview.meshes[b.meshId]?.indices.length);
    const again = await runtime(), same: OpCall = { ...call, stepId: plate(again) };
    for (let limit = 1, stops = 0; ; limit++, stops++) {
      steppedClock();
      const r = again.handle({ kind: "preview", call: same, limitMs: limit });
      vi.restoreAllMocks();
      if (r.kind !== "preview") throw new Error(JSON.stringify(r).slice(0, 300));
      if (r.ok) {
        expect(stops).toBeGreaterThan(5);
        expect(size(r)).toEqual(size(wanted));
        break;
      }
      expect(r.error.code).toBe("Stopped");
    }
    expect(shown(rt)).toEqual(before);
    steppedClock();
    const read = { kind: "read", id: "inspect.section.measure", params: { plane: { origin: [0, 15, 0], normal: [0, 1, 0] } } } as const;
    expect(rt.handle({ ...read, limitMs: 1 })).toMatchObject({ kind: "read", ok: false, error: { code: "Stopped" } });
    expect(rt.handle(read)).toMatchObject({ kind: "read", ok: true });
  });

  it("keeps no design that went without what was stopped, as a comparison would", async () => {
    const rt = await runtime(), { feature } = landed(rt, execute("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "B" }));
    landed(rt, execute("sketch.create", { plane: "XY" }));
    landed(rt, execute("sketch.project", { refs: [{ body: { step: feature } }] }));
    landed(rt, execute("sketch.finish", {}));
    const compare = { kind: "read", id: "inspect.compare_designs", params: { a: { revision: 3 } } } as const;
    const fresh = () => (rt.ops.rebuild(), rt);
    const wanted = JSON.stringify(fresh().handle(compare));
    expect(wanted).toContain('"ok":true');
    let stops = 0;
    for (let limit = 1; ; limit++, stops++) {
      fresh();
      steppedClock();
      const r = rt.handle({ ...compare, limitMs: limit });
      vi.restoreAllMocks();
      expect(JSON.stringify(rt.handle(compare)), `after a limit of ${limit}`).toBe(wanted);
      if (r.kind === "read" && r.ok) break;
    }
    expect(stops).toBeGreaterThan(3);
  });

  it("stops inside a long request of the kernel", async () => {
    const kernel = await initKernel(), rt = new CadRuntime(kernel, solver);
    landed(rt, execute("solid.box", { corner: [0, 0, 0], length: 200, width: 200, height: 5, name: "Sheet" }));
    landed(rt, execute("solid.cylinder", { base: [5, 5, -1], radius: 1, height: 10, name: "Pin" }));
    landed(rt, execute("solid.pattern.rectangular", { bodies: ["Pin"], dir1: [1, 0, 0], count1: 12, spacing1: 15, dir2: [0, 1, 0], count2: 12, spacing2: 15 }));
    const pins = rt.ops.getState().bodies.map((b) => b.name).filter((n) => n !== "Sheet"), revision = rt.ops.revision;
    const cut = execute("solid.combine", { operation: "cut", target: "Sheet", tools: pins });
    expect(pins).toHaveLength(144);
    const stopped = vi.fn(), run = kernel.instance.run.bind(kernel.instance);
    vi.spyOn(kernel.instance, "run").mockImplementation((...args) => {
      const reply = run(...args);
      if (reply && reply !== "noMemory" && reply.text.includes('"stopped"')) stopped();
      return reply;
    });
    expect(apply(rt, cut, 50)).toMatchObject({ ok: false, error: { code: "Stopped" }, revision });
    expect(stopped).toHaveBeenCalledOnce();
    expect(apply(rt, cut)).toMatchObject({ ok: true });
  });

  it("refuses what got over the stop on its way", async () => {
    const kernel = await initKernel();
    const { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [1, 1, 1] }, frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } });
    steppedClock();
    const swallow = () => {
      try {
        for (;;) kernel.take({ op: "measure", body });
      } catch {
        return "made do";
      }
    };
    expect(() => kernel.within(5, swallow)).toThrow(KernelStopped);
    expect(kernel.stopped).toBe(false);
    expect(kernel.within(1e6, () => kernel.take({ op: "measure", body }).volume_mm3)).toBeCloseTo(1, 9);
  });

  it("is given by an agent in seconds", async () => {
    const rt = await runtime(), ctx = toolContext(rt), tools = nuocadTools();
    const box = { id: "solid.box", params: { corner: [0, 0, 0], length: 4, width: 4, height: 4, name: "Box" }, intent: "a box", expected_revision: 0 };
    expect((await callTool(tools, "execute", { ...box, limit_s: 0 }, ctx)).structured).toMatchObject({ error: { code: "BadParams" } });
    expect((await callTool(tools, "execute", { ...box, limit_s: 1e-6 }, ctx)).structured).toMatchObject({ error: { code: "Stopped", context: { limit_s: 1e-6 } } });
    expect((await callTool(tools, "execute", { ...box, limit_s: 60 }, ctx)).structured).toMatchObject({ revision: 1 });
    expect((await callTool(tools, "read", { id: "inspect.measure", params: {}, limit_s: -1 }, ctx)).structured).toMatchObject({ error: { code: "BadParams" } });
  });
});
