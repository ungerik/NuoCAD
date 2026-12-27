// The kernel gate's harness (tests/kernel-gate/, docs/kernel-gate-km0-measuring.md), checked with today's adapter as the
// second one: as it is, and with one thing wrong at a time. Each fault is one the plan names or one that only one of the
// harness's reads can see.

import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { KernelFailure, type Body, type BooleanResult, type DisplayTessellation, type FaceSurface, type Frame, type GeometryKernel, type Measures, type Profile, type RoledBody, type Topology, type Vec3 } from "../src/kernel/types.js";
import { meshBody } from "../src/kernel/meshbody.js";
import type { SecondAdapter } from "./kernel-gate/adapter.js";
import { bodiesIn, exchangeBodies } from "./kernel-gate/bodies.js";
import { frozenSet, inFrozenSet, recordingOf } from "./kernel-gate/frozen.js";
import { METHODS, SLICE, type Method, type SliceMethod } from "./kernel-gate/methods.js";
import { alone, pair, Watch } from "./kernel-gate/pair.js";
import { CallRecorder } from "./kernel-gate/recorder.js";
import { behindHandles, disturbance } from "./kernel-gate/today.js";
import { kernel, meta, must, solver } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const at = (origin: Vec3): Frame => ({ ...XY, origin });
const roled = (x: { body: Body; topology: Topology }): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
const circle = (r: number, curveId: string) => ({ segments: [{ kind: "circle" as const, center: [0, 0] as const, r, curveId }] });
const RING: Profile = { outer: circle(10, "c1"), holes: [circle(4, "c2")], area: Math.PI * 84 };

type Results = { [M in SliceMethod]: ReturnType<GeometryKernel[M]> };
type Faults = { readonly [M in SliceMethod]?: (result: Results[M], ...args: Parameters<GeometryKernel[M]>) => unknown };

/** Today's adapter as the second one, with the results of some methods changed. */
function wrong(faults: Faults, methods: readonly Method[] = SLICE): SecondAdapter {
  const right = behindHandles(kernel) as Record<string, (...args: unknown[]) => unknown>;
  const changed = Object.entries(faults).map(([m, change]) => [m, (...args: unknown[]) => (change as (...a: unknown[]) => unknown)(right[m]!(...args), ...args)]);
  return { name: "a faulty adapter", methods, kernel: { ...right, ...Object.fromEntries(changed) } };
}

/** What the harness reports when `work` runs on today's adapter beside `second`. */
function found(second: SecondAdapter, work: (k: GeometryKernel) => void): string | null {
  const watch = new Watch();
  work(pair(kernel, second, watch));
  return watch.take();
}

const swap = <T,>(xs: readonly T[], i: number, j: number): T[] => xs.map((x, k) => (k === i ? xs[j]! : k === j ? xs[i]! : x));
/** `t` with the names of the faces `a` and `b` exchanged, and nothing else. */
const renamed = (t: Topology, a: string, b: string): Topology => ({ ...t, faces: t.faces.map((f) => (f.role === a ? { ...f, role: b } : f.role === b ? { ...f, role: a } : f)) });

const box = (k: GeometryKernel, origin: Vec3 = [0, 0, 0], size: Vec3 = [20, 20, 20]) => k.primitive({ kind: "box", size }, at(origin));
/** A box cut through the middle: two pieces, each face of the box in two but for its ends. */
const halves = (k: GeometryKernel) => k.boolean("cut", roled(box(k)), [roled(box(k, [9, -1, -1], [2, 22, 22]))]);

