// The kernel gate's harness (tests/kernel-gate/, docs/kernel-gate-km0-measuring.md), checked with the kernel module as
// both adapters: as it is, and with one thing wrong at a time. Each fault is one the plan names or one that only one of the
// harness's reads can see.

import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import type { AnswerOf, Kernel, KernelRequest, RequestOf } from "../src/kernel/kernel.js";
import { OPS } from "../src/kernel/operations.js";
import { KernelFailure, type Body, type BooleanResult, type DisplayTessellation, type Frame, type Measures, type Profile, type RoledBody, type Topology, type Vec3 } from "../src/kernel/types.js";
import { meshBody } from "../src/kernel/meshbody.js";
import { initKernel } from "../src/kernel/load-module.js";
import type { ModuleKernel } from "../src/kernel/module.js";
import type { SecondAdapter } from "./kernel-gate/adapter.js";
import { bodiesIn, exchangeBodies } from "./kernel-gate/bodies.js";
import { Comparison } from "./kernel-gate/compare.js";
import { frozenSet, inFrozenSet, recordingOf, type FrozenSet } from "./kernel-gate/frozen.js";
import { behindHandles } from "./kernel-gate/handles.js";
import { LEFT_OUT, OWN_KERNEL } from "./kernel-gate/left-out.js";
import { SLICE, type SliceOp } from "./kernel-gate/slice.js";
import { disturbance } from "./kernel-gate/module.js";
import { sorted } from "./kernel-gate/moved.js";
import { alone, newOpTally, pair, Watch } from "./kernel-gate/pair.js";
import { CallRecorder } from "./kernel-gate/recorder.js";
import { gateFromEnvironment, type GateReport } from "./kernel-gate/switch.js";
import { verdictOf, type VitestResult } from "./kernel-gate/verdict.js";
import { wrapped, type Run } from "./kernel-gate/wrapped.js";
import { meta, must, solver } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const at = (origin: Vec3): Frame => ({ ...XY, origin });
const roled = (x: { body: Body; topology: Topology }): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
const circle = (r: number, curveId: string) => ({ segments: [{ kind: "circle" as const, center: [0, 0] as const, r, curveId }] });
const RING: Profile = { outer: circle(10, "c1"), holes: [circle(4, "c2")], area: Math.PI * 84 };

let kernel: ModuleKernel;
beforeAll(async () => void (kernel = await initKernel()));

type Faults = { readonly [O in SliceOp]?: (answer: AnswerOf<RequestOf<O>>, request: RequestOf<O>) => unknown };

/** The kernel module as the second adapter, with what it answers to some requests changed. */
const wrong = (faults: Faults, ops = SLICE as readonly SliceOp[]): SecondAdapter => running((run) => (request) => {
  const r = run(request), change = faults[request.op as SliceOp] as ((answer: unknown, request: KernelRequest) => unknown) | undefined;
  return r.ok && change ? { ...r, value: change(r.value, request) } : r;
}, ops);

/** The kernel module as the second adapter, with `other` in place of its `run`. */
function running(other: (run: Run) => Run, ops: readonly SliceOp[] = SLICE): SecondAdapter {
  const right = behindHandles(kernel);
  return { name: "a faulty adapter", ops, kernel: wrapped(right, other((request) => right.run(request))) };
}

/** What the harness reports when `work` runs on the kernel module beside `second`. */
function found(second: SecondAdapter, work: (k: Kernel) => void): string | null {
  const watch = new Watch();
  work(pair(kernel, second, watch));
  return watch.take();
}

const swap = <T,>(xs: readonly T[], i: number, j: number): T[] => xs.map((x, k) => (k === i ? xs[j]! : k === j ? xs[i]! : x));
/** `t` with the names of the faces `a` and `b` exchanged, and nothing else. */
const renamed = (t: Topology, a: string, b: string): Topology => ({ ...t, faces: t.faces.map((f) => (f.role === a ? { ...f, role: b } : f.role === b ? { ...f, role: a } : f)) });

const box = (k: Kernel, origin: Vec3 = [0, 0, 0], size: Vec3 = [20, 20, 20]) => k.take({ op: "primitive", solid: { kind: "box", size }, frame: at(origin) });
/** A box cut through the middle: two pieces, each face of the box in two but for its ends. */
const halves = (k: Kernel) => k.take({ op: "boolean", operation: "cut", target: roled(box(k)), tools: [roled(box(k, [9, -1, -1], [2, 22, 22]))] });

