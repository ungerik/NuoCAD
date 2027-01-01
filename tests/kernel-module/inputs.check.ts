// What the operations on rounds and walls do to the bodies they are given: nothing, whether they build or refuse. The
// comparison asks the same of every test of the app (NUOCAD_KERNEL_INPUTS in tests/kernel-gate/module-through-bytes.ts);
// here are the cases in which OCCT writes into its input.

import { describe, expect, it } from "vitest";
import { KernelFailure, type Body } from "../../src/kernel/types.js";
import { at, FLAT } from "./exercise.js";
import { openModule, partsIn, savedBody } from "./module.js";

const kernel = await openModule();
const box = () => kernel.take({ op: "primitive", solid: { kind: "box", size: [40, 30, 20] }, frame: FLAT });

/** Whether `f` built something. It must leave the bytes of `body` as they are. */
const builds = (body: Body, f: () => unknown): boolean => {
  const before = kernel.writeBodies([body]);
  let built = true;
  try {
    f();
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    built = false;
  }
  expect(Buffer.compare(kernel.writeBodies([body]), before)).toBe(0);
  return built;
};

describe("the body an operation is given stays as it is", () => {
  it.each([[0, true], [5, true], [89, false]])("by a draft of %d°", (degrees, built) => {
    const { body, topology } = box();
    expect(builds(body, () => kernel.take({ op: "draftFaces", source: { body, topology }, faces: [{ index: 0, pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: degrees }))).toBe(built);
  });

  // The two opposite walls of a box, thickened by more than half their distance, overlap.
  it.each([[2, false, true], [2, true, true], [-21, false, false]])("thickened by %d mm (symmetric: %s)", (thickness, symmetric, built) => {
    const { body, topology } = box(), sheet = kernel.take({ op: "offsetFaces", source: { body, topology }, faces: [0, 1], distance: 0, tolerance: 1e-4, chain: false, solid: false });
    expect(builds(sheet.body, () => kernel.take({ op: "thicken", source: { body: sheet.body, topology: sheet.topology }, thickness, symmetric }))).toBe(built);
  });

  // A cylinder's side leaned to a cone's and cut in half: its arcs do not lie in one plane with their offsets, so ruled
  // walls are made from them. (Its slanted edges do, and get flat walls.)
  it("when a sheet is thickened whose walls are not flat", () => {
    const pin = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 12 }, frame: FLAT }), side = pin.topology.faces.findIndex((f) => Math.abs(f.normal[2]) < 0.9);
    const cone = kernel.take({ op: "draftFaces", source: { body: pin.body, topology: pin.topology }, faces: [{ index: side, pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: 10 });
    const half = kernel.take({ op: "primitive", solid: { kind: "box", size: [40, 20, 20] }, frame: at([-20, 0, -1]) });
    const cut = kernel.take({ op: "boolean", operation: "cut", target: { body: cone.body, faceRoles: cone.topology.faces.map((f) => f.role) }, tools: [{ body: half.body, faceRoles: half.topology.faces.map((f) => f.role) }] });
    const round = kernel.take({ op: "faceSurfaces", body: cut.body! }).findIndex((f) => f?.kind === "other");
    const sheet = kernel.take({ op: "offsetFaces", source: { body: cut.body!, topology: cut.topology }, faces: [round], distance: 0, tolerance: 1e-4, chain: false, solid: false });
    expect(builds(sheet.body, () => kernel.take({ op: "thicken", source: { body: sheet.body, topology: sheet.topology }, thickness: 1, symmetric: false }))).toBe(true);
  });

  it("offset, hollowed, bevelled and rounded over", () => {
    const { body, topology } = box();
    const face = (role: string) => topology.faces.find((f) => f.role === role)!.index;
    expect(builds(body, () => kernel.take({ op: "offsetFaces", source: { body, topology }, faces: [0, 2], distance: 3, tolerance: 1e-4, chain: true, solid: false }))).toBe(true);
    expect(builds(body, () => kernel.take({ op: "shell", body, open: [face("+z")], options: { thickness: 2, direction: "both", tangentChain: false } }))).toBe(true);
    expect(builds(body, () => kernel.take({ op: "chamfer", body, edges: "all", size: { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" } }))).toBe(true);
    expect(builds(body, () => kernel.take({ op: "fullRound", body, faces: [face("-y"), face("+x"), face("+y")] }))).toBe(true);
  });
});

describe("a thickened sheet", () => {
  it("has the sheet's face in common with a solid made of it to either side", () => {
    const { body, topology } = box(), sheet = kernel.take({ op: "offsetFaces", source: { body, topology }, faces: [0], distance: 0, tolerance: 1e-4, chain: false, solid: false });
    const [up, down] = [1, -1].map((t) => kernel.take({ op: "thicken", source: { body: sheet.body, topology: sheet.topology }, thickness: t, symmetric: false }).body) as [Body, Body];
    expect([[sheet.body], [up], [sheet.body, up], [up, down]].map((bodies) => partsIn(kernel.writeBodies(bodies)))).toEqual([11, 34, 35, 58]);
  });
});

describe("a body that holds one face twice", () => {
  it("has each of its faces once, for the number of a face", () => {
    const twice = savedBody(kernel, "spline_cylinder_twice"), topology = kernel.take({ op: "topology", body: twice }), count = topology.faces.length;
    expect(count).toBe(3);
    expect(() => kernel.take({ op: "offsetFaces", source: { body: twice, topology }, faces: [count], distance: 0, tolerance: 1e-4, chain: false, solid: false })).toThrow(`the body has no face ${count} (it has ${count})`);
    expect(() => kernel.take({ op: "shell", body: twice, open: [count], options: { thickness: 1, direction: "inside", tangentChain: true } })).toThrow(`the body has no face ${count} (it has ${count})`);
  });
});

describe("the record of a refusal", () => {
  /** The ways that were tried, with what came of each. */
  const tried = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      if (e instanceof KernelFailure && e.failure) return e.failure.debug.attempts;
    }
    throw new Error("it was not refused");
  };

  it("tells the ways a wall was built apart", () => {
    const { body } = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 5, height: 12 }, frame: FLAT });
    const ways = tried(() => kernel.take({ op: "shell", body, open: [0], options: { thickness: 1, direction: "inside", tangentChain: false } })).map((a) => a.what);
    expect(ways.length).toBeGreaterThan(1);
    expect(new Set(ways).size).toBe(ways.length);
  });

  it("says what is wrong with a chamfer", () => {
    // The hole from below ends where the bevel passes.
    const pin = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 3, height: 14 }, frame: at([20, 5, -1]) });
    const { body, topology } = box(), roles = topology.faces.map((f) => f.role);
    const cut = kernel.take({ op: "boolean", operation: "cut", target: { body, faceRoles: roles }, tools: [{ body: pin.body, faceRoles: pin.topology.faces.map((f) => f.role) }] });
    const outcomes = tried(() => kernel.take({ op: "chamfer", body: cut.body!, edges: [[20, 0, 20]], size: { distance: 12, distance2: null, angle: null, flip: false, corner: "chamfer" } })).map((a) => a.outcome);
    expect(outcomes).toEqual(["a bevel runs into another face"]);
  });
});
