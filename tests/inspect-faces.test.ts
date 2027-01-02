// inspect.classify_points, inspect.face_kernel_info, inspect.continuity, inspect.minimum_radius and inspect.thickness
// (docs/plans/2027-01-01-agent-cad-commands.md, "Geometry queries"), called as an agent calls them, against shapes whose
// answers are known by hand and the values of upstream's tests (crates/engine/src/cmd/surface_analysis.rs and
// crates/engine/tests/unit/cmd/sketch_inspect_min_radius_tests.rs at ca999a7d371d).

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => {
  const r = must(ops.read(command, params)) as any;
  expect(validate(command, REGISTRY.get(command)!.result!, r)).toBeNull();
  return r;
};
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never).what;
const box = (ops: DesignOps, size: [number, number, number], more: Record<string, unknown> = {}) => run(ops, "solid.box", { corner: [0, 0, 0], length: size[0], width: size[1], height: size[2], name: "Box", ...more }).feature!;

describe("inspect.classify_points", () => {
  it("tells inside, outside and on, with the face and the way it looks", () => {
    const ops = fresh(), step = box(ops, [20, 20, 20]);
    const { results } = read(ops, "inspect.classify_points", { body: "Box", points: [[10, 10, 10], [30, 0, 0], [10, 10, 20], [0, 10, 10]] });
    expect(results).toEqual([
      { class: "inside" },
      { class: "outside" },
      { class: "on", face: { step, role: "+z" }, face_index: expect.any(Number), normal: [0, 0, 1] },
      { class: "on", face: { step, role: "-x" }, face_index: expect.any(Number), normal: [-1, 0, 0] },
    ]);
    // At a corner `face` says whose normal counts; a face the point does not touch changes nothing.
    for (const [role, normal] of [["+x", [1, 0, 0]], ["+y", [0, 1, 0]], ["+z", [0, 0, 1]]] as const) {
      expect(read(ops, "inspect.classify_points", { body: "Box", points: [[20, 20, 20]], face: { step, role } }).results[0]).toMatchObject({ class: "on", face: { role }, normal });
    }
    expect(read(ops, "inspect.classify_points", { body: "Box", points: [[10, 10, 20]], face: { step, role: "-x" } }).results[0].face.role).toBe("+z");
  });

  it("looks out of the material inside a bore, and where a component stands", () => {
    const ops = fresh(), c = run(ops, "component.create", { name: "Part", grounded: false });
    box(ops, [20, 20, 20]);
    run(ops, "solid.hole", { position: [10, 10, 20], diameter: 10, targets: ["Box"] });
    const wall = read(ops, "inspect.classify_points", { body: "Box", points: [[15, 10, 10], [10, 10, 10]] }).results;
    expect(wall[0].class).toBe("on");
    expectClose(wall[0].normal, [-1, 0, 0], 1e-9);
    expect(wall[1]).toEqual({ class: "outside" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: c.feature, translate: [100, 0, 0] });
    expect(read(ops, "inspect.classify_points", { body: "Box", points: [[101, 1, 1], [1, 1, 1]] }).results.map((r: any) => r.class)).toEqual(["inside", "outside"]);
  });

  // The kernel's own classifier takes some points a tenth of a micrometre inside a wound wall for outside.
  it("tells the sides of a wound wall right beside it", () => {
    const ops = fresh(), at: number[][] = [];
    run(ops, "solid.coil", { diameter: 20, pitch: 6, revolutions: 2, section_size: 3, name: "Spring" });
    for (let i = 1; i < 20; i++) for (const r of [8.2, 9]) at.push([r * Math.cos(i * 0.6), r * Math.sin(i * 0.6), (6 * i * 0.6) / (2 * Math.PI)]);
    const feet = (read(ops, "inspect.distance_to_body", { body: "Spring", points: at }).results as { distance_mm: number; closest: number[] }[]).map((d, k) => ({ ...d, p: at[k]! })).filter((d) => d.distance_mm < -0.01);
    expect(feet.length).toBeGreaterThan(15);
    const beside = (by: number) => feet.map((d) => d.closest.map((c, i) => c + ((d.p[i]! - c) / -d.distance_mm) * by));
    for (const by of [1e-4, 1e-3]) {
      expect(new Set(read(ops, "inspect.classify_points", { body: "Spring", points: beside(by) }).results.map((r: any) => r.class))).toEqual(new Set(["inside"]));
      expect(new Set(read(ops, "inspect.classify_points", { body: "Spring", points: beside(-by) }).results.map((r: any) => r.class))).toEqual(new Set(["outside"]));
    }
  });

  it("refuses an unknown body, a face of no name and a call without points", () => {
    const ops = fresh(), step = box(ops, [20, 20, 20]);
    no(ops, "inspect.classify_points", { body: "Nope", points: [[0, 0, 0]] }, "UnresolvedReference");
    expect(no(ops, "inspect.classify_points", { body: "Box", points: [[0, 0, 0]], face: { step, role: "nope" } })).toContain("model.faces");
    no(ops, "inspect.classify_points", { body: "Box", points: [] });
  });
});

