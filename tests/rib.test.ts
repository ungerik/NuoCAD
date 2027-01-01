// solid.rib (upstream crates/engine/src/cmd/features_more.rs rib_like and crates/doc/src/eval_more.rs rib_tool at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6): thin walls along curves of a sketch, filled out to the part, called through
// DesignOps as an agent would. Oracle values are those of upstream's own tests (features_more_tests.rs).

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { RibParams } from "../src/ops/rib.js";
import { RibMaterial } from "../src/ops/ribOutline.js";
import { stlBinary } from "../src/ops/stl.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P2 = [number, number];
type P3 = [number, number, number];
interface Plane { origin: P3; x_dir: P3; y_dir: P3 }

const design = () => new DesignOps(kernel, solver);
const rib = (ops: DesignOps, params: Omit<RibParams, "curves"> & { curves?: string[] }) => ops.solid.rib({ curves: ["l1"], ...params }, meta(ops, "a rib"));
const block = (ops: DesignOps, length: number, width: number, height: number, corner: P3 = [0, 0, 0], name = "Base") => must(ops.solid.box({ length, width, height, corner, name }, meta(ops, "a block")));
const bodies = (ops: DesignOps) => must(ops.inspect.measure({})).bodies;
const volume = (ops: DesignOps) => bodies(ops).reduce((v, b) => v + b.measures.volume_mm3!, 0);
const faces = (r: OpResult) => r.faces!.map((f) => f.role);

