// Where a curve goes through a plane (src/sketch/throughPlane.ts): every crossing in order, touches, ends on the plane, and
// which crossing is the one chosen earlier once the curve has changed. The numbers are worked out by hand.

import { describe, expect, it } from "vitest";
import type { Frame, Vec3 } from "../src/kernel/types.js";
import { chosenThrough, roundPieces, sameThrough, straight, throughPlane, type Course, type Through, type ThroughRecord } from "../src/sketch/throughPlane.js";

/** The plane z = `h`. */
const level = (h: number): Frame => ({ origin: [0, 0, h], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
const open = (pieces: Course["pieces"], through: string[] = []): Course => ({ pieces, closed: false, through });
/** A zigzag over x whose corners are at these heights. */
const zigzag = (...z: number[]): Course => open(z.slice(1).map((b, i) => straight([i * 10, 0, z[i]!], [(i + 1) * 10, 0, b])), z.map((_, i) => `p${i}`));
const flipped = (c: Course): Course => ({ ...c, pieces: [...c.pieces].reverse().map((p) => ({ points: [...p.points].reverse(), ...(p.weights ? { weights: [...p.weights].reverse() } : {}) })), through: [...c.through].reverse() });
const xs = (t: readonly Through[]) => t.map((x) => Number(x.at[0].toFixed(6)));
const ways = (t: readonly Through[]) => t.map((x) => x.way);
const record = (c: Course, f: Frame, index: number): ThroughRecord => ({ index, all: throughPlane(c, f), through: c.through });
const circle = (r: number): Course => ({ pieces: roundPieces([0, 0, 0], [0, -1, 0], [r, 0, 0]), closed: true, through: [] });

describe("throughPlane", () => {
  it("finds every crossing of a run of pieces once, in order, with its way", () => {
    const t = throughPlane(zigzag(-1, 1, -1, 1), level(0));
    expect(xs(t)).toEqual([5, 15, 25]);
    expect(ways(t)).toEqual([1, -1, 1]);
    // Corners that lie on the plane: gone through once, touched once, and an end.
    const c = throughPlane(zigzag(-1, 0, 1, 0, 1, 0), level(0));
    expect(xs(c)).toEqual([10, 30, 50]);
    expect(ways(c)).toEqual([1, 0, -1]);
    expect(throughPlane(zigzag(1, 2), level(0))).toEqual([]);
    expect(() => throughPlane(zigzag(1, 0, 0), level(0))).toThrow(/lies in the sketch's plane/);
  });

  it("is exact on arcs and circles, and takes a touch as one place", () => {
    const t = throughPlane(circle(10), level(6));
    expect(t).toHaveLength(2);
    for (const x of t) expect(Math.abs(x.at[0])).toBeCloseTo(8, 12);
    expect(throughPlane(circle(10), level(10))).toMatchObject([{ way: 0 }]);
    // Nearer than can be told from a touch, on either side.
    for (const off of [1e-9, -1e-9]) expect(throughPlane(circle(10), level(10 + off))).toMatchObject([{ way: 0 }]);
    expect(throughPlane(circle(10), level(10 - 1e-4))).toHaveLength(2);
    expect(throughPlane(circle(10), level(10.001))).toEqual([]);
    // Arcs of any sweep end where they should, and stay round.
    for (const deg of [1, 89, 90, 91, 180, 200, 270, 359]) {
      const a = (deg * Math.PI) / 180, end: Vec3 = [10 * Math.cos(a), 10 * Math.sin(a), 0], pieces = roundPieces([0, 0, 0], [0, 0, 1], [10, 0, 0], end);
      expect(pieces).toHaveLength(Math.ceil(deg / 90 - 1e-9));
      const last = pieces.at(-1)!;
      last.points.at(-1)!.forEach((v, i) => expect(v).toBeCloseTo(end[i]!, 9));
      const [p, q, r] = last.points as [Vec3, Vec3, Vec3], w = last.weights![1]!;
      const mid = [0, 1].map((i) => (p[i]! + 2 * w * q[i]! + r[i]!) / (2 + 2 * w));
      expect(Math.hypot(...mid)).toBeCloseTo(10, 9);
    }
  });

  it("misses no narrow pair of crossings between samples", () => {
    // A cubic that dips 1e-5 below the plane near its middle.
    const dip: Course = open([{ points: [[0, 0, 1], [10, 0, -1 / 3 - 1e-5], [20, 0, -1 / 3 - 1e-5], [30, 0, 1]] }]);
    const t = throughPlane(dip, level(0));
    expect(ways(t)).toEqual([-1, 1]);
    expect(t[1]!.at[0] - t[0]!.at[0]).toBeLessThan(0.2);
  });
});

describe("sameThrough", () => {
  const was = record(zigzag(-1, 1, -1, 1), level(0), 1);
  const same = (c: Course, f = level(0), r = was) => sameThrough(r, c, throughPlane(c, f));

  it("keeps the number along the curve as the curve and the plane move", () => {
    expect(same(zigzag(-3, 1, -2, 5))).toBe(1);
    expect(same(zigzag(-1, 1, -1, 1), level(0.4))).toBe(1);
  });

  it("follows a curve that runs the other way, known by its points or by its places", () => {
    const back = flipped(zigzag(-3, 1, -2, 5)), one = record(zigzag(-1, 1, -1, 1), level(0), 0);
    expect(same(back, level(0), one)).toBe(2);
    expect(same({ ...flipped(zigzag(-1, 1, -1, 1)), through: [] }, level(0), one)).toBe(2);
    // Moved as well, and nothing to know its direction by: two of four would do, so that it can't be told is said.
    const two = { ...record(zigzag(-1, 1, -3), level(0), 0), through: [] };
    expect(() => same({ ...flipped(zigzag(1, -2, 4)), through: [] }, level(0), two)).toThrow(/other way/);
    // Unless the chosen one is where it was, and goes the same way through.
    expect(same({ ...flipped(zigzag(1, -1, 4)), through: [] }, level(0), two)).toBe(1);
  });

  it("keeps the middle one of a curve drawn the other way or mirrored, and moved, as it is the middle one in both", () => {
    const w = { ...was, through: [] }, c = { ...zigzag(3, -1, 2, -5), through: [] };
    expect(same(c, level(0), w)).toBe(1);
    expect(() => same(c, level(0), { ...w, index: 0 })).toThrow(/other way/);
  });

  it("takes no other crossing for one that is lost, and names what there is", () => {
    expect(() => same(zigzag(1, 2, 3, 4))).toThrow(/no longer crosses/);
    expect(() => same(zigzag(-3, 1, 2, 3))).toThrow(/once now and did 3 times.*`crossing` or `near` \(1 at \[7.5, 0\]\)/);
    // One more crossing at its start, and the chosen one is where it was.
    const more: Course = open([straight([-10, 0, 1], [0, 0, -1]), ...zigzag(-1, 1, -1, 1).pieces]);
    expect(same(more)).toBe(2);
  });

  it("takes no neighbour for the chosen one where one crossing went and another came", () => {
    // Crossings at 5, 12.5, 27.5, 35; then the first goes and one comes at the end.
    const w = (index: number) => record(zigzag(-1, 1, -3, 1, -1), level(0), index), next = zigzag(1, 1, -3, 1, -1, 1), moved = zigzag(1, 1, -3, 2, -1, 1);
    expect(xs(throughPlane(next, level(0)))).toEqual([12.5, 27.5, 35, 45]);
    expect([1, 2, 3].map((i) => same(next, level(0), { ...w(i), through: [] }))).toEqual([0, 1, 2]);
    // The one that went is no other, though there are four again.
    expect(() => same(next, level(0), { ...w(0), through: [] })).toThrow(/not where it was.*`crossing` or `near`/);
    // The chosen one moved, and the one that stayed says how the numbers go.
    expect(xs(throughPlane(moved, level(0)))).toEqual([12.5, 26, 36.666667, 45]);
    expect(same(moved, level(0), { ...w(2), through: [] })).toBe(1);
    // All moved as one by the distance between two of them: each keeps its number.
    const on: Course = { ...zigzag(-1, 1, -3, 1, -1), pieces: zigzag(-1, 1, -3, 1, -1).pieces.map((p) => ({ points: p.points.map((q): Vec3 => [q[0] + 7.5, q[1], q[2]]) })) };
    expect(same(on, level(0), w(1))).toBe(1);
  });

  it("knows the side of a closed curve whose start passes a crossing", () => {
    const right = (h: number) => throughPlane(circle(10), level(h)).findIndex((x) => x.at[0] > 0);
    const r = record(circle(10), level(6), right(6));
    expect(right(6)).not.toBe(right(-6));
    expect(same(circle(10), level(-6), r)).toBe(right(-6));
  });
});

describe("chosenThrough", () => {
  const all = throughPlane(zigzag(-1, 1, -1, 1), level(0));
  it("needs a choice only where there is one", () => {
    expect(chosenThrough(throughPlane(zigzag(-1, 1), level(0)), undefined, undefined)).toBe(0);
    expect(() => chosenThrough(all, undefined, undefined)).toThrow(/3 times: choose one.*1 at \[5, 0\], 2 at \[15, 0\], 3 at \[25, 0\]/);
    expect(chosenThrough(all, 3, undefined)).toBe(2);
    expect(() => chosenThrough(all, 4, undefined)).toThrow(/no crossing 4/);
    expect(chosenThrough(all, undefined, [14, 3])).toBe(1);
    expect(() => chosenThrough(all, undefined, [10, 0])).toThrow(/as near/);
    expect(() => chosenThrough([], undefined, undefined)).toThrow(/does not cross/);
  });
});
