// The kernel at the GeometryKernel seam: the guards that keep inputs OCCT does not return on, or builds it silently gets
// wrong, from reaching it, and what replicad's adapter (src/kernel/replicad.ts) does after a WebAssembly trap. The API
// refuses these inputs earlier (tests/cadops-edges.test.ts); these cases hold for a log that reaches the kernel anyway (a
// future loader). The trap latch is module state: each trap test latches a fresh instance of the adapter module, never the
// shared one.

import { Edge, Face, getOC } from "replicad";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initReplicadKernel } from "../src/kernel/replicad.js";
import { KernelFailure, MIN_LENGTH_MM, type Body, type Frame, type Profile, type Vec2, type Vec3 } from "../src/kernel/types.js";
import { kernel } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
/** A w × h rectangle from the origin as the one profile of an extrude, sides l1…l4 counter-clockwise from the bottom. */
const rect = (w: number, h: number): Profile[] => {
  const c: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
  return [{ outer: { segments: c.map((from, i) => ({ kind: "line" as const, from, to: c[(i + 1) % 4]!, curveId: `l${i + 1}` })) }, holes: [], area: w * h }];
};
const failure = (f: () => unknown): KernelFailure => {
  try {
    f();
  } catch (e) {
    // By name: a fresh module copy (the trap tests) has its own KernelFailure class.
    expect((e as Error).constructor.name).toBe(KernelFailure.name);
    return e as KernelFailure;
  }
  throw new Error("expected a KernelFailure");
};

describe("inputs OCCT does not return on", () => {
  // Value: protects=an extrusion shorter than 1e-6 mm, infinite, or past the modelling range is a KernelFailure before
  // OCCT is called (a 1e308 mm prism does not return either); fails_when=the minimum, finite or range guard is
  // dropped (OCCT spins forever on ~1e-162 mm and on an infinite length); why_new=pass-3 security review hung the
  // process with distance 1e-200; seam=the kernel itself; no_claim=where between 1e-160 and 1e-6 OCCT starts to
  // misbehave (the minimum is a margin, not a measured limit).
  it("refuses a vanishing or an infinite extent", () => {
    for (const extent of [
      { type: "distance", distance: 1e-200, direction: "positive" },
      { type: "symmetric", distance: 1e-200 },
      { type: "distance", distance: MIN_LENGTH_MM / 2, direction: "negative" },
    ] as const) expect(failure(() => kernel.extrude(rect(10, 10), XY, extent)).detail).toContain("at least");
    expect(failure(() => kernel.extrude(rect(10, 10), XY, { type: "distance", distance: Number.POSITIVE_INFINITY, direction: "positive" })).detail).toContain("finite");
    expect(failure(() => kernel.extrude(rect(10, 10), { ...XY, origin: [0, 0, -1.5e308] }, { type: "distance", distance: 1e308, direction: "negative" })).detail).toContain("finite");
    // A symmetric distance is the total, so 1e308 no longer overflows; it is past the modelling range.
    expect(failure(() => kernel.extrude(rect(10, 10), XY, { type: "symmetric", distance: 1e308 })).detail).toContain("within");
    expect(kernel.extrude(rect(10, 10), XY, { type: "distance", distance: MIN_LENGTH_MM * 10, direction: "positive" }).topology.faces).toHaveLength(6);
  });

  // Value: protects=a fillet radius below 1e-6 mm is refused before OCCT; fails_when=the minimum is dropped (a 1e-7
  // radius on a sliver trapped the WASM module); why_new=pass-3 security review; seam=the kernel itself;
  // no_claim=which radii OCCT can fillet (that is OCCT's own failure, reported as a KernelFailure).
  // Value: protects=a frame with a zero normal is a KernelFailure (OCCT does not return on a prism along a zero
  // vector); fails_when=the normal guard is dropped; why_new=the Step 11 fix review, kept when faces came to be built
  // from edges; seam=the kernel itself; no_claim=planes the API can produce (resolveFrame refuses a zero normal).
  it("turns a plane OCCT refuses into a KernelFailure", () => {
    const flat: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 0] };
    expect(failure(() => kernel.extrude(rect(10, 10), flat, { type: "distance", distance: 10, direction: "positive" })).operation).toBe("extrude");
  });

  it("refuses a vanishing fillet radius", () => {
    const { body } = kernel.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" });
    expect(failure(() => kernel.fillet(body, "all", 1e-7)).detail).toContain("at least");
    expect(failure(() => kernel.fillet(body, "all", Number.NaN)).detail).toContain("finite");
  });
});

