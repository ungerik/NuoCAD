// inspect.distance_to_body (upstream crates/engine/src/cmd/inspect.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6), called
// through DesignOps as an agent calls it. The cases of upstream's inspect_tests.rs with their exact values, then what
// the kernel makes hard: points right next to the skin, corners that lean in, cavities and bodies in several pieces,
// against the solids' formulas.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { inspectDistanceToBody, type DistanceToBodyResult } from "../src/ops/commands/inspect.distance_to_body.js";
import { validate } from "../src/ops/schema.js";
import type { Vec3 } from "../src/kernel/types.js";
import { stlBinary } from "../src/ops/stl.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const ID = "inspect.distance_to_body";
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const distances = (ops: DesignOps, body: string, points: readonly (readonly number[])[]): DistanceToBodyResult => {
  const r = must(ops.read(ID, { body, points })) as DistanceToBodyResult;
  expect(validate(ID, inspectDistanceToBody.result!, r)).toBeNull();
  expect(r.results).toHaveLength(points.length);
  return r;
};
const signed = (ops: DesignOps, body: string, points: readonly (readonly number[])[]) => distances(ops, body, points).results.map((r) => r.distance_mm);

/** The surface of the face a result names, on the body as it stands. */
function surfaceOf(ops: DesignOps, body: string, face: { step: string; role: string } | null) {
  const b = ops.displayBodies().find((x) => x.name === body)!;
  return kernel.take({ op: "faceSurfaces", body: b.body })[b.topology!.faces.findIndex((f) => f.role === face?.role)];
}

/** Upstream's block: a 20 mm cube with an 8 mm bore through its middle. */
function boredBlock(): DesignOps {
  const ops = fresh();
  run(ops, "solid.box", { length: 20, width: 20, height: 20, name: "Block" });
  run(ops, "solid.cylinder", { radius: 4, height: 20, base: [10, 10, 0], operation: "cut", targets: ["Block"] });
  return ops;
}

