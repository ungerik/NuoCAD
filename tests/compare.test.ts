// inspect.compare (upstream crates/engine/src/cmd/compare.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e), called through
// PilotCadOps as an agent calls it. The cases of upstream's compare_tests.rs, with their exact oracle values, then what
// NuoCAD adds: bodies in every position to each other, a kernel whose cut is wrong, the limits on size, and pairs of
// parts from the BenchCAD corpus whose volumes are known.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KernelFailure, type BooleanResult, type DisplayTessellation } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { CompareParams, CompareResult } from "../src/ops/commands/inspect.compare.js";
import { inspectCompare } from "../src/ops/commands/inspect.compare.js";
import { compareBodies, MAX_CUT_FACES, MAX_CUT_FREEFORM, TRIANGLE_BUDGET } from "../src/ops/compareBodies.js";
import { MAX_COMPONENT_DEPTH, MAX_COMPONENT_NAME } from "../src/ops/components.js";
import { stlBinary } from "../src/ops/stl.js";
import { validate } from "../src/ops/schema.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

type P3 = [number, number, number];

const compare = (ops: PilotCadOps, params: Record<string, unknown> = {}): CompareResult => {
  const r = must(ops.read("inspect.compare", params)) as CompareResult;
  // Every reply fits the result schema agents are given.
  expect(validate("inspect.compare", inspectCompare.result!, r)).toBeNull();
  return r;
};
const move = (ops: PilotCadOps, bodies: string[], translate: P3) => must(ops.solid.move({ bodies, translate }, meta(ops, "put it in place")));

/** A box named `name` with a corner at `at`. */
function block(ops: PilotCadOps, name: string, at: P3, size: P3): void {
  box(ops, { p0: [at[0], at[1]], p1: [at[0] + size[0], at[1] + size[1]], distance: size[2], name });
  if (at[2]) move(ops, [name], [0, 0, at[2]]);
}

/** A block cut from, or joined to, `target`. */
function combine(ops: PilotCadOps, operation: "cut" | "join", target: string, at: P3, size: P3): void {
  const tool = `Tool ${ops.getState().steps.length}`;
  block(ops, tool, at, size);
  must(ops.solid.combine({ target, tools: [tool], operation }, meta(ops, operation)));
}

/** A, 40 × 30 × 10 at the origin, and B, the same. */
function twoBoxes(k = kernel): PilotCadOps {
  const ops = new PilotCadOps(k, solver);
  block(ops, "A", [0, 0, 0], [40, 30, 10]);
  block(ops, "B", [0, 0, 0], [40, 30, 10]);
  return ops;
}

/** A plate with a 5 mm hole at x 50 and one with the hole moved 2 mm: a crescent of 2.5 mm height on either side. */
function movedHole(k = kernel): PilotCadOps {
  const ops = new PilotCadOps(k, solver);
  for (const [name, x] of [["Before", 50], ["After", 52]] as const) {
    block(ops, name, [0, 0, 0], [100, 60, 2.5]);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the hole's sketch")));
    must(ops.sketch.circleCenter({ center: [x, 40], radius: 2.5 }, meta(ops, "the hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2.5, operation: "cut", targets: [name] }, meta(ops, "through")));
  }
  return ops;
}
const CRESCENT = (Math.PI * 2.5 ** 2 - 2 * 2.5 ** 2 * Math.acos(2 / 5) + (4 * 2.5 ** 2 - 4) ** 0.5) * 2.5;

/** The kernel, its cuts passed through `cut`. */
function cutting(cut: (made: BooleanResult, nth: number, target: BooleanResult["body"]) => BooleanResult): typeof kernel {
  let n = 0;
  const boolean: typeof kernel.boolean = (operation, target, tools) => {
    const made = kernel.boolean(operation, target, tools);
    return operation === "cut" ? cut(made, n++, target.body) : made;
  };
  return Object.assign(Object.create(kernel) as typeof kernel, { boolean });
}

/** Two bodies compared by a kernel whose cuts pass through `cut`: the design is built by the real one. */
function compareWith(ops: PilotCadOps, a: string, b: string, cut: Parameters<typeof cutting>[0]) {
  return compareBy(cutting(cut), ops, a, b);
}

/** Two bodies compared by `k`. */
function compareBy(k: typeof kernel, ops: PilotCadOps, a: string, b: string, options: { tolerance?: number } = {}) {
  const bodies = (ops as unknown as { state: { bodies: Map<string, { body: Parameters<typeof compareBodies>[1] }> } }).state.bodies;
  return compareBodies(k, bodies.get(a)!.body, bodies.get(b)!.body, { tolerance: 0.01, spacing: 0.5, maxPoints: 100_000, maxRegions: 50, measure: true, evidence: false, ...options });
}

/** `k`, its display meshes passed through `mesh`. */
function meshing(mesh: (t: DisplayTessellation) => DisplayTessellation, k = kernel): typeof kernel {
  const tessellate = (body: Parameters<typeof kernel.tessellate>[0], _: "display", chord?: number) => mesh(k.tessellate(body, "display", chord));
  return Object.assign(Object.create(k) as typeof kernel, { tessellate });
}

/** A mesh without its flat top or underside: what a face the kernel could not mesh leaves. */
function without(side: "top" | "bottom", t: DisplayTessellation): DisplayTessellation {
  const heights = t.positions.filter((_, i) => i % 3 === 2);
  const at = side === "top" ? Math.max(...heights) : Math.min(...heights);
  const indices: number[] = [];
  const faces = t.faces.map((f) => {
    const start = indices.length;
    for (let i = f.start; i < f.start + f.count; i += 3) {
      const corners = [0, 1, 2].map((c) => t.indices[i + c]!);
      if (!corners.every((v) => Math.abs(t.positions[3 * v + 2]! - at) < 1e-6)) indices.push(...corners);
    }
    return { ...f, start, count: indices.length - start };
  });
  return { ...t, faces, indices: Uint32Array.from(indices) };
}

describe("inspect.compare: upstream's cases", () => {
  it("finds a box and its copy identical, and changes nothing", () => {
    const ops = twoBoxes();
    const before = JSON.stringify(ops.getState());
    const r = compare(ops, { a: "A", b: "B" });
    expect(r).toMatchObject({ identical: true, regions: [], warnings: [], unlisted_regions: 0, tolerance_mm: 0.01 });
    expect(r.deviation.max_mm).toBeLessThan(1e-9);
    expect(r.difference.volume_mm3).toBe(0);
    expectClose(r.a.volume_mm3, 12_000);
    expect(r.verdict).toBe("identical within 0.01 mm (largest deviation 0.0000 mm)");
    // The design's only two bodies, without naming them.
    expect(compare(ops)).toMatchObject({ a: { name: "A" }, b: { name: "B" }, identical: true });
    expect(JSON.stringify(ops.getState())).toBe(before);
  });

  it("finds a pocket as material only the plain box has", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    const r = compare(ops, { a: "A", b: "B" });
    expect(r.regions).toHaveLength(1);
    const g = r.regions[0]!;
    expect(g).toMatchObject({ index: 1, side: "only_in_a", material_of: "A", measured_by: "boolean", not_measured: null });
    expectClose(g.volume_mm3, 40, 1e-9);
    expectClose(g.max_deviation_mm, 0.5);
    expectClose([...g.bbox.min, ...g.bbox.max], [10, 10, 9.5, 20, 18, 10], 1e-5);
    expectClose([...g.center!], [15, 14, 9.75], 1e-9);
    expect([g.faces_a.length, g.faces_b.length]).toEqual([1, 5]);
    expect([r.difference.volume_mm3, r.only_in_a.volume_mm3].map((v) => Math.round(v! * 1e6) / 1e6)).toEqual([-40, 40]);
    expect(r.only_in_b).toEqual({ regions: 0, volume_mm3: 0 });
    expect(r.warnings).toEqual([]);
    // Turned round: material only b has.
    expect(compare(ops, { a: "B", b: "A" }).regions).toMatchObject([{ side: "only_in_b", material_of: "A" }]);
  });

  it("names a region's faces so that a command can take them", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    const g = compare(ops, { a: "A", b: "B" }).regions[0]!;
    const state = ops.getState();
    const roleAt = (step: string, role: string) => state.steps.find((s) => s.stepId === step)!.topology!.faces.find((f) => f.role === role);
    // A's one face there is its top; B's largest is the pocket's floor.
    expectClose([...roleAt(g.faces_a_named[0]!.step, g.faces_a_named[0]!.role)!.center], [20, 15, 10]);
    expect(g.faces_b_named).toHaveLength(5);
    expectClose([...roleAt(g.faces_b_named[0]!.step, g.faces_b_named[0]!.role)!.center], [15, 14, 9.5]);
  });

  /** A block `name`, 40 × 30 × 10, with a groove 2 wide in its top round an island of 20 × 10 in the middle: the island
   *  and the ring round the groove share centre and normal. */
  const grooved = (ops: PilotCadOps, name: string) => {
    block(ops, name, [0, 0, 0], [40, 30, 10]);
    const ring = `Ring of ${name}`;
    block(ops, ring, [8, 8, 8], [24, 14, 2]);
    combine(ops, "cut", ring, [10, 10, 8], [20, 10, 2]);
    return must(ops.solid.combine({ target: name, tools: [ring], operation: "cut" }, meta(ops, "the groove"))).feature;
  };
  type Faces = readonly { readonly role: string; readonly center: readonly number[]; readonly normal: readonly number[] }[];
  /** The faces at the island's centre with its normal: those that centre and normal do not tell apart. */
  const alike = (faces: Faces) => faces.filter((f) => [20, 15, 10].every((x, k) => Math.abs(x - f.center[k]!) < 1e-6) && f.normal[2]! > 0.9);

  it.each([
    ["on the island", [18, 13, 9] as P3, false],
    ["on the ring", [2, 13, 9] as P3, false],
    ["on the island of a body moved together with others", [18, 13, 9] as P3, true],
    ["on the ring of a body moved together with others", [2, 13, 9] as P3, true],
  ])("names a face only when the name leads back to it: a pocket %s, which share centre and direction", (where, pocket, together) => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) grooved(ops, name);
    combine(ops, "cut", "B", pocket, [4, 4, 1]);
    if (together) {
      // One step that changes three bodies numbers their faces in one sequence: A's do not start at 0.
      block(ops, "Other", [100, 0, 0], [40, 30, 10]);
      combine(ops, "cut", "Other", [110, 10, 5], [10, 8, 5]);
      move(ops, ["Other", "A", "B"], [0, 0, 1]);
      move(ops, ["Other", "A", "B"], [0, 0, -1]);
    }
    // 3 mm over the island's middle, and 6 mm beside and 3 mm over the ring round the groove.
    block(ops, "Probe", [19, 14, 13], [2, 2, 2]);
    const g = compare(ops, { a: "A", b: "B" }).regions[0]!;
    expect(g.faces_a).toHaveLength(1);
    // The lookup of a name tells the ring from the island by a point on it, so both have one.
    expect(g.faces_a_named).toHaveLength(1);
    const { step, role } = g.faces_a_named[0]!, s = ops.getState().steps.find((x) => x.stepId === step)!;
    const { faces } = s.bodies?.find((x) => x.name === "A")?.topology ?? s.topology!;
    expect(alike(faces)).toHaveLength(2);
    expect(faces.findIndex((f) => f.role === role)).toBe(g.faces_a[0]);
    expectClose((must(ops.read("inspect.gap", { a: "A", b: "Probe", a_faces: [{ step, role }] })) as { gap_mm: number }).gap_mm, where.startsWith("on the ring") ? Math.hypot(6, 3) : 3, 1e-6);
  });

  // A slot leaves the top of each box in two pieces that share the name's stem and are told apart by a number. The names
  // the comparison gives must lead to the piece that differs, also after the two bodies have swapped their names.
  it("names the piece of a basic solid's face that differs, though the bodies swapped names", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id))).feature;
    const makers = ["A", "B"].map((name) => run("solid.box", { length: 40, width: 30, height: 10, name }));
    run("solid.box", { length: 4, width: 30, height: 5, corner: [10, 0, 5], operation: "cut", targets: ["A", "B"] });
    // Upright on the larger piece of B's top, x 14 to 40.
    run("solid.cylinder", { radius: 3, height: 5, base: [30, 15, 5], operation: "cut", targets: ["B"] });
    // A becomes B and B becomes A: the plain box is B now, the one with the hole A.
    for (const [k, name] of [[0, "C"], [1, "A"], [0, "B"]] as const) must(ops.amend(makers[k]!, { name }, meta(ops, "another name")));
    const g = compare(ops, { a: "B", b: "A" }).regions;
    expect(g).toHaveLength(1);
    expect(g[0]!.side).toBe("only_in_a");
    expectClose(g[0]!.volume_mm3!, Math.PI * 9 * 5, 1e-3);
    // 3 mm over the larger piece, and 16 mm beside the smaller one.
    run("solid.box", { length: 2, width: 2, height: 2, corner: [26, 14, 13], name: "Probe" });
    expect(g[0]!.faces_a_named).toHaveLength(1);
    const gap = must(ops.read("inspect.gap", { a: "B", b: "Probe", a_faces: g[0]!.faces_a_named })) as { gap_mm: number };
    expectClose(gap.gap_mm, 3, 1e-6);
    // Of the other box, the hole's wall (which comes up to the top, 3 mm under the probe) and its floor.
    expect(g[0]!.faces_b_named).toHaveLength(2);
  });

  it("names the eight faces with the most of a region, and lists them all by index", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Pocketed", [0, 0, 0], [40, 30, 10]);
    combine(ops, "cut", "Pocketed", [10, 10, 5], [10, 8, 5]);
    block(ops, "Far", [100, 0, 0], [5, 5, 5]);
    const r = compare(ops, { a: "Pocketed", b: "Far" }).regions.find((x) => x.side === "only_in_a")!;
    expect(r.faces_a).toHaveLength(11);
    expect(r.faces_a_named).toHaveLength(8);
  });

  it("finds a boss and a taller end as material only the second has", () => {
    const boss = twoBoxes();
    combine(boss, "join", "B", [5, 5, 10], [6, 5, 2]);
    const r = compare(boss, { a: "A", b: "B" });
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "boolean" }]);
    expectClose(r.regions[0]!.volume_mm3, 60, 1e-9);
    expectClose(r.regions[0]!.max_deviation_mm, 2);
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [40, 30, 20]);
    block(ops, "B", [0, 0, 0], [40, 30, 25]);
    const t = compare(ops);
    expect(t.regions).toHaveLength(1);
    expectClose(t.only_in_b.volume_mm3, 6000, 1e-9);
    expectClose([...t.regions[0]!.center!], [20, 15, 22.5], 1e-9);
    expectClose([t.difference.volume_percent!, t.difference.center_of_mass_distance_mm!, t.difference.area_mm2], [25, 2.5, 700]);
    expectClose([...t.difference.bbox_max, ...t.difference.bbox_min], [0, 0, 5, 0, 0, 0]);
  });

  it("finds the two crescents of a hole moved 2 mm", () => {
    const r = compare(movedHole(), { a: "Before", b: "After" });
    expect(r.regions.map((g) => g.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    for (const g of r.regions) {
      expect(g.measured_by).toBe("boolean");
      expectClose(g.volume_mm3, CRESCENT);
      expect(g.side === "only_in_a" ? g.center![0] > 51.5 : g.center![0] < 50.5).toBe(true);
    }
    expect(Math.abs(r.difference.volume_mm3!)).toBeLessThan(1e-3);
    expect(r.verdict).toMatch(/^2 regions differ by more than 0.01 mm: 1 with material only in `Before` \(24\.316 mm³\), 1 only in `After` \(24\.316 mm³\)$/);
  });

  it("leaves the volumes out when they are not asked for, without a warning", () => {
    const r = compare(movedHole(), { measure_regions: false });
    expect(r.regions).toHaveLength(2);
    for (const g of r.regions) {
      expect(g).toMatchObject({ measured_by: "not measured", volume_mm3: null, center: null });
      expect(g.not_measured).toMatch(/^not asked \(measure_regions: false\)/);
    }
    expect([r.only_in_a.volume_mm3, r.only_in_b.volume_mm3, r.warnings.length]).toEqual([null, null, 0]);
  });

  it("gives no volume for a body that encloses none, and says why", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Block", [0, 0, 0], [10, 10, 10]);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a square")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "the square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ distance: 10, name: "Tube" }, meta(ops, "an open tube")));
    const r = compare(ops, { a: "Block", b: "Tube" });
    expect(r.regions.length).toBeGreaterThan(0);
    for (const g of r.regions) expect(g).toMatchObject({ measured_by: "not measured", volume_mm3: null, center: null, not_measured: expect.stringContaining("encloses no volume") });
    expect(r.difference).toMatchObject({ volume_mm3: null, volume_percent: null, center_of_mass: null });
    expect(r.verdict).toContain("volume not measured");
  });

  it("refuses bad parameters, and names the ones it does not take", () => {
    const ops = twoBoxes();
    block(ops, "C", [0, 0, 0], [5, 5, 5]);
    const bad: [Record<string, unknown>, string][] = [
      [{}, "/a"], [{ a: "A" }, "/b"], [{ b: "A" }, "/a"], [{ a: "A", b: "A" }, "/b"], [{ a: "A", b: 3 }, "/b"],
      ...[0, -1, "a lot", 1e300].map((tolerance): [Record<string, unknown>, string] => [{ a: "A", b: "C", tolerance }, "/tolerance"]),
      [{ a: "A", b: "C", spacing: 0 }, "/spacing"], [{ a: "A", b: "C", max_regions: 0 }, "/max_regions"],
      [{ a: "A", b: "C", max_points: 10 }, "/max_points"], [{ a: "A", b: "C", max_points: 3e6 }, "/max_points"],
      [{ a: "A", b: "C", measure_regions: "no" }, "/measure_regions"],
    ];
    for (const [params, pointer] of bad) expect(refused(ops.read("inspect.compare", params), "BadParams").what, JSON.stringify(params)).toContain(pointer);
    expect(refused(ops.read("inspect.compare", { a: "A", b: "nope" }), "UnresolvedReference").context).toMatchObject({ pointer: "/b", candidates: ["A", "B", "C"] });
    for (const color of [true, { only_in_a: "#ff0000" }]) expect(refused(ops.read("inspect.compare", { a: "A", b: "C", color }), "BadParams").what).toContain("not ported yet");
    // Absent, as null and false are.
    const r = compare(ops, { a: "A", b: "C", color: false, tolerance: null, max_regions: null } satisfies CompareParams as never);
    expect(r.regions).toHaveLength(1);
    expectClose(r.only_in_a.volume_mm3, 12_000 - 125, 1e-9);
  });
});

