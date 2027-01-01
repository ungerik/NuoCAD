// The kernel's helical sweep (the kernel's screwSweep), against upstream's oracles in tests/kernel-cases/sweeps at
// b01cd9515700fedc2f2bc2051b472dc93859d65e and against its closed form.

import { describe, expect, it } from "vitest";
import type { Frame, ProfileLoop, Vec2 } from "../src/kernel/types.js";
import { KernelFailure } from "../src/kernel/types.js";
import { kernel } from "./support.js";

/** The half-plane through the z axis: section x is the radius, y the height. */
const AXIAL: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const Z = { origin: [0, 0, 0], direction: [0, 0, 1] } as const;
const circle = (r: number, at: Vec2): ProfileLoop => ({ segments: [{ kind: "circle", center: at, r, curveId: "c" }] });
const polygon = (pts: readonly Vec2[]): ProfileLoop => ({ segments: pts.map((from, i) => ({ kind: "line" as const, from, to: pts[(i + 1) % pts.length]!, curveId: `w${i + 1}` })) });
const square = (r: number, h: number) => polygon([[r - h, -h], [r + h, -h], [r + h, h], [r - h, h]]);
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const said = (f: () => unknown) => { try { f(); } catch (e) { expect(e).toBeInstanceOf(KernelFailure); return String((e as Error).message); } return "no failure"; };

describe("screwSweep", () => {
  it("sweeps a round wire into a spring (helical 4 mm wire on a 20 mm radius, 3 turns)", () => {
    const made = kernel.take({ op: "screwSweep", section: circle(2, [20, 0]), frame: AXIAL, axis: Z, pitch: 8, turns: 3 });
    const m = kernel.take({ op: "measure", body: made.body });
    expect(rel(m.volume_mm3!, 4737.410112522892)).toBeLessThan(1e-6);
    expect(rel(m.area_mm2!, 4767.351236008563)).toBeLessThan(1e-5);
    expect(m.center_of_mass![2]).toBeCloseTo(12, 5);
    expect(m.bbox.min.map((x) => +x.toFixed(3))).toEqual([-22, -22, -2]);
    expect(m.bbox.max.map((x) => +x.toFixed(3))).toEqual([22, 22, 26]);
    expect(made.topology.faces.map((f) => f.role).sort()).toEqual(["end", "side:c", "side:c#2", "side:c#3", "start"]);
  });

  it("winds the other way with a negative pitch about the turned-over axis, the mirror image", () => {
    const right = kernel.take({ op: "measure", body: kernel.take({ op: "screwSweep", section: square(22, 2), frame: AXIAL, axis: Z, pitch: 8, turns: 5 }).body });
    const left = kernel.take({ op: "measure", body: kernel.take({ op: "screwSweep", section: square(22, 2), frame: AXIAL, axis: { origin: [0, 0, 0], direction: [0, 0, -1] }, pitch: -8, turns: 5 }).body });
    for (const m of [right, left]) {
      expect(rel(m.volume_mm3!, 11058.40614063607)).toBeLessThan(1e-6);
      expect(m.bbox.min[2]).toBeCloseTo(-2, 5);
      expect(m.bbox.max[2]).toBeCloseTo(42, 5);
    }
    expect(right.center_of_mass![1]).toBeCloseTo(-left.center_of_mass![1], 6);
  });

  it("sweeps arcs, and part of a turn", () => {
    // A half disc of radius 2 with its flat side toward the axis: Pappus, a third of a turn, off a tilted axis.
    const loop: ProfileLoop = { segments: [
      { kind: "line", from: [10, 2], to: [10, -2], curveId: "flat" },
      { kind: "arc", from: [10, -2], to: [10, 2], center: [10, 0], mid: [12, 0], ccw: true, curveId: "bow" },
    ] };
    const made = kernel.take({ op: "screwSweep", section: loop, frame: AXIAL, axis: Z, pitch: 30, turns: 1 / 3 });
    const centre = 10 + (4 * 2) / (3 * Math.PI);
    expect(rel(kernel.take({ op: "measure", body: made.body }).volume_mm3!, (2 * Math.PI * centre * 2 * Math.PI) / 3)).toBeLessThan(1e-6);
    expect(made.topology.faces.map((f) => f.role).sort()).toEqual(["end", "side:bow", "side:flat", "start"]);
  });

  it("refuses what sweeps no solid, by reason", () => {
    expect(said(() => kernel.take({ op: "screwSweep", section: square(1, 2), frame: AXIAL, axis: Z, pitch: 8, turns: 2 }))).toContain("crosses the axis");
    expect(said(() => kernel.take({ op: "screwSweep", section: square(10, 2), frame: AXIAL, axis: Z, pitch: 3.9, turns: 2 }))).toContain("runs into itself");
    expect(said(() => kernel.take({ op: "screwSweep", section: square(10, 2), frame: AXIAL, axis: Z, pitch: 4, turns: 2 }))).toContain("runs into itself");
    expect(said(() => kernel.take({ op: "screwSweep", section: square(10, 2), frame: AXIAL, axis: Z, pitch: 0, turns: 1 }))).toContain("runs into itself");
    expect(said(() => kernel.take({ op: "screwSweep", section: square(10, 2), frame: AXIAL, axis: Z, pitch: 5, turns: 1000 }))).toContain("at most 200");
    // Less than a turn cannot reach itself.
    expect(kernel.take({ op: "measure", body: kernel.take({ op: "screwSweep", section: square(10, 2), frame: AXIAL, axis: Z, pitch: 1, turns: 0.5 }).body }).volume_mm3).toBeGreaterThan(400);
  });

  it("sees turns overlap by less than a coarse chord of the wire cuts off", () => {
    // A 4 mm round wire of radius 3 at pitch 4.093: its turns are 3.99918 mm apart in the plane square to the wire,
    // 0.8 µm less than the wire is thick. A section in 64 chords is 2.4 µm thinner there than the wire.
    const lead = 4.093 / (2 * Math.PI * 3), n = Math.hypot(1, lead);
    const across: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, -lead / n, 1 / n], normal: [0, -1 / n, -lead / n] };
    expect(said(() => kernel.take({ op: "screwSweep", section: circle(2, [3, 0]), frame: across, axis: Z, pitch: 4.093, turns: 2 }))).toContain("runs into itself");
    expect(kernel.take({ op: "measure", body: kernel.take({ op: "screwSweep", section: circle(2, [3, 0]), frame: across, axis: Z, pitch: 4.11, turns: 2 }).body }).volume_mm3).toBeGreaterThan(0);
  });
});

describe("meets", () => {
  it("tells helical bodies apart by their boxes", () => {
    // 60 and 30 turns 100 mm apart. That their distance is not searched, which takes over three seconds and grows with the
    // product of the turns, tests/kernel-module/sweeps.check.ts counts.
    const far: Frame = { ...AXIAL, origin: [100, 0, 0] };
    const a = kernel.take({ op: "screwSweep", section: circle(1, [10, 0]), frame: AXIAL, axis: Z, pitch: 3, turns: 60 }).body, b = kernel.take({ op: "screwSweep", section: circle(1, [10, 0]), frame: far, axis: { ...Z, origin: [100, 0, 0] }, pitch: 3, turns: 30 }).body;
    expect(kernel.take({ op: "meets", a, b })).toBe(false);
    expect(kernel.take({ op: "meets", a, b: a })).toBe(true);
  });
});
