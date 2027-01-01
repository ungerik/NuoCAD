// Bodies the kernel module frees because nothing of the design reaches them any more (src/ops/held.ts, CadRuntime.tidy,
// docs/kernel-api.md "Who holds a body"). Where bodies are counted the finalizers are off, so what is freed there was let
// go. That nothing is let go too early is held by the recorded sessions, which free after every step
// (tests/sessions-recorded.ts).

import fs from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { loadKernel } from "../src/kernel/load-module.js";
import { ModuleKernel } from "../src/kernel/module.js";
import type { Body } from "../src/kernel/types.js";
import { heldBodies } from "../src/ops/held.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { BodyLedger } from "../src/kernel/keeps.js";
import type { OpCall, Request, Response } from "../src/runtime/protocol.js";
import { solver } from "./support.js";

/** A kernel that tells its ledger: how many bodies the runtime's requests made that are not freed. */
class Counting extends ModuleKernel {
  made: BodyLedger | null = null;
  override ledger(): BodyLedger {
    return (this.made = super.ledger());
  }
  get live(): number {
    return this.made?.live.size ?? 0;
  }
}

async function start() {
  const kernel = new Counting(await loadKernel(), { finalizers: false });
  const rt = new CadRuntime(kernel, solver);
  const ask = <K extends Response["kind"]>(req: Request, kind: K): Extract<Response, { kind: K }> => {
    const r = rt.handle(req);
    if (r.kind !== kind || ("ok" in r && !r.ok)) throw new Error(JSON.stringify("error" in r ? r.error : r.kind));
    return r as Extract<Response, { kind: K }>;
  };
  /** Runs a change and answers the step it made. */
  const run = (call: OpCall): string => {
    const r = ask({ kind: "mutate", mutation: { call, intent: "a step", expectedRevision: rt.ops.revision } }, "mutated");
    return r.ok ? r.result.feature : "";
  };
  const execute = (id: string, params: Record<string, unknown>) => run({ op: "execute", id, params } as OpCall);
  return { kernel, rt, ask, run, execute };
}

describe("bodies that nothing holds", () => {
  it("are freed in a long editing session: with edits, undo and redo, previews, a comparison and a replay it settles", async () => {
    const { kernel, rt, ask, run, execute } = await start();
    const box = execute("solid.box", { length: 20, width: 20, height: 10, corner: [0, 0, 0] });
    execute("solid.cylinder", { radius: 4, height: 30, base: [10, 10, -5] });
    const names = () => rt.ops.getState().bodies.map((b) => b.name);
    const [block, pin] = names();
    execute("solid.combine", { target: block, tools: [pin], operation: "cut" });
    const pass = () => {
      for (const height of [12, 10]) run({ op: "amend", stepId: box, params: { length: 20, width: 20, height, corner: [0, 0, 0] } } as OpCall);
      run({ op: "undo" } as OpCall);
      run({ op: "redo" } as OpCall);
      ask({ kind: "preview", call: { op: "execute", id: "solid.sphere", params: { radius: 3 } } as OpCall }, "preview");
      ask({ kind: "read", id: "inspect.compare_designs", params: { a: { revision: 3 }, b: { revision: null } } }, "read");
      ask({ kind: "replay.begin" }, "replay.begun");
      for (const upTo of [1, 3]) ask({ kind: "replay.show", history: "path", upTo }, "replay.shown");
      ask({ kind: "replay.end" }, "snapshot");
      rt.tidy(true);
      return kernel.live;
    };
    const first = pass(), memory = kernel.memoryBytes(), after = [first, ...Array.from({ length: 11 }, pass)];
    expect(kernel.memoryBytes()).toBe(memory);
    expect(names()).toEqual([block]);
    // Each preview leaves its one body in the replayer's memo, which holds 200 steps; nothing else is added.
    expect(after.slice(3).map((x, i) => x - after[i + 2]!), String(after)).toEqual(Array(9).fill(1));
  });

  it("are freed when another design takes the open one's place", async () => {
    const { kernel, ask, execute } = await start();
    execute("solid.box", { length: 20, width: 20, height: 10, corner: [0, 0, 0] });
    expect(kernel.live).toBeGreaterThan(0);
    const [body] = ask({ kind: "snapshot" }, "snapshot").snapshot.bodies;
    expect(body).toBeDefined();
    ask({ kind: "new" }, "snapshot");
    expect(kernel.live).toBe(0);
  });

  it("are freed of a converted solidcraft design, too, once it was opened and another took its place", async () => {
    const { kernel, rt, ask } = await start();
    const c = await rt.aside({ kind: "design.convert", bytes: new Uint8Array(fs.readFileSync(new URL("./fixtures/solidcraft/bracket.sc", import.meta.url))) })!;
    if (c.kind !== "design.converted" || !c.ok) throw new Error(JSON.stringify(c));
    ask({ kind: "open", log: c.log, assets: c.assets }, "opened");
    expect(kernel.live).toBeGreaterThan(3);
    ask({ kind: "new" }, "snapshot");
    expect(kernel.live).toBe(0);
  });

  it("are freed without being asked once many came", async () => {
    const { kernel, ask } = await start();
    for (let i = 0; i < 460; i++) ask({ kind: "preview", call: { op: "execute", id: "solid.sphere", params: { radius: 1 + i / 50 } } as OpCall }, "preview");
    // The memo's 200 steps, and at most as many again before the next look.
    expect(kernel.live).toBeLessThan(440);
  });

  it("leave those of another runtime, and those made for none, on the same kernel", async () => {
    const { kernel, rt, execute } = await start(), other = new CadRuntime(kernel, solver);
    const own = kernel.take({ op: "primitive", solid: { kind: "box", size: [1, 2, 3] }, frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } }).body;
    execute("solid.box", { length: 20, width: 20, height: 10, corner: [0, 0, 0] });
    other.handle({ kind: "new" });
    rt.handle({ kind: "new" });
    other.tidy(true);
    expect(kernel.take({ op: "measure", body: own }).volume_mm3).toBeCloseTo(6);
  });
});

