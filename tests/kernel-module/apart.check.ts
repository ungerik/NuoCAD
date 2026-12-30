// The module held to what does not come from the operation under test, on the build for tests (for-tests.ts): volumes
// against OCCT's own integration to 1e-12, and what is freed. These take the place of what tests/sweep-loft.test.ts,
// tests/surface-fair.test.ts and tests/primitives.test.ts ask of today's adapter from the inside, which goes at step KM4
// (tests/kernel-gate/test-kinds.ts). The bodies are today's, handed over.

import { describe, expect, it } from "vitest";
import { bytesOf } from "../kernel-gate/carried.js";
import { expectClose, meta, must, solver } from "../support.js";
import { FLAT, everyOperation } from "./exercise.js";
import { CHECKED_BUILD, openForTests } from "./for-tests.js";
import { stepFile } from "./module.js";
import { today } from "./today.js";
import { bodiesIn } from "../../src/kernel/client/crossing.js";
import type { Answers } from "../../src/kernel/generated/api.js";
import type { ReplayState } from "../../src/ops/replay.js";
import type { PrimitiveSolid } from "../../src/kernel/types.js";
import { PilotCadOps } from "../../src/ops/cadops.js";
import type { OpCall } from "../../src/runtime/protocol.js";
import { CadRuntime } from "../../src/runtime/runtime.js";

type P2 = [number, number];

const at = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });

function sketch(ops: PilotCadOps, plane: unknown, draw: () => { readonly created?: { readonly curves: string[] } }): { readonly sketch: string; readonly curves: string[] } {
  const id = must(ops.sketch.create({ plane } as never, meta(ops, "a sketch"))).feature, curves = draw().created?.curves ?? [];
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { sketch: id, curves };
}
const circle = (ops: PilotCadOps, plane: unknown, radius: number, center: P2 = [0, 0]) => sketch(ops, plane, () => must(ops.sketch.circleCenter({ center, radius }, meta(ops, "a circle"))));
const square = (ops: PilotCadOps, plane: unknown, half: number, x = 0) => sketch(ops, plane, () => must(ops.sketch.rectangleTwoPoint({ p0: [x - half, -half], p1: [x + half, half] }, meta(ops, "a square"))));
const loft = (ops: PilotCadOps, name: string, sections: readonly { readonly sketch: string }[]) => must(ops.solid.loft({ sections: sections.map(({ sketch: s }) => ({ sketch: s })), name }, meta(ops, name)));

const module = CHECKED_BUILD ? null! : await openForTests();