describe("inspect.face_kernel_info", () => {
  it("tells a bore's surface, its seam, its range and the features behind it", () => {
    const ops = fresh(), made = box(ops, [20, 20, 20]), cut = run(ops, "solid.hole", { position: [10, 10, 20], diameter: 10, targets: ["Box"] }).feature!;
    const faces = read(ops, "model.faces", { body: "Box" }).faces, bore = faces.find((f: any) => f.surface_type === "cylinder");
    const r = read(ops, "inspect.face_kernel_info", { body: "Box", face: bore.index });
    expect(r).toMatchObject({ kind: "cylinder", nurbs_form: false, seam_edges: 1, loops: 1, edge_curves: [{ curve: "circle", count: 2 }, { curve: "line", count: 1 }], made_by: { id: cut }, body_built_by: { id: cut } });
    expect(r).not.toHaveProperty("net");
    expectClose(r.domain[0][1] - r.domain[0][0], 2 * Math.PI, 1e-9);
    expectClose(r.area, Math.PI * 10 * 20, 1e-6);
    const top = read(ops, "inspect.face_kernel_info", { body: "Box", face: { step: made, role: "-x" } });
    expect(top).toMatchObject({ kind: "plane", loops: 1, edges: 4, vertices: 4, seam_edges: 0, made_by: { id: made }, body_built_by: { id: cut } });
  });

  it("gives a free surface's net", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XY" });
    run(ops, "sketch.spline.fit_point", { points: [[0, 0], [10, 8], [20, 0], [30, 5]] });
    run(ops, "sketch.line", { points: [[30, 5], [30, -10], [0, -10], [0, 0]] });
    run(ops, "sketch.finish", {});
    const name = run(ops, "solid.extrude", { distance: 5, name: "Wavy" }).feature!;
    expect(name).toBeTruthy();
    const index = read(ops, "model.faces", { body: "Wavy" }).faces.find((f: any) => f.surface_type !== "plane").index;
    const r = read(ops, "inspect.face_kernel_info", { body: "Wavy", face: index });
    if (r.nurbs_form) expect(Math.max(...r.net.degree)).toBeGreaterThanOrEqual(3);
    else expect(["extrusion", "bezier", "spline"]).toContain(r.kind);
  });

  it("refuses an index past the last face", () => {
    const ops = fresh();
    box(ops, [20, 20, 20]);
    expect(no(ops, "inspect.face_kernel_info", { body: "Box", face: 6 })).toContain("6 faces");
    expect(no(ops, "inspect.face_kernel_info", { body: "Box", face: -1 })).toContain("6 faces");
  });
});

