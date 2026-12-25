// solid.coil (upstream crates/engine/src/cmd/features_more.rs coil and crates/doc/src/eval.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e): a section wound about an axis, called through PilotCadOps as an agent would.
// Oracle values are the measures upstream's kernel cases record (tests/kernel-cases/sweeps).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { coilSweep, movedCoil, type CoilParams } from "../src/ops/coil.js";
import { add, cross, dot } from "../src/geom/vec3.js";
import type { Vec3 } from "../src/kernel/types.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const coil = (ops: PilotCadOps, params: CoilParams) => ops.solid.coil(params, meta(ops, "a coil"));

function cylinder(ops: PilotCadOps, r: number, z0: number, h: number, name: string) {
  must(ops.sketch.create({ plane: { origin: [0, 0, z0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: h, name }, meta(ops, "a cylinder")));
}

describe("solid.coil makes a body", () => {
  it("a square wire outside the diameter, left-handed: upstream's volume and box, a face a side and turn", () => {
    const ops = new PilotCadOps(kernel, solver);
    const r = must(coil(ops, { diameter: 40, revolutions: 5, pitch: 8, section: "square", section_size: 4, section_position: "outside", clockwise: true }));
    expect(r.created_bodies).toEqual(["Body1"]);
    const m = measured(ops, "Body1");
    expect(rel(m.volume_mm3!, 11058.40614063607)).toBeLessThan(1e-6);
    expectClose(m.bbox.min, [-24, -24, -2], 1e-3);
    expectClose(m.bbox.max, [24, 24, 42], 1e-3);
    expect(r.faces!.map((f) => f.role).filter((x) => x === "start" || x === "end" || x.startsWith("side:outer")).sort()).toEqual(["end", "side:outer", "side:outer#2", "side:outer#3", "side:outer#4", "side:outer#5", "start"]);
  });

  it("two of revolutions, height and pitch give the third, by an expression too; an overall height counts the wire", () => {
    const volume = (p: Partial<CoilParams>) => {
      const ops = new PilotCadOps(kernel, solver);
      must(coil(ops, { diameter: 20, section_size: 3, ...p }));
      return measured(ops, "Body1");
    };
    const a = volume({ revolutions: 2, pitch: 5 });
    // Pappus along the helix's own angle: a round wire's volume is its section times the axis-plane sweep, 2πr a turn.
    expect(rel(a.volume_mm3!, Math.PI * 2.25 * 2 * Math.PI * 10 * 2)).toBeLessThan(1e-6);
    for (const p of [{ height: 10, pitch: 5 }, { revolutions: "1 + 1", height: "1 cm" }, { revolutions: 2, height: 13, height_measure: "overall" }] as Partial<CoilParams>[]) expect(rel(volume(p).volume_mm3!, a.volume_mm3!)).toBeLessThan(1e-9);
    expectClose([a.bbox.min[2], a.bbox.max[2]], [-1.5, 11.5], 1e-3);
    // Ends square to the wire lean with it, so they reach less far along the axis: by the pitch and by the diameter the
    // section's middle runs on. The coil is as tall as asked all the same.
    for (const p of [{ section_position: "center" }, { section: "square", section_position: "inside" }, { section: "triangle", section_position: "outside" }] as Partial<CoilParams>[]) {
      const { bbox } = volume({ height: 20, pitch: 12, height_measure: "overall", end_cut: "square", ...p });
      expectClose(bbox.max[2] - bbox.min[2], 20, 1e-5);
    }
  });

  it("stands on its base along any axis, and winds down for a negative pitch or a reversed axis", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(coil(ops, { base: [5, 6, 7], axis: "X", diameter: 20, section_size: 2, revolutions: 2, pitch: 4, name: "Along X" }));
    const x = measured(ops, "Along X");
    expectClose([x.bbox.min[0], x.bbox.max[0]], [4, 14], 1e-3);
    must(coil(ops, { axis: [0, 0, 2], reversed: true, diameter: 20, section_size: 2, revolutions: 2, pitch: 4, name: "Down" }));
    must(coil(ops, { diameter: 20, section_size: 2, revolutions: 2, pitch: -4, name: "Negative" }));
    for (const n of ["Down", "Negative"]) expectClose([measured(ops, n).bbox.min[2], measured(ops, n).bbox.max[2]], [-9, 1], 1e-3);
  });

  it("starts at its start angle, and a turned frame keeps it there", () => {
    const at = (p: CoilParams) => {
      const s = coilSweep(p as never);
      return { p: add(s.frame.origin, s.frame.xDir, 10), axis: s.axis.direction, x: s.frame.xDir };
    };
    const p: CoilParams = { diameter: 20, section_size: 2, revolutions: 2, pitch: 4, start_angle: 30 };
    expectClose(at(p).p, [10 * Math.cos(Math.PI / 6), 5, 0], 1e-9);
    const turn = (v: Vec3): Vec3 => [-v[1], v[0], v[2]], tip = (v: Vec3): Vec3 => [v[2], v[0], v[1]];
    for (const dir of [turn, tip]) {
      const q = { ...p, ...movedCoil(p as never, (v) => add(dir(v), [1, 2, 3]), dir) } as CoilParams;
      expectClose(at(q).p, add(dir(at(p).p), [1, 2, 3]), 1e-6);
      expectClose(at(q).axis, dir(at(p).axis), 1e-9);
      expect(dot(cross(at(q).axis, at(q).x), cross(at(q).axis, at(q).x))).toBeCloseTo(1, 9);
    }
  });
});

describe("solid.coil on the bodies there are", () => {
  it("intersects a cylinder: upstream's volume", () => {
    const ops = new PilotCadOps(kernel, solver);
    cylinder(ops, 25, -2, 40, "Core");
    must(coil(ops, { diameter: 40, revolutions: 4, pitch: 8, section_size: 3, operation: "intersect" }));
    expect(rel(measured(ops, "Core").volume_mm3!, 3553.057584392169)).toBeLessThan(1e-6);
  });

  it("joins a worm's thread to its shaft: upstream's volume, one body", () => {
    const ops = new PilotCadOps(kernel, solver);
    cylinder(ops, 15, 0, 40, "Shaft");
    must(coil(ops, { base: [0, 0, 2], diameter: 30.8, height: 36, pitch: 9, section: "square", section_size: 4, section_position: "inside", clockwise: true, operation: "join" }));
    expect(rel(measured(ops, "Shaft").volume_mm3!, 28885.562148990564)).toBeLessThan(1e-5);
    expect([...ops.getState().bodies].map((b) => b.name)).toEqual(["Shaft"]);
  });

  it("cuts a groove in a bore: upstream's volume; amended, undone and read back it is the same", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [30, 30], distance: 12, name: "Nut" });
    must(ops.solid.hole({ position: [15, 15, 12], diameter: 8.2 }, meta(ops, "a bore")));
    const before = measured(ops, "Nut").volume_mm3!;
    const params: CoilParams = { base: [15, 15, 1], diameter: 10, height: 10, pitch: 1.5, section: "square", section_size: 0.9, section_position: "inside", operation: "cut", targets: ["Nut"] };
    const c = must(coil(ops, params));
    expect(rel(measured(ops, "Nut").volume_mm3!, 10011.900066920465)).toBeLessThan(1e-5);
    must(ops.amend(c.feature!, { height: null, revolutions: 2 }, meta(ops, "two turns")));
    const two = measured(ops, "Nut").volume_mm3!;
    expect(rel(before - two, ((before - 10011.900066920465) * 2) / (10 / 1.5))).toBeLessThan(1e-4);
    expect(refused(ops.amend(c.feature!, { section_size: 9 }, meta(ops, "too large")), "BadParams").what).toMatch(/reaches the coil's axis/);
    must(ops.undo(meta(ops, "back")));
    expect(rel(measured(ops, "Nut").volume_mm3!, 10011.900066920465)).toBeLessThan(1e-5);
  });
});