describe("two adapters that agree", () => {
  // A body the second adapter gave says nothing of itself, so each later call only works if it was handed its own.
  it("give no difference, and the caller the first's results", () => {
    const watch = new Watch(), k = pair(kernel, wrong({}), watch);
    const plate = box(k), cut = halves(k), ring = k.take({ op: "extrude", profiles: [RING], frame: XY, extent: { type: "distance", distance: 5, direction: "positive" } });
    const moved = k.take({ op: "transform", body: cut.body!, matrix: [1, 0, 0, 30, 0, 1, 0, 0, 0, 0, 1, 0] });
    const round = k.take({ op: "fillet", body: plate.body, edges: [plate.topology.edges[0]!.midpoint], radius: 2 });
    for (const body of [plate.body, cut.body!, moved, round.body, ring.body]) {
      expect(k.take({ op: "measure", body })).toEqual(kernel.take({ op: "measure", body }));
      k.take({ op: "topology", body });
      k.take({ op: "tessellate", body, purpose: "display", tolerance: 0.1 });
      k.take({ op: "tessellate", body, purpose: "print", tolerance: 0.1 });
    }
    expect(k.take({ op: "meets", a: plate.body, b: moved })).toBe(false);
    expect(k.take({ op: "facesShare", a: plate.body, face: 0, b: plate.body, other: 0 })).toBe("same");
    expect(() => k.take({ op: "fillet", body: plate.body, edges: [plate.topology.edges[0]!.midpoint], radius: 50 })).toThrow(KernelFailure);
    expect(watch.take()).toBeNull();
    expect(watch.of("fillet")).toMatchObject({ calls: 2, refused: 1, bodies: 1, different: 0 });
    expect(watch.of("tessellate")).toMatchObject({ meshes: 10, sameMeshes: 10 });
    const mesh = watch.of("tessellate");
    expect(mesh.values).toBeGreaterThan(1000);
    expect(mesh.identical).toBe(mesh.values);
    const t = watch.of("primitive");
    expect(t.values).toBeGreaterThan(100);
    expect(t.identical).toBe(t.values);
  });

  it("agree on a mesh body, which is no adapter's own", () => {
    const tetrahedron = meshBody({ positions: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
    expect(found(wrong({}), (k) => void k.take({ op: "measure", body: k.take({ op: "transform", body: tetrahedron, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }) }))).toBeNull();
  });

  it("still agree when unrelated memory is allocated before every call", () => {
    const watch = new Watch(), disturb = disturbance(kernel);
    let times = 0;
    const k = pair(kernel, wrong({}), watch, () => (times++, disturb()));
    halves(k);
    expect(watch.take()).toBeNull();
    expect(times).toBe(6);
  });
});

describe("an adapter with one thing wrong is caught:", () => {
  // The box is the same from every side: only where a face lies tells `+x` from `-x`.
  it("two roles swapped between like faces of a symmetric part", () => {
    const said = found(wrong({ primitive: (r) => ({ ...r, topology: renamed(r.topology, "+x", "-x") }) }), (k) => void box(k));
    expect(said).toContain("faces in the same places have other names");
    expect(said).toMatch(/face \d: `\+x` at \(20, 10, 10\), the second adapter `-x` at \(20, 10, 10\)/);
  });

  it("a number moved between two faces that share a role", () => {
    const second = wrong({ boolean: (r) => ({ ...r, topology: { ...r.topology, faces: r.topology.faces.map((f) => (f.role.endsWith("+z") ? { ...f, role: `${f.role}#2`, of: f.role } : f.role.endsWith("+z#2") ? { index: f.index, role: f.role.slice(0, -2), center: f.center, normal: f.normal } : f)) } }) });
    expect(found(second, (k) => void halves(k))).toMatch(/faces in the same places have other names\n.*`\+z` at .*`\+z#2` of \+z/);
  });

  it("another order of faces", () => {
    const second = wrong({ primitive: (r) => ({ ...r, topology: { ...r.topology, faces: swap(r.topology.faces, 1, 4).map((f, index) => ({ ...f, index })) } }) });
    expect(found(second, (k) => void box(k))).toContain("the faces come in another order");
  });

  it("another order of edges or of corners", () => {
    const edges = wrong({ primitive: (r) => ({ ...r, topology: { ...r.topology, edges: swap(r.topology.edges, 0, 3).map((e, index) => ({ ...e, index })) } }) });
    expect(found(edges, (k) => void box(k))).toContain("the edges come in another order");
    const corners = wrong({ topology: (t) => ({ ...t, vertices: swap(t.vertices!, 0, 3).map((e, index) => ({ ...e, index })) }) });
    expect(found(corners, (k) => void box(k))).toContain("the corners come in another order");
  });

  // The two walls of a ring have one centre between them: names, centres and measures all agree when they are exchanged
  // in the body, and only the radius of the wall tells.
  it("a role on another surface with the same centre", () => {
    const ring = (k: Kernel) => k.take({ op: "extrude", profiles: [RING], frame: XY, extent: { type: "distance", distance: 5, direction: "positive" } });
    const walls = kernel.take({ op: "faceSurfaces", body: ring(kernel).body }).flatMap((s, i) => (s.kind === "cylinder" ? [i] : [])) as [number, number];
    expect(walls).toHaveLength(2);
    const said = found(wrong({ faceSurfaces: (s) => swap(s, ...walls) }), (k) => void ring(k));
    expect(said).toContain("the body's surfaces:");
    expect(said).toMatch(/its radius: \((10|4)\), the second adapter \((10|4)\)/);
  });

  it.each([
    ["the reason", (e: KernelFailure) => new KernelFailure(e.operation, `${e.detail}.`, e.inputSummary)],
    ["what it was asked of", (e: KernelFailure) => new KernelFailure(e.operation, e.detail, "one edge")],
    ["the operation", (e: KernelFailure) => new KernelFailure("round", e.detail, e.inputSummary)],
  ])("a changed failure sentence: %s", (_, other) => {
    const faulty = running((run) => (request) => {
      const r = run(request);
      if (!r.ok) throw other(KernelFailure.of(r.failure));
      return r;
    });
    const said = found(faulty, (k) => {
      const b = box(k);
      expect(() => k.take({ op: "fillet", body: b.body, edges: "all", radius: 50 })).toThrow(KernelFailure);
    });
    expect(said).toContain("the failure: \"fillet: ");
  });

  it("a failure where the first adapter builds, and a result where it refuses", () => {
    const refuses = wrong({ meets: () => { throw new KernelFailure("meets", "not today", "two bodies"); } });
    expect(found(refuses, (k) => void k.take({ op: "meets", a: box(k).body, b: box(k).body }))).toContain('returned a result, the second adapter refused with "meets: not today (two bodies)"');
    const builds = running((run) => (request) => run(request.op === "fillet" ? { ...request, radius: 1 } : request));
    expect(found(builds, (k) => void expect(() => k.take({ op: "fillet", body: box(k).body, edges: "all", radius: 50 })).toThrow())).toContain("the second adapter returned a result");
  });

  it.each([
    ["volume", (m: Measures) => ({ ...m, volume_mm3: m.volume_mm3! * (1 + 2e-6) }), "volume (mm³)"],
    ["area", (m: Measures) => ({ ...m, area_mm2: m.area_mm2 * (1 - 2e-6) }), "area (mm²)"],
    ["bounding box", (m: Measures) => ({ ...m, bbox: { ...m.bbox, max: [20, 20, 20.00011] as Vec3 } }), "bounding box, its greatest corner"],
    ["centre of mass", (m: Measures) => ({ ...m, center_of_mass: [10, 10.0002, 10] as Vec3 }), "centre of mass"],
    ["not a number", (m: Measures) => ({ ...m, area_mm2: NaN }), "area (mm²)"],
  ])("a measure outside the tolerance: %s", (_, change, said) => {
    expect(found(wrong({ measure: change }), (k) => void box(k))).toContain(said);
  });

  it("what faces share, whether bodies meet, how many solids are left", () => {
    const pairOf = (k: Kernel) => [box(k).body, box(k, [0, 0, 20]).body] as const;
    expect(found(wrong({ facesShare: () => null }), (k) => { const [a] = pairOf(k); k.take({ op: "facesShare", a, face: 0, b: a, other: 0 }); })).toContain("what the faces share");
    expect(found(wrong({ meets: (x) => !x }), (k) => { const [a, b] = pairOf(k); k.take({ op: "meets", a, b }); })).toContain("whether they meet");
    expect(found(wrong({ boolean: (r) => ({ ...r, pieces: 1 }) }), (k) => void halves(k))).toContain("solids: 2, the second adapter 1");
    expect(found(wrong({ boolean: (r) => ({ ...r, warning: "thin" }) }), (k) => void halves(k))).toContain("its fields");
  });

  it("a body where the first adapter leaves none, and none where it leaves one", () => {
    const second = wrong({ boolean: (r: BooleanResult) => ({ ...r, body: null }) });
    const said = found(second, (k) => {
      const { body } = halves(k);
      // The caller still has the first adapter's body; nothing can be compared of what is done with it.
      k.take({ op: "measure", body: body! });
    });
    expect(said).toContain("whether anything is left: true, the second adapter false");
    expect(said).toContain("a body in its request was made by neither adapter");
  });

  it("a mesh inside out, one with a face missing, and one off its body", () => {
    const mesh = (k: Kernel) => void k.take({ op: "tessellate", body: box(k).body, purpose: "display", tolerance: 0.1 });
    const display = (change: (m: DisplayTessellation) => Partial<DisplayTessellation>) => wrong({ tessellate: (m) => ({ ...m, ...change(m as DisplayTessellation) }) });
    expect(found(display((m) => ({ indices: m.indices.slice().reverse(), faces: m.faces.map((f) => ({ ...f, start: m.indices.length - f.start - f.count })) })), mesh)).toContain("meshed face 0 faces (-400, 0, 0) with 400.000 mm², the second adapter's (400, 0, 0)");
    expect(found(display((m) => ({ faces: m.faces.map((f, i) => (i === 2 ? { ...f, count: 0 } : f)) })), mesh)).toContain("some belong to none");
    expect(found(display((m) => ({ indices: m.indices.map((v, i) => (i < m.faces[0]!.count - 3 ? v : i < m.faces[0]!.count ? m.indices[0]! : v)) })), mesh)).toMatch(/meshed face 0/);
    expect(found(display((m) => ({ positions: m.positions.map((x) => x + 0.5) })), mesh)).toMatch(/meshed face 0 spans/);
    // Other triangles for the same faces are no difference, and are counted.
    const watch = new Watch(), k = pair(kernel, display((m) => ({ indices: m.indices.map((_, i) => m.indices[i - (i % 3) + ((i + 1) % 3)]!) })), watch);
    mesh(k);
    expect(watch.take()).toBeNull();
    expect(watch.of("tessellate")).toMatchObject({ meshes: 1, sameMeshes: 0 });
  });

  // The volume counted from the mesh's first corner does not see the three faces that meet there: each face is looked at.
  it("a mesh with any one face turned over", () => {
    const mesh = (k: Kernel, purpose: "display" | "print") => void k.take({ op: "tessellate", body: box(k).body, purpose, tolerance: 0.1 });
    for (const purpose of ["display", "print"] as const) for (let i = 0; i < 6; i++) {
      const turned = wrong({ tessellate: (m) => { const { start, count } = m.faces[i]!; return { ...m, indices: m.indices.map((v, k) => (k < start || k >= start + count ? v : m.indices[k - (k % 3) + (2 - (k % 3))]!)) }; } });
      expect(found(turned, (k) => mesh(k, purpose)), `${purpose}, face ${i}`).toContain(`meshed face ${i} faces`);
    }
  });

  // Such a wall's triangles add up to nothing as vectors, whichever way it faces, and beside a long pin or a large plate
  // what it encloses is little.
  it("the round wall of a long pin or of a small hole turned over, its normals with it", () => {
    const pin = (r: number, height: number, origin: Vec3 = [0, 0, 0]) => kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: r, height }, frame: at(origin) });
    const plate = kernel.take({ op: "boolean", operation: "cut", target: roled(kernel.take({ op: "primitive", solid: { kind: "box", size: [300, 200, 10] }, frame: XY })), tools: [roled(pin(3, 30, [150, 100, -5]))] }).body!;
    for (const [body, tolerance] of [[pin(1, 60).body, 0.1], [pin(1, 250).body, 0.01], [pin(0.5, 60).body, 0.1], [plate, 0.01], [plate, 0.1]] as const) for (const purpose of ["display", "print"] as const) {
      const m = kernel.take({ op: "tessellate", body, purpose, tolerance }), wall = kernel.take({ op: "faceSurfaces", body }).findIndex((s) => s.kind === "cylinder"), { start, count } = m.faces[wall]!;
      const isIn = (i: number) => i >= start && i < start + count, points = new Set(m.indices.filter((_, i) => isIn(i)));
      const turned = { ...m, indices: m.indices.map((v, i) => (isIn(i) ? m.indices[i - (i % 3) + (2 - (i % 3))]! : v)), ...(m.purpose === "display" ? { normals: m.normals.map((x, i) => (points.has(Math.floor(i / 3)) ? -x : x)) } : {}) };
      const c = new Comparison();
      c.mesh(m, turned, tolerance);
      expect(c.lines.join("\n")).toContain(`meshed face ${wall} faces the other way`);
    }
  });

  it("a mesh of no numbers, of points that are not there, and one coarser than asked for", () => {
    const mesh = (k: Kernel) => void k.take({ op: "tessellate", body: k.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 20 }, frame: XY }).body, purpose: "display", tolerance: 0.01 });
    expect(found(wrong({ tessellate: (m) => ({ ...m, positions: m.positions.map(() => NaN) }) }), mesh)).toContain("its points are no numbers");
    for (const gone of [{ positions: new Float32Array() }, { positions: undefined }]) expect(found(wrong({ tessellate: (m) => ({ ...m, ...gone }) }), mesh)).not.toBeNull();
    expect(found(wrong({ tessellate: (m) => ({ ...m, indices: m.indices.map((v) => v + 100_000) }) }), mesh)).toContain("a point that is not there");
    const coarse = running((run) => (request) => run(request.op === "tessellate" ? { ...request, tolerance: 5 * request.tolerance } : request));
    expect(found(coarse, mesh)).toMatch(/\d+ triangles, the second adapter \d+/);
  });

  // Each keeps every face's box, area and facing, or the whole's volume: what tells is how the triangles hang together.
  it("a print mesh that is not welded, and a triangle twice in place of its neighbour", () => {
    const mesh = (purpose: "display" | "print") => (k: Kernel) => void k.take({ op: "tessellate", body: box(k).body, purpose, tolerance: 0.1 });
    const unwelded = wrong({ tessellate: (m) => ({ ...m, positions: Float32Array.from(m.indices.length ? [...m.indices].flatMap((v) => [...m.positions.slice(3 * v, 3 * v + 3)]) : []), indices: m.indices.map((_, i) => i) }) });
    expect(found(unwelded, mesh("print"))).toContain("open edges of the print mesh: 0, the second adapter 36");
    const twice = wrong({ tessellate: (m) => ({ ...m, indices: m.indices.map((v, i) => (i >= 3 && i < 6 ? m.indices[i - 3]! : v)) }) });
    expect(found(twice, mesh("print"))).toContain("open edges of the print mesh: 0");
    expect(found(twice, mesh("display"))).toContain("edges of the mesh that two triangles run the same way: 0, the second adapter 3");
  });

  it("normals on the wrong side, and edge lines that are coarse or take another way", () => {
    const mesh = (k: Kernel) => void k.take({ op: "tessellate", body: k.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 20 }, frame: XY }).body, purpose: "display", tolerance: 0.01 });
    const display = (change: (m: DisplayTessellation) => Partial<DisplayTessellation>) => wrong({ tessellate: (m) => ({ ...m, ...change(m as DisplayTessellation) }) });
    expect(found(display((m) => ({ normals: m.normals.map((x) => -x) })), mesh)).toMatch(/\d+ of its \d+ corners have a normal that points away/);
    // A triangle may be ten thousand times as long as wide and still have its sides.
    expect(found(display((m) => ({ normals: m.normals.map((x) => -x) })), (k) => void k.take({ op: "tessellate", body: k.take({ op: "primitive", solid: { kind: "cylinder", radius: 1, height: 2000 }, frame: XY }).body, purpose: "display", tolerance: 0.1 }))).toMatch(/meshed face 0: 252 of its 252 corners have a normal that points away/);
    // One corner of a flat face is enough.
    expect(found(display((m) => ({ normals: m.normals.map((x, i) => (i < 3 ? -x : x)) })), (k) => void k.take({ op: "tessellate", body: box(k).body, purpose: "display", tolerance: 0.1 }))).toMatch(/meshed face 0: \d of its 6 corners have a normal that points away/);
    expect(found(display((m) => ({ normals: m.normals.map((x, i) => (i < 3 ? 0 : x)) })), mesh)).toMatch(/\d of its \d+ corners have a normal that is not of length 1/);
    // A circle as a square on its tip: the same box, the same number of pieces, up to 2.9 mm inside.
    const square = display((m) => ({ lines: m.lines.map((x, i) => { const k = i - (i % 3), r = Math.abs(m.lines[k]!) + Math.abs(m.lines[k + 1]!); return i % 3 === 2 ? x : (10 * x) / r; }) }));
    expect(found(square, mesh)).toMatch(/meshed edge \d: the two lines lie up to 2\.\d+ mm apart/);
    // Every other point of the lines left out.
    const coarse = display((m) => {
      const lines: number[] = [], edges = m.edges.map((e) => {
        const start = lines.length / 3;
        for (let k = e.start; k < e.start + e.count; k += 4) lines.push(...m.lines.slice(3 * k, 3 * k + 3), ...m.lines.slice(3 * Math.min(k + 3, e.start + e.count - 1), 3 * Math.min(k + 3, e.start + e.count - 1) + 3));
        return { ...e, start, count: lines.length / 3 - start };
      });
      return { lines: Float32Array.from(lines), edges };
    });
    // One piece left out of the middle of each edge: its ends still lie on the pieces beside it.
    const gap = display((m) => {
      const lines: number[] = [], edges = m.edges.map((e) => {
        const start = lines.length / 3, middle = e.start + 2 * Math.floor(e.count / 4);
        for (let k = e.start; k < e.start + e.count; k += 2) if (k !== middle) lines.push(...m.lines.slice(3 * k, 3 * k + 6));
        return { ...e, start, count: lines.length / 3 - start };
      });
      return { lines: Float32Array.from(lines), edges };
    });
    expect(found(gap, mesh)).toMatch(/meshed edge \d: 62\.8\d* mm of line, the second adapter 6[12]\.\d+/);
    const loose = display((m) => ({ lines: Float32Array.from([...m.lines, 0, 0, 0, 50, 0, 0]) }));
    expect(found(loose, mesh)).toContain("points of line that belong to no edge: 0, the second adapter 2");
    expect(found(coarse, mesh)).toMatch(/\d+ pieces of line for edge \d, the second adapter \d+/);
  });

  // An open surface encloses nothing of its own; what is counted for it must not depend on which corner comes first.
  it("but not an open sheet whose triangles start at other corners", () => {
    const m = kernel.take({ op: "tessellate", body: kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 20 }, frame: at([300, 0, 0]) }).body, purpose: "display", tolerance: 0.1 });
    const wall = m.faces.reduce((f, g) => (g.count > f.count ? g : f));
    const sheet = { ...m, indices: m.indices.slice(wall.start, wall.start + wall.count), faces: [{ ...wall, start: 0 }] };
    const c = new Comparison();
    c.mesh(sheet, { ...sheet, indices: sheet.indices.map((_, i) => sheet.indices[i - (i % 3) + ((i + 1) % 3)]!) }, 0.1);
    expect(c.lines).toEqual([]);
  });

  // JSON and other languages know null where the type says number; JavaScript would count with it as 0.
  it("null for a number, and a surface with the name of another kind", () => {
    expect(found(wrong({ primitive: (r) => ({ ...r, topology: { ...r.topology, faces: r.topology.faces.map((f) => ({ ...f, center: f.center.map((x) => x || null) })) } }) }), (k) => void box(k))).toContain("faces lie elsewhere");
    expect(found(wrong({ measure: (m) => ({ ...m, bbox: { ...m.bbox, min: [null, null, null] } }) }), (k) => void box(k))).toContain("bounding box, its least corner");
    // null is what an open shell's volume is; NaN is no volume at all.
    const c = new Comparison(), open = { ...kernel.take({ op: "measure", body: box(kernel).body }), volume_mm3: null };
    c.measures(open, { ...open, volume_mm3: NaN });
    expect(c.lines).toEqual(['volume: null, the second adapter "NaN"']);
    expect(found(wrong({ faceSurfaces: (s) => s.map(() => ({ kind: "other", type: "plane", marks: [], sizes: [] })) }), (k) => void box(k))).toContain("its surface's kind: \"plane\", the second adapter \"other\"");
  });

  // The app tries a failed boolean again tool by tool only after a KernelFailure.
  it("the right sentence in a failure of another class", () => {
    const second = running((run) => (request) => {
      const r = run(request);
      if (r.ok) return r;
      const { message, detail, inputSummary } = KernelFailure.of(r.failure);
      throw Object.assign(new Error(message), { detail, inputSummary });
    });
    const said = found(second, (k) => void expect(() => k.take({ op: "fillet", body: box(k).body, edges: "all", radius: 50 })).toThrow(KernelFailure));
    expect(said).toContain("the failure is a KernelFailure of src/kernel/types.ts, the second adapter's is not");
    expect(said).not.toContain("the failure: ");
  });

  // The error must be the harness's to report: thrown into a command it would look like a refusal, which a test may expect.
  it("a result of another form, which reaches no caller", () => {
    const make = (k: Kernel) => void expect(box(k).topology.faces).toHaveLength(6);
    expect(found(wrong({ primitive: ({ body }) => ({ body }) }), make)).toContain("can't be compared");
    expect(found(wrong({ faceSurfaces: () => undefined }), make)).toContain("can't be compared");
    const round: Record<string, unknown> = {};
    round.itself = round;
    expect(found(wrong({ primitive: (r) => ({ ...r, round }) }), make)).toContain("can't be compared");
    expect(found(wrong({ primitive: (r) => ({ ...r, body: { id: 0 } }) }), make)).toContain('a body is an object with __brand: "Body"');
  });

  // As the gate runs it: a command builds on the first adapter and notices nothing.
  it("under a command, which lands as if nothing were wrong", () => {
    const watch = new Watch();
    const k = pair(kernel, wrong({ boolean: (r) => ({ ...r, topology: renamed(r.topology, r.topology.faces[0]!.role, r.topology.faces[1]!.role) }) }), watch);
    const ops = new DesignOps(k, solver);
    must(ops.execute("solid.box", { length: 20, width: 20, height: 20, name: "Block" }, meta(ops, "a block")));
    expect(watch.take()).toBeNull();
    must(ops.execute("solid.cylinder", { radius: 4, height: 30, operation: "cut", targets: ["Block"] }, meta(ops, "a hole")));
    expect(watch.take()).toMatch(/call \d+, boolean:\n {2}faces/);
  });
});