describe("inspect.compare: bodies the kernel cannot mesh well", () => {
  it("refuses, naming both bodies, more triangles than it compares and a body without a mesh", () => {
    let mesh = (t: DisplayTessellation): DisplayTessellation => t;
    const ops = twoBoxes(meshing((t) => mesh(t)));
    mesh = (t) => ({ ...t, indices: new Uint32Array(3 * 600_000) });
    const many = refused(ops.read("inspect.compare", {}), "KernelFailed");
    expect(many.what).toContain("`A` and `B` could not be compared: the bodies have 1200000 triangles together, more than the 1000000");
    mesh = () => { throw new KernelFailure("tessellate", "a face has no triangles", "1 body"); };
    expect(refused(ops.read("inspect.compare", { tolerance: 0.02 }), "KernelFailed").what).toContain("`A` and `B` could not be compared: a face has no triangles");
  });

  it("does not take surfaces it has no triangles of for identical", () => {
    let mesh = (t: DisplayTessellation): DisplayTessellation => t;
    const ops = new PilotCadOps(meshing((t) => mesh(t)), solver);
    for (const [name, x] of [["A", 0], ["B", 100]] as const) {
      block(ops, name, [x, 0, 0], [40, 30, 10]);
      must(ops.execute("surface.unstitch", { body: name, name: `${name} skin` }, meta(ops, "its surface only")));
    }
    const skins = { a: "A skin", b: "B skin" };
    mesh = (t) => ({ ...t, indices: new Uint32Array(0), faces: t.faces.map((f) => ({ ...f, start: 0, count: 0 })) });
    expect(refused(ops.read("inspect.compare", skins), "KernelFailed").what).toContain("`A skin` and `B skin` could not be compared: one of them came out of meshing without triangles");
    // Nothing else tells of one face missing: a surface encloses no volume to check.
    mesh = (t) => without("top", t);
    expect(compare(ops, { ...skins, tolerance: 0.02 }).warnings.slice(0, 2)).toEqual(["A", "B"].map((n) => `\`${n} skin\`: the kernel could not mesh 1 of its 6 faces, so what differs there is not found`));
  });

  it("says that faces of a closed body have no triangles, though the volume enclosed hardly shows it", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Whole", "Hollow"]) block(ops, name, [0, 0, 0], [100, 100, 100]);
    combine(ops, "cut", "Hollow", [50, 50, 50], [5, 5, 5]);
    // The hollow's six faces come out of meshing empty.
    const lost = meshing((t) => {
      const faces = t.faces.map((f) => (Math.max(...f.center.map((x) => Math.abs(x))) < 10 ? { ...f, count: 0 } : f));
      return { ...t, faces, indices: Uint32Array.from(faces.flatMap((f) => Array.from(t.indices.subarray(f.start, f.start + f.count)))) };
    });
    expect(compareBy(kernel, ops, "Whole", "Hollow").regions).toHaveLength(1);
    expect(compareBy(lost, ops, "Whole", "Hollow").warnings).toContain("{b}: the kernel could not mesh 6 of its 12 faces, so what differs there is not found");
  });

  it("refuses mesh bodies of too many triangles before it moves or meshes anything", () => {
    const untouched = Object.assign(Object.create(kernel) as typeof kernel, {
      measure: () => { throw new Error("measured"); },
      transform: () => { throw new Error("moved"); },
      tessellate: () => { throw new Error("meshed"); },
    });
    const large = { __brand: "Body", mesh: { positions: new Float64Array(9), indices: new Uint32Array(3 * 600_000) } } as unknown as Parameters<typeof compareBodies>[1];
    expect(() => compareBodies(untouched, large, large, { tolerance: 0.01, spacing: 0.5, maxPoints: 100_000, maxRegions: 50, measure: true, evidence: false })).toThrow("1200000 triangles together, more than the 1000000");
  });

  it("refuses, naming both bodies, when the kernel cannot read the faces it is to name", () => {
    let topology: typeof kernel.topology = (body) => kernel.topology(body);
    const ops = new PilotCadOps(Object.assign(Object.create(kernel) as typeof kernel, { topology: (body: Parameters<typeof kernel.topology>[0]) => topology(body) }), solver);
    block(ops, "A", [0, 0, 0], [40, 30, 10]);
    block(ops, "B", [0, 0, 1], [40, 30, 10]);
    topology = () => { throw new KernelFailure("topology", "a face could not be read", "1 body"); };
    expect(refused(ops.read("inspect.compare", {}), "KernelFailed").what).toContain("`A` and `B` could not be compared: a face could not be read");
  });

  it("warns that a body's surface does not enclose the volume it measures", () => {
    const c = compareBy(meshing((t) => without("top", t)), twoBoxes(), "A", "B");
    for (const k of ["a", "b"]) expect(c.warnings).toContainEqual(expect.stringMatching(new RegExp(`^\\{${k}\\}: its surface encloses .* but the body measures 12000\\.000 mm³: it is open`)));
  });

  it("sees a missing flat face even when it runs from corner to corner of the bodies", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) {
      must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a wedge")));
      must(ops.sketch.line({ points: [[0, 0], [30, 0], [0, 10], [0, 0]] }, meta(ops, "its outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 40, name }, meta(ops, "a wedge")));
    }
    const sloped = (t: DisplayTessellation) => t.faces.findIndex((f) => [0, 2].every((x) => Math.abs(t.normals[3 * t.indices[f.start]! + x]!) > 0.1));
    let n = 0;
    const c = compareBy(meshing((t) => {
      if (n++ % 2 === 0) return t;
      const { start, count } = t.faces[sloped(t)]!;
      return { ...t, indices: t.indices.map((v, i) => (i >= start && i < start + count ? t.indices[start]! : v)) };
    }), ops, "A", "B");
    expect(c.warnings).toContainEqual(expect.stringMatching(/^\{b\}: its surface encloses .* it is open or has faces that failed/));
  });

  it("keeps the first meshes when closer ones lose a face, have too many triangles or cannot be made", () => {
    // Two pins 0.0085 mm apart: near enough to the tolerance to mesh them again more closely.
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, radius] of [["Pin", 20], ["Thicker", 20.0085]] as const) {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a circle")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "the outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 10, name }, meta(ops, "a pin")));
    }
    let closer = 0;
    const refined = (change: (t: DisplayTessellation) => DisplayTessellation) => Object.assign(Object.create(kernel) as typeof kernel, {
      tessellate: (body: Parameters<typeof kernel.tessellate>[0], _: "display", chord: number) => {
        const t = kernel.tessellate(body, "display", chord);
        return chord < 0.0024 && t.positions.some((x) => x > 20.005) ? (closer++, change(t)) : t;
      },
    }) as typeof kernel;
    const fails = (): DisplayTessellation => { throw new KernelFailure("tessellate", "out of memory", "1 body"); };
    for (const change of [(t: DisplayTessellation) => without("top", t), (t: DisplayTessellation) => ({ ...t, indices: new Uint32Array(3 * 1_100_000) }), fails]) {
      closer = 0;
      const c = compareBy(refined(change), ops, "Pin", "Thicker");
      expect(closer).toBeGreaterThan(0);
      expect(c.regions).toEqual([]);
      expect(Math.max(c.aToB.max, c.bToA.max)).toBeLessThan(0.0125);
      expect(c.warnings).toEqual([expect.stringMatching(/cannot tell whether they agree/)]);
    }
  });

  it("gives no volume where sampling found none and no cut can be checked", () => {
    // B's underside is missing from its mesh, so no line through the material only it has goes in and out again.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [40, 30, 10]);
    block(ops, "B", [0, 0, -5], [30, 30, 15]);
    const width = (t: DisplayTessellation) => Math.max(...t.positions.filter((_, i) => i % 3 === 0)) - Math.min(...t.positions.filter((_, i) => i % 3 === 0));
    const open = (k: typeof kernel) => compareBy(meshing((t) => (width(t) < 35 ? without("bottom", t) : t), k), ops, "A", "B");
    // Both cuts made: they leave the same of each body, which checks them without the meshes.
    const both = open(kernel);
    expect(both.regions.map((r) => [r.side, r.measuredBy])).toEqual([["only_in_b", "boolean"], ["only_in_a", "boolean"]]);
    expectClose(both.regions.map((r) => r.volume!), [4500, 3000], 1e-6);
    // The volumes the meshes enclose, one of them open, do not differ by that.
    expect(both.warnings).toContainEqual(expect.stringMatching(/the regions do not account for the difference between the bodies' volumes: 4\d\d\d mm³/));
    // One of them failed, whichever it is: nothing says that the other is right.
    for (const failed of [0, 1]) {
      const c = open(cutting((made, nth) => {
        if (nth === failed) throw new KernelFailure("boolean", "the faces could not be intersected", "a cut");
        return made;
      }));
      const r = c.regions.find((x) => x.side === "only_in_b")!;
      expect([r.measuredBy, r.volume, r.center], `cut ${failed}`).toEqual(["not measured", null, null]);
      expect(r.notMeasured).toContain("no cut that could be checked measured it");
    }
  });
});

