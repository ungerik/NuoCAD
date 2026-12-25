// inspect.parameter_variants and inspect.parameter_sweep (upstream crates/engine/src/cmd/parameter_sweep.rs at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6), called through PilotCadOps as an agent calls them. The cases of upstream's
// parameter_sweep_tests.rs with their values (its joints are not ported: the hole that runs off the plate stands for
// them), then what NuoCAD adds: requirements, steps an extension or an import builds, and the memo left alone.

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { inspectParameterSweep, inspectParameterVariants, type ParameterSweepResult, type ParameterVariantsResult } from "../src/ops/commands/inspect.parameter_sweep.js";
import { validate } from "../src/ops/schema.js";
import { PLATE, registerFixture } from "./extension-fixture.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const VARIANTS = "inspect.parameter_variants", SWEEP = "inspect.parameter_sweep";
const fresh = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const variants = (ops: PilotCadOps, list: unknown[]): ParameterVariantsResult => {
  const r = must(ops.read(VARIANTS, { variants: list })) as ParameterVariantsResult;
  expect(validate(VARIANTS, inspectParameterVariants.result!, r)).toBeNull();
  return r;
};
const sweep = (ops: PilotCadOps, params: Record<string, unknown>): ParameterSweepResult => {
  const r = must(ops.read(SWEEP, params)) as ParameterSweepResult;
  expect(validate(SWEEP, inspectParameterSweep.result!, r)).toBeNull();
  return r;
};
/** All of the design a change could show in. */
const whole = (ops: PilotCadOps) => JSON.stringify([ops.entries(), ops.getState(), must(ops.read("parameters.list", {})), must(ops.read("inspect.measure", {}))]);

/** Upstream's design: a box span × depth × 5, with a change of the depth undone. */
function spanned(): PilotCadOps {
  const ops = fresh();
  run(ops, "parameters.add", { name: "span", expression: "40 mm" });
  run(ops, "parameters.add", { name: "depth", expression: "10 mm" });
  run(ops, "solid.box", { length: "span", width: "depth", height: 5, name: "Slab" });
  run(ops, "parameters.change", { name: "depth", expression: "15 mm" });
  must(ops.edit.undo(meta(ops, "back to 10")));
  return ops;
}

/** Upstream's plate: 40 × 30 × 5 with a 6 mm hole through it at x = hx. */
function drilled(): PilotCadOps {
  const ops = fresh();
  run(ops, "parameters.add", { name: "hx", expression: "20 mm" });
  run(ops, "solid.box", { length: 40, width: 30, height: 5, corner: [0, 0, 0], name: "Plate" });
  run(ops, "solid.cylinder", { base: ["hx", 15, 0], axis: "Z", radius: 3, height: 5, operation: "cut", targets: ["Plate"] });
  return ops;
}