// What scripts/occt-bump.sh reports of another OCCT (moved.ts).
describe("what moved, sorted", () => {
  const moved = (second: SecondAdapter) => {
    const watch = new Watch();
    box(pair(kernel, second, watch));
    return watch.moved;
  };
  const order = [1, 0, 2, 3, 4, 5];
  const reordered = (t: Topology): Topology => ({ ...t, faces: order.map((j, index) => ({ ...t.faces[j]!, index })) });

  it("is nothing for the same answers", () => expect(moved(wrong({}))).toBeNull());

  it("is names where a face is called otherwise, and where the faces come in another order", () => {
    expect(moved(wrong({ primitive: (r) => ({ ...r, topology: renamed(r.topology, "+x", "-x") }) }))).toBe("names");
    expect(moved(wrong({ primitive: (r) => ({ ...r, topology: reordered(r.topology) }), topology: reordered, faceSurfaces: (s) => order.map((j) => s[j]!) }))).toBe("names");
  });

  it("is geometry where a face lies elsewhere, where one in another order has another surface, and for a refusal", () => {
    const off = (t: Topology): Topology => ({ ...t, faces: t.faces.map((f, i) => (i ? f : { ...f, center: [f.center[0] + 0.1, f.center[1], f.center[2]] })) });
    expect(moved(wrong({ primitive: (r) => ({ ...r, topology: off(r.topology) }) }))).toBe("geometry");
    expect(moved(wrong({ topology: reordered }))).toBe("geometry");
    expect(moved(wrong({ primitive: () => { throw new KernelFailure("box", "no", "x"); } }))).toBe("geometry");
  });

  it("reads as a report, and only agreement is fine", () => {
    const tally = { ...newOpTally(), calls: 2, values: 10, identical: 10 };
    const all = { ok: true, passed: 3, failed: [], differing: [], notRun: [], notCompared: [], filesFailed: [], methods: { measure: tally } };
    expect(sorted(all)).toMatchObject({ ok: true, text: expect.stringContaining("Nothing moved") });
    const bits = sorted({ ...all, methods: { measure: { ...tally, identical: 8, worst: 0.5 } } });
    expect(bits.ok).toBe(true);
    expect(bits.text).toContain("| measure | 10 | 2 | 5.0e-1 |");
    const two = sorted({ ...all, ok: false, failed: [{ file: "a", name: "x y", why: "faces" }, { file: "a", name: "z", why: "expected 1\nto be 2" }], differing: [{ file: "a", name: "x > y", differs: "faces", moved: "names" }] });
    expect(two.ok).toBe(false);
    expect(two.text).toContain("**Names, on the same geometry:** in 1 test.");
    expect(two.text).toContain("**Geometry beyond the tolerance, or another answer:** none.");
    expect(two.text).toContain("- failed: `a`: z: expected 1");
    expect(two.text).not.toContain("failed: `a`: x y");
  });
});