describe("inspect.compare: bodies in every position", () => {
  it("lists two bodies apart as one region each", () => {
    const ops = twoBoxes();
    move(ops, ["B"], [100, 0, 0]);
    const r = compare(ops);
    expect(r.regions).toHaveLength(2);
    expectClose([r.only_in_a.volume_mm3!, r.only_in_b.volume_mm3!], [12_000, 12_000], 1e-9);
    expectClose(r.deviation.max_mm, 100);
    expectClose([...r.difference.center_of_mass!], [100, 0, 0]);
  });

  it("measures the shell between a body and one inside it", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [20, 20, 20]);
    block(ops, "B", [5, 5, 5], [10, 10, 10]);
    const r = compare(ops);
    expect(r.regions).toMatchObject([{ side: "only_in_a", measured_by: "boolean" }]);
    expectClose(r.regions[0]!.volume_mm3, 7000, 1e-9);
  });

  it("tells a difference just over the tolerance from one just under it", () => {
    for (const [height, regions] of [[10.012, 1], [10.008, 0]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      block(ops, "A", [0, 0, 0], [40, 30, 10]);
      block(ops, "B", [0, 0, 0], [40, 30, height]);
      const r = compare(ops);
      expect(r.regions).toHaveLength(regions);
      expect(r.identical).toBe(!regions);
      expectClose(r.deviation.max_mm, height - 10, 1e-5);
      if (regions) expectClose(r.only_in_b.volume_mm3, 1200 * (height - 10));
    }
  });

  it("finds a tiny stud on a large plate", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [400, 300, 20]);
    block(ops, "B", [0, 0, 0], [400, 300, 20]);
    combine(ops, "join", "B", [200, 150, 20], [0.3, 0.3, 0.2]);
    const r = compare(ops);
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "boolean" }]);
    expectClose(r.regions[0]!.volume_mm3, 0.018, 1e-6);
  });

  it("adds up a region the cut leaves in two pieces", () => {
    // Two bosses 0.3 mm apart, closer than the samples: one place, two solids of 50 and 100 mm³.
    const ops = twoBoxes();
    combine(ops, "join", "B", [10, 10, 10], [5, 5, 2]);
    combine(ops, "join", "B", [15.3, 10, 10], [5, 5, 4]);
    const r = compare(ops);
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "boolean" }]);
    expectClose(r.regions[0]!.volume_mm3!, 150, 1e-6);
    expectClose(r.regions[0]!.center!, [(12.5 * 50 + 17.8 * 100) / 150, 12.5, (11 * 50 + 12 * 100) / 150], 1e-6);
    expectClose([...r.regions[0]!.bbox.min, ...r.regions[0]!.bbox.max], [10, 10, 10, 20.3, 15, 14], 1e-3);
  });

  it("tells a part from its mirror image", () => {
    // An L of 40 × 30 with a leg 10 wide, 10 high, and its image in the plane x = 20, where a 40 mm part lies on itself.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "L", [0, 0, 0], [40, 10, 10]);
    combine(ops, "join", "L", [0, 10, 0], [10, 20, 10]);
    must(ops.solid.mirror({ bodies: ["L"], plane: "YZ", name: "Image" }, meta(ops, "the other hand")));
    move(ops, ["Image"], [40, 0, 0]);
    const r = compare(ops, { a: "L", b: "Image" });
    expect(r.identical).toBe(false);
    // Same volume and area, the upright on the other side: 10 × 20 × 10 each.
    expectClose([r.difference.volume_mm3!, r.difference.area_mm2], [0, 0]);
    expect(r.regions.map((g) => g.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    expectClose([r.only_in_a.volume_mm3!, r.only_in_b.volume_mm3!], [2000, 2000], 1e-9);
  });

  it("compares a body where a move put it, far from the origin too", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    move(ops, ["A", "B"], [12_345.678, -4000, 77]);
    const r = compare(ops);
    expect(r.regions).toHaveLength(1);
    expectClose(r.regions[0]!.volume_mm3, 40, 1e-6);
    expectClose([...r.regions[0]!.center!], [12_360.678, -3986, 86.75], 1e-6);
    expect(r.warnings).toEqual([]);
    // B moved on by 1 mm: a slab at each end, and the pocket at its new place.
    move(ops, ["B"], [1, 0, 0]);
    const on = compare(ops);
    expectClose([on.only_in_a.volume_mm3!, on.only_in_b.volume_mm3!], [300 + 40, 300]);
    expectClose([...on.regions.find((g) => g.volume_mm3! < 100)!.center!], [12_361.678, -3986, 86.75], 1e-6);
  });

  it("compares a component's further place under its world name", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a part")));
    box(ops, { name: "Block" });
    must(ops.occurrence.copy({ component: "Bracket", translate: [0, 0, 5] }, meta(ops, "a second one")));
    const r = compare(ops, { a: "Block", b: "Block (Bracket:2)" });
    expectClose([r.only_in_a.volume_mm3!, r.only_in_b.volume_mm3!], [6000, 6000], 1e-9);
    expect(r.regions.every((g) => g.faces_a_named.length > 0 && g.faces_b_named.length > 0)).toBe(true);
  });
});

