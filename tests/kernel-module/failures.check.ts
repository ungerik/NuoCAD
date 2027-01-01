// What a failure leaves behind (docs/plans/2026-12-27-occt-kernel-module.md, "KM0 in more detail", 3): the bodies there
// were, and a next call that works; after a trap in the C++ side, an instance that refuses every call and can still be read.

import { describe, expect, it } from "vitest";
import { KernelFailure, type Body, type Topology, type Vec3 } from "../../src/kernel/types.js";
import { at, FLAT, roled } from "./exercise.js";
import { failureOf, MODULE_FOLDER, openModule } from "./module.js";
import { namedStackOf } from "../../scripts/kernel/symbols.js";

const cube = { op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT } as const;

describe("a failure", () => {
  it("is a KernelFailure with the module's record behind it", async () => {
    const kernel = await openModule(), { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT });
    const why = (() => {
      try {
        return kernel.take({ op: "fillet", body, edges: "all", radius: 50 });
      } catch (e) {
        return e;
      }
    })();
    expect((why as object).constructor).toBe(KernelFailure);
    expect((why as KernelFailure).failure).toMatchObject({ kind: { type: "notBuilt" }, debug: { attempts: [{ what: "a round of 50 mm on 12 edge(s)" }] } });
  });

  // The boolean of tests/primitives.test.ts that "takes the whole body". A body with a ball's face is copied another way.
  it.each([["a cylinder", false], ["one with a ball's dent", true]])("of a boolean names the faces of %s that OCCT blames", async (_, dented) => {
    const kernel = await openModule();
    const box = (corner: Vec3, size: Vec3) => kernel.take({ op: "primitive", solid: { kind: "box", size }, frame: at(corner) });
    const cut = (target: { body: Body; topology: Topology }, tool: { body: Body; topology: Topology }) => {
      const { body, topology } = kernel.take({ op: "boolean", operation: "cut", target: roled(target), tools: [roled(tool)] });
      return { body: body!, topology };
    };
    let part = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 6 }, frame: FLAT });
    if (dented) part = cut(part, kernel.take({ op: "primitive", solid: { kind: "sphere", radius: 1 }, frame: at([5, 5, 0]) }));
    part = cut(part, box([-11, 0, 0], [22, 11, 4]));
    const why = (() => {
      try {
        return cut(part, box([0, -11, 2], [11, 11, 4]));
      } catch (e) {
        return e;
      }
    })();
    const kind = (why as KernelFailure).failure!.kind;
    if (kind.type !== "notBuilt") throw new Error(kind.type);
    const unused = kind.alerts.find((x) => x.code === "BOPAlgo_AlertSolidBuilderUnusedFaces");
    expect(unused?.parts).toContainEqual({ input: 0, kind: "face", index: 0 });
    expect(kind.alerts.every((x) => x.parts.length > 0)).toBe(true);
  });

  it("of a fillet and a panic leave the bodies as they were, and the next call works", async () => {
    const kernel = await openModule(), session = kernel.instance.open();
    const run = (r: Parameters<typeof session.run>[0]) => session.run(r);
    const box = session.run(cube);
    if (!box.ok) throw new Error("no cube");
    const { body } = box.value;
    const bytes = () => {
      const r = session.run({ op: "writeBodies", bodies: [body] });
      if (!r.ok) throw new Error(r.failure.detail);
      return [...r.value];
    };
    const before = bytes();

    const tooLarge = run({ op: "fillet", body, edges: "all", radius: 50 });
    if (tooLarge.ok) throw new Error("a 50 mm fillet on a 10 mm box was built");
    // One body, also where the request names it again as the one its edges were read from.
    const twice = run({ op: "fillet", body, edges: [[0, 0, 5]], radius: 50, namedOn: [body] });
    expect(twice.ok ? null : twice.failure.debug.given).toEqual([{ faces: 6, edges: 12 }]);
    expect(tooLarge.failure).toMatchObject({ operation: "fillet", kind: { type: "notBuilt" }, input: "radius 50 on all edges", debug: { panic: null, liveBodies: 1 } });
    expect(tooLarge.failure.debug.attempts.length + tooLarge.failure.debug.checks.length + (tooLarge.failure.debug.call ? 1 : 0)).toBeGreaterThan(0);
    expect(bytes()).toEqual(before);

    const panicked = run({ op: "fail", how: "panic" });
    if (panicked.ok) throw new Error("no panic");
    expect(panicked.failure).toMatchObject({ kind: { type: "internal", unusable: false }, debug: { panic: { message: "asked to panic" }, liveBodies: 1 } });
    expect(panicked.failure.debug.panic!.place).toMatch(/session\.rs:\d+$/);
    expect(bytes()).toEqual(before);

    // The next body is the second there is: neither failure left one.
    const next = run({ op: "fillet", body, edges: "all", radius: 2 });
    expect(next.ok).toBe(true);
    expect(failureOf(kernel, { op: "fail", how: "panic" }).debug.liveBodies).toBe(0);
    const count = run({ op: "fail", how: "panic" });
    expect(count.ok ? null : count.failure.debug.liveBodies).toBe(2);
    expect(kernel.instance.crash).toBeNull();
  });

  it("at the deadline says which operation it was and what that was given", async () => {
    const session = (await openModule()).instance.open(), box = session.run(cube);
    if (!box.ok) throw new Error("no cube");
    const late = session.run({ op: "fillet", body: box.value.body, edges: "all", radius: 1 }, { deadlineMs: 0 });
    expect(late.ok ? null : late.failure).toMatchObject({ operation: "fillet", kind: { type: "stopped" }, input: "radius 1 on all edges" });
  });

  it("by a panic that leaves a session half changed ends the instance", async () => {
    const kernel = await openModule();
    const half = failureOf(kernel, { op: "fail", how: "panicHalfway" });
    expect(half).toMatchObject({ kind: { type: "internal", unusable: true }, debug: { panic: { message: "asked to panic halfway" } } });
    expect(kernel.instance.crash!.message).toBe(half.detail);
    expect(() => kernel.take({ op: "primitive", solid: { kind: "sphere", radius: 1 }, frame: FLAT })).toThrow("restart the process before building again");
  });

  it("by a trap ends the instance: its calls are refused, its notes can be read, others go on", async () => {
    const kernel = await openModule(), other = await openModule();
    const { body } = kernel.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT });
    const id = kernel.idOf(body);
    kernel.take({ op: "measure", body });
    const trapped = failureOf(kernel, { op: "fail", how: "trap" });
    expect(trapped.kind).toEqual({ type: "crashed", retried: false });
    // What the dead instance's memory says: the operation, and the call that did not come back.
    expect(trapped.debug.messages).toContain("begin fail");
    expect(trapped.debug.messages.at(-1)).toBe("last call into the C++ side: nk_trap");
    expect(kernel.instance.debugArea()!.calls.at(-1)!.text).toBe("nk_trap");

    const crash = kernel.instance.crash!;
    // The checked builds carry the names themselves.
    const stack = namedStackOf(crash.stack, MODULE_FOLDER);
    // The optimizer may have put the shim's function and `perform` into their caller; the notes above name the first in any case.
    expect(stack).toMatch(/Session[^\n]*run[\s\S]*nuocad_run/);
    if (stack !== crash.stack) expect(stack).toMatch(/ at kernel\/occt\/shim\/debug\.cpp:\d+ \([\s\S]* at kernel\/wasm\/src\/lib\.rs:\d+ \(/);

    const later = failureOf(kernel, { op: "topology", body: id });
    expect(later.kind).toEqual({ type: "crashed", retried: false });
    expect(later.detail).toBe(`the OCCT module trapped earlier (${crash.message}); restart the process before building again`);
    expect(() => kernel.take({ op: "measure", body })).toThrow(expect.objectContaining({ operation: "measure", detail: later.detail, inputSummary: "module state" }));
    expect(() => kernel.take({ op: "primitive", solid: { kind: "sphere", radius: 1 }, frame: FLAT })).toThrow(later.detail);
    expect(other.take({ op: "measure", body: other.take({ op: "primitive", solid: { kind: "box", size: [2, 2, 2] }, frame: FLAT }).body }).volume_mm3).toBeCloseTo(8, 9);
  });
});