describe("values within the tolerance", () => {
  it("agree, and are counted as not the same bits", () => {
    const watch = new Watch(), k = pair(kernel, wrong({ measure: (m) => ({ ...m, volume_mm3: m.volume_mm3! * (1 + 5e-7) }) }), watch);
    k.take({ op: "measure", body: box(k).body });
    expect(watch.take()).toBeNull();
    const t = watch.of("measure");
    expect(t.values - t.identical).toBe(1);
    expect(t.worst).toBeCloseTo(0.5, 3);
  });

  it("are told from others by the most of its tolerance a number used up", () => {
    const watch = new Watch();
    pair(kernel, wrong({ measure: (m) => ({ ...m, volume_mm3: m.volume_mm3! * (1 + 3e-6) }) }), watch).take({ op: "measure", body: box(kernel).body });
    // The body came from outside the pair, so nothing is compared yet.
    expect(watch.of("measure").worst).toBe(0);
    box(pair(kernel, wrong({ measure: (m) => ({ ...m, volume_mm3: m.volume_mm3! * (1 + 3e-6) }) }), watch));
    expect(watch.of("primitive").worst).toBeCloseTo(3, 3);
  });
});

describe("the memory a kernel takes", () => {
  // A runtime puts it into every snapshot, so a refusal here would keep each test that asks for one from running.
  it("is the first adapter's own answer, compared with nothing", () => {
    const watch = new Watch();
    expect(pair(kernel, wrong({}), watch).memoryBytes()).toBe(kernel.memoryBytes());
    expect(watch.take()).toBeNull();
  });
});