describe("inspect.compare: what its first version got wrong", () => {
  it("finds a hole narrower than the spacing through a sheet hardly thicker than the tolerance", () => {
    // The hole's wall is 0.025 mm high: none of its samples is 0.01 mm from the plain sheet. Only samples of the sheet
    // inside the hole can find it.
    for (const at of [[2.05, 2.4], [5, 5], [7.31, 8.87]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      for (const name of ["Plain", "Holed"]) block(ops, name, [0, 0, 0], [10, 10, 0.025]);
      combine(ops, "cut", "Holed", [at[0], at[1], 0], [0.1, 0.1, 0.025]);
      const r = compare(ops);
      expect(r).toMatchObject({ identical: false, warnings: [], regions: [{ side: "only_in_a", measured_by: "boolean" }] });
      expectClose(r.only_in_a.volume_mm3, 0.1 * 0.1 * 0.025, 1e-8);
      expect(r.deviation.max_mm).toBeGreaterThan(0.03);
    }
  });

  it("finds a hole whose wall strays from the sheet only at half its height", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Plain", "Holed"]) block(ops, name, [0, 0, 0], [100, 100, 0.29]);
    combine(ops, "cut", "Holed", [20.5, 24, 0], [0.21, 0.21, 0.29]);
    const r = compare(ops, { tolerance: 0.1 });
    expect(r).toMatchObject({ identical: false, regions: [{ side: "only_in_a" }] });
    expectClose(r.deviation.max_mm, 0.145, 1e-3);
    expectClose(r.only_in_a.volume_mm3, 0.21 * 0.21 * 0.29, 1e-3);
  });

  it("finds a tapered hole through a sheet thinner than the meshes' own error", () => {
    // Meshed to 0.0025 mm, the sheet is 0.002 mm thick: no corner of the hole's wall is that far from the plain sheet.
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Plain", "Holed"]) block(ops, name, [0, 0, 0], [10, 10, 0.002]);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the hole's sketch")));
    must(ops.sketch.circleCenter({ center: [2.15, 2.4], radius: 0.025 }, meta(ops, "the hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 0.002, taper: 80, operation: "cut", targets: ["Holed"] }, meta(ops, "through, narrower to the top")));
    const r = compare(ops);
    expect(r).toMatchObject({ identical: false, regions: [{ side: "only_in_a" }] });
    expect(r.deviation.max_mm).toBeGreaterThan(0.01);
    expectClose(r.only_in_a.volume_mm3, r.a.volume_mm3! - r.b.volume_mm3!, 1e-8);
  });

  it("finds a long slot through a thin sheet as one place", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Plain", "Slotted"]) block(ops, name, [0, 0, 0], [300, 200, 0.1]);
    combine(ops, "cut", "Slotted", [70, 90, 0], [150, 0.3, 0.1]);
    const r = compare(ops, { tolerance: 0.05 });
    expect(r.regions).toHaveLength(1);
    expectClose(r.only_in_a.volume_mm3, 4.5, 1e-3);
  });

  it("does not call a cube identical to one that is hollow just under its surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Solid", "Hollow"]) block(ops, name, [0, 0, 0], [10, 10, 10]);
    combine(ops, "cut", "Hollow", [0.005, 0.005, 0.005], [9.99, 9.99, 9.99]);
    const r = compare(ops);
    expect(r).toMatchObject({ identical: false, warnings: [], regions: [{ side: "only_in_a", measured_by: "boolean", faces_b: { length: 6 } }] });
    expectClose(r.only_in_a.volume_mm3, 9.99 ** 3, 1e-6);
    expect(compare(ops, { measure_regions: false }).identical).toBe(false);
  });

  it("finds a small cavity whose walls are all within the tolerance of two outer sides", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Solid", "Hollow"]) block(ops, name, [0, 0, 0], [0.27, 0.27, 0.27]);
    combine(ops, "cut", "Hollow", [0.01, 0.01, 0.01], [0.25, 0.25, 0.25]);
    const r = compare(ops, { tolerance: 0.1 });
    expect(r).toMatchObject({ identical: false, regions: [{ side: "only_in_a" }] });
    expectClose(r.only_in_a.volume_mm3, 0.25 ** 3, 1e-6);
    expect(compare(ops, { tolerance: 0.1, measure_regions: false }).identical).toBe(false);
  });

  it("counts the material of two bosses once when a layer thinner than the tolerance joins them", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Plain", [0, 0, 0], [40, 30, 10]);
    block(ops, "Bosses", [0, 0, 0], [40, 30, 10.001]);
    combine(ops, "join", "Bosses", [5, 5, 10.001], [10, 10, 0.999]);
    combine(ops, "join", "Bosses", [30, 20, 10.001], [2, 2, 0.999]);
    const r = compare(ops);
    expect(r).toMatchObject({ warnings: [], regions: [{ side: "only_in_b", measured_by: "boolean" }] });
    expectClose(r.only_in_b.volume_mm3, 105.096, 1e-6);
    expectClose(r.regions[0]!.area_mm2, 2 * (100 + 4) + 40 + 8, 5);
    // Nor as a second one that was left out.
    expect(compare(ops, { max_regions: 1 })).toMatchObject({ unlisted_regions: 0, only_in_b: { regions: 1, volume_mm3: r.only_in_b.volume_mm3 } });
  });

  it("gives places taken together their common centre when their piece is not believed after all", () => {
    // Two bosses on a layer of 0.001 mm, one piece of 105 mm³ whose box, wrongly, ends within the smaller boss.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Plain", [0, 0, 0], [40, 30, 10]);
    block(ops, "Bosses", [0, 0, 0], [40, 30, 10.001]);
    combine(ops, "join", "Bosses", [5, 5, 10.001], [10, 10, 0.999]);
    combine(ops, "join", "Bosses", [30, 20, 10.001], [4, 5, 0.999]);
    const [right] = compareBy(kernel, ops, "Plain", "Bosses").regions;
    expect(right!.measuredBy).toBe("boolean");
    const short = Object.assign(Object.create(kernel) as typeof kernel, {
      measure: (b: Parameters<typeof kernel.measure>[0]) => {
        const m = kernel.measure(b);
        // Bodies are compared about their middle, x 20.
        return m.volume_mm3! > 1000 ? m : { ...m, bbox: { ...m.bbox, max: [31 - 20, ...m.bbox.max.slice(1)] } };
      },
    }) as typeof kernel;
    const { regions, warnings } = compareBy(short, ops, "Plain", "Bosses");
    expect(regions.map((r) => r.measuredBy)).toEqual(["sampled"]);
    expectClose([...regions[0]!.center!], [...right!.center!], 0.15);
    expect(warnings).toContainEqual(expect.stringContaining("does not have the volume the surfaces enclose"));
  });

  it("counts it once too when the second place also has a piece of its own", () => {
    // Beside the small boss on the layer stands a stud of its own, near enough to be one place with it.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Plain", [0, 0, 0], [40, 30, 10]);
    block(ops, "Bosses", [0, 0, 0], [40, 30, 10]);
    combine(ops, "join", "Bosses", [0, 0, 10], [20, 30, 0.001]);
    combine(ops, "join", "Bosses", [2, 2, 10.001], [10, 10, 0.999]);
    combine(ops, "join", "Bosses", [17.6, 20, 10.001], [2, 2, 0.999]);
    combine(ops, "join", "Bosses", [20.4, 20, 10], [2, 2, 1]);
    const r = compare(ops);
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "boolean" }]);
    expect(r.warnings).toEqual([expect.stringMatching(/^beside some very low walls/)]);
    expectClose(r.only_in_b.volume_mm3, 0.6 + 99.9 + 3.996 + 4, 1e-6);
  });

  it("gives an exact place the deviation and faces of its own material only", () => {
    // As above, with a stud so large that its volume alone nearly fits the place the two share.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Plain", [0, 0, 0], [40, 30, 10]);
    block(ops, "Bosses", [0, 0, 0], [40, 30, 10]);
    combine(ops, "join", "Bosses", [0, 0, 10], [20, 30, 0.001]);
    combine(ops, "join", "Bosses", [2, 2, 10.001], [10, 10, 0.999]);
    combine(ops, "join", "Bosses", [17.6, 20, 10.001], [2, 2, 0.999]);
    combine(ops, "join", "Bosses", [20.4, 20, 10], [8, 8, 0.8]);
    const r = compare(ops, { max_points: 100_000 });
    expectClose(r.only_in_b.volume_mm3, 0.6 + 99.9 + 3.996 + 51.2, 1e-6);
    for (const g of r.regions) for (const k of [0, 1, 2]) expect(g.at[k]! >= g.bbox.min[k]! - 1e-6 && g.at[k]! <= g.bbox.max[k]! + 1e-6, `place ${g.index}`).toBe(true);
  });

  it.each([[10, 5, 8, 4], [8, 4, 10, 5]])("gives an exact place no faces of another one in an opening of its material: a boss of %d on the layer", (wide, high, inside, low) => {
    // A layer thinner than the tolerance with an opening, a boss on the layer and one in the opening.
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) block(ops, name, [0, 0, 0], [40, 30, 10]);
    combine(ops, "join", "B", [0, 0, 10], [40, 30, 0.001]);
    combine(ops, "cut", "B", [20, 5, 10], [15, 20, 0.001]);
    combine(ops, "join", "B", [5, 10, 10], [wide, wide, high]);
    combine(ops, "join", "B", [22, 10, 10], [inside, inside, low]);
    const r = compare(ops);
    expect(r.regions.map((g) => g.measured_by)).toEqual(["boolean", "boolean"]);
    const [first, second] = r.regions;
    expect(first!.faces_b.length * second!.faces_b.length).toBeGreaterThan(0);
    expect(first!.faces_b.filter((f) => second!.faces_b.includes(f))).toEqual([]);
    // Each covers its own part of A's top.
    expectClose(first!.area_a_mm2, 100, 3);
    expectClose(second!.area_a_mm2, 64, 3);
    // The layer's material is the boss's that stands on it.
    const layer = 40 * 30 * 0.001 - 15 * 20 * 0.001, volumes = [wide * wide * high + layer - wide * wide * 0.001, inside * inside * low].sort((p, q) => q - p);
    expectClose(r.regions.map((g) => g.volume_mm3!), volumes, 0.2);
    expectClose(first!.max_deviation_mm, 5, 1e-6);
    expectClose(second!.max_deviation_mm, 4, 1e-6);
  });

  it("gives an exact place no deviation of a neighbour's that is too small to show in its volume", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Plain", [0, 0, 0], [40, 30, 10]);
    block(ops, "Bosses", [0, 0, 0], [40, 30, 10]);
    combine(ops, "join", "Bosses", [0, 0, 10], [20, 30, 0.001]);
    combine(ops, "join", "Bosses", [2, 2, 10.001], [10, 10, 0.999]);
    // A thin stud on the layer, higher than the boss that stands 0.01 mm beside it.
    combine(ops, "join", "Bosses", [19.96, 18, 10.001], [0.04, 4, 1.249]);
    combine(ops, "join", "Bosses", [20.01, 15, 10], [10, 10, 1]);
    const r = compare(ops);
    const beside = r.regions.find((g) => g.bbox.min[0] > 20)!;
    expect(beside).toMatchObject({ measured_by: "boolean" });
    expectClose(beside.volume_mm3, 100, 1e-6);
    expectClose(beside.max_deviation_mm, 1, 1e-3);
    // The stud's own deviation is the largest of all, and is given for the place that has it.
    expect(r.unlisted_regions).toBe(0);
    expectClose(Math.max(...r.regions.map((g) => g.max_deviation_mm)), r.deviation.max_mm, 1e-9);
    for (const g of r.regions) for (const k of [0, 1, 2]) expect(g.at[k]! >= g.bbox.min[k]! - 1e-3 && g.at[k]! <= g.bbox.max[k]! + 1e-3, `place ${g.index}`).toBe(true);
  });

  it("agrees on a body moved by hardly less than the tolerance, whatever the tolerance", () => {
    for (const [by, tolerance] of [[0.995, 1], [0.0997, 0.1], [0.00992, 0.01]] as const) {
      const ops = twoBoxes();
      move(ops, ["B"], [0, 0, by]);
      const r = compare(ops, { tolerance });
      expect(r, `${by}`).toMatchObject({ identical: true, regions: [] });
      expect(r.deviation.max_mm, `${by}`).toBeLessThan(by * 1.0001);
    }
  });

  it("names the tolerance it was given in its verdict", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [10, 10, 10]);
    block(ops, "B", [0, 0, 0], [10, 10, 10.1004]);
    expect(compare(ops, { tolerance: 0.10049 }).verdict).toBe("identical within 0.10049 mm (largest deviation 0.1004 mm)");
  });

  it("does not call a solid identical to a surface body of the same shape", () => {
    const ops = twoBoxes();
    must(ops.execute("surface.unstitch", { body: "B", name: "Skin" }, meta(ops, "its surface only")));
    const r = compare(ops, { a: "A", b: "Skin" });
    expect(r).toMatchObject({ identical: false, regions: [], warnings: ["`Skin` encloses no volume and `A` does"] });
    expect(r.verdict).toBe("not identical: the surfaces agree within 0.01 mm, but `Skin` encloses no volume (1 warning)");
    expect(compare(ops, { a: "Skin", b: "A" }).warnings).toEqual(["`Skin` encloses no volume and `A` does"]);
  });

  it("does not take the mesh's own error on a sphere for a difference", () => {
    // Two balls 0.009 mm apart all round, one turned so that their triangles lie differently: OCCT's meshes leave a
    // sphere by twice what they are asked to.
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, r] of [["Ball", 29], ["Larger", 29.009]] as const) {
      must(ops.sketch.create({ plane: "XZ" }, meta(ops, "half a disc")));
      must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [0, -r], end: [0, r] }, meta(ops, "the round side")));
      must(ops.sketch.line({ points: [[0, r], [0, -r]] }, meta(ops, "the axis")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.revolve({ axis: "Z", name }, meta(ops, "a ball")));
    }
    must(ops.solid.move({ bodies: ["Larger"], axis: [1, 1, 1], angle: 41 }, meta(ops, "turned")));
    const r = compare(ops);
    expect(r.identical, r.verdict).toBe(true);
    expect(r.sampling.chord_mm + 0.009).toBeGreaterThan(r.deviation.max_mm);
    expect(r.warnings).toContainEqual(expect.stringMatching(/too large or too detailed to compare within 0\.01 mm/));
  });

  it("says the same of two cylinders whichever way one is turned, and says when it cannot tell", () => {
    const answer = (radius: number, turn: number) => {
      const ops = new PilotCadOps(kernel, solver);
      for (const [name, r] of [["Pin", 10], ["Thicker", radius]] as const) {
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a circle")));
        must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, "the outline")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        must(ops.solid.extrude({ distance: 2, name }, meta(ops, name)));
      }
      if (turn) must(ops.solid.move({ bodies: ["Thicker"], axis: [0, 0, 1], angle: turn }, meta(ops, "turned")));
      const { identical, warnings } = compare(ops);
      return { identical, warnings: warnings.length };
    };
    for (const turn of [0, 1.25, 7.1]) {
      expect(answer(10.009, turn), `${turn}°`).toEqual({ identical: true, warnings: 0 });
      expect(answer(10.0095, turn).identical, `${turn}°`).toBe(true);
      expect(answer(10.0105, turn), `${turn}°`).toEqual({ identical: false, warnings: 0 });
      const near = answer(10.00999, turn);
      expect(near.warnings, `${turn}°`).toBe(1);
    }
    // Twelve comparisons at the closest meshes: 20 s of processor time.
  }, 180_000);

  it("keeps a pair's last comparison only", () => {
    const ops = twoBoxes();
    for (const max_points of [10_000, 20_000, 30_000]) compare(ops, { max_points, evidence: true });
    const { state, replayer } = ops as unknown as { state: { bodies: Map<string, { body: object }> }; replayer: { pairCache: WeakMap<object, WeakMap<object, Map<string, unknown>>> } };
    const held = replayer.pairCache.get(state.bodies.get("A")!.body)!.get(state.bodies.get("B")!.body)!;
    expect([...held.keys()].filter((k) => k.startsWith("compare"))).toEqual([expect.stringContaining("30000")]);
  });

  it("raises the tolerance of a solid too long for single precision to hold it, not of two mesh bodies", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, x] of [["Short", 70_000], ["Long", 70_000.0015]] as const) {
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${i & 1 ? x : 0} ${i & 2 ? 100 : 0} ${i & 4 ? 100 : 0}`);
      const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [`f ${a! + 1} ${b! + 1} ${c! + 1}`, `f ${a! + 1} ${c! + 1} ${d! + 1}`]);
      const { asset } = must(ops.addAsset(new TextEncoder().encode([...corners, ...sides].join("\n"))));
      must(ops.execute("file.insert_mesh", { path: asset, name, units: "mm", gap: 0 }, meta(ops, "a long bar")));
    }
    // Mesh bodies are compared as they hold their corners, in double precision.
    const meshes = compare(ops, { tolerance: 0.001 });
    expect(meshes).toMatchObject({ identical: false, tolerance_mm: 0.001, regions: [{ side: "only_in_b" }] });
    expectClose(meshes.only_in_b.volume_mm3, 15, 0.01);
    expect(meshes.warnings).toEqual(["a mesh body cannot be cut: the regions' volumes are estimated by sampling"]);
    block(ops, "Solid", [0, 0, 0], [70_000, 100, 100]);
    const r = compare(ops, { a: "Solid", b: "Long", tolerance: 0.001 });
    expect(r.tolerance_mm).toBeGreaterThan(0.0015);
    expect(r.warnings).toEqual([expect.stringMatching(/too large or too detailed to compare within 0\.001 mm/)]);
    expect(r.verdict).toMatch(/^identical within 0\.141 mm .*\(1 warning\)$/);
  });

  it("does not call a cylinder identical to a prism just too thin, without a word", () => {
    // Between its corners the prism is 0.0107 mm inside the cylinder: over the tolerance, at places a coarse mesh of the
    // cylinder has no corner.
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a circle")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 1 }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, name: "Pin" }, meta(ops, "a pin")));
    const n = 63, at = (k: number, z: number) => `v ${0.9905 * Math.cos((2 * Math.PI * k) / n)} ${0.9905 * Math.sin((2 * Math.PI * k) / n)} ${z}`;
    const corners = Array.from({ length: n }, (_, k) => [at(k, 0), at(k, 2)]).flat();
    const sides = Array.from({ length: n }, (_, k) => {
      const [p, q] = [2 * k + 1, 2 * ((k + 1) % n) + 1];
      return [`f ${p} ${q} ${q + 1}`, `f ${p} ${q + 1} ${p + 1}`, ...(k > 0 && k < n - 1 ? [`f 1 ${q} ${p}`, `f 2 ${p + 1} ${q + 1}`] : [])];
    }).flat();
    const { asset } = must(ops.addAsset(new TextEncoder().encode([...corners, ...sides].join("\n"))));
    must(ops.execute("file.insert_mesh", { path: asset, name: "Prism", units: "mm", gap: 0 }, meta(ops, "a prism")));
    const r = compare(ops);
    expect(r.identical && !r.warnings.length, r.verdict).toBe(false);
  });

  it("finds a side just out of tolerance beside another difference, or says that it cannot tell", () => {
    // A bar 0.01 mm longer, which single precision puts on either side of the tolerance, and a boss far from that end.
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [10, 10, 4500.00037]);
    block(ops, "B", [0, 0, 0], [10, 10, 4500.01037]);
    combine(ops, "join", "A", [10, 4, 100], [2, 2, 2]);
    const r = compare(ops, { tolerance: 0.0099 });
    expect(r.regions).toMatchObject([{ side: "only_in_a" }]);
    expect(r.warnings).toContainEqual(expect.stringMatching(/cannot tell whether they agree/));
    // Beside the boss alone, whose sides pass through the tolerance too, there is nothing to say.
    const plain = twoBoxes();
    combine(plain, "join", "A", [40, 4, 4], [2, 2, 2]);
    expect(compare(plain).warnings).toEqual([]);
  });

  it("meshes flat faces with a round outline closely enough to compare them", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, radius] of [["Disc", 1], ["Wider", 1.009]] as const) {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a circle")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "the outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.patch({ profiles: [0], name }, meta(ops, "a disc without thickness")));
    }
    const r = compare(ops);
    expect(r).toMatchObject({ identical: true, warnings: [] });
    expect(Math.abs(r.deviation.max_mm - 0.009)).toBeLessThan(0.0005);
  });

  it("answers within its schema for bodies at opposite ends of the space", () => {
    const ops = twoBoxes();
    move(ops, ["A"], [-600_000, 0, 0]);
    move(ops, ["B"], [600_000, 0, 0]);
    const r = compare(ops);
    expectClose(r.difference.center_of_mass![0], 1_200_000, 1e-9);
    expect(r.identical).toBe(false);
  });

  it("keeps the exact volume of a diagonal slot as wide as its plate is thick", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Plain", "Slotted"]) block(ops, name, [0, 0, 0], [120, 40, 2]);
    combine(ops, "cut", "Slotted", [10, 19, 0], [100, 2, 2]);
    must(ops.solid.move({ bodies: ["Plain", "Slotted"], axis: [0, 0, 1], angle: 45 }, meta(ops, "turned")));
    const r = compare(ops);
    expect(r).toMatchObject({ warnings: [], regions: [{ measured_by: "boolean" }] });
    expectClose(r.only_in_a.volume_mm3, 400, 1e-6);
  });

  it("says that it cannot tell where single precision decides, on either side of the tolerance", () => {
    for (const [a, b, tolerance] of [[4500.00037, 4500.01037, 0.0099], [4500, 4500.0099, 0.01]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      block(ops, "A", [0, 0, 0], [10, 10, a]);
      block(ops, "B", [0, 0, 0], [10, 10, b]);
      expect(compare(ops, { tolerance }).warnings, `${a}`).toContainEqual(expect.stringMatching(/cannot tell whether they agree/));
    }
  });

  it("gives measures that are the caller's own", () => {
    const ops = twoBoxes();
    const r = compare(ops);
    (r.a.bbox.max as unknown as number[])[0] = 42;
    (r.b.center_of_mass as unknown as number[])[1] = 100;
    expect(compare(ops)).toMatchObject({ a: { bbox: { max: [40, 30, 10] } }, difference: { center_of_mass_distance_mm: 0 } });
  });

  it("gives no volume for a side with regions it does not list", () => {
    const ops = twoBoxes();
    move(ops, ["B"], [1, 0, 0]);
    const r = compare(ops, { max_regions: 1 });
    expect(r.regions).toHaveLength(1);
    const [listed, other] = r.regions[0]!.side === "only_in_a" ? [r.only_in_a, r.only_in_b] : [r.only_in_b, r.only_in_a];
    expect(listed).toMatchObject({ regions: 1 });
    expectClose(listed.volume_mm3, 300);
    expect(other).toEqual({ regions: 1, volume_mm3: null });
    expect(r.verdict).toMatch(/^2 regions differ .*volume not measured.*; 1 of them not listed$/);
  });

  it("lists the place with the most material, not the one that sticks out furthest", () => {
    const ops = twoBoxes();
    combine(ops, "join", "B", [2, 2, 10], [10, 10, 1]);
    combine(ops, "join", "B", [30, 20, 10], [2, 2, 15]);
    expectClose(compare(ops, { max_regions: 1 }).regions.map((g) => g.volume_mm3!), [100], 1e-6);
  });

  it("takes a world name longer than a body's own may be", () => {
    const ops = new PilotCadOps(kernel, solver);
    const name = "B".repeat(195);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a part")));
    box(ops, { name });
    must(ops.occurrence.copy({ component: "Bracket", translate: [0, 0, 5] }, meta(ops, "a second one")));
    expect(compare(ops, { a: name, b: `${name} (Bracket:2)` }).b.name).toBe(`${name} (Bracket:2)`);
    // The longest there can be: parts nested as deep as allowed, each with the longest name of characters outside the
    // basic plane. It is looked for, not refused as too long.
    const deepest = `${name} (${Array.from({ length: MAX_COMPONENT_DEPTH }, () => `${"𝔹".repeat(MAX_COMPONENT_NAME)}:10000`).join("/")})`;
    refused(ops.read("inspect.compare", { a: name, b: deepest }), "UnresolvedReference");
  });
});

describe("inspect.compare: when the kernel's cut cannot be relied on", () => {
  it("samples the side whose cut failed and keeps the other exact", () => {
    const c = compareWith(movedHole(), "Before", "After", (made, nth) => {
      if (nth === 0) throw new KernelFailure("boolean", "the faces could not be intersected", "a cut");
      return made;
    });
    expect(c.warnings).toEqual(["the cut {a} − {b} could not be made (the faces could not be intersected): its regions' volumes are estimated by sampling", expect.stringContaining("only be checked against sampling")]);
    for (const r of c.regions) {
      expect(r.measuredBy).toBe(r.side === "only_in_a" ? "sampled" : "boolean");
      expectClose(r.volume, CRESCENT, r.side === "only_in_a" ? 0.01 : 1e-6);
    }
  });

  it("does not believe a cut that took nothing away, or everything", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    const nothing = compareWith(ops, "A", "B", (made, nth, target) => (nth === 0 ? { ...made, body: target } : made));
    const everything = compareWith(ops, "A", "B", (made, nth) => (nth === 0 ? { ...made, body: null, pieces: 0 } : made));
    for (const c of [nothing, everything]) {
      expect(c.regions).toHaveLength(1);
      expect(c.regions[0]!.measuredBy).toBe("sampled");
      expectClose(c.regions[0]!.volume, 40, 0.01);
      expect(c.warnings).toEqual([expect.stringContaining("do not fit the bodies' volumes")]);
    }
  });

  it("does not believe a cut that does not add up when the other one, made to check it, fails", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    const c = compareWith(ops, "A", "B", (made, nth, target) => {
      if (nth === 1) throw new KernelFailure("boolean", "the faces could not be intersected", "a cut");
      return { ...made, body: target };
    });
    expect(c.regions.map((r) => r.measuredBy)).toEqual(["sampled"]);
    expectClose(c.regions[0]!.volume, 40, 0.01);
    expect(c.warnings).toEqual([expect.stringContaining("the other cut, which would tell why, could not be made")]);
  });

  it("does not believe two cuts that are wrong by the same volume", () => {
    // Each cut leaves the whole body: the volumes add up, but not to what the surfaces enclose.
    const c = compareWith(movedHole(), "Before", "After", (made, _, target) => ({ ...made, body: target }));
    expect(c.regions.map((r) => r.measuredBy)).toEqual(["sampled", "sampled"]);
    for (const r of c.regions) expectClose(r.volume, CRESCENT, 0.01);
    expect(c.warnings).toHaveLength(2);
    expect(c.warnings[0]).toContain("does not have the volume the surfaces enclose at 1 of its 1 region:");
  });

  it("does not believe such cuts of plates hardly thicker than the tolerance", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) block(ops, name, [0, 0, 0], [10, 10, 0.025]);
    move(ops, ["B"], [0, 0, 0.012]);
    const right = compareWith(ops, "A", "B", (made) => made);
    expect(right.regions.map((r) => r.measuredBy)).toEqual(["boolean", "boolean"]);
    for (const r of right.regions) expectClose(r.volume, 1.2, 1e-9);
    expect(right.warnings).toEqual([]);
    // Each cut leaves the whole plate, 2.5 mm³.
    const wrong = compareWith(ops, "A", "B", (made, _, target) => ({ ...made, body: target }));
    expect(wrong.regions.map((r) => r.measuredBy)).toEqual(["sampled", "sampled"]);
    for (const r of wrong.regions) expectClose(r.volume, 1.2, 0.01);
    expect(wrong.warnings).toContainEqual(expect.stringContaining("does not have the volume the surfaces enclose"));
  });

  it("does not believe such a cut for what lies between the surfaces of another solid", () => {
    // Two plates in each body, one raised by 1.2 and the other by 0.9 of the tolerance.
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, small, large] of [["A", 0, 0], ["B", 1.2, 0.9]] as const) {
      block(ops, name, [0, 0, small], [50, 50, 2.5]);
      combine(ops, "join", name, [100, 0, large], [100, 100, 2.5]);
    }
    const right = compareBy(kernel, ops, "A", "B", { tolerance: 1 });
    expect(right.regions.map((r) => r.measuredBy)).toEqual(["boolean", "boolean"]);
    for (const r of right.regions) expectClose(r.volume, 3000, 1e-6);
    const whole = Object.assign(Object.create(kernel) as typeof kernel, { boolean: (_: string, target: { body: unknown }) => ({ body: target.body }) });
    const wrong = compareBy(whole as typeof kernel, ops, "A", "B", { tolerance: 1 });
    expect(wrong.regions.map((r) => r.measuredBy)).toEqual(["sampled", "sampled"]);
    for (const r of wrong.regions) expectClose(r.volume, 3000, 30);
  });

  it("believes a cut that goes on where the surfaces agree within the tolerance", () => {
    // A wedge over the whole top, 0 to 0.05 mm high: a fifth of its length is within the tolerance.
    const ops = twoBoxes();
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a wedge")));
    must(ops.sketch.line({ points: [[0, -10], [40, -10], [40, -10.05], [0, -10]] }, meta(ops, "its side")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 30, name: "Wedge" }, meta(ops, "the wedge")));
    must(ops.solid.combine({ target: "B", tools: ["Wedge"], operation: "join" }, meta(ops, "on the block")));
    const c = compareWith(ops, "A", "B", (made) => made);
    expect(c.regions.map((r) => r.measuredBy)).toEqual(["boolean"]);
    expectClose(c.regions[0]!.volume, 30, 1e-6);
  });

  it("does not believe such cuts where sampling is too sparse to have a volume of its own", () => {
    // Two plates, turned, with a slot of 0.1 mm at different places: few lines meet the 20 mm³ each has alone.
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, y] of [["A", 10], ["B", 25]] as const) {
      block(ops, name, [0, 0, 0], [120, 40, 2]);
      combine(ops, "cut", name, [10, y, 0], [100, 0.1, 2]);
    }
    must(ops.solid.move({ bodies: ["A", "B"], axis: [0, 0, 1], angle: 45 }, meta(ops, "turned")));
    const right = compareWith(ops, "A", "B", (made) => made);
    expect(right.regions.map((r) => r.measuredBy)).toEqual(["boolean", "boolean"]);
    for (const r of right.regions) expectClose(r.volume, 20, 1e-6);
    const wrong = compareWith(ops, "A", "B", (made, _, target) => ({ ...made, body: target }));
    expect(wrong.regions.filter((r) => r.measuredBy === "boolean" || (r.volume ?? 0) > 30)).toEqual([]);
    expect(wrong.warnings).toContainEqual(expect.stringContaining("does not have the volume the surfaces enclose"));
  });

  it("does not believe such cuts where sampling met a little of a place with much surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, y] of [["A", 0.6], ["B", 2.1]] as const) {
      block(ops, name, [0, 0, 0], [120, 40, 2]);
      for (let k = 0; k < 13; k++) combine(ops, "cut", name, [0.5, y + 3 * k, 0], [119, 0.05, 2]);
    }
    must(ops.solid.move({ bodies: ["A", "B"], axis: [0, 0, 1], angle: 45 }, meta(ops, "turned")));
    const right = compareWith(ops, "A", "B", (made) => made);
    expect(right.regions.length).toBeGreaterThan(0);
    expectClose(right.regions.reduce((v, r) => v + r.volume!, 0), 2 * 13 * 119 * 0.05 * 2, 1e-4);
    // Nor one that lost most of it: of its thirteen solids, only the first is left.
    const one = (made: BooleanResult) => ({ ...made, body: kernel.lumps(made.body!)[0]! });
    for (const cut of [(made: BooleanResult, _: number, target: BooleanResult["body"]) => ({ ...made, body: target }), one]) {
      const wrong = compareWith(ops, "A", "B", cut);
      expect(wrong.regions.filter((r) => r.measuredBy === "boolean")).toEqual([]);
      expect(wrong.warnings).toContainEqual(expect.stringContaining("does not have the volume the surfaces enclose"));
    }
  }, 180_000);

  it("does not believe a cut that lost most of a place hardly thicker than the tolerance", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, y] of [["A", 0.6], ["B", 2.1]] as const) {
      block(ops, name, [0, 0, 0], [120, 40, 2]);
      for (let k = 0; k < 13; k++) combine(ops, "cut", name, [0.5, y + 3 * k, 0], [119, 0.03, 2]);
    }
    must(ops.solid.move({ bodies: ["A", "B"], axis: [0, 0, 1], angle: 45 }, meta(ops, "turned")));
    // Of its solids, only the two at either end are left, which reach as far as all of them.
    const ends = Object.assign(Object.create(kernel) as typeof kernel, {
      lumps: (b: Parameters<typeof kernel.lumps>[0]) => {
        const all = kernel.lumps(b).map((body) => ({ body, x: kernel.measure(body).bbox.min[0] })).sort((p, q) => p.x - q.x).map((p) => p.body);
        return all.length > 2 ? [all[0]!, all.at(-1)!] : all;
      },
    }) as typeof kernel;
    const c = compareBy(ends, ops, "A", "B");
    expect(c.regions.filter((r) => r.measuredBy === "boolean")).toEqual([]);
    expect(c.warnings).toContainEqual(expect.stringContaining("does not have the volume the surfaces enclose"));
  }, 180_000);

  it("does not start a cut of bodies with too many faces", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    const bodies = (ops as unknown as { state: { bodies: Map<string, { body: Parameters<typeof compareBodies>[1] }> } }).state.bodies;
    const counted = Object.assign(Object.create(kernel) as typeof kernel, {
      measure: (b: Parameters<typeof kernel.measure>[0]) => ({ ...kernel.measure(b), faces: MAX_CUT_FACES }),
      boolean: () => { throw new Error("cut"); },
    });
    const c = compareBodies(counted, bodies.get("A")!.body, bodies.get("B")!.body, { tolerance: 0.01, spacing: 0.5, maxPoints: 100_000, maxRegions: 50, measure: true, evidence: false });
    expect(c.regions[0]!.measuredBy).toBe("sampled");
    expectClose(c.regions[0]!.volume, 40, 0.01);
    expect(c.warnings).toEqual([expect.stringMatching(/^the bodies have 600 faces together, more than the 300 .* estimated by sampling$/)]);
  });

  it("does not start a cut of bodies with very detailed free-form faces", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    // The same surface, a face of it called free-form and carrying more triangles, all without area.
    const detailed = meshing((t) => {
      const last = t.faces.at(-1)!, more = 3 * MAX_CUT_FREEFORM;
      return { ...t, indices: Uint32Array.from([...t.indices, ...new Array<number>(more).fill(t.indices[last.start]!)]), faces: [...t.faces.slice(0, -1), { ...last, count: last.count + more }] };
    });
    const k = Object.assign(detailed, {
      faceSurfaces: (b: Parameters<typeof kernel.faceSurfaces>[0]) => kernel.faceSurfaces(b).map((x) => ({ ...x, kind: "other", type: "BSPLINE_SURFACE" }) as never),
      boolean: () => { throw new Error("cut"); },
    });
    const c = compareBy(k as typeof kernel, ops, "A", "B");
    expect(c.regions[0]!.measuredBy).toBe("sampled");
    expectClose(c.regions[0]!.volume, 40, 0.01);
    expect(c.warnings).toEqual(["the bodies' free-form faces are too detailed for an exact cut in reasonable time: the regions' volumes are estimated by sampling"]);
  });

  it("raises the tolerance, and says so, where the bodies are too large for it", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [20_000, 100, 100]);
    block(ops, "B", [0, 0, 0], [20_000, 100, 105]);
    const r = compare(ops, { tolerance: 0.001 });
    expect(r.tolerance_mm).toBeGreaterThan(0.001);
    expect(r.warnings).toEqual([expect.stringContaining("too large or too detailed to compare within 0.001 mm")]);
    expectClose(r.only_in_b.volume_mm3, 20_000 * 100 * 5, 1e-6);
  });

  it("gives no deviation in its verdict that reads as more than the tolerance", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "A", [0, 0, 0], [10, 10, 1]);
    block(ops, "B", [0, 0, 0], [10, 10, 1.00106]);
    expect(compare(ops, { tolerance: 0.00108 }).verdict).toMatch(/^identical within 0.00108 mm \(largest deviation 0.00106 mm\)/);
  });

  it("gives no raised tolerance in its verdict that contradicts the deviation", () => {
    const heights = (height: number) => {
      const ops = new PilotCadOps(kernel, solver);
      block(ops, "A", [0, 0, 0], [5001, 10, 10]);
      block(ops, "B", [0, 0, 0], [5001, 10, height]);
      return compare(ops);
    };
    // Raised from 0.01 to 0.010002 mm.
    const apart = heights(10.01003), said = Number(/differs by more than ([0-9.]+) mm/.exec(apart.verdict)![1]);
    expect(apart.tolerance_mm).toBeGreaterThan(0.01);
    expect(said).toBeLessThan(apart.deviation.max_mm);
    const same = heights(10.0099), within = Number(/^identical within ([0-9.]+) mm/.exec(same.verdict)![1]);
    expect(within).toBeGreaterThanOrEqual(same.tolerance_mm);
  });

  it("meshes a cylinder as finely as ever beside a mesh body of very many triangles", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a circle")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Pin" }, meta(ops, "the pin")));
    // The scan of a pin 0.1 mm thicker: `n` strips round, `m` up, and a fan on each end.
    const n = 1000, m = 65, positions = [0, 0, 0, 0, 0, 10], indices: number[] = [];
    for (let i = 0; i <= m; i++) for (let j = 0; j < n; j++) positions.push(20.1 * Math.cos((2 * Math.PI * j) / n), 20.1 * Math.sin((2 * Math.PI * j) / n), (10 * i) / m);
    const at = (i: number, j: number) => 2 + i * n + (j % n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < m; i++) indices.push(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i + 1, j));
      indices.push(0, at(0, j + 1), at(0, j), 1, at(m, j), at(m, j + 1));
    }
    expect(indices.length / 3).toBeGreaterThan(TRIANGLE_BUDGET);
    const { asset } = must(ops.addAsset(stlBinary([{ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) } as never], "Scan").bytes));
    must(ops.execute("file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 }, meta(ops, "the scanned pin")));
    const names = ops.getState().bodies.map((b) => b.name);
    const r = compare(ops, { a: names[0], b: names[1] });
    expect(r).toMatchObject({ identical: false, tolerance_mm: 0.01, regions: [{ side: "only_in_b" }] });
    expectClose(r.only_in_b.volume_mm3, Math.PI * (20.1 ** 2 - 20 ** 2) * 10, 0.5);
  });

  /** Boxes, each from its lowest to its highest corner, as one mesh body. */
  const meshOf = (ops: PilotCadOps, name: string, boxes: readonly (readonly [P3, P3])[]) => {
    const parts = boxes.map(([lo, hi]) => ({
      positions: Float64Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]])),
      indices: Uint32Array.from([[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])),
    }));
    const { asset } = must(ops.addAsset(stlBinary(parts as never, name).bytes));
    must(ops.execute("file.insert_mesh", { path: asset, name, units: "mm", gap: 0 }, meta(ops, name)));
  };

  it("keeps every box the right way round and in the bodies, far from the origin", () => {
    // At this height single precision has steps of 0.06 mm: the upper square's mesh lies beside where it is measured.
    const ops = new PilotCadOps(kernel, solver);
    const { asset } = must(ops.addAsset(new TextEncoder().encode("v 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nf 1 2 3\nf 1 3 4")));
    for (const [name, z] of [["Low", -900_000], ["High", 900_000.1]] as const) {
      must(ops.execute("file.insert_mesh", { path: asset, name, units: "mm", gap: 0 }, meta(ops, name)));
      const placed = ops.getState().bodies.at(-1)!.name;
      move(ops, [placed], [0, 0, z]);
    }
    const [a, b] = ops.getState().bodies.map((x) => x.name);
    const r = compare(ops, { a, b });
    expect(r.regions).toHaveLength(2);
    const lowest = Math.min(r.a.bbox.min[2], r.b.bbox.min[2]), highest = Math.max(r.a.bbox.max[2], r.b.bbox.max[2]);
    for (const { bbox, at } of r.regions) {
      for (const k of [0, 1, 2]) expect(bbox.min[k]! <= at[k]! && at[k]! <= bbox.max[k]!, JSON.stringify({ bbox, at })).toBe(true);
      expect(bbox.min[2] >= lowest && bbox.max[2] <= highest).toBe(true);
    }
  });

  it("measures thin plates far apart, and says when rounding shows in their volumes", () => {
    // At 17.5 m from the middle of both, single precision has steps of 0.002 mm: twice the plates' thickness.
    const ops = new PilotCadOps(kernel, solver), far = 35_000;
    for (const name of ["Here", "There"]) meshOf(ops, name, [[[0, 0, 0], [10, 10, 0.001]]]);
    move(ops, ["There"], [0, 0, far]);
    const meshes = compare(ops, { a: "Here", b: "There" });
    expect(meshes.regions).toHaveLength(2);
    for (const side of [meshes.only_in_a, meshes.only_in_b]) expectClose(side.volume_mm3, 0.1, 1e-3);
    expect(meshes.warnings).toEqual(["a mesh body cannot be cut: the regions' volumes are estimated by sampling"]);
    // The kernel's own meshes are held in single precision, so beside a solid the plate's volume is measured, the
    // solid's is not to be relied on.
    block(ops, "Solid", [0, 0, far], [10, 10, 0.001]);
    const mixed = compare(ops, { a: "Here", b: "Solid" });
    expectClose(mixed.only_in_a.volume_mm3, 0.1, 1e-3);
    expect(mixed.warnings).toContainEqual(expect.stringMatching(/^2 regions are so thin, in bodies that reach so far, that rounding the meshes' corners \(to 0\.0042 mm\) shows: those volumes may be far off$/));
  });

  it("numbers a mesh body's faces as it is drawn", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, z] of [["Low", 10], ["High", 12]] as const) meshOf(ops, name, [[[0, 0, 0], [10, 10, z]]]);
    const topOf = (name: string, z: number) => kernel.tessellate(ops.displayBodies().find((b) => b.name === name)!.body, "display").faces.findIndex((f) => Math.abs(f.center[2] - z) < 1e-6);
    const r = compare(ops, { a: "Low", b: "High" });
    expect(r.regions).toHaveLength(1);
    expect(r.regions[0]!.faces_a[0]).toBe(topOf("Low", 10));
    expect(r.regions[0]!.faces_b[0]).toBe(topOf("High", 12));
  });

  it("numbers them so even where bends are just the angle that parts faces", () => {
    // Moved to the middle of both, the corners are rounded, and some of the bends of 30° go over it.
    const ops = new PilotCadOps(kernel, solver), n = 12;
    for (const [name, x] of [["Here", 0], ["There", 60]] as const) {
      const at = (k: number, z: number) => `v ${x + 10 * Math.cos((2 * Math.PI * k) / n)} ${10 * Math.sin((2 * Math.PI * k) / n)} ${z}`;
      const corners = Array.from({ length: n }, (_, k) => [at(k, 0), at(k, 20)]).flat();
      const sides = Array.from({ length: n }, (_, k) => {
        const [p, q] = [2 * k + 1, 2 * ((k + 1) % n) + 1];
        return [`f ${p} ${q} ${q + 1}`, `f ${p} ${q + 1} ${p + 1}`, ...(k > 0 && k < n - 1 ? [`f 1 ${q} ${p}`, `f 2 ${p + 1} ${q + 1}`] : [])];
      }).flat();
      const { asset } = must(ops.addAsset(new TextEncoder().encode([...corners, ...sides].join("\n"))));
      must(ops.execute("file.insert_mesh", { path: asset, name, units: "mm", gap: 0 }, meta(ops, "a prism")));
    }
    const drawn = (name: string) => kernel.tessellate(ops.displayBodies().find((b) => b.name === name)!.body, "display").faces.length;
    const r = compare(ops, { a: "Here", b: "There" });
    expect(new Set(r.regions.flatMap((g) => g.faces_a)).size).toBe(drawn("Here"));
    expect(new Set(r.regions.flatMap((g) => g.faces_b)).size).toBe(drawn("There"));
  });

  it("counts all the material of thin plates far from the middle of both", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Low", "High"]) meshOf(ops, name, [[[0, 0, 0], [30, 10, 0.0008]], [[40, 0, 0], [50, 10, 0.02]]]);
    move(ops, ["Low"], [0, 0, -900_000]);
    move(ops, ["High"], [0, 0, 900_000]);
    const r = compare(ops, { a: "Low", b: "High" });
    for (const side of [r.only_in_a, r.only_in_b]) expectClose(side.volume_mm3, 2.24, 0.01);
  });

  it("says that sampled volumes leave out what lies between surfaces that agree", () => {
    // Moved by 0.006 mm along each axis, only two corners are 0.0104 mm apart: the rest of the 1.8 mm³ is within 0.01 mm.
    const ops = new PilotCadOps(kernel, solver);
    meshOf(ops, "Here", [[[0, 0, 0], [10, 10, 10]]]);
    meshOf(ops, "Moved", [[[0.006, 0.006, 0.006], [10.006, 10.006, 10.006]]]);
    // More material elsewhere, on one side only, does not make up for it.
    meshOf(ops, "More", [[[0.006, 0.006, 0.006], [10.006, 10.006, 10.006]], [[30, 0, 0], [35, 5, 5]]]);
    expect(compare(ops, { a: "Here", b: "More" }).warnings).toContainEqual(expect.stringMatching(/up to 3\.6 mm³ between them/));
    // Nor does a volume measured where nothing else is off need the warning.
    meshOf(ops, "Taller", [[[0, 0, 0], [10, 10, 12]]]);
    expect(compare(ops, { a: "Here", b: "Taller" }).warnings).toEqual([expect.stringMatching(/^a mesh body cannot be cut/)]);
    const r = compare(ops, { a: "Here", b: "Moved" });
    expect(r).toMatchObject({ identical: false, regions: [{ measured_by: "sampled" }, { measured_by: "sampled" }] });
    expect(r.warnings).toEqual(["a mesh body cannot be cut: the regions' volumes are estimated by sampling", expect.stringMatching(/elsewhere the surfaces agree, but may have up to 3\.6 mm³ between them/)]);
  });

  it("gives a sampled region a box within the bodies, up to the end of the space", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, z] of [["Low", 10], ["High", 12]] as const) meshOf(ops, name, [[[999_990, 0, 0], [1_000_000, 10, z]]]);
    const r = compare(ops, { a: "Low", b: "High" });
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "sampled" }]);
    expect(r.regions[0]!.bbox.max[0]).toBe(1_000_000);
    expectClose(r.only_in_b.volume_mm3, 200, 0.02);
  });

  it("says when there are more places than it can measure", () => {
    const ops = new PilotCadOps(kernel, solver), base = [[-5, -5, -1], [5, 5, 0]] as [P3, P3];
    meshOf(ops, "Base", [base]);
    meshOf(ops, "Stack", [base, ...Array.from({ length: 200 }, (_, k): [P3, P3] => [[-0.2, -0.2, 3 * k + 3], [0.2, 0.2, 3 * k + 3.1]])]);
    const r = compare(ops, { a: "Base", b: "Stack", max_regions: 1 });
    expect(r.warnings).toContainEqual(expect.stringMatching(/^\d+ of the 199 places not listed have no sure volume, and one may be larger than those listed/));
  });

  it("samples the volumes of a mesh body, which cannot be cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    block(ops, "Part", [0, 0, 0], [40, 30, 10]);
    const t = 12, positions = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? 40 : 0, i & 2 ? 30 : 0, i & 4 ? t : 0]);
    const indices = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
    const { asset } = must(ops.addAsset(stlBinary([{ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) } as never], "Scan").bytes));
    must(ops.execute("file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 }, meta(ops, "the scanned part")));
    const names = ops.getState().bodies.map((b) => b.name);
    const r = compare(ops, { a: names[0], b: names[1] });
    expect(r.regions).toMatchObject([{ side: "only_in_b", measured_by: "sampled", faces_b_named: [] }]);
    expectClose(r.only_in_b.volume_mm3, 2400, 0.01);
    expect(r.warnings).toEqual(["a mesh body cannot be cut: the regions' volumes are estimated by sampling"]);
  });
});

describe("inspect.compare: evidence and the regions listed", () => {
  it("takes thin mesh plates at an angle for closed, whatever single precision does to their corners", () => {
    const ops = new PilotCadOps(kernel, solver);
    const [ca, sa, cb, sb] = [Math.cos(0.7), Math.sin(0.7), Math.cos(0.4), Math.sin(0.4)];
    const positions = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => {
      const [x, y, z] = [i & 1 ? 300 : 0, i & 2 ? 210 : 0, i & 4 ? 0.5 : 0];
      const [v, w] = [y * ca - z * sa, y * sa + z * ca];
      return [x * cb + w * sb, v, w * cb - x * sb];
    });
    const indices = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
    for (const [k, name] of ["Before", "After"].entries()) {
      const { asset } = must(ops.addAsset(stlBinary([{ positions: Float64Array.from(positions, (v) => v + k), indices: Uint32Array.from(indices) } as never], name).bytes));
      must(ops.execute("file.insert_mesh", { path: asset, name, units: "mm", gap: 0 }, meta(ops, "a scanned plate")));
    }
    expect(compare(ops).warnings).toEqual(["a mesh body cannot be cut: the regions' volumes are estimated by sampling"]);
  });

  it("gives a point of the surface as where the largest distance is, even when it is 0", () => {
    const { deviation } = compare(twoBoxes());
    for (const { max_mm, at } of [deviation.a_to_b, deviation.b_to_a]) {
      expect(max_mm).toBe(0);
      expect(at.some((x, k) => Math.abs(x) < 1e-6 || Math.abs(x - [40, 30, 10][k]!) < 1e-6), JSON.stringify(at)).toBe(true);
    }
  });

  it("brings each region's own triangles when asked", () => {
    const ops = twoBoxes();
    combine(ops, "cut", "B", [10, 10, 9.5], [10, 8, 0.5]);
    move(ops, ["A", "B"], [100, 0, 0]);
    expect(compare(ops).regions[0]).not.toHaveProperty("evidence_mesh");
    const { positions, indices } = compare(ops, { evidence: true }).regions[0]!.evidence_mesh!;
    expect(indices).toHaveLength(36);
    for (const [k, lo, hi] of [[0, 110, 120], [1, 10, 18], [2, 9.5, 10]] as const) {
      const v = positions.filter((_, i) => i % 3 === k);
      expectClose([Math.min(...v), Math.max(...v)], [lo, hi], 1e-6);
    }
  });

  it("lists the largest regions and counts the rest", () => {
    const ops = twoBoxes();
    [1, 2, 3].forEach((h, k) => combine(ops, "join", "B", [2 + 12 * k, 5, 10], [5, 5, h]));
    const r = compare(ops, { max_regions: 2 });
    expect(r.regions.map((g) => Math.round(g.volume_mm3!))).toEqual([75, 50]);
    expect(r.unlisted_regions).toBe(1);
    expect(r.verdict).toBe("3 regions differ by more than 0.01 mm: 0 with material only in `A` (0.000 mm³), 3 only in `B` (over 125.000 mm³); 1 of them not listed");
    expect([r.only_in_a, r.only_in_b]).toEqual([{ regions: 0, volume_mm3: 0 }, { regions: 3, volume_mm3: null }]);
  });

  it("never says that unlisted regions bring a volume over more than it is", () => {
    const ops = twoBoxes();
    combine(ops, "join", "B", [2, 5, 10], [0.2, 0.2, 0.01694]);
    combine(ops, "join", "B", [20, 5, 10], [0.1, 0.1, 0.0125]);
    const r = compare(ops, { max_regions: 1 });
    expectClose(r.regions[0]!.volume_mm3!, 0.0006776, 1e-9);
    expect(r.verdict).toContain("(over 0.000677 mm³)");
    const large = new PilotCadOps(kernel, solver);
    for (const name of ["A", "B"]) block(large, name, [0, 0, 0], [800, 300, 10]);
    combine(large, "join", "B", [10, 10, 10], [200, 200, 100]);
    combine(large, "join", "B", [700, 100, 10], [0.1, 0.1, 0.05]);
    expect(compare(large, { max_regions: 1 }).verdict).toContain("(over 4000000.000 mm³)");
  });
});

// Two bodies of BenchCAD's corpus each (tests/fixtures/benchcad/README.md): the part a task starts from and the part its
// edit must reach. The volumes are the files' own, measured apart from this command.
describe("inspect.compare: BenchCAD's originals against their edited parts", () => {
  function pair(id: string): PilotCadOps {
    const ops = new PilotCadOps(kernel, solver);
    for (const [file, name] of [["orig.step", "Original"], ["gt.step", "Edited"]] as const) {
      const bytes = fs.readFileSync(path.resolve(import.meta.dirname, "fixtures/benchcad", id, file));
      const { asset } = must(ops.addAsset(new Uint8Array(bytes)));
      must(ops.execute("file.insert_step", { path: asset, name }, meta(ops, `the ${name.toLowerCase()} part`)));
    }
    return ops;
  }
  const compared = (id: string) => {
    const ops = pair(id);
    const [a, b] = ops.getState().bodies.map((x) => x.name);
    return compare(ops, { a, b, max_points: 100_000 });
  };

  it("finds the bore a flange was given", () => {
    const r = compared("pipe_flange_bore_widen");
    expect(r.regions).toMatchObject([{ side: "only_in_a", measured_by: "boolean" }]);
    expectClose([r.a.volume_mm3!, r.b.volume_mm3!, r.only_in_a.volume_mm3!], [985_679.36, 882_925.72, 102_753.6417], 1e-7);
    expect(r.warnings).toEqual([]);
  });

  it("finds each of the four chamfers taken off a turnbuckle", () => {
    const r = compared("topup_rm_turnbuckle_remove_chamfer");
    expect(r.regions.map((g) => [g.side, g.measured_by, Math.round(g.volume_mm3! * 100) / 100])).toEqual(Array(4).fill(["only_in_b", "boolean", 218]));
    expectClose(r.only_in_b.volume_mm3, r.difference.volume_mm3!, 1e-6);
  });

  it("finds material added and taken away in one edit", () => {
    const r = compared("topup_pcb_standoff_plate_axial_hole_rev_compute");
    expect([r.only_in_a.regions, r.only_in_b.regions]).toEqual([4, 1]);
    expectClose([r.only_in_a.volume_mm3!, r.only_in_b.volume_mm3!], [1976.0618, 811.2161], 1e-6);
    expectClose(r.only_in_b.volume_mm3! - r.only_in_a.volume_mm3!, r.difference.volume_mm3!, 1e-5);
  });
});

it("keeps the limits of the exact cuts below what was measured to take minutes", () => {
  // 812 faces took 20 s a cut, and a pair of springs with 26,800 free-form triangles did not finish in a minute.
  expect(MAX_CUT_FACES).toBeLessThan(812);
  expect(MAX_CUT_FREEFORM).toBeLessThan(4_100);
});