describe("inspect.continuity", () => {
  it("finds every edge of a box sharp", () => {
    const ops = fresh();
    box(ops, [20, 20, 20]);
    const r = read(ops, "inspect.continuity");
    expect(r.summary).toEqual({ edges: 12, smooth: 0, curvature_jump: 0, sharp: 12, gap: 0, skipped: 0, orders: { g0: 12, g1: 0, g2: 0, g3: 0, g4: 0 }, worst: "sharp" });
    for (const e of r.bodies[0].edges) {
      expect(e).toMatchObject({ verdict: "sharp", order: "g0", samples: 33 });
      expectClose(e.length_mm, 20, 1e-9);
      expectClose(e.normal_angle_deg.value, 90, 1e-6);
      expect(e.gap_mm.value).toBeLessThan(1e-6);
    }
  });

  it("gives a round's seams as tangent with the jump of the bend", () => {
    const ops = fresh(), step = box(ops, [20, 20, 20]);
    run(ops, "solid.fillet", { edges: [{ step, role: "+x|+y" }], radius: 4 });
    const r = read(ops, "inspect.continuity", { body: "Box", samples: 9 }), seams = r.bodies[0].edges.filter((e: any) => e.verdict === "curvature_jump");
    expect(r.summary).toMatchObject({ edges: 15, curvature_jump: 2, sharp: 13, worst: "sharp" });
    expect(seams).toHaveLength(2);
    for (const s of seams) {
      expect(s.order).toBe("g1");
      expectClose(s.curvature_jump_per_mm.value, 0.25, 1e-6);
      expect(s.normal_angle_deg.value).toBeLessThan(1e-4);
      expect(s.curvature_change_jump_per_mm2.value).toBeLessThan(1e-4);
    }
    // A wider tolerance takes the jump, and only the edges asked for are measured.
    const wide = read(ops, "inspect.continuity", { edges: seams.map((s: any) => ({ body: "Box", index: s.index })), curvature_tolerance_per_mm: 0.3 });
    expect(wide.summary).toMatchObject({ edges: 2, smooth: 2, worst: "smooth" });
    expect(read(ops, "inspect.continuity", { edges: [{ step, role: "-x|-y" }] }).summary).toMatchObject({ edges: 1, sharp: 1 });
  });

  it("leaves a whole cylinder's own seam out and refuses what it cannot take", () => {
    const ops = fresh();
    expect(read(ops, "inspect.continuity").summary).toMatchObject({ edges: 0, worst: null });
    run(ops, "solid.cylinder", { diameter: 10, height: 10, name: "Post" });
    expect(read(ops, "inspect.continuity").summary).toMatchObject({ edges: 2, sharp: 2, skipped: 1 });
    no(ops, "inspect.continuity", { samples: 2 });
    no(ops, "inspect.continuity", { samples: 5.5 });
    no(ops, "inspect.continuity", { gap_tolerance_mm: -1 });
    no(ops, "inspect.continuity", { edges: [{ body: "Post", index: 9 }] });
  });
});

