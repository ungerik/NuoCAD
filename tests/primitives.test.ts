// solid.box, solid.cylinder, solid.sphere and solid.torus (upstream crates/engine/src/cmd/features.rs and
// crates/doc/src/eval.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e) and solid.cone (the same at ca999a7d), called through DesignOps as an agent would. The
// expected values are the solids' formulas, and for the placements by expressions upstream's own
// (crates/engine/src/tests/primitive_points.rs).

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError } from "../src/ops/cadops.js";
import { movedPrimitive, primitiveSolid } from "../src/ops/primitives.js";
import { MIN_SOLID_MM, type Vec3 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const PI = Math.PI;
const fresh = () => new DesignOps(kernel, solver);
const measured = (ops: DesignOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const run = (ops: DesignOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const cannot = (ops: DesignOps, id: string, params: Record<string, unknown>) => refused(ops.execute(id, params, meta(ops, "a wrong one")), "BadParams").what;
const topologyOf = (ops: DesignOps, name: string) => ops.displayBodies().find((b) => b.name === name)!.topology!;
const reopened = (ops: DesignOps) => DesignOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));

/** One of each, apart from one another, away from the origin. */
const EACH = [
  ["solid.box", { length: 10, width: 20, height: 30, corner: [1, 2, 3], name: "Box" }, 6000, [1, 2, 3], [11, 22, 33]],
  ["solid.cylinder", { diameter: 10, height: 12, base: [50, 0, 5], axis: "X", name: "Cylinder" }, PI * 25 * 12, [50, -5, 0], [62, 5, 10]],
  ["solid.cone", { diameter: 12, top_diameter: 6, height: 4, base: [0, 100, 0], axis: "Y", name: "Cone" }, (PI * 4 * (36 + 18 + 9)) / 3, [-6, 100, -6], [6, 104, 6]],
  ["solid.sphere", { radius: 5, center: [0, 50, 0], name: "Sphere" }, (4 / 3) * PI * 125, [-5, 45, -5], [5, 55, 5]],
  ["solid.torus", { major: 20, minor: 5, center: [0, -60, 0], name: "Torus" }, 2 * PI * PI * 20 * 25, [-25, -85, -5], [25, -35, 5]],
] as const;

describe("the basic solids", () => {
  it.each(EACH)("%s makes a body of its size at its place, the same after a cold replay", (id, params, volume, min, max) => {
    const ops = fresh();
    const r = run(ops, id, params);
    expect(r.created_bodies).toEqual([params.name]);
    for (const o of [ops, reopened(ops)]) {
      const m = measured(o, params.name);
      expectClose(m.volume_mm3, volume, 1e-9);
      expectClose(m.bbox.min, min, 1e-6);
      expectClose(m.bbox.max, max, 1e-6);
      expect(m.closed).toBe(true);
    }
  });

  it("names every face, edge and corner of the thinnest solids, and refuses thinner ones", () => {
    const thin = 1e-5;
    const ops = fresh();
    run(ops, "solid.box", { length: thin, width: thin, height: 10, name: "Hair" });
    run(ops, "solid.box", { length: 10, width: 10, height: thin, corner: [20, 0, 0], name: "Leaf" });
    run(ops, "solid.cylinder", { diameter: 10, height: thin, base: [50, 0, 0], name: "Disc" });
    for (const name of ["Hair", "Leaf"]) {
      const t = topologyOf(ops, name);
      expect(t.edges.filter((e) => !/^[+-][xyz]\|[+-][xyz]$/.test(e.role))).toEqual([]);
      expect([t.edges.length, new Set(t.vertices!.map((v) => v.role)).size]).toEqual([12, 8]);
    }
    // The app's picks match a face by its middle, so the middles must be told apart.
    for (const name of ["Hair", "Leaf", "Disc"]) {
      const middles = topologyOf(ops, name).faces.map((f) => f.center);
      const apart = middles.flatMap((p, i) => middles.slice(i + 1).map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
      expect(Math.min(...apart)).toBeGreaterThan(4e-6);
    }
    expect(cannot(ops, "solid.box", { length: 10, width: 10, height: 9e-6 })).toContain("from 0.00001 to");
    expect(cannot(ops, "solid.cylinder", { diameter: 1e-5, height: 10 })).toContain("the diameter");
    expect(cannot(ops, "solid.torus", { major: 5, minor: 5 - 5e-6 })).toContain("less than major");
    // The least there is, though 1 - 0.99999 comes out a little under it.
    run(ops, "solid.torus", { major: 1, minor: 0.99999, name: "Closed" });
  });

  // Value: protects=solid.wedge, upstream's wedge_measures_its_prismatoid_and_follows_parameters at ca999a7d (volume
  // w/6 (A0 + 4 Am + A1), counts, boxes, an edge at the far end, refusals), its face names, a mirrored and turned place;
  // fails_when=a span is taken from the origin, a face closed to an edge stays, a name goes to another side, or a point
  // is built; why_new=the wedge is new; seam=execute, amend, movedPrimitive; no_claim=the dialog (ui-basic-solids).
  it("a wedge draws its far face in or closes it to an edge, follows a parameter, and names its sides", () => {
    const ops = fresh();
    must(ops.execute("parameters.add", { name: "L", expression: "40 mm" }, meta(ops, "a length")));
    const volume = ([x, y, z]: Vec3, wx: number, wz: number) => (y / 6) * (x * z + (x + wx) * (z + wz) + wx * wz);
    const w = run(ops, "solid.wedge", { length: "L", width: 20, height: 15, top_x_min: 10, top_x_max: 30, top_z_min: 3, top_z_max: 12, corner: ["L / 8", -2, 7], name: "W" }).feature;
    const counts = (name: string) => { const t = topologyOf(ops, name); return [t.faces.length, t.edges.length, t.vertices!.length]; };
    expectClose(measured(ops, "W").volume_mm3, volume([40, 20, 15], 20, 9), 1e-9);
    expect(counts("W")).toEqual([6, 12, 8]);
    expectClose(measured(ops, "W").bbox.min, [5, -2, 7], 1e-6);
    expectClose(measured(ops, "W").bbox.max, [45, 18, 22], 1e-6);
    must(ops.execute("parameters.change", { name: "L", expression: "60 mm" }, meta(ops, "longer")));
    for (const o of [ops, reopened(ops)]) {
      expectClose(measured(o, "W").volume_mm3, volume([60, 20, 15], 20, 9), 1e-9);
      expectClose(measured(o, "W").bbox.min, [7.5, -2, 7], 1e-6);
    }
    const t = topologyOf(ops, "W");
    expect(t.faces.map((f) => f.role).sort()).toEqual(["+x", "+y", "+z", "-x", "-y", "-z"]);
    for (const [role, axis, sign] of [["+x", 0, 1], ["-x", 0, -1], ["+y", 1, 1], ["-y", 1, -1], ["+z", 2, 1], ["-z", 2, -1]] as const) expect(Math.sign(t.faces.find((f) => f.role === role)!.normal[axis]), role).toBe(sign);
    expect(t.edges.filter((e) => !/^[+-][xyz]\|[+-][xyz]$/.test(e.role))).toEqual([]);
    // An edge named as a box's takes a fillet.
    run(ops, "solid.fillet", { edges: [{ step: w, role: "+x|-y" }], radius: 1 });

    const prism = { length: 40, width: 20, height: 15, top_x_min: 0, top_x_max: 0, top_z_min: 0, top_z_max: 15, corner: [100, 0, 0], name: "T" };
    const p = run(ops, "solid.wedge", prism).feature;
    expectClose(measured(ops, "T").volume_mm3, 6000, 1e-9);
    expect(counts("T")).toEqual([5, 9, 6]);
    expect(topologyOf(ops, "T").faces.map((f) => f.role).sort()).toEqual(["+x", "+z", "-x", "-y", "-z"]);
    // A far face wider than the box, and a ramp to an edge along X.
    must(ops.amend(p, { top_x_min: -10, top_x_max: 50 }, meta(ops, "flared")));
    expectClose(measured(ops, "T").volume_mm3, volume([40, 20, 15], 60, 15), 1e-9);
    expectClose(measured(ops, "T").bbox.min, [90, 0, 0], 1e-6);
    must(ops.amend(p, { top_z_max: 0 }, meta(ops, "a ramp")));
    expectClose(measured(ops, "T").volume_mm3, volume([40, 20, 15], 60, 0), 1e-9);

    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [200, 0, 0], name: "Block" });
    run(ops, "solid.wedge", { length: 10, width: 10, height: 10, top_x_min: 0, top_x_max: 10, top_z_min: 0, top_z_max: 0, corner: [200, 0, 0], operation: "cut", targets: ["Block"] });
    expectClose(measured(ops, "Block").volume_mm3, 500, 1e-9);
  });

  it("refuses a wedge that ends in a point, runs backwards or lacks a side", () => {
    const ops = fresh(), size = { length: 40, width: 20, height: 15 };
    expect(cannot(ops, "solid.wedge", { ...size, top_x_min: 5, top_x_max: 5, top_z_min: 5, top_z_max: 5 })).toContain("not in a point");
    expect(cannot(ops, "solid.wedge", { ...size, top_x_min: 30, top_x_max: 10, top_z_min: 0, top_z_max: 15 })).toContain("at least top_x_min (30 mm)");
    expect(cannot(ops, "solid.wedge", { ...size, top_x_min: 0, top_x_max: 10, top_z_min: 0 })).toContain("where the face at y = width ends along Z");
    expect(cannot(ops, "solid.wedge", { ...size, width: 0, top_x_min: 0, top_x_max: 10, top_z_min: 0, top_z_max: 5 })).toContain("the width along Y");
    expect(cannot(ops, "solid.wedge", { ...size, center: [0, 0, 0], top_x_min: 0, top_x_max: 10, top_z_min: 0, top_z_max: 5 })).toContain("give corner");
    expect(ops.entries()).toEqual([]);
  });

  it("moves a wedge into a mirrored frame by its far corner and its spans measured back", () => {
    const p = { length: 40, width: 20, height: 15, top_x_min: 5, top_x_max: 20, top_z_min: 0, top_z_max: 15, corner: [1, 2, 3] };
    const flip = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
    expect(movedPrimitive("solid.wedge", p, undefined, flip, flip)).toEqual({ params: { corner: [-41, 2, 3], top_x_min: 20, top_x_max: 35 } });
  });

  it("a cone ends in a circle or a point at either end, goes the other way for a negative height, and cuts", () => {
    const ops = fresh();
    const roles = (name: string) => topologyOf(ops, name).faces.map((f) => f.role).sort();
    const tip = run(ops, "solid.cone", { radius: 3, height: 10, name: "Tip" }).feature;
    expectClose(measured(ops, "Tip").volume_mm3, 30 * PI, 1e-9);
    expect(roles("Tip")).toEqual(["bottom", "side"]);
    // Downward, and pointed at its base.
    run(ops, "solid.cone", { radius: 0, top_radius: 3, height: -10, base: [20, 0, 0], name: "Down" });
    expectClose(measured(ops, "Down").bbox.min, [17, -3, -10], 1e-6);
    expectClose(measured(ops, "Down").center_of_mass!, [20, 0, -7.5], 1e-6);
    expect(roles("Down")).toEqual(["side", "top"]);
    // As wide at the top as at the base it is a cylinder, by the same names.
    run(ops, "solid.cone", { radius: 3, top_diameter: 6, height: 10, base: [40, 0, 0], name: "Post" });
    expectClose(measured(ops, "Post").volume_mm3, 90 * PI, 1e-9);
    expect(roles("Post")).toEqual(["bottom", "side", "top"]);
    // The top cut off by an amend, in the other way to say a size, and taken back by undo.
    must(ops.amend(tip, { top_diameter: 2, diameter: 8 }, meta(ops, "blunt")));
    expectClose(measured(ops, "Tip").volume_mm3, (10 * PI * (16 + 4 + 1)) / 3, 1e-9);
    expect(ops.foldedSteps()[0]!.params).toEqual({ diameter: 8, top_diameter: 2, height: 10, name: "Tip" });
    expect(topologyOf(reopened(ops), "Tip").edges.map((e) => e.role).sort()).toEqual(["bottom|side", "seam:side", "side|top"]);
    // A countersink: wide at the top of a plate, its point below.
    run(ops, "solid.box", { length: 20, width: 20, height: 5, corner: [60, 0, 0], name: "Plate" });
    run(ops, "solid.cone", { radius: 4, height: 4, axis: [0, 0, -1], base: [70, 10, 5], operation: "cut", targets: ["Plate"] });
    expectClose(measured(ops, "Plate").volume_mm3, 2000 - (64 * PI) / 3, 1e-9);
  });

  it("refuses a cone with no circle, no height or two sizes that differ", () => {
    const ops = fresh();
    expect(cannot(ops, "solid.cone", { radius: 0, height: 5 })).toContain("a cone with a circle at one end at least");
    expect(cannot(ops, "solid.cone", { radius: 3, height: 0 })).toContain("negative to go the other way");
    expect(cannot(ops, "solid.cone", { height: 5 })).toContain("the base circle's diameter");
    expect(cannot(ops, "solid.cone", { radius: -1, height: 5 })).toContain("0 for a point");
    expect(cannot(ops, "solid.cone", { radius: 3, top_radius: 1, top_diameter: 3, height: 5 })).toContain("twice the `top_radius` 1 mm");
    expect(cannot(ops, "solid.cone", { radius: 3, height: 5, references: [] })).toContain("not ported yet");
  });

  it("a preview takes definitions that read one another in their order, as the call does", () => {
    const ops = fresh();
    const params = { length: "len = 10", width: "wide = len / 2", height: "wide - 1 mm", name: "Box" };
    const shown = must(ops.preview((m) => ops.solid.box(params, m)));
    expect(shown.result.created_bodies).toEqual(["Box"]);
    expectClose(kernel.take({ op: "measure", body: shown.bodies.find((b) => b.name === "Box")!.body }).volume_mm3, 200, 1e-9);
    // Each reading the one before it several times: its value goes in, not its text, which would grow fourfold each time.
    const mean = (n: string) => `(${n} + ${n} + ${n} + ${n}) / 4`;
    const chain = { length: "d1 = 10", width: `d2 = ${mean("d1")}`, height: `d3 = ${mean("d2")}`, corner: [`d4 = ${mean("d3")}`, `d5 = ${mean("d4")}`, `d6 = ${mean("d5")} / 3`], name: "Chain" };
    const long = must(ops.preview((m) => ops.solid.box(chain as never, m))).bodies.find((b) => b.name === "Chain")!;
    expectClose(kernel.take({ op: "measure", body: long.body }).bbox.max, [20, 20, 10 + 10 / 3], 1e-9);
    // A name read without a sign beside another parameter is multiplied, as in the call.
    must(ops.parameters.add({ name: "factor", expression: "2", unit: "" }, meta(ops, "a factor")));
    const beside = { length: "side = 10", width: "factor side", height: 2, name: "Beside" };
    const product = must(ops.preview((m) => ops.solid.box(beside, m))).bodies.find((b) => b.name === "Beside")!;
    expectClose(kernel.take({ op: "measure", body: product.body }).volume_mm3, 400, 1e-9);
    // A parameter the design has already, defined the same, keeps its own unit: 2, not 2 mm.
    must(ops.parameters.add({ name: "q", expression: "2", unit: "" }, meta(ops, "a number")));
    const again = { length: "q = 2", width: "q * 5 mm", height: 1, name: "Again" };
    const reread = must(ops.preview((m) => ops.solid.box(again, m))).bodies.find((b) => b.name === "Again")!;
    expectClose(kernel.take({ op: "measure", body: reread.body }).volume_mm3, 20, 1e-9);
    // One that reads a later definition is refused by both.
    const backwards = { length: "long = broad * 2", width: "broad = 5", height: 4 };
    expect(refused(ops.preview((m) => ops.solid.box(backwards, m)), "BadParams").what).toContain("unknown parameter `broad`");
    refused(ops.solid.box(backwards, meta(ops, "backwards")), "BadParams");
    expect(must(ops.solid.box(params, meta(ops, "a box"))).defined).toEqual(["len", "wide"]);
    expectClose(measured(ops, "Box").volume_mm3, 200, 1e-9);
  });

  it("a preview refuses two definitions of one parameter, as the call does", () => {
    const ops = new DesignOps(kernel, solver);
    const twice = { length: "dimA = 10", width: "dimA = 20", height: "dimA" };
    const seen = refused(ops.preview((m) => ops.execute("solid.box", twice, m)), "BadParams");
    const said = refused(ops.execute("solid.box", twice, meta(ops, "twice")), "BadParams");
    expect(seen.context["pointer"]).toBe("/width");
    expect([seen.what, seen.context]).toEqual([said.what, said.context]);
    // So are a name the design has with another value, and one that is reserved.
    must(ops.parameters.add({ name: "span", expression: "10 mm" }, meta(ops, "a span")));
    for (const length of ["span = 20", "pi = 10"]) {
      const params = { length, width: 5, height: 5 };
      expect(refused(ops.preview((m) => ops.execute("solid.box", params, m)), "BadParams").what).toBe(refused(ops.execute("solid.box", params, meta(ops, length)), "BadParams").what);
    }
  });

  it("read a parameter defined again with its own unit, in the preview as in the call", () => {
    const ops = fresh();
    must(ops.parameters.add({ name: "turn", expression: "2", unit: "deg" }, meta(ops, "an angle")));
    const params = { length: "turn = 2", width: 5, height: 5 };
    const said = refused(ops.execute("solid.box", params, meta(ops, "a length that is an angle")), "BadParams").what;
    expect(refused(ops.preview((m) => ops.execute("solid.box", params, m)), "BadParams").what).toBe(said);
  });

  it("refuse a place that is no point before anything defined in it lands", () => {
    const ops = fresh();
    const corner = Array.from({ length: 200 }, (_, i) => `v${i} = ${i}`);
    for (const [id, params] of [["solid.box", { length: 1, width: 1, height: 1, corner }], ["solid.move", { bodies: ["Box"], translate: corner }]] as const) {
      // Each definition replays the design, also when the call is refused and takes them back.
      const defines = vi.spyOn(ops as unknown as { changeParameters(): unknown }, "changeParameters");
      expect(ops.execute(id, params, meta(ops, id)).ok).toBe(false);
      expect(defines).not.toHaveBeenCalled();
      defines.mockRestore();
    }
  });

  it("stand at the origin along Z when no place is given; a centred box lies about its centre", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 20, height: 30 });
    run(ops, "solid.cylinder", { radius: 5, height: 12, operation: "new" });
    run(ops, "solid.sphere", { diameter: 8 });
    run(ops, "solid.torus", { major: 6, minor: 2 });
    run(ops, "solid.box", { length: 10, width: 20, height: 30, center: { x: 1, y: 2, z: 3 } });
    const boxes = ops.getState().bodies.map((b) => [b.measures.bbox.min, b.measures.bbox.max]);
    const want = [[[0, 0, 0], [10, 20, 30]], [[-5, -5, 0], [5, 5, 12]], [[-4, -4, -4], [4, 4, 4]], [[-8, -8, -2], [8, 8, 2]], [[-4, -8, -12], [6, 12, 18]]];
    want.forEach(([min, max], i) => {
      expectClose(boxes[i]![0]!, min!, 1e-6);
      expectClose(boxes[i]![1]!, max!, 1e-6);
    });
  });

  it("place by expressions the parameters move (upstream's primitive_points)", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "40 mm" });
    run(ops, "solid.box", { length: 4, width: 4, height: 4, corner: ["w", 0, "0 mm"], name: "A" });
    run(ops, "solid.box", { length: "w", width: 10, height: 10, center: { x: 0, y: "w", z: 0 }, name: "B" });
    run(ops, "solid.sphere", { radius: 2, center: ["2 * w", 0, 0], name: "C" });
    run(ops, "solid.torus", { major: 5, minor: 1, center: [0, 0, "w"], name: "D" });
    run(ops, "solid.cylinder", { diameter: 2, height: "w / 4", base: [0, "w", 0], axis: ["w / 1 mm", 0, 0], name: "E" });
    const mins = (want: Record<string, readonly number[]>) => {
      for (const o of [ops, reopened(ops)]) for (const [n, min] of Object.entries(want)) expectClose(measured(o, n).bbox.min, min, 1e-6);
    };
    mins({ A: [40, 0, 0], B: [-20, 35, -5], C: [78, -2, -2], D: [-6, -6, 39], E: [0, 39, -1] });
    run(ops, "parameters.change", { name: "w", expression: "20 mm" });
    mins({ A: [20, 0, 0], B: [-10, 15, -5], C: [38, -2, -2], D: [-6, -6, 19], E: [0, 19, -1] });
    expectClose(measured(ops, "E").bbox.max[0], 5, 1e-6);
    // A rename reaches the texts in a point too.
    run(ops, "parameters.rename", { name: "w", new_name: "wide" });
    const step = ops.foldedSteps().find((s) => s.params["name"] === "C")!;
    expect(step.params["center"]).toEqual(["2 * wide", 0, 0]);
  });

  it("a rename that would make a point's text longer than a file may hold is refused, and the design opens again", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "w", expression: "1 mm" });
    run(ops, "solid.box", { length: 4, width: 4, height: 4, corner: [Array(65).fill("w").join("+"), 0, 0], name: "A" });
    const before = ops.entries().length;
    const said = refused(ops.parameters.rename({ name: "w", new_name: "w".repeat(64) }, meta(ops, "a long name")), "BadParams");
    expect(JSON.stringify(said)).toMatch(/corner.*longer than 4096 bytes/);
    expect(ops.entries().length).toBe(before);
    for (const o of [ops, reopened(ops)]) expectClose(measured(o, "A").bbox.min, [65, 0, 0], 1e-6);
    // One that still fits goes through, and opens.
    run(ops, "parameters.rename", { name: "w", new_name: "w".repeat(60) });
    expectClose(measured(reopened(ops), "A").bbox.min, [65, 0, 0], 1e-6);
  });

  it("takes a cylinder's axis by its letter in either case, or as a direction of any length", () => {
    const ops = fresh();
    const ends = ([["x", [3, 1, 1]], [" Y ", [1, 3, 1]], ["Z", [1, 1, 3]], [[0, 0, -7], [1, 1, 0]], [{ x: 0, y: 2, z: 0 }, [1, 3, 1]]] as const);
    ends.forEach(([axis, max], i) => {
      run(ops, "solid.cylinder", { radius: 1, height: 3, axis, name: `C${i}` });
      expectClose(measured(ops, `C${i}`).bbox.max, max, 1e-6);
    });
  });
});

