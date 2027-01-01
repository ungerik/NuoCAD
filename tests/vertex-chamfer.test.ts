import { beforeEach, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { cornerCuts } from "../src/ops/cornerCut.js";
import type { Vec3 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

// solid.vertex_chamfer against upstream's own numbers (crates/engine/tests/unit/cmd/vertex_chamfer_tests.rs and
// solidcore/crates/solidcore/tests/vertex_chamfer_plan.rs at ca999a7d371d): what a cut takes is the corner's tetrahedron,
// a sixth of the determinant of its three edges' vectors.

let ops: DesignOps;
const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id))) as OpResult & { feature: string };
const no = (params: Record<string, unknown>, code: "BadParams" | "UnresolvedReference" = "BadParams") => refused(ops.execute("solid.vertex_chamfer", params, meta(ops, "a wrong one")), code).what;
const volume = (body: string, of = ops) => (must(of.read("inspect.measure", { body })) as unknown as { bodies: { measures: { volume_mm3: number } }[] }).bodies[0]!.measures.volume_mm3;
const topology = (body: string, of = ops) => of.displayBodies().find((b) => b.name === body)!.topology!;
const box = (p: Record<string, unknown> = {}) => run("solid.box", { length: 30, width: 20, height: 10, name: "Block", ...p }).feature;
const at = (step: string, role: string) => ({ step, role });

beforeEach(() => {
  ops = new DesignOps(kernel, solver);
});