describe("an operation outside the slice", () => {
  // The app reads a body's surfaces and takes any failure for "cannot be read": a call that only threw would be lost.
  it("fails loudly on both and alone, and is reported though the caller goes on", () => {
    const few = wrong({}, SLICE.filter((m) => m !== "faceSurfaces"));
    for (const make of [(w: Watch) => pair(kernel as Kernel, few, w), (w: Watch) => alone(few, w)]) {
      const watch = new Watch(), k = make(watch);
      const swallowed = () => { try { return k.take({ op: "faceSurfaces", body: kernel.take({ op: "primitive", solid: { kind: "sphere", radius: 1 }, frame: XY }).body }); } catch { return []; } };
      expect(swallowed()).toEqual([]);
      expect(watch.take()).toContain("a faulty adapter does not implement faceSurfaces, and no other adapter answers for it");
      expect(() => k.take({ op: "chamfer", body: null as never, edges: "all", size: null as never })).toThrow("does not implement chamfer");
    }
  });
});

describe("the second adapter alone", () => {
  it("answers a command with bodies of its own", () => {
    const watch = new Watch(), ops = new DesignOps(alone(wrong({}), watch), solver);
    must(ops.execute("solid.box", { length: 20, width: 20, height: 20, name: "Block" }, meta(ops, "a block")));
    expect(ops.getState().bodies[0]!.measures.volume_mm3).toBeCloseTo(8000, 6);
    expect(watch.take()).toBeNull();
    expect(watch.of("primitive").calls).toBe(1);
  });
});