describe.skipIf(CHECKED_BUILD)("measure, beside OCCT's Gauss–Kronrod integration of the whole body to 1e-12", () => {
  /** What `measure` says of a body of the design, and the integration apart from it. */
  const both = (ops: PilotCadOps, name: string) => {
    const { body } = (ops as unknown as { state: ReplayState }).state.bodies.get(name)!, [own] = module.kernel.readBodies(bytesOf([body]), { apart: true });
    return { m: module.kernel.measure(own!), gk: module.gaussKronrod(own!) };
  };

  it("agrees on a smooth loft, whose walls it integrates by fixed order", () => {
    const ops = new PilotCadOps(today, solver);
    loft(ops, "Jug", [square(ops, at(0), 20), circle(ops, at(50), 18), circle(ops, at(75), 8)]);
    const { m, gk } = both(ops, "Jug");
    expectClose(m.volume_mm3!, gk.volume, 1e-12 * gk.volume);
    expectClose(m.center_of_mass!, gk.centre, 1e-10);
  });

  it.each([["at the origin", 0], ["far from it", 400]])("agrees on a smooth loft with a hole in one wall, %s", (_, x) => {
    const ops = new PilotCadOps(today, solver);
    loft(ops, "Vase", [square(ops, at(0), 20, x), square(ops, at(30), 12, x), square(ops, at(60), 18, x)]);
    const whole = both(ops, "Vase").m.volume_mm3!;
    circle(ops, "XZ" /* its v axis is -Z */, 4, [x, -30]);
    must(ops.solid.extrude({ distance: 40, name: "Pin" }, meta(ops, "a pin through one wall")));
    must(ops.solid.combine({ target: "Vase", tools: ["Pin"], operation: "cut" }, meta(ops, "bore it")));
    const { m, gk } = both(ops, "Vase");
    expect(m.volume_mm3!).toBeLessThan(whole - 100);
    expectClose(m.volume_mm3!, gk.volume, 1e-10);
    expectClose(m.center_of_mass!, gk.centre, 1e-9);
  });

  // A patch of degree 14, past what fixed order integrates to rounding.
  it("agrees on a loft whose wall was faired", () => {
    const ops = new PilotCadOps(today, solver);
    const { feature } = loft(ops, "Vase", [circle(ops, at(0), 5), circle(ops, at(5), 3), circle(ops, at(10), 5)]);
    must(ops.surface.fair({ body: "Vase", faces: [{ step: feature, role: "side:c1" }], keep_edges: false, tolerance: 0.5, iterations: 5 }, meta(ops, "the wall")));
    const { m, gk } = both(ops, "Vase");
    expectClose(m.volume_mm3!, gk.volume, 1e-12 * gk.volume);
    expectClose(m.center_of_mass!, gk.centre, 1e-10);
  });

  // The parabola y = (x − 10)²/10 − 10 is 29.578857151 long, and the disc's radius of 4.99 just fits its tightest bend of 5.
  it.each([["join", 1], ["cut", -1]] as const)("integrates a block after the %s of a swept disc to its closed form", (operation, sign) => {
    const ops = new PilotCadOps(today, solver), half = (Math.PI * 4.99 * 4.99 * 29.578_857_151) / 2;
    must(ops.solid.box({ corner: [-200, -200, -300], length: 400, width: 400, height: 300, name: "Base" } as never, meta(ops, "the block")));
    const disc = circle(ops, { origin: [0, 0, 0], x_dir: [2 / Math.sqrt(5), 1 / Math.sqrt(5), 0], y_dir: [0, 0, 1] }, 4.99);
    const along = sketch(ops, "XY", () => must(ops.sketch.splineControlPoint({ points: [[0, 0], [10, -20], [20, 0]] } as never, meta(ops, "a parabola"))));
    must(ops.solid.sweep({ sketch: disc.sketch, path_sketch: along.sketch, path: along.curves, operation } as never, meta(ops, "the sweep")));
    const { m, gk } = both(ops, "Base");
    expect(Math.abs(gk.volume - 400 * 400 * 300 - sign * half)).toBeLessThan(1e-3 * half);
    expect(Math.abs(m.volume_mm3! - 400 * 400 * 300 - sign * half)).toBeLessThan(1e-3);
  });

  // The walls of the tube are rational and take the adaptive integration, which is off by up to 13 % over the plate's
  // extruded spline: that is integrated apart.
  it("agrees on a plate with a wavy outline that a bent tube goes through", () => {
    const ops = new PilotCadOps(today, solver);
    const outline = sketch(ops, "XY", () => {
      must(ops.sketch.splineFitPoint({ points: [[-30, -20], [-10, -26], [12, -17], [30, -24]] } as never, meta(ops, "a wavy side")));
      return must(ops.sketch.line({ points: [[30, -24], [30, 20], [-30, 20], [-30, -20]] } as never, meta(ops, "the straight ones")));
    });
    must(ops.solid.extrude({ sketch: outline.sketch, distance: 6, name: "Plate" }, meta(ops, "the plate")));
    const disc = circle(ops, { origin: [-10, -40, 2], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, 3);
    const along = sketch(ops, at(2), () => must(ops.sketch.splineControlPoint({ points: [[-10, -40], [-10, -20], [20, -10], [15, 30]] } as never, meta(ops, "a bend"))));
    must(ops.solid.sweep({ sketch: disc.sketch, path_sketch: along.sketch, path: along.curves, operation: "join" } as never, meta(ops, "the tube")));
    const { m, gk } = both(ops, "Plate");
    expectClose(m.volume_mm3!, gk.volume, 1e-8);
    expectClose(m.center_of_mass!, gk.centre, 1e-6);
  });
});

describe.skipIf(CHECKED_BUILD)("what the module holds of OCCT", () => {
  it.each<PrimitiveSolid>([{ kind: "box", size: [3, 4, 5] }, { kind: "cylinder", radius: 2, height: 5 }, { kind: "sphere", radius: 3 }, { kind: "torus", major: 8, minor: 2 }])("is one shape for a $kind, and nothing once that is released", (solid) => {
    const before = module.liveObjects(), { body } = module.kernel.primitive(solid, FLAT);
    expect(module.liveObjects()).toBe(before + 1);
    const { session, serial } = module.kernel.idOf(body);
    module.kernel.instance.release(session, serial);
    expect(module.liveObjects()).toBe(before);
  });

  // Every operation, and requests that fail: some at the first look, some with half of their work done (the chamfer, the
  // draft and the thickening of the sheet, whose offset is built by then).
  it("is nothing once every body of a design is released", () => {
    const before = module.liveObjects();
    const steps = everyOperation(module.kernel, stepFile()), bodies = bodiesIn(steps.map(({ result }) => (result.ok ? result.value : null))), [body] = bodies;
    const block = steps[0]!.result, source = block.ok ? (block.value as Answers["primitive"]) : null!;
    const corner = module.kernel.request({ op: "offsetFaces", source, faces: [0, 2, 1], distance: 0, tolerance: 1e-4, chain: false, solid: false });
    const sheet = corner.ok ? corner.value : null!;
    bodies.push(sheet.body);
    const failures = [
      module.kernel.request({ op: "fillet", body: body!, edges: "all", radius: 50 }),
      module.kernel.request({ op: "tessellate", body: body!, purpose: "print", tolerance: -1 }),
      module.kernel.request({ op: "readStep", file: new Uint8Array([1, 2, 3]), up: "z", frame: "part" }),
      module.kernel.request({ op: "chamfer", body: body!, edges: "all", size: { distance: 50, distance2: null, angle: null, flip: false, corner: "mitre" } }),
      module.kernel.request({ op: "fullRound", body: body!, faces: [0, 1, 2] }),
      module.kernel.request({ op: "shell", body: body!, open: [0], options: { thickness: 40, direction: "inside", tangentChain: false } }),
      module.kernel.request({ op: "draftFaces", source, faces: [{ index: 0, pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: 89.9 }),
      module.kernel.request({ op: "offsetFaces", source, faces: [0], distance: 1e8, tolerance: 1e-4, chain: false, solid: false }),
      module.kernel.request({ op: "thicken", source, thickness: 1, symmetric: false }),
      module.kernel.request({ op: "thicken", source: sheet, thickness: -25, symmetric: false }),
      module.kernel.request({ op: "boolean", operation: "cut", target: { body: body!, faceRoles: [] }, tools: [{ body: body!, faceRoles: [] }] }),
    ];
    for (const f of failures.slice(0, -1)) {
      expect(f.ok).toBe(false);
      if (!f.ok) expect(f.failure.detail).not.toMatch(/cannot be read/);
    }
    expect(failures.map((f) => (f.ok ? "" : f.failure.detail)).join()).toMatch(/the offset lost open edge/);
    expect(module.liveObjects()).toBeGreaterThan(before + bodies.length - 1);
    for (const b of bodies) module.kernel.instance.release(b.session, b.serial);
    expect(module.liveObjects()).toBe(before);
  });

  // The count is the module's own, so a body that only the TypeScript side takes for freed shows (tests/held-bodies.test.ts
  // counts there).
  it("is nothing of a design that was edited, once another takes its place", () => {
    const before = module.liveObjects(), rt = new CadRuntime(module.kernel, solver);
    const run = (call: unknown) => expect(rt.handle({ kind: "mutate", mutation: { call: call as OpCall, intent: "a step", expectedRevision: rt.ops.revision } })).toMatchObject({ kind: "mutated", ok: true });
    const box = (height: number) => ({ length: 20, width: 20, height, corner: [0, 0, 0] });
    run({ op: "execute", id: "solid.box", params: box(10) });
    run({ op: "execute", id: "solid.cylinder", params: { radius: 4, height: 30, base: [10, 10, -5] } });
    const [{ name: target, step }, { name: tool }] = rt.ops.getState().bodies as unknown as [{ name: string; step: string }, { name: string }];
    run({ op: "execute", id: "solid.combine", params: { target, tools: [tool], operation: "cut" } });
    run({ op: "amend", stepId: step, params: box(12) });
    run({ op: "undo" });
    rt.handle({ kind: "preview", call: { op: "execute", id: "solid.sphere", params: { radius: 3 } } as OpCall });
    expect(module.liveObjects()).toBeGreaterThan(before);
    rt.handle({ kind: "new" });
    expect(module.liveObjects()).toBe(before);
  });
});