describe("builds OCCT gets silently wrong", () => {
  // Value: protects=a profile side below OCCT's tolerance is a KernelFailure, not a body with duplicate or missing
  // face roles a later reference would bind to by chance; fails_when=the n + 2 unique-roles check is dropped;
  // why_new=pass-3 red team built a 1e-8 mm wide box whose faces were [side:l1, side:l2, side:l1, side:l4, bottom,
  // top]; seam=the kernel itself; no_claim=profiles other than rectangles.
  it("refuses a collapsed extrusion", () => {
    for (const w of [1e-7, 1e-8]) expect(failure(() => kernel.extrude(rect(w, 30), XY, { type: "distance", distance: 20, direction: "positive" })).detail).toContain("walls and two caps");
  });

  // Value: protects=a fillet reference whose edge an earlier fillet rounded away fails loudly instead of rounding the
  // remaining edges and reporting ok; fails_when=the per-midpoint presence check is dropped; why_new=pass-3 red team:
  // a second fillet on [rounded corner, sharp corner] rounded one corner and returned ok; seam=the kernel itself;
  // no_claim=resolving references against the current body in replay (deferred until fillet roles are ported).
  it("refuses an edge the body no longer has", () => {
    const { body, topology } = kernel.extrude(rect(40, 30), XY, { type: "distance", distance: 20, direction: "positive" });
    const mid = (role: string) => topology.edges.find((e) => e.role === role)!.midpoint;
    const once = kernel.fillet(body, [mid("side:l1|side:l2")], 5).body;
    const twice = failure(() => kernel.fillet(once, [mid("side:l3|side:l4"), mid("side:l1|side:l2")], 2));
    expect(twice.detail).toContain("reference 2 of 2");
    expect(kernel.measure(kernel.fillet(once, [mid("side:l3|side:l4")], 2).body).faces).toBe(8);
  });
});

describe("two faces of which one may be a part of the other", () => {
  const at = (x: number, y = 0, z = 0): Frame => ({ ...XY, origin: [x, y, z] });
  const box = (frame: Frame, size: Vec3) => kernel.primitive({ kind: "box", size }, frame);
  type Built = { body: Body; topology: { faces: readonly { index: number; role: string }[] } };
  const share = (a: Built, role: string, b: Built, other: string) => {
    const index = (x: Built, r: string) => x.topology.faces.find((f) => f.role === r)!.index;
    return kernel.facesShare(a.body, index(a, role), b.body, index(b, other));
  };
  it("share an area on a plane and on a cylinder, and none where they only meet", () => {
    const plate = box(XY, [10, 10, 10]);
    expect(share(plate, "+z", box(at(6), [30, 10, 10]), "+z")).toBe("same");
    expect(share(plate, "+z", box(at(10), [5, 10, 10]), "+z")).toBeNull();
    // A block's top and the bottom of the one on it face each other.
    expect(share(plate, "+z", box(at(0, 0, 10), [4, 4, 4]), "-z")).toBe("opposite");
    const pin = (z: number) => kernel.primitive({ kind: "cylinder", radius: 3, height: 10 }, at(0, 0, z));
    expect(share(pin(0), "side", pin(7), "side")).toBe("same");
    expect(share(pin(0), "side", pin(10), "side")).toBeNull();
    // A disc too thin for a point well inside its wall: its edges say that it is elsewhere.
    expect(share(kernel.primitive({ kind: "cylinder", radius: 300, height: 0.01 }, at(0, 0, 20)), "side", kernel.primitive({ kind: "cylinder", radius: 300, height: 10 }, XY), "side")).toBeNull();
  });
  it("share one on a ring and a ball that a box cut, on whatever side", () => {
    for (const shape of [{ kind: "torus", major: 6, minor: 1 }, { kind: "sphere", radius: 7 }] as const) {
      const whole = kernel.primitive(shape, XY);
      for (const corner of [at(5, -1.1, -0.9), at(-8, -1.1, -0.9), at(-1.1, 5, -0.9), at(-1.1, -8, -0.9)]) {
        const cut = kernel.boolean("cut", { body: whole.body, faceRoles: whole.topology.faces.map((f) => f.role) }, [{ body: box(corner, [3, 2, 2]).body, faceRoles: [] }]);
        expect(share({ body: cut.body!, topology: cut.topology! }, "side", whole, "side")).toBe("same");
      }
    }
  });
});