describe("the names of a basic solid's faces and edges", () => {
  it("are upstream's: a box's by the way they look, a cylinder's side, bottom and top, one side for a sphere and a torus", () => {
    const ops = fresh();
    for (const [id, params] of EACH) run(ops, id, params);
    const names = (n: string) => ({ faces: topologyOf(ops, n).faces.map((f) => f.role).sort(), edges: topologyOf(ops, n).edges.map((e) => e.role) });
    expect(names("Box").faces).toEqual(["+x", "+y", "+z", "-x", "-y", "-z"]);
    expect(names("Box").edges).toEqual(["+x|+y", "+x|+z", "+x|-y", "+x|-z", "+y|+z", "+y|-x", "+y|-z", "+z|-x", "+z|-y", "-x|-y", "-x|-z", "-y|-z"]);
    expect(names("Cylinder")).toEqual({ faces: ["bottom", "side", "top"], edges: ["bottom|side", "seam:side", "side|top"] });
    expect(names("Sphere")).toEqual({ faces: ["side"], edges: ["seam:side"] });
    expect(names("Torus")).toEqual({ faces: ["side"], edges: ["seam:side", "seam:side#2"] });
    // Each name is on the face that looks that way.
    const centre = (n: string, role: string) => topologyOf(ops, n).faces.find((f) => f.role === role)!.center;
    expectClose(centre("Box", "+x"), [11, 12, 18], 1e-6);
    expectClose(centre("Box", "-z"), [6, 12, 3], 1e-6);
    expectClose(centre("Cylinder", "bottom"), [50, 0, 5], 1e-6);
    expectClose(centre("Cylinder", "top"), [62, 0, 5], 1e-6);
  });

  it("hold a fillet, a chamfer, a hole and a sketch on a face while the box changes size and place", () => {
    const ops = fresh();
    const b = run(ops, "solid.box", { length: 40, width: 30, height: 20, name: "Block" }).feature;
    run(ops, "solid.fillet", { edges: [{ step: b, role: "+x|+y" }], radius: 4 });
    run(ops, "solid.chamfer", { edges: [{ step: b, role: "-x|-z" }], distance: 2 });
    const sketch = run(ops, "sketch.create", { plane: { face: { step: b, role: "+z" } } }).feature;
    run(ops, "sketch.circle.center", { center: [12, 15], radius: 3 });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { sketch, distance: 5, operation: "join" });
    run(ops, "solid.hole", { position: [30, 15, 20], direction: [0, 0, -1], diameter: 5, depth: 8, tip_angle: 180 });
    const volume = (l: number, w: number, h: number) => l * w * h - (16 - 4 * PI) * h - 2 * w + PI * 9 * 5 - PI * 6.25 * 8;
    expectClose(measured(ops, "Block").volume_mm3, volume(40, 30, 20), 1e-9);
    must(ops.amend(b, { length: 60, width: 34, corner: [-10, 0, 0] }, meta(ops, "larger and moved")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expectClose(measured(ops, "Block").volume_mm3, volume(60, 34, 20), 1e-9);
    must(ops.amend(b, { center: [20, 15, 10] }, meta(ops, "about a centre")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expectClose(measured(ops, "Block").bbox.min, [-10, -2, 0], 1e-6);
    expectClose(measured(ops, "Block").volume_mm3, volume(60, 34, 20), 1e-9);
  });

  it("hold a cylinder's rim fillet and a sketch on its top through a new size, place and axis", () => {
    const ops = fresh();
    const c = run(ops, "solid.cylinder", { diameter: 20, height: 10, name: "Boss" }).feature;
    run(ops, "solid.chamfer", { edges: [{ step: c, role: "side|top" }], distance: 1 });
    run(ops, "sketch.create", { plane: { face: { step: c, role: "bottom" } } });
    run(ops, "sketch.circle.center", { center: [0, 0], radius: 2 });
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { distance: 3, operation: "join" });
    // The chamfer takes a ring: a triangle of legs 1, its centroid 1/3 inside the wall (Pappus).
    const volume = (r: number, h: number) => PI * r * r * h - 0.5 * 2 * PI * (r - 1 / 3) + PI * 4 * 3;
    expectClose(measured(ops, "Boss").volume_mm3, volume(10, 10), 1e-9);
    must(ops.amend(c, { radius: 12, height: 14, base: [5, 6, 7], axis: "X" }, meta(ops, "another cylinder")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expectClose(measured(ops, "Boss").volume_mm3, volume(12, 14), 1e-9);
    expectClose([measured(ops, "Boss").bbox.min[0], measured(ops, "Boss").bbox.max[0]], [2, 19], 1e-6);
  });
});

describe("a basic solid on the bodies there are", () => {
  const block = (ops: DesignOps) => run(ops, "solid.box", { length: 40, width: 40, height: 20, corner: [-20, -20, -20], name: "Block" }).feature;

  it("cuts a ball's and a ring's groove, joins them and intersects, exactly", () => {
    const half = { "solid.sphere": [{ radius: 10 }, (2 / 3) * PI * 1000], "solid.torus": [{ major: 12, minor: 3 }, PI * PI * 12 * 9] } as const;
    for (const [id, [size, volume]] of Object.entries(half)) {
      for (const [operation, want] of [["cut", 32000 - volume], ["join", 32000 + volume], ["intersect", volume]] as const) {
        const ops = fresh();
        block(ops);
        const r = run(ops, id, { ...size, operation });
        expect(r.created_bodies).toEqual([]);
        expectClose(measured(ops, "Block").volume_mm3, want, 1e-8);
        expect(ops.getState().bodies).toHaveLength(1);
      }
    }
  });

  it("keeps each pole of a sphere under its name wherever the sphere stands", () => {
    const poles = (center: number[]) => {
      const ops = fresh();
      run(ops, "solid.sphere", { radius: 3, center, name: "Ball" });
      return topologyOf(ops, "Ball").vertices!.map((v) => [v.role, Math.round((v.point[2] - center[2]!) * 1e6) / 1e6]);
    };
    // The poles share X and Y but for rounding, which differs from place to place.
    for (const center of [[0, 0, 0], [20, 0, 10], [0.1, 0.7, 10], [-7.3, 1 / 3, -4], [1e3 / 7, -2e3 / 3, 5]]) expect(poles(center), String(center)).toEqual([["side", -3], ["side#2", 3]]);
  });

  it("numbers the corners of a revolved ball from below, as a sphere's", () => {
    // Its poles share X and Y but for rounding, which must not decide their numbers.
    const ops = fresh();
    must(ops.sketch.create({ plane: { origin: [7.3, 0, 20], x_dir: [-1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "upright")));
    run(ops, "sketch.arc.center_point", { center: [0, 0], start: [0, -5], end: [0, 5] });
    run(ops, "sketch.line", { points: [[0, 5], [0, -5]] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.revolve", { axis: "y", name: "Ball" });
    expect(topologyOf(ops, "Ball").vertices!.map((v) => [v.role, Math.round(v.point[2])])).toEqual([["side:a1", 15], ["side:a1#2", 25]]);
  });

  it("cuts through a sphere's poles and a torus's seams as anywhere else", () => {
    // A box whose face lies in the plane of the sphere's poles and seam, and of the torus's seam round the tube.
    for (const x of [0, -30]) {
      for (const [id, size, whole] of [["solid.sphere", { radius: 10 }, (4 / 3) * PI * 1000], ["solid.torus", { major: 12, minor: 3 }, 2 * PI * PI * 12 * 9]] as const) {
        const ops = fresh();
        run(ops, id, { ...size, name: "Round" });
        run(ops, "solid.box", { length: 30, width: 60, height: 40, corner: [x, -30, -20], operation: "cut", targets: ["Round"] });
        expectClose(measured(ops, "Round").volume_mm3, whole / 2, 1e-8);
        run(ops, "solid.box", { length: 30, width: 30, height: 40, corner: [-x - 30, 0, -20], operation: "cut", targets: ["Round"] });
        expectClose(measured(ops, "Round").volume_mm3, whole / 4, 1e-8);
      }
    }
  });

  // Merging the faces of a ring cut open and joined whole again left one face without an edge: it had no triangles to show
  // or print, and OCCT answered a later cut of it with nothing, or with a wrong volume.
  it("makes a ring that was cut open and joined whole again as sound as a new one", () => {
    const size = { major: 10, minor: 3 }, whole = 2 * PI * PI * 10 * 9;
    const rejoined = () => {
      const ops = fresh();
      run(ops, "solid.torus", { ...size, name: "Ring" });
      run(ops, "solid.box", { length: 14, width: 14, height: 8, corner: [0, 0, -4], operation: "cut", targets: ["Ring"] });
      run(ops, "solid.torus", { ...size, operation: "join", targets: ["Ring"] });
      return ops;
    };
    const ops = rejoined();
    expectClose(measured(ops, "Ring").volume_mm3, whole, 1e-6);
    const { faces, vertices } = topologyOf(ops, "Ring");
    expect([faces.map((f) => f.role.split(":").at(-1)), vertices!.length]).toEqual([["side"], 1]);
    expect(kernel.take({ op: "tessellate", body: ops.displayBodies()[0]!.body, purpose: "print", tolerance: 0.05 }).indices.length).toBeGreaterThan(1000);
    // Two quarters, one of them the part joined back, half a ring's height, and a box the ring reaches out of on one side.
    for (const box of [
      { length: 14, width: 14, height: 4, corner: [-14, 0, 0] },
      { length: 14, width: 14, height: 8, corner: [0, 0, -4] },
      { length: 28, width: 28, height: 4, corner: [-14, -14, 0] },
      { length: 24, width: 28, height: 8, corner: [-10, -14, -4] },
    ]) {
      const again = rejoined(), fromNew = fresh();
      run(fromNew, "solid.torus", { ...size, name: "Ring" });
      for (const o of [again, fromNew]) run(o, "solid.box", { ...box, operation: "cut", targets: ["Ring"] });
      // The kernel measures the sliver the last box leaves to 5e-5 of its volume, a new ring's as well.
      expectClose(measured(again, "Ring").volume_mm3, measured(fromNew, "Ring").volume_mm3!, 1e-4);
      expect(measured(again, "Ring").volume_mm3).toBeLessThan(0.9 * whole);
    }
    // One that covers it takes all of it.
    run(ops, "solid.box", { length: 40, width: 40, height: 10, corner: [-20, -20, -5], operation: "cut", targets: ["Ring"] });
    expect(ops.getState().bodies).toEqual([]);
  });

  it("keeps the seams of a ring's hollow that was filled in part and cut whole again", () => {
    const ops = fresh(), size = { major: 10, minor: 3 }, hollow = 2 * PI * PI * 10 * 9;
    run(ops, "solid.box", { length: 40, width: 40, height: 10, corner: [-20, -20, -5], name: "Block" });
    run(ops, "solid.torus", { ...size, operation: "cut", targets: ["Block"] });
    run(ops, "solid.box", { length: 14, width: 14, height: 8, corner: [0, 0, -4], operation: "join", targets: ["Block"] });
    expectClose(measured(ops, "Block").volume_mm3, 16000 - 0.75 * hollow, 1e-8);
    run(ops, "solid.torus", { ...size, operation: "cut", targets: ["Block"] });
    expectClose(measured(ops, "Block").volume_mm3, 16000 - hollow, 1e-8);
    run(ops, "solid.box", { length: 40, width: 20, height: 10, corner: [-20, 0, -5], operation: "cut", targets: ["Block"] });
    expectClose(measured(ops, "Block").volume_mm3, 8000 - hollow / 2, 1e-8);
  });

  it("names the cut's faces after the step, and an amend of the ball keeps a fillet on its rim", () => {
    const ops = fresh();
    block(ops);
    const s = run(ops, "solid.sphere", { radius: 10, operation: "cut", targets: ["Block"] }).feature;
    const rim = topologyOf(ops, "Block").edges.find((e) => e.role.includes("|") && e.role.includes("side") && !e.role.includes("seam"))!;
    run(ops, "solid.fillet", { edges: [{ step: s, role: rim.role }], radius: 1 });
    const before = measured(ops, "Block").volume_mm3!;
    must(ops.amend(s, { diameter: 24 }, meta(ops, "a larger ball")));
    expect(ops.getState().steps.map((x) => x.status)).toEqual(["ok", "ok", "ok"]);
    expect(before - measured(ops, "Block").volume_mm3!).toBeGreaterThan((2 / 3) * PI * (1728 - 1000));
  });

  it("joins what it touches and makes a body when there is none to join", () => {
    const ops = fresh();
    expect(run(ops, "solid.cylinder", { radius: 5, height: 10, operation: "join", name: "Post" }).created_bodies).toEqual(["Post"]);
    run(ops, "solid.sphere", { radius: 5, center: [0, 0, 10], operation: "join" });
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Post"]);
    expectClose(measured(ops, "Post").volume_mm3, PI * 250 + (2 / 3) * PI * 125, 1e-8);
  });
});

describe("a cut or a join the kernel gets wrong", () => {
  type Step = readonly [operation: "cut" | "join", corner: Vec3, size: Vec3];
  // Boxes cut from (or joined to) a cylinder of radius 10 and height 6 by halves and quarters, found among 45,000 random
  // ones: OCCT answers the last of each with a valid solid that is a wrong one. The volumes are the exact ones.
  const quarter = PI * 25;
  const CASES: readonly (readonly [what: string, steps: readonly Step[], volume: number])[] = [
    ["puts back what an earlier cut took", [["cut", [-12, 0, 0], [24, 12, 2]], ["cut", [0, -12, 2], [12, 12, 2]], ["cut", [-12, 0, 2], [24, 12, 4]]], 10 * quarter],
    ["takes the whole body", [["cut", [-11, 0, 0], [22, 11, 4]], ["cut", [0, -11, 2], [11, 11, 4]]], 12 * quarter],
    ["leaves the body as it was", [["cut", [0, -11, 4], [11, 11, 2]], ["cut", [-11, -11, 4], [22, 22, 2]], ["cut", [0, 0, 0], [11, 11, 2]], ["cut", [-11, -11, 2], [11, 22, 4]], ["cut", [0, 0, 0], [11, 11, 4]]], 8 * quarter],
    ["leaves the body open", [["join", [-11, 0, 2], [22, 11, 2]], ["cut", [0, -11, 2], [11, 11, 4]]], 16 * quarter + 2 * 242],
  ];
  const cylinder = () => {
    const ops = fresh();
    run(ops, "solid.cylinder", { radius: 10, height: 6, name: "B" });
    return ops;
  };
  const box = ([operation, corner, [length, width, height]]: Step) => ({ operation, corner, length, width, height, targets: ["B"] });

  // The advice in the refusal is held to as well: in two halves the same step has to give the right solid.
  it.each(CASES)("refuses the one that %s, and takes it in two halves", (_what, steps, volume) => {
    const ops = cylinder(), last = steps.at(-1)!;
    for (const s of steps.slice(0, -1)) run(ops, "solid.box", box(s));
    const before = measured(ops, "B").volume_mm3;
    expect(refused(ops.execute("solid.box", box(last), meta(ops, "the wrong one")), "BadParams").what).toMatch(/wrong solid where the bodies meet.*in another order, or do this one in two halves/);
    expect(measured(ops, "B").volume_mm3).toBe(before);
    const half: Vec3 = [last[2][0] / 2, last[2][1], last[2][2]];
    for (const x of [0, half[0]]) run(ops, "solid.box", box([last[0], [last[1][0] + x, last[1][1], last[1][2]], half]));
    expectClose(measured(ops, "B").volume_mm3, volume, 1e-6);
    expect(measured(ops, "B").closed).toBe(true);
  });

  // A thin wall fills little of its box, so places spread over the box mostly miss it: the body was gone without a word.
  it.each([
    [9, [[0, 0, 0], [11, 11, 4]], [[-11, -11, 2], [22, 11, 4]]],
    [9.5, [[0, 0, 2], [11, 11, 2]], [[0, -11, 2], [11, 11, 4]]],
    [9.8, [[0, 0, 2], [11, 11, 1]], [[-11, -11, 0], [22, 11, 6]]],
  ] as const)("refuses the cut that loses a whole tube with a bore of radius %d", (radius, first, last) => {
    const ops = cylinder();
    run(ops, "solid.cylinder", { radius, height: 6, operation: "cut", targets: ["B"] });
    run(ops, "solid.box", box(["cut", ...first]));
    const before = measured(ops, "B").volume_mm3;
    expect(refused(ops.execute("solid.box", box(["cut", ...last]), meta(ops, "the wrong one")), "BadParams").what).toMatch(/wrong solid where the bodies meet/);
    expect(measured(ops, "B").volume_mm3).toBe(before);
  });

  // Merging the faces of the join changed the larger ring itself, not only the result: the cut after it left the other ring
  // whole, 83.53 mm³ of it.
  it("cuts a ring the same after a join that was refused", () => {
    const rings = () => {
      const ops = fresh();
      run(ops, "solid.torus", { major: 5, minor: 0.919945912165542, name: "A" });
      run(ops, "solid.torus", { major: 5, minor: 2.8351691185194854, center: [2.0467384553266403, -1.88802292774805, -1.7547453261235475], name: "B" });
      return ops;
    };
    const cut = (ops: DesignOps) => (run(ops, "solid.combine", { target: "A", tools: ["B"], operation: "cut" }), measured(ops, "A").volume_mm3);
    const ops = rings();
    // A combine lands and says that it can't be built; taking it back leaves the two rings.
    const join = ops.execute("solid.combine", { target: "A", tools: ["B"], operation: "join" }, meta(ops, "the join"));
    expect(join).toMatchObject({ ok: true, value: { evaluation: { status: "failed", error: { what: expect.stringMatching(/wrong solid/) } } } });
    expect(ops.edit.undo(meta(ops, "take it back")).ok).toBe(true);
    const volume = cut(ops);
    expect(volume).toBe(cut(rings()));
    expectClose(volume, 32.0, 0.2);
  });

  // Thinner than the kernel's point search leaves open on either side of a wall, and than any place in its box finds. The
  // last of the tube's is left as it was: next to so large a tool the half that has to go is nothing.
  it.each([
    ["disc 0.0018 mm high", null, 0.0018, [[[-11, 0, 0], [22, 11, 0.0012]], [[0, -18, 0.0006], [18, 18, 0.0012]]]],
    ["tube with a wall of 0.01 mm", 9.99, 6, [[[0, 0, 2], [11, 11, 1]], [[-11, -11, 0], [22, 11, 6]]]],
    ["tube with a wall of 0.002 mm", 9.998, 6, [[[-11, -11, 1], [22, 22, 4]], [[-11, -11, 0], [22, 11, 2]], [[0, -11, 3], [11, 22, 6]], [[-11, -11, 0], [22, 11, 6]]]],
  ] as const)("refuses the wrong cut of a %s", (_what, bore, height, cuts) => {
    const ops = fresh();
    run(ops, "solid.cylinder", { radius: 10, height, name: "B" });
    if (bore !== null) run(ops, "solid.cylinder", { radius: bore, height, operation: "cut", targets: ["B"] });
    for (const c of cuts.slice(0, -1)) run(ops, "solid.box", box(["cut", ...c]));
    expect(refused(ops.execute("solid.box", box(["cut", ...cuts.at(-1)!]), meta(ops, "the wrong one")), "BadParams").what).toMatch(/wrong solid where the bodies meet/);
  });

  // The check may ask about a limited number of places only: with a thin wall and many holes it once took half a minute, and
  // then refused a join that is right.
  it("joins a thin perforated liner to the sleeve round it", () => {
    const ops = fresh();
    for (const [name, outer, inner] of [["Sleeve", 53, 49.5], ["Liner", 49.5, 49]] as const) {
      run(ops, "solid.cylinder", { radius: outer, height: 100, name });
      run(ops, "solid.cylinder", { radius: inner, height: 100, operation: "cut", targets: [name] });
    }
    for (let i = 0; i < 20; i++) run(ops, "solid.cylinder", { radius: 2, height: 120, base: [-60, 0, 2.5 + i * 5], axis: "X", operation: "cut", targets: ["Liner"] });
    const both = measured(ops, "Sleeve").volume_mm3! + measured(ops, "Liner").volume_mm3!;
    run(ops, "solid.combine", { target: "Sleeve", tools: ["Liner"], operation: "join" });
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Sleeve"]);
    expectClose(measured(ops, "Sleeve").volume_mm3!, both, 1e-2);
  });

  // The hole is a hundred-thousandth of the plate, so only the bodies tell that it is there, and most of the tube is outside:
  // the overlap must not be taken for the whole tube's volume.
  it("cuts a large plate with a long thin tube, most of which is outside it", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [-500, -500, -50], length: 1000, width: 1000, height: 100, name: "Plate" });
    run(ops, "solid.cylinder", { radius: 5, height: 2000, base: [0, 0, -1000], name: "Tube" });
    run(ops, "solid.cylinder", { radius: 4.75, height: 2000, base: [0, 0, -1000], operation: "cut", targets: ["Tube"] });
    const r = ops.execute("solid.combine", { target: "Plate", tools: ["Tube"], operation: "cut" }, meta(ops, "the cut"));
    expect(r).toMatchObject({ ok: true, value: { evaluation: { status: "ok" } } });
    expectClose(1e8 - measured(ops, "Plate").volume_mm3!, PI * (25 - 4.75 ** 2) * 100, 1);
  });

  // Next to such a tool "nothing was cut" and "nothing is left" are the same volume too.
  it("takes away a tiny thin tube whole with a huge box", () => {
    const ops = fresh();
    run(ops, "solid.cylinder", { radius: 1, height: 1, name: "B" });
    run(ops, "solid.cylinder", { radius: 0.98, height: 1, operation: "cut", targets: ["B"] });
    run(ops, "solid.box", box(["cut", [-500, -500, -500], [1000, 1000, 1000]]));
    expect(ops.getState().bodies).toEqual([]);
  });

  // The smallest is a few hundred-millionths of the plate: next to it, "nothing was cut" and "the hole was" are nearly the same volume.
  it("takes a tiny hole in a large plate", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 1000, width: 1000, height: 20, name: "B" });
    const before = measured(ops, "B").volume_mm3!;
    for (const [k, radius] of [2, 0.5, 0.1].entries()) run(ops, "solid.cylinder", { radius, height: 20, base: [100 * (k + 1), 100, 0], operation: "cut", targets: ["B"] });
    expectClose(before - measured(ops, "B").volume_mm3!, PI * 20 * (4 + 0.25 + 0.01), 1e-3);
  });

  // The kernel's volume of a wall trimmed by a hole across it is off by up to a two-millionth: a join of touching bodies then
  // comes out larger than both together.
  it.each([[5, 1.25], [7, 3.5], [8, 2], [20, 3]])("joins a pin and a stub to a shaft of radius %d with a hole of %d across", (R, r) => {
    const cross = { radius: r, height: 4 * R, base: [-2 * R, 0, 20], axis: "X", targets: ["S"] };
    const drilled = () => {
      const ops = fresh();
      run(ops, "solid.cylinder", { radius: R, height: 40, name: "S" });
      run(ops, "solid.cylinder", { ...cross, operation: "cut" });
      return ops;
    };
    for (const [radius, base] of [[R, 40], [R / 2, 40]] as const) {
      const ops = drilled(), before = measured(ops, "S").volume_mm3!;
      run(ops, "solid.cylinder", { radius, height: 15, base: [0, 0, base], operation: "join", targets: ["S"] });
      expectClose(measured(ops, "S").volume_mm3! - before, PI * radius ** 2 * 15, 1e-2);
    }
    const ops = drilled();
    run(ops, "solid.cylinder", { ...cross, operation: "join" });
    expect(measured(ops, "S").volume_mm3!).toBeGreaterThan(PI * R ** 2 * 40);
  });

  // The cubes share a corner of 0.001 mm³, less than the kernel's volumes of the two are held to.
  it("joins, cuts and intersects two cubes that share a tiny corner", () => {
    const cube = (at: number) => ({ length: 100, width: 100, height: 100, corner: [at, at, at] });
    for (const [operation, volume] of [["join", 2e6 - 1e-3], ["cut", 1e6 - 1e-3], ["intersect", 1e-3]] as const) {
      for (const combine of [false, true]) {
        const ops = fresh();
        run(ops, "solid.box", { ...cube(0), name: "A" });
        if (combine) {
          run(ops, "solid.box", { ...cube(99.9), name: "B" });
          expect(run(ops, "solid.combine", { target: "A", tools: ["B"], operation }).evaluation.status).toBe("ok");
        } else run(ops, "solid.box", { ...cube(99.9), operation, targets: ["A"] });
        expectClose(measured(ops, "A").volume_mm3!, volume, 1e-6);
      }
    }
  });

  it("takes the ones that look like it and are right: a pin in its hole, a plate inside a block, a cut that takes all", () => {
    const ops = cylinder();
    run(ops, "solid.cylinder", { radius: 4, height: 6, operation: "cut", targets: ["B"] });
    run(ops, "solid.cylinder", { radius: 4, height: 6, operation: "join", targets: ["B"] });
    expectClose(measured(ops, "B").volume_mm3, 24 * quarter, 1e-6);
    run(ops, "solid.box", { length: 4, width: 4, height: 2, corner: [-2, -2, 2], operation: "join", targets: ["B"] });
    expectClose(measured(ops, "B").volume_mm3, 24 * quarter, 1e-6);
    run(ops, "solid.box", { length: 30, width: 30, height: 10, corner: [-15, -15, -2], operation: "intersect", targets: ["B"] });
    expectClose(measured(ops, "B").volume_mm3, 24 * quarter, 1e-6);
    expect(run(ops, "solid.box", { length: 30, width: 30, height: 10, corner: [-15, -15, -2], operation: "cut", targets: ["B"] }).removed_bodies).toEqual(["B"]);
  });
});

describe("a basic solid carried on", () => {
  // The kernel's build has no cone or torus to ask for its measures: a chamfered rim or a ring made every update of a linked
  // file with one fail.
  it("has its faces described for a linked file's update: a ring's by its radii, a chamfer's by its cone", () => {
    const ops = fresh();
    run(ops, "solid.torus", { major: 6, minor: 1, center: [0, 0, 2], name: "Ring" });
    const pin = run(ops, "solid.cylinder", { radius: 3, height: 4, base: [40, 0, 0], name: "Pin" }).feature;
    run(ops, "solid.chamfer", { edges: [{ step: pin, role: "side|top" }], distance: 1 });
    const faces = (name: string) => kernel.take({ op: "faceDescriptors", body: ops.displayBodies().find((b) => b.name === name)!.body });
    const [ring] = faces("Ring");
    expect(ring!.type).toBe("torus");
    expectClose([ring!.radius!, ring!.area], [6, 4 * PI * PI * 6], 1e-6);
    expectClose(ring!.axis!.origin, [0, 0, 2], 1e-9);
    const cone = faces("Pin").find((f) => f.type === "cone")!;
    expectClose([cone.axis!.origin[0], cone.axis!.origin[1], Math.abs(cone.axis!.direction[2])], [40, 0, 1], 1e-9);
    expectClose(cone.area, PI * (3 + 2) * Math.SQRT2, 1e-6);
  });

  it("moves, copies and mirrors with its volume and its names", () => {
    for (const [id, params, volume] of EACH) {
      const ops = fresh();
      run(ops, id, params);
      const roles = topologyOf(ops, params.name).faces.map((f) => f.role).sort();
      const box = measured(ops, params.name).bbox;
      run(ops, "solid.move", { bodies: [params.name], axis: [0, 0, 1], angle: 90, origin: [0, 0, 0] });
      expectClose(measured(ops, params.name).volume_mm3, volume, 1e-9);
      expectClose(measured(ops, params.name).bbox.min, [-box.max[1], box.min[0], box.min[2]], 1e-6);
      expect(topologyOf(ops, params.name).faces.map((f) => f.role).sort()).toEqual(roles);
      const copy = run(ops, "solid.mirror", { bodies: [params.name], plane: "XY" }).created_bodies[0]!;
      expectClose(measured(ops, copy).volume_mm3, volume, 1e-9);
      expectClose(measured(ops, copy).bbox.min[2], -measured(ops, params.name).bbox.max[2], 1e-6);
      expect(topologyOf(ops, copy).faces.map((f) => f.role).sort()).toEqual(roles);
    }
  });

  it("goes out as STEP and comes back whole; its display mesh closes", () => {
    const ops = fresh();
    for (const [id, params] of EACH) run(ops, id, params);
    const read = kernel.take({ op: "readStep", file: new TextEncoder().encode(must(ops.file.exportStep({ name: "Each" })).data), up: "z", frame: "file" });
    expect(read.shapes).toHaveLength(EACH.length);
    expect(read.leftOut).toBe(0);
    const sort = (xs: number[]) => xs.sort((a, b) => a - b);
    expectClose(sort(read.shapes.map((s) => kernel.take({ op: "measure", body: s.body }).volume_mm3!)), sort(EACH.map((e) => e[2])), 1e-9);
    // Every edge of the display mesh lies between two triangles, across the seams and at the sphere's poles too.
    for (const { body } of ops.displayBodies()) {
      const { positions, indices } = kernel.take({ op: "tessellate", body, purpose: "print", tolerance: 0.05 });
      const at = (i: number) => [0, 1, 2].map((k) => Math.round(positions[3 * i + k]! * 1e4)).join();
      const count = new Map<string, number>();
      for (let t = 0; t < indices.length; t += 3) {
        const p = [0, 1, 2].map((k) => at(indices[t + k]!));
        expect(new Set(p).size).toBe(3);
        for (const [a, b] of [[p[0], p[1]], [p[1], p[2]], [p[2], p[0]]]) count.set(`${a}>${b}`, (count.get(`${a}>${b}`) ?? 0) + 1);
      }
      for (const [edge, n] of count) expect([n, count.get(edge.split(">").reverse().join(">"))]).toEqual([1, 1]);
    }
  });

  it("stands in a component placed turned, cuts into it from the root, and is brought into its copy turned", () => {
    // The part stands a quarter turn about X and 100 mm along X: its Z runs along the design's -Y.
    const transform = [1, 0, 0, 100, 0, 0, -1, 0, 0, 1, 0, 0];
    const at = (ops: DesignOps, name: string) => (must(ops.read("component.properties", { component: "root" })) as { bodies: { name: string; volume_mm3: number; bbox: { min: Vec3; max: Vec3 } }[] }).bodies.find((b) => b.name === name)!;
    const tools = [
      ["solid.box", { length: 4, width: 6, height: 50, corner: [118, -20, -10] }, 4 * 6 * 30],
      ["solid.box", { length: 4, width: 6, height: 50, center: [120, -20, 15] }, 4 * 6 * 30],
      ["solid.cylinder", { radius: 3, height: 50, base: [120, -20, -10] }, PI * 9 * 30],
      ["solid.sphere", { radius: 6, center: [120, -20, 15] }, 288 * PI],
      ["solid.torus", { major: 8, minor: 2, center: [120, -20, 15] }, 2 * PI * PI * 8 * 4],
    ] as const;
    for (const [id, tool, removed] of tools) {
      const ops = fresh();
      const part = must(ops.component.create({ name: "Part", transform, activate: true }, meta(ops, "a part"))).component!;
      must(ops.component.activate({ component: part }, meta(ops, "in it")));
      run(ops, "solid.box", { length: 40, width: 30, height: 40, name: "Plate" });
      expectClose(at(ops, "Plate").bbox.min, [100, -40, 0], 1e-6);
      expectClose(at(ops, "Plate").bbox.max, [140, 0, 30], 1e-6);
      must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
      run(ops, id, { ...tool, operation: "cut", targets: ["Plate"] });
      expectClose(at(ops, "Plate").volume_mm3, 48000 - removed, 1e-8);
      const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 0, 80] }, meta(ops, "a copy")));
      expect(pasted.frozen_bodies).toEqual([]);
      const step = ops.foldedSteps().find((s) => s.command === id && s.component === pasted.component && s.params["operation"] === "cut")!;
      expect(step.turned).toBe(id === "solid.box" || id === "solid.torus" ? true : undefined);
      expectClose(at(ops, "Plate (2)").volume_mm3, 48000 - removed, 1e-8);
      expectClose(topologyOf(ops, "Plate (2)").faces.map((f) => f.center).flat().reduce((a, b) => a + b), topologyOf(ops, "Plate").faces.map((f) => f.center).flat().reduce((a, b) => a + b), 1e-6);
      // An amend of the copy's cut keeps the way it is turned, and leaves the original alone.
      const [key, value, less] = id === "solid.box" ? ["length", 2, removed / 2] as const : id === "solid.cylinder" ? ["radius", 1.5, removed / 4] as const : id === "solid.sphere" ? ["radius", 3, removed / 8] as const : ["minor", 1, removed / 4] as const;
      must(ops.amend(step.stepId, { [key]: value }, meta(ops, "smaller in the copy")));
      for (const o of [ops, reopened(ops)]) {
        expectClose(at(o, "Plate (2)").volume_mm3, 48000 - less, 1e-8);
        expectClose(at(o, "Plate").volume_mm3, 48000 - removed, 1e-8);
      }
    }
  });

  /** The design as its saved file gives it back; a file refused fails the test with the reason. */
  const throughFile = (ops: DesignOps) => {
    const parsed = parseLog(serializeLog(ops.entries(), "2026-12-23T00:00:00.000Z"), loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
  };
  const volumes = (ops: DesignOps) => Object.fromEntries(ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!)]));

  it("a copy of a part whose cut names a body by a name it had before opens again", () => {
    const ops = fresh();
    const part = must(ops.component.create({ name: "Part", activate: true }, meta(ops, "a part"))).component!;
    must(ops.component.activate({ component: part }, meta(ops, "in it")));
    // The copy's allocator gives the copy of A the name the other body had when the cut was made.
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "A (2)" });
    run(ops, "solid.box", { length: 10, width: 10, height: 20, corner: [10, 0, 0], name: "A" });
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    run(ops, "solid.box", { length: 10, width: 4, height: 1, corner: [5, 3, 0], operation: "cut", targets: ["A (2)", "A"] });
    must(ops.amend(ops.foldedSteps().find((s) => s.params["name"] === "A (2)")!.stepId, { name: "C" }, meta(ops, "another name")));
    const want = { C: 980, A: 1980 };
    expect(volumes(ops)).toEqual(want);
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 50, 0] }, meta(ops, "a copy")));
    const cut = ops.foldedSteps().find((s) => s.component === pasted.component && s.params["operation"] === "cut")!;
    expect(new Set(cut.params["targets"] as string[])).toEqual(new Set(["C (2)", "A (2)"]));
    for (const o of [ops, throughFile(ops)]) expect(volumes(o)).toEqual({ ...want, "C (2)": 980, "A (2)": 1980 });
    // A cut that names one body by its old and its new name names its copy once.
    const step = ops.foldedSteps().find((s) => s.component !== pasted.component && s.params["operation"] === "cut")!.stepId;
    must(ops.amend(step, { targets: ["A (2)", "C"] }, meta(ops, "one body, both names")));
    const again = must(ops.component.pasteNew({ component: part, translate: [0, 100, 0] }, meta(ops, "a second copy")));
    const second = ops.foldedSteps().find((s) => s.component === again.component && s.params["operation"] === "cut")!;
    expect(second.params["targets"]).toEqual(["C (3)"]);
    for (const o of [ops, throughFile(ops)]) expect(volumes(o)).toMatchObject({ C: 980, A: 2000, "C (3)": 980, "A (3)": 2000 });
  });

  it("a copy of a body with the longest name there is gets a name a file can hold", () => {
    const ops = fresh();
    const part = must(ops.component.create({ name: "Part", activate: true }, meta(ops, "a part"))).component!;
    must(ops.component.activate({ component: part }, meta(ops, "in it")));
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "n".repeat(200) });
    must(ops.component.pasteNew({ component: part, translate: [0, 50, 0] }, meta(ops, "a copy")));
    const names = throughFile(ops).getState().bodies.map((b) => b.name);
    expect(names).toEqual(["n".repeat(200), `${"n".repeat(196)} (2)`]);
    // Never half of a character stored as two units.
    const other = must(ops.component.create({ name: "Other", activate: true }, meta(ops, "another part"))).component!;
    must(ops.component.activate({ component: other }, meta(ops, "in it")));
    run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [50, 0, 0], name: `${"m".repeat(195)}😀mmm` });
    must(ops.component.pasteNew({ component: other, translate: [0, 50, 0] }, meta(ops, "a copy")));
    expect(ops.getState().bodies.at(-1)!.name).toBe(`${"m".repeat(195)} (2)`);
  });

  it("fails with the reason when a file's recorded turn is damaged, rather than build another solid", () => {
    const made = fresh();
    run(made, "solid.box", { length: 10, width: 20, height: 30, center: [0, 0, 0] });
    const reopenedWith = (turn: unknown) => {
      const entries = made.entries().map((r) => ("command" in r.entry && r.entry.command === "solid.box" ? { ...r.entry, decided: { turn } } : r.entry));
      return DesignOps.fromEntries(kernel, solver, entries as Parameters<typeof DesignOps.fromEntries>[2]).getState();
    };
    expectClose(reopenedWith({ x_dir: [0, 1, 0], y_dir: [-1, 0, 0] }).bodies[0]!.measures.bbox.max, [10, 5, 15], 1e-6);
    for (const turn of [{ x_dir: [0.2, 0, 0], y_dir: [0, 1, 0] }, { x_dir: [1, 0, 0], y_dir: [0.6, 0.8, 0] }, { x_dir: [1, 0, 0] }, null]) {
      const state = reopenedWith(turn);
      expect(state.bodies).toHaveLength(0);
      expect(JSON.stringify(state.steps)).toMatch(/decided\.turn\) is damaged/);
    }
  });

  it("fails when a damaged file records other targets than the step names, until an edit names them", () => {
    const made = fresh();
    const [a, b] = ["A", "B"].map((name, i) => run(made, "solid.box", { length: 10, width: 10, height: 10, corner: [i * 20, 0, 0], name }).feature);
    const cut = run(made, "solid.cylinder", { diameter: 2, height: 60, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] }).feature;
    const cutWith = (targets: unknown, names?: string[]): DesignOps => {
      const entries = made.entries().map((r) => {
        if (!("command" in r.entry) || r.entry.command !== "solid.cylinder") return r.entry;
        const { targets: _, ...rest } = r.entry.params as Record<string, unknown>;
        const { decided: _d, ...entry } = r.entry;
        return { ...entry, params: { ...rest, ...(names ? { targets: names } : {}) }, ...(targets === undefined ? {} : { decided: { targets } }) };
      });
      return DesignOps.fromEntries(kernel, solver, entries as Parameters<typeof DesignOps.fromEntries>[2]);
    };
    const volumes = (ops: DesignOps) => ops.getState().bodies.map((x) => x.measures.volume_mm3!);
    expectClose(volumes(cutWith([a], ["A"])), [1000 - PI * 10, 1000], 1e-6);
    // One body under two names is no damage: an edit may name it by its old and its new one.
    expectClose(volumes(cutWith([a, a], ["A", "C"])), [1000 - PI * 10, 1000], 1e-6);
    // More than it names, fewer, none that is a step, no list, no record at all (the name alone may mean another body after
    // a rename), and one where it names none, which means every body.
    for (const ops of [cutWith([a, b], ["A"]), cutWith([b, a], ["A"]), cutWith([], ["A"]), cutWith([null], ["A"]), cutWith(a, ["A"]), cutWith(undefined, ["A"]), cutWith([a])]) {
      expectClose(volumes(ops), [1000, 1000], 1e-6);
      expect(JSON.stringify(ops.getState().steps)).toMatch(/are not those it names \((A|none)\): the file is damaged/);
      // The dialog shows what the step names, not the bodies the damaged record says.
      const shown = ops.foldedSteps().find((s) => s.stepId === cut)!;
      expect(shown.bodyNames?.targets).toEqual(shown.params["targets"]);
      // Another operation alone reads the names afresh too: it never takes a body of the damaged record.
      if (shown.params["targets"]) {
        must(ops.amend(cut!, { operation: "intersect" }, meta(ops, "what lies in it")));
        expectClose(volumes(ops), [PI * 10, 1000], 1e-6);
        must(ops.edit.undo(meta(ops, "a cut again")));
      }
      expect(must(ops.amend(cut!, { targets: ["A"] }, meta(ops, "the target again"))).warnings).toEqual([]);
      expectClose(volumes(ops), [1000 - PI * 10, 1000], 1e-6);
    }
  });

  it.each(["cut", "intersect"])("fails when a damaged file records a target for an extruded %s that names none, until an edit says which", (operation) => {
    const made = fresh();
    for (const [i, name] of ["A", "B"].entries()) run(made, "solid.box", { length: 10, width: 10, height: 10, corner: [i * 20, 0, 0], name });
    const sketch = must(made.sketch.create({ plane: "YZ" }, meta(made, "the outline"))).feature!;
    must(made.sketch.rectangleTwoPoint({ p0: [4, 4], p1: [6, 6] }, meta(made, "a square")));
    must(made.sketch.finish({}, meta(made, "done")));
    const cut = must(made.solid.extrude({ sketch, distance: 60, operation: operation as "cut", targets: ["A"] } as never, meta(made, "into the first cube"))).feature!;
    const reopened = (): DesignOps => DesignOps.fromEntries(kernel, solver, made.entries().map((r) => {
      if (!("command" in r.entry) || r.entry.command !== "solid.extrude") return r.entry;
      const { targets: _, ...params } = r.entry.params as Record<string, unknown>;
      return { ...r.entry, params };
    }) as Parameters<typeof DesignOps.fromEntries>[2]);
    const volumes = (ops: DesignOps) => ops.getState().bodies.map((x) => x.measures.volume_mm3!);
    const [of, other] = operation === "cut" ? [960, 1000] : [40, 1000];
    expectClose(volumes(made), [of, other], 1e-6);
    const every = reopened(), named = reopened();
    expect(JSON.stringify(every.getState().steps)).toMatch(/are not those it names \(none\): the file is damaged/);
    expectClose(volumes(every), [1000, 1000], 1e-6);
    must(every.amend(cut, { targets: null }, meta(every, "every body")));
    expectClose(volumes(every), [of, of], 1e-6);
    must(named.amend(cut, { targets: ["A"] }, meta(named, "the first cube")));
    expectClose(volumes(named), [of, other], 1e-6);
  });

  it("turns a box called null into a cut: the name it gives up is no text", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 10, height: 10, name: "null" });
    const tool = run(ops, "solid.box", { length: 5, width: 10, height: 10, name: "B" }).feature;
    must(ops.amend(tool!, { operation: "cut", targets: ["null"], name: null }, meta(ops, "cut it")));
    expectClose(measured(ops, "null").volume_mm3!, 500, 1e-6);
    // Nor are targets that are cleared a body of that name.
    const [first] = ops.foldedSteps();
    must(ops.amend(first!.stepId, { name: "C" }, meta(ops, "null is C")));
    run(ops, "solid.box", { length: 1, width: 1, height: 1, corner: [50, 0, 0], name: "null" });
    expect(must(ops.amend(tool!, { targets: null }, meta(ops, "every body"))).warnings.filter((w) => w.includes("recorded"))).toEqual([]);
  });

  it("defines a parameter without a unit in a direction, as its preview does", () => {
    const ops = fresh();
    const params = { radius: 5, height: 20, axis: ["slope = 1", 1, 0], name: "Pin" };
    const seen = must(ops.preview((m) => ops.execute("solid.cylinder", params, m)));
    run(ops, "solid.cylinder", params);
    expectClose(measured(ops, "Pin").bbox.max, kernel.take({ op: "measure", body: seen.bodies[0]!.body }).bbox.max, 1e-9);
    must(ops.parameters.change({ name: "slope", expression: "0" }, meta(ops, "along Y")));
    expectClose(measured(ops, "Pin").bbox.max, [5, 20, 5], 1e-6);
  });

  it("publishes the least sizes it takes", () => {
    const entries = (JSON.parse(readFileSync("docs/cad-catalogue.overlay.json", "utf8")) as { entries: Record<string, { paramsSchema: { properties: Record<string, { anyOf?: { minimum?: number }[] }> } }> }).entries;
    for (const [id, keys] of Object.entries({ "solid.box": ["length", "width", "height"], "solid.cylinder": ["radius", "height"], "solid.sphere": ["radius"], "solid.torus": ["major", "minor"] }))
      for (const k of keys) expect(entries[id]!.paramsSchema.properties[k]!.anyOf![0]!.minimum).toBe(MIN_SOLID_MM);
    for (const id of ["solid.cylinder", "solid.sphere"]) expect(entries[id]!.paramsSchema.properties["diameter"]!.anyOf![0]!.minimum).toBe(2 * MIN_SOLID_MM);
  });

  it("keeps a box in its place in a frame turned or mirrored to its own", () => {
    const p = { length: 2, width: 3, height: 4, corner: [1, 1, 1] };
    const corners = (q: Record<string, unknown>, turn?: ReturnType<typeof movedPrimitive>["turn"]) => {
      const { solid, frame } = primitiveSolid("solid.box", q, turn);
      const size = solid.kind === "box" ? solid.size : [0, 0, 0];
      return [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [0, 1, 2].map((i) => +(frame.origin[i]! + (k & 1 ? size[0]! * frame.xDir[i]! : 0) + (k & 2 ? size[1]! * frame.yDir[i]! : 0) + (k & 4 ? size[2]! * frame.normal[i]! : 0)).toFixed(9) + 0) as unknown as Vec3);
    };
    const sorted = (vs: readonly Vec3[]) => vs.map((v) => v.map((x) => x + 0).join()).sort();
    const turn = (v: Vec3): Vec3 => [-v[1], v[0], v[2]], mirror = (v: Vec3): Vec3 => [v[0], v[1], -v[2]];
    for (const dir of [turn, mirror, (v: Vec3) => mirror(turn(v))]) {
      for (const q of [p, { ...p, corner: undefined, center: [5, 6, 7] }]) {
        const m = movedPrimitive("solid.box", q, undefined, dir, dir);
        expect(sorted(corners({ ...q, ...m.params }, m.turn))).toEqual(sorted(corners(q).map(dir)));
        // Back again, it lies along the axes as before.
        const undo = (v: Vec3): Vec3 => [dir([1, 0, 0]), dir([0, 1, 0]), dir([0, 0, 1])].map((a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2]) as unknown as Vec3;
        const back = movedPrimitive("solid.box", { ...q, ...m.params }, m.turn, undo, undo);
        expect(sorted(corners({ ...q, ...back.params }, back.turn))).toEqual(sorted(corners(q)));
      }
    }
  });
});

