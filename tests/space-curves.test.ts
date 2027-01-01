// The 3D curves a sketch takes from the design and keeps linked to it: sketch.helix, sketch.intersection_curve and
// sketch.project_to_surface, called through DesignOps as an agent would. The expected values are closed forms, most of
// them those of solidcraft's own tests at ca999a7d: crates/engine/tests/unit/cmd/sketch_helix_tests.rs,
// crates/engine/src/cmd/sketch_project_tests.rs and solidcore/crates/cad-geom/src/helix.rs.

import { describe, expect, it } from "vitest";
import { bezierPoint } from "../src/geom/bezier.js";
import type { Vec3 } from "../src/geom/types.js";
import { dist3, len3 } from "../src/geom/vec3.js";
import { DesignOps } from "../src/ops/cadops.js";
import { helixPieces, placeHelix, type HelixAsk } from "../src/ops/helix.js";
import type { ReplayState } from "../src/ops/replay.js";
import type { WireExact } from "../src/sketch/wireGeom.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Params = Record<string, unknown>;
type Made = Params & { feature: string; link: string; curve: string; curves: string[]; links: { link: string; curves: string[] }[]; skipped?: { curve: { curve: string }; reason: string }[]; created: { wires: string[]; curves: string[] } };

/** A point of an exact piece, `t` from 0 to 1. */
function at(e: WireExact, t: number): Vec3 {
  if (e.type === "bezier") return bezierPoint(e.points, e.weights, t);
  const a = ((e.interval[0] + (e.interval[1] - e.interval[0]) * t) * Math.PI) / 180;
  return [0, 1, 2].map((i) => e.origin[i]! + e.radius * (Math.cos(a) * e.x[i]! + Math.sin(a) * e.y[i]!)) as unknown as Vec3;
}

function design() {
  const ops = new DesignOps(kernel, solver);
  const run = (id: string, p: Params) => must(ops.execute(id as never, p as never, meta(ops, id))) as unknown as Made;
  const no = (id: string, p: Params, code: "BadParams" | "UnresolvedReference" = "BadParams") => JSON.stringify(refused(ops.execute(id as never, p as never, meta(ops, id)), code));
  const state = () => (ops as unknown as { state: ReplayState }).state;
  const wire = (sketch: string, id: string) => {
    const w = state().sketches.get(sketch)!.model.wires!.find((x) => x.id === id)!;
    return w.exact as WireExact[];
  };
  /** Points along a 3D curve, `n` to each of its pieces, its ends included. */
  const points = (sketch: string, id: string, n = 16) => wire(sketch, id).flatMap((e) => Array.from({ length: n + 1 }, (_, k) => at(e, k / n)));
  const sketch = (plane: unknown, name?: string) => run("sketch.create", { plane, ...(name ? { name } : {}) }).feature;
  return { ops, state, run, no, wire, points, sketch };
}

