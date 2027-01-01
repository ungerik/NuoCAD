// The kernel at the Kernel seam: the guards that keep inputs OCCT does not return on, or builds it silently gets
// wrong, from reaching it, and questions about faces that must leave the bodies as they are. The API refuses these inputs
// earlier (tests/cadops-edges.test.ts); these cases hold for a log that reaches the kernel anyway (a future loader). What
// the module does after a WebAssembly trap is in tests/kernel-recovery.test.ts and tests/kernel-module/failures.check.ts.

import { describe, expect, it } from "vitest";
import { MIN_LENGTH_MM, type Body, type Frame, type Profile, type Vec2, type Vec3 } from "../src/kernel/types.js";
import { kernelFailure, kernel } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
/** A w × h rectangle from the origin as the one profile of an extrude, sides l1…l4 counter-clockwise from the bottom. */
const rect = (w: number, h: number): Profile[] => {
  const c: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
  return [{ outer: { segments: c.map((from, i) => ({ kind: "line" as const, from, to: c[(i + 1) % 4]!, curveId: `l${i + 1}` })) }, holes: [], area: w * h }];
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
    ] as const) expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(10, 10), frame: XY, extent })).detail).toContain("at least");
    expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(10, 10), frame: XY, extent: { type: "distance", distance: Number.POSITIVE_INFINITY, direction: "positive" } })).detail).toContain("finite");
    expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(10, 10), frame: { ...XY, origin: [0, 0, -1.5e308] }, extent: { type: "distance", distance: 1e308, direction: "negative" } })).detail).toContain("finite");
    // A symmetric distance is the total, so 1e308 no longer overflows; it is past the modelling range.
    expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(10, 10), frame: XY, extent: { type: "symmetric", distance: 1e308 } })).detail).toContain("within");
    expect(kernel.take({ op: "extrude", profiles: rect(10, 10), frame: XY, extent: { type: "distance", distance: MIN_LENGTH_MM * 10, direction: "positive" } }).topology.faces).toHaveLength(6);
  });

  // Value: protects=a fillet radius below 1e-6 mm is refused before OCCT; fails_when=the minimum is dropped (a 1e-7
  // radius on a sliver trapped the WASM module); why_new=pass-3 security review; seam=the kernel itself;
  // no_claim=which radii OCCT can fillet (that is OCCT's own failure, reported as a KernelFailure).
  // Value: protects=a frame with a zero normal is a KernelFailure (OCCT does not return on a prism along a zero
  // vector); fails_when=the normal guard is dropped; why_new=the Step 11 fix review, kept when faces came to be built
  // from edges; seam=the kernel itself; no_claim=planes the API can produce (resolveFrame refuses a zero normal).
  it("turns a plane OCCT refuses into a KernelFailure", () => {
    const flat: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 0] };
    expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(10, 10), frame: flat, extent: { type: "distance", distance: 10, direction: "positive" } })).operation).toBe("extrude");
  });

  it("refuses a vanishing fillet radius", () => {
    const { body } = kernel.take({ op: "extrude", profiles: rect(10, 10), frame: XY, extent: { type: "distance", distance: 10, direction: "positive" } });
    expect(kernelFailure(() => kernel.take({ op: "fillet", body, edges: "all", radius: 1e-7 })).detail).toContain("at least");
    expect(kernelFailure(() => kernel.take({ op: "fillet", body, edges: "all", radius: Number.NaN })).detail).toContain("finite");
  });
});

describe("builds OCCT gets silently wrong", () => {
  // Value: protects=a profile side below OCCT's tolerance is a KernelFailure, not a body with duplicate or missing
  // face roles a later reference would bind to by chance; fails_when=the n + 2 unique-roles check is dropped;
  // why_new=pass-3 red team built a 1e-8 mm wide box whose faces were [side:l1, side:l2, side:l1, side:l4, bottom,
  // top]; seam=the kernel itself; no_claim=profiles other than rectangles.
  it("refuses a collapsed extrusion", () => {
    for (const w of [1e-7, 1e-8]) expect(kernelFailure(() => kernel.take({ op: "extrude", profiles: rect(w, 30), frame: XY, extent: { type: "distance", distance: 20, direction: "positive" } })).detail).toContain("walls and two caps");
  });

  // Value: protects=a fillet reference whose edge an earlier fillet rounded away fails loudly instead of rounding the
  // remaining edges and reporting ok; fails_when=the per-midpoint presence check is dropped; why_new=pass-3 red team:
  // a second fillet on [rounded corner, sharp corner] rounded one corner and returned ok; seam=the kernel itself;
  // no_claim=resolving references against the current body in replay (deferred until fillet roles are ported).
  it("refuses an edge the body no longer has", () => {
    const { body, topology } = kernel.take({ op: "extrude", profiles: rect(40, 30), frame: XY, extent: { type: "distance", distance: 20, direction: "positive" } });
    const mid = (role: string) => topology.edges.find((e) => e.role === role)!.midpoint;
    const once = kernel.take({ op: "fillet", body, edges: [mid("side:l1|side:l2")], radius: 5 }).body;
    const twice = kernelFailure(() => kernel.take({ op: "fillet", body: once, edges: [mid("side:l3|side:l4"), mid("side:l1|side:l2")], radius: 2 }));
    expect(twice.detail).toContain("reference 2 of 2");
    expect(kernel.take({ op: "measure", body: kernel.take({ op: "fillet", body: once, edges: [mid("side:l3|side:l4")], radius: 2 }).body }).faces).toBe(8);
  });
});