describe("bodies in requests and answers", () => {
  it("are found and exchanged wherever they stand, and nothing is changed in place", () => {
    const a = { __brand: "Body" } as Body, b = { __brand: "Body" } as Body, bytes = new Uint8Array(4), rule = () => "x";
    const args = [{ body: a, faceRoles: ["r"] }, [{ body: a, faces: [1] }], bytes, rule, null, 3] as const;
    expect(bodiesIn(args).map((x) => x.path)).toEqual(["0.body", "1.0.body"]);
    const out = exchangeBodies(args, () => b);
    expect([out[0].body, out[1][0]!.body, args[0].body]).toEqual([b, b, a]);
    expect(out[0].body).toBe(b);
    expect(out[2]).toBe(bytes);
    expect(out[3]).toBe(rule);
    expect(exchangeBodies(args[0].faceRoles, () => b)).toBe(args[0].faceRoles);
  });
});

describe("the recorder", () => {
  it("notes calls from outside by test, those of hooks apart, and none an adapter makes to itself", () => {
    const r = new CallRecorder(), k = r.watch(kernel);
    const body = box(k).body;
    r.start("first");
    k.take({ op: "fillet", body, edges: "all", radius: 1 }); // reads the topology itself
    k.take({ op: "measure", body });
    k.take({ op: "measure", body });
    r.end();
    r.start("second");
    r.end();
    expect(r.of("x.test.ts")).toEqual({ file: "x.test.ts", hooks: { primitive: 1 }, tests: [{ name: "first", calls: { fillet: 1, measure: 2 } }, { name: "second", calls: {} }] });
  });
});