describe("inspect.distance_to_body: upstream's cases", () => {
  it("measures material, a bore and trimmed rims in the order given, and changes nothing", () => {
    const ops = boredBlock();
    const before = JSON.stringify([ops.entries(), ops.getState().revision]);
    const r = distances(ops, "Block", [[10, 15, 10], [10, 13, 10], [10, 14, 10], [10, 11, 24], [23, 24, 10]]);
    expect(r.body).toBe("Block");
    const expected = [[-1, [10, 14, 10]], [1, [10, 14, 10]], [0, [10, 14, 10]], [5, [10, 14, 20]], [5, [20, 20, 10]]] as const;
    expected.forEach(([distance, closest], i) => {
      expectClose(r.results[i]!.distance_mm, distance, 1e-8);
      expectClose(r.results[i]!.closest, closest, 1e-8);
    });
    // The first three stand at the bore's wall, which the cut made.
    const bore = r.results[0]!.face!;
    expect(bore.role).toMatch(/side/);
    expect(r.results.slice(1, 3).map((x) => x.face)).toEqual([bore, bore]);
    expect(surfaceOf(ops, "Block", bore)).toMatchObject({ kind: "cylinder", radius: 4 });
    expect(JSON.stringify([ops.entries(), ops.getState().revision])).toBe(before);
  });

  it("measures the pieces a body was split into, each by its own skin", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 30, width: 20, height: 10, name: "Bar" });
    run(ops, "solid.split_body", { body: "Bar", plane: { origin: [10, 0, 0], normal: [1, 0, 0] } });
    // The piece the plane faces keeps the name; (5, 10, 5) lies in the other.
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Bar", "Bar (1)"]);
    const kept = distances(ops, "Bar", [[5, 10, 5], [12, 10, 5]]), other = distances(ops, "Bar (1)", [[5, 10, 5], [12, 10, 5]]);
    expectClose(kept.results.map((r) => r.distance_mm), [5, -2], 1e-9);
    expectClose(other.results.map((r) => r.distance_mm), [-5, 2], 1e-9);
    for (const r of [kept.results[0]!, kept.results[1]!, other.results[1]!]) {
      expectClose(r.closest, [10, r.closest[1], r.closest[2]], 1e-9);
      expect(r.face).not.toBeNull();
    }
  });

  it("measures a further place of a component's body where it stands", () => {
    const ops = fresh();
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    run(ops, "solid.box", { length: 10, width: 20, height: 30, name: "Box" });
    must(ops.component.activate({ component: "root" }, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Part", translate: [40, 0, 0] }, meta(ops, "a second one")));
    const r = distances(ops, "Box (Part:2)", [[37, 6, 6], [44, 6, 6]]);
    expect(r.body).toBe("Box (Part:2)");
    expectClose(r.results.map((x) => x.distance_mm), [3, -4], 1e-9);
    for (const x of r.results) expectClose(x.closest, [40, 6, 6], 1e-9);
    expect(r.results[0]!.face).not.toBeNull();
    expect(r.results[1]!.face).toEqual(r.results[0]!.face);
    // The first place stands at the origin.
    expectClose(signed(ops, "Box", [[37, 6, 6]]), [27], 1e-9);
  });

  it("refuses what upstream refuses, and takes 256 points", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "Block" });
    for (const params of [
      {},
      { body: "Block" },
      { body: "Block", points: [] },
      { body: "Block", points: Array.from({ length: 257 }, () => [0, 0, 0]) },
      { body: "Block", points: [[1, 2, 3], [0, 0]] },
      { body: "Block", points: [[0, "x", 0]] },
      { body: "Block", points: [[1e100, 0, 0]] },
      { body: "Block", points: [[1, 2, 3]], poins: [] },
      { body: "", points: [[1, 2, 3]] },
    ])
      refused(ops.read(ID, params), "BadParams");
    const missing = refused(ops.read(ID, { body: "missing", points: [[0, 0, 0]] }), "UnresolvedReference");
    expect(missing.context).toMatchObject({ pointer: "/body", candidates: ["Block"] });
    // On the skin within the modelling tolerance is on it.
    expect(signed(ops, "Block", Array.from({ length: 256 }, () => [2.5e-7, 2, 5]))).toEqual(Array.from({ length: 256 }, () => 0));
  });

  it("refuses a mesh body and an open surface body", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "Block" });
    const mesh = kernel.take({ op: "tessellate", body: ops.displayBodies()[0]!.body, purpose: "display", tolerance: 0.01 });
    const asset = must(ops.addAsset(stlBinary([mesh as never], "Scan").bytes)).asset;
    run(ops, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 });
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sheet's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [40, 10] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    run(ops, "surface.patch", { name: "Sheet" });
    for (const body of ["Scan", "Sheet"]) expect(refused(ops.read(ID, { body, points: [[1, 1, 1]] }), "BadParams").what).toContain("signed distance requires a closed exact body with faces");
  });
});