describe("inspect.minimum_radius", () => {
  it("finds the smallest bore of a plate, and a round's radius", () => {
    const ops = fresh(), step = box(ops, [60, 40, 10]);
    run(ops, "solid.hole", { position: [10, 10, 10], diameter: 3, targets: ["Box"] });
    run(ops, "solid.hole", { position: [40, 20, 10], diameter: 16, targets: ["Box"] });
    const all = read(ops, "inspect.minimum_radius");
    expectClose(all.min_radius, 1.5, 1e-9);
    expectClose(Math.hypot(all.at[0] - 10, all.at[1] - 10), 1.5, 1e-6);
    expect(all.items.filter((x: any) => x.min_radius === null)).toHaveLength(6);
    run(ops, "solid.fillet", { edges: [{ step, role: "+x|+y" }], radius: 1 });
    expectClose(read(ops, "inspect.minimum_radius", { body: "Box" }).min_radius, 1, 1e-9);
    const flat = read(ops, "inspect.minimum_radius", { faces: [{ step, role: "-x" }] });
    expect(flat).toMatchObject({ min_radius: null, at: null, items: [{ item: "face", body: "Box", ref: { role: expect.stringMatching(/:-x$/) }, min_radius: null }], unmeasured: 0 });
  });

  it("gives a closed spline's radius alike on the curve, its edge and its face", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XY", name: "Ring" });
    const c = run(ops, "sketch.spline.fit_point", { points: [[60, 0], [70, 8], [80, 0], [70, -8]], periodic: true }).created!.curves[0]!;
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { distance: 20, name: "Cam" });
    const curve = read(ops, "inspect.minimum_radius", { sketch: "Ring", curves: [c] }), faces = read(ops, "inspect.minimum_radius", { body: "Cam" });
    expectClose(faces.min_radius, curve.min_radius, 1e-3);
    expectClose(curve.min_radius, 4.8, 0.05);
    const rim = read(ops, "model.edges", { body: "Cam" }).edges.filter((e: any) => e.curve_type !== "line").map((e: any) => ({ body: "Cam", index: e.index }));
    expectClose(read(ops, "inspect.minimum_radius", { edges: rim }).min_radius, curve.min_radius, 1e-3);
  });

  it("gives how curves in space join: a tangent line and a square one at an arc's ends", () => {
    const ops = fresh(), s = 10 * Math.SQRT1_2;
    run(ops, "sketch.create3d", { name: "Path" });
    const curve = (command: string, params: Record<string, unknown>) => run(ops, command, params).created!.wires![0]!;
    const arc = curve("sketch.arc3d", { start: [10, 0, 0], through: [s, s, 0], end: [0, 10, 0] });
    const on = curve("sketch.line3d", { points: [[10, 0, 0], [10, -20, 0]] }), up = curve("sketch.line3d", { points: [[0, 10, 0], [0, 10, 15]] });
    const r = read(ops, "inspect.minimum_radius", { curves: [arc, on, up] });
    expectClose(r.min_radius, 10, 1e-9);
    expect(r.items.map((x: any) => x.min_radius === null)).toEqual([false, true, true]);
    expect(r.joins.map((j: any) => j.items)).toEqual([[0, 1], [0, 2]]);
    expectClose(r.joins[0].angle_deg, 0, 1e-6);
    expectClose(r.joins[0].curvature_jump_per_mm, 0.1, 1e-9);
    expectClose(r.joins[1].angle_deg, 90, 1e-6);
  });

  it("refuses what it cannot find", () => {
    const ops = fresh();
    box(ops, [20, 20, 20]);
    no(ops, "inspect.minimum_radius", { sketch: "S" });
    no(ops, "inspect.minimum_radius", { curves: ["l1"] }, "UnresolvedReference");
    no(ops, "inspect.minimum_radius", { body: "Nope" }, "UnresolvedReference");
    run(ops, "sketch.create", { plane: "XY" });
    expect(no(ops, "inspect.minimum_radius", { curves: ["l1"] })).toContain("curve");
  });
});

