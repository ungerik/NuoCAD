// The Blender extension (src/extensions/blender/, "Blender files" in docs/plans/2026-11-18-extensions-mesh-assemblies.md):
// a real .blend against its publisher's glTF, damaged files, and the four modifiers against shapes worked out by hand.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gzipSync } from "fflate";
import { convertFile } from "../src/formats/convert.js";
import { BLENDER } from "../src/extensions/blender/index.js";
import { unpacked } from "../src/extensions/blender/file.js";
import { IDENTITY, translation } from "../src/extensions/blender/matrix.js";
import { edgeKey, faceCount, type Poly } from "../src/extensions/blender/mesh.js";
import { mirror, repeat, solidify, subdivide, type Mirror } from "../src/extensions/blender/modifiers.js";
import { importMeshFile, readMeshFile } from "../src/mesh/import.js";
import { meshBox } from "../src/mesh/trimesh.js";
import { encodePng } from "./image-fixtures.js";

const CHAIR = new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, "fixtures/blender/plastic_monobloc_chair_01.blend")));
const IMPORTERS = BLENDER.importers!.map((importer) => ({ importer, by: { id: BLENDER.id, version: BLENDER.version } }));
const convert = (bytes: Uint8Array, files: Record<string, Uint8Array> = {}) => convertFile({ name: "chair.blend", bytes, files }, IMPORTERS);

describe("a .blend file", () => {
  it("comes in as its publisher's glTF of it does, with its material", async () => {
    const r = await convert(CHAIR);
    if (!r.ok || r.kept) throw new Error(JSON.stringify(r));
    expect(r).toMatchObject({ source: { format: "blend", by: "com.nuocad.blender 1.0.0" }, title: "Blender", warnings: [] });
    const [m, ...others] = importMeshFile(readMeshFile(r.bytes, "glb", "x"), { gap: 0.01 }).meshes;
    expect(others).toEqual([]);
    expect(m!.mesh.indices.length / 3).toBe(3356);
    const { min, max } = meshBox(m!.mesh);
    [-320.9, -291.6, 0].forEach((v, k) => expect(min[k]).toBeCloseTo(v, 0));
    [320.9, 336, 879.8].forEach((v, k) => expect(max[k]).toBeCloseTo(v, 0));
    // Its images lie beside it: named as missing, and read once given.
    expect(r.missing.length).toBeGreaterThanOrEqual(3);
    const png = encodePng(2, 2, new Uint8Array(16).fill(200));
    const whole = await convert(CHAIR, Object.fromEntries(r.missing.map((n) => [n, png])));
    if (!whole.ok || whole.kept) throw new Error(JSON.stringify(whole));
    expect(whole.missing).toEqual([]);
    const paint = readMeshFile(whole.bytes, "glb", "x").meshes[0]!.paint!;
    expect(paint.materials[0]).toMatchObject({ colorMap: expect.anything(), normalMap: expect.anything(), surfaceMap: expect.anything() });
    expect(paint.uvs!.length).toBe(6 * 3356);
  });

  it("is refused in words when it is cut short, empty of a model or something else", async () => {
    const plain = await unpacked(CHAIR);
    for (const bytes of [plain.subarray(0, 40), plain.subarray(0, plain.length >> 1), CHAIR.subarray(0, 5000), gzipSync(new TextEncoder().encode("no Blender file"))]) {
      const r = await convert(bytes);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.what).toMatch(/^[\w-]+\.blend: (?!.*(undefined|not a function|RangeError|must be))/);
    }
  });

  // The file is untrusted: whatever is wrong in it is refused or left out, and no pointer walk goes on for ever.
  it("with damaged bytes answers, whatever they are", async () => {
    const plain = await unpacked(CHAIR);
    for (let k = 0; k < 12; k++) {
      const bytes = plain.slice();
      for (let i = 0; i < 400; i++) bytes[12 + ((i * 7919 + k * 104729) * 31) % (bytes.length - 12)] = (i * 37 + k) & 255;
      expect(typeof (await convert(bytes)).ok).toBe("boolean");
    }
  }, 60_000);
});

/** Faces over points, without images, colours or creases. */
function poly(points: number[], faces: number[][]): Poly {
  const starts = [0];
  for (const f of faces) starts.push(starts.at(-1)! + f.length);
  return { points: Float64Array.from(points), starts: Int32Array.from(starts), corners: Int32Array.from(faces.flat()), slots: new Int32Array(faces.length), uvs: null, colors: null, creases: new Map(), corner: new Map() };
}
/** A cube of side 2 about the origin, its faces facing out. */
const cube = () =>
  poly([0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]), [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]);
const square = (x0 = 0) => poly([x0, 0, 0, x0 + 1, 0, 0, x0 + 1, 1, 0, x0, 1, 0], [[0, 1, 2, 3]]);