describe("solid.coil amends refused", () => {
  // As a pipe's: landed, each of these would fail the coil's step on replay and take its body away.
  it("to a body no one holds, one made after it, a name another body holds or no name, leaving the coil as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    const c = must(coil(ops, { diameter: 20, section_size: 2, revolutions: 2, pitch: 4, name: "Spring" }));
    box(ops, { p0: [100, 0], p1: [110, 10], name: "Later" });
    const rev = ops.getState().revision;
    for (const [change, why] of [
      [{ operation: "join", targets: ["Nope"] }, /\/targets\/0 must be a body of the design/],
      [{ operation: "join", targets: ["Later"] }, /a body made before step/],
      [{ name: "Later" }, /a name no other body uses/],
      [{ name: null }, /a body keeps a name/],
    ] as const) expect(refused(ops.amend(c.feature!, change, meta(ops, "a wrong amend")), "BadParams").what).toMatch(why);
    expect(ops.getState().revision).toBe(rev);
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Later", "Spring"]);
    // The wire's section times the circle its middle runs, twice round (Pappus).
    expect(rel(measured(ops, "Spring").volume_mm3!, Math.PI * 2 * Math.PI * 10 * 2)).toBeLessThan(1e-6);
  });
});

describe("a coil given its turns, height and pitch (upstream #34380)", () => {
  it("builds when the height is the turns times the pitch, and keeps the two", () => {
    const ops = new PilotCadOps(kernel, solver);
    const held = (step: string) => ops.foldedSteps().find((s) => s.stepId === step)!.params;
    for (const [height, more] of [[20, {}], ["2 cm", {}], [20, { height_measure: "center_line" }]] as const) {
      const c = must(ops.execute("solid.coil", { diameter: 20, revolutions: 4, pitch: 5, height, section_size: 2, name: `C${ops.entries().length}`, ...more }, meta(ops, "a coil"))).feature;
      expect(held(c)).toMatchObject({ revolutions: 4, pitch: 5 });
      expect(Object.keys(held(c)).filter((k) => k.startsWith("height"))).toEqual([]);
      must(ops.amend(c, { height: 20 }, meta(ops, "the height it has")));
      expect(held(c)).not.toHaveProperty("height");
      expect(refused(ops.amend(c, { height: 30 }, meta(ops, "another height")), "BadParams").what).toMatch(/must be 20 mm/);
    }
  });
});