describe("inspect.thickness", () => {
  it("measures a plate's sides by ray and by ball", () => {
    const ops = fresh();
    box(ops, [40, 20, 4]);
    const ray = read(ops, "inspect.thickness", { places: 4, min: 5, max: 30 }), b = ray.bodies[0];
    expect(ray).toMatchObject({ complete: true, incomplete: [], method: "ray" });
    expect(b.measured).toBe(600);
    expect([b.below_min, b.above_max]).toEqual([200, 200]);
    expectClose(b.thinnest.thickness, 4, 1e-9);
    expectClose(b.thickest.thickness, 40, 1e-9);
    expect(b.thin_places.map((x: any) => [x.ref.role, x.points]).sort()).toEqual([["+z", 100], ["-z", 100]]);
    const ball = read(ops, "inspect.thickness", { method: "ball" });
    expectClose(ball.thickest.thickness, 4, 1e-5);
    expect(ball.thinnest.thickness).toBeLessThan(4);
    // The edges of a plate always thin to nothing for a ball; a margin of half its height leaves that out.
    const inner = read(ops, "inspect.thickness", { method: "ball", edge_margin: 2 });
    expectClose(inner.thinnest.thickness, 4, 1e-5);
    expect(inner.bodies[0].near_edge).toBeGreaterThan(0);
  });

  it("finds the wall between a bore and the end of a block", () => {
    const ops = fresh();
    box(ops, [40, 20, 10]);
    run(ops, "solid.hole", { position: [8, 10, 10], diameter: 6, targets: ["Box"] });
    const r = read(ops, "inspect.thickness", { samples: 24 });
    expect(r.thinnest.thickness).toBeGreaterThanOrEqual(5);
    expect(r.thinnest.thickness).toBeLessThan(5.1);
    expect(r.bodies[0].below_min).toBe(0);
    expect(read(ops, "inspect.thickness", { min: 5.2, samples: 24 }).bodies[0].below_min).toBeGreaterThan(0);
  });

  it("gives a ball's width everywhere, a tube's wall and a web left between two bores", () => {
    const ops = fresh();
    run(ops, "solid.sphere", { diameter: 20, name: "Ball" });
    for (const method of ["ray", "ball"]) {
      const r = read(ops, "inspect.thickness", { method, bodies: ["Ball"] });
      expectClose(r.thinnest.thickness, 20, 1e-4);
      expectClose(r.thickest.thickness, 20, 1e-4);
    }
    run(ops, "solid.cylinder", { diameter: 20, height: 10, base: [100, 0, 0], name: "Slug" });
    run(ops, "solid.cylinder", { diameter: 6, height: 9.9, base: [96, 0, 0], operation: "cut", targets: ["Slug"] });
    run(ops, "solid.cylinder", { diameter: 6, height: 9.5, base: [104, 0, 0], operation: "cut", targets: ["Slug"] });
    const { bodies: [slug] } = read(ops, "inspect.thickness", { bodies: ["Slug"], places: 8 });
    const ends = slug.thin_places.map((x: any) => x.thickness);
    expectClose(ends[0], 0.1, 1e-9);
    expect(ends.some((t: number) => Math.abs(t - 0.5) < 1e-9)).toBe(true);
    expect(slug.thin_places.reduce((n: number, x: any) => n + x.points, 0)).toBe(slug.below_min);
    expect(ends).toEqual([...ends].sort((a: number, b: number) => a - b));
  });

  it("says what it left out: an open surface, and places past the limit", () => {
    const ops = fresh();
    run(ops, "sketch.create", { plane: "XY" });
    const line = run(ops, "sketch.line", { points: [[0, 0], [10, 0]] }).created!.curves[0];
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { curves: [line], distance: 5, name: "Sheet" });
    const open = read(ops, "inspect.thickness");
    expect(open).toMatchObject({ complete: false, thinnest: null, bodies: [{ body: "Sheet", measured: 0, skipped: expect.stringContaining("open"), below_min: null }] });
    box(ops, [40, 20, 4]);
    const many = read(ops, "inspect.thickness", { bodies: ["Box"], samples: 64 });
    expect(many).toMatchObject({ complete: false, bodies: [{ measured: 20_000, unmeasured: 6 * 64 * 64 - 20_000 }] });
    expectClose(many.thinnest.thickness, 4, 1e-9);
    no(ops, "inspect.thickness", { min: 0 });
    no(ops, "inspect.thickness", { min: 2, max: 2 });
    no(ops, "inspect.thickness", { places: 300 });
    no(ops, "inspect.thickness", { bodies: ["Nope"] }, "UnresolvedReference");
  });
});
