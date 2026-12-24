// Comparing two triangle meshes (src/mesh/compare.ts), with neither the kernel nor a document: upstream's cases
// (crates/geom/src/compare_tests.rs) and the ones NuoCAD's own parts of it need.

import { describe, expect, it } from "vitest";
import { compareMeshes, enclosedVolume, triangleDistance2, TriangleTree, type CompareMesh, type CompareMeshOptions } from "../src/mesh/compare.js";
import type { Vec3 } from "../src/kernel/types.js";

const OPTIONS: CompareMeshOptions = { tolerance: 0.01, spacing: 0.5, maxPoints: 400_000, maxRegions: 50, measure: true, closed: [true, true], chord: 0 };

/** An axis-aligned box as a closed mesh, each side one face of two triangles, counter-clockwise from outside. */
function cuboid(lo: Vec3, hi: Vec3): CompareMesh {
  const v = (x: number, y: number, z: number): Vec3 => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
  const quads = [
    [v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)],
    [v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)],
    [v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)],
    [v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)],
    [v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)],
    [v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)],
  ];
  return {
    positions: quads.flat(2),
    indices: quads.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((k) => 4 * f + k)),
    faces: quads.map((_, f) => ({ start: 6 * f, count: 6 })),
  };
}

/** Several closed meshes as one. */
function joined(...meshes: CompareMesh[]): CompareMesh {
  const positions: number[] = [], indices: number[] = [], faces: { start: number; count: number }[] = [];
  for (const m of meshes) {
    const [p, i] = [positions.length / 3, indices.length];
    for (const x of Array.from(m.positions)) positions.push(x);
    for (const k of Array.from(m.indices)) indices.push(k + p);
    faces.push(...m.faces.map((f) => ({ start: f.start + i, count: f.count })));
  }
  return { positions, indices, faces };
}

/** A sheet from 0 to `size` with a rectangular hole from `lo` to `hi` through it: the outer and inner walls, and the top
 *  and underside in four parts each. */
function holedSheet(size: Vec3, lo: readonly [number, number], hi: readonly [number, number]): CompareMesh {
  const [X, Y, Z] = size;
  const flat = (x0: number, y0: number, x1: number, y1: number): Vec3[][] => [
    [[x0, y0, Z], [x1, y0, Z], [x1, y1, Z], [x0, y1, Z]],
    [[x0, y0, 0], [x0, y1, 0], [x1, y1, 0], [x1, y0, 0]],
  ];
  // Walls below the way round, facing right of it.
  const walls = (round: readonly (readonly [number, number])[]): Vec3[][] => round.map(([x, y], k) => {
    const [u, v] = round[(k + 1) % 4]!;
    return [[x, y, 0], [u, v, 0], [u, v, Z], [x, y, Z]];
  });
  const quads = [
    ...flat(0, 0, lo[0], Y), ...flat(hi[0], 0, X, Y), ...flat(lo[0], 0, hi[0], lo[1]), ...flat(lo[0], hi[1], hi[0], Y),
    ...walls([[0, 0], [X, 0], [X, Y], [0, Y]]), ...walls([[lo[0], lo[1]], [lo[0], hi[1]], [hi[0], hi[1]], [hi[0], lo[1]]]),
  ];
  return {
    positions: quads.flat(2),
    indices: quads.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((k) => 4 * f + k)),
    faces: quads.map((_, f) => ({ start: 6 * f, count: 6 })),
  };
}

/** A square sheet from 0 with a square hole about `at` through it, `bottom` wide at the bottom and `top` at the top. */
function taperedSheet(side: number, z: number, [x, y]: readonly [number, number], bottom: number, top: number): CompareMesh {
  const square = (r: number, h: number): Vec3[] => [[x - r, y - r, h], [x + r, y - r, h], [x + r, y + r, h], [x - r, y + r, h]];
  const outer = (h: number): Vec3[] => [[0, 0, h], [side, 0, h], [side, side, h], [0, side, h]];
  // Four quads between two rings of corners, facing out of the material when `p` runs round before `q`.
  const between = (p: Vec3[], q: Vec3[]) => p.map((c, k) => [c, p[(k + 1) % 4]!, q[(k + 1) % 4]!, q[k]!]);
  const quads = [...between(outer(z), square(top / 2, z)), ...between(square(bottom / 2, 0), outer(0)), ...between(outer(0), outer(z)), ...between(square(top / 2, z), square(bottom / 2, 0))];
  return { positions: quads.flat(2), indices: quads.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((k) => 4 * f + k)), faces: quads.map((_, f) => ({ start: 6 * f, count: 6 })) };
}

/** A square sheet from 0, `side` wide and `z` high, with a square hole about `at` through it: `rows` gives its width at
 *  each height, from the bottom up. */
function waistedSheet(side: number, z: number, [x, y]: readonly [number, number], rows: readonly (readonly [height: number, width: number])[]): CompareMesh {
  const square = ([h, w]: readonly [number, number]): Vec3[] => [[x - w / 2, y - w / 2, h], [x + w / 2, y - w / 2, h], [x + w / 2, y + w / 2, h], [x - w / 2, y + w / 2, h]];
  const outer = (h: number): Vec3[] => [[0, 0, h], [side, 0, h], [side, side, h], [0, side, h]];
  const between = (p: Vec3[], q: Vec3[]) => p.map((c, k) => [c, p[(k + 1) % 4]!, q[(k + 1) % 4]!, q[k]!]);
  const rings = rows.map(square);
  const quads = [...between(outer(z), rings.at(-1)!), ...rings.slice(1).flatMap((r, k) => between(r, rings[k]!)), ...between(rings[0]!, outer(0)), ...between(outer(0), outer(z))];
  return { positions: quads.flat(2), indices: quads.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((k) => 4 * f + k)), faces: quads.map((_, f) => ({ start: 6 * f, count: 6 })) };
}

/** A ball about the origin, `n` strips from pole to pole and 2 n round. */
function sphere(r: number, n: number): CompareMesh {
  const at = (i: number, j: number): Vec3 => {
    const [u, v] = [(Math.PI * i) / n, (Math.PI * (j % (2 * n))) / n];
    return [r * Math.sin(u) * Math.cos(v), r * Math.sin(u) * Math.sin(v), r * Math.cos(u)];
  };
  const triangles: Vec3[][] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < 2 * n; j++) {
      if (i > 0) triangles.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
      if (i < n - 1) triangles.push([at(i, j + 1), at(i + 1, j), at(i + 1, j + 1)]);
    }
  return { positions: triangles.flat(2), indices: triangles.flatMap((_, t) => [3 * t, 3 * t + 1, 3 * t + 2]), faces: [{ start: 0, count: 3 * triangles.length }] };
}