describe("solid.coil refuses what it cannot make", () => {
  const p: CoilParams = { diameter: 20, section_size: 2, revolutions: 2, pitch: 4 };
  it.each([
    ["no pitch and no height", { pitch: undefined }, /two of revolutions, height and pitch/],
    ["all three, when they disagree", { height: 30 }, /\/height must be 8 mm, `revolutions` 2 times `pitch` 4 mm.*give two of/],
    ["all three with an overall height", { height: 10, height_measure: "overall" }, /give two of revolutions, height and pitch/],
    ["a section that reaches the axis", { section_size: 25 }, /reaches the coil's axis/],
    ["too many turns", { revolutions: 201 }, /at most 200 turns/],
    ["too many turns for a boolean", { revolutions: 101, operation: "cut" }, /at most 100 turns/],
    ["no turns", { revolutions: 0 }, /more than 0 revolutions/],
    ["a height and a pitch that wind apart", { revolutions: undefined, height: 8, pitch: -4 }, /height and pitch wind the same way/],
    ["an overall height no larger than the wire", { revolutions: undefined, height: 2, height_measure: "overall" }, /more than the section's own size/],
    ["a height's measure without a height", { height_measure: "overall" }, /absent without height/],
    ["an overall height of square ends without the pitch", { pitch: undefined, height: 9, height_measure: "overall", end_cut: "square" }, /give pitch instead of revolutions/],
    ["an unknown section", { section: "hexagon" }, /circular, square or triangle/],
    ["the older name of revolutions", { turns: 3 }, /give the number of turns as revolutions/],
    ["an axis from an edge", { axis: { edge: { step: "s", role: "side:a" } } }, /not ported yet; give base and axis/],
    ["targets for a new body", { targets: ["Body1"] }, /absent for a new body/],
  ])("%s", (_, change, why) => {
    const ops = new PilotCadOps(kernel, solver);
    expect(refused(ops.execute("solid.coil", { ...p, ...change } as Record<string, unknown>, meta(ops, "a wrong coil")), "BadParams").what).toMatch(why);
    expect(ops.entries()).toHaveLength(0);
  });

  it("measures a round wire's area: its circumference times its length, and the two ends", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(coil(ops, { diameter: 16, section_size: 1.6, pitch: 4.15, revolutions: 3, end_cut: "square", name: "Spring" }));
    expect(rel(measured(ops, "Spring").area_mm2, 2 * Math.PI * 0.8 * 3 * Math.hypot(16 * Math.PI, 4.15) + 2 * Math.PI * 0.64)).toBeLessThan(5e-7);
  });

  it("measures a joined round wire, whose merged walls lie on trimmed surfaces", () => {
    const ops = new PilotCadOps(kernel, solver);
    cylinder(ops, 10, -5, 19, "Shaft");
    must(coil(ops, { base: [0, 0, 1], diameter: 20, section_size: 2, revolutions: 3, pitch: 3, operation: "join" }));
    // The wire's half outside the shaft: a half disc of radius 1, its centroid 4/3π outside the shaft's surface.
    expect(rel(measured(ops, "Shaft").volume_mm3! - Math.PI * 100 * 19, 3 * 2 * Math.PI * (10 + 4 / (3 * Math.PI)) * (Math.PI / 2))).toBeLessThan(1e-5);
  });

  it("turns that touch, as upstream does; a pitch just past the wire builds", () => {
    const ops = new PilotCadOps(kernel, solver);
    const square: CoilParams = { diameter: 20, section_size: 2, section: "square", end_cut: "square", revolutions: 3, pitch: 2.0005 };
    const r = coil(ops, square);
    expect(r.ok ? "" : JSON.stringify(r.error)).toMatch(/runs into itself/);
    must(coil(ops, { ...square, pitch: 2.002 }));
  });

  it("a last turn that runs into the first, wherever the wire starts", () => {
    // A little less than a turn, by a square cut wire as wide as these reaches round to its start. At 180° its angle
    // about the axis passes from 180° to -180° inside the section.
    for (const p of [{ diameter: 6, section_size: 4, pitch: 3, revolutions: 0.99 }, { diameter: 20, section_size: 6, pitch: 5, revolutions: 0.997 }] as const) {
      for (const start_angle of [0, 90, 180, 270]) {
        const r = coil(new PilotCadOps(kernel, solver), { ...p, start_angle, end_cut: "square" });
        expect(r.ok ? `built at ${start_angle}` : JSON.stringify(r.error)).toMatch(/runs into itself/);
      }
    }
  });

  it("but not a last turn that stops short of it, however wide the wire", () => {
    // The wire reaches round to where it started, but at the pitch of 1 mm the parts that would meet are close to the
    // axis, where they span 0.053 rad at the most: less than the 0.063 rad (0.99 turns) or 0.082 rad (0.987) left.
    const wide: CoilParams = { diameter: 6, section_size: 4, pitch: 1, end_cut: "square", start_angle: 180 };
    for (const revolutions of [0.987, 0.99]) {
      const ops = new PilotCadOps(kernel, solver);
      must(coil(ops, { ...wide, revolutions }));
      expect(rel(measured(ops, "Body1").volume_mm3!, Math.PI * 4 * Math.hypot(6 * Math.PI, 1) * revolutions)).toBeLessThan(1e-4);
    }
    const r = coil(new PilotCadOps(kernel, solver), { ...wide, revolutions: 0.995 });
    expect(r.ok ? "built" : JSON.stringify(r.error)).toMatch(/runs into itself/);
  });

  it("turns of a large coil that overlap by a fraction of a µm", () => {
    // 0.19 µm of overlap on a wire 500 mm thick: less than chords of a five-hundredth of a quarter turn cut off.
    const large: CoilParams = { diameter: 614, section_size: 500, pitch: 517.987, revolutions: 2, end_cut: "square" };
    const r = coil(new PilotCadOps(kernel, solver), large);
    expect(r.ok ? "built" : JSON.stringify(r.error)).toMatch(/runs into itself/);
    must(coil(new PilotCadOps(kernel, solver), { ...large, pitch: 518.1 }));
  });
});