describe("asking whether two faces lie on one another", () => {
  // The kernel's booleans can change the shapes they are given, and these are the design's own: a pin's wall, cut away and
  // filled up again, lost a piece to the question, and the body's area read 1,107.82 mm² ever after.
  it("leaves the bodies as they were", () => {
    type Made = { body: Body; topology: { faces: readonly { index: number; role: string }[] } };
    const at = (origin: Vec3): Frame => ({ ...XY, origin });
    const cylinder = (z: number, height: number): Made => kernel.primitive({ kind: "cylinder", radius: 10, height }, at([0, 0, z]));
    const box = (corner: Vec3, size: Vec3): Made => kernel.primitive({ kind: "box", size }, at(corner));
    const given = (x: Made) => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
    const made = (operation: "join" | "cut", a: Made, b: Made): Made => {
      const r = kernel.boolean(operation, given(a), [given(b)]);
      return { body: r.body!, topology: r.topology! };
    };
    const asked = (ask: (pin: Body, i: number, whole: Body, j: number) => unknown) => {
      const whole = cylinder(0, 6), cut = made("cut", whole, box([-11, -11, 2], [22, 22, 2]));
      const pin = made("join", made("join", cut, box([-11, -11, 0], [11, 22, 4])), cylinder(2, 4));
      const read = () => [pin, whole, cut].map((x) => kernel.measure(x.body));
      const before = read();
      expect(before[0]!.area_mm2).toBeCloseTo(1233.4867, 3);
      expect(before[1]!.area_mm2).toBeCloseTo(320 * Math.PI, 6);
      for (const f of pin.topology.faces) for (const g of whole.topology.faces) ask(pin.body, f.index, whole.body, g.index);
      expect(read()).toEqual(before);
    };
    asked((pin, i, whole, j) => kernel.facesShare(pin, i, whole, j));
    asked((pin, i, whole, j) => kernel.facesShare(whole, j, pin, i));
    asked((pin, i, whole, j) => kernel.faceStays(pin, i, whole, j, []));
  });
});

