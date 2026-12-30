// Which kernel runs, and how it loads: NuoCAD's module once per process, again after a crash, or with
// NUOCAD_KERNEL=replicad the kernel before it (src/kernel/load-module.ts, src/runtime/chosen.ts).

import { describe, expect, it } from "vitest";
import { loadKernel } from "../src/kernel/load-module.js";
import { ModuleKernel } from "../src/kernel/module.js";
import { chosenKernel, loadChosenRuntime, replicadIfChosen } from "../src/runtime/chosen.js";

const FLAT = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;

describe("the kernel of NuoCAD's commands and scripts", () => {
  it("is NuoCAD's module without a choice", async () => {
    expect(await replicadIfChosen({})).toBeNull();
    expect(await replicadIfChosen({ NUOCAD_KERNEL: "" })).toBeNull();
    expect(await chosenKernel({})).toBeInstanceOf(ModuleKernel);
  });

  it("is the one before with NUOCAD_KERNEL=replicad, which builds", async () => {
    const env = { NUOCAD_KERNEL: "replicad" }, kernel = await chosenKernel(env);
    expect(kernel).not.toBeInstanceOf(ModuleKernel);
    expect(kernel.measure(kernel.primitive({ kind: "box", size: [1, 2, 3] }, FLAT).body).volume_mm3).toBeCloseTo(6);
    expect((await loadChosenRuntime(env)).handle({ kind: "new" }).kind).toBe("snapshot");
  });

  it("is refused under another name", async () => {
    await expect(chosenKernel({ NUOCAD_KERNEL: "replicat" })).rejects.toThrow("NUOCAD_KERNEL is replicad or not set, not replicat");
  });
});

describe("loading the kernel module", () => {
  it("gives everyone one instance, and a new one after a crash", async () => {
    const [first, same] = await Promise.all([loadKernel(), loadKernel()]);
    expect(same).toBe(first);
    const old = first.open();
    expect(old.run({ op: "fail", how: "trap" }).ok).toBe(false);
    const next = await loadKernel();
    expect(next).not.toBe(first);
    const solid = { kind: "box", size: [1, 2, 3] } as const;
    expect(next.open().run({ op: "primitive", solid, frame: FLAT }).ok).toBe(true);
    expect(old.run({ op: "primitive", solid, frame: FLAT }).ok).toBe(false);
  });

  // A rejection that nobody handles ends a Node process; vitest reports one as an error of the run.
  it("needs no file of a caller's own once it is there, and does not mind that one's failure", async () => {
    const instance = await loadKernel(), unhandled: unknown[] = [];
    const hear = (e: unknown) => void unhandled.push(e);
    process.on("unhandledRejection", hear);
    try {
      expect(await loadKernel({ compiled: Promise.reject(new Error("no such file")) })).toBe(instance);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", hear);
    }
  });
});