describe("the frozen set", () => {
  const set = frozenSet();
  let recorded: readonly string[];
  beforeAll(() => {
    recorded = fs.readdirSync(path.join(import.meta.dirname, "sessions")).filter((f) => f.endsWith(".nuocad"));
  });

  it("asks only for the slice's operations, and each of them in a test and in a recorded session", () => {
    expect(set.slice).toEqual(SLICE);
    const of = (all: readonly string[]) => new Set(all.flatMap((s) => s.split(" ")));
    const tests = of(Object.values(set.tests).flatMap((ts) => Object.values(ts))), sessions = of(Object.values(set.sessions));
    expect(OPS.filter((m) => tests.has(m)).sort()).toEqual([...SLICE].sort());
    expect(OPS.filter((m) => sessions.has(m)).sort()).toEqual([...SLICE].sort());
    for (const s of set.added.filter((x) => x.endsWith(".nuocad"))) expect(recorded).toContain(s);
  });

  it("knows a recorded session's checks by the recording, and other tests by file and title", () => {
    const golden = "recorded sessions (golden, file, path) > plate.nuocad > builds what it recorded, entry by entry";
    expect(recordingOf("tests/sessions-golden.test.ts", golden)).toBe("plate.nuocad");
    expect(inFrozenSet(set, "tests/sessions-golden.test.ts", golden)).toBe(true);
    expect(inFrozenSet(set, "tests/sessions-golden.test.ts", golden.replace("plate", "webs"))).toBe(false);
    expect(inFrozenSet(set, "tests/sessions-golden.test.ts", "recorded sessions (golden, file, path) > has recordings")).toBe(false);
    const [file, tests] = Object.entries(set.tests)[0]!;
    expect(inFrozenSet(set, file, Object.keys(tests)[0]!)).toBe(true);
    expect(inFrozenSet(set, file, "another test")).toBe(false);
  });

  it("names every check of its sessions, and leaves tests out that are there", () => {
    expect(Object.keys(set.checks).sort()).toEqual(Object.keys(set.sessions).sort());
    for (const [recording, files] of Object.entries(set.checks)) for (const [file, names] of Object.entries(files)) {
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(recordingOf(file, name)).toBe(recording);
    }
    // A title is written in the source as it is, or put together there: its file at the least must exist, and no test
    // stands both in the set and in a list of those that can't be compared.
    for (const { file, name } of LEFT_OUT) expect(Object.keys(set.tests[file] ?? {}).filter((t) => t.startsWith(name)), file).toEqual([]);
    for (const [file, names] of Object.entries(OWN_KERNEL)) {
      const source = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
      for (const name of names) {
        expect(source).toContain(name.split(" > ").at(-1));
        expect(inFrozenSet(set, file, name)).toBe(false);
      }
    }
  });
});

// A run that compared nothing must not look like one that found nothing.
describe("the switches", () => {
  it.each([
    [{ KERNEL: "both " }, "KERNEL is second or both, or not set, not both "],
    [{ KERNEL_SET: "all" }, "KERNEL_SET is frozen or not set"],
    [{ KERNEL_SECOND: "x.ts" }, "KERNEL_SECOND without KERNEL=second or KERNEL=both compares nothing"],
    [{ KERNEL_DISTURB: "1", KERNEL_REPORT: "x" }, "KERNEL_DISTURB, KERNEL_REPORT without KERNEL=second or KERNEL=both"],
    [{ KERNEL: "both", KERNEL_DISTURB: "true" }, "KERNEL_DISTURB is 1 or not set, not true"],
    [{ KERNEL: "both", KERNEL_RECORD: "x" }, "KERNEL_RECORD records the calls to one kernel"],
  ])("refuse %j", (env, why) => {
    expect(() => gateFromEnvironment(env)).toThrow(why);
  });

  it("do nothing when none is set", () => {
    expect(gateFromEnvironment({})).toBeNull();
  });
});