describe("a kernel that nobody has any more", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;

  it("gives its session and bodies back, as when a host drops a runtime", async () => {
    const instance = await loadKernel(), closed = vi.spyOn(instance, "close");
    try {
      for (let i = 0; i < 5; i++) {
        const rt = new CadRuntime(new ModuleKernel(instance), solver);
        rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "solid.sphere", params: { radius: 3 } } as OpCall, intent: "a ball", expectedRevision: 0 } });
        expect(rt.ops.getState().bodies).toHaveLength(1);
      }
      // The engine may still have the last one on its stack.
      for (let i = 0; i < 50 && closed.mock.calls.length < 4; i++) {
        collect();
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(new Set(closed.mock.calls.map(([session]) => session)).size).toBeGreaterThanOrEqual(4);
    } finally {
      closed.mockRestore();
    }
  });
});

describe("the bodies a design holds", () => {
  const body = (): Body => ({ __brand: "Body" });

  it("are looked for in the design alone, not in the kernel its replayer reads with", async () => {
    const { kernel, rt, execute } = await start(), other = body();
    execute("solid.box", { length: 20, width: 20, height: 10, corner: [0, 0, 0] });
    // Makes the replayer's reads of the kernel.
    const { replayer } = rt.ops as unknown as { replayer: { reads: unknown } };
    expect(replayer.reads).toBeDefined();
    Object.assign(kernel, { ofAnotherDesign: [other] });
    const held = heldBodies([rt.ops], [kernel, solver]);
    expect(held.size).toBeGreaterThan(0);
    expect(held.has(other)).toBe(false);
  });

  it("are found in lists, maps and sets, and once where the ways to them go round", () => {
    const [a, b, c, d] = [body(), body(), body(), body()];
    const ring: Record<string, unknown> = { of: [[1, 2], new Map([["x", { deep: a }]])], and: new Set([b]) };
    ring["itself"] = ring;
    expect(heldBodies([ring, new Map([[c, 1]]), null, 7], [{ d }])).toEqual(new Set([a, b, c]));
    const others = { d };
    expect(heldBodies([{ others }], [others]).size).toBe(0);
    expect(heldBodies([["a name", a, 3]])).toEqual(new Set([a]));
  });
});
