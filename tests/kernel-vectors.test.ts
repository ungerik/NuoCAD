// What TypeScript and the kernel's Rust both do with a mesh, held together by one file of inputs and answers
// (kernel/geom/tests/meshes.json): this side makes the answers, and kernel/geom/tests and kernel/geom-solidcore/tests
// check that Rust gives the same, to the last bit. The flat faces of a mesh (`facets`), which only the kernel makes, stand
// in the same file. After a change that is meant, write the answers of the TypeScript again with
//
//   NUOCAD_WRITE_VECTORS=1 bunx vitest run tests/kernel-vectors.test.ts

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { measureMesh, meshDefects, orientMesh, weldMesh, type TriMesh } from "../src/mesh/trimesh.js";

const FILE = path.join(import.meta.dirname, "../kernel/geom/tests/meshes.json");

type Point = readonly [number, number, number];
type Corners = readonly Point[];
/** Triangles with points of their own, as a file has them. */
interface Soup { readonly name: string; readonly triangles: readonly Corners[]; readonly tolerance: number }

/** The two triangles of a flat square, or a fan of any flat outline. */
const fan = (points: Corners): Corners[] => points.slice(2).map((p, i) => [points[0]!, points[i + 1]!, p]);
const turned = (all: readonly Corners[]): Corners[] => all.map(([a, b, c]) => [a!, c!, b!]);
function box([x, y, z]: Point, [w, d, h]: Point): Corners[] {
  const at = (i: number): Point => [x + (i & 1 ? w : 0), y + (i & 2 ? d : 0), z + (i & 4 ? h : 0)];
  return [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap((q) => fan(q.map(at)));
}
/** A block with a square hole through it, whose top and bottom are faces with a hole. */
function frame(): Corners[] {
  const ring = (r: number, z: number): Point[] => [[-r, -r, z], [r, -r, z], [r, r, z], [-r, r, z]];
  const [out, inn, OUT, INN] = [ring(10, 0), ring(4, 0), ring(10, 5), ring(4, 5)];
  return [0, 1, 2, 3].flatMap((i) => {
    const j = (i + 1) % 4;
    return [[OUT[i]!, OUT[j]!, INN[j]!, INN[i]!], [out[j]!, out[i]!, inn[i]!, inn[j]!], [out[i]!, out[j]!, OUT[j]!, OUT[i]!], [inn[j]!, inn[i]!, INN[i]!, INN[j]!]].flatMap(fan);
  });
}
/** A ball of flat sides, off the origin and with no round numbers. */
function ball(sides: number): Corners[] {
  const at = (i: number, k: number): Point => {
    const [u, v] = [(2 * Math.PI * (i % sides)) / sides, (Math.PI * k) / sides];
    // Rounded: a sine may differ in its last bit from one engine to another, and these are inputs.
    return [0.1 + 7.3 * Math.sin(v) * Math.cos(u), -3.7 + 7.3 * Math.sin(v) * Math.sin(u), 1 / 3 + 7.3 * Math.cos(v)].map((x) => Math.round(x * 1e9) / 1e9) as unknown as Point;
  };
  const all: Corners[] = [];
  for (let k = 0; k < sides; k++) for (let i = 0; i < sides; i++) all.push([at(i, k), at(i, k + 1), at(i + 1, k + 1)], [at(i, k), at(i + 1, k + 1), at(i + 1, k)]);
  return all;
}

const SOUPS: readonly Soup[] = [
  { name: "a box", triangles: box([0, 0, 0], [10, 20, 5]), tolerance: 0.01 },
  { name: "a box inside out", triangles: turned(box([1, 2, 3], [0.1, 0.2, 0.3])), tolerance: 0.01 },
  { name: "a box with some triangles turned", triangles: box([0, 0, 0], [10, 10, 10]).map((t, i) => (i % 5 === 1 ? turned([t])[0]! : t)), tolerance: 0.01 },
  { name: "a box with a void, and one beside it", triangles: [...box([0, 0, 0], [30, 30, 30]), ...turned(box([10, 10, 10], [5, 5, 5])), ...box([50, 0, 0], [1, 1, 1])], tolerance: 0.01 },
  { name: "a block with a hole through it", triangles: frame(), tolerance: 0.01 },
  { name: "a ball, each side a face", triangles: ball(12), tolerance: 1e-6 },
  { name: "a ball, sides joined within a wide tolerance", triangles: ball(12), tolerance: 0.8 },
  { name: "an open sheet of two squares, one turned", triangles: [...fan([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]), ...turned(fan([[10, 0, 0], [20, 0, 0], [20, 10, 0], [10, 10, 0]]))], tolerance: 0.01 },
  // The side from (0,0,0) to (10,0,0) has a point in its middle on one side alone, which a triangle of no area closes.
  { name: "a wedge with a triangle of no area", triangles: [
    [[0, 0, 0], [0, 10, 0], [10, 0, 0]], [[0, 0, 0], [5, 0, 0], [0, 0, 10]], [[5, 0, 0], [10, 0, 0], [0, 0, 10]],
    [[0, 0, 0], [10, 0, 0], [5, 0, 0]], [[0, 0, 0], [0, 0, 10], [0, 10, 0]], [[10, 0, 0], [0, 10, 0], [0, 0, 10]]], tolerance: 0.01 },
  { name: "three sheets at one side", triangles: [[[0, 0, 0], [0, 0, 10], [10, 0, 0]], [[0, 0, 0], [0, 0, 10], [-10, 1, 0]], [[0, 0, 10], [0, 0, 0], [0, 10, 0]]], tolerance: 0.01 },
  // The points of one triangle say 0 and those of the other -0, first one way round and then the other.
  { name: "both forms of zero", triangles: [[[0, -0, 0], [1, 0, -0], [0, 1, 0]], [[-0, 0, 0], [0, 1, -0], [-1, -0, 0]]], tolerance: 0.01 },
  { name: "triangles that collapse", triangles: [[[1, 1, 1], [1, 1, 1], [2, 2, 2]], [[0, 0, 0], [1, 0, 0], [0, 1, 0]]], tolerance: 0.01 },
];

const list = (m: TriMesh) => ({ positions: [...m.positions], indices: [...m.indices] });

function answers({ name, triangles, tolerance }: Soup) {
  const positions = triangles.flat(2), corners = triangles.flatMap((_, t) => [3 * t, 3 * t + 1, 3 * t + 2]);
  const welded = weldMesh(positions, corners, 0), oriented = orientMesh(welded).mesh;
  const { open, overShared } = meshDefects(oriented), measured = measureMesh(oriented);
  return {
    name, positions, triangles: corners, tolerance,
    welded: list(welded), oriented: list(oriented), open, overShared,
    area: measured.area_mm2, volume: measured.volume_mm3,
  };
}

/** JSON with the sign of zero, which JSON.stringify leaves out and JSON.parse reads. */
const json = (x: unknown): string => JSON.stringify(x, (_, v: unknown) => (Object.is(v, -0) ? "-0" : v)).replaceAll('"-0"', "-0");

type Kept = ReturnType<typeof answers> & { readonly facets: readonly { readonly loops: readonly unknown[] }[] | null };
const kept = (): Kept[] => JSON.parse(fs.readFileSync(FILE, "utf8")) as Kept[];

describe("the shared vectors", () => {
  it("are what TypeScript answers", () => {
    const now = SOUPS.map(answers);
    if (process.env.NUOCAD_WRITE_VECTORS === "1") {
      // The faces stay as they are; for a new mesh, the test in Rust says which ones it made.
      const facets = new Map(kept().map((k) => [k.name, k.facets]));
      fs.writeFileSync(FILE, `[\n${now.map((x) => json({ ...x, facets: facets.get(x.name) ?? null })).join(",\n")}\n]\n`);
    }
    expect(JSON.parse(json(now))).toEqual(kept().map(({ facets: _, ...rest }) => rest));
  });

  it("hold both forms of zero", () => {
    expect(answers(SOUPS.find((x) => x.name === "both forms of zero")!).oriented.positions.filter((x) => Object.is(x, -0)).length).toBeGreaterThan(1);
  });

  it("reach every branch worth it", () => {
    const all = kept(), of = (name: string) => all.find((x) => x.name === name)!;
    expect(of("a box").facets).toHaveLength(6);
    expect(of("a box inside out").volume).toBeCloseTo(0.006, 12);
    expect(of("a block with a hole through it").facets!.map((f) => f.loops.length).sort()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 2, 2]);
    expect(of("a ball, sides joined within a wide tolerance").facets!.length).toBeLessThan(of("a ball, each side a face").facets!.length);
    expect(of("a wedge with a triangle of no area")).toMatchObject({ open: 0, overShared: 0 });
    expect(of("a wedge with a triangle of no area").facets).toHaveLength(4);
    expect(of("three sheets at one side").overShared).toBeGreaterThan(0);
  });
});
