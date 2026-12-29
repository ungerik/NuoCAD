// What the operations on rounds and walls do to the bodies they are given: nothing, whether they build or refuse. The
// comparison asks the same of every test of the app (NUOCAD_KERNEL_INPUTS in tests/kernel-gate/module-through-bytes.ts);
// here are the cases in which OCCT writes into its input.

import { describe, expect, it } from "vitest";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import { KernelFailure, type Body } from "../../src/kernel/types.js";
import { bytesOf, partsIn, partsOf } from "../kernel-gate/carried.js";
import { at, FLAT } from "./exercise.js";
import { openModule } from "./module.js";

const kernel = await openModule(), today = await initReplicadKernel();
const box = () => kernel.primitive({ kind: "box", size: [40, 30, 20] }, FLAT);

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
    expect(builds(body, () => kernel.draftFaces(body, topology, [{ index: 0, pull: [0, 0, 1] }], { origin: [0, 0, 0], normal: [0, 0, 1] }, degrees))).toBe(built);
  });

  // The two opposite walls of a box, thickened by more than half their distance, overlap.
  it.each([[2, false, true], [2, true, true], [-21, false, false]])("thickened by %d mm (symmetric: %s)", (thickness, symmetric, built) => {
    const { body, topology } = box(), sheet = kernel.offsetFaces({ body, topology }, [0, 1], 0, 1e-4, false, false);
    expect(builds(sheet.body, () => kernel.thicken(sheet.body, thickness, symmetric, sheet.topology))).toBe(built);
  });

  // A cylinder's side leaned to a cone's and cut in half: its arcs do not lie in one plane with their offsets, so ruled
  // walls are made from them. (Its slanted edges do, and get flat walls.)
  it("when a sheet is thickened whose walls are not flat", () => {
    const pin = kernel.primitive({ kind: "cylinder", radius: 10, height: 12 }, FLAT), side = pin.topology.faces.findIndex((f) => Math.abs(f.normal[2]) < 0.9);
    const cone = kernel.draftFaces(pin.body, pin.topology, [{ index: side, pull: [0, 0, 1] }], { origin: [0, 0, 0], normal: [0, 0, 1] }, 10);
    const half = kernel.primitive({ kind: "box", size: [40, 20, 20] }, at([-20, 0, -1]));
    const cut = kernel.boolean("cut", { body: cone.body, faceRoles: cone.topology.faces.map((f) => f.role) }, [{ body: half.body, faceRoles: half.topology.faces.map((f) => f.role) }]);
    const round = kernel.faceSurfaces(cut.body!).findIndex((f) => f?.kind === "other");
    const sheet = kernel.offsetFaces({ body: cut.body!, topology: cut.topology }, [round], 0, 1e-4, false, false);
    expect(builds(sheet.body, () => kernel.thicken(sheet.body, 1, false, sheet.topology))).toBe(true);
  });

  it("offset, hollowed, bevelled and rounded over", () => {
    const { body, topology } = box();
    const face = (role: string) => topology.faces.find((f) => f.role === role)!.index;
    expect(builds(body, () => kernel.offsetFaces({ body, topology }, [0, 2], 3, 1e-4, true, false))).toBe(true);
    expect(builds(body, () => kernel.shell(body, [face("+z")], { thickness: 2, direction: "both", tangentChain: false }))).toBe(true);
    expect(builds(body, () => kernel.chamfer(body, "all", { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" }))).toBe(true);
    expect(builds(body, () => kernel.fullRound(body, [face("-y"), face("+x"), face("+y")]))).toBe(true);
  });
});

describe("a thickened sheet", () => {
  /** How many parts a flat sheet and the solids made of it to either side have together. */
  const parts = (k: typeof kernel | typeof today, count: (bodies: readonly Body[]) => number) => {
    const { body, topology } = k.primitive({ kind: "box", size: [40, 30, 20] }, FLAT), sheet = k.offsetFaces({ body, topology }, [0], 0, 1e-4, false, false);
    const [up, down] = [1, -1].map((t) => k.thicken(sheet.body, t, false, sheet.topology).body) as [Body, Body];
    return [[sheet.body], [up], [sheet.body, up], [up, down]].map(count);
  };

  it("has as many parts in common with its solids as today", () => {
    expect(parts(kernel, (b) => partsIn(kernel.writeBodies(b)))).toEqual(parts(today, (b) => partsOf(b)));
  });
});

describe("a body that holds one face twice", () => {
  it("has each of its faces once, for the number of a face", () => {
    const { body } = today.primitive({ kind: "box", size: [40, 30, 20] }, FLAT);
    // A compound with the box in it twice.
    const [twice] = kernel.readBodies(bytesOf([body, body])) as [Body];
    const topology = kernel.topology(twice), count = topology.faces.length;
    expect(count).toBe(6);
    expect(() => kernel.offsetFaces({ body: twice, topology }, [count], 0, 1e-4, false, false)).toThrow(`the body has no face ${count} (it has ${count})`);
    expect(() => kernel.shell(twice, [count], { thickness: 1, direction: "inside", tangentChain: true })).toThrow(`the body has no face ${count} (it has ${count})`);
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
    const { body } = kernel.primitive({ kind: "cylinder", radius: 5, height: 12 }, FLAT);
    const ways = tried(() => kernel.shell(body, [0], { thickness: 1, direction: "inside", tangentChain: false })).map((a) => a.what);
    expect(ways.length).toBeGreaterThan(1);
    expect(new Set(ways).size).toBe(ways.length);
  });

  it("says what is wrong with a chamfer", () => {
    // The hole from below ends where the bevel passes.
    const pin = kernel.primitive({ kind: "cylinder", radius: 3, height: 14 }, at([20, 5, -1]));
    const { body, topology } = box(), roles = topology.faces.map((f) => f.role);
    const cut = kernel.boolean("cut", { body, faceRoles: roles }, [{ body: pin.body, faceRoles: pin.topology.faces.map((f) => f.role) }]);
    const outcomes = tried(() => kernel.chamfer(cut.body!, [[20, 0, 20]], { distance: 12, distance2: null, angle: null, flip: false, corner: "chamfer" })).map((a) => a.outcome);
    expect(outcomes).toEqual(["a bevel runs into another face"]);
  });
});
