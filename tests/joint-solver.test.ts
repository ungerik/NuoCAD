// The joint solver (src/ops/joints/solve.ts) on mechanisms whose answers are known by hand: chains, closed loops, limits,
// what can't be reached, and what is left free.

import { describe, expect, it } from "vitest";
import { applyPoint, IDENTITY_MAT, mulMat, orthonormalised, rotationMat, translationMat, type Mat34 } from "../src/geom/placement.js";
import { angleOf, squared } from "../src/ops/joints/exact.js";
import { cosSin } from "../src/sketch/pattern.js";
import { between, dragged, freedoms, gapOf, holds, limitedValues, settled, within, type JointKind, type Limit, type Link, type Mechanism } from "../src/ops/joints/solve.js";
import type { Vec3 } from "../src/kernel/types.js";
import { expectClose } from "./support.js";

const DEG = Math.PI / 180;
const at = (x: number, y: number, z = 0) => translationMat([x, y, z]);
/** A frame whose z runs along `way`. */
const facing = (p: Vec3, way: "x" | "y" | "z"): Mat34 => mulMat(translationMat(p), way === "z" ? IDENTITY_MAT : way === "x" ? rotationMat([0, 1, 0], Math.PI / 2)! : rotationMat([1, 0, 0], -Math.PI / 2)!);
/** A joint made where the bodies are: `frame` in the world. */
function link(poses: readonly Mat34[], a: number, b: number, kind: JointKind, frame: Mat34, limits: readonly (Limit | null)[] = []): Link {
  const back = (k: number) => { if (k < 0) return frame; const m = poses[k]!, r = [m[0]!, m[4]!, m[8]!, 0, m[1]!, m[5]!, m[9]!, 0, m[2]!, m[6]!, m[10]!, 0], inv = [...r]; for (let i = 0; i < 3; i++) inv[4 * i + 3] = -(r[4 * i]! * m[3]! + r[4 * i + 1]! * m[7]! + r[4 * i + 2]! * m[11]!); return mulMat(inv, frame); };
  return { a, b, kind, fa: back(a), fb: back(b), limits };
}
const values = (m: Mechanism, poses: readonly Mat34[], k: number) => limitedValues(m.links[k]!, between(m.links[k]!, poses));
const sound = (m: Mechanism, poses: readonly Mat34[]) => m.links.every((l) => holds(gapOf(l, poses)));

/** A four-bar: cranks of 20 and 40 on pins 60 apart, and a coupler between them. Body 0 the crank, 1 the coupler, 2 the rocker. */
function fourBar(): Mechanism {
  const crank = 60 * DEG, p: Vec3 = [20 * Math.cos(crank), 20 * Math.sin(crank), 0], q: Vec3 = [60 + 40 * Math.cos(1.9), 40 * Math.sin(1.9), 0];
  const poses = [IDENTITY_MAT, at(p[0], p[1]), at(60, 0)], turn = (a: number, b: number, where: Vec3) => link(poses, a, b, "revolute", translationMat(where));
  return { poses, held: [false, false, false], links: [turn(-1, 0, [0, 0, 0]), turn(0, 1, p), turn(1, 2, q), turn(-1, 2, [60, 0, 0])], size: 60 };
}

describe("freedoms", () => {
  it("counts what each kind of joint leaves", () => {
    for (const [kind, free] of [["rigid", 0], ["revolute", 1], ["slider", 1], ["cylindrical", 2], ["pin_slot", 2], ["planar", 3], ["ball", 3]] as const) {
      const poses = [at(5, 6, 7)];
      expect(freedoms({ poses, held: [false], links: [link(poses, -1, 0, kind, facing([1, 2, 3], "x"))], size: 10 }), kind).toEqual({ all: free, each: [free], repeated: 0 });
    }
    expect(freedoms({ poses: [IDENTITY_MAT], held: [false], links: [], size: 1 })).toMatchObject({ all: 6, each: [6] });
  });

  it("sees that a flat linkage of four pins moves one way, though its equations count less than none", () => {
    // 3 bodies of 6 less 4 pins of 5 is -2: three of the equations repeat the others.
    expect(freedoms(fourBar())).toEqual({ all: 1, each: [1, 1, 1], repeated: 3 });
    const two = fourBar();
    expect(freedoms({ ...two, held: [true, false, false] })).toMatchObject({ all: 0, each: [0, 0, 0] });
  });
});