describe("two adapters that agree", () => {
  // A body the second adapter gave says nothing of itself, so each later call only works if it was handed its own.
  it("give no difference, and the caller today's results", () => {
    const watch = new Watch(), k = pair(kernel, wrong({}), watch);
    const plate = box(k), cut = halves(k), ring = k.extrude([RING], XY, { type: "distance", distance: 5, direction: "positive" });
    const moved = k.transform(cut.body!, [1, 0, 0, 30, 0, 1, 0, 0, 0, 0, 1, 0]);
    const round = k.fillet(plate.body, [plate.topology.edges[0]!.midpoint], 2);
    for (const body of [plate.body, cut.body!, moved, round.body, ring.body]) {
      expect(k.measure(body)).toEqual(kernel.measure(body));
      k.topology(body);
      k.tessellate(body, "display", 0.1);
      k.tessellate(body, "print", 0.1);
    }
    expect(k.meets(plate.body, moved)).toBe(false);
    expect(k.facesShare(plate.body, 0, plate.body, 0)).toBe("same");
    expect(() => k.fillet(plate.body, [plate.topology.edges[0]!.midpoint], 50)).toThrow(KernelFailure);
    expect(watch.take()).toBeNull();
    expect(watch.of("fillet")).toMatchObject({ calls: 2, refused: 1, bodies: 1, different: 0 });
    expect(watch.of("tessellate")).toMatchObject({ meshes: 10, sameMeshes: 10 });
    const t = watch.of("primitive");
    expect(t.values).toBeGreaterThan(100);
    expect(t.identical).toBe(t.values);
  });

  it("agree on a mesh body, which is no adapter's own", () => {
    const tetrahedron = meshBody({ positions: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
    expect(found(wrong({}), (k) => void k.measure(k.transform(tetrahedron, [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0])))).toBeNull();
  });

  it("still agree when unrelated memory is allocated before every call", () => {
    const watch = new Watch(), disturb = disturbance();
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
    const ring = (k: GeometryKernel) => k.extrude([RING], XY, { type: "distance", distance: 5, direction: "positive" });
    const walls = kernel.faceSurfaces(ring(kernel).body).flatMap((s, i) => (s.kind === "cylinder" ? [i] : [])) as [number, number];
    expect(walls).toHaveLength(2);
    const said = found(wrong({ faceSurfaces: (s: FaceSurface[]) => swap(s, ...walls) }), (k) => void ring(k));
    expect(said).toContain("the body's surfaces:");
    expect(said).toMatch(/its radius: \((10|4)\), the second adapter \((10|4)\)/);
  });

  it.each([
    ["the reason", (e: KernelFailure) => new KernelFailure(e.operation, `${e.detail}.`, e.inputSummary)],
    ["what it was asked of", (e: KernelFailure) => new KernelFailure(e.operation, e.detail, "one edge")],
    ["the operation", (e: KernelFailure) => new KernelFailure("round", e.detail, e.inputSummary)],
  ])("a changed failure sentence: %s", (_, other) => {
    const second = wrong({});
    const right = second.kernel.fillet!;
    const faulty: SecondAdapter = { ...second, kernel: { ...second.kernel, fillet: (...args) => { try { return right(...args); } catch (e) { throw other(e as KernelFailure); } } } };
    const said = found(faulty, (k) => {
      const b = box(k);
      expect(() => k.fillet(b.body, "all", 50)).toThrow(KernelFailure);
    });
    expect(said).toContain("the failure: \"fillet: ");
  });

  it("a failure where today's adapter builds, and a result where it refuses", () => {
    const refuses = wrong({ meets: () => { throw new KernelFailure("meets", "not today", "two bodies"); } });
    expect(found(refuses, (k) => void k.meets(box(k).body, box(k).body))).toContain('returned a result, the second adapter refused with "meets: not today (two bodies)"');
    const second = wrong({});
    const builds: SecondAdapter = { ...second, kernel: { ...second.kernel, fillet: (body) => second.kernel.fillet!(body, "all", 1) } };
    expect(found(builds, (k) => void expect(() => k.fillet(box(k).body, "all", 50)).toThrow())).toContain("the second adapter returned a result");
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
    const pairOf = (k: GeometryKernel) => [box(k).body, box(k, [0, 0, 20]).body] as const;
    expect(found(wrong({ facesShare: () => null }), (k) => { const [a] = pairOf(k); k.facesShare(a, 0, a, 0); })).toContain("what the faces share");
    expect(found(wrong({ meets: (x) => !x }), (k) => void k.meets(...pairOf(k)))).toContain("whether they meet");
    expect(found(wrong({ boolean: (r) => ({ ...r, pieces: 1 }) }), (k) => void halves(k))).toContain("solids: 2, the second adapter 1");
    expect(found(wrong({ boolean: (r) => ({ ...r, warning: "thin" }) }), (k) => void halves(k))).toContain("its fields");
  });

  it("a body where today's adapter leaves none, and none where it leaves one", () => {
    const second = wrong({ boolean: (r: BooleanResult) => ({ ...r, body: null }) });
    const said = found(second, (k) => {
      const { body } = halves(k);
      // The caller still has today's body; nothing can be compared of what is done with it.
      k.measure(body!);
    });
    expect(said).toContain("whether anything is left: true, the second adapter false");
    expect(said).toContain("a body in its arguments was made by neither adapter");
  });

  it("a mesh inside out, one with a face missing, and one off its body", () => {
    const mesh = (k: GeometryKernel) => void k.tessellate(box(k).body, "display", 0.1);
    const display = (change: (m: DisplayTessellation) => Partial<DisplayTessellation>) => wrong({ tessellate: (m) => ({ ...m, ...change(m as DisplayTessellation) }) });
    expect(found(display((m) => ({ indices: m.indices.slice().reverse(), faces: m.faces.map((f) => ({ ...f, start: m.indices.length - f.start - f.count })) })), mesh)).toContain("the mesh encloses 8000.0000 mm³, the second adapter's -8000.0000");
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
    const mesh = (k: GeometryKernel, purpose: "display" | "print") => void k.tessellate(box(k).body, purpose, 0.1);
    for (const purpose of ["display", "print"] as const) for (let i = 0; i < 6; i++) {
      const turned = wrong({ tessellate: (m) => { const { start, count } = m.faces[i]!; return { ...m, indices: m.indices.map((v, k) => (k < start || k >= start + count ? v : m.indices[k - (k % 3) + (2 - (k % 3))]!)) }; } });
      expect(found(turned, (k) => mesh(k, purpose)), `${purpose}, face ${i}`).toContain(`meshed face ${i} faces`);
    }
  });

  it("a mesh of no numbers, of points that are not there, and one coarser than asked for", () => {
    const mesh = (k: GeometryKernel) => void k.tessellate(k.primitive({ kind: "cylinder", radius: 10, height: 20 }, XY).body, "display", 0.01);
    expect(found(wrong({ tessellate: (m) => ({ ...m, positions: m.positions.map(() => NaN) }) }), mesh)).toContain("its points are no numbers");
    for (const gone of [{ positions: new Float32Array() }, { positions: undefined }]) expect(found(wrong({ tessellate: (m) => ({ ...m, ...gone }) }), mesh)).not.toBeNull();
    expect(found(wrong({ tessellate: (m) => ({ ...m, indices: m.indices.map((v) => v + 100_000) }) }), mesh)).toContain("a point that is not there");
    const right = behindHandles(kernel) as GeometryKernel, coarse = { ...right, tessellate: (b: Body, p: "display", t: number) => right.tessellate(b, p, 5 * t) };
    expect(found({ name: "coarse", methods: SLICE, kernel: coarse as Partial<GeometryKernel> }, mesh)).toMatch(/\d+ triangles, the second adapter \d+/);
  });

  // The error must be the harness's to report: thrown into a command it would look like a refusal, which a test may expect.
  it("a result of another form, which reaches no caller", () => {
    const make = (k: GeometryKernel) => void expect(box(k).topology.faces).toHaveLength(6);
    expect(found(wrong({ primitive: ({ body }) => ({ body }) }), make)).toContain("can't be compared");
    expect(found(wrong({ faceSurfaces: () => undefined }), make)).toContain("can't be compared");
    expect(found(wrong({ primitive: (r) => ({ ...r, body: { id: 0 } }) }), make)).toContain('a body is an object with __brand: "Body"');
  });

  // As the gate runs it: a command builds on today's adapter and notices nothing.
  it("under a command, which lands as if nothing were wrong", () => {
    const watch = new Watch();
    const k = pair(kernel, wrong({ boolean: (r) => ({ ...r, topology: renamed(r.topology, r.topology.faces[0]!.role, r.topology.faces[1]!.role) }) }), watch);
    const ops = new PilotCadOps(k, solver);
    must(ops.execute("solid.box", { length: 20, width: 20, height: 20, name: "Block" }, meta(ops, "a block")));
    expect(watch.take()).toBeNull();
    must(ops.execute("solid.cylinder", { radius: 4, height: 30, operation: "cut", targets: ["Block"] }, meta(ops, "a hole")));
    expect(watch.take()).toMatch(/call \d+, boolean:\n {2}faces/);
  });
});

describe("values within the tolerance", () => {
  it("agree, and are counted as not the same bits", () => {
    const watch = new Watch(), k = pair(kernel, wrong({ measure: (m) => ({ ...m, volume_mm3: m.volume_mm3! * (1 + 5e-7) }) }), watch);
    k.measure(box(k).body);
    expect(watch.take()).toBeNull();
    const t = watch.of("measure");
    expect(t.values - t.identical).toBe(1);
    expect(t.worst).toBeCloseTo(0.5, 3);
  });
});

describe("a method outside the slice", () => {
  // The app reads a body's surfaces and takes any failure for "cannot be read": a call that only threw would be lost.
  it("fails loudly on both and alone, and is reported though the caller goes on", () => {
    const few = wrong({}, SLICE.filter((m) => m !== "faceSurfaces"));
    for (const make of [(w: Watch) => pair(kernel as GeometryKernel, few, w), (w: Watch) => alone(few, w)]) {
      const watch = new Watch(), k = make(watch);
      const swallowed = () => { try { return k.faceSurfaces(kernel.primitive({ kind: "sphere", radius: 1 }, XY).body); } catch { return []; } };
      expect(swallowed()).toEqual([]);
      expect(watch.take()).toContain("a faulty adapter does not implement GeometryKernel.faceSurfaces, and no other adapter answers for it");
      expect(() => k.chamfer(null as never, "all", null as never)).toThrow("does not implement GeometryKernel.chamfer");
    }
  });
});

describe("the second adapter alone", () => {
  it("answers a command with bodies of its own", () => {
    const watch = new Watch(), ops = new PilotCadOps(alone(wrong({}), watch), solver);
    must(ops.execute("solid.box", { length: 20, width: 20, height: 20, name: "Block" }, meta(ops, "a block")));
    expect(ops.getState().bodies[0]!.measures.volume_mm3).toBeCloseTo(8000, 6);
    expect(watch.take()).toBeNull();
    expect(watch.of("primitive").calls).toBe(1);
  });
});

describe("bodies in arguments and results", () => {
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
    k.fillet(body, "all", 1); // reads the topology itself
    k.measure(body);
    k.measure(body);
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

  it("calls only the slice's methods, and each of them in a test and in a recorded session", () => {
    expect(set.slice).toEqual(SLICE);
    const of = (all: readonly string[]) => new Set(all.flatMap((s) => s.split(" ")));
    const tests = of(Object.values(set.tests).flatMap((ts) => Object.values(ts))), sessions = of(Object.values(set.sessions));
    expect(METHODS.filter((m) => tests.has(m)).sort()).toEqual([...SLICE].sort());
    expect(METHODS.filter((m) => sessions.has(m)).sort()).toEqual([...SLICE].sort());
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
});