/** A finished sketch on `plane` of what `draw` draws, its id. */
function sketch(ops: DesignOps, plane: Plane, draw: () => void, name?: string): string {
  const s = must(ops.sketch.create({ plane, ...(name ? { name } : {}) }, meta(ops, "a plane")));
  draw();
  must(ops.sketch.finish({}, meta(ops, "done")));
  return s.feature;
}
const line = (ops: DesignOps, a: P2, b: P2, id?: string) => must(ops.sketch.line({ points: [a, b], ...(id ? { ids: [id] } : {}) }, meta(ops, "a line")));
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command)));
const xz = (y: number, z = 0): Plane => ({ origin: [0, y, z], x_dir: [1, 0, 0], y_dir: [0, 0, 1] });
const xy = (z: number, y = 0): Plane => ({ origin: [0, y, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });

/** Whether a point is in, on or outside the design's one body. */
const where = (ops: DesignOps, p: P3) => kernel.take({ op: "where", body: ops.displayBodies()[0]!.body, points: [p] })[0]!;

/** Upstream's L bracket (7500 mm³): a plate 40 × 20 × 5 and a wall 5 × 20 × 40 on it, with a line from the wall to the
 *  plate on the plane halfway across. */
function bracket(a: P2 = [5, 25], b: P2 = [25, 5]): DesignOps {
  const ops = design();
  block(ops, 40, 20, 5);
  must(ops.solid.box({ length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
  sketch(ops, xz(10), () => line(ops, a, b));
  return ops;
}

describe("solid.rib in the sketch's plane", () => {
  it("fills the corner of a bracket out to its faces, and joins it", () => {
    const ops = bracket();
    expect(volume(ops)).toBeCloseTo(7500, 6);
    const r = must(rib(ops, { thickness: 4 }));
    // The corner under the line is 200 mm², 4 thick.
    expect(volume(ops)).toBeCloseTo(8300, 6);
    expect(bodies(ops)).toHaveLength(1);
    expect(r.warnings).toEqual([]);
    const step = r.feature;
    expect(faces(r).filter((f) => f.includes(step)).map((f) => f.split(`${step}:`)[1]).sort()).toEqual(["bottom", "side:l1", "top"]);
  });

  it("is as thick as asked, by an expression too, and stops at a depth", () => {
    const thin = bracket();
    must(rib(thin, { thickness: "1 + 1" }));
    expect(volume(thin)).toBeCloseTo(7900, 6);
    const short = bracket();
    must(rib(short, { thickness: 4, depth: 2 }));
    expect(volume(short)).toBeGreaterThan(7600);
    expect(volume(short)).toBeLessThan(8300);
  });

  it("takes a blank depth as none in an edit, as the call does", () => {
    const ops = bracket();
    const { feature } = must(rib(ops, { thickness: 4, depth: " " }));
    expect(volume(ops)).toBeCloseTo(8300, 6);
    must(ops.amend(feature, { depth: 2 }, meta(ops, "2 deep")));
    expect(volume(ops)).toBeLessThan(8200);
    must(ops.amend(feature, { depth: "" }, meta(ops, "to the next face again")));
    expect(volume(ops)).toBeCloseTo(8300, 6);
    expect(ops.foldedSteps().find((s) => s.stepId === feature)!.params).not.toHaveProperty("depth");
  });

  it("fills under curves that turn back, and refuses an outline that would cross itself", () => {
    const at = (draw: (ops: DesignOps) => void, curves: string[], more: Record<string, unknown> = {}) => {
      const ops = design();
      block(ops, 40, 40, 5);
      sketch(ops, xz(20, 12), () => draw(ops));
      const r = ops.execute("solid.rib", { curves, thickness: 2, ...more }, meta(ops, "a rib"));
      return r.ok ? volume(ops) - 8000 : r.error.what;
    };
    const z = (ops: DesignOps) => run(ops, "sketch.line", { points: [[10, 12], [30, 10], [14, 6], [34, 3]] });
    // An arc of more than half a turn: its segment above the chord, 12 wide, and the 12 × 7 below it.
    const arc = (ops: DesignOps) => run(ops, "sketch.arc.three_point", { start: [14, 0], end: [26, 0], through: [20, 14] });
    const r = 58 / 7, turn = 2 * Math.PI - 2 * Math.asin(6 / r);
    expect(at(arc, ["a1"])).toBeCloseTo(2 * ((r * r * (turn - Math.sin(turn))) / 2 + 12 * 7), 5);
    expect(at(z, ["l1", "l2", "l3"])).toBeGreaterThan(700);
    // 3 mm deep the far side crosses the curves: the kernel took such an outline, and counted what it covers twice.
    for (const whole_curves of [true, false]) {
      expect(at(arc, ["a1"], { depth: 3, whole_curves })).toContain("would cross itself");
      expect(at(z, ["l1", "l2", "l3"], { depth: 3, whole_curves })).toContain("would cross itself");
    }
  });

  it("refuses curves that face no body, and leaves nothing behind", () => {
    const ops = bracket([5, 125], [25, 125]);
    const steps = ops.entries().length;
    const e = refused(rib(ops, { thickness: 4, flip: true }), "BadParams");
    expect(e.what).toContain("the rib curves do not face a body (give a depth)");
    expect(ops.entries()).toHaveLength(steps);
  });

  it("refuses a body of its own that the part swallows whole, and params that say nothing buildable", () => {
    const ops = design();
    block(ops, 40, 20, 10, [0, 0, 0], "Block");
    // 3 mm deep from the middle of the block's height: cut back to the block's faces nothing is left of it.
    sketch(ops, xy(5), () => line(ops, [5, 10], [35, 10]));
    const steps = ops.entries().length;
    const buried = { thickness: 2, direction: "normal", depth: 3, operation: "new" } as const;
    expect(refused(rib(ops, buried), "BadParams").what).toContain("the wall along `l1` lies entirely inside the part after trimming to Block");
    for (const [wrong, why] of [
      [{ curves: ["l1", "l1"] }, "each curve once"],
      [{ curves: [] }, "/curves"],
      [{ thickness: 0 }, "the rib thickness must be positive"],
      [{ depth: 0 }, "the rib depth must be positive"],
      [{ body_name: "Fin" }, "give the new body's name as name"],
    ] as const) expect(refused(ops.execute("solid.rib", { curves: ["l1"], ...buried, ...wrong }, meta(ops, "a wrong rib")), "BadParams").what).toContain(why);
    expect(ops.entries()).toHaveLength(steps);
  });

  it("stands on a mesh body, and passes through an open surface", () => {
    const scanned = design();
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? 40 : 0, i & 2 ? 40 : 0, i & 4 ? 5 : 0]);
    const sides = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
    const { asset } = must(scanned.addAsset(stlBinary([{ positions: Float64Array.from(corners), indices: Uint32Array.from(sides) } as never], "Scan").bytes));
    run(scanned, "file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 });
    sketch(scanned, xz(20, 15), () => line(scanned, [10, 0], [30, 0]));
    must(rib(scanned, { thickness: 2, name: "Fin" }));
    // There is no solid to join: a body of its own, from the line a little way into the 5 mm high mesh.
    const { min, max } = bodies(scanned).find((b) => b.name === "Fin")!.measures.bbox;
    expectClose([min[0], min[1], ...max], [10, 19, 30, 21, 15]);
    expect(min[2]).toBeGreaterThan(0);
    expect(min[2]).toBeLessThan(5);

    // A square tube of surfaces, open at both ends, lies between the line and the block.
    const ops = design();
    block(ops, 40, 40, 5);
    const outline = sketch(ops, xz(0, 8), () => run(ops, "sketch.line", { points: [[5, 0], [35, 0], [35, 4], [5, 4]], closed: true }));
    run(ops, "surface.extrude", { sketch: outline, curves: ["l1", "l2", "l3", "l4"], distance: 40, direction: "negative", name: "Tube" });
    expectClose(bodies(ops).find((b) => b.name === "Tube")!.measures.bbox.max, [35, 40, 12]);
    sketch(ops, xz(20, 15), () => line(ops, [10, 0], [30, 0]));
    must(rib(ops, { thickness: 2 }));
    expect(bodies(ops).find((b) => b.name === "Base")!.measures.volume_mm3).toBeCloseTo(8000 + 20 * 2 * 10, 5);
  });

  // The plates along the normal are upstream's normal_wall_between_plates.
  it("goes to the other body with flip", () => {
    const volumes = (flip: boolean, normal: boolean) => {
      const ops = design();
      block(ops, 100, 40, 5, [-50, -20, -15], "Low");
      block(ops, 100, 40, 5, [-50, -20, normal ? 10 : 20], "High");
      sketch(ops, normal ? xy(0) : xz(0), () => line(ops, [10, 0], [30, 0]));
      must(rib(ops, { thickness: 2, flip, ...(normal ? { direction: "normal" as const } : {}) }));
      return bodies(ops).map((b) => b.measures.volume_mm3!);
    };
    // Along the normal both plates are 10 away, and the wall goes with it; in the plane it goes to the nearer one, 10
    // below the line, and flipped to the one 20 above.
    expectClose(volumes(false, true), [20000, 20400]);
    expectClose(volumes(true, true), [20400, 20000]);
    expectClose(volumes(false, false), [20400, 20000]);
    expectClose(volumes(true, false), [20000, 20800]);
  });

  it("leans its sides by a draft angle, thinner along the pull", () => {
    // 20 mm long, 10 high, 2 thick at the line: each side leans 2° over the 10 mm down to the block.
    const at = (draft: unknown, more: Record<string, unknown> = {}) => {
      const ops = design();
      block(ops, 40, 40, 5);
      sketch(ops, xz(20, 15), () => line(ops, [10, 0], [30, 0]));
      const steps = ops.entries().length;
      const r = ops.execute("solid.rib", { curves: ["l1"], thickness: 2, draft, ...more }, meta(ops, "a drafted rib"));
      return { volume: volume(ops), r, landed: ops.entries().length > steps };
    };
    const lean = (deg: number) => 8000 + 200 * (2 + 10 * Math.tan((deg * Math.PI) / 180));
    expect(at(2).volume).toBeCloseTo(lean(2), 5);
    expect(at("2 deg").volume).toBeCloseTo(lean(2), 5);
    expect(at(0).volume).toBeCloseTo(8400, 6);
    expect(at(-2).volume).toBeCloseTo(8330.158461, 5);
    // The same pull said out loud, one that leans along the wall, and one along it, which draws nothing in.
    expect(at(2, { pull: "Z" }).volume).toBeCloseTo(lean(2), 5);
    expect(at(2, { pull: [0.1, 0, 1] }).volume).toBeCloseTo(8469.494929, 5);
    expect(at(2, { pull: "X" }).volume).toBeCloseTo(8400, 5);
    for (const [draft, more] of [["2 mm", {}], [true, {}], [95, {}], [2, { pull: [0, 0, 0] }], [2, { pull: "Y" }], [undefined, { pull: "Z" }], [-12, {}]] as const) {
      const { r, landed } = at(draft, more);
      expect(r.ok, JSON.stringify([draft, more])).toBe(false);
      expect(landed).toBe(false);
    }
  });

  it("follows a spline and an arc with one face each, and with a draft too", () => {
    const at = (draw: (ops: DesignOps) => void, curve: string, more: Omit<RibParams, "curves" | "thickness"> = {}) => {
      const ops = design();
      block(ops, 40, 40, 5);
      sketch(ops, xz(20, 15), () => draw(ops));
      const r = must(rib(ops, { curves: [curve], thickness: 2, ...more }));
      return { volume: volume(ops), faces: r.faces!.length, along: faces(r).filter((f) => f.endsWith(`side:${curve}`)).length };
    };
    const spline = (ops: DesignOps) => run(ops, "sketch.spline.fit_point", { points: [[10, 0], [17, 2], [23, -1], [30, 0]] });
    expect(at(spline, "s1")).toEqual({ volume: expect.closeTo(8414.285271, 5), faces: 11, along: 1 });
    expect(at(spline, "s1", { draft: 2 })).toEqual({ volume: expect.closeTo(8483.061408, 5), faces: 11, along: 1 });
    expect(at(spline, "s1", { draft: 2, pull: "X" }).volume).toBeCloseTo(8421.269712, 5);
    // Along samples: chords in many faces, with a draft too.
    const sampled = at(spline, "s1", { whole_curves: false });
    expect(sampled.faces).toBeGreaterThan(31);
    expect(sampled.volume / 8414.285271).toBeCloseTo(1, 4);
    expect(at(spline, "s1", { whole_curves: false, draft: 2 }).volume).toBeCloseTo(8483.058867, 4);
    // Clear of the block both long sides follow the spline: the strip between it and itself 2 mm down.
    const floating = at(spline, "s1", { depth: 2 });
    expect(floating).toMatchObject({ volume: expect.closeTo(8000 + 2 * 20 * 2, 5), faces: 12 });
    const arc = (ops: DesignOps) => run(ops, "sketch.arc.three_point", { start: [10, 0], end: [30, 0], through: [20, 4] });
    expect(at(arc, "a1", { draft: 2 })).toEqual({ volume: expect.closeTo(8573.622015, 5), faces: 11, along: 1 });
  });

  it("runs open ends on to a curved wall with extend", () => {
    const at = (extend: boolean) => {
      const ops = design();
      block(ops, 60, 20, 5);
      must(ops.solid.box({ length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
      must(ops.solid.cylinder({ radius: 6, height: 40, base: [0, 10, 35], axis: "X", operation: "join" }, meta(ops, "a bar over it")));
      sketch(ops, xz(10), () => line(ops, [20, 5], [20, 25]));
      const before = volume(ops);
      must(rib(ops, { thickness: 4, extend }));
      expect(bodies(ops)).toHaveLength(1);
      return volume(ops) - before;
    };
    // Up to the line's end: 15 from the line to the wall, 20 high, 4 thick; and on to the bar, 29 up at the wall's middle
    // and 29.34 at its sides.
    expect(at(false)).toBeCloseTo(1200, 5);
    expect(at(true)).toBeGreaterThan(1200 + 15 * 4 * 4 * 0.98);
    expect(at(true)).toBeLessThan(1200 + 15 * 4 * 10);
  });

  it("closes the corner where a run-on end meets a wall, whatever the thickness", () => {
    // Upstream leaves a gap 3e-5 mm wide there at 3 mm (17 faces).
    for (const thickness of [2, 2.5, 3, 6]) {
      const ops = design();
      block(ops, 60, 40, 4);
      for (const x of [0, 56]) run(ops, "solid.box", { length: 4, width: 40, height: 30, corner: [x, 0, 0], operation: "join", targets: ["Base"] });
      sketch(ops, xz(10), () => line(ops, [10, 15], [50, 15]));
      const before = volume(ops);
      must(rib(ops, { thickness, extend: true }));
      expectClose(volume(ops) - before, 52 * 11 * thickness, 1e-6);
      expect(kernel.take({ op: "topology", body: ops.displayBodies()[0]!.body }).faces).toHaveLength(14);
    }
  });

  it("meets a tube across its whole thickness and leaves the bore clear", () => {
    const ops = design();
    block(ops, 80, 80, 5, [-40, -40, 0]);
    must(ops.solid.cylinder({ radius: 10, height: 40, base: [0, 0, 5], operation: "join" }, meta(ops, "a tube")));
    must(ops.solid.cylinder({ radius: 7, height: 40, base: [0, 0, 5], operation: "cut" }, meta(ops, "its bore")));
    sketch(ops, xz(0), () => line(ops, [25, 5], [25, 35]));
    must(rib(ops, { thickness: 12 }));
    expect(bodies(ops)).toHaveLength(1);
    for (const z of [8, 20, 32]) for (const y of [5.7, -5.7]) expect(where(ops, [8.25, y, z])).toBe("in");
    for (const p of [[6.5, 0, 20], [5, 4, 20], [0, 0, 20], [8.25, 6.5, 20]] as P3[]) expect(where(ops, p)).toBe("out");
  });

  it("stays inside a plate's corner, and a tray's walls", () => {
    for (const symmetric of [false, true]) {
      const ops = design();
      block(ops, 24, 18, 10);
      must(ops.solid.cylinder({ base: [12, 9, 10], radius: 4.7, height: 8, operation: "join" }, meta(ops, "a boss")));
      sketch(ops, xy(10), () => line(ops, [12, 9], [0, 0]));
      const before = volume(ops);
      must(rib(ops, { thickness: 2, symmetric }));
      expect(volume(ops) - before).toBeGreaterThan(symmetric ? 17 : 8);
      expect(bodies(ops)).toHaveLength(1);
      const { min } = bodies(ops)[0]!.measures.bbox;
      expectClose([min[0], min[1]], [0, 0]);
    }
    for (const [x, y] of [[3, 57], [57, 3], [10, 57], [3, 50], [10, 50]] as const) {
      const ops = design();
      block(ops, 60, 40, 20);
      must(ops.solid.box({ length: 54, width: 34, height: 17, corner: [3, 3, 3], operation: "cut" }, meta(ops, "hollow")));
      expect(volume(ops)).toBeCloseTo(16788, 6);
      const [a, b] = [Math.min(x, y), Math.max(x, y)];
      sketch(ops, xz(20, 12), () => line(ops, x < y ? [a, 0] : [b, 0], x < y ? [b, 0] : [a, 0]));
      must(rib(ops, { thickness: 4 }));
      expect(volume(ops), `${x} to ${y}`).toBeCloseTo(16788 + (b - a) * 4 * 9, 5);
    }
  });

  it("finds a thin floor under a long line", () => {
    for (const [long, t] of [[40, 0.1], [90, 0.1], [200, 0.1], [400, 0.1], [400, 4]] as const) {
      for (const extend of [false, true]) {
        const ops = design();
        block(ops, long, 30, 12);
        must(ops.solid.box({ length: long, width: 26, height: 10, corner: [0, 2, 2], operation: "cut" }, meta(ops, "hollow")));
        const before = volume(ops);
        sketch(ops, { origin: [long / 2, 0, 8], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, () => line(ops, [5, 0], [25, 0]));
        must(rib(ops, { thickness: t, extend }));
        expect(volume(ops) - before, `${long} mm, ${t} thick, ${extend}`).toBeCloseTo((extend ? 26 : 20) * 6 * t, 5);
      }
    }
  });

  it("keeps the fitted wall as a body of its own with operation new", () => {
    const ops = design();
    block(ops, 40, 40, 5);
    sketch(ops, xz(20, 15), () => line(ops, [10, 0], [30, 0]));
    must(rib(ops, { thickness: 2, operation: "new", draft: 2, name: "Tapered" }));
    expect(bodies(ops).map((b) => b.name)).toEqual(["Base", "Tapered"]);
    expect(volume(ops)).toBeCloseTo(8000 + 200 * (2 + 10 * Math.tan(Math.PI / 90)), 5);
    expect(refused(ops.execute("solid.rib", { curves: ["l1"], thickness: 2, operation: "cut" }, meta(ops, "cut")), "BadParams").what).toContain("join or new");
  });

  it("grows both ways with symmetric", () => {
    const between = (symmetric: boolean, normal: boolean) => {
      const ops = design();
      block(ops, 40, 10, 20, [0, 0, 0], "Left");
      block(ops, 40, 10, 20, [0, 20, 0], "Right");
      if (normal) sketch(ops, xz(15), () => line(ops, [10, 10], [30, 10]));
      else sketch(ops, xy(10), () => line(ops, [10, 15], [30, 15]));
      must(rib(ops, { thickness: 4, symmetric, ...(normal ? { direction: "normal" as const } : {}) }));
      return bodies(ops);
    };
    for (const normal of [false, true]) {
      expect(between(false, normal)).toHaveLength(2);
      const one = between(true, normal);
      expect(one).toHaveLength(1);
      expect(one[0]!.measures.volume_mm3).toBeCloseTo(16800, 5);
    }
    // A side that faces nothing gets no wall: the same part as one-sided.
    for (const [t, want] of [[1, 8988.1], [3, 9684.3]] as const) {
      const built = [false, true].map((symmetric) => {
        const ops = design();
        must(ops.solid.box({ length: 40, width: 40, height: 3, corner: [0, -40, 0], name: "Base" }, meta(ops, "a plate")));
        must(ops.solid.box({ length: 3, width: 40, height: 35, corner: [0, -40, 0], operation: "join" }, meta(ops, "a wall")));
        sketch(ops, { origin: [0, -20, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, () => line(ops, [5, 25], [30, 5]));
        const r = must(rib(ops, { thickness: t, extend: true, symmetric }));
        return { volume: volume(ops), faces: r.faces!.length, edges: r.edges!.length };
      });
      expect(built[1]!.volume).toBeCloseTo(built[0]!.volume, 5);
      expect(built[1]!.faces).toBe(built[0]!.faces);
      // The triangle between them, 29.5 by 23.6 mm, as thick as the wall.
      expect(built[1]).toEqual({ volume: expect.closeTo(want, 5), faces: 11, edges: 27 });
    }
  });

  it("fills up to round walls of different heights", () => {
    const ops = design();
    block(ops, 180, 60, 8, [-50, -30, 0]);
    must(ops.solid.cylinder({ radius: 40, height: 60, base: [0, 0, 0], operation: "join" }, meta(ops, "a tall boss")));
    must(ops.solid.cylinder({ radius: 25, height: 26, base: [105, 0, 0], operation: "join" }, meta(ops, "a short boss")));
    const before = volume(ops);
    sketch(ops, xz(0), () => line(ops, [40, 60], [80, 26]));
    must(rib(ops, { thickness: 2 }));
    // 1400 mm² between the line, the bosses and the plate's top.
    expect(Math.abs(volume(ops) - before - 2800)).toBeLessThan(8);
    for (const y of [0.99, -0.99]) expect(where(ops, [80.01, y, 18])).toBe("in");
  });

  it("takes its curves in any order and direction", () => {
    const order = (draw: (ops: DesignOps) => void, curves: string[], more: Omit<RibParams, "curves" | "thickness"> = {}) => {
      const ops = design();
      const l = sketch(ops, xz(0), () => run(ops, "sketch.line", { points: [[0, 0], [40, 0], [40, -2], [2, -2], [2, -30], [0, -30]], closed: true }));
      must(ops.solid.extrude({ sketch: l, distance: 10, extent: "symmetric", name: "L" } as never, meta(ops, "a profile")));
      const before = volume(ops);
      sketch(ops, xz(0), () => draw(ops));
      must(rib(ops, { curves, thickness: 2, ...more }));
      return volume(ops) - before;
    };
    const two = (ops: DesignOps) => {
      line(ops, [2, -22], [12, -12]);
      line(ops, [12, -12], [22, -2]);
    };
    const back = (ops: DesignOps) => {
      line(ops, [22, -2], [12, -12]);
      line(ops, [2, -22], [12, -12]);
    };
    for (const draw of [two, back]) for (const curves of [["l1", "l2"], ["l2", "l1"]]) expect(order(draw, curves)).toBeCloseTo(400, 3);
    const three = (ops: DesignOps) => {
      line(ops, [2, -22], [8, -16]);
      line(ops, [16, -8], [8, -16]);
      line(ops, [16, -8], [22, -2]);
    };
    for (const curves of [["l1", "l2", "l3"], ["l3", "l1", "l2"], ["l2", "l3", "l1"]]) expect(order(three, curves)).toBeCloseTo(400, 3);
  });
});

describe("solid.rib along the sketch's normal", () => {
  /** A block 20 × 20 × 10 with a line 16 long on a plane 10 in front of it. */
  const facing = (): DesignOps => {
    const ops = design();
    block(ops, 20, 20, 10);
    sketch(ops, xz(-10), () => line(ops, [2, 5], [18, 5]));
    return ops;
  };

  /** A wall 10 mm above a 40 × 40 × 5 block, along what `draw` draws on the plane there: what it adds and its faces. */
  const above = (draw: (ops: DesignOps) => void, curves: string[], more: Omit<RibParams, "curves" | "thickness"> & { thickness?: number } = {}) => {
    const ops = design();
    block(ops, 40, 40, 5);
    sketch(ops, xy(15, 20), () => draw(ops));
    const r = must(rib(ops, { curves, thickness: 2, direction: "normal", ...more }));
    expect(bodies(ops)).toHaveLength(1);
    return { added: volume(ops) - 8000, faces: r.faces!.length };
  };
  const spline = (ops: DesignOps) => run(ops, "sketch.spline.fit_point", { points: [[10, 0], [17, 2], [23, -1], [30, 0]] });
  const lines = (points: P2[], closed = false) => (ops: DesignOps) => run(ops, "sketch.line", { points, closed });

  it("follows curves exactly, one face to a side", () => {
    expect(above(spline, ["s1"])).toEqual({ added: expect.closeTo(427.091121, 4), faces: 11 });
    expect(above(lines([[10, -10], [30, -10], [30, 10], [10, 10]], true), ["l1", "l2", "l3", "l4"])).toEqual({ added: expect.closeTo(1600, 5), faces: 16 });
    expect(above(lines([[10, -10], [30, -10], [30, 10]]), ["l1", "l2"])).toEqual({ added: expect.closeTo(800, 5), faces: 13 });
    expect(above((ops) => run(ops, "sketch.circle.center", { center: [20, 0], radius: 10 }), ["c1"])).toEqual({ added: expect.closeTo(1256.637061, 5), faces: 10 });
    // An ellipse of 10 by 5 mm half axes: its length, 48.44224 mm, times 2 mm times 10 mm.
    expect(above((ops) => run(ops, "sketch.ellipse", { center: [20, 0], major: [30, 0], minor_radius: 5 }), ["e1"])).toEqual({ added: expect.closeTo(968.8448, 2), faces: 10 });
    // A line that meets the spline at a corner.
    expect(above((ops) => (line(ops, [5, 0], [10, 0]), spline(ops)), ["l1", "s1"])).toEqual({ added: expect.closeTo(527.091124, 4), faces: 13 });
  });

  it("unites a wall that crosses itself, and fills an arc tighter than it is thick", () => {
    expect(above(lines([[10, -10], [30, 10], [30, -10], [10, 10]]), ["l1", "l2", "l3"])).toEqual({ added: expect.closeTo(1491.37085, 4), faces: 20 });
    expect(above((ops) => run(ops, "sketch.arc.three_point", { start: [18, 0], end: [22, 0], through: [20, 2] }), ["a1"], { thickness: 6 })).toEqual({ added: expect.closeTo(392.699082, 5), faces: 9 });
  });

  it("covers what a wall thicker than its spline bends covers, once", () => {
    // A spline that doubles back within the wall's thickness, and one that bends sharply twice.
    for (const [points, thickness] of [[[[25.8, -5.3], [8.3, 5.6], [21.6, -2.4], [10.4, 8]], 6], [[[24.3, -4.5], [10.2, 9.5], [21.6, 1.2], [27.1, 3.9]], 4]] as [P2[], number][]) {
      const ops = design();
      sketch(ops, xy(0), () => run(ops, "sketch.spline.fit_point", { points }));
      must(rib(ops, { curves: ["s1"], thickness, direction: "normal", depth: 1 }));
      const body = ops.displayBodies()[0]!.body, solid = new RibMaterial([{ ...kernel.take({ op: "triangles", body, tolerance: 0.01 }), closed: true, where: null }]);
      let covered = 0;
      const step = 0.1;
      for (let x = step / 2; x < 40; x += step) for (let y = -15 + step / 2; y < 20; y += step) if (solid.inside([x, y, 0.5])) covered += step * step;
      expect(volume(ops) / covered).toBeCloseTo(1, 1.7);
    }
  });

  it("leans both sides of every curve with a draft", () => {
    expect(above((ops) => line(ops, [10, 0], [30, 0]), ["l1"], { draft: 2 }).added).toBeCloseTo(469.841539, 5);
    expect(above((ops) => line(ops, [10, 0], [30, 0]), ["l1"], { draft: 2, pull: [0.1, 0, 1] }).added).toBeCloseTo(441.696957, 5);
    expect(above(lines([[10, -10], [30, -10], [30, 10]]), ["l1", "l2"], { draft: 2 }).added).toBeCloseTo(939.683078, 5);
    expect(above(lines([[10, -10], [30, -10], [30, 10], [10, 10]], true), ["l1", "l2", "l3", "l4"], { draft: 2 }).added).toBeCloseTo(1879.366156, 5);
    expect(above((ops) => run(ops, "sketch.arc.three_point", { start: [10, 0], end: [30, 0], through: [20, 4] }), ["a1"], { draft: 2 }).added).toBeCloseTo(518.455335, 5);
    expect(above(spline, ["s1"], { draft: 2 })).toEqual({ added: expect.closeTo(501.661831, 2), faces: 11 });
    expect(above(spline, ["s1"], { draft: -2 }).added).toBeCloseTo(352.520411, 2);
    expect(above((ops) => (line(ops, [5, 0], [10, 0]), spline(ops)), ["l1", "s1"], { draft: 2 }).added).toBeCloseTo(619.122222, 2);
  });

  it("unites the legs of a narrow U that lean into each other", () => {
    // Legs 3 mm apart, 2 thick at the line and 2 + 20 tan 5° at the block, where they meet.
    const added = above(lines([[10, 0], [30, 0], [30, 3], [10, 3]]), ["l1", "l2", "l3"], { draft: 5 }).added;
    // At each height, the two legs and the piece between them, less what the legs share.
    const area = (half: number) => 2 * 2 * half * (20 + half) + Math.max(0, 3 - 2 * half) * 2 * half - Math.max(0, 2 * half - 3) * (20 + half);
    const n = 20000, tan = Math.tan(Math.PI / 36);
    let want = 0;
    for (let i = 0; i < n; i++) want += (area(1 + ((i + 0.5) * 10 * tan) / n) * 10) / n;
    expect(added).toBeCloseTo(want, 3);
  });

  it("refuses what it cannot draft, chains that do not join and curves that face nothing", () => {
    const why = (draw: (ops: DesignOps) => void, curves: string[], more: Record<string, unknown> = {}) => {
      const ops = design();
      block(ops, 40, 40, 5);
      sketch(ops, xy(15, 20), () => draw(ops));
      const steps = ops.entries().length;
      const r = ops.execute("solid.rib", { curves, thickness: 2, direction: "normal", ...more }, meta(ops, "a rib"));
      expect(ops.entries()).toHaveLength(steps);
      return refused(r, "BadParams").what;
    };
    expect(why(spline, ["s1"], { draft: 2, pull: [0.1, 0, 1] })).toContain("a drafted face is not an extrusion along the pull");
    expect(why(spline, ["s1"], { draft: 20 })).toContain("would fold");
    expect(why((ops) => line(ops, [10, 0], [30, 0]), ["l1"], { draft: -12 })).toContain("the draft is too steep for the wall");
    expect(why((ops) => (line(ops, [10, 0], [15, 0]), line(ops, [20, 0], [30, 0])), ["l1", "l2"])).toContain("the rib curves are not connected end to end");
    expect(why((ops) => line(ops, [60, 0], [80, 0]), ["l1"])).toContain("the rib curves do not face a body along the sketch normal (give a depth)");
    expect(why((ops) => line(ops, [10, 0], [30, 0]), ["l1"], { direction: "sideways" })).toContain("in_plane");
    const flat = why(lines([[10, 0], [30, 0], [30, 10], [10, 10]], true), ["l1", "l2", "l3", "l4"], { direction: "in_plane" });
    expect(flat).toContain("a closed or zero-length rib curve");
  });

  it("leans the many sides of a sampled curve evenly", () => {
    for (const draw of [(ops: DesignOps) => run(ops, "sketch.arc.three_point", { start: [5, -2], end: [35, -2], through: [20, 2] }), spline]) {
      const curve = draw === spline ? "s1" : "a1";
      const upright = above(draw, [curve], { whole_curves: false }).added, leaning = above(draw, [curve], { whole_curves: false, draft: 2 }).added;
      // The mean thickness over the 10 mm of wall is 2 + 10 tan 2°.
      expect(leaning / (upright * (1 + 5 * Math.tan(Math.PI / 90)))).toBeCloseTo(1, 6);
    }
  });

  it("stops in a thin plate, and drops what comes out past the part", () => {
    const ops = design();
    block(ops, 40, 40, 0.5);
    sketch(ops, xy(4.3, 20), () => line(ops, [4, 0], [36, 0]));
    must(rib(ops, { thickness: 2, direction: "normal" }));
    expect(volume(ops)).toBeCloseTo(800 + 32 * 2 * 3.8, 5);
  });

  it("makes a first body when there is none, with a depth", () => {
    const ops = design();
    sketch(ops, xy(0), () => line(ops, [0, 0], [20, 0]));
    must(rib(ops, { thickness: 2, direction: "normal", depth: 4 }));
    expect(bodies(ops).map((b) => [b.name, b.measures.volume_mm3])).toEqual([["Body1", expect.closeTo(160, 6)]]);
  });

  it("runs the line's wall to the body, or as deep as asked", () => {
    const ops = facing();
    const r = must(rib(ops, { thickness: 2, direction: "normal" }));
    // 16 long, 2 thick, 10 to the block.
    expect(volume(ops)).toBeCloseTo(4320, 6);
    expect(bodies(ops)).toHaveLength(1);
    expect(faces(r).filter((f) => f.includes(r.feature)).map((f) => f.split(`${r.feature}:`)[1]).sort()).toEqual(["side:l1 end edge", "side:l1 start edge", "side:l1:left", "side:l1:right", "top"]);
    const deep = facing();
    const apart = must(rib(deep, { thickness: 2, direction: "normal", depth: 4 }));
    expect(volume(deep)).toBeCloseTo(4128, 6);
    expect(apart.warnings?.join(" ")).toContain("the joined piece doesn't touch `Base`, so `Base` is now in 2 separate pieces");
    expect(apart.warnings?.join(" ")).not.toContain("New Body");
  });
});

describe("what follows a rib", () => {
  it("keeps a sketch on a wall's side when the rib's line moves, after a rename and a reopening too", () => {
    const ops = design();
    block(ops, 60, 40, 10);
    must(ops.solid.box({ length: 58, width: 38, height: 9, corner: [1, 1, 1], operation: "cut" }, meta(ops, "hollow")));
    let drew = "";
    const drawn = sketch(ops, xy(10), () => (drew = line(ops, [30, 1], [30, 39]).feature), "Divider line");
    const r = must(rib(ops, { sketch: "Divider line", thickness: 2, direction: "normal" }));
    const sides = r.faces!.filter((f) => /:side:l1:(left|right)$/.test(f.role));
    expect(sides).toHaveLength(2);
    const on = sides.map((f) => {
      const s = must(ops.sketch.create({ plane: { face: { step: r.feature, role: f.role } } }, meta(ops, "on a side"))).feature;
      run(ops, "sketch.circle.center", { center: [0, 0], radius: 1 });
      must(ops.sketch.finish({}, meta(ops, "done")));
      return s;
    });
    const at = (o: DesignOps) => on.map((s) => o.sketches().find((x) => x.stepId === s)!.frame.origin[0]).sort();
    expectClose(at(ops), [29, 31]);
    must(ops.amend(drawn, { name: "Moved line" }, meta(ops, "a new name")));
    must(ops.amend(drew, { points: [[35, 1], [35, 39]] }, meta(ops, "5 mm along")));
    expectClose(at(ops), [34, 36]);
    expectClose(at(reopened(ops)), [34, 36]);
  });

  it("follows later edits of its sketch and of the part's: a Break, a curve deleted, a base finished again", () => {
    const ops = design();
    const base = sketch(ops, xy(0), () => run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 40] }));
    must(ops.solid.extrude({ sketch: base, distance: 5, name: "Base" }, meta(ops, "a block")));
    const edge = sketch(ops, xy(15), () => {
      line(ops, [10, 20], [30, 20]);
      run(ops, "sketch.line", { points: [[20, 15], [20, 25]], construction: true });
    });
    const { feature } = must(rib(ops, { sketch: edge, thickness: 2, direction: "normal" }));
    const edit = (sketch: string, change: () => void) => {
      must(ops.sketch.edit({ sketch }, meta(ops, "open it again")));
      change();
      must(ops.sketch.finish({}, meta(ops, "done again")));
    };
    const curves = () => ops.foldedSteps().find((s) => s.stepId === feature)!.params["curves"] as string[];
    // 20 long, 10 high.
    expect(volume(ops)).toBeCloseTo(8400, 5);
    // The block now waits for a finish that comes after the rib, and the rib for the block.
    edit(base, () => run(ops, "sketch.line", { points: [[5, 5], [10, 5]], construction: true }));
    expect(volume(ops)).toBeCloseTo(8400, 5);

    // Both halves of the broken line carry the wall. Edit Rib's OK sends them back as shown, which keeps following the
    // Break: once that is taken back the one line carries the whole wall again.
    edit(edge, () => run(ops, "sketch.break", { curve: "l1", at: [15, 20] }));
    expect(volume(ops)).toBeCloseTo(8400, 5);
    const halves = curves();
    expect(halves).toHaveLength(2);
    must(ops.amend(feature, { curves: halves, thickness: 3 }, meta(ops, "OK with the curves shown")));
    expect(volume(ops)).toBeCloseTo(8600, 5);
    const cut = ops.getState().steps.find((s) => s.command === "sketch.break")!.stepId;
    must(ops.retract(cut, meta(ops, "take the Break back")));
    expect(curves()).toEqual(["l1"]);
    expect(volume(ops)).toBeCloseTo(8600, 5);
    must(ops.undo(meta(ops, "the Break again")));
    // An edit that names one half leaves the other out.
    must(ops.amend(feature, { curves: ["l1"] }, meta(ops, "only the first half")));
    expect(volume(ops)).toBeCloseTo(8300, 5);

    // Its curve gone, the rib says so and the block stands; an edit takes a curve the sketch has, and no other.
    edit(edge, () => must(ops.sketch.delete({ entities: ["l1"] }, meta(ops, "the first half goes"))));
    expect(ops.getState().steps.find((s) => s.stepId === feature)).toMatchObject({ status: "failed", error: "curve l1 is not in the sketch any more" });
    expect(volume(ops)).toBeCloseTo(8000, 5);
    expect(refused(ops.amend(feature, { curves: ["l9"] }, meta(ops, "no such curve")), "BadParams").what).toContain("a curve of sketch");
    must(ops.amend(feature, { curves: halves.slice(1) }, meta(ops, "the half that is left")));
    expect(volume(ops)).toBeCloseTo(8300, 5);
  });
});

describe("solid.rib across components", () => {
  /** The bracket as a component of its own, placed 100 mm along x; the root active again. */
  function placed(): DesignOps {
    const ops = design();
    run(ops, "component.create", { name: "Arm" });
    block(ops, 40, 20, 5);
    must(ops.solid.box({ length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
    run(ops, "occurrence.move", { occurrence: "Arm:1", translate: [100, 0, 0], move_grounded: true });
    run(ops, "component.activate", { component: "root" });
    return ops;
  }

  it("meets another component's body where it stands, and joins the active component's bodies only", () => {
    const ops = placed();
    sketch(ops, xz(10), () => line(ops, [105, 25], [125, 5]));
    // Nothing to join in the root: a body of its own, which runs a little into the bracket (upstream: Body1).
    must(rib(ops, { thickness: 4 }));
    const own = () => bodies(ops).find((b) => b.name !== "Base")!.measures;
    expect(bodies(ops)).toHaveLength(2);
    expect(own().volume_mm3).toBeCloseTo(1019.7764565992869, 6);
    expectClose(own().bbox.min, [103.61379310344827, 8, 3.6137931034482738], 1e-6);
    // The bracket moves 2 mm: the rib is fitted to it again.
    run(ops, "occurrence.move", { occurrence: "Arm:1", translate: [2, 0, 0], move_grounded: true });
    expect(own().volume_mm3).toBeCloseTo(868.6991676575508, 6);
    expect(bodies(reopened(ops)).map((b) => b.measures.volume_mm3)).toEqual(bodies(ops).map((b) => b.measures.volume_mm3));
  });

  it("joins inside a placed component as it does in the root", () => {
    const ops = placed();
    run(ops, "component.activate", { component: "Arm" });
    sketch(ops, xz(10), () => line(ops, [5, 25], [25, 5]));
    must(rib(ops, { thickness: 4 }));
    expect(bodies(ops)).toHaveLength(1);
    expect(volume(ops)).toBeCloseTo(8300, 6);
  });

  it("stands in its own component when it is a body of its own", () => {
    const ops = placed();
    sketch(ops, xz(10), () => line(ops, [105, 25], [125, 5]));
    must(rib(ops, { thickness: 4, operation: "new", name: "Brace" }));
    const brace = bodies(ops).find((b) => b.name === "Brace")!;
    expect(brace.measures.volume_mm3).toBeCloseTo(800, 6);
    expectClose(brace.measures.bbox.min, [105, 8, 5], 1e-4);
    expectClose(brace.measures.bbox.max, [125, 12, 25], 1e-4);
  });
});

describe("the names of a rib's ends", () => {
  /** Lines from (20, 10): l1 to (40, 10), and l2 square to it, 10 mm over a plate; or in the sketch's plane, on
   *  the other way. A rib along l1 alone. */
  function corner(direction: "normal" | "in_plane") {
    const ops = design(), normal = direction === "normal";
    block(ops, 60, 40, 5);
    const s = sketch(ops, normal ? xy(15) : xz(20), () => {
      line(ops, [20, 10], [40, 10]);
      line(ops, [20, 10], normal ? [20, 30] : [10, 10]);
    });
    const made = must(rib(ops, { sketch: s, thickness: 2, direction }));
    /** Where an end's face is: the middle of it, along the sketch's own axes. */
    const end = (name: string) => {
      const f = ops.getState().steps.find((x) => x.stepId === made.feature)!.topology!.faces.filter((x) => x.role.endsWith(`:side:${name} edge`));
      expect(f.length).toBeLessThan(2);
      return f[0] && [f[0].center[0], normal ? f[0].center[1] : 0].map((x) => Math.round(x * 1e6) / 1e6 + 0);
    };
    return { ops, feature: made.feature, end, y: normal ? 10 : 0, normal };
  }

  it.each(["normal", "in_plane"] as const)("follow the curve each lies on, whatever is added to the chain (%s)", (direction) => {
    const { ops, feature, end, y, normal } = corner(direction);
    expect([end("l1 start"), end("l1 end")]).toEqual([[20, y], [40, y]]);
    // A round at the end that stays.
    const role = ops.getState().steps.find((x) => x.stepId === feature)!.topology!.edges.map((e) => e.role).find((r) => r.includes(normal ? "side:l1:left" : "top") && r.includes("side:l1 end edge"))!;
    const round = must(ops.solid.fillet({ edges: [{ step: feature, role }], radius: 0.5 }, meta(ops, "a round"))).feature;
    for (const curves of [["l1", "l2"], ["l2", "l1"]]) {
      must(ops.amend(feature, { curves }, meta(ops, "round the corner")));
      expect([end("l1 start"), end("l1 end"), end("l2 start"), end("l2 end")]).toEqual([undefined, [40, y], undefined, normal ? [20, 30] : [10, 0]]);
      expect(ops.getState().steps.find((x) => x.stepId === round)).toMatchObject({ status: "ok" });
    }
    must(ops.amend(feature, { curves: ["l2"] }, meta(ops, "the other alone")));
    expect(end("l1 end")).toBeUndefined();
    expect(ops.getState().steps.find((x) => x.stepId === round)!.status).not.toBe("ok");
  });

  it("follow an arc and a spline the same way, with a draft and along a wall of parts too", () => {
    for (const more of [{}, { draft: 2 }, { whole_curves: false }]) {
      const ops = design();
      block(ops, 60, 40, 5);
      sketch(ops, xy(15), () => {
        run(ops, "sketch.arc.three_point", { start: [20, 10], end: [40, 10], through: [30, 14] });
        run(ops, "sketch.spline.fit_point", { points: [[20, 10], [14, 20], [20, 30]] });
      });
      const [arc, spline] = ops.sketches()[0]!.curves.map((c) => c.id) as [string, string];
      const made = must(rib(ops, { curves: [arc], thickness: 2, direction: "normal", ...more }));
      const end = (name: string) => ops.getState().steps.find((x) => x.stepId === made.feature)!.topology!.faces.find((x) => x.role.endsWith(`:side:${name} edge`))?.center;
      const before = end(`${arc} end`)!;
      expect(end(`${arc} start`)).toBeDefined();
      for (const curves of [[arc, spline], [spline, arc]]) {
        must(ops.amend(made.feature, { curves }, meta(ops, "both")));
        expectClose(end(`${arc} end`)!, before, 1e-3);
        expect(end(`${arc} start`)).toBeUndefined();
        expect(end(`${spline} start`)).toBeUndefined();
        expectClose(end(`${spline} end`)!.slice(0, 2), [20, 30], 0.3);
      }
    }
  });

  /** The names of a rib's own faces, with where the middle of each is; and a round on one of its edges that a later change
   *  of the rib either leaves where it is or loses. */
  function rounded(ops: DesignOps, params: RibParams | Omit<RibParams, "curves">, beside: string) {
    const { feature } = must(rib(ops, params));
    const topology = () => ops.getState().steps.find((x) => x.stepId === feature)!.topology!;
    const own = (role: string) => role.split("|").map((r) => r.split(`${feature}:`).at(-1)!).sort().join("|");
    const at = (name: string) => topology().faces.filter((f) => own(f.role) === name).map((f) => f.center);
    const role = topology().edges.map((e) => e.role).find((r) => own(r) === [beside, "top"].sort().join("|"))!;
    expect(role, topology().edges.map((e) => own(e.role)).join(", ")).toBeDefined();
    const round = must(ops.solid.fillet({ edges: [{ step: feature, role }], radius: 0.3 }, meta(ops, "a round"))).feature;
    return { at, amend: (change: Partial<RibParams>) => must(ops.amend(feature, change, meta(ops, "another rib"))), held: () => ops.getState().steps.find((x) => x.stepId === round)!.status === "ok", names: () => topology().faces.map((f) => own(f.role)) };
  }

  it("a wall both ways across its sketch has a left and a right edge, as the curve was drawn", () => {
    const post = () => {
      const ops = design();
      block(ops, 5, 40, 60);
      sketch(ops, xz(20), () => {
        line(ops, [15, 30], [5, 30]);
        line(ops, [15, 30], [30, 30]);
      });
      return ops;
    };
    // l1 runs toward −x, so its left is below. With l2 the chain runs the other way, and l1 against it.
    const r = rounded(post(), { curves: ["l1"], thickness: 2, symmetric: true, depth: 4 }, "side:l1 left edge");
    const z = (name: string) => r.at(name).map((c) => Math.round(c[2]));
    expect([z("side:l1 left edge"), z("side:l1 right edge")]).toEqual([[26], [34]]);
    for (const change of [{ curves: ["l1", "l2"] }, { curves: ["l2", "l1"] }, { curves: ["l1"], flip: true }]) {
      r.amend(change);
      expect(r.held()).toBe(z("side:l1 left edge").length === 1);
      for (const [name, there] of [["side:l1 left edge", 26], ["side:l1 right edge", 34]] as const) for (const found of z(name)) expect(found).toBe(there);
    }
    // Flipped alone it is the same wall.
    expect(r.held()).toBe(true);
  });

  it("a far side that the wall's curves reach at different depths is named by the curve each piece lies across from", () => {
    const ops = design();
    block(ops, 60, 40, 5);
    sketch(ops, xz(20), () => {
      line(ops, [10, 40], [30, 40]);
      line(ops, [30, 40], [40, 50]);
      line(ops, [10, 40], [0, 50]);
    });
    const r = rounded(ops, { curves: ["l1"], thickness: 2, depth: 6 }, "side:l1 right edge");
    const [before] = r.at("side:l1 right edge");
    expect(before![2]).toBeCloseTo(34, 6);
    for (const curves of [["l1", "l2"], ["l3", "l1"], ["l3", "l1", "l2"]]) {
      r.amend({ curves });
      const found = r.at("side:l1 right edge");
      expect(found.length).toBeLessThan(2);
      // Lengthwise l1's own stretch: the wall grows square to the line from the chain's one end to the other.
      for (const c of found) expect(Math.abs(c[2] - 34)).toBeLessThan(1);
      expect(r.names().filter((n) => n.startsWith("side:far") || n.startsWith("side:back"))).toEqual([]);
    }
  });

  it("the straight run-on from each end of an arc has its own name", () => {
    const ops = design();
    block(ops, 60, 40, 5);
    must(ops.solid.box({ length: 5, width: 40, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
    must(ops.solid.box({ length: 5, width: 40, height: 40, corner: [55, 0, 0], operation: "join" }, meta(ops, "the other wall")));
    sketch(ops, xz(20), () => {
      run(ops, "sketch.arc.three_point", { start: [15, 20], end: [45, 20], through: [30, 26] });
      line(ops, [15, 20], [10, 24]);
    });
    const [arc, l] = ops.sketches()[0]!.curves.map((c) => c.id) as [string, string];
    const start = rounded(ops, { curves: [arc], thickness: 2, extend: true }, `side:${arc} start run-on`);
    expect(start.at(`side:${arc} start run-on`)[0]![0]).toBeLessThan(15);
    const [before] = start.at(`side:${arc} end run-on`);
    expect(before![0]).toBeGreaterThan(45);
    // The line runs on instead of the arc's start: that round has lost its edge, and does not go to the other end.
    start.amend({ curves: [arc, l] });
    expect(start.at(`side:${arc} start run-on`)).toEqual([]);
    expect(start.held()).toBe(false);
    expectClose(start.at(`side:${arc} end run-on`)[0]!, before!, 1e-3);
  });

  it("the mitres at both ends of a curve have names of their own", () => {
    const ops = design();
    block(ops, 80, 50, 5);
    sketch(ops, xy(15), () => {
      line(ops, [40, 26], [10, 20]);
      line(ops, [10, 20], [70, 20]);
      line(ops, [70, 20], [46, 25]);
      line(ops, [40, 26], [40, 40]);
    });
    const r = rounded(ops, { curves: ["l1", "l2", "l3"], thickness: 2, direction: "normal" }, "side:l2:right end mitre");
    const x = () => r.at("side:l2:right end mitre").map((c) => c[0]);
    expect(x()[0]).toBeGreaterThan(65);
    r.amend({ curves: ["l1", "l2", "l3", "l4"] });
    expect(r.held()).toBe(x().length === 1);
    for (const at of x()) expect(at).toBeGreaterThan(65);
    for (const [at] of r.at("side:l2:right start mitre")) expect(at).toBeLessThan(15);
  });

  it("a wall of overlapping stretches gives a curve's end name to that end alone", () => {
    const ops = design();
    block(ops, 60, 40, 5);
    sketch(ops, xy(15), () => {
      run(ops, "sketch.arc.three_point", { start: [20, 20], end: [23, 20], through: [21.5, 21.5] });
      line(ops, [20, 20], [20, 8]);
    });
    const [arc, l] = ops.sketches()[0]!.curves.map((c) => c.id) as [string, string];
    const r = rounded(ops, { curves: [arc, l], thickness: 4, direction: "normal", whole_curves: false }, `side:${arc} end edge`);
    const [before] = r.at(`side:${arc} end edge`);
    r.amend({ curves: [arc] });
    // The wall is thicker than the arc's radius, so its end sticks out on the other side of the arc too: two pieces of one
    // flat face, along the line from the arc's end to its centre (21.5, 20). No cut between two stretches has its name.
    const ends = r.names().filter((n) => n.startsWith(`side:${arc} end edge`)).flatMap(r.at);
    expect(ends).toHaveLength(2);
    for (const [, y] of ends) expect(Math.abs(y - 20)).toBeLessThan(0.2);
    expect(ends.some((c) => Math.abs(c[0] - before![0]) < 0.1)).toBe(true);
  });

  /** A rib of its own with a round on its edge at `near`, which after a change of the rib may only stay or be reported lost. */
  function cutEnds(ops: DesignOps, params: RibParams, near: P3) {
    const { feature } = must(rib(ops, { ...params, operation: "new", name: "Fin" }));
    const topology = () => ops.getState().steps.find((x) => x.stepId === feature)!.topology!;
    const far = (p: readonly number[]) => Math.hypot(p[0]! - near[0], p[1]! - near[1], p[2]! - near[2]);
    const role = [...topology().edges].sort((a, b) => far(a.midpoint) - far(b.midpoint))[0]!.role;
    const place = () => topology().edges.filter((e) => e.role === role).map((e) => e.midpoint);
    const before = place()[0]!;
    expect(far(before)).toBeLessThan(1e-6);
    const round = must(ops.solid.fillet({ edges: [{ step: feature, role }], radius: 0.3 }, meta(ops, "a round"))).feature;
    /** After a change: whether the round is there; when it is, at the edge it was made on, or within `by` of it. */
    const after = (change: Partial<RibParams>, by = 1e-6) => {
      must(ops.amend(feature, change, meta(ops, "another rib")));
      const held = ops.getState().steps.find((x) => x.stepId === round)!.status === "ok";
      expect(held).toBe(place().length === 1);
      if (held) expectClose(place()[0]!, before, by);
      return held;
    };
    return { role, after, names: () => topology().faces.map((f) => f.role) };
  }

  it("a rib of its own whose two ends meet the same wall of the part tells them apart", () => {
    const tray = () => {
      const ops = design();
      block(ops, 80, 60, 20);
      must(ops.solid.box({ length: 70, width: 50, height: 20, corner: [5, 5, 3], operation: "cut", targets: ["Base"] }, meta(ops, "a pocket")));
      // A U whose legs l1 and l3 run into the wall at y = 5.
      sketch(ops, xy(12), () => {
        line(ops, [20, 2], [20, 30]);
        line(ops, [20, 30], [60, 30]);
        line(ops, [60, 30], [60, 2]);
      });
      return ops;
    };
    const all: RibParams = { curves: ["l1", "l2", "l3"], thickness: 2, direction: "normal" };
    // At the end of l3, the edge beside the wall at x = 61. Without l1 it stays, without l3 it is lost.
    const last = cutEnds(tray(), all, [61, 5, 7.5]);
    expect(last.role).toContain("@l3 end");
    expect(last.names().filter((n) => n.includes("@l1 start"))).toHaveLength(1);
    expect(last.after({ curves: ["l3", "l2"] })).toBe(true);
    expect(last.after({ curves: ["l1", "l2"] })).toBe(false);
    // The same from the other end, whose face came first by its place.
    const first = cutEnds(tray(), all, [21, 5, 7.5]);
    expect(first.after({ curves: ["l1", "l2"] })).toBe(true);
    expect(first.after({ curves: ["l2", "l3"] })).toBe(false);
  });

  it("and so does a line across a round tube, and a wall with two feet on one floor", () => {
    const ops = design();
    const rings = sketch(ops, xy(0), () => {
      run(ops, "sketch.circle.center", { center: [0, 0], diameter: 60 });
      run(ops, "sketch.circle.center", { center: [0, 0], diameter: 50 });
    });
    must(ops.solid.extrude({ sketch: rings, distance: 20, name: "Tube" }, meta(ops, "a tube")));
    sketch(ops, xy(12), () => {
      line(ops, [-27, 0], [0, 0]);
      line(ops, [0, 0], [27, 0]);
      line(ops, [0, 0], [0, 27]);
    });
    const y = Math.sqrt(25 * 25 - 1);
    const across = cutEnds(ops, { curves: ["l1", "l2"], thickness: 2, direction: "normal", depth: 6 }, [y, 1, 15]);
    expect(across.role).toContain("@l2 end");
    expect(across.after({ curves: ["l1", "l3"] })).toBe(false);
    expect(across.after({ curves: ["l3", "l2"] })).toBe(true);

    const floor = design();
    block(floor, 60, 40, 5);
    archLines(floor);
    const arch = must(rib(floor, { curves: ["l1", "l2", "l3"], thickness: 2, depth: 4, operation: "new", name: "Arch" }));
    expect(arch.faces!.map((f) => f.role).filter((r) => r.includes(":+z")).map((r) => r.split("@")[1])).toEqual(["l1", "l3"]);
  });

  /** An arch in the sketch's plane, its first leg ending in the floor and its last a little above the floor's middle. */
  const archLines = (ops: DesignOps) => sketch(ops, xz(20), () => {
    line(ops, [10, 4], [20, 30]);
    line(ops, [20, 30], [40, 30]);
    line(ops, [40, 30], [50, 6.5]);
  });

  it("the foot of a leg is that leg's, also where it is the only one", () => {
    const arch = () => {
      const ops = design();
      block(ops, 60, 40, 5);
      archLines(ops);
      return ops;
    };
    const foot = (ops: DesignOps, params: Partial<RibParams>) => {
      const all = { curves: ["l1", "l2", "l3"], thickness: 2, ...params } as RibParams, probe = must(rib(ops, { ...all, operation: "new", name: "Probe" }));
      const at = ops.getState().steps.find((x) => x.stepId === probe.feature)!.topology!.edges.find((e) => e.role.includes(":+z@l1") && e.role.includes("top"))!.midpoint as P3;
      must(ops.undo(meta(ops, "only looked")));
      return cutEnds(ops, all, at);
    };
    // One leg for the other.
    expect(foot(arch(), { curves: ["l1", "l2"], depth: 4 }).after({ curves: ["l2", "l3"] })).toBe(false);
    // Deep enough for the second leg to reach the floor too: the first foot only grows.
    expect(foot(arch(), { depth: 1.4 }).after({ depth: 4 }, 2)).toBe(true);
  });

  it("each piece of a wall that a post parts keeps its foot's and its top's name", () => {
    const ops = design();
    block(ops, 80, 40, 5);
    must(ops.solid.box({ length: 4, width: 20, height: 20, corner: [38, 10, 5], operation: "join" }, meta(ops, "a post")));
    must(ops.solid.box({ length: 5, width: 40, height: 20, corner: [75, 0, 5], operation: "join" }, meta(ops, "a wall")));
    // Out past the wall at x = 80: that piece of the rib goes, and the two on this side stay.
    sketch(ops, xy(15), () => {
      line(ops, [10, 20], [40, 20]);
      line(ops, [40, 20], [60, 20]);
      line(ops, [60, 20], [90, 20]);
    });
    const made = must(rib(ops, { curves: ["l1", "l2", "l3"], thickness: 2, direction: "normal", operation: "new", name: "Fin" }));
    const at = () => Object.fromEntries(ops.getState().steps.find((x) => x.stepId === made.feature)!.topology!.faces.filter((f) => /(\+z|top)(@|#|$)/.test(f.role)).map((f) => [f.role.split(":").at(-1)!, f.center[0]]));
    const both = { "+z@l1": expect.closeTo(24, 6), "+z@l2": expect.closeTo(58.5, 6), "top@l1": expect.closeTo(24, 6), "top@l2": expect.closeTo(58.5, 6) };
    expect(at()).toEqual(both);
    must(ops.amend(made.feature, { curves: ["l3", "l2"] }, meta(ops, "without the first")));
    for (const [name, x] of Object.entries(at())) if (name in both) expect(x).toEqual(both[name as keyof typeof both]);
    expect(at()["+z@l2"]).toBeDefined();
  });

  it("the far side is the curve's own left or right, whichever way the wall turns to its body", () => {
    const ops = design();
    block(ops, 60, 40, 5);
    must(ops.solid.box({ length: 5, width: 40, height: 60, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
    must(ops.solid.box({ length: 60, width: 40, height: 5, corner: [0, 0, 55], operation: "join" }, meta(ops, "a ceiling")));
    sketch(ops, xz(20), () => {
      line(ops, [15, 25], [35, 25]);
      line(ops, [35, 25], [55, 45]);
    });
    const params = { curves: ["l1"], thickness: 2, depth: 6 } as const;
    const lower = cutEnds(ops, { ...params, curves: ["l1"] }, [25, 19, 19]);
    expect(lower.role).toContain("side:l1 right edge");
    // With l2 the ceiling is nearer and the wall grows up; the same with flip.
    expect(lower.after({ curves: ["l1", "l2"] })).toBe(false);
    expect(lower.after({ curves: ["l1"], flip: true })).toBe(false);
    expect(lower.after({ flip: false })).toBe(true);
    expect(lower.after({ symmetric: true })).toBe(true);
  });
});

describe("solid.rib beside split bodies and steps taken whole", () => {
  it("joins the piece of a split body it stands on, and follows the cut", () => {
    const ops = design();
    block(ops, 40, 20, 5);
    must(ops.solid.box({ length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
    const cut = run(ops, "solid.split_body", { body: "Base", trim_planes: [{ origin: [30, 0, 0], normal: [-1, 0, 0] }] });
    expect(volume(ops)).toBeCloseTo(7500, 6);
    sketch(ops, xz(10), () => line(ops, [5, 25], [25, 5]));
    const r = must(rib(ops, { thickness: 4 }));
    expect(r.warnings).toEqual([]);
    expect(bodies(ops)).toHaveLength(2);
    expect(volume(ops)).toBeCloseTo(8300, 6);
    must(ops.amend(cut.feature, { trim_planes: [{ origin: [35, 0, 0], normal: [-1, 0, 0] }] }, meta(ops, "a cut further out")));
    expect(bodies(ops)).toHaveLength(2);
    expect(volume(ops)).toBeCloseTo(8300, 6);
    expect(volume(reopened(ops))).toBeCloseTo(8300, 6);
  });

  it("is copied by a pattern of features along a bracket", () => {
    const ops = design();
    block(ops, 40, 60, 5);
    must(ops.solid.box({ length: 5, width: 60, height: 40, operation: "join", corner: [0, 0, 0] }, meta(ops, "a wall")));
    const before = volume(ops);
    sketch(ops, xz(10), () => line(ops, [5, 25], [25, 5]));
    const r = must(rib(ops, { thickness: 4 }));
    const one = volume(ops) - before;
    expect(one).toBeCloseTo(800, 6);
    run(ops, "solid.pattern.rectangular", { features: [r.feature], dir1: [0, 1, 0], count1: 3, spacing1: 20 });
    expect(volume(ops)).toBeCloseTo(before + 3 * one, 5);
    expect(volume(reopened(ops))).toBeCloseTo(before + 3 * one, 5);
  });

  it("is taken by its step in a combine", () => {
    const ops = bracket();
    const r = must(rib(ops, { thickness: 4, operation: "new", name: "Brace" }));
    expect(bodies(ops)).toHaveLength(2);
    must(ops.solid.combine({ target: "Base", tool_features: [r.feature], operation: "join" }, meta(ops, "one part")));
    expect(bodies(ops)).toHaveLength(1);
    expect(volume(ops)).toBeCloseTo(8300, 6);
  });
});