describe("a basic solid's amends", () => {
  it("take a radius for a diameter and a corner for a centre, and back", () => {
    const ops = fresh();
    const c = run(ops, "solid.cylinder", { diameter: 10, height: 10, name: "C" }).feature, b = run(ops, "solid.box", { length: 2, width: 2, height: 2, center: [0, 0, 0], name: "B" }).feature;
    const held = (step: string) => ops.foldedSteps().find((s) => s.stepId === step)!.params;
    must(ops.amend(c, { radius: 2 }, meta(ops, "by its radius")));
    expect(held(c)).toEqual({ radius: 2, height: 10, name: "C" });
    must(ops.amend(c, { diameter: "3 mm" }, meta(ops, "by its diameter")));
    expect(held(c)).toEqual({ diameter: "3 mm", height: 10, name: "C" });
    expectClose(measured(ops, "C").volume_mm3, PI * 2.25 * 10, 1e-9);
    must(ops.amend(b, { corner: [5, 5, 5] }, meta(ops, "from a corner")));
    expect(held(b)["center"]).toBeUndefined();
    expectClose(measured(ops, "B").bbox.max, [7, 7, 7], 1e-6);
    must(ops.amend(b, { corner: null }, meta(ops, "at the origin")));
    expectClose(measured(ops, "B").bbox.max, [2, 2, 2], 1e-6);
  });

  // Turned by 4e-10 the top of a cylinder of 10 m moves by 4e-6 mm: too little to see in nine decimals of the axis, and
  // the design opened again would show it.
  it("rebuild for the least change of an axis", () => {
    const ops = new DesignOps(kernel, solver);
    const rod = must(ops.execute("solid.cylinder", { radius: 5, height: 10000, axis: "Z", name: "Rod" }, meta(ops, "rod"))).feature;
    const before = ops.displayBodies()[0]!.topology!.faces.find((f) => f.role === "top")!.center[1];
    must(ops.amend(rod, { axis: [0, 4e-10, 1] }, meta(ops, "lean")));
    const after = ops.displayBodies()[0]!.topology!.faces.find((f) => f.role === "top")!.center[1];
    expect(after - before).toBeCloseTo(4e-6, 9);
  });

  it("switch a body to a cut and back, and are refused when they would not build, leaving it as it was", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 20, width: 20, height: 20, name: "Block" });
    const t = run(ops, "solid.torus", { major: 5, minor: 2, center: [10, 10, 20], name: "Ring" }).feature;
    must(ops.amend(t, { operation: "cut", targets: ["Block"] }, meta(ops, "a groove instead")));
    expectClose(measured(ops, "Block").volume_mm3, 8000 - PI * PI * 5 * 4, 1e-8);
    const rev = ops.getState().revision;
    expect(refused(ops.amend(t, { minor: 5 }, meta(ops, "too thick")), "BadParams").what).toMatch(/less than major/);
    expect(refused(ops.amend(t, { targets: ["Nope"] }, meta(ops, "no such body")), "BadParams").what).toMatch(/a body of the design/);
    expect(ops.getState().revision).toBe(rev);
    must(ops.amend(t, { operation: "new", targets: null }, meta(ops, "a body again")));
    expect(ops.getState().bodies).toHaveLength(2);
  });

  it("fail with the reason when a parameter makes a ring cross itself, and come back when it no longer does", () => {
    const ops = fresh();
    run(ops, "parameters.add", { name: "tube", expression: "2 mm" });
    const ring = run(ops, "solid.torus", { major: 5, minor: "tube", name: "Ring" }).feature;
    const step = () => ops.getState().steps.find((s) => s.stepId === ring)!;
    run(ops, "parameters.change", { name: "tube", expression: "6 mm" });
    expect(step().status).not.toBe("ok");
    expect(JSON.stringify(step())).toMatch(/less than major/);
    expect(ops.getState().bodies).toHaveLength(0);
    run(ops, "parameters.change", { name: "tube", expression: "1 mm" });
    expect(step().status).toBe("ok");
    expectClose(measured(ops, "Ring").volume_mm3, 2 * PI * PI * 5, 1e-9);
  });

  it("take a new place after they were moved to another component, but no new operation", () => {
    const ops = fresh();
    const pin = run(ops, "solid.cylinder", { diameter: 4, height: 10, name: "Pin" }).feature;
    const part = run(ops, "component.create", { name: "Part" }).component!;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.move_features", { features: [pin], component: part });
    must(ops.amend(pin, { base: [5, 0, 0], axis: "X" }, meta(ops, "lying down")));
    expectClose(measured(ops, "Pin").bbox.min, [5, -2, -2], 1e-6);
    expectClose(measured(ops, "Pin").bbox.max, [15, 2, 2], 1e-6);
    expect(refused(ops.amend(pin, { operation: "cut" }, meta(ops, "as a cut")), "BadParams").what).toMatch(/an unmoved step/);
  });
});