describe("the outcome of a run of the set", () => {
  const set: FrozenSet = { ...frozenSet(), tests: { "tests/a.test.ts": { "a > one": "measure", "a > two": "measure" }, "tests/b.test.ts": { "b > one": "extrude" } }, sessions: { "s.nuocad": "extrude" }, checks: { "s.nuocad": { "tests/s.test.ts": ["s.nuocad > builds", "s.nuocad > replays"] } } };
  const file = (name: string, status: string, tests: Record<string, string>, message = "") => ({ name: `/repo/${name}`, status, message, assertionResults: Object.entries(tests).map(([fullName, s]) => ({ fullName, status: s, failureMessages: s === "failed" ? ["expected 1 to be 2"] : [] })) });
  const A = file("tests/a.test.ts", "passed", { "a one": "passed", "a two": "passed", "a three": "skipped" }), B = file("tests/b.test.ts", "passed", { "b one": "passed" }), S = file("tests/s.test.ts", "passed", { "s.nuocad builds": "passed", "s.nuocad replays": "passed" });
  const report = (differs: string | null = null): GateReport => ({ file: "tests/a.test.ts", second: "x", tests: [{ name: "a > one", differs }, { name: "a > two", differs: null }], tallies: { measure: { ...newOpTally(), calls: 2, values: 10, worst: 0.5 } } });
  /** What the harness reports of the other files, where nothing differs. */
  const others: GateReport[] = [["tests/b.test.ts", "b > one"], ["tests/s.test.ts", "s.nuocad > builds", "s.nuocad > replays"]].map(([file, ...names]) => ({ file: file!, second: "x", tests: names.map((name) => ({ name, differs: null })), tallies: {} }));
  const verdict = (files: VitestResult["testResults"], reports = [report(), ...others], named: string[] = [], exit = 0) => verdictOf(set, { testResults: files }, reports, named, "/repo", exit);

  it("is agreement when every member ran and passed", () => {
    expect(verdict([A, B, S], [report(), ...others, { ...report(), tallies: { measure: { ...newOpTally(), calls: 3, worst: 0.2 } } }])).toMatchObject({ ok: true, passed: 5, failed: [], notRun: [], methods: { measure: { calls: 5, values: 10, worst: 0.5 } } });
  });

  it("is none when a member did not run: renamed, skipped, in a file that is gone, or one check of a session", () => {
    expect(verdict([file("tests/a.test.ts", "passed", { "a one": "passed", "a second": "passed" }), B, S])).toMatchObject({ ok: false, notRun: ["tests/a.test.ts: a > two"] });
    expect(verdict([file("tests/a.test.ts", "passed", { "a one": "passed", "a two": "skipped" }), B, S]).notRun).toEqual(["tests/a.test.ts: a > two"]);
    expect(verdict([A, S]).notRun).toEqual(["tests/b.test.ts: b > one"]);
    expect(verdict([A, B, file("tests/s.test.ts", "passed", { "s.nuocad builds": "passed" })]).notRun).toEqual(["tests/s.test.ts: s.nuocad > replays"]);
  });

  it("is none when a test failed, a file did not start, vitest did not end well, or a result differs", () => {
    expect(verdict([file("tests/a.test.ts", "failed", { "a one": "failed", "a two": "passed" }), B, S])).toMatchObject({ ok: false, failed: [{ file: "tests/a.test.ts", name: "a one", why: "expected 1 to be 2" }], filesFailed: [] });
    expect(verdict([A, file("tests/b.test.ts", "failed", {}, "no module"), S])).toMatchObject({ ok: false, filesFailed: [{ file: "tests/b.test.ts", message: "no module" }] });
    expect(verdict([A, B, S], [report(), ...others], [], 1).ok).toBe(false);
    expect(verdict([A, B, S], [report("volume"), ...others])).toMatchObject({ ok: false, differing: [{ name: "a > one", differs: "volume" }] });
  });

  it("is none when a member passed and the harness reports nothing of it", () => {
    expect(verdict([A, B, S], [report(), others[1]!])).toMatchObject({ ok: false, failed: [], notRun: [], notCompared: ["tests/b.test.ts: b > one"] });
    expect(verdict([A, B, S], []).notCompared).toHaveLength(5);
  });

  it("counts only the files asked for, their sessions too, and is none when they hold no member", () => {
    expect(verdict([A], [report()], ["tests/a.test.ts"])).toMatchObject({ ok: true, notRun: [] });
    expect(verdict([file("tests/s.test.ts", "passed", {})], [], ["tests/s.test.ts"]).notRun).toHaveLength(2);
    expect(verdict([], [], ["tests/none.test.ts"])).toMatchObject({ ok: false, notRun: [], noMember: ["tests/none.test.ts"] });
    expect(verdict([A], [report()], ["tests/a.test.ts", "tests/tpyo.test.ts"])).toMatchObject({ ok: false, noMember: ["tests/tpyo.test.ts"] });
  });

  it("is none when a run of every test compared no call", () => {
    const every = (reports: readonly GateReport[]) => verdictOf(null, { testResults: [A] }, reports, [], "/repo", 0).ok;
    expect(every([report()])).toBe(true);
    expect(every([])).toBe(false);
    // A file's setup can call the kernel though every test of it is skipped.
    expect(verdictOf(null, { testResults: [file("tests/a.test.ts", "passed", { "a one": "skipped" })] }, [report()], [], "/repo", 0).ok).toBe(false);
    expect(every([{ ...report(), tallies: { measure: newOpTally() } }])).toBe(false);
  });
});