/** A fixed sequence of numbers in [0, 1). */
function sequence(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const distance = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

describe("the triangle tree", () => {
  it("finds the nearest point as a search of every triangle does", () => {
    const rnd = sequence(12345);
    const xyz: number[] = [];
    for (let i = 0; i < 500; i++) {
      const c = [rnd() * 100, rnd() * 50, rnd() * 20];
      for (let k = 0; k < 9; k++) xyz.push(c[k % 3]! + rnd() * 6 - 3);
    }
    const tree = new TriangleTree(Float64Array.from(xyz));
    for (let i = 0; i < 300; i++) {
      const p: Vec3 = [rnd() * 140 - 20, rnd() * 90 - 20, rnd() * 60 - 20];
      let brute = Infinity;
      for (let o = 0; o < xyz.length; o += 9) brute = Math.min(brute, triangleDistance2(xyz, o, ...p));
      expect(Math.abs(tree.nearest(...p) - Math.sqrt(brute))).toBeLessThan(1e-12);
    }
    expect(new TriangleTree(new Float64Array(0)).nearest(0, 0, 0)).toBe(Infinity);
  });

  it("measures the distance to a triangle's face, sides and corners", () => {
    const t = [0, 0, 0, 10, 0, 0, 0, 10, 0];
    const cases: [Vec3, number][] = [[[2, 2, 3], 3], [[5, -4, 0], 4], [[-3, 5, 4], 5], [[8, 8, 0], Math.sqrt(18)], [[-3, -4, 0], 5], [[13, 0, 4], 5], [[0, 13, -4], 5]];
    for (const [p, d] of cases) expect(Math.sqrt(triangleDistance2(t, 0, ...p))).toBeCloseTo(d, 12);
    // A triangle without area is the segment it spans.
    expect(Math.sqrt(triangleDistance2([0, 0, 0, 10, 0, 0, 5, 0, 0], 0, 7, 3, 0))).toBeCloseTo(3, 12);
    // Two corners in one place, whichever they are: a segment.
    for (const c of [[0, 0, 0, 0, 0, 0, 10, 0, 0], [0, 0, 0, 10, 0, 0, 0, 0, 0], [10, 0, 0, 0, 0, 0, 0, 0, 0]]) {
      for (const x of [2, 5, 9]) expect(Math.sqrt(triangleDistance2(c, 0, x, 0.001, 0))).toBeCloseTo(0.001, 12);
    }
  });

  it("measures the distance to a triangle 300,000 times longer than wide", () => {
    // Long sides from every corner, along a direction that is none of the axes.
    const rnd = sequence(99), [ux, uy] = [Math.cos(0.3), Math.sin(0.3)];
    const place = (u: number, v: number, w: number): Vec3 => [ux * u - uy * v + 5, uy * u + ux * v - 7, w + 3];
    for (const [p, q, r] of [[[0, 0], [30_000, 0], [30_000, 0.1]], [[30_000, 0.1], [0, 0], [30_000, 0]], [[15_000, 0.1], [0, 0], [30_000, 0]]] as const) {
      const t = [place(p[0], p[1], 0), place(q[0], q[1], 0), place(r[0], r[1], 0)].flat();
      for (let k = 0; k < 200; k++) {
        // Shares of the corners, and a height: over the triangle, that is how far the point is from it.
        const [a, b] = [rnd(), rnd()].sort((x, y) => x - y) as [number, number], s = [a, b - a, 1 - b] as const, height = rnd() < 0.2 ? 0 : 2 * rnd();
        const at = place(s[0] * p[0] + s[1] * q[0] + s[2] * r[0], s[0] * p[1] + s[1] * q[1] + s[2] * r[1], height);
        expect(Math.abs(Math.sqrt(triangleDistance2(t, 0, ...at)) - height)).toBeLessThan(1e-9);
        // Beside the long side that lies on v = 0, and past the end.
        const [u, v] = [30_000 * rnd(), 5 * rnd()];
        expect(Math.abs(Math.sqrt(triangleDistance2(t, 0, ...place(u, -v, height))) - Math.hypot(v, height))).toBeLessThan(1e-9);
        expect(Math.abs(Math.sqrt(triangleDistance2(t, 0, ...place(30_000 + v, 0, height))) - Math.hypot(v, height))).toBeLessThan(1e-9);
      }
    }
  });

  it("tells inside from outside, a cavity included", () => {
    const outer = cuboid([0, 0, 0], [20, 20, 20]), hole = cuboid([5, 5, 5], [15, 15, 15]);
    // A cavity's walls face into it: its triangles turned round.
    const cavity = { ...hole, indices: Array.from(hole.indices, (_, k) => hole.indices[3 * Math.floor(k / 3) + (2 - (k % 3))]!) };
    const m = joined(outer, cavity);
    const tree = new TriangleTree(Float64Array.from(Array.from(m.indices).flatMap((v) => [0, 1, 2].map((k) => m.positions[3 * v + k]!))));
    expect(tree.inside(1, 1, 1)).toBe(true);
    expect(tree.inside(10, 10, 10)).toBe(false);
    expect(tree.inside(-1, 10, 10)).toBe(false);
    expect(tree.inside(19.999, 10, 10)).toBe(true);
    expect(enclosedVolume(m)).toBeCloseTo(7000, 9);
  });
});

describe("compareMeshes", () => {
  it("finds nothing between a mesh and its copy", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [40, 30, 10]), cuboid([0, 0, 0], [40, 30, 10]), OPTIONS);
    expect(c.regions).toEqual([]);
    expect([c.aToB.max, c.bToA.max, c.aToB.mean, c.aToB.beyondArea]).toEqual([0, 0, 0, 0]);
    expect(c.aToB.area).toBeCloseTo(2 * (1200 + 400 + 300), 6);
    expect(c.spacing).toBe(0.5);
  });

  it("finds nothing between two meshes of a long strip whose sides are cut along different diagonals", () => {
    const strip = cuboid([0, 0, 0], [30_000, 20, 0.1]);
    const indices = Array.from(strip.indices);
    indices.splice(12, 6, 9, 10, 11, 9, 11, 8);
    const c = compareMeshes(strip, { ...strip, indices }, OPTIONS);
    expect(c.regions).toEqual([]);
    expect(Math.max(c.aToB.max, c.bToA.max)).toBeLessThan(1e-9);
  });

  it("finds material on both sides of a box moved up", () => {
    // b is a moved 0.3 up: a slab 40 × 30 × 0.3 at each end.
    const c = compareMeshes(cuboid([0, 0, 0], [40, 30, 10]), cuboid([0, 0, 0.3], [40, 30, 10.3]), OPTIONS);
    expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    expect(c.aToB.max).toBeCloseTo(0.3, 9);
    expect(c.bToA.max).toBeCloseTo(0.3, 9);
    for (const r of c.regions) {
      expect(Math.abs(r.volume! - 360)).toBeLessThan(3.6);
      expect(r.lines).toMatchObject({ axis: 2, skipped: 0 });
      const z = r.side === "only_in_a" ? 0.15 : 10.15;
      expect(distance(r.center, [20, 15, z])).toBeLessThan(0.1);
      expect(r.bbox.min[2]).toBeCloseTo(z - 0.15, 9);
      expect(r.bbox.max[2]).toBeCloseTo(z + 0.15, 9);
      // Bounded by the bottom (top) of both, and by the last 0.3 mm of the sides of the one that reaches further.
      const [outer, inner] = r.side === "only_in_a" ? [r.areaA, r.areaB] : [r.areaB, r.areaA];
      expect(Math.abs(outer - (1200 + 140 * 0.29))).toBeLessThan(2);
      expect(Math.abs(inner - 39.98 * 29.98)).toBeLessThan(2);
      expect((r.side === "only_in_a" ? r.facesA : r.facesB)[0]).toBe(r.side === "only_in_a" ? 0 : 1);
    }
  });

  it("measures a wall moved by far less than the lines stand apart", () => {
    // A 0.05 mm layer on one side of a long box. The region's box is a sample cell wider than the layer all round, so a
    // square grid's rows would pass the layer by or count it many times over.
    const c = compareMeshes(cuboid([0, 0, 0], [100, 50, 50]), cuboid([0, 0, 0], [100.05, 50, 50]), OPTIONS);
    expect(c.regions).toHaveLength(1);
    expect(c.regions[0]!.side).toBe("only_in_b");
    expect(Math.abs(c.regions[0]!.volume! - 125)).toBeLessThan(2.5);
  });

  it("measures a thin wall round a box, whichever way its sides run", () => {
    // A box in a box 0.2 mm larger on four sides and as high: the lines run along the walls of the layer.
    const c = compareMeshes(cuboid([0, 0, 0], [60, 40, 5]), cuboid([-0.2, -0.2, 0], [60.2, 40.2, 5]), OPTIONS);
    expect(c.regions).toHaveLength(1);
    const expected = (60.4 * 40.4 - 60 * 40) * 5;
    expect(Math.abs(c.regions[0]!.volume! - expected)).toBeLessThan(expected * 0.02);
  });

  it("finds the shell between a box and a smaller one inside it", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [20, 20, 20]), cuboid([5, 5, 5], [15, 15, 15]), OPTIONS);
    expect(c.regions).toHaveLength(1);
    const r = c.regions[0]!;
    expect(r.side).toBe("only_in_a");
    expect(Math.abs(r.volume! - 7000)).toBeLessThan(35);
    expect(distance(r.center, [10, 10, 10])).toBeLessThan(0.02);
    expect([r.facesA.length, r.facesB.length]).toEqual([6, 6]);
  });

  it("measures a region far smaller than a sample cell", () => {
    // A stud of 0.4 × 0.4 × 0.2 mm on a plate sampled in pieces of about 10 mm.
    const plate = cuboid([0, 0, 0], [400, 300, 100]);
    const c = compareMeshes(plate, joined(plate, cuboid([200, 150, 100.1], [200.4, 150.4, 100.3])), { ...OPTIONS, spacing: 10 });
    expect(c.regions).toHaveLength(1);
    expect(Math.abs(c.regions[0]!.volume! - 0.032)).toBeLessThan(0.0005);
  });

  it("lists the largest regions and counts the rest", () => {
    // Four studs of rising height on one of the plates.
    const plate = cuboid([0, 0, 0], [50, 10, 2]);
    const studs = [1, 2, 3, 4].map((h, k) => cuboid([5 + 12 * k, 3, 3], [8 + 12 * k, 6, 3 + h]));
    const c = compareMeshes(plate, joined(plate, ...studs), { ...OPTIONS, maxRegions: 2 });
    expect(c.rest.map((r) => r.side)).toEqual(["only_in_b", "only_in_b"]);
    expect(c.rest.map((r) => Math.round(r.volume!))).toEqual([18, 9]);
    expect(c.regions.map((r) => Math.round(r.volume!))).toEqual([36, 27]);
    expect(c.aToB.max).toBe(0);
  });

  it("coarsens the spacing to keep the samples in the budget", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [400, 300, 100]), cuboid([0, 0, 0], [400, 300, 101]), { ...OPTIONS, maxPoints: 20_000 });
    expect(c.spacing).toBeGreaterThan(0.5);
    for (const d of [c.aToB, c.bToA]) {
      expect(d.points).toBeGreaterThan(5_000);
      expect(d.points).toBeLessThan(24_000);
    }
    expect(Math.abs(c.regions[0]!.volume! - 120_000)).toBeLessThan(1_200);
  });

  it("measures no volume when none is asked for, and lists the regions with the most surface times distance", () => {
    const plate = cuboid([0, 0, 0], [50, 10, 2]);
    const c = compareMeshes(plate, joined(plate, cuboid([5, 3, 3], [8, 6, 4]), cuboid([20, 3, 3], [23, 6, 7])), { ...OPTIONS, measure: false, maxRegions: 1 });
    expect(c.regions).toMatchObject([{ volume: null, lines: { count: 0 }, bbox: { min: [20, 3, 3], max: [23, 6, 7] } }]);
    expect(c.rest).toMatchObject([{ side: "only_in_b", volume: null }]);
  });

  it("measures through a stack of plates, whose crossings are too many to hold at once", () => {
    // 28,657 lines through 2 × 100 plates: 11.5 million crossings, in batches of at most 2 million pairs.
    const stack = Array.from({ length: 100 }, (_, k) => cuboid([0, 0, k], [200, 200, k + 0.5]));
    const [r, ...others] = compareMeshes(joined(...stack), joined(...stack.slice(0, -1), cuboid([0, 0, 99], [200, 200, 99.75])), { ...OPTIONS, spacing: 5 }).regions;
    expect(others).toEqual([]);
    expect(r).toMatchObject({ side: "only_in_b", lines: { axis: 2, skipped: 0 } });
    expect(Math.abs(r!.volume! - 10_000)).toBeLessThan(20);
  });

  it("holds in a place's box what the lines through it are too far apart to meet", () => {
    // A stud 0.05 wide on a plate, over another plate below it.
    const plate = joined(cuboid([0, 0, 0], [50, 50, 1]), cuboid([25, 25, 1], [25.05, 25.05, 6]));
    const c = compareMeshes(plate, cuboid([0, 0, -10], [50, 50, -9]), OPTIONS);
    const r = c.regions.find((x) => x.side === "only_in_a")!;
    expect(r.bbox.max[2]).toBeCloseTo(6, 6);
    expect(r.at[2]).toBeLessThanOrEqual(r.bbox.max[2]);
    // An open sheet has no inside: nothing is integrated between it and a block, whose place is the whole block.
    const sheet: CompareMesh = { positions: [0, 0, 5, 10, 0, 5, 10, 10, 5, 0, 10, 5], indices: [0, 1, 2, 0, 2, 3], faces: [{ start: 0, count: 6 }] };
    const open = compareMeshes(sheet, cuboid([0, 0, 0], [10, 10, 1]), { ...OPTIONS, closed: [false, true] });
    const block = open.regions.find((x) => x.areaB > 0)!;
    expect(block.volume).toBeNull();
    expect([block.bbox.min[0], block.bbox.max[0]].map((x) => Math.round(x * 1e6) / 1e6)).toEqual([0, 10]);
  });

  it("lists the largest place even when a first, rough look hardly meets it", () => {
    // Two bars of 30 mm³, turned by 45°, and a block of 10 mm³: few of the lines through a bar's box meet the bar.
    const bar = (x: number): CompareMesh => {
      const m = cuboid([0, 0, 0], [100, 0.3, 1]), p = Array.from(m.positions), d = Math.SQRT1_2;
      return { ...m, positions: p.map((v, i) => (i % 3 === 2 ? v : i % 3 ? d * (p[i - 1]! + v) : x + d * (v - p[i + 1]!))) };
    };
    const base = cuboid([-50, -50, 0], [-40, -40, 10]);
    const c = compareMeshes(base, joined(base, bar(0), bar(100), cuboid([-20, -20, 0], [-18, -15, 1])), { ...OPTIONS, maxRegions: 1 });
    expect(c.rest).toHaveLength(2);
    expect(Math.abs(c.regions[0]!.volume! - 30)).toBeLessThan(0.5);
  });

  it("tells how much of the surface is over the tolerance, not of the pieces it is sampled in", () => {
    // Only the middle of a narrow hole's walls is further than 0.1 mm from the plate's top and underside.
    for (const [z, width, spacing] of [[0.202, 0.08, 0.5], [0.202, 0.08, 0.02], [0.25, 0.08, 0.5], [0.202, 0.4, 0.5]] as const) {
      const [lo, hi] = [(2 - width) / 2, (2 + width) / 2];
      const c = compareMeshes(cuboid([0, 0, 0], [2, 2, z]), holedSheet([2, 2, z], [lo, lo], [hi, hi]), { ...OPTIONS, tolerance: 0.1, spacing }), beyond = 4 * width * (z - 0.2);
      expect(c.regions).toHaveLength(1);
      expect(Math.abs(c.bToA.beyondArea / beyond - 1), `${c.bToA.beyondArea} for ${beyond}`).toBeLessThan(0.15);
      if (width < 0.1) expect(c.regions[0]!.areaB).toBeCloseTo(c.bToA.beyondArea, 9);
      expect(c.regions[0]!.volume! / (width * width * z)).toBeCloseTo(1, 2);
    }
  });

  it("tells it of holes in a face, wherever they lie to the pieces, and of a great many holes", () => {
    const at = (m: CompareMesh, x: number, y: number): CompareMesh => ({ ...m, positions: Array.from(m.positions, (v, i) => v + (i % 3 === 0 ? x : i % 3 === 1 ? y : 0)) });
    // Over a hole, the plate's top and underside are as far off as the nearest wall.
    let [found, beyond] = [0, 0];
    for (let k = 0; k < 24; k++) {
      const [x, y, w] = [2 + ((0.7548776662 * k) % 1) * 2, 2 + ((0.569840291 * k) % 1) * 2, 0.6];
      found += compareMeshes(cuboid([0, 0, 0], [8, 8, 1]), holedSheet([8, 8, 1], [x, y], [x + w, y + w]), OPTIONS).aToB.beyondArea;
      beyond += 2 * (w - 0.02) ** 2;
    }
    expect(Math.abs(found / beyond - 1), `${found} for ${beyond}`).toBeLessThan(0.03);
    // More pieces than there are searches for all of them to be divided finely.
    const tiles = (tile: CompareMesh) => joined(...Array.from({ length: 400 }, (_, k) => at(tile, 1.5 * (k % 20), 1.5 * Math.floor(k / 20))));
    const c = compareMeshes(tiles(cuboid([0, 0, 0], [1, 1, 0.25])), tiles(holedSheet([1, 1, 0.25], [0.46, 0.46], [0.54, 0.54])), { ...OPTIONS, tolerance: 0.1, measure: false });
    expect(c.bToA.beyondArea / (400 * 4 * 0.08 * 0.05)).toBeCloseTo(1, 1);
  });

  it("measures narrow ribs however they lie to the rows of its lines", () => {
    const turned = (m: CompareMesh, angle: number, up: number): CompareMesh => {
      const [c, s] = [Math.cos(angle), Math.sin(angle)], p = Array.from(m.positions);
      return { ...m, positions: p.map((v, i) => (i % 3 === 2 ? v + up : i % 3 ? s * p[i - 1]! + c * v : c * v - s * p[i + 1]!)) };
    };
    const ribs = (count: number, width: number, pitch: number, length: number) => joined(...Array.from({ length: count }, (_, k) => cuboid([0, k * pitch, 0], [length, k * pitch + width, 1])));
    // Two ribs of 50 mm³, a third of which the lattice's rows missed, and thirteen that three times as many rows met.
    const slanted: CompareMesh = joined(...[0, 30.5].map((at) => {
      const m = cuboid([0, at, 0], [50, at + 1, 1]), p = Array.from(m.positions);
      return { ...m, positions: p.map((v, i) => (i % 3 === 1 ? v - p[i - 1]! : v)) };
    }));
    const cases: [CompareMesh, CompareMesh, number][] = [
      [slanted, { ...slanted, positions: Array.from(slanted.positions, (v, i) => (i % 3 === 2 ? v + 10 : v)) }, 100],
      ...([[13, 0.05, 3, 119], [1, 0.089, 1, 81], [6, 0.542, 2.73, 68]] as const).map(([n, w, pitch, len]): [CompareMesh, CompareMesh, number] => [turned(ribs(n, w, pitch, len), Math.PI / 4, 0), turned(ribs(n, w, pitch, len), Math.PI / 4, 10), n * w * len]),
    ];
    for (const [a, b, volume] of cases) {
      const c = compareMeshes(a, b, OPTIONS);
      expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
      // The thirteen take more lines than there is time for: that volume is not said to be sure.
      for (const r of c.regions) expect(Math.abs(r.volume! / volume - 1), `${r.volume} for ${volume}`).toBeLessThan(r.sparse ? 0.1 : 0.03);
      expect(c.regions.some((r) => r.sparse)).toBe(volume === 13 * 0.05 * 119);
    }
  });

  it("samples more finely at walls hardly higher than the tolerance, and says when it could not", () => {
    const sheet = cuboid([0, 0, 0], [20, 20, 0.025]), holed = holedSheet([20, 20, 0.025], [7, 9], [7.1, 9.1]);
    expect(Math.abs(enclosedVolume(holed) - (400 - 0.01) * 0.025)).toBeLessThan(1e-9);
    const c = compareMeshes(sheet, holed, OPTIONS);
    expect(c.regions).toHaveLength(1);
    expect(c.coarseAtLowWalls).toBeNull();
    expect(Math.abs(c.regions[0]!.volume! - 2.5e-4)).toBeLessThan(1e-5);
    expect(compareMeshes(sheet, holed, { ...OPTIONS, maxPoints: 10_000 }).coarseAtLowWalls).toBeGreaterThan(0.02);
    expect(compareMeshes(cuboid([0, 0, 0], [20, 20, 1]), cuboid([0, 0, 0], [20, 20, 1.5]), { ...OPTIONS, maxPoints: 10_000 }).coarseAtLowWalls).toBeNull();
  });

  it("finds every hole through a thin sheet that strays well over the tolerance, whole", () => {
    // Holes of 3 to 8 tolerances, square or 5 mm long, through sheets of half to four and a half tolerances.
    const next = sequence(7);
    for (let n = 0; n < 12; n++) {
      const tolerance = [0.01, 0.05, 0.1][n % 3]!, z = tolerance * (0.5 + 4 * next()), w = tolerance * (3 + 5 * next()), l = n % 4 ? w : 5;
      const [x, y] = [2 + 10 * next(), 2 + 10 * next()];
      const c = compareMeshes(cuboid([0, 0, 0], [20, 20, z]), holedSheet([20, 20, z], [x, y], [x + w, y + l]), { ...OPTIONS, tolerance });
      const what = JSON.stringify({ tolerance, z, w, l, x, y });
      expect(c.regions, what).toHaveLength(1);
      expect(Math.abs(c.regions[0]!.volume! / (w * l * z) - 1), what).toBeLessThan(0.02);
    }
  });

  it("finds a hole through a sheet 500 times thinner than the tolerance", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [2000, 2000, 0.002]), holedSheet([2000, 2000, 0.002], [430, 480], [435, 485]), { ...OPTIONS, tolerance: 1, spacing: 10 });
    expect(c.regions).toHaveLength(1);
    expect(Math.abs(c.regions[0]!.volume! / 0.05 - 1)).toBeLessThan(0.02);
  });

  it("chooses the sample size beside many low walls without trying every smaller one", () => {
    // One 0.025 mm sheet of 200 × 200 against itself with a slot 150 long: two large triangles to be cut finely.
    let cuts = 0;
    const slotted = holedSheet([200, 200, 0.025], [20, 90], [170, 90.3]);
    const near = TriangleTree.prototype.nearest;
    TriangleTree.prototype.nearest = function (...p) {
      cuts++;
      return near.apply(this, p);
    };
    try {
      const c = compareMeshes(cuboid([0, 0, 0], [200, 200, 0.025]), slotted, { ...OPTIONS, maxPoints: 100_000 });
      expect(c.regions).toHaveLength(1);
    } finally {
      TriangleTree.prototype.nearest = near;
    }
    expect(cuts).toBeLessThan(2_200_000);
  });

  it("agrees only with a surface that has its material on the same side", () => {
    // Two cubes each: one of a's is hollow just under its surface, and the other one of b's. As much material in both.
    const [left, right] = [0, 20].map((x) => cuboid([x, 0, 0], [x + 10, 10, 10])) as [CompareMesh, CompareMesh];
    const hollow = (x: number): CompareMesh => {
      const m = cuboid([x + 0.005, 0.005, 0.005], [x + 9.995, 9.995, 9.995]);
      return { ...m, indices: Array.from(m.indices).reverse() };
    };
    const [a, b] = [joined(left, right, hollow(0)), joined(left, right, hollow(20))];
    expect(Math.abs(enclosedVolume(a) - enclosedVolume(b))).toBeLessThan(1e-9);
    const c = compareMeshes(a, b, OPTIONS);
    expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    for (const r of c.regions) {
      expect(Math.abs(r.volume! / 9.99 ** 3 - 1)).toBeLessThan(0.01);
      expect(Math.abs(r.center[0] - (r.side === "only_in_a" ? 25 : 5))).toBeLessThan(0.1);
    }
    // Surfaces that enclose nothing have no such side: only where they are counts.
    expect(compareMeshes(a, b, { ...OPTIONS, closed: [true, false] }).regions).toEqual([]);
  });

  it("finds a cavity whose walls are all near two outer sides, whichever cube has it", () => {
    // Every sample of the cavity's walls has an outer side square to it within the tolerance too.
    const cavity = (x: number): CompareMesh => {
      const m = cuboid([x + 0.01, 0.01, 0.01], [x + 0.26, 0.26, 0.26]);
      return { ...m, indices: Array.from(m.indices).reverse() };
    };
    const [left, right] = [0, 3].map((x) => cuboid([x, 0, 0], [x + 0.27, 0.27, 0.27])) as [CompareMesh, CompareMesh];
    const c = compareMeshes(joined(left, right, cavity(0)), joined(left, right, cavity(3)), { ...OPTIONS, tolerance: 0.1 });
    expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    for (const r of c.regions) expect(Math.abs(r.volume! / 0.25 ** 3 - 1)).toBeLessThan(0.01);
  });

  it("finds a core hidden behind a wall thinner than the tolerance", () => {
    // Two hollow cubes with 0.2 mm walls; the core in one of them ends 0.2 mm from the wall. Its sides face as the cubes'
    // outer sides do, 0.4 mm away.
    const inverted = (m: CompareMesh): CompareMesh => ({ ...m, indices: Array.from(m.indices).reverse() });
    const shell = (x: number) => joined(cuboid([x, 0, 0], [x + 10, 10, 10]), inverted(cuboid([x + 0.2, 0.2, 0.2], [x + 9.8, 9.8, 9.8])));
    const core = (x: number) => cuboid([x + 0.4, 0.4, 0.4], [x + 9.6, 9.6, 9.6]);
    const c = compareMeshes(joined(shell(0), shell(20), core(0)), joined(shell(0), shell(20), core(20)), { ...OPTIONS, tolerance: 1 });
    expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    for (const r of c.regions) expect(Math.abs(r.volume! / 9.2 ** 3 - 1)).toBeLessThan(0.01);
  });

  it("lists the largest of more places than it can measure, and stops searching when the work is used up", () => {
    // Plates in a row, the smallest distance and the most material at the first: every line through one meets them all.
    const plates = (n: number) => joined(cuboid([-5, -5, -1], [5, 5, 0]), ...Array.from({ length: n }, (_, k) => {
      const half = k ? 0.15 : 0.3;
      return cuboid([-half, -half, 3 * k + 3], [half, half, 3 * k + 3.1]);
    }));
    const proto = TriangleTree.prototype, plain = proto.column;
    let searched = 0;
    proto.column = function (region, axis, f) {
      plain.call(this, region, axis, (o) => void (searched++, f(o)));
    };
    try {
      const c = compareMeshes(cuboid([-5, -5, -1], [5, 5, 0]), plates(300), { ...OPTIONS, maxRegions: 1 });
      expect(c.rest.some((r) => r.lines.count === 0)).toBe(true);
      expect(Math.abs(c.regions[0]!.volume! / 0.036 - 1)).toBeLessThan(0.01);
      expect(searched).toBeLessThan(300_000);
    } finally {
      proto.column = plain;
    }
  });

  it("finds a sphere hollow just under its surface without searching the whole mesh for every sample", () => {
    const [ball, inner] = [sphere(25, 60), sphere(24.995, 60)];
    const hollow = joined(ball, { ...inner, indices: Array.from(inner.indices).reverse() });
    // Counted by the boxes the searches open: what the time goes by, whatever else the machine does.
    const proto = TriangleTree.prototype as unknown as { boxDistance2: (...p: number[]) => number }, plain = proto.boxDistance2;
    let boxes = 0;
    proto.boxDistance2 = function (...p) {
      boxes++;
      return plain.apply(this, p);
    };
    try {
      const c = compareMeshes(ball, hollow, { ...OPTIONS, maxPoints: 50_000 });
      expect(c.regions).toHaveLength(1);
      expect(c.regions[0]!.maxDeviation).toBeLessThan(0.01);
      expect(Math.abs(c.regions[0]!.volume! / enclosedVolume(inner) - 1)).toBeLessThan(0.01);
      expect(boxes / (c.aToB.points + c.bToA.points)).toBeLessThan(200);
    } finally {
      proto.boxDistance2 = plain;
    }
  });

  it("searches little of the mesh for each sample beside a thin gap, however large the tolerance", () => {
    const [ball, outer, inner] = [sphere(10, 60), sphere(9.7, 60), sphere(9.4, 60)];
    const slit = joined(ball, { ...outer, indices: Array.from(outer.indices).reverse() }, inner);
    const proto = TriangleTree.prototype as unknown as { boxDistance2: (...p: number[]) => number }, plain = proto.boxDistance2;
    let boxes = 0;
    proto.boxDistance2 = function (...p) {
      boxes++;
      return plain.apply(this, p);
    };
    try {
      const c = compareMeshes(ball, slit, { ...OPTIONS, tolerance: 5, maxPoints: 20_000 });
      expect(c.regions).toEqual([]);
      expect(boxes / (c.aToB.points + c.bToA.points)).toBeLessThan(300);
    } finally {
      proto.boxDistance2 = plain;
    }
  });

  it("searches little of two fine meshes for each triangle, however large the tolerance", () => {
    const [ball, turned] = [sphere(15, 60), sphere(15, 60)];
    // About X by 20°: no triangle is the other's.
    const [c20, s20] = [Math.cos(Math.PI / 9), Math.sin(Math.PI / 9)], p = Array.from(turned.positions);
    for (let i = 0; i < p.length; i += 3) [p[i + 1], p[i + 2]] = [c20 * p[i + 1]! - s20 * p[i + 2]!, s20 * p[i + 1]! + c20 * p[i + 2]!];
    const proto = TriangleTree.prototype as unknown as { boxDistance2: (...p: number[]) => number }, plain = proto.boxDistance2;
    let boxes = 0;
    proto.boxDistance2 = function (...q) {
      boxes++;
      return plain.apply(this, q);
    };
    try {
      expect(compareMeshes(ball, { ...turned, positions: p }, { ...OPTIONS, tolerance: 5, spacing: 10 }).regions).toEqual([]);
      expect(boxes / (ball.indices.length / 3)).toBeLessThan(1000);
    } finally {
      proto.boxDistance2 = plain;
    }
  });

  it("does not take a folded triangle far smaller than the tolerance for hollow material", () => {
    // The top of a box in three triangles, one of them folded back by a millionth of a millimetre.
    const plain = cuboid([0, 0, 0], [20, 20, 10]);
    const m: CompareMesh = {
      positions: [...Array.from(plain.positions), 10.0000005, 9.9999995, 10],
      // The second of its triangles, (0,0) (20,20) (0,20), is split at a point just across the diagonal.
      indices: Array.from(plain.indices).flatMap((v, i, all) => (i === 9 ? [4, 6, 24, 6, 7, 24, 7, 4, 24] : i > 9 && i < 12 ? [] : [all[i]!])),
      faces: plain.faces.map((f, k) => (k < 1 ? f : k === 1 ? { start: 6, count: 12 } : { start: f.start + 6, count: 6 })),
    };
    expect(Math.abs(enclosedVolume(m) - 4000)).toBeLessThan(1e-3);
    expect(compareMeshes(plain, m, OPTIONS).regions).toEqual([]);
  });

  it("finds a tapered hole through a sheet thinner than the tolerance", () => {
    for (const [bottom, top, z] of [[0.08, 0.12, 0.008], [0.1, 0.4, 0.008], [0.2, 0.25, 0.015]] as const) {
      const c = compareMeshes(cuboid([0, 0, 0], [10, 10, z]), taperedSheet(10, z, [2.15, 2.4], bottom, top), OPTIONS);
      expect(c.regions, `${bottom} to ${top}`).toMatchObject([{ side: "only_in_a" }]);
      expect(Math.abs(c.regions[0]!.volume! / ((z * (bottom ** 2 + bottom * top + top ** 2)) / 3) - 1)).toBeLessThan(0.05);
    }
  });

  it("finds a hole that is narrowest halfway through a thin sheet, and a bridge like it across a thin gap", () => {
    // Its walls lean too much for walls. In the thinner sheets no corner of them is nearer to one side than to the other.
    const inverted = (m: CompareMesh): CompareMesh => ({ ...m, indices: Array.from(m.indices).reverse() });
    for (const [z, neck, mouth] of [[0.018, 0.05, 0.16], [0.004, 0.1, 0.123], [0.002, 0.1, 0.2]] as const) {
      const [sheet, holed] = [cuboid([0, 0, 0], [10, 10, z]), waistedSheet(10, z, [2.15, 2.4], [[0, mouth], [z / 2, neck], [z, mouth]])];
      const block = cuboid([-1, -1, -1], [11, 11, 1]), hole = 100 * z - enclosedVolume(holed);
      for (const [a, b, side] of [[sheet, holed, "only_in_a"], [joined(block, inverted(sheet)), joined(block, inverted(holed)), "only_in_b"]] as const) {
        const c = compareMeshes(a, b, { ...OPTIONS, chord: 0.0025 });
        expect(c.regions, `${z} thick, ${side}`).toMatchObject([{ side }]);
        expect(Math.abs(c.regions[0]!.volume! / hole - 1), `${z} thick, ${side}`).toBeLessThan(0.05);
      }
    }
  });

  it("finds a hole narrower than the tolerance through a thicker plate, by its walls", () => {
    // The walls stray only halfway through, by 0.02 mm, and no corner or centre of their triangles lies there.
    for (const split of [0.4, 0.25, 0.1]) {
      const z = 0.24, holed = waistedSheet(10, z, [4, 4], [0, split * z, z].map((h) => [h, 0.09] as const));
      const c = compareMeshes(cuboid([0, 0, 0], [10, 10, z]), holed, { ...OPTIONS, tolerance: 0.1 });
      expect(c.regions, `split at ${split}`).toMatchObject([{ side: "only_in_a" }]);
      expect(Math.abs(c.regions[0]!.volume! / (0.09 * 0.09 * z) - 1), `split at ${split}`).toBeLessThan(0.05);
    }
  });

  it("measures a hole that hardly a line meets at first", () => {
    for (const [z, w] of [[0.07, 0.0027], [0.08, 0.0026], [0.0327, 0.0028]] as const) {
      for (const at of [[4, 4], [2.37, 6.13], [6.71, 3.3]] as const) {
        const c = compareMeshes(cuboid([0, 0, 0], [10, 10, z]), waistedSheet(10, z, at, [[0, w], [z, w]]), OPTIONS);
        expect(Math.abs(c.regions[0]!.volume! / (w * w * z) - 1), `${z} deep, ${w} wide at ${at}`).toBeLessThan(0.05);
      }
    }
  });

  it("finds a small core moved from one cavity to another", () => {
    // The core is hardly wider than the tolerance, and the samples on it stand near its edges.
    const inverted = (m: CompareMesh): CompareMesh => ({ ...m, indices: Array.from(m.indices).reverse() });
    const cube = (x: number, r: number) => cuboid([x - r, -r, -r], [x + r, r, r]);
    const shells = joined(cube(0, 0.09), inverted(cube(0, 0.08)), cube(3, 0.09), inverted(cube(3, 0.08)));
    const c = compareMeshes(joined(shells, cube(0, 0.07)), joined(shells, cube(3, 0.07)), { ...OPTIONS, tolerance: 0.1 });
    expect(c.regions.map((r) => r.side).sort()).toEqual(["only_in_a", "only_in_b"]);
    for (const r of c.regions) expect(Math.abs(r.volume! / 0.14 ** 3 - 1)).toBeLessThan(0.02);
  });

  it("measures small places however far apart the samples stand", () => {
    // A cube of 0.8 mm in a box of samples 100 mm wide: the lines through that box are 0.6 mm apart, or 2.4 mm.
    const base = cuboid([0, 0, 0], [1000, 1000, 100]);
    for (const at of [[700, 700], [312.3, 655.1], [488.8, 97.4]] as const) {
      const b = joined(base, cuboid([100, 100, 300], [100.2, 100.2, 301]), cuboid([at[0], at[1], 300], [at[0] + 0.8, at[1] + 0.8, 300.8]));
      const c = compareMeshes(base, b, { ...OPTIONS, spacing: 50, maxRegions: 1 });
      expect(Math.abs(c.regions[0]!.volume! / 0.512 - 1), `${at}`).toBeLessThan(0.02);
      expect(Math.abs(c.rest[0]!.volume! / 0.04 - 1), `${at}`).toBeLessThan(0.1);
    }
  });

  it("gives hidden material to the body that has it", () => {
    // A cube in a shell 0.003 mm thick, 0.002 mm off it all round: only the cube's material is thicker than the tolerance.
    const inner = cuboid([-0.002, -0.002, -0.002], [1.002, 1.002, 1.002]);
    const shell = joined(cuboid([-0.005, -0.005, -0.005], [1.005, 1.005, 1.005]), { ...inner, indices: Array.from(inner.indices).reverse() });
    const c = compareMeshes(cuboid([0, 0, 0], [1, 1, 1]), shell, OPTIONS);
    expect(c.regions.map((r) => r.side)).toEqual(["only_in_a"]);
    expect(Math.abs(c.regions[0]!.volume! - 1)).toBeLessThan(0.02);
  });

  it("groups thousands of places in one plane as fast as in any other", () => {
    const far = cuboid([-20, -20, -20], [-10, -10, -10]), quick = { ...OPTIONS, measure: false, spacing: 1.5 };
    // 20,000 small tetrahedra on a grid, each corner of one put where `at` says.
    const many = (at: (u: number, v: number, w: number) => Vec3): CompareMesh => {
      const corners = Array.from({ length: 20_000 }, (_, k) => [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map(([u, v, w]) => at(6 * (k % 200) + u!, 6 * Math.floor(k / 200) + v!, w!))).flat();
      return { positions: corners.flat(), indices: corners.flatMap((_, k) => (k % 4 ? [] : [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].map((c) => k + c))), faces: [{ start: 0, count: 3 * corners.length }] };
    };
    const time = (m: CompareMesh) => {
      const from = process.cpuUsage().user;
      expect(compareMeshes(far, joined(far, m), quick).rest.length).toBeGreaterThan(100);
      return process.cpuUsage().user - from;
    };
    const level = many((u, v, w) => [w, u, v]), steep = many((u, v, w) => [u, v, w]);
    time(steep);
    expect(time(level) / time(steep)).toBeLessThan(4);
  });

  it("agrees on thin sheets moved by less than the tolerance", () => {
    for (const [z, moved] of [[0.15, 0.09], [0.12, 0.09], [0.08, 0.09], [0.3, 0.09]] as const) {
      const c = compareMeshes(cuboid([0, 0, 0], [6, 4, z]), cuboid([0, 0, moved], [6, 4, z + moved]), { ...OPTIONS, tolerance: 0.1 });
      expect(c.regions, `${z} thick`).toEqual([]);
    }
  });

  it("finds a hole in a surface that encloses nothing, and takes nothing to lie inside one", () => {
    const top = (m: CompareMesh, faces: readonly number[]): CompareMesh => ({ ...m, indices: faces.flatMap((f) => Array.from(m.indices).slice(6 * f, 6 * f + 6)), faces: faces.map((_, k) => ({ start: 6 * k, count: 6 })) });
    const open = { ...OPTIONS, closed: [false, false] } as const;
    const plain = top(cuboid([0, 0, 0], [10, 10, 1]), [1]), holed = top(holedSheet([10, 10, 1], [2.05, 2.4], [2.15, 2.5]), [0, 2, 4, 6]);
    for (const c of [compareMeshes(plain, holed, open), compareMeshes(holed, plain, open)]) {
      expect(c.regions).toHaveLength(1);
      expect(Math.max(c.aToB.max, c.bToA.max)).toBeGreaterThan(0.03);
    }
    // The same outline in other triangles has no hole, and costs no finer samples.
    expect(compareMeshes(plain, top(holedSheet([10, 10, 1], [2.05, 2.4], [2.05, 2.4]), [0, 2, 4, 6]), open)).toMatchObject({ regions: [], coarseAtLowWalls: null });
    // A block under a large sheet: the rays up from it cross the sheet once.
    const c = compareMeshes(cuboid([9, 9, 0], [11, 11, 1]), top(cuboid([0, 0, 1], [20, 20, 2]), [1]), { ...OPTIONS, closed: [true, false] });
    expect(c.regions.filter((r) => r.facesA.length).map((r) => r.side)).toEqual(["only_in_a"]);
  });

  it("measures thin layers of every kind, and says when few lines met what is none", () => {
    // Round, where the corners of the disc are far closer together than the samples.
    const disc = (r: number, z: number): CompareMesh => {
      const n = 720, at = (k: number, h: number): Vec3 => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n), h];
      const triangles = Array.from({ length: n }, (_, k) => [[[0, 0, z], at(k, z), at(k + 1, z)], [[0, 0, 0], at(k + 1, 0), at(k, 0)], [at(k, 0), at(k + 1, 0), at(k + 1, z)], [at(k, 0), at(k + 1, z), at(k, z)]] as Vec3[][]).flat();
      return { positions: triangles.flat(2), indices: triangles.flatMap((_, t) => [3 * t, 3 * t + 1, 3 * t + 2]), faces: [{ start: 0, count: 3 * triangles.length }] };
    };
    const [small, large] = [disc(300, 5), disc(300.05, 5)];
    const [r, ...others] = compareMeshes(small, large, OPTIONS).regions;
    expect(others).toEqual([]);
    expect(r!.sparse).toBe(false);
    expect(Math.abs(r!.volume! / (enclosedVolume(large) - enclosedVolume(small)) - 1)).toBeLessThan(0.03);
    // Round each of 400 holes, in a pattern the lines could fall in step with, beside a cube that is to be measured too.
    const pattern = (w: number) => joined(...Array.from({ length: 400 }, (_, k) => cuboid([1.5 * (k % 20), 1.5 * Math.floor(k / 20), 0], [1.5 * (k % 20) + w, 1.5 * Math.floor(k / 20) + w, 2])));
    const c = compareMeshes(pattern(1), joined(pattern(1.022), cuboid([40, 40, 0], [41, 41, 1])), OPTIONS);
    expect(c.regions).toHaveLength(2);
    const [rim, cube] = c.regions[0]!.at[0] < 35 ? c.regions : [c.regions[1], c.regions[0]];
    expect(Math.abs(cube!.volume! - 1)).toBeLessThan(0.02);
    expect(rim!.sparse).toBe(false);
    expect(Math.abs(rim!.volume! / (400 * (1.022 ** 2 - 1) * 2) - 1)).toBeLessThan(0.03);
    // Needles across a large box are no layer.
    const needles = joined(...[0, 1, 2, 3].map((k) => cuboid([k * 100, k * 100, 0], [k * 100 + 0.2, k * 100 + 0.2, 300])));
    const [thin] = compareMeshes(cuboid([0, 0, -10], [301, 301, -1]), joined(cuboid([0, 0, -10], [301, 301, -1]), needles), { ...OPTIONS, spacing: 150, maxPoints: 10_000 }).regions;
    expect(thin!.sparse || Math.abs(thin!.volume! / 12 - 1) < 0.05).toBe(true);
  });

  it("does not take what fills a hole for part of the thin rim round it", () => {
    const at = (m: CompareMesh, x: number): CompareMesh => ({ ...m, positions: Array.from(m.positions, (v, i) => (i % 3 === 0 ? v + x : v)) });
    // A plate with a hole, and one 0.02 mm larger all round whose hole a pin fills but for a gap of 0.002 mm.
    const plate = holedSheet([40, 40, 10], [19.25, 19.25], [20.75, 20.75]), o = 0.02;
    const larger = at(holedSheet([40 + 2 * o, 40 + 2 * o, 10], [19.25 + o, 19.25 + o], [20.75 + o, 20.75 + o]), -o);
    const filled = joined({ ...larger, positions: Array.from(larger.positions, (v, i) => (i % 3 === 1 ? v - o : v)) }, cuboid([19.252, 19.252, 0], [20.748, 20.748, 10]));
    const c = compareMeshes(joined(filled, at(plate, 100)), joined(plate, at(filled, 100)), OPTIONS), more = enclosedVolume(filled) - enclosedVolume(plate);
    expect(more).toBeCloseTo(54.396, 3);
    for (const side of ["only_in_a", "only_in_b"]) {
      const places = [...c.regions, ...c.rest].filter((r) => r.side === side);
      expect(Math.abs(places.reduce((sum, r) => sum + (r.volume ?? 0), 0) / more - 1), JSON.stringify(places)).toBeLessThan(0.05);
    }
  });

  it("measures a rim a hundredth of a millimetre wide round a large plate", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [700, 700, 2]), cuboid([-0.011, -0.011, 0], [700.011, 700.011, 2]), OPTIONS);
    expect(c.regions).toHaveLength(1);
    expect(Math.abs(c.regions[0]!.volume! / ((700.022 ** 2 - 700 ** 2) * 2) - 1)).toBeLessThan(0.02);
    expect(distance(c.regions[0]!.center, [350, 350, 1])).toBeLessThan(5);
  });

  it("compares with an empty mesh as with nothing there", () => {
    const c = compareMeshes(cuboid([0, 0, 0], [10, 10, 10]), { positions: [], indices: [], faces: [] }, OPTIONS);
    expect(c.regions).toHaveLength(1);
    expect(Math.abs(c.regions[0]!.volume! - 1000)).toBeLessThan(5);
    expect(c.bToA).toMatchObject({ max: 0, mean: 0, points: 0 });
  });

  it("leaves out the lines through a gap in a mesh, and counts them", () => {
    const taller = cuboid([0, 0, 0], [10, 10, 12]);
    // Without one of the two triangles of its top: half of the lines go in and never come out.
    const holed: CompareMesh = { ...taller, indices: Array.from(taller.indices).filter((_, i) => i < 6 || i >= 9), faces: taller.faces.map((f, k) => (k === 0 ? f : k === 1 ? { start: 6, count: 3 } : { start: f.start - 3, count: 6 })) };
    const [r] = compareMeshes(cuboid([0, 0, 0], [10, 10, 10]), holed, OPTIONS).regions;
    expect(r).toMatchObject({ side: "only_in_b", lines: { axis: 2 } });
    expect(Math.abs(r!.lines.skipped / r!.lines.count - 0.5)).toBeLessThan(0.1);
    expect(Math.abs(r!.volume! - 100)).toBeLessThan(2);
  });

  it("refuses when its searches take too long, as in stacks of many thin plates", () => {
    const stack = (n: number, up: number) => joined(...Array.from({ length: n }, (_, k) => cuboid([0, 0, 0.1 * k + up], [50, 50, 0.1 * k + 0.05 + up])));
    const compared = (n: number, maxSearch?: number) => compareMeshes(stack(n, 0), stack(n, 0.025), { ...OPTIONS, spacing: 1000, measure: false, ...(maxSearch ? { maxSearch } : {}) });
    expect(compared(20).aToB.max).toBeCloseTo(0.025, 6);
    expect(compared(20, 1_000_000).aToB.max).toBeCloseTo(0.025, 6);
    // Ten times the plates: each ray meets ten times as many, from ten times as many places.
    expect(() => compared(200, 1_000_000)).toThrow(/one behind another .* a larger `spacing` or fewer `max_points`/);
  });

  it("counts every triangle its searches test, also those that lie on each other", () => {
    const one = [0, 0, 0, 10, 0, 1, 0, 10, 2], many = Float64Array.from({ length: 9 * 1000 }, (_, i) => one[i % 9]!);
    const searches: ((t: TriangleTree) => unknown)[] = [(t) => t.crossings(1, 1, -5, [0.01, 0.02, 1]), (t) => t.nearest(9, 9, 1), (t) => t.hasNear(9, 9, 1, 8, () => false), (t) => t.nearestOf(9, 9, 1, 8, () => false)];
    for (const search of searches) {
      const work = { left: 10_000 };
      search(new TriangleTree(many, work));
      expect(10_000 - work.left).toBeGreaterThan(200);
      expect(() => search(new TriangleTree(many, { left: 100 }))).toThrow("one behind another");
    }
    expect(new TriangleTree(many).crossings(1, 1, -5, [0.01, 0.02, 1])).toBe(1000);
  });

  it("does not take material beyond a thin cavity for what lies beside the surface", () => {
    const inward = (m: CompareMesh): CompareMesh => ({ ...m, indices: Array.from(m.indices).reverse() });
    const plate = cuboid([0, 0, 0], [3, 3, 0.15]), cavity = (z: number) => inward(cuboid([0.5, 0.5, z], [2.5, 2.5, z + 0.01]));
    // From one cavity to the other it is about the tolerance: all surfaces are within 0.042 mm of the plate's.
    const twice = joined(plate, cavity(0.01), cavity(0.108));
    for (const tolerance of [0.09, 0.1, 0.11]) {
      for (const [a, b] of [[plate, twice], [twice, plate]] as const) {
        const c = compareMeshes(a, b, { ...OPTIONS, tolerance });
        expect(c.regions, `${tolerance}`).toEqual([]);
        expect(Math.max(c.aToB.max, c.bToA.max)).toBeCloseTo(0.042, 6);
      }
    }
    // One as thick as that is a difference.
    expect(compareMeshes(plate, joined(plate, inward(cuboid([0.5, 0.5, 0.01], [2.5, 2.5, 0.125]))), { ...OPTIONS, tolerance: 0.1 }).regions).toHaveLength(1);
    // And one hardly thicker than the tolerance.
    expect(compareMeshes(cuboid([0, 0, 0], [30, 30, 1.8]), joined(cuboid([0, 0, 0], [30, 30, 1.8]), inward(cuboid([5, 5, 0.4], [25, 25, 1.4005]))), { ...OPTIONS, tolerance: 1 }).regions).toHaveLength(1);
  });

  it("lists the largest place first, however few are asked for", () => {
    const bar = ([long, wide, high]: Vec3, turn: number, at: number): CompareMesh => {
      const m = cuboid([-long / 2, -wide / 2, 0], [long / 2, wide / 2, high]), [c, d] = [Math.cos(turn), Math.sin(turn)];
      return { ...m, positions: Array.from({ length: m.positions.length / 3 }, (_, i) => [0, 1, 2].map((k) => m.positions[3 * i + k]!)).flatMap(([x, y, z]) => [c * x! - d * y! + at, d * x! + c * y!, z!]) };
    };
    const block = cuboid([-60, 0, 0], [-40, 10, 10]);
    for (const [bars, largest] of [
      // By the few lines all places are first measured along, the smaller of the two is the larger one.
      [[bar([10, 0.75, 0.2], 0.45, 0), bar([10, 0.8, 0.2], 0.47, 30)], 1.6],
      // And the largest of three comes last.
      [[bar([20, 3, 0.2], 1.3, 0), bar([20, 3, 0.2], 1.3, 30), bar([10, 1.3, 1.04], 1.3, 60)], 13.52],
    ] as const) {
      for (const maxRegions of [1, 2]) {
        const c = compareMeshes(block, joined(block, ...bars), { ...OPTIONS, maxRegions });
        expect(c.regions).toHaveLength(maxRegions);
        expect(Math.abs(c.regions[0]!.volume! / largest - 1)).toBeLessThan(0.01);
        expect(c.regions[0]!.volume!).toBeGreaterThan(Math.max(0, ...[...c.regions.slice(1), ...c.rest].map((r) => r.volume!)));
      }
    }
  });
});
