// Every request and every answer of the kernel module's interface once, through the types generated from the Rust ones.

import { describe, expect, it } from "vitest";
import { everyCall } from "../kernel-gate/every.js";
import { requestOf, wired } from "../kernel-gate/wire.js";
import { kernel as ships } from "../support.js";
import { answerTo, misfitOf } from "./conforms.js";
import { everyOperation, FLAT } from "./exercise.js";
import { failureOf, holedPlates, MODULE_FOLDER, moduleFiles, openModule, stepFile } from "./module.js";
import { KernelInstance } from "../../src/kernel/client/instance.js";
import { FAMILIES, type Failure } from "../../src/kernel/generated/api.js";
import { OPS } from "../../src/kernel/operations.js";

const kernel = await openModule();

/** Three sides of a square: a patch through them can't bulge yet. */
const SIDES = ([[[0, 0], [10, 0]], [[10, 0], [10, 10]], [[10, 10], [0, 10]]] as const).map(([from, to], k) => ({ chain: [{ kind: "line", from, to, curveId: `s${k}` }], label: `s${k}`, continuity: "g0" }) as const);

describe("the module's interface", () => {
  const steps = everyOperation(kernel, stepFile());

  it("answers each operation in the form of its type", () => {
    for (const { op, result } of steps) {
      if (!result.ok) throw new Error(op);
      const { ok: _, ...done } = result;
      expect(misfitOf(done, `Done<${answerTo(op)}>`), op).toBeNull();
    }
    expect(new Set([...steps.map((s) => s.op), "fail"])).toEqual(new Set([...OPS, ...FAMILIES.session]));
  });

  it("has every operation, and its request can be read", () => {
    expect(new Set<string>(OPS)).toEqual(new Set(Object.entries(FAMILIES).flatMap(([family, methods]) => (family === "session" ? [] : methods))));
    const b = wired();
    // On numbers of bodies it has not: one it can't read is refused as such, for its types would not be the client's.
    for (const c of everyCall(ships, stepFile())) {
      const answer = kernel.request(requestOf(b, c));
      if (!answer.ok) expect(answer.failure.kind.type, c.request.op).not.toBe("request");
    }
  });

  it("takes a picked point that is no number for a place where no edge is", () => {
    const { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT }), nowhere = failureOf(kernel, { op: "fillet", body: kernel.idOf(body), edges: [[1e9, 0, 0]], radius: 1 });
    const none = failureOf(kernel, { op: "fillet", body: kernel.idOf(body), edges: [[NaN, 0, 0]], radius: 1 });
    expect(none.kind).toEqual(nowhere.kind);
    expect(failureOf(kernel, { op: "fillet", body: kernel.idOf(body), edges: "all", radius: Infinity })).toMatchObject({ kind: { type: "refused", refusal: "input" }, detail: "every number must be finite, and radius is not" });
  });

  it("notices an answer of another form", () => {
    const { result } = steps.find((s) => s.op === "measure")!;
    if (!result.ok) throw new Error("measure");
    const { ok: _, ...done } = result;
    expect(misfitOf(done, "Done<Measures>")).toBeNull();
    expect(misfitOf({ ...done, value: { ...(done.value as object), faces: "6" } }, "Done<Measures>")).toContain("it.value.faces");
    expect(misfitOf({ ...done, notices: undefined }, "Done<Measures>")).toContain("it.notices");
    expect(misfitOf(done, "Done<Topology>")).not.toBeNull();
  });

  it("says each kind of failure in the form of its type", () => {
    const cube = kernel.request({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT });
    if (!cube.ok) throw new Error("no cube");
    const { body } = cube.value, large = holedPlates(kernel, 12);
    const failures: Failure[] = [
      failureOf(kernel, { op: "tessellate", body, purpose: "print", tolerance: -1 }),
      failureOf(kernel, { op: "measure", body: { ...body, serial: 1e9 } }),
      failureOf(kernel, { op: "measure" } as never),
      failureOf(kernel, { op: "fillet", body, edges: "all", radius: 50 }),
      failureOf(kernel, { op: "boundaryLoop", frame: FLAT, sides: SIDES, crown: 1 }),
      failureOf(kernel, large.join, { deadlineMs: 20 }),
      failureOf(kernel, { op: "fail", how: "panic" }),
    ];
    for (const f of failures) expect(misfitOf(f, "Failure"), f.detail).toBeNull();
    expect(failures.map((f) => (f.kind.type === "refused" ? f.kind.refusal : f.kind.type))).toEqual(["input", "missing", "request", "notBuilt", "unsupported", "stopped", "internal"]);
  });

  it("says in the form of its type what the instance itself cannot say: that it crashed, or has no memory left", async () => {
    const measure = { op: "measure", body: { session: 1, serial: 1 } } as const;
    const ended = await openModule();
    const trap = failureOf(ended, { op: "fail", how: "trap" }), after = failureOf(ended, measure);
    const { start, source } = await moduleFiles();
    const full = await KernelInstance.load(async (options) => ({ ...((await start(options)) as object), _nuocad_alloc: () => 0 }), source);
    const noMemory = full.open().run(measure);
    if (noMemory.ok) throw new Error("no memory");
    for (const f of [trap, after, noMemory.failure]) expect(misfitOf(f, "Failure"), f.detail).toBeNull();
    expect([trap, after, noMemory.failure].map((f) => f.kind.type)).toEqual(["crashed", "crashed", "outOfMemory"]);
  });

  it("gives buffers that outlive the module's memory", () => {
    const { body } = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 5, height: 20 }, frame: FLAT });
    const mesh = kernel.take({ op: "tessellate", body, purpose: "display", tolerance: 0.01 });
    const before = [[...mesh.positions], [...mesh.normals], [...mesh.indices], [...mesh.lines]];
    const bytes = kernel.instance.memoryBytes, free = kernel.instance.reserve(bytes + 1e6);
    expect(kernel.instance.memoryBytes).toBeGreaterThan(bytes);
    free();
    expect([[...mesh.positions], [...mesh.normals], [...mesh.indices], [...mesh.lines]]).toEqual(before);
    // And the module goes on in its larger memory.
    expect([...kernel.take({ op: "tessellate", body, purpose: "display", tolerance: 0.01 }).positions]).toEqual(before[0]);
  });

  // Not with a sanitizer, which needs a part of the memory for itself.
  it.skipIf(/-(asan|ubsan)$/.test(MODULE_FOLDER))("works in memory past 2 GB, where addresses are negative numbers to JavaScript", async () => {
    const high = await openModule(), taken = [0, 1, 2].map(() => high.instance.reserve(0.75e9));
    expect(high.instance.memoryTaken).toBeGreaterThan(2 ** 31);
    const { body } = high.take({ op: "primitive", solid: { kind: "cylinder", radius: 5, height: 20 }, frame: FLAT });
    expect(high.take({ op: "tessellate", body, purpose: "display", tolerance: 0.01 })).toEqual(kernel.take({ op: "tessellate", body: kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 5, height: 20 }, frame: FLAT }).body, purpose: "display", tolerance: 0.01 }));
    expect(high.instance.crash).toBeNull();
    for (const free of taken) free();
  });

  it("refuses what is not of its session", () => {
    const other = kernel.instance.open();
    const { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [1, 1, 1] }, frame: FLAT });
    const r = other.run({ op: "measure", body: kernel.idOf(body) });
    expect(r.ok ? null : r.failure.detail).toBe("the kernel holds no such body");
    // Nor does it free one.
    other.release(kernel.idOf(body));
    expect(kernel.take({ op: "measure", body }).volume_mm3).toBeCloseTo(1, 9);
    other.close();
    const closed = other.run({ op: "measure", body: kernel.idOf(body) });
    expect(closed.ok ? null : closed.failure.detail).toBe("the session is closed");
  });
});