describe("inspect.parameter_variants", () => {
  it("rebuilds each set together from the open design, reports what breaks, and changes nothing", () => {
    const ops = spanned();
    const before = whole(ops);
    const r = variants(ops, [
      { name: "Wide", set: { span: 60, depth: "span / 2" } },
      { name: "Invalid expression", set: { span: "1 +" } },
      { name: "Broken solid", set: { span: 0 } },
      { name: "Deep", set: { depth: "20 mm" } },
    ]);
    const whole1 = (volume: number) => ({ bodies: 1, open_bodies_skipped: 0, unmeasured_bodies: 0, volume_mm3: expect.closeTo(volume, 6) as number });
    expect(r.baseline).toEqual(whole1(2000));
    expect(r.results.map((x) => [x.name, x.ok])).toEqual([["Wide", true], ["Invalid expression", false], ["Broken solid", false], ["Deep", true]]);
    expect(r.results[0]!.metrics).toEqual(whole1(9000));
    expect(r.results[1]!.error).toMatch(/span/);
    expect(r.results[1]!.diagnostics).toBeUndefined();
    const slab = ops.getState().steps.find((s) => s.command === "solid.box")!.stepId;
    expect(r.results[2]!.diagnostics!.failed).toEqual([{ feature: slab, name: expect.any(String), error: expect.any(String) }]);
    expect(r.results[2]!.metrics).toBeUndefined();
    expect(r.results[3]!.metrics).toEqual(whole1(4000));
    expect(whole(ops)).toBe(before);
    // The undone change is still there to redo.
    must(ops.edit.redo(meta(ops, "15 again")));
    expectClose((must(ops.inspect.measure({})).bodies[0]!).measures.volume_mm3, 3000);
  });

  it("refuses unknown names and unbounded or ambiguous input", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "span", expression: "40 mm" });
    const wide = { name: "Wide", set: { span: 60 } };
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`p${i}`, 1]));
    for (const list of [
      [],
      Array.from({ length: 13 }, (_, i) => ({ ...wide, name: `W${i}` })),
      [wide, { name: " Wide ", set: { span: 70 } }],
      [wide, { name: "Unknown", set: { missing: 2 } }],
      [{ name: "Blank", set: { span: " " } }],
      [{ name: " ", set: { span: 1 } }],
      [{ name: "x".repeat(81), set: { span: 1 } }],
      [{ name: "é".repeat(41), set: { span: 1 } }],
      [{ name: "None", set: {} }],
      [{ name: "Many", set: many }],
      [{ name: "Long", set: { span: `1 + ${"1".repeat(1000)}` } }],
      [{ name: "Null", set: { span: null } }],
      [{ name: "Extra", set: { span: 60 }, typo: true }],
    ])
      refused(ops.read(VARIANTS, { variants: list }), "BadParams");
    refused(ops.read(VARIANTS, {}), "BadParams");
    expect(refused(ops.read(VARIANTS, { variants: [{ name: "Unknown", set: { missing: 2 } }] }), "BadParams").what).toContain("no parameter `missing`");
  });

  it("counts open and closed bodies, and says which requirement a candidate misses", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "apart", expression: "2 mm" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "A" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: ["10 + apart", 0, 0], name: "B" });
    const requirement = run(ops, "requirement.clearance", { prose: "B stays 1 mm clear of A", a: "A", b: "B", min_mm: 1 }).feature;
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sheet's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [40, 10] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    run(ops, "surface.patch", { name: "Sheet" });
    const r = variants(ops, [{ name: "Tight", set: { apart: 0.5 } }, { name: "Loose", set: { apart: 1.5 } }]);
    expect(r.baseline).toMatchObject({ bodies: 3, open_bodies_skipped: 1, volume_mm3: expect.closeTo(2000, 6) });
    expect(r.results[0]).toMatchObject({ ok: false, metrics: { bodies: 3 }, diagnostics: { failed: [], requirements: [{ requirement, prose: "B stays 1 mm clear of A", status: "fail" }] } });
    expect(r.results[1]).toMatchObject({ ok: true, diagnostics: { requirements: [] } });
    // One the design misses already is no news.
    run(ops, "parameters.change", { name: "apart", expression: "0.5" });
    expect(variants(ops, [{ name: "Tighter", set: { apart: 0.25 } }]).results[0]).toMatchObject({ ok: true, diagnostics: { requirements: [] } });
  });

  it("counts a component's bodies once for each of its places", () => {
    // Upstream measures the design as the world shows it (cmd/inspect.rs world_state): a leg placed twice is two legs.
    const ops = fresh();
    run(ops, "parameters.add", { name: "tall", expression: "30 mm" });
    run(ops, "solid.box", { length: 100, width: 10, height: 5, name: "Top" });
    run(ops, "component.create", { name: "Leg" });
    run(ops, "solid.box", { length: 10, width: 10, height: "tall", name: "Post" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.copy", { component: "Leg", translate: [90, 0, 0] });
    const r = variants(ops, [{ name: "Taller", set: { tall: 40 } }]);
    expect(r.baseline).toEqual({ bodies: 3, open_bodies_skipped: 0, unmeasured_bodies: 0, volume_mm3: expect.closeTo(5000 + 2 * 3000, 6) as number });
    expect(r.results[0]!.metrics).toEqual({ bodies: 3, open_bodies_skipped: 0, unmeasured_bodies: 0, volume_mm3: expect.closeTo(5000 + 2 * 4000, 6) as number });
  });

  it("counts the pieces of a split body, and loses none at another size", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "long", expression: "30" });
    run(ops, "solid.box", { length: "long", width: 20, height: 10, name: "Bar" });
    run(ops, "solid.split_body", { body: "Bar", plane: { origin: [10, 0, 0], normal: [1, 0, 0] } });
    const r = variants(ops, [{ name: "Longer", set: { long: 40 } }, { name: "Short of the cut", set: { long: 5 } }]);
    expect(r.baseline).toMatchObject({ bodies: 2, volume_mm3: expect.closeTo(6000, 6) });
    expect(r.results[0]).toMatchObject({ ok: true, metrics: { bodies: 2, volume_mm3: expect.closeTo(8000, 6) } });
    expect(r.results[1]).toMatchObject({ ok: false });
    expect(r.results[1]!.diagnostics!.failed.length).toBeGreaterThan(0);
  });

  it("takes the bodies of a listed step as each copy has them", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "long", expression: "30" });
    run(ops, "solid.box", { length: 100, width: 20, height: 10, corner: [0, 0, -10], name: "Base" });
    run(ops, "solid.box", { length: "long", width: 20, height: 10, name: "Bar" });
    const split = run(ops, "solid.split_body", { body: "Bar", plane: { origin: [10, 0, 0], normal: [1, 0, 0] } }).feature;
    const combine = run(ops, "solid.combine", { target: "Base", tool_features: [split] });
    expect(combine.taken![0]!.bodies).toHaveLength(2);
    const before = whole(ops);
    const r = variants(ops, [{ name: "Longer", set: { long: 40 } }]);
    expect(r.baseline).toMatchObject({ bodies: 1, volume_mm3: expect.closeTo(26_000, 6) });
    expect(r.results[0]).toMatchObject({ ok: true, metrics: { bodies: 1, volume_mm3: expect.closeTo(28_000, 6) } });
    expect(whole(ops)).toBe(before);
  });

  it("rebuilds an imported body from its file in each copy", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "10" });
    run(ops, "solid.box", { length: "w", width: 10, height: 10, name: "Box" });
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${i & 1 ? 60 : 50} ${i & 2 ? 10 : 0} ${i & 4 ? 10 : 0}`);
    const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [`f ${a! + 1} ${b! + 1} ${c! + 1}`, `f ${a! + 1} ${c! + 1} ${d! + 1}`]);
    const { asset } = must(ops.addAsset(new TextEncoder().encode([...corners, ...sides].join("\n"))));
    run(ops, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 });
    const r = variants(ops, [{ name: "Wider", set: { w: 20 } }]);
    expect(r.results[0]).toMatchObject({ ok: true, diagnostics: { failed: [] }, metrics: { bodies: 2, volume_mm3: expect.closeTo(3000, 3) } });
  });

  it("starts each candidate from the open design while a sketch is open in it, and in a component", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "10" });
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    run(ops, "solid.box", { length: "w", width: 10, height: 10, name: "Box" });
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "being drawn")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 2 }, meta(ops, "a circle")));
    const before = whole(ops);
    expect(variants(ops, [{ name: "Twice", set: { w: "2 * 10" } }]).results[0]).toMatchObject({ ok: true, metrics: { volume_mm3: expect.closeTo(2000, 6) } });
    expect(whole(ops)).toBe(before);
    must(ops.sketch.finish({}, meta(ops, "the sketch is still open here")));
  });
});

describe("inspect.parameter_sweep", () => {
  it("warns where a cut runs off its plate, and leaves the design alone", () => {
    const ops = drilled();
    const before = whole(ops);
    const r = sweep(ops, { parameter: "hx", values: [10, "30 mm", 80] });
    expect(r.results.map((x) => [x.value, x.ok])).toEqual([[10, true], ["30 mm", true], [80, true]]);
    for (const x of r.results) expect(x.ms).toBeGreaterThanOrEqual(0);
    // A warning is no regression, as upstream has it: the cut still builds, and takes nothing.
    expect(r.results.map((x) => x.warned!.length)).toEqual([0, 0, 1]);
    expect(r.results[2]!.warned![0]).toMatchObject({ name: "Cylinder1", warning: expect.stringContaining("removes no material") });
    expect(r.summary).toMatchObject({ values: 3, ok: 3, failed: 0, sketches_flipped: 0 });
    expect(whole(ops)).toBe(before);
  });

  it("reports a step another step's failure takes with it, and not one that fails already", () => {
    const ops = drilled();
    const cut = ops.getState().steps.find((s) => s.command === "solid.cylinder")!.stepId;
    const rim = ops.getState().steps.find((s) => s.stepId === cut)!.topology!.edges.find((e) => /\+z.*:side$/.test(e.role))!;
    run(ops, "solid.fillet", { edges: [{ step: cut, role: rim.role }], radius: 0.5 });
    run(ops, "parameters.add", { name: "gone", expression: "5" });
    run(ops, "solid.box", { length: "gone", width: 5, height: 5, corner: [100, 0, 0], name: "Other" });
    run(ops, "parameters.change", { name: "gone", expression: "0" });
    expect(ops.getState().steps.filter((s) => s.status === "failed").map((s) => s.command)).toEqual(["solid.box"]);
    const r = sweep(ops, { parameter: "hx", values: [25, 80] });
    expect(r.results[0]).toMatchObject({ ok: true, failed: [] });
    // At 80 the cut misses the plate, and the fillet has no rim to round.
    expect(r.results[1]!.ok).toBe(false);
    expect(r.results[1]!.failed!.map((f) => f.name)).toEqual(["Fillet1"]);
    expect(r.summary).toMatchObject({ values: 2, ok: 1, failed: 1 });
  });

  it("says at which values a requirement is missed", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "apart", expression: "2 mm" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "A" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: ["10 + apart", 0, 0], name: "B" });
    const requirement = run(ops, "requirement.clearance", { prose: "B stays 1 mm clear of A", a: "A", b: "B", min_mm: 1 }).feature;
    const r = sweep(ops, { parameter: "apart", values: [0.5, 1.5] });
    expect(r.results[0]).toMatchObject({ ok: false, failed: [], requirements: [{ requirement, status: "fail" }] });
    expect(r.results[1]).toMatchObject({ ok: true, requirements: [] });
    expect(r.summary).toMatchObject({ values: 2, ok: 1, failed: 0, requirements: 1 });
  });

  it("reports a sketch plane that turns over", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "tilt", expression: "30 deg" });
    run(ops, "construct.plane.at_angle", { base: "XY", axis: "X", angle: "tilt", name: "Tilted" });
    must(ops.sketch.create({ plane: "Tilted", name: "OnTilted" }, meta(ops, "on the plane")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = sweep(ops, { parameter: "tilt", from: 30, to: 150, steps: 2 });
    expect(r.results.map((x) => x.value)).toEqual([30, 90, 150]);
    expect(r.results[1]!.ok).toBe(true);
    expect(r.results[2]!.sketches_flipped).toEqual([{ sketch: expect.any(String), name: "OnTilted", degrees: expect.closeTo(120, 1) }]);
    expect(r.summary).toMatchObject({ values: 3, ok: 2, sketches_flipped: 1 });
    // Ten steps when none are named.
    expect(sweep(ops, { parameter: "tilt", from: 0, to: 10 }).results.map((x) => x.value)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("finds the size from which a triangle no longer closes", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "base", expression: "20 mm" });
    must(ops.sketch.create({ plane: "XY", name: "Triangle" }, meta(ops, "a triangle")));
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [10, 15]], closed: true }, meta(ops, "three sides")));
    for (const [side, length] of [["l1", "base"], ["l2", 15], ["l3", 15]] as const) must(ops.sketch.dimension({ entities: [side], value: length as never }, meta(ops, `how long ${side} is`)));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Wedge" }, meta(ops, "a wedge")));
    const r = sweep(ops, { parameter: "base", from: 10, to: 40, steps: 3 });
    expect(r.results.map((x) => [x.value, x.ok])).toEqual([[10, true], [20, true], [30, true], [40, false]]);
    // At 30 its two other sides lie on it: it builds, as a sliver, with a warning.
    expect(r.results[2]!.warned).toEqual([{ feature: expect.any(String), name: "Extrude1", warning: expect.stringContaining("next to no area") }]);
    // At 40 the sketch refuses the value, as it refuses the change in the design itself (src/ops/sketchTakes.ts).
    expect(r.results[3]).toMatchObject({ ok: false, error: expect.stringContaining("sketch `Triangle`") });
    expect(r.results[3]!.failed).toBeUndefined();
  });

  it("rebuilds what an extension's builder made of the parameter", () => {
    registerFixture();
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "40" });
    must(ops.execute(PLATE, { width: "w", depth: 30, thickness: 5 }, meta(ops, "a plate")));
    const before = whole(ops);
    const r = variants(ops, [{ name: "Wider", set: { w: 50 } }]);
    expect(r.baseline.volume_mm3).toBeCloseTo(6000, 6);
    expect(r.results[0]).toMatchObject({ ok: true, metrics: { volume_mm3: expect.closeTo(7500, 6) } });
    expect(whole(ops)).toBe(before);
  });

  it("refuses what it cannot sweep", () => {
    const ops = drilled();
    for (const params of [
      {},
      { parameter: "nope", values: [1] },
      { parameter: "hx" },
      { parameter: "hx", values: [] },
      { parameter: "hx", values: [null] },
      { parameter: "hx", values: Array.from({ length: 201 }, () => 1) },
      { parameter: "hx", values: [1], from: 1, to: 2 },
      { parameter: "hx", from: 1 },
      { parameter: "hx", from: 1, to: 2, steps: 0 },
      { parameter: "hx", from: 1, to: 2, steps: 1.5 },
      { parameter: "hx", from: 1, to: 2, steps: 200 },
      { parameter: "hx", from: "a", to: 2 },
      { parameter: "hx", from: 1, to: 1e10 },
    ])
      refused(ops.read(SWEEP, params), "BadParams");
  });

  it("names a value the parameter does not take, and goes on", () => {
    const ops = drilled();
    run(ops, "parameters.add", { name: "twice", expression: "2 * hx" });
    const r = sweep(ops, { parameter: "hx", values: ["twice", 15] });
    expect(r.results[0]).toMatchObject({ value: "twice", ok: false, error: expect.stringMatching(/cycl|itself|circular/i) });
    expect(r.results[1]!.ok).toBe(true);
  });

  it("stops before the kernel's memory runs out, and says how many values to try at a time", () => {
    const ops = drilled(), GB = 2 ** 30;
    expect(kernel.memoryBytes!()).toBeGreaterThan(0);
    const memory = vi.spyOn(kernel, "memoryBytes" as never) as unknown as { mockReturnValue(v: number): void; mockReturnValueOnce(v: number): typeof memory; mockRestore(): void };
    try {
      // Before each value: past 3 GB with the fourth.
      memory.mockReturnValueOnce(GB).mockReturnValueOnce(2 * GB).mockReturnValueOnce(3 * GB).mockReturnValueOnce(3.1 * GB);
      const e = refused(ops.read(SWEEP, { parameter: "hx", values: [10, 11, 12, 13, 14, 15] }), "KernelFailed");
      expect(e.what).toContain("short of memory after 3 of 6 values");
      expect(e.fix).toContain("about 1:");
      // Memory that large already and used again, not grown: it goes on.
      memory.mockReturnValue(3.5 * GB);
      expect(sweep(ops, { parameter: "hx", values: [10, 11] }).summary.ok).toBe(2);
      expect(variants(ops, [{ name: "Left", set: { hx: 10 } }]).results[0]!.ok).toBe(true);
    } finally {
      memory.mockRestore();
    }
  });

  it("leaves the open design's built steps in the memo, however many values it tries", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "10" });
    for (let i = 0; i < 6; i++) run(ops, "solid.box", { length: "w", width: 5, height: 5, corner: [0, 10 * i, 0], name: `Box${i}` });
    const { replayer } = ops as unknown as { replayer: { memoSize(): number } };
    const held = replayer.memoSize();
    const built = vi.spyOn(kernel, "primitive");
    try {
      // 6 boxes at 40 values is more than the memo keeps.
      expect(sweep(ops, { parameter: "w", from: 11, to: 50, steps: 39 }).summary.ok).toBe(40);
      expect(built).toHaveBeenCalledTimes(240);
      expect(replayer.memoSize()).toBe(held);
      built.mockClear();
      box(ops, { name: "Other" });
      expect(built).not.toHaveBeenCalled();
    } finally {
      built.mockRestore();
    }
  });
});