describe("settled", () => {
  it("turns a crank to an angle and lets the loop follow", () => {
    const m = fourBar(), r = settled(m, [{ link: 0, value: 0, to: 70 * DEG }]);
    expect(r.ok).toBe(true);
    expect(sound(m, r.poses)).toBe(true);
    expectClose(values(m, r.poses, 0), [70 * DEG], 1e-9);
    // The coupler keeps its length, whatever the angles.
    const length = (poses: readonly Mat34[]) => { const a = mulMat(poses[1]!, m.links[1]!.fb), b = mulMat(poses[1]!, m.links[2]!.fa); return Math.hypot(a[3]! - b[3]!, a[7]! - b[7]!); };
    expectClose(length(r.poses), length(m.poses), 1e-9);
    // There and back is where it was: the loop did not jump to its other way round.
    const back = settled({ ...m, poses: r.poses }, [{ link: 0, value: 0, to: 0 }]);
    back.poses.forEach((p, k) => expectClose(p, m.poses[k]!, 1e-7));
  });

  it("closes a slider-crank where the geometry says", () => {
    // A crank of 10, a rod of 30, a piston on x.
    const poses = [IDENTITY_MAT, at(10, 0), at(40, 0)], m: Mechanism = { poses, held: [false, false, false], size: 30, links: [link(poses, -1, 0, "revolute", IDENTITY_MAT), link(poses, 0, 1, "revolute", at(10, 0)), link(poses, 1, 2, "revolute", at(40, 0)), link(poses, -1, 2, "slider", facing([40, 0, 0], "x"))] };
    for (const angle of [30, 90, 200, -45]) {
      const r = settled(m, [{ link: 0, value: 0, to: angle * DEG }]), a = angle * DEG;
      expect(r.ok, String(angle)).toBe(true);
      expectClose(r.poses[2]![3]!, 10 * Math.cos(a) + Math.sqrt(900 - 100 * Math.sin(a) ** 2), 1e-7);
      expect(sound(m, r.poses)).toBe(true);
    }
  });

  it("says where a loop can't follow any further", () => {
    // The rocker of this four-bar can't go round: the crank and the coupler are too short.
    const m = fourBar(), r = settled(m, [{ link: 3, value: 0, to: 170 * DEG }]);
    expect(r.ok).toBe(false);
    expect(sound(m, r.poses)).toBe(true);
    expect(values(m, r.poses, 3)[0]!).toBeLessThan(170 * DEG);
  });

  it("brings a part that is off back by the shortest way, and refuses what can't be", () => {
    const poses = [IDENTITY_MAT], m: Mechanism = { poses, held: [false], links: [link(poses, -1, 0, "slider", facing([0, 0, 0], "x"))], size: 10 };
    const r = settled({ ...m, poses: [mulMat(at(7, 0.3, -0.2), rotationMat([0, 0, 1], 0.05)!)] });
    expect(r.ok).toBe(true);
    expectClose(r.poses[0]!, at(7, 0, 0), 1e-2);
    expect(sound(m, r.poses)).toBe(true);
    // Two pins 10 apart on a body that has them 11 apart.
    const tight: Mechanism = { poses, held: [false], size: 10, links: [link(poses, -1, 0, "ball", IDENTITY_MAT), { ...link(poses, -1, 0, "ball", at(10, 0)), fb: at(11, 0) }] };
    expect(settled(tight)).toMatchObject({ ok: false, poses });
  });
});