describe("a basic solid whose size or place is said twice (upstream #34478, #34507)", () => {
  const held = (ops: DesignOps, step: string) => ops.foldedSteps().find((s) => s.stepId === step)!.params;

  it("builds when the two agree, to a rounding, and keeps one", () => {
    const ops = fresh();
    for (const [i, diameter] of [10, 10.0001, 9.9999, "d = 10"].entries()) {
      const c = must(ops.execute("solid.cylinder", { radius: 5, diameter, height: 10, name: `C${i}` }, meta(ops, "a cylinder"))).feature;
      expect(held(ops, c)).toMatchObject({ radius: 5 });
      expect(held(ops, c)).not.toHaveProperty("diameter");
    }
    const b = must(ops.execute("solid.box", { length: 4, width: 4, height: 4, corner: [-2, -2, -2], center: [0.0001, 0, -0.0001], name: "B" }, meta(ops, "a box"))).feature;
    expect(held(ops, b)).toMatchObject({ corner: [-2, -2, -2] });
    expect(held(ops, b)).not.toHaveProperty("center");
    expectClose(measured(ops, "B").bbox.min, [-2, -2, -2], 1e-9);
  });

  it("in an edit too: one takes the place of the other, both must agree", () => {
    const ops = fresh();
    const s = must(ops.execute("solid.sphere", { diameter: 10, name: "S" }, meta(ops, "a sphere"))).feature;
    must(ops.amend(s, { radius: 6, diameter: 12 }, meta(ops, "both")));
    expect(held(ops, s)).toMatchObject({ radius: 6 });
    expect(held(ops, s)).not.toHaveProperty("diameter");
    expect(refused(ops.amend(s, { radius: 6, diameter: 13 }, meta(ops, "apart")), "BadParams").what).toMatch(/not two sizes that differ/);
    must(ops.amend(s, { diameter: 8 }, meta(ops, "the diameter")));
    expect(held(ops, s)).toMatchObject({ diameter: 8 });
    expect(held(ops, s)).not.toHaveProperty("radius");
  });
});