describe("solid.vertex_chamfer", () => {
  it("cuts a box's corner to its tetrahedron and leaves a flat triangle named by it", () => {
    const b = box(), step = run("solid.vertex_chamfer", { vertices: [at(b, "+x|+y|+z")], distance: 3 });
    expect(step.changed_bodies).toEqual(["Block"]);
    expectClose(volume("Block"), 6000 - 27 / 6, 1e-9);
    const t = topology("Block"), name = `${step.feature}:blend(+x|+y|+z)`;
    expect([t.faces.length, t.edges.length, t.vertices!.length]).toEqual([7, 15, 10]);
    expect(t.faces.map((f) => f.role).sort()).toEqual(["+x", "+y", "+z", "-x", "-y", "-z", name].sort());
    expectClose([...t.faces.find((f) => f.role === name)!.normal], [1, 1, 1].map((x) => x / Math.sqrt(3)), 1e-9);
  });

  it("gives each edge its own distance, by the way the edge runs, and follows amends, an expression and a reopening", () => {
    const b = box();
    must(ops.execute("parameters.add", { name: "cut", expression: "2 mm" }, meta(ops, "a size")));
    const step = run("solid.vertex_chamfer", { vertices: [at(b, "+x|+y|+z")], distance: "cut", distance2: 4, distance3: 6 }).feature;
    expectClose(volume("Block"), 6000 - 8, 1e-9);
    // The plane leaves X by 2, Y by 4 and Z by 6.
    for (const p of [[28, 20, 10], [30, 16, 10], [30, 20, 4]]) expect(topology("Block").vertices!.some((v) => Math.hypot(...v.point.map((x, i) => x - p[i]!)) < 1e-6), String(p)).toBe(true);
    must(ops.execute("parameters.change", { name: "cut", expression: "3 mm" }, meta(ops, "larger")));
    expectClose(volume("Block"), 6000 - 12, 1e-9);
    must(ops.amend(step, { distance2: null, distance3: null }, meta(ops, "all alike")));
    expectClose(volume("Block"), 6000 - 27 / 6, 1e-9);
    // The corner goes along with the box: upstream keeps a point, which would be picked again.
    must(ops.amend(b, { length: 50 }, meta(ops, "longer")));
    for (const o of [ops, reopened(ops)]) expectClose(volume("Block", o), 10000 - 27 / 6, 1e-9);
    must(ops.execute("edit.undo", {}, meta(ops, "back")));
    expectClose(volume("Block"), 6000 - 27 / 6, 1e-9);
    must(ops.execute("timeline.suppress", { feature: step }, meta(ops, "off")));
    expectClose(volume("Block"), 6000, 1e-9);
  });

  it("cuts all eight corners, and two that meet in the middle of their edge", () => {
    const b = box(), corners = topology("Block").vertices!.map((v) => at(b, v.role));
    const step = run("solid.vertex_chamfer", { vertices: corners, distance: 2 }).feature;
    expectClose(volume("Block"), 6000 - (8 * 8) / 6, 1e-9);
    expect(topology("Block").faces).toHaveLength(14);
    must(ops.amend(step, { distance: 5 }, meta(ops, "until they meet along Z")));
    expectClose(volume("Block"), 6000 - (8 * 125) / 6, 1e-9);
    refused(ops.amend(step, { distance: 5.1 }, meta(ops, "too far")), "BadParams");
    expectClose(volume("Block"), 6000 - (8 * 125) / 6, 1e-9);
  });

  it("goes as far as the end of an edge, and the triangle takes the next step", () => {
    const b = box({ length: 10, width: 10 }), step = run("solid.vertex_chamfer", { vertices: [at(b, "+x|+y|+z")], distance: 10 }).feature;
    expectClose(volume("Block"), 1000 - 1000 / 6, 1e-9);
    run("solid.offset_face", { faces: [at(step, `${step}:blend(+x|+y|+z)`)], distance: -1 });
    expect(volume("Block")).toBeLessThan(1000 - 1000 / 6);
  });

  it("cuts a slanted corner of a wedge and one on a turned body", () => {
    const w = run("solid.wedge", { length: 40, width: 20, height: 15, top_x_min: 10, top_x_max: 30, top_z_min: 3, top_z_max: 12, name: "W" }).feature;
    const whole = volume("W");
    run("solid.vertex_chamfer", { vertices: [at(w, "+x|+y|+z")], distance: 2 });
    const u = (v: Vec3) => v.map((x) => (2 * x) / Math.hypot(...v)) as unknown as Vec3;
    const [p, q, r] = [u([-20, 0, 0]), u([10, -20, 3]), u([0, 0, -9])];
    const six = Math.abs(p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0]));
    expectClose(volume("W"), whole - six / 6, 1e-9);
    const b = box({ corner: [100, 0, 0] });
    run("solid.move", { bodies: ["Block"], axis: [1, 2, 3], angle: 30 });
    const moved = ops.entries().length;
    expect(moved).toBeGreaterThan(0);
    const turned = topology("Block").vertices!.find((v) => v.role === "+x|+y|+z")!;
    expect(turned).toBeDefined();
    run("solid.vertex_chamfer", { vertices: [at(b, "+x|+y|+z")], distance: 3 });
    expectClose(volume("Block"), 6000 - 4.5, 1e-9);
  });

  it("refuses an inner corner, curved edges, overlaps, repeats and distances out of range, and changes nothing", () => {
    const b = box(), pocket = run("solid.box", { length: 10, width: 8, height: 4, corner: [10, 6, 6], operation: "cut", targets: ["Block"] }).feature;
    const inner = topology("Block").vertices!.find((v) => Math.hypot(v.point[0] - 10, v.point[1] - 6, v.point[2] - 6) < 1e-6)!;
    const before = [ops.entries().length, volume("Block")];
    expect(no({ vertices: [at(pocket, inner.role)], distance: 1 })).toContain("must point outward");
    // The pocket's rim: three edges, but the material lies round it.
    const rim = topology("Block").vertices!.find((v) => Math.hypot(v.point[0] - 10, v.point[1] - 6, v.point[2] - 10) < 1e-6)!;
    expect(no({ vertices: [at(pocket, rim.role)], distance: 1 })).toContain("must point outward");
    const corner = at(b, "+x|+y|+z");
    expect(no({ vertices: [corner], distance: 11 })).toContain("longer than the edge it goes along (10 mm)");
    expect(no({ vertices: [corner, at(b, "+x|+y|-z")], distance: 6 })).toContain("overlap");
    expect(no({ vertices: [corner, corner], distance: 1 })).toContain("name each once");
    no({ vertices: [corner], distance: 0 });
    no({ vertices: [], distance: 1 });
    no({ vertices: [at(b, "nowhere")], distance: 1 }, "UnresolvedReference");
    expect([ops.entries().length, volume("Block")]).toEqual(before);

    const other = run("solid.box", { length: 5, width: 5, height: 5, corner: [100, 0, 0], name: "Other" }).feature;
    expect(no({ vertices: [corner, at(other, "+x|+y|+z")], distance: 1 })).toContain("more than one body (Block and Other)");
    const round = run("solid.fillet", { edges: [at(other, "+x|+z")], radius: 1 }).feature;
    const curved = topology("Other").vertices!.find((v) => v.point[1] > 4.9 && Math.abs(v.point[0] - 105) < 1e-6 && Math.abs(v.point[2] - 4) < 1e-6)!;
    expect(no({ vertices: [at(round, curved.role)], distance: 0.5 })).toMatch(/curved edge/);
  });
});

describe("the plan of a corner", () => {
  const line = (start: Vec3, end: Vec3) => ({ kind: "line", closed: false, start, end });
  it("gives the distances to the same edges whatever order the kernel lists them in, also at 45 degrees", () => {
    const o: Vec3 = [0, 0, 0], ends: Vec3[] = [[7, 7, 0], [-7, 7, 0], [0, 0, 9]];
    const told = [[0, 1, 2], [1, 0, 2], [2, 1, 0], [2, 0, 1], [0, 2, 1], [1, 2, 0]].map((order) => cornerCuts([{ at: o, name: "c" }], order.map((i) => line(o, ends[i]!)), [1, 2, 3]));
    for (const t of told) expect(t).toEqual(told[0]);
  });
  it("refuses a corner of two or four edges and one that lies flat", () => {
    const o: Vec3 = [0, 0, 0], plan = (...ends: Vec3[]) => cornerCuts([{ at: o, name: "c" }], ends.map((e) => line(o, e)), [1, 1, 1]);
    expect(plan([5, 0, 0], [0, 5, 0])).toContain("has 2 edges");
    expect(plan([5, 0, 0], [0, 5, 0], [0, 0, 5], [-5, 0, 0])).toContain("has 4 edges");
    expect(plan([5, 0, 0], [0, 5, 0], [5, 5, 0])).toContain("lie in one plane");
  });
});
