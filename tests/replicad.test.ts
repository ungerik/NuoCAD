// The replicad kernel adapter at the GeometryKernel seam (src/kernel/replicad.ts): the guards that keep inputs OCCT
// does not return on, or builds it silently gets wrong, from reaching it. The API refuses these inputs earlier
// (tests/cadops-edges.test.ts); these cases hold for a log that reaches the kernel anyway (a future loader). The
// trap latch is module state: each trap test latches a fresh instance of the adapter module, never the shared one.

import { getOC } from "replicad";
import { describe, expect, it, vi } from "vitest";
import { KernelFailure, MIN_LENGTH_MM, type Body, type Frame, type Profile, type Vec2 } from "../src/kernel/types.js";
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

describe("a WebAssembly trap", () => {
  // Value: protects=after a WASM trap (not an OCCT exception) in a build, a measurement or a topology read, every later
  // kernel call is a KernelFailure telling the caller to restart, so a corrupt heap never produces geometry or numbers;
  // fails_when=explain() stops latching on WebAssembly.RuntimeError, one of the four entry points loses its
  // try/explain or its refuseIfTrapped; why_new=pass-3 security review (~400 repeated traps corrupted the shared OCCT
  // heap) and the Step 11 reviews (traps in topology and measure bypassed the latch); seam=a fresh adapter module per
  // test and bodies whose every property access traps; no_claim=re-instantiating the module (the process restarts).
  const trap = () => new WebAssembly.RuntimeError("call_indirect to a signature that does not match");
  const trapping = { __brand: "Body", shape: new Proxy({}, { get: () => { throw trap(); } }) } as unknown as Body;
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
    expect(kernel.extrude(rect(10, 10), XY, { type: "distance", distance: 10, direction: "positive" }).topology.faces).toHaveLength(6);
  });
});