describe("the basic solids refuse what they cannot make", () => {
  const box = { length: 1, width: 1, height: 1 };
  it.each([
    ["solid.box", { length: 1, width: 1 }, /\/height must be the height along Z/],
    ["solid.box", { ...box, length: 0 }, /\/length/],
    ["solid.box", { length: 4, width: 4, height: 4, corner: [20, 20, 20], center: [0, 0, 0] }, /\/center must be \[22, 22, 22\], the middle of the box at `corner`.*give `corner` or `center`/],
    ["solid.box", { length: 100000, width: 1, height: 1, corner: [0, 0, 0], center: [50000, 1.5, 0.5] }, /place different boxes/],
    ["solid.box", { ...box, corner: [0, 0] }, /\/corner must be a point/],
    ["solid.box", { ...box, corner: "origin" }, /\/corner/],
    ["solid.box", { ...box, center: { x: 0, y: 0 } }, /\/center must be a point/],
    ["solid.box", { ...box, turn: [0, 0, 1] }, /turn it with solid.move/],
    ["solid.cylinder", { height: 5 }, /\/diameter must be the diameter \(or the radius\)/],
    ["solid.cylinder", { radius: 5, diameter: 20, height: 5 }, /\/diameter must be 10 mm, twice the `radius` 5 mm.*not two sizes that differ/],
    ["solid.cylinder", { radius: 5, diameter: 10.01, height: 5 }, /not two sizes that differ/],
    ["solid.cylinder", { radius: -5, diameter: 10, height: 5 }, /\/radius/],
    ["solid.sphere", { radius: 5, diameter: 20 }, /\/diameter must be 10 mm/],
    ["solid.cylinder", { radius: 1, height: 5, axis: [0, 0, 0] }, /not zero/],
    ["solid.cylinder", { radius: 1, height: 5, axis: "up" }, /\/axis must be X, Y, Z/],
    ["solid.cylinder", { radius: 1, height: 5, axis: ["1 mm", 0, 0] }, /\/axis\/0/],
    ["solid.cylinder", { radius: 1, height: 5, references: [] }, /not ported yet; give base and axis/],
    ["solid.sphere", { radius: -1 }, /\/radius/],
    ["solid.sphere", { radius: 1, axis: "X" }, /axis/],
    ["solid.torus", { major: 5, minor: 5 }, /less than major.*crosses itself/],
    ["solid.torus", { major: 5, minor: 6 }, /less than major/],
    ["solid.torus", { major: 5, minor: 1, axis: "X" }, /runs about Z; turn it with solid.move/],
    ["solid.torus", { major: 5, minor: 1, touching: "separate" }, /one_body/],
    ["solid.torus", { major: 5, minor: 1, keep_removed: true }, /not ported yet/],
    ["solid.torus", { major: 5, minor: 1, new_component: true }, /component.create/],
    ["solid.torus", { major: 5, minor: 1, operation: "join", all_bodies_touched: true }, /applies to targets, or with none to every body/],
    ["solid.torus", { major: 5, minor: 1, targets: ["Body1"] }, /absent for a new body/],
    ["solid.torus", { major: 5, minor: 1, operation: "slice" }, /new, join, cut, intersect/],
  ])("%s %j", (id, params, why) => {
    const ops = fresh();
    expect(cannot(ops, id, params)).toMatch(why);
    expect(ops.entries()).toHaveLength(0);
  });

  it("a cut with nothing to cut, and any while a sketch is open; a cut that leaves nothing takes the body away, as an extrude's", () => {
    const ops = fresh();
    expect(refused(ops.solid.sphere({ radius: 1, operation: "cut" }, meta(ops, "no body")), "Disabled").what).toMatch(/no body to cut/);
    run(ops, "solid.box", { ...box, name: "Dot" });
    expect(must(ops.solid.sphere({ radius: 9, operation: "cut", targets: ["Dot"] }, meta(ops, "all of it"))).removed_bodies).toEqual(["Dot"]);
    run(ops, "sketch.create", { plane: "XY" });
    expect(refused(ops.solid.box(box, meta(ops, "in a sketch")), "Disabled").what).toMatch(/sketch is being edited/);
  });
});