const upright = (y: number, name: string) => ({ plane: { origin: [0, y, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, name });
const round = (p: Vec3) => Math.hypot(p[0], p[1]);
const ends = (pts: readonly Vec3[]): [Vec3, Vec3] => [pts[0]!, pts.at(-1)!];
/** A face of step `step` by where its middle is, as its role. */
const faceOf = (d: ReturnType<typeof design>, step: string, is: (c: Vec3) => boolean) => ({ step, role: d.ops.getState().steps.find((x) => x.stepId === step)!.topology!.faces.find((f) => is(f.center as Vec3))!.role });
const amend = (d: ReturnType<typeof design>, step: string, p: Params) => must(d.ops.amend(step, p, meta(d.ops, "amend")));

describe("placing a helix", () => {
  const bar: HelixAsk = { wall: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, slope: 0 }, extent: [0, 30], input: "turns", turns: 3, start: { angle: 0 }, end: { angle: 0 }, clockwise: true };

  it("makes the nearest turns that end at the end angle", () => {
    expect(placeHelix(bar)).toMatchObject({ turns: 3, height: 30, pitch: 10, radiusStart: 10, radiusEnd: 10 });
    expect(placeHelix({ ...bar, end: { angle: 90 } }).turns).toBeCloseTo(3.25, 9);
    expect(placeHelix({ ...bar, end: { angle: 90 }, clockwise: false }).turns).toBeCloseTo(2.75, 9);
    expect(placeHelix({ ...bar, turns: 0.2 }).turns).toBe(1);
    expect(placeHelix({ ...bar, turns: 0.2, end: { angle: 180 } }).turns).toBeCloseTo(0.5, 9);
    expectClose(placeHelix({ ...bar, start: { angle: 90 }, end: { angle: 90 } }).start, [0, 10, 0], 1e-9);
  });

  it("keeps a pitch on the face, or takes it to a point", () => {
    const pitched = (pitch: number, more: Partial<HelixAsk> = {}) => placeHelix({ ...bar, input: "pitch", pitch, ...more });
    expect(pitched(7)).toMatchObject({ turns: 4, height: 28 });
    expect(() => pitched(40)).toThrow("run past the face's end");
    expect(pitched(40, { end: { angle: 180 } }).height).toBeCloseTo(20, 9);
    const to = pitched(6, { end: { point: [0, 10, 20] } });
    expect(to.turns).toBeCloseTo(3.25, 9);
    expectClose(to.end, [0, 10, 20], 1e-9);
    expect(placeHelix({ ...bar, input: "turns_and_pitch", turns: 2, pitch: 4 }).height).toBeCloseTo(8, 9);
    // Turned away by rounding alone it is not: a far or a wide wall.
    for (const [radius, low] of [[10, 0], [1e6, 0.1], [10, 1e6 + 0.1]] as const) expect(pitched(30, { wall: { ...bar.wall, radius }, extent: [low, low + 30] }).turns).toBeCloseTo(1, 9);
    expect(() => pitched(30.5, { wall: { ...bar.wall, radius: 1e9 } })).toThrow("run past the face's end");
  });

  it("runs down from a start at the top, grows with a cone and refuses its tip", () => {
    const down = placeHelix({ ...bar, start: { point: [10, 0, 30] } });
    expectClose(down.end, [10, 0, 0], 1e-9);
    const cone = { ...bar, wall: { ...bar.wall, radius: 0, slope: 1 }, extent: [10, 20] as const };
    const grown = placeHelix(cone);
    expect(grown.radiusStart).toBeCloseTo(10, 12);
    expect(grown.radiusEnd).toBeCloseTo(20, 12);
    expect(() => placeHelix({ ...cone, extent: [0, 20] })).toThrow("apex");
    expect(() => placeHelix({ ...bar, start: { point: [0, 0, 5] } })).toThrow("lies on the face's axis");
    expect(() => placeHelix({ ...bar, start: { point: [10, 0, 5] }, end: { point: [0, 10, 5] } })).toThrow("no height");
    expect(() => placeHelix({ ...bar, input: "pitch", pitch: 0.02 })).toThrow("1500 turns: one curve holds at most 1000");
  });

  it("is within 3e-8 of its radius of the true helix, its tangent going on across its joints", () => {
    const h = placeHelix({ ...bar, turns: 2, end: { angle: 130 } }), pieces = helixPieces(h);
    expect(pieces).toHaveLength(Math.ceil(h.turns * 4));
    pieces.forEach((q, i) => {
      for (let k = 0; k <= 20; k++) {
        const t = (i + k / 20) / pieces.length, a = 2 * Math.PI * h.turns * t;
        expect(dist3(bezierPoint(q.points, undefined, k / 20), [10 * Math.cos(a), 10 * Math.sin(a), 30 * t])).toBeLessThan(3e-7);
      }
    });
  });
});

describe("sketch.helix", () => {
  const bar = () => {
    const d = design(), box = d.run("solid.cylinder", { diameter: 20, height: 40, name: "Bar" }).feature;
    return { ...d, box, path: d.sketch("XY", "Path"), face: { step: box, role: "side" } };
  };

  it("winds on a cylinder from its lower end to its upper one", () => {
    const d = bar(), r = d.run("sketch.helix", { face: d.face, turns: 4 });
    expect(r).toMatchObject({ turns: 4, radius_start: 10, radius_end: 10 });
    expect(r["pitch"]).toBeCloseTo(10, 9);
    expect(r.created.wires).toEqual([r.curve]);
    const pts = d.points(d.path, r.curve);
    expectClose(pts[0]!, [10, 0, 0], 1e-9);
    expectClose(pts.at(-1)!, [10, 0, 40], 1e-9);
    for (const p of pts) expect(Math.abs(round(p) - 10)).toBeLessThan(4e-5);
    // Right-handed: rising, it goes to +y first.
    expect(pts[2]![1]).toBeGreaterThan(0.1);
    const left = d.run("sketch.helix", { face: d.face, turns: 2, direction: "counterclockwise" });
    expect(d.points(d.path, left.curve)[2]![1]).toBeLessThan(-0.1);
  });

  it("passes through a start and an end point, and winds on a cone", () => {
    const d = bar();
    const r = d.run("sketch.helix", { face: d.face, input: "pitch", pitch: 6, start: { point: [0, 10, 5] }, end: { point: [0, -10, 25] } });
    expect(r["turns"]).toBeCloseTo(3.5, 9);
    expectClose(ends(d.points(d.path, r.curve))[1], [0, -10, 25], 1e-9);
    expect(d.run("sketch.helix", { face: d.face, input: "turns_and_pitch", turns: 2, pitch: 7, end: { angle: 90 } })["height"]).toBeCloseTo(2.25 * 7, 9);
    d.run("sketch.finish", {});
    // From radius 15 at z = 0 to 5 at z = 20: 15 − z / 2.
    const cone = d.run("solid.cone", { radius: 15, top_radius: 5, height: 20, base: [60, 0, 0], operation: "new", name: "Cone" }).feature;
    const on = d.sketch("XY", "Around the cone"), c = d.run("sketch.helix", { face: { step: cone, role: "side" }, turns: 3 });
    expect(c["height"]).toBeCloseTo(20, 6);
    for (const p of d.points(on, c.curve)) expect(Math.abs(Math.hypot(p[0] - 60, p[1]) - (15 - p[2] / 2))).toBeLessThan(1e-4);
  });

  it("follows its face, keeps its curve through an amend, and carries a pipe", () => {
    const d = bar(), r = d.run("sketch.helix", { face: d.face, turns: 4 });
    d.run("sketch.finish", {});
    const pipe = d.run("solid.pipe", { path_sketch: "Path", path: [r.curve], diameter: 2, operation: "new", name: "Spring" }).feature;
    const volume = () => (must(d.ops.read("inspect.measure", { body: "Spring" } as never)) as unknown as { bodies: { measures: { volume_mm3: number } }[] }).bodies[0]!.measures.volume_mm3;
    // A tube's volume is its section by the length of its middle.
    const length = (radius: number, height: number, turns: number) => Math.hypot(2 * Math.PI * radius * turns, height);
    expect(volume() / (Math.PI * length(10, 40, 4))).toBeCloseTo(1, 3);
    amend(d, d.box, { diameter: 24, height: 60 });
    const pts = d.points(d.path, r.curve);
    for (const p of pts) expect(Math.abs(round(p) - 12)).toBeLessThan(6e-5);
    expectClose(pts.at(-1)!, [12, 0, 60], 1e-9);
    amend(d, r.feature, { turns: 8 });
    const model = d.state().sketches.get(d.path)!.model;
    expect(model.wires!.map((w) => w.id)).toEqual([r.curve]);
    expect(model.links!.map((l) => l.id)).toEqual([r.link]);
    expect(volume() / (Math.PI * length(12, 60, 8))).toBeCloseTo(1, 3);
    expect(d.ops.getState().steps.find((s) => s.stepId === pipe)!.status).toBe("ok");
    const again = reopened(d.ops);
    expect(again.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect((again as unknown as { state: ReplayState }).state.sketches.get(d.path)!.model.wires).toEqual(model.wires);
  });

  it("is freed by Break Link and kept by Freeze Link, and a lost face is a conflict", () => {
    const d = bar(), a = d.run("sketch.helix", { face: d.face, turns: 4 }), b = d.run("sketch.helix", { face: d.face, turns: 2 }), c = d.run("sketch.helix", { face: d.face, turns: 1 });
    d.run("sketch.break_link", { link: a.link });
    d.run("sketch.freeze_link", { links: [b.link] });
    d.run("sketch.finish", {});
    amend(d, d.box, { height: 20 });
    const top = (id: string) => ends(d.points(d.path, id))[1][2];
    expect([a.curve, b.curve, c.curve].map(top)).toEqual([40, 40, 20]);
    must(d.ops.retract(d.box, meta(d.ops, "no bar")));
    expect(d.ops.getState().steps.find((s) => s.stepId === c.feature)!.status).toBe("conflict");
    expect(d.ops.getState().steps.find((s) => s.stepId === a.feature)!.status).not.toBe("conflict");
  });

  it("refuses what it cannot wind on or place, and leaves the design as it was", () => {
    const d = bar(), n = d.ops.entries().length;
    expect(d.no("sketch.helix", { face: { step: d.box, role: "top" }, turns: 2 })).toContain("cylindrical or conical face");
    for (const p of [{}, { turns: 0 }, { turns: -1 }, { turns: 1001 }, { input: "pitch" }, { input: "pitch", pitch: 0 }, { input: "spiral", turns: 2 }, { turns: 2, start: { angle: 0, point: [10, 0, 0] } }, { turns: 2, start: { point: [0, 0, 5] } }, { turns: 2, direction: "up" }, { turns: 2, end: { angle: 1e10 } }, { turns: 2, pitch: 3 }, { input: "turns_and_pitch", turns: 2, pitch: 7, end: { point: [10, 0, 30] } }]) d.no("sketch.helix", { face: d.face, ...p });
    expect(d.ops.entries()).toHaveLength(n);
  });
});

describe("sketch.intersection_curve", () => {
  it("draws where two cylinders cross, one curve for each side", () => {
    const d = design();
    const a = d.run("solid.cylinder", { radius: 5, height: 40, base: [0, 0, -20], name: "A" }).feature;
    const b = d.run("solid.cylinder", { radius: 4, height: 40, base: [-20, 0, 0], axis: [1, 0, 0], operation: "new", name: "B" }).feature;
    const s = d.sketch("XY", "Meet"), r = d.run("sketch.intersection_curve", { a: { body: { step: a } }, b: { body: { step: b } } });
    expect(r.curves).toHaveLength(2);
    for (const c of r.curves) {
      const pts = d.points(s, c);
      expect(dist3(...ends(pts))).toBeLessThan(1e-4);
      for (const p of pts) {
        expect(Math.abs(Math.hypot(p[0], p[1]) - 5)).toBeLessThan(1e-4);
        expect(Math.abs(Math.hypot(p[1], p[2]) - 4)).toBeLessThan(1e-4);
      }
    }
    d.run("sketch.finish", {});
    amend(d, b, { radius: 3 });
    for (const c of r.curves) for (const p of d.points(s, c)) expect(Math.abs(Math.hypot(p[1], p[2]) - 3)).toBeLessThan(1e-4);
  });

  it("is that of one face alone where a face is named, and of a sketch curve's wall", () => {
    const d = design();
    const box = d.run("solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" }).feature;
    const level = d.sketch(upright(0, "x").plane, "Level"), [line] = d.run("sketch.line", { points: [[-10, 10], [60, 10]], connect: false }).created.curves;
    d.run("sketch.finish", {});
    const s = d.sketch("XY"), r = d.run("sketch.intersection_curve", { a: { face: { step: box, role: "+x" } }, b: { sketch: level, curve: line } });
    expect(r.curves).toHaveLength(1);
    const [p, q] = ends(d.points(s, r.curves[0]!)).sort((x, y) => x[1] - y[1]);
    expectClose(p!, [40, 0, 10], 1e-6);
    expectClose(q!, [40, 30, 10], 1e-6);
    // The whole body: the wall's way round it, closed.
    const whole = d.run("sketch.intersection_curve", { a: { body: { step: box } }, b: { sketch: level, curve: line } });
    expect(whole.curves).toHaveLength(1);
    expect(dist3(...ends(d.points(s, whole.curves[0]!)))).toBeLessThan(1e-5);
  });

  it("makes one 3D curve of two views, at any scale", () => {
    for (const k of [0.01, 1, 100]) {
      const d = design(), scaled = (p: number[][]) => p.map((q) => q.map((v) => v * k));
      const top = d.sketch("XY", "Top seen"), [a] = d.run("sketch.spline.fit_point", { points: scaled([[0, 0], [9.5, 12], [30.5, 7], [52, 15]]), connect: false }).created.curves;
      d.run("sketch.finish", {});
      const side = d.sketch(upright(0, "x").plane, "Side seen"), [b] = d.run("sketch.spline.fit_point", { points: scaled([[-2, 15], [15, 3], [35, 17], [55, 5]]), connect: false }).created.curves;
      d.run("sketch.finish", {});
      const s = d.sketch("XY"), r = d.run("sketch.intersection_curve", { a: { sketch: top, curve: a }, b: { sketch: side, curve: b } });
      expect(r.curves, `scale ${k}`).toHaveLength(1);
      const [p, q] = ends(d.points(s, r.curves[0]!)).sort((x, y) => x[0] - y[0]);
      expectClose(p!.slice(0, 2), [0, 0], 1e-3 * k + 1e-5);
      expectClose(q!.slice(0, 2), [52 * k, 15 * k], 1e-3 * k + 1e-5);
    }
  });

  it("refuses what does not meet, parallel sketches and a later body", () => {
    const d = design(), a = d.run("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "A" }).feature, b = d.run("solid.box", { corner: [50, 0, 0], length: 10, width: 10, height: 10, operation: "new", name: "B" }).feature;
    const one = d.sketch("XY"), [l] = d.run("sketch.line", { points: [[0, 1], [5, 2]] }).created.curves;
    d.run("sketch.finish", {});
    const two = d.sketch("XY"), [m] = d.run("sketch.line", { points: [[0, 3], [5, 2]] }).created.curves;
    d.run("sketch.finish", {});
    d.sketch("XY");
    expect(d.no("sketch.intersection_curve", { a: { body: { step: a } }, b: { body: { step: b } } })).toContain("do not meet in a curve");
    expect(d.no("sketch.intersection_curve", { a: { sketch: one, curve: l }, b: { sketch: two, curve: m } })).toContain("parallel");
    expect(d.no("sketch.intersection_curve", { a: { sketch: one, curve: "l99" }, b: { body: { step: b } } }, "UnresolvedReference")).toContain("l99");
    d.no("sketch.intersection_curve", { a: "origin", b: { body: { step: b } } });
  });
});

describe("sketch.project_to_surface", () => {
  /** A drum of radius 20 from z = 0 to 50, and lines drawn at y = `y` in x and z. */
  const drum = (lines: number[][][], y = 40) => {
    const d = design(), bar = d.run("solid.cylinder", { radius: 20, height: 50, name: "Drum" }).feature;
    const src = d.sketch(upright(y, "x").plane, "Drawn");
    const ids = lines.map((points) => d.run("sketch.line", { points, connect: false }).created.curves[0]!);
    return { ...d, bar, src, ids, face: { step: bar, role: "side" }, curves: ids.map((curve) => ({ sketch: src, curve })) };
  };
  /** The sketch that takes the curves, on a plane facing along y. */
  const open = (d: ReturnType<typeof drum>, name = "On the drum") => {
    d.run("sketch.finish", {});
    return d.sketch(upright(60, "x").plane, name);
  };

  it("lands on the near side, leaves out what misses, and says so", () => {
    const d = drum([[[-30, 10], [30, 10]], [[30, 10], [30, 30]], [[30, 30], [-30, 30]], [[-30, 30], [-30, 10]]]), s = open(d);
    const r = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face });
    expect(r.links.map((l) => l.curves.length)).toEqual([1, 1]);
    expect(r.skipped!.map((x) => x.curve.curve)).toEqual([d.ids[1], d.ids[3]]);
    expect(r["warning"]).toContain("2 of 4 curves miss the face");
    for (const l of r.links) {
      const pts = d.points(s, l.curves[0]!);
      for (const p of pts) {
        expect(Math.abs(round(p) - 20)).toBeLessThan(2.4e-4);
        expect(p[1]).toBeGreaterThan(-0.1);
      }
      const [a, b] = ends(pts);
      expect(Math.abs(Math.abs(a[0]) - 20) + Math.abs(Math.abs(b[0]) - 20)).toBeLessThan(1e-3);
      expect(a[0] * b[0]).toBeLessThan(0);
    }
    // None landing is a refusal, and so is a curve that is not there beside one that would land.
    expect(d.no("sketch.project_to_surface", { curves: [d.curves[1]], face: d.face })).toContain("no curve on the face");
    d.no("sketch.project_to_surface", { curves: [d.curves[0], { sketch: d.src, curve: "gone" }], face: d.face }, "UnresolvedReference");
  });

  it("goes along the normal of the curve's own sketch, and follows the curve and the face", () => {
    const d = drum([[[-8, 10], [8, 10]]]);
    d.run("sketch.finish", {});
    const s = d.sketch("XY", "Flat");
    expect(d.no("sketch.project_to_surface", { curves: d.curves, face: d.face })).toContain("no curve on the face");
    const r = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face, direction: "curve" });
    const check = (radius: number, half: number) => {
      const pts = d.points(s, r.links[0]!.curves[0]!);
      for (const p of pts) expect(Math.abs(round(p) - radius)).toBeLessThan(2.4e-4);
      for (const p of ends(pts)) expectClose([Math.abs(p[0]), p[1], p[2]], [half, Math.sqrt(radius ** 2 - half ** 2), 10], 1e-3);
    };
    check(20, 8);
    d.run("sketch.finish", {});
    amend(d, d.bar, { radius: 25 });
    check(25, 8);
    expect(reopened(d.ops).getState().steps.every((x) => x.status === "ok")).toBe(true);
  });

  it("keeps to the side it is sent to from inside the body", () => {
    const d = drum([], 0), c = d.run("sketch.circle.center", { center: [0, 20], radius: 3, connect: false }).created.curves[0]!, s = open(d);
    const normal = Math.sign((d.state().sketches.get(s)!.frame.normal)[1]);
    for (const flip of [false, true]) {
      const r = d.run("sketch.project_to_surface", { curves: [{ sketch: d.src, curve: c }], face: d.face, flip });
      expect(r.links[0]!.curves).toHaveLength(1);
      for (const p of d.points(s, r.links[0]!.curves[0]!)) expect(p[1] * normal * (flip ? -1 : 1)).toBeGreaterThan(19.7);
    }
  });

  it("takes a circle over the drum's seam to its outline, whichever way the seam lies", () => {
    for (const y of [40, -40]) {
      for (const [x, r] of [[16, 7], [-16, 7], [10, 14], [17.5, 3], [-19, 12], [4, 18]] as const) {
        const d = drum([], y), c = d.run("sketch.circle.center", { center: [x, 25], radius: r, connect: false }).created.curves[0]!, s = open(d);
        const made = d.run("sketch.project_to_surface", { curves: [{ sketch: d.src, curve: c }], face: d.face });
        const what = `y ${y}, x ${x}, r ${r}`;
        expect(made.links[0]!.curves, what).toHaveLength(1);
        const pts = d.points(s, made.links[0]!.curves[0]!), rise = Math.sqrt(r * r - (20 - Math.abs(x)) ** 2);
        for (const p of pts) {
          expect(Math.abs(round(p) - 20), what).toBeLessThan(1e-3);
          expect(p[1] * Math.sign(y), what).toBeGreaterThan(-0.07);
          expect(Math.abs(Math.hypot(p[0] - x, p[2] - 25) - r), what).toBeLessThan(1e-3);
        }
        const [a, b] = ends(pts).sort((p, q) => p[2] - q[2]);
        expect(Math.abs(a![2] - (25 - rise)) + Math.abs(b![2] - (25 + rise)), what).toBeLessThan(0.1);
      }
    }
  });

  it("goes on past the face's edge along its surface, flat or round, and round its outline no further", () => {
    for (const flat of [false, true]) {
      for (const past of [false, true]) {
        const d = design(), body = flat ? d.run("solid.box", { corner: [-20, -20, 0], length: 40, width: 40, height: 50 }).feature : d.run("solid.cylinder", { radius: 20, height: 50 }).feature;
        const src = d.sketch(upright(40, "x").plane), c = d.run("sketch.circle.center", { center: [0, 50], radius: 8, connect: false }).created.curves[0]!;
        d.run("sketch.finish", {});
        const s = d.sketch(upright(60, "x").plane), r = d.run("sketch.project_to_surface", { curves: [{ sketch: src, curve: c }], face: { step: body, role: flat ? "+y" : "side" }, past_edge: past });
        expect(r["cut_at_edge"]).toBeUndefined();
        const pts = d.points(s, r.links[0]!.curves[0]!), what = `flat ${flat}, past ${past}`;
        expect(Math.max(...pts.map((p) => p[2])), what).toBeCloseTo(past ? 58 : 50, 1);
        expect(dist3(...ends(pts)) < 1e-3, what).toBe(past);
        for (const p of pts) expect(Math.abs(flat ? p[1] - 20 : round(p) - 20), what).toBeLessThan(1e-3);
      }
    }
    for (const [to, end] of [[5, [5, Math.sqrt(375)]], [30, [20, 0]]] as const) {
      const d = drum([[[-30, 20], [to, 20]], [[40, 20], [60, 20]]]), s = open(d);
      const r = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face, past_edge: true });
      expect(r.links).toHaveLength(1);
      expect(r["cut_at_edge"]).toBeUndefined();
      expect(r.skipped).toHaveLength(1);
      const [a, b] = ends(d.points(s, r.links[0]!.curves[0]!)).sort((p, q) => p[0] - q[0]);
      expectClose([a![0], a![2]], [-20, 20], 1e-3);
      expectClose(b!.slice(0, 2), [...end], to === 30 ? 0.1 : 1e-3);
    }
    const d = drum([[[0, 40], [0, 60]], [[0, 30], [19, 65]]]), s = open(d);
    const r = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face, past_edge: true });
    expect(r["cut_at_edge"]).toBeUndefined();
    const z = r.links.map((l) => d.points(s, l.curves[0]!).map((p) => p[2]));
    expect(z.map((x) => [Math.min(...x), Math.max(...x)].map((v) => Number(v.toFixed(2))))).toEqual([[40, 60], [30, 65]]);
  });

  it("leaves a part hidden by the body out of a curve that goes on past the edge", () => {
    for (const [arm, want] of [[true, [0, 12]], [false, [-5, 35]]] as const) {
      const d = design();
      d.run("solid.box", { corner: [0, 10, 0], length: 30, width: 10, height: 10, name: "W" });
      let last = d.run("solid.box", { corner: [12, 5, 2], length: 6, width: 20, height: 6, operation: "cut", targets: ["W"] }).feature;
      if (arm) {
        d.run("solid.box", { corner: [30, 4, 0], length: 2, width: 16, height: 10, operation: "join", targets: ["W"] });
        last = d.run("solid.box", { corner: [20, 4, 0], length: 10, width: 3, height: 10, operation: "join", targets: ["W"] }).feature;
      }
      const src = d.sketch(upright(0, "x").plane), [line] = d.run("sketch.line", { points: [[-5, 5], [35, 5]], connect: false }).created.curves;
      d.run("sketch.finish", {});
      const s = d.sketch(upright(60, "x").plane), r = d.run("sketch.project_to_surface", { curves: [{ sketch: src, curve: line }], face: faceOf(d, last, (c) => Math.abs(c[1] - 10) < 1e-6), past_edge: true });
      expect(r["cut_at_edge"], `arm ${arm}`).toEqual(arm ? [r.links[0]!.link] : undefined);
      expect(r.links[0]!.curves).toHaveLength(1);
      expectClose(ends(d.points(s, r.links[0]!.curves[0]!)).map((p) => p[0]).sort((a, b) => a - b), [...want], 1e-3);
    }
  });

  it("drops a curve squarely onto a ball, a 3D curve too, and refuses one that leaves the face", () => {
    const d = design(), ball = d.run("solid.sphere", { radius: 10, name: "Ball" }).feature;
    const over = d.sketch({ origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }), c = d.run("sketch.circle.center", { center: [0, 0], radius: 5, connect: false }).created.curves[0]!;
    d.run("sketch.finish", {});
    const rail = (must(d.ops.sketch.create3d({ name: "Rail" }, meta(d.ops, "rail"))) as unknown as { feature: string }).feature;
    const [w] = d.run("sketch.spline3d", { points: [[-6, -2, 12], [0, 1, 14], [6, 3, 12]] }).created.wires;
    d.run("sketch.finish", {});
    const s = d.sketch("XY"), role = d.ops.getState().steps.find((x) => x.stepId === ball)!.topology!.faces[0]!.role, face = { step: ball, role };
    const r = d.run("sketch.project_to_surface", { curves: [{ sketch: over, curve: c }], face, direction: "face_normal" });
    for (const p of r.links[0]!.curves.flatMap((x) => d.points(s, x))) expectClose([round(p), p[2]], [50 / Math.sqrt(250), 150 / Math.sqrt(250)], 2e-4);
    const q = d.run("sketch.project_to_surface", { curves: [{ sketch: rail, curve: w }], face, direction: "face_normal" });
    expect(q.links[0]!.curves).toHaveLength(1);
    const pts = d.points(s, q.links[0]!.curves[0]!);
    for (const p of pts) expect(Math.abs(len3(p) - 10)).toBeLessThan(2e-4);
    const foot = (v: Vec3) => v.map((x) => (x * 10) / len3(v)) as unknown as Vec3;
    const [a, b] = ends(pts).sort((x, y) => x[0] - y[0]);
    expectClose(a!, foot([-6, -2, 12]), 1e-3);
    expectClose(b!, foot([6, 3, 12]), 1e-3);
    // Straight down it is taken too; along the sketch it is drawn in it has no way to go.
    for (const p of d.run("sketch.project_to_surface", { curves: [{ sketch: rail, curve: w }], face }).links[0]!.curves.flatMap((x) => d.points(s, x))) expect(p[2]).toBeGreaterThan(5);
    expect(d.no("sketch.project_to_surface", { curves: [{ sketch: rail, curve: w }], face, direction: "curve" })).toContain("no sketch plane to project along");
  });

  it("keeps to the face itself along its normal: not over a hole, not past the edge", () => {
    const d = design();
    d.run("solid.box", { corner: [0, 0, 0], length: 40, width: 40, height: 10, name: "Plate" });
    const cut = d.run("solid.cylinder", { diameter: 10, height: 5, base: [20, 20, 5], operation: "cut", targets: ["Plate"] }).feature;
    const over = d.sketch({ origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
    const [inside, around] = [3, 8].map((radius) => d.run("sketch.circle.center", { center: [20, 20], radius, connect: false }).created.curves[0]!);
    const [across, off] = [[[12, 20], [39, 20]], [[30, 30], [50, 30]]].map((points) => d.run("sketch.line", { points, connect: false }).created.curves[0]!);
    d.run("sketch.finish", {});
    const s = d.sketch("XY"), face = faceOf(d, cut, (c) => Math.abs(c[2] - 10) < 1e-6), onto = (curve: string | undefined) => ({ curves: [{ sketch: over, curve }], face, direction: "face_normal" });
    expect(d.no("sketch.project_to_surface", onto(across))).toContain("runs off the face's edge");
    expect(d.no("sketch.project_to_surface", onto(off))).toContain("runs off the face's edge");
    expect(d.no("sketch.project_to_surface", onto(inside))).toContain("no curve on the face");
    const r = d.run("sketch.project_to_surface", onto(around));
    for (const p of r.links[0]!.curves.flatMap((x) => d.points(s, x))) expectClose([p[2], Math.hypot(p[0] - 20, p[1] - 20)], [10, 8], 1e-4);
  });

  it("lands a curve on every face it runs over", () => {
    const d = design(), block = d.run("solid.box", { corner: [-20, -20, 0], length: 40, width: 40, height: 10, name: "Block" }), high = d.run("solid.box", { corner: [-20, -20, 0], length: 20, width: 40, height: 20, operation: "join", targets: ["Block"] }).feature;
    const src = d.sketch({ origin: [0, 0, 50], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }), ids = [[[-15, 0], [15, 0]], [[5, 8], [12, 8]], [[30, 0], [40, 0]]].map((points) => d.run("sketch.line", { points, connect: false }).created.curves[0]!);
    d.run("sketch.finish", {});
    const s = d.sketch({ origin: [0, 0, 60], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }), curves = ids.map((curve) => ({ sketch: src, curve }));
    const tops = [[-10, 20], [10, 10]].map(([x, z]) => faceOf(d, high, (c) => Math.abs(c[0] - x!) < 1e-6 && Math.abs(c[2] - z!) < 1e-6));
    expect(block.feature).not.toBe(high);
    const r = d.run("sketch.project_to_surface", { curves, faces: [...tops, tops[1]] });
    expect(r.links.map((l) => l.curves.length)).toEqual([1, 1, 1]);
    expect(r["warning"]).toContain("1 of 3 curves miss the faces");
    const spans = r.links.map((l) => ends(d.points(s, l.curves[0]!))).map(([a, b]) => [Math.min(a[0], b[0]), Math.max(a[0], b[0]), a[2]].map((x) => Number(x.toFixed(4)) + 0));
    expect(spans).toEqual([[-15, 0, 20], [0, 15, 10], [5, 12, 10]]);
  });

  it("keeps every other curve's id when the step is amended to lay one more, and names a curve's sources", () => {
    const d = drum([[[-8, 10], [8, 10]], [[-8, 20], [8, 20]], [[-8, 30], [8, 30]]]), s = open(d);
    const r = d.run("sketch.project_to_surface", { curves: [d.curves[0], d.curves[2]], face: d.face }), [low, high] = r.links.map((l) => l.curves[0]!);
    amend(d, r.feature, { curves: d.curves });
    const level = (id: string) => Number(d.points(s, id)[0]![2].toFixed(3)), wires = d.state().sketches.get(s)!.model.wires!;
    expect(wires).toHaveLength(3);
    expect([level(low!), level(high!)]).toEqual([10, 30]);
    const rows = (must(d.ops.read("sketch.references", {})) as unknown as { references: { link: string; source: string; wires: string[]; status: string; kind: string }[] }).references;
    expect(rows.map((x) => [x.status, x.kind])).toEqual([["current", "project"], ["current", "project"], ["current", "project"]]);
    expect(rows.flatMap((x) => x.wires).sort()).toEqual(wires.map((w) => w.id).sort());
    expect(rows[0]!.source).toBe(`sketch curve ${d.ids[0]} projected onto face side of step ${d.bar}`);
    const shown = (must(d.ops.read("sketch.inspect", {})) as unknown as { wires: { id: string; link: string | null }[] }).wires;
    expect(shown.find((w) => w.id === low)!.link).toBe(r.links[0]!.link);
    // One reference cannot stand for a curve and a face.
    expect(d.no("sketch.repair_link", { link: r.links[0]!.link, ref: { face: d.face } })).toContain(`amend step ${r.feature}`);
  });

  it("keeps a frozen curve where it is, frees a broken one, and lets one go", () => {
    const d = drum([[[-8, 10], [8, 10]], [[-8, 20], [8, 20]], [[-8, 30], [8, 30]]]), s = open(d);
    const r = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face }), [a, b, c] = r.links as [Made["links"][0], Made["links"][0], Made["links"][0]];
    d.run("sketch.freeze_link", { links: [a.link] });
    d.run("sketch.break_link", { link: b.link });
    amend(d, d.bar, { radius: 25 });
    const reach = (id: string) => Math.max(...d.points(s, id).map(round));
    expectClose([a, b, c].map((l) => reach(l.curves[0]!)), [20, 20, 25], 1e-3);
    d.run("sketch.remove_link", { link: c.link });
    expect(d.state().sketches.get(s)!.model.wires!.map((w) => w.id)).toEqual([a.curves[0], b.curves[0]]);
    expect(d.state().steps.filter((x) => x.status !== "ok")).toEqual([]);
    expect(reopened(d.ops).getState().steps.every((x) => x.status === "ok")).toBe(true);
  });

  it("refuses a path that is no placement of what it reads", () => {
    const d = drum([[[-8, 10], [8, 10]]]);
    open(d);
    expect(d.no("sketch.project_to_surface", { curves: [{ ...d.curves[0], path: ["nowhere"] }], face: d.face })).toContain("/curves/0/path");
  });

  it("reads a face and a curve of another component where they stand, seen from the sketch's own", () => {
    const d = drum([[[-8, 10], [8, 10]]]);
    d.run("sketch.finish", {});
    d.run("component.create", { name: "Arm" });
    const arm = d.ops.getState().occurrences!.at(-1)!.id;
    d.run("occurrence.move", { occurrence: arm, translate: [100, 0, 0], axis: [0, 0, 1], angle: 90, move_grounded: true });
    const s = d.sketch("XY", "In the arm"), there = d.ops.getState().occurrences!.find((o) => o.id === arm)!.transform;
    const world = (p: Vec3): Vec3 => [0, 1, 2].map((r) => there[r * 4]! * p[0] + there[r * 4 + 1]! * p[1] + there[r * 4 + 2]! * p[2] + there[r * 4 + 3]!) as unknown as Vec3;
    const wound = d.run("sketch.helix", { face: d.face, turns: 2 });
    const laid = d.run("sketch.project_to_surface", { curves: d.curves, face: d.face, direction: "curve" });
    const cut = d.run("sketch.intersection_curve", { a: { face: d.face }, b: d.curves[0] });
    for (const id of [wound.curve, laid.links[0]!.curves[0]!, ...cut.curves]) for (const p of d.points(s, id)) expect(Math.abs(round(world(p)) - 20), id).toBeLessThan(1e-3);
    expect(Math.min(...d.points(s, laid.links[0]!.curves[0]!).map((p) => world(p)[1]))).toBeGreaterThan(18);
    // Angles count from the arm's own x, which points along y in the design.
    expectClose(world(wound["start"] as Vec3), [0, 20, 0], 1e-6);
  });
});