describe("inspect.distance_to_body: the kernel's hard cases", () => {
  /** Points spread over a box around the origin, the same every run. */
  function spread(n: number, half: number): Vec3[] {
    let seed = 7;
    const next = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 2 * half;
    return Array.from({ length: n }, () => [next(), next(), next()] as Vec3);
  }

  it("agrees with the formulas of a box, a ball and a ring", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 6, height: 4, corner: [-5, -3, -2], name: "Box" });
    run(ops, "solid.sphere", { radius: 5, center: [0, 0, 0], name: "Ball", operation: "new" });
    run(ops, "solid.torus", { major: 6, minor: 2, center: [0, 0, 0], name: "Ring", operation: "new" });
    const formula: Record<string, (p: Vec3) => number> = {
      Box: ([x, y, z]) => {
        const q = [Math.abs(x) - 5, Math.abs(y) - 3, Math.abs(z) - 2] as const;
        return Math.hypot(...q.map((d) => Math.max(d, 0))) + Math.min(Math.max(...q), 0);
      },
      Ball: (p) => Math.hypot(...p) - 5,
      Ring: ([x, y, z]) => Math.hypot(Math.hypot(x, y) - 6, z) - 2,
    };
    const points = spread(200, 9);
    for (const [body, f] of Object.entries(formula)) {
      const r = distances(ops, body, points);
      r.results.forEach((x, i) => {
        expect(Math.abs(x.distance_mm - f(points[i]!)), `${body} ${points[i]}`).toBeLessThan(1e-6);
        expect(Math.abs(f(x.closest as unknown as Vec3)), `${body} ${points[i]}`).toBeLessThan(1e-6);
        expect(x.face, `${body} ${points[i]}`).not.toBeNull();
      });
    }
  });

  it("tells inside from outside right next to the skin, at corners that stand out and lean in", () => {
    const ops = boredBlock();
    for (const d of [2e-6, 1e-4, 5e-4, 1e-3, 3e-3]) {
      // The bore's wall, the top, an outer edge from outside, and an outer corner from inside.
      const r = signed(ops, "Block", [[14 - d, 10, 5], [14 + d, 10, 5], [2, 2, 20 + d], [2, 2, 20 - d], [20 + d, 20 + d, 10], [20 - d, 20 - 2 * d, 20 - 3 * d]]);
      const expected = [d, -d, d, -d, Math.SQRT2 * d, -d];
      r.forEach((x, i) => expect(Math.abs(x - expected[i]!), `${d} mm off, point ${i}`).toBeLessThan(5e-7));
    }
    // An L: near its inner corner, in the notch and in the material behind it.
    run(ops, "solid.box", { length: 20, width: 20, height: 10, corner: [100, 0, 0], name: "L" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [110, 10, 0], operation: "cut", targets: ["L"] });
    for (const d of [1e-4, 5e-4, 0.5]) {
      const r = signed(ops, "L", [[110 + d, 10 + 2 * d, 5], [110 - d, 10 - 2 * d, 5], [110 - d, 10 + 2 * d, 5]]);
      const expected = [d, -Math.hypot(d, 2 * d), -d];
      r.forEach((x, i) => expect(Math.abs(x - expected[i]!), `${d} mm from the inner corner, point ${i}`).toBeLessThan(5e-7));
    }
  });

  it("counts a closed cavity as outside, and takes a body in two pieces as one", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 20, width: 20, height: 20, name: "Case" });
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [5, 5, 5], operation: "cut", targets: ["Case"] });
    expectClose(signed(ops, "Case", [[10, 10, 10], [10, 10, 6], [10, 10, 4], [10, 10, 1], [10, 10, -3]]), [5, 1, -1, -1, 3], 1e-8);
    run(ops, "solid.box", { length: 30, width: 5, height: 5, corner: [100, 0, 0], name: "Bar" });
    run(ops, "solid.box", { length: 10, width: 5, height: 5, corner: [110, 0, 0], operation: "cut", targets: ["Bar"] });
    expectClose(signed(ops, "Bar", [[105, 2.5, 1], [125, 2.5, 1], [114, 2.5, 1], [117, 2.5, 1]]), [-1, -1, 4, 3], 1e-8);
  });

  it("names a face that a reference finds again, on a rounded edge too", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 20, width: 20, height: 20, name: "Block" });
    const made = ops.getState().steps[0]!.stepId;
    const edge = ops.displayBodies()[0]!.topology!.edges.find((e) => e.midpoint[0] === 20 && e.midpoint[2] === 20)!;
    must(ops.solid.fillet({ edges: [{ step: made, role: edge.role }], radius: 3 }, meta(ops, "a round")));
    // 45° over the round, whose axis is at x 17, z 17.
    const r = distances(ops, "Block", [[17 + 5 / Math.SQRT2, 10, 17 + 5 / Math.SQRT2], [5, 5, 25]]);
    expectClose(r.results.map((x) => x.distance_mm), [2, 5], 1e-8);
    expect(r.results.map((x) => surfaceOf(ops, "Block", x.face)?.kind)).toEqual(["cylinder", "plane"]);
  });

  it("answers 256 points on a plate of many holes", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 100, width: 100, height: 5, name: "Plate" });
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "holes")));
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) must(ops.sketch.circleCenter({ center: [10 + 11 * x, 10 + 11 * y], radius: 3 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, operation: "cut", targets: ["Plate"] }, meta(ops, "through")));
    const at: Vec3[] = Array.from({ length: 256 }, (_, i) => [10 + 11 * (i % 8), 10 + 11 * (Math.floor(i / 8) % 8), 2.5]);
    expectClose(signed(ops, "Plate", at), at.map(() => 3), 1e-8);
  });
});