describe("two faces of which one may be a part of the other", () => {
  const at = (x: number, y = 0, z = 0): Frame => ({ ...XY, origin: [x, y, z] });
  const box = (frame: Frame, size: Vec3) => kernel.take({ op: "primitive", solid: { kind: "box", size }, frame });
  type Built = { body: Body; topology: { faces: readonly { index: number; role: string }[] } };
  const share = (a: Built, role: string, b: Built, other: string) => {
    const index = (x: Built, r: string) => x.topology.faces.find((f) => f.role === r)!.index;
    return kernel.take({ op: "facesShare", a: a.body, face: index(a, role), b: b.body, other: index(b, other) });
  };
  it("share an area on a plane and on a cylinder, and none where they only meet", () => {
    const plate = box(XY, [10, 10, 10]);
    expect(share(plate, "+z", box(at(6), [30, 10, 10]), "+z")).toBe("same");
    expect(share(plate, "+z", box(at(10), [5, 10, 10]), "+z")).toBeNull();
    // A block's top and the bottom of the one on it face each other.
    expect(share(plate, "+z", box(at(0, 0, 10), [4, 4, 4]), "-z")).toBe("opposite");
    const pin = (z: number) => kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 3, height: 10 }, frame: at(0, 0, z) });
    expect(share(pin(0), "side", pin(7), "side")).toBe("same");
    expect(share(pin(0), "side", pin(10), "side")).toBeNull();
    // A disc too thin for a point well inside its wall: its edges say that it is elsewhere.
    expect(share(kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 300, height: 0.01 }, frame: at(0, 0, 20) }), "side", kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 300, height: 10 }, frame: XY }), "side")).toBeNull();
  });
  it("share one on a ring and a ball that a box cut, on whatever side", () => {
    for (const shape of [{ kind: "torus", major: 6, minor: 1 }, { kind: "sphere", radius: 7 }] as const) {
      const whole = kernel.take({ op: "primitive", solid: shape, frame: XY });
      for (const corner of [at(5, -1.1, -0.9), at(-8, -1.1, -0.9), at(-1.1, 5, -0.9), at(-1.1, -8, -0.9)]) {
        const cut = kernel.take({ op: "boolean", operation: "cut", target: { body: whole.body, faceRoles: whole.topology.faces.map((f) => f.role) }, tools: [{ body: box(corner, [3, 2, 2]).body, faceRoles: [] }] });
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
    const cylinder = (z: number, height: number): Made => kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height }, frame: at([0, 0, z]) });
    const box = (corner: Vec3, size: Vec3): Made => kernel.take({ op: "primitive", solid: { kind: "box", size }, frame: at(corner) });
    const given = (x: Made) => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
    const made = (operation: "join" | "cut", a: Made, b: Made): Made => {
      const r = kernel.take({ op: "boolean", operation, target: given(a), tools: [given(b)] });
      return { body: r.body!, topology: r.topology! };
    };
    const asked = (ask: (pin: Body, i: number, whole: Body, j: number) => unknown) => {
      const whole = cylinder(0, 6), cut = made("cut", whole, box([-11, -11, 2], [22, 22, 2]));
      const pin = made("join", made("join", cut, box([-11, -11, 0], [11, 22, 4])), cylinder(2, 4));
      const read = () => [pin, whole, cut].map((x) => kernel.take({ op: "measure", body: x.body }));
      const before = read();
      expect(before[0]!.area_mm2).toBeCloseTo(1233.4867, 3);
      expect(before[1]!.area_mm2).toBeCloseTo(320 * Math.PI, 6);
      for (const f of pin.topology.faces) for (const g of whole.topology.faces) ask(pin.body, f.index, whole.body, g.index);
      expect(read()).toEqual(before);
    };
    asked((pin, i, whole, j) => kernel.take({ op: "facesShare", a: pin, face: i, b: whole, other: j }));
    asked((pin, i, whole, j) => kernel.take({ op: "facesShare", a: whole, face: j, b: pin, other: i }));
    asked((pin, i, whole, j) => kernel.take({ op: "faceStays", a: pin, face: i, b: whole, other: j, between: [] }));
  });
});