const points = (m: Poly) => m.points.length / 3;
/** How often each edge is run, one way and the other: a closed mesh facing one way runs each once in each. */
function closed(m: Poly): boolean {
  const runs = new Map<string, number>();
  for (let f = 0; f < faceCount(m); f++) {
    const c = [...m.corners.subarray(m.starts[f]!, m.starts[f + 1]!)];
    c.forEach((a, i) => runs.set(`${a}>${c[(i + 1) % c.length]}`, (runs.get(`${a}>${c[(i + 1) % c.length]}`) ?? 0) + 1));
  }
  return [...runs].every(([k, n]) => n === 1 && runs.get(k.split(">").reverse().join(">")) === 1);
}
/** Six times the volume a closed mesh encloses is the sum over its triangles; positive when it faces out. */
function volume(m: Poly): number {
  let six = 0;
  const p = (v: number) => [m.points[3 * v]!, m.points[3 * v + 1]!, m.points[3 * v + 2]!] as const;
  for (let f = 0; f < faceCount(m); f++) {
    const a = p(m.corners[m.starts[f]!]!);
    for (let i = m.starts[f]! + 1; i + 1 < m.starts[f + 1]!; i++) {
      const b = p(m.corners[i]!), c = p(m.corners[i + 1]!);
      six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
  }
  return six / 6;
}

describe("Blender's modifiers", () => {
  const acrossX: Mirror = { axes: [true, false, false], bisect: [false, false, false], flip: [false, false, false], merge: true, tolerance: 0.001, bisectTolerance: 0.001, mirrorU: false, mirrorV: false, frame: IDENTITY };

  it("Mirror doubles a half and joins it where the halves meet, facing the same way", () => {
    const m = mirror(square(), acrossX);
    expect([faceCount(m), points(m)]).toEqual([2, 6]);
    expect(Math.min(...m.points)).toBe(-1);
    // Both squares face +Z: the area the two enclose about the origin has one sign.
    const area = (f: number) => {
      const c = [...m.corners.subarray(m.starts[f]!, m.starts[f + 1]!)];
      return c.reduce((s, a, i) => s + m.points[3 * a]! * m.points[3 * c[(i + 1) % 4]! + 1]! - m.points[3 * c[(i + 1) % 4]!]! * m.points[3 * a + 1]!, 0) / 2;
    };
    expect([area(0), area(1)]).toEqual([1, 1]);
    expect(points(mirror(square(), { ...acrossX, merge: false }))).toBe(8);
  });

  it("Mirror with Bisect cuts a whole mesh at the plane first", () => {
    const whole = poly([-1, 0, 0, 2, 0, 0, 2, 1, 0, -1, 1, 0], [[0, 1, 2, 3]]);
    const m = mirror(whole, { ...acrossX, bisect: [true, false, false] });
    expect(faceCount(m)).toBe(2);
    expect([Math.min(...m.points), Math.max(...m.points)]).toEqual([-2, 2]);
  });

  it("Array sets copies in a row and merges those that touch", () => {
    const row = repeat(square(), { count: 4, step: translation(1, 0, 0) });
    expect([faceCount(row), points(row), Math.max(...row.points)]).toEqual([4, 16, 4]);
    // A point merged into another stays in the list, used by no face.
    const joined = repeat(square(), { count: 4, step: translation(1, 0, 0), merge: 0.01 });
    expect(new Set(joined.corners).size).toBe(10);
    const smooth = subdivide(joined, { levels: 2, smooth: true, useCreases: true, keepCorners: true }).mesh;
    expect(faceCount(smooth)).toBe(4 * 16);
    expect(smooth.points.every(Number.isFinite)).toBe(true);
  });

  it("Solidify gives a sheet a closed shell of the thickness named", () => {
    const shell = { thickness: 0.1, offset: -1, even: true, rim: true, shell: true, flip: false, slot: 0, rimSlot: 0 };
    const m = solidify(square(), shell, 1);
    expect([faceCount(m), points(m), closed(m)]).toEqual([6, 8, true]);
    expect(volume(m)).toBeCloseTo(0.1, 9);
    const z = [...m.points].filter((_, i) => i % 3 === 2);
    expect([Math.min(...z), Math.max(...z)]).toEqual([-0.1, 0]);
    const middle = [...solidify(square(), { ...shell, offset: 0 }, 1).points].filter((_, i) => i % 3 === 2);
    expect([Math.min(...middle), Math.max(...middle)]).toEqual([-0.05, 0.05]);
  });

  // A corner v of n faces lies on Catmull and Clark's surface at (n²·v + 4·Σe + Σf) / (n·(n + 5)), with e the far ends of
  // its edges and f the far corners of its faces: half the control cube's corner here.
  it("Subdivision smooths a cube to the surface's limit and keeps a creased one", () => {
    const how = { levels: 3, smooth: true, useCreases: true, keepCorners: false };
    const { mesh: m, levels } = subdivide(cube(), how);
    expect([levels, faceCount(m), closed(m)]).toEqual([3, 6 * 64, true]);
    // At a corner (1, 1, 1): v = 1; the three edge neighbours sum to 1 per axis; the three opposite face corners to -1.
    const limit = (9 * 1 + 4 * 1 + -1) / (3 * 8);
    const corner = Array.from({ length: points(m) }, (_, i) => i).find((i) => [0, 1, 2].every((k) => Math.abs(m.points[3 * i + k]! - limit) < 1e-9));
    expect(corner).toBeDefined();
    const sharp = cube();
    const edges = new Map<number, number>();
    for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) edges.set(edgeKey(sharp.corners[4 * f + i]!, sharp.corners[4 * f + ((i + 1) % 4)]!), 10);
    expect(volume(subdivide({ ...sharp, creases: edges }, how).mesh)).toBeCloseTo(8, 9);
    expect(volume(subdivide(cube(), { ...how, smooth: false }).mesh)).toBeCloseTo(8, 9);
  });
});