describe("dragged", () => {
  const arm = (limits: readonly (readonly (Limit | null)[])[] = [[], []]): Mechanism => {
    const poses = [IDENTITY_MAT, at(50, 0)];
    return { poses, held: [false, false], links: [link(poses, -1, 0, "revolute", IDENTITY_MAT, limits[0]), link(poses, 0, 1, "revolute", at(50, 0), limits[1])], size: 50 };
  };

  it("takes an arm's tip where it can go, and as near as it gets where it can't", () => {
    const m = arm(), reach = dragged(m, { body: 1, point: [30, 0, 0], to: [20, 60, 0] });
    expect(reach).toMatchObject({ ok: true, held: [] });
    expectClose(applyPoint(reach.poses[1]!, [30, 0, 0]), [20, 60, 0], 1e-7);
    expect(sound(m, reach.poses)).toBe(true);
    // 80 long at most: a target 200 away is missed by 120, straight toward it, and both joints hold it back.
    const far = dragged(m, { body: 1, point: [30, 0, 0], to: [120, 160, 0] });
    expectClose(far.left.mm, 120, 1e-4);
    expectClose(applyPoint(far.poses[1]!, [30, 0, 0]), [48, 64, 0], 1e-2);
    expect(far.held.map((h) => h.link).sort()).toEqual([0, 1]);
    // Out of its plane it goes nowhere.
    const up = dragged(m, { body: 1, point: [30, 0, 0], to: [80, 0, 25] });
    expectClose(up.left.mm, 25, 1e-6);
    expect(sound(m, up.poses)).toBe(true);
  });

  it("folds an arm that is stretched out straight", () => {
    const m = arm(), r = dragged(m, { body: 1, point: [30, 0, 0], to: [40, 0, 0] });
    expectClose(applyPoint(r.poses[1]!, [30, 0, 0]), [40, 0, 0], 1e-6);
    expect(sound(m, r.poses)).toBe(true);
  });

  it("stops at a limit and names it", () => {
    const m = arm([[[-30 * DEG, 30 * DEG]], [[0, 0]]]), r = dragged(m, { body: 1, point: [30, 0, 0], to: [0, 80, 0] });
    expectClose(values(m, r.poses, 0), [30 * DEG], 1e-7);
    expectClose(r.left.mm, 2 * 80 * Math.sin(30 * DEG), 1e-4);
    expect(r.held).toContainEqual({ link: 0, limit: 0 });
  });

  it("slides where that is enough and turns only where it is not", () => {
    const poses = [IDENTITY_MAT], flat: Mechanism = { poses, held: [false], links: [link(poses, -1, 0, "planar", IDENTITY_MAT)], size: 20 };
    const r = dragged(flat, { body: 0, point: [10, 5, 0], to: [13, 9, 0] });
    expectClose(r.poses[0]!, at(3, 4, 0), 1e-9);
    const rail: Mechanism = { poses, held: [false], links: [link(poses, -1, 0, "cylindrical", facing([0, 0, 0], "x"))], size: 20 };
    const both = dragged(rail, { body: 0, point: [0, 10, 0], to: [6, 0, 10] });
    expectClose(applyPoint(both.poses[0]!, [0, 10, 0]), [6, 0, 10], 1e-7);
    expectClose(values(rail, both.poses, 0), [-Math.PI / 2, 6].map((x, i) => (i ? x : values(rail, both.poses, 0)[0]!)), 1e-7);
    expectClose(Math.abs(values(rail, both.poses, 0)[0]!), Math.PI / 2, 1e-7);
  });

  it("moves a whole body to a pose as far as its joint allows", () => {
    const poses = [IDENTITY_MAT], m: Mechanism = { poses, held: [false], links: [link(poses, -1, 0, "revolute", facing([0, 0, 0], "z"))], size: 10 };
    const r = dragged(m, { body: 0, pose: mulMat(at(0, 0, 4), rotationMat([0, 0, 1], 2)!) });
    expectClose(values(m, r.poses, 0), [2], 1e-6);
    expectClose(r.left.mm, 4, 1e-6);
    expect(r.held).toMatchObject([{ link: 0, limit: null }]);
  });

  it("drives a closed loop by any of its bodies, and keeps it closed", () => {
    const m = fourBar(), tip = m.links[2]!.fb, p: Vec3 = [tip[3]!, tip[7]!, tip[11]!], was = applyPoint(m.poses[2]!, p);
    const r = dragged(m, { body: 2, point: p, to: [was[0] - 8, was[1] - 3, 0] });
    expect(sound(m, r.poses)).toBe(true);
    // The pin stays 40 from the rocker's own.
    const now = applyPoint(r.poses[2]!, p);
    expectClose(Math.hypot(now[0] - 60, now[1]), 40, 1e-8);
    expect(now[0]).toBeLessThan(was[0] - 5);
  });
});

it("reads an angle a full turn on where its limits are there", () => {
  expectClose(within(-90 * DEG, [0, 300 * DEG], "angle"), 270 * DEG);
  expectClose(within(-90 * DEG, null, "angle"), -90 * DEG);
  expectClose(within(10 * DEG, [350 * DEG, 380 * DEG], "angle"), 370 * DEG);
  expect(within(-5, [0, 10], "distance")).toBe(-5);
});

describe("the solver's own arc tangent and turns", () => {
  it("agrees with Math's, half turns and quarter turns included", () => {
    for (let k = -4000; k <= 4000; k++) {
      const a = k * 0.0173 + (k % 7) * 1e-9, [c, s] = cosSin(a);
      expectClose(angleOf(3 * s, 3 * c), Math.atan2(s, c), 9e-16);
    }
    for (const [y, x] of [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, -1], [1e-12, -1], [1e-300, 1]] as const) expectClose(angleOf(y, x), Math.atan2(y, x), 5e-16);
    expect(angleOf(0, 0)).toBe(0);
  });

  it("square a rotation up as the placements' own way does", () => {
    const m = mulMat(rotationMat([1, 2, 3], 0.7, [4, 5, 6])!, translationMat([1, 1, 1])).map((v, i) => (i % 4 === 3 ? v : v * (1 + i * 1e-6))) as unknown as Mat34;
    squared(m).forEach((v, i) => expectClose(v, orthonormalised(m)[i]!, 1e-15));
  });
});