describe("a WebAssembly trap", () => {
  // Value: protects=after a WASM trap (not an OCCT exception) in a build, a measurement or a topology read, every later
  // kernel call is a KernelFailure telling the caller to restart, so a corrupt heap never produces geometry or numbers;
  // fails_when=explain() stops latching on WebAssembly.RuntimeError, one of the four entry points loses its
  // try/explain or its refuseIfTrapped; why_new=pass-3 security review (~400 repeated traps corrupted the shared OCCT
  // heap) and the Step 11 reviews (traps in topology and measure bypassed the latch); seam=a fresh adapter module per
  // test and bodies whose every property access traps; no_claim=re-instantiating the module (the process restarts).
  const trap = () => new WebAssembly.RuntimeError("call_indirect to a signature that does not match");
  const trapping = { __brand: "Body", shape: new Proxy({}, { get: () => { throw trap(); } }) } as unknown as Body;
  let shared: Awaited<ReturnType<typeof initReplicadKernel>>;
  beforeAll(async () => void (shared = await initReplicadKernel()));
  /** A fresh copy of the adapter module (its own latch); replicad and the OCCT instance are shared. */
  const fresh = async () => {
    vi.resetModules();
    const { ReplicadKernel } = await import("../src/kernel/replicad.js");
    return new ReplicadKernel();
  };
  const refusesEverything = (k: Awaited<ReturnType<typeof fresh>>) => {
    expect(failure(() => k.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" })).detail).toContain("restart the process");
    expect(failure(() => k.fillet(trapping, "all", 1)).detail).toContain("restart the process");
    expect(failure(() => k.measure(trapping)).detail).toContain("restart the process");
    expect(failure(() => k.topology(trapping)).detail).toContain("restart the process");
  };

  it("in a fillet", async () => {
    const k = await fresh();
    expect(failure(() => k.fillet(trapping, "all", 1)).detail).toContain("signature");
    refusesEverything(k);
  });
  it("in a measurement", async () => {
    const k = await fresh();
    expect(failure(() => k.measure(trapping)).detail).toContain("signature");
    refusesEverything(k);
  });
  it("in a topology read", async () => {
    const k = await fresh();
    expect(failure(() => k.topology(trapping)).detail).toContain("signature");
    refusesEverything(k);
  });
  it("in an extrusion's topology", async () => {
    const k = await fresh();
    (k as unknown as { extrudeTopology: () => never }).extrudeTopology = () => { throw trap(); };
    expect(failure(() => k.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" })).detail).toContain("signature");
    refusesEverything(k);
  });
  // The kernel's own object may fail to free after the trap: that failure must not be the one reported.
  it("in the read of a face's surface, which frees nothing after it", async () => {
    const surfaces = (getOC() as unknown as { BRepAdaptor_Surface: { prototype: { FirstUParameter(): number; delete(): void } } }).BRepAdaptor_Surface.prototype;
    for (const read of ["faceSurfaces", "faceDescriptors"] as const) {
      const k = await fresh();
      const { body } = k.primitive({ kind: "torus", major: 6, minor: 1 }, XY);
      const free = surfaces.delete, freed = vi.fn(() => { throw new Error("cannot free"); });
      const range = vi.spyOn(surfaces, "FirstUParameter").mockImplementation(() => {
        surfaces.delete = freed;
        throw trap();
      });
      try {
        expect(failure(() => k[read](body)).detail).toContain("signature");
        expect(freed).not.toHaveBeenCalled();
      } finally {
        range.mockRestore();
        surfaces.delete = free;
      }
      refusesEverything(k);
    }
  });
  it("in a basic solid, or in what it frees: nothing is freed on a trapped instance", async () => {
    const builder = (getOC() as unknown as { BRepBuilderAPI_MakeShape: { prototype: { Shape(): unknown } } }).BRepBuilderAPI_MakeShape.prototype;
    const box = { kind: "box", size: [1, 2, 3] } as const;
    const makers = (getOC() as unknown as { BRepPrimAPI_MakeBox: { prototype: { delete(): void } } }).BRepPrimAPI_MakeBox.prototype;
    for (const where of ["build", "free"]) {
      const k = await fresh();
      const shape = vi.spyOn(builder, "Shape"), freed = vi.spyOn(makers, "delete");
      if (where === "build") shape.mockImplementation(() => { throw trap(); });
      else freed.mockImplementation(() => { throw trap(); });
      try {
        if (where === "build") {
          expect(failure(() => k.primitive(box, XY)).detail).toContain("signature");
          expect(freed).not.toHaveBeenCalled();
        } else k.primitive(box, XY);
      } finally {
        shape.mockRestore(), freed.mockRestore();
      }
      refusesEverything(k);
    }
  });
  it("while a basic solid's faces and edges are named: nothing more is read or freed", async () => {
    const box = () => ({ kind: "box", size: [1, 2, 3] }) as const;
    const broken = () => { throw new Error("cannot free"); };
    for (const where of ["face", "edge", "free"]) {
      const k = await fresh();
      const normal = vi.spyOn(Face.prototype, "normalAt"), at = vi.spyOn(Edge.prototype, "pointAt");
      const faces = vi.spyOn(Face.prototype, "delete"), edges = vi.spyOn(Edge.prototype, "delete");
      if (where === "free") faces.mockImplementation(() => { throw trap(); });
      else {
        (where === "face" ? normal : at).mockImplementation(() => { throw trap(); });
        // A failure to free would replace the trap, which then would not be noted.
        faces.mockImplementation(where === "face" ? broken : () => {}), edges.mockImplementation(broken);
      }
      try {
        expect(failure(() => k.primitive(box(), XY)).detail, where).toContain("signature");
        if (where !== "edge") expect(at).not.toHaveBeenCalled();
        if (where === "face") expect(faces).not.toHaveBeenCalled();
        expect(edges).not.toHaveBeenCalled();
      } finally {
        normal.mockRestore(), at.mockRestore(), faces.mockRestore(), edges.mockRestore();
      }
      refusesEverything(k);
    }
  });
  it("while a basic solid's corners are named: nothing is freed, and no failure to free hides it", async () => {
    const k = await fresh();
    let owner = Edge.prototype as object;
    while (!Object.getOwnPropertyDescriptor(owner, "startPoint")) owner = Object.getPrototypeOf(owner) as object;
    const real = Object.getOwnPropertyDescriptor(owner, "startPoint")!;
    let trapped = false;
    // The corners' read alone: the edges' ends were read before it.
    Object.defineProperty(owner, "startPoint", { ...real, get(this: Edge) {
      if (!new Error().stack!.includes("cornersOf")) return real.get!.call(this) as unknown;
      trapped = true;
      throw trap();
    } });
    const freed = vi.spyOn(Edge.prototype, "delete").mockImplementation(() => { if (trapped) throw new Error("cannot free"); });
    try {
      expect(failure(() => k.primitive({ kind: "box", size: [1, 2, 3] }, XY)).detail).toContain("signature");
      expect(trapped).toBe(true);
    } finally {
      Object.defineProperty(owner, "startPoint", real), freed.mockRestore();
    }
    refusesEverything(k);
  });
  // The round itself went well: what the clean-up after it, or after one of its checks, runs into still ends the build there.
  it.each(["BRepFilletAPI_MakeFillet", "Bnd_Box"])("in freeing a fillet's %s", async (name) => {
    const k = await fresh();
    const { body, topology } = k.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" });
    const edge = topology.edges.find((e) => e.role === "side:l1|side:l2")!.midpoint;
    const prototype = (getOC() as unknown as Record<string, { prototype: { delete(): void } }>)[name]!.prototype;
    const spy = vi.spyOn(prototype, "delete").mockImplementationOnce(() => { throw trap(); });
    try {
      expect(failure(() => k.fillet(body, [edge], 3)).detail).toContain("signature");
      // Nothing of that kind is touched after the trap.
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    refusesEverything(k);
  });
  /** A plate with a square hole through it, and two edges of its top; a 12 mm round of the first runs over the hole. */
  const holed = (k: Awaited<ReturnType<typeof fresh>>) => {
    const up = (w: number, h: number, at: Frame) => k.extrude(rect(w, h), at, { type: "distance", distance: 20, direction: "positive" });
    const plate = up(40, 30, XY), pin = up(4, 4, { ...XY, origin: [18, 6, 0] });
    const roled = ({ body, topology }: typeof plate) => ({ body, faceRoles: topology.faces.map((f) => f.role) });
    const edges = ["side:l1", "side:l3"].map((side) => plate.topology.edges.find((e) => e.role.split("|").includes("top") && e.role.split("|").includes(side))!.midpoint);
    return { body: k.boolean("cut", roled(plate), [roled(pin)]).body!, edges };
  };
  const occt = () => getOC() as unknown as Record<string, { prototype: Record<"delete" | "Build" | "HasErrors" | "Shape", () => unknown> }>;
  // The round drops the hole, and the way around that fails to build. Which of the two edges is at fault would then be looked
  // for by rounding each alone, but not on a kernel that trapped while the failed attempt was cleaned up.
  it("in the clean-up after a fillet that failed", async () => {
    const k = await fresh();
    const { body, edges } = holed(k);
    const o = occt();
    let failed = false, trapped = false;
    const rounds = vi.spyOn(o.BRepFilletAPI_MakeFillet!.prototype, "Shape");
    const errors = vi.spyOn(o.BRepAlgoAPI_Fuse!.prototype, "HasErrors").mockImplementation(() => (failed = true));
    const release = o.TopoDS_Shape!.prototype.delete;
    const freed = vi.spyOn(o.TopoDS_Shape!.prototype, "delete").mockImplementation(function (this: unknown) {
      if (!failed || trapped) return release.call(this);
      trapped = true;
      throw trap();
    });
    try {
      failure(() => k.fillet(body, edges, 12));
      expect(trapped).toBe(true);
      expect(rounds).toHaveBeenCalledTimes(1);
    } finally {
      for (const s of [rounds, errors, freed]) s.mockRestore();
    }
    refusesEverything(k);
  });
  // What is freed on a trapped kernel can throw an error of its own, which would stand in for the trap.
  it("in the boolean that builds a fillet around a hole", async () => {
    const k = await fresh();
    const { body, edges } = holed(k);
    const o = occt();
    let trapped = false;
    const rounds = vi.spyOn(o.BRepFilletAPI_MakeFillet!.prototype, "Shape");
    const build = vi.spyOn(o.BRepAlgoAPI_Fuse!.prototype, "Build").mockImplementation(() => {
      trapped = true;
      throw trap();
    });
    const release = o.TopoDS_Shape!.prototype.delete;
    const freed = ["BRepAlgoAPI_Fuse", "NCollection_List_TopoDS_Shape"].map((name) => vi.spyOn(o[name]!.prototype, "delete").mockImplementation(function (this: unknown) {
      if (trapped) throw new Error("freed on a trapped kernel");
      return release.call(this);
    }));
    try {
      expect(failure(() => k.fillet(body, edges, 12)).detail).toContain("signature");
      expect(trapped).toBe(true);
      expect(rounds).toHaveBeenCalledTimes(1);
    } finally {
      for (const s of [rounds, build, ...freed]) s.mockRestore();
    }
    refusesEverything(k);
  });
  it("in the plain sweep a twisted one takes its names from", async () => {
    const k = await fresh(), sweep = k.sweepPath.bind(k);
    // The twisted sweep asks for the same one without a twist.
    k.sweepPath = (section, path, orientation, twist) => (twist ? sweep(section, path, orientation, twist) : (k.measure(trapping) as never));
    const pieces = [{ kind: "line", from: [0, 0, 0], to: [0, 0, 10], curveId: "a" }, { kind: "line", from: [0, 0, 10], to: [0, 0, 20], curveId: "b" }] as const;
    expect(failure(() => k.sweepPath({ frame: XY, outer: rect(4, 4)[0]!.outer, holes: [] }, { pieces }, "perpendicular", 30)).detail).toContain("signature");
    refusesEverything(k);
  });
  it("while the solids of a body are freed", async () => {
    const k = await fresh(), { body } = k.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" });
    // Every solid it finds traps when it is deleted.
    const { getOC } = await import("replicad"), explorer = (getOC() as unknown as { TopExp_Explorer: { prototype: { Current(): { delete(): void } } } }).TopExp_Explorer.prototype;
    const current = explorer.Current;
    // With the bindings' own properties: they look their overloads up there.
    explorer.Current = Object.assign(function (this: never) { return Object.assign(current.call(this), { delete: () => { throw trap(); } }); }, current);
    try {
      expect(failure(() => k.lumps(body)).detail).toContain("signature");
    } finally {
      explorer.Current = current;
    }
    refusesEverything(k);
  });
  it("leaves the shared kernel alone", () => {
    expect(shared.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" }).topology.faces).toHaveLength(6);
  });
});
