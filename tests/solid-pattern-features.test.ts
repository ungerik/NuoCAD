// solid.pattern.rectangular and solid.pattern.circular of features: a hole, a cut, a boss, a rounding or a step that made
// a body, done again at every place (upstream solidcraft 0b976da3bc24, crates/doc/src/eval.rs replay_pattern). The volumes,
// the face counts and the warnings are those of upstream's command line on the same designs, where a test does not say
// otherwise. What NuoCAD adds: a face of a copy is named by the copy's place, and features by their steps (slice "Features"
// of step K5 in docs/plans/2026-11-18-extensions-mesh-assemblies.md).

import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types.js";
import type { EntityRef } from "../src/log/document.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { kernel, meta, must, reopened, solver } from "./support.js";

type P = Record<string, unknown>;
const RECT = "solid.pattern.rectangular", RING = "solid.pattern.circular";
const run = (ops: PilotCadOps, id: string, p: P): OpResult => must(ops.execute(id, p, meta(ops, id)));
const tried = (ops: PilotCadOps, id: string, p: P) => ops.execute(id, p, meta(ops, id));
const amended = (ops: PilotCadOps, step: string, p: P): OpResult => must(ops.amend(step, p, meta(ops, "change it")));
const message = (r: ReturnType<typeof tried>): string => (r.ok ? "it landed" : JSON.stringify(r.error));
const body = (ops: PilotCadOps, name = "Plate") => ops.getState().bodies.find((b) => b.name === name)!;
const volume = (ops: PilotCadOps, name = "Plate") => body(ops, name).measures.volume_mm3!;
const faceCount = (ops: PilotCadOps, name = "Plate") => body(ops, name).measures.faces;
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);

const box = (ops: PilotCadOps, length: number, width: number, height: number, corner: Vec3, more: P): string => run(ops, "solid.box", { length, width, height, corner, ...more }).feature!;
const cylinder = (ops: PilotCadOps, radius: number, height: number, base: Vec3, more: P): string => run(ops, "solid.cylinder", { radius, height, base, ...more }).feature!;

/** The plate of the tests, 120 x 60 x 10 (72000 mm³), centred on the origin. */
function plate(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  box(ops, 120, 60, 10, [-60, -30, 0], { name: "Plate" });
  return ops;
}
/** Two plates of 60 x 60 x 10 side by side, meeting at x = 0. */
function twoPlates(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  box(ops, 60, 60, 10, [-60, -30, 0], { name: "A" });
  box(ops, 60, 60, 10, [0, -30, 0], { name: "B" });
  return ops;
}
const hole = (ops: PilotCadOps, more: P = {}) => cylinder(ops, 3, 10, [-40, 0, 0], { operation: "cut", ...more });
const boss = (ops: PilotCadOps) => cylinder(ops, 5, 8, [-40, 0, 10], { operation: "join" });
const row = (ops: PilotCadOps, features: string[], more: P = {}): OpResult => run(ops, RECT, { features, dir1: [1, 0, 0], count1: 3, spacing1: 30, ...more });

/** The edge of step `step` with its middle at `at`, or the circle of radius `r` round it. */
function edge(ops: PilotCadOps, step: string, at: Vec3, r = 0): EntityRef {
  const found = stepOf(ops, step).topology!.edges.filter((e) => Math.abs(Math.hypot(e.midpoint[0] - at[0], e.midpoint[1] - at[1]) - r) < 1e-6 && Math.abs(e.midpoint[2] - at[2]) < 1e-6);
  expect(found.length, JSON.stringify(at)).toBe(1);
  return { step, role: found[0]!.role };
}

describe("a pattern of cuts and holes", () => {
  it("drills a hole again at every place, by the step's id or its name", () => {
    const ops = plate(), h = hole(ops);
    expect(row(ops, [h]).warnings).toEqual([]);
    expect(volume(ops)).toBeCloseTo(71151.77, 2);
    expect(faceCount(ops)).toBe(9);
    expect(ops.getState().bodies).toHaveLength(1);
    const named = plate();
    hole(named);
    const r = row(named, ["Cylinder1"], { skip: [2] });
    expect(volume(named)).toBeCloseTo(72000 - 2 * Math.PI * 90, 2);
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)?.params["features"] ?? named.foldedSteps().at(-1)!.params["features"]).toEqual([named.foldedSteps().at(-2)!.stepId]);
  });

  it("says how many copies cut nothing", () => {
    const off = plate();
    expect(row(off, [hole(off)], { spacing1: 60 }).warnings.join()).toBe("1 of 2 cut copies remove no material");
    expect([volume(off), faceCount(off)]).toEqual([expect.closeTo(71434.513, 2), 8]);
    const all = plate();
    expect(row(all, [hole(all)], { spacing1: 200 }).warnings.join()).toBe("2 of 2 cut copies remove no material");
    expect([volume(all), faceCount(all)]).toEqual([expect.closeTo(71717.257, 2), 7]);
  });

  // Value: protects=a hole at a sketch's point is drilled into the material at each copy, on whichever side of the sketch it
  // is there; fails_when=a copy keeps the original's direction and drills into the air; why_new=the holes above are cylinders
  // and holes with a direction of their own; seam=none; no_claim=a sketch turned by the copy.
  it("drills a hole at a sketch's point into the material on either side of the sketch, at each copy", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 60, 60, 10, [-60, -30, 0], { name: "Above" });
    box(ops, 60, 60, 10, [0, -30, -10], { name: "Below" });
    const sketch = run(ops, "sketch.create", { plane: "XY" }).feature!;
    run(ops, "sketch.point", { point: [-40, 0] });
    run(ops, "sketch.finish", {});
    const h = run(ops, "solid.hole", { sketch, diameter: 6, depth: 5 }).feature!;
    const drilled = 36000 - Math.PI * 9 * 5;
    expect([volume(ops, "Above"), volume(ops, "Below")]).toEqual([expect.closeTo(drilled, 3), expect.closeTo(36000, 3)]);
    expect(row(ops, [h], { count1: 2, spacing1: 60 }).warnings).toEqual([]);
    expect([volume(ops, "Above"), volume(ops, "Below")]).toEqual([expect.closeTo(drilled, 3), expect.closeTo(drilled, 3)]);
  });

  it("cuts every body a copy meets, or the bodies the cut names", () => {
    const at = (ops: PilotCadOps, more: P = {}) => cylinder(ops, 3, 10, [-10, 0, 0], { operation: "cut", ...more });
    const free = twoPlates();
    expect(row(free, [at(free)], { count1: 2, spacing1: 20 }).warnings).toEqual([]);
    expect([volume(free, "A"), volume(free, "B")]).toEqual([expect.closeTo(35717.257, 2), expect.closeTo(35717.257, 2)]);
    const named = twoPlates();
    expect(row(named, [at(named, { targets: ["A"] })], { count1: 2, spacing1: 20 }).warnings.join()).toBe("1 of 1 cut copies remove no material");
    expect([volume(named, "A"), volume(named, "B")]).toEqual([expect.closeTo(35717.257, 2), expect.closeTo(36000, 6)]);
    const across = twoPlates();
    row(across, [at(across)], { count1: 2, spacing1: 10 });
    expect([volume(across, "A"), faceCount(across, "A")]).toEqual([expect.closeTo(35575.885, 2), 9]);
    expect([volume(across, "B"), faceCount(across, "B")]).toEqual([expect.closeTo(35858.628, 2), 8]);
  });

  it("reaches through the material at each copy", () => {
    // 10 mm thick, and 30 mm from x = 20 on: 108000 mm³. Upstream leaves 106869.027 of it both ways, and 107547.611 with
    // blind holes of 8 mm, each from the face above it.
    const step = () => {
      const ops = plate();
      box(ops, 30, 60, 30, [20, -30, 0], { operation: "join" });
      return ops;
    };
    const drilled = step(), d = run(drilled, "solid.hole", { position: [-40, 0, 10], direction: [0, 0, -1], diameter: 6 }).feature!;
    expect(row(drilled, [d], { count1: 2, spacing1: 70 }).warnings).toEqual([]);
    expect([volume(drilled), faceCount(drilled)]).toEqual([expect.closeTo(106869.027, 2), 12]);
    const blind = step(), b = run(blind, "solid.hole", { position: [-40, 0, 10], direction: [0, 0, -1], diameter: 6, depth: 8 }).feature!;
    row(blind, [b], { count1: 2, spacing1: 70 });
    expect([volume(blind), faceCount(blind)]).toEqual([expect.closeTo(107547.611, 2), 14]);
    const down = step(), t = run(down, "solid.hole", { position: [35, 0, 30], direction: [0, 0, -1], diameter: 6, depth: 8 }).feature!;
    row(down, [t], { count1: 2, spacing1: -70 });
    expect([volume(down), faceCount(down)]).toEqual([expect.closeTo(107547.611, 2), 14]);
    const cut = step();
    run(cut, "sketch.create", { plane: "XY" });
    run(cut, "sketch.circle.center", { center: [-40, 0], radius: 3 });
    run(cut, "sketch.finish", {});
    const e = run(cut, "solid.extrude", { operation: "cut", extent: "through_all" }).feature!;
    row(cut, [e], { count1: 2, spacing1: 70 });
    expect([volume(cut), faceCount(cut)]).toEqual([expect.closeTo(106869.027, 2), 12]);
  });

  it("turns holes and cuts in the rim of a disc round its axis", () => {
    const disc = () => {
      const ops = new PilotCadOps(kernel, solver);
      cylinder(ops, 20, 10, [0, 0, 0], { name: "Disc" });
      return ops;
    };
    // OCCT measures one such hole up to 0.4 mm³ off, by the way it points.
    const holes = disc(), d = run(holes, "solid.hole", { position: [20, 0, 5], direction: [-1, 0, 0], diameter: 4, depth: 6 }).feature!;
    run(holes, RING, { features: [d], axis: "Z", count: 4 });
    expect([volume(holes, "Disc"), faceCount(holes, "Disc")]).toEqual([expect.closeTo(12266.036, 0), 11]);
    const cuts = disc(), c = box(cuts, 6, 4, 10, [15, -2, 0], { operation: "cut" });
    run(cuts, RING, { features: [c], axis: "Z", count: 4 });
    expect(volume(cuts, "Disc")).toBeCloseTo(11771.712, 2);
  });

  it("threads the copies of a tapped hole", () => {
    const ops = plate(), t = run(ops, "solid.hole", { position: [-40, 0, 10], direction: [0, 0, -1], depth: 8, thread: "M6" }).feature!;
    row(ops, [t]);
    expect(faceCount(ops)).toBe(12);
    const threads = ops.getState().threads!;
    expect(threads.map((x) => [x.designation, x.maker, x.axis_point.map(Math.round), x.end - x.start])).toEqual([-40, -10, 20].map((x) => ["M6", ops.foldedSteps()[0]!.stepId, [x, 0, 10], 8]));
    const cut = plate(), m = run(cut, "solid.hole", { position: [-40, 0, 10], direction: [0, 0, -1], depth: 5, thread: "M6", modeled: true }).feature!;
    const one = 72000 - volume(cut);
    row(cut, [m], { count1: 2 });
    expect(72000 - volume(cut)).toBeCloseTo(2 * one, 1);
  });

  it("drills into every body the hole names, one the copies share and one copied with it", () => {
    // Upstream: Base 38869.027 mm³ and 10 faces, each block 3717.257 and 7.
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 200, 20, 10, [0, 0, 0], { name: "Base" });
    const top = box(ops, 20, 20, 10, [0, 0, 10], { name: "Top" });
    const h = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: 6, targets: ["Base", "Top"] }).feature!;
    expect(row(ops, [top, h], { count1: 4, spacing1: 40 }).warnings).toEqual([]);
    expect([volume(ops, "Base"), faceCount(ops, "Base")]).toEqual([expect.closeTo(38869.027, 2), 10]);
    for (const n of ["Top", "Top (2)", "Top (3)", "Top (4)"]) expect([volume(ops, n), faceCount(ops, n)], n).toEqual([expect.closeTo(3717.257, 2), 7]);
  });

  it("records the thread of each copy once, on the body that has it", () => {
    const threads = (features: "both" | "block", more: P) => {
      const ops = new PilotCadOps(kernel, solver), b = box(ops, 20, 20, 10, [0, 0, 0], { name: "Block" });
      const t = run(ops, "solid.hole", { position: [10, 10, 10], direction: [0, 0, -1], thread: "M6x1" }).feature!;
      row(ops, features === "both" ? [b, t] : [b], more);
      return (ops.getState().threads ?? []).map((x) => [x.body, x.axis_point.map(Math.round)[0]]);
    };
    expect(threads("both", { spacing1: 40 })).toEqual([["Block", 10], ["Block (2)", 50], ["Block (3)", 90]]);
    expect(threads("both", { spacing1: 40, join: true })).toEqual([["Block", 10], ["Block (2)", 50], ["Block (3)", 90]]);
    expect(threads("both", { spacing1: 20, join: true })).toEqual([["Block", 10], ["Block", 30], ["Block", 50]]);
    // Without its hole a copy has no thread.
    expect(threads("block", { spacing1: 40 })).toEqual([["Block", 10]]);
  });

  it("repeats a cut a combine made", () => {
    const ops = plate();
    cylinder(ops, 3, 10, [-40, 0, 0], { name: "T" });
    const c = run(ops, "solid.combine", { target: "Plate", tools: ["T"], operation: "cut" }).feature!;
    row(ops, [c]);
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(71151.77, 2), 9]);
  });

  it("follows a body moved since", () => {
    const ops = plate(), h = hole(ops);
    run(ops, "solid.move", { bodies: ["Plate"], translate: [0, 50, 0] });
    expect(row(ops, [h], { count1: 2 }).warnings).toEqual([]);
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(71434.513, 2), 8]);
  });

  it("measures a total length over the feature", () => {
    const ops = plate();
    row(ops, [hole(ops)], { distance1: "count_total", extent1: 66, spacing1: undefined });
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(71151.77, 2), 9]);
  });
});

describe("a pattern of bosses, roundings and bodies", () => {
  it("joins a boss again, with what later features did to it", () => {
    const bare = plate();
    expect(row(bare, [boss(bare)]).warnings).toEqual([]);
    expect([volume(bare), faceCount(bare)]).toEqual([expect.closeTo(73884.956, 2), 12]);
    const drilled = plate(), b = boss(drilled), h = cylinder(drilled, 2, 18, [-40, 0, 0], { operation: "cut" });
    row(drilled, [h, b]);
    expect([volume(drilled), faceCount(drilled)]).toEqual([expect.closeTo(73206.372, 2), 15]);
    const round = plate(), c = boss(round), f = run(round, "solid.fillet", { edges: [edge(round, c, [-40, 0, 18], 5)], radius: 1 }).feature!;
    row(round, [c, f]);
    expect([volume(round), faceCount(round)]).toEqual([expect.closeTo(73865.633, 2), 15]);
  });

  it("cuts the first hole again where a copied boss filled it", () => {
    const ops = plate(), b = boss(ops), h = cylinder(ops, 2, 18, [-40, 0, 0], { operation: "cut" });
    row(ops, [b, h], { count1: 2, spacing1: 6 });
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(72625.33, 2), 11]);
  });

  it("cuts out again only what a copied boss put back, not what a later boss added to the cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 100, 60, 10, [-50, -30, 0], { name: "Plate" });
    const first = box(ops, 4, 5.5, 11.75, [-37.5, 0.25, 9.5], { operation: "join" });
    const pocket = cylinder(ops, 3.25, 5.25, [-34.25, 2.5, 5.5], { operation: "cut" });
    const later = cylinder(ops, 5.5, 5.75, [-29, 2, 9.5], { operation: "join" });
    const two = row(ops, [first, pocket], { count1: 2, spacing1: 10.13 }).feature!;
    expect(volume(ops)).toBeCloseTo(60554.722, 2);
    amended(ops, two, { features: [first, pocket, later], count1: 4 });
    expect(volume(ops)).toBeCloseTo(62025.057, 2);
  });

  it("cuts a slot open again in a boss repeated about its own axis, and leaves a drilled hole filled, as upstream", () => {
    const about = { axis: { origin: [-40, 0, 0], dir: [0, 0, 1] }, count: 3 };
    const ring = plate(), b = boss(ring), slot = box(ring, 20, 3, 4, [-40, -1.5, 14], { operation: "cut" });
    run(ring, RING, { features: [b, slot], ...about });
    expect([volume(ring), faceCount(ring)]).toEqual([expect.closeTo(72466.645, 2), 17]);
    for (const [depth, mm3, faces] of [[undefined, 72642.563, 13], [5, 72962.826, 14]] as const) {
      const ops = plate(), c = boss(ops), h = run(ops, "solid.hole", { position: [-40, 0, 18], direction: [0, 0, -1], diameter: 4, ...(depth ? { depth } : {}) }).feature!;
      row(ops, [c, h], { count1: 2, spacing1: 6 });
      expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(mm3, 2), faces]);
    }
  });

  it("keeps the slot of a new body open where the pattern joins the body's copies", () => {
    const about = { axis: { origin: [-40, 0, 0], dir: [0, 0, 1] }, count: 3 };
    for (const named of [{}, { targets: ["Pin"] }]) {
      const pin = () => {
        const ops = new PilotCadOps(kernel, solver);
        return { ops, features: [cylinder(ops, 6, 20, [-40, 0, 20], { name: "Pin" }), box(ops, 20, 3, 8, [-40, -1.5, 32], { operation: "cut", ...named })] };
      };
      const ring = pin(), line = pin(), bare = pin();
      run(ring.ops, RING, { features: ring.features, ...about, join: true });
      expect([volume(ring.ops, "Pin"), faceCount(ring.ops, "Pin")]).toEqual([expect.closeTo(1865.667, 2), 12]);
      row(line.ops, line.features, { count1: 2, spacing1: 8, join: true });
      expect([volume(line.ops, "Pin"), faceCount(line.ops, "Pin")]).toEqual([expect.closeTo(3743.325, 2), 13]);
      row(bare.ops, [bare.features[0]!], { count1: 2, spacing1: 8, join: true });
      expect([volume(bare.ops, "Pin"), faceCount(bare.ops, "Pin")]).toEqual([expect.closeTo(3978.782, 2), 9]);
    }
  });

  it("says when a copied boss touches nothing", () => {
    const one = plate();
    expect(row(one, [boss(one)], { spacing1: 60 }).warnings.join()).toBe("the joined piece doesn't touch `Plate`, so `Plate` is now in 2 separate pieces (New Body makes it a body of its own)");
    expect(faceCount(one)).toBe(13);
    const all = plate();
    expect(row(all, [boss(all)], { spacing1: 200 }).warnings.join()).toContain("in 3 separate pieces");
  });

  it("joins a boss to the body under each copy, or to the one it names", () => {
    const on = (more: P = {}) => {
      const ops = twoPlates();
      return { ops, b: cylinder(ops, 4, 5, [-10, 0, 10], { operation: "join", ...more }) };
    };
    const free = on();
    row(free.ops, [free.b], { count1: 2, spacing1: 20 });
    expect([volume(free.ops, "A"), volume(free.ops, "B")]).toEqual([expect.closeTo(36251.327, 2), expect.closeTo(36251.327, 2)]);
    const named = on({ targets: ["A"] });
    expect(row(named.ops, [named.b], { count1: 2, spacing1: 20 }).warnings.join()).toContain("doesn't touch `A`");
    expect(volume(named.ops, "B")).toBeCloseTo(36000, 6);
  });

  it("chamfers the copies of a hole, also turned, and refuses an edge that is not there", () => {
    const ops = plate(), h = hole(ops), c = run(ops, "solid.chamfer", { edges: [edge(ops, h, [-40, 0, 10], 3)], distance: 1 }).feature!;
    const alone = tried(ops, RECT, { features: [c], dir1: [1, 0, 0], count1: 3, spacing1: 30 });
    expect(message(alone)).toMatch(/Chamfer1 has no edge at \(.*\) to chamfer, the patterned position of its edge\. The corner there may already be chamfered; otherwise select the feature that makes that edge with it, so it is patterned too/);
    expect(message(tried(ops, RECT, { features: [h, c], dir1: [1, 0, 0], count1: 3, spacing1: 60 }))).toContain("has no edge at");
    row(ops, [h, c]);
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(71120.354, 2), 12]);
    const ring = new PilotCadOps(kernel, solver);
    box(ring, 120, 120, 10, [-60, -60, 0], { name: "Plate" });
    const rh = hole(ring), rc = run(ring, "solid.chamfer", { edges: [edge(ring, rh, [-40, 0, 10], 3)], distance: 1 }).feature!;
    run(ring, RING, { features: [rh, rc], axis: "Z", count: 4 });
    expect([volume(ring), faceCount(ring)]).toEqual([expect.closeTo(142827.139, 2), 14]);
  });

  // Value: protects=a fillet of every edge of a body is done on each copy of that body, and refused without the body's
  // feature; fails_when=the copies come out sharp, or the round goes to the original again; why_new=the test above has named
  // edges only; seam=none; no_claim=none beyond protects.
  it("rounds every edge of each copy of a body, and refuses to without the body's feature", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, 10, 10, 10, [0, 0, 0], { name: "Cube" }), round = run(ops, "solid.fillet", { edges: { all: b }, radius: 2 }).feature!;
    // A cube with every edge rounded: 6³ within, six slabs, twelve quarter rounds and a ball in the corners.
    const rounded = 216 + 6 * 72 + 12 * 6 * Math.PI + (32 * Math.PI) / 3;
    expect(volume(ops, "Cube")).toBeCloseTo(rounded, 3);
    expect(message(tried(ops, RECT, { features: [round], dir1: [1, 0, 0], count1: 2, spacing1: 20 }))).toContain("rounds every edge of its body: pattern that body's feature with it, or name the edges");
    row(ops, [b, round]);
    expect(names(ops)).toEqual(["Cube", "Cube (2)", "Cube (3)"]);
    for (const n of names(ops)) expect([volume(ops, n), faceCount(ops, n)], n).toEqual([expect.closeTo(rounded, 3), 26]);
    expect(body(ops, "Cube (3)").measures.bbox.min[0]).toBeCloseTo(60, 6);
  });

  it("copies a body as its step made it, and what other features do to it", () => {
    const pin = () => {
      const ops = new PilotCadOps(kernel, solver);
      const p = cylinder(ops, 5, 8, [-40, 0, 20], { name: "Pin" });
      return { ops, p, bore: cylinder(ops, 2, 8, [-40, 0, 20], { operation: "cut" }) };
    };
    const bare = pin();
    row(bare.ops, [bare.p]);
    expect(names(bare.ops)).toEqual(["Pin", "Pin (2)", "Pin (3)"]);
    expect(names(bare.ops).map((n) => volume(bare.ops, n))).toEqual([expect.closeTo(527.788, 2), expect.closeTo(628.319, 2), expect.closeTo(628.319, 2)]);
    const both = pin();
    row(both.ops, [both.p, both.bore], { body_names: ["", "Last"] });
    expect(names(both.ops)).toEqual(["Pin", "Pin (2)", "Last"]);
    for (const n of names(both.ops)) expect(volume(both.ops, n)).toBeCloseTo(527.788, 2);
  });

  it("cuts of a copied body stay on that copy when they name it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const p = box(ops, 10, 10, 10, [0, 0, 0], { name: "Cube" }), c = box(ops, 30, 4, 10, [0, 3, 0], { operation: "cut", targets: ["Cube"] });
    row(ops, [p, c], { count1: 2, spacing1: 20 });
    expect(volume(ops, "Cube")).toBeCloseTo(600, 6);
    expect(volume(ops, "Cube (2)")).toBeCloseTo(600, 6);
  });

  it("gives a copy its body's look, joined ones that stay apart too", () => {
    for (const join of [false, true]) {
      const ops = new PilotCadOps(kernel, solver), b = box(ops, 20, 20, 10, [0, 0, 0], { name: "Block" });
      run(ops, "appearance.assign", { bodies: ["Block"], color: "#ff0000" });
      row(ops, [b], { count1: 2, spacing1: 40, join });
      const looks = names(ops).map((name) => (must(ops.appearance.chain({ target: { body: name } })) as { steps: { look: { color?: string } | null }[] }).steps.map((x) => x.look?.color));
      expect(looks[1], String(join)).toEqual(looks[0]);
      expect(looks[1]!.join(), String(join)).toContain("#ff0000");
    }
  });

  it("joins the copies of a body where they touch", () => {
    const ops = new PilotCadOps(kernel, solver);
    const p = box(ops, 10, 10, 10, [0, 0, 0], { name: "Cube" });
    row(ops, [p], { count1: 4, spacing1: 10, join: true });
    expect(names(ops)).toEqual(["Cube"]);
    expect(volume(ops, "Cube")).toBeCloseTo(4000, 6);
  });
});

describe("a pattern of a pattern", () => {
  it("copies the copies a pattern of features made, and says so", () => {
    const ops = plate(), h = hole(ops), first = row(ops, [h]).feature!;
    const r = row(ops, [first], { dir1: [0, 1, 0], count1: 2, spacing1: 15 });
    expect(r.warnings.join()).toBe("copies only the copies `Pattern1` made, not `Cylinder1` itself: add `Cylinder1` to repeat it too");
    expect([volume(ops), faceCount(ops)]).toEqual([expect.closeTo(70586.283, 2), 11]);
    amended(ops, r.feature!, { features: [first, h] });
    expect(volume(ops)).toBeCloseTo(72000 - 6 * Math.PI * 90, 2);
  });
});

describe("references, edits and refusals", () => {
  it("keeps a reference to a copy's face when the count changes", () => {
    const ops = plate(), b = boss(ops), r = row(ops, [b]).feature!;
    const top = stepOf(ops, r).topology!.faces.find((f) => Math.abs(f.center[0] + 10) < 1e-6 && Math.abs(f.center[2] - 18) < 1e-6)!;
    expect(top.role).toBe(`${ops.foldedSteps()[0]!.stepId}:${r}~2:${b}:top`);
    const f = run(ops, "solid.fillet", { edges: [edge(ops, r, [-10, 0, 18], 5)], radius: 1 }).feature!;
    for (const count of [2, 5, 3]) {
      amended(ops, r, { count1: count, spacing1: 20 + count });
      expect(stepOf(ops, f).status).toBe("ok");
    }
    amended(ops, r, { count1: 1 });
    expect(stepOf(ops, f).status).toBe("conflict");
    amended(ops, r, { count1: 3 });
    expect(stepOf(ops, f).status).toBe("ok");
  });

  it("keeps each copied body's identity when a feature joins or leaves the list", () => {
    const ops = plate();
    const a = cylinder(ops, 3, 5, [-40, 0, 20], { name: "Pin" }), c = cylinder(ops, 2, 5, [-40, 20, 20], { name: "Peg" });
    const r = row(ops, [a, c], { count1: 2 }).feature!;
    const maker = (n: string) => {
      const s = stepOf(ops, r);
      return s.bodies?.find((b) => b.name === n)?.maker ?? (s.bodyName === n ? s.topology!.faces[0]!.role.split(":")[0] : undefined);
    };
    expect([maker("Pin (2)"), maker("Peg (2)")]).toEqual([`${r}~2`, `${r}~2~2`]);
    amended(ops, r, { features: [c] });
    expect(maker("Peg (2)")).toBe(`${r}~2~2`);
    amended(ops, r, { features: [c, a] });
    expect([maker("Pin (2)"), maker("Peg (2)")]).toEqual([`${r}~2~3`, `${r}~2~2`]);
  });

  it("follows its feature, and says when it is gone", () => {
    const ops = plate(), h = hole(ops), r = row(ops, [h]).feature!;
    amended(ops, h, { radius: 2 });
    expect(volume(ops)).toBeCloseTo(72000 - 3 * Math.PI * 40, 2);
    must(ops.retract(h, meta(ops, "no hole")));
    expect(stepOf(ops, r).status).toBe("failed");
    expect(stepOf(ops, r).error).toContain("is not in the design any more: take it out of the pattern's `features`");
  });

  it("goes along with its component, also into a pasted one of its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const arm = run(ops, "component.create", { name: "Arm", activate: true }).feature!;
    box(ops, 120, 60, 10, [-60, -30, 0], { name: "Plate" });
    const h = hole(ops);
    row(ops, [h]);
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.move", { occurrence: "Arm:1", axis: [0, 0, 1], angle: 90, translate: [0, 300, 0], move_grounded: true });
    expect(volume(ops)).toBeCloseTo(72000 - 270 * Math.PI, 2);
    const copy = run(ops, "component.paste_new", { component: arm }).feature!;
    const pasted = ops.getState().bodies.filter((b) => b.component === copy);
    expect(pasted.map((b) => b.measures.volume_mm3)).toEqual([expect.closeTo(72000 - 270 * Math.PI, 2)]);
    // The pasted pattern follows the pasted hole, and the first one its own.
    const own = ops.foldedSteps().filter((s) => s.command === "solid.cylinder").at(-1)!.stepId;
    expect(own).not.toBe(h);
    amended(ops, own, { radius: 2 });
    expect(volume(ops)).toBeCloseTo(72000 - 270 * Math.PI, 2);
    expect(ops.getState().bodies.find((b) => b.component === copy)!.measures.volume_mm3).toBeCloseTo(72000 - 120 * Math.PI, 2);
  });

  it("finds a body that went to another component after its features, wherever that is placed", () => {
    for (const how of ["features", "bodies"]) {
      const ops = plate(), p = ops.foldedSteps()[0]!.stepId, h = hole(ops), b = cylinder(ops, 5, 8, [-40, 20, 10], { operation: "join" });
      const arm = run(ops, "component.create", { name: "Arm" }).feature!;
      if (how === "features") run(ops, "component.move_features", { features: [p, h, b], component: arm });
      else run(ops, "component.move_bodies", { bodies: ["Plate"], component: arm });
      run(ops, "occurrence.move", { occurrence: "Arm:1", axis: [0, 0, 1], angle: 90, translate: [0, 0, 300], move_grounded: true });
      // The arm lies along Y now, and so does the row.
      expect(row(ops, [h, b], { dir1: [0, 1, 0] }).warnings).toEqual([]);
      expect(ops.getState().bodies).toHaveLength(1);
      expect(volume(ops)).toBeCloseTo(72000 - 270 * Math.PI + 600 * Math.PI, 2);
      expect(reopened(ops).getState().bodies).toEqual(ops.getState().bodies);
    }
  });

  it("comes back the same from a saved design", () => {
    const ops = plate(), b = boss(ops), h = cylinder(ops, 2, 18, [-40, 0, 0], { operation: "cut" });
    row(ops, [b, h]);
    const back = reopened(ops);
    expect(volume(back)).toBeCloseTo(volume(ops), 9);
    expect(stepOf(back, ops.foldedSteps().at(-1)!.stepId).topology).toEqual(stepOf(ops, ops.foldedSteps().at(-1)!.stepId).topology);
  });

  it("refuses a full round, and copies the body that has one, or its faces once it is a boss", () => {
    const ops = plate(), bar = box(ops, 20, 6, 5, [-50, -3, 9], { operation: "new", name: "Bar" });
    const face = (at: Vec3) => ({ step: bar, role: stepOf(ops, bar).topology!.faces.find((f) => f.center.every((c, i) => Math.abs(c - at[i]!) < 1e-6))!.role });
    const end = stepOf(ops, bar).topology!.edges.filter((e) => Math.abs(e.midpoint[0] + 30) < 1e-6 && Math.abs(e.midpoint[2] - 11.5) < 1e-6).map((e) => ({ step: bar, role: e.role }));
    const round = run(ops, "solid.fillet", { edges: end, radius: 2 }).feature!;
    const p = row(ops, [bar, round], { dir1: [0, 1, 0], count1: 2, spacing1: 15 }).feature!;
    // The fillet made a full round leaves the pattern nothing to repeat it by.
    const full = { type: "full_round", faces: [face([-40, -3, 11.5]), face([-30, 0, 11.5]), face([-40, 3, 11.5])] };
    const why = "`Fillet1` is a full round, which needs its three faces at each end: pattern the finished body, or its `faces`, instead";
    expect(message(ops.amend(round, { ...full, edges: null, radius: null }, meta(ops, "a half round")))).toBe("it landed");
    expect(stepOf(ops, p)).toMatchObject({ status: "failed", error: expect.stringContaining(why) });
    must(ops.retract(p, meta(ops, "not this one")));
    expect(message(tried(ops, RECT, { features: [bar, round], dir1: [0, 1, 0], count1: 2, spacing1: 15 }))).toContain(why);
    const base = 17 * 6 + 4.5 * Math.PI;
    expect(volume(ops, "Bar")).toBeCloseTo(base * 5, 2);
    const two = run(ops, RECT, { bodies: ["Bar"], dir1: [0, 1, 0], count1: 2, spacing1: 15 }).feature!;
    expect(volume(ops, "Bar (2)")).toBeCloseTo(base * 5, 2);
    must(ops.retract(two, meta(ops, "a boss instead")));
    const joined = run(ops, "solid.combine", { target: "Plate", tools: ["Bar"], operation: "join" }).feature!;
    const top = stepOf(ops, joined).topology!.faces.find((f) => Math.abs(f.center[2] - 14) < 1e-6)!;
    run(ops, RECT, { faces: [{ step: joined, role: top.role }], dir1: [0, 1, 0], count1: 2, spacing1: 15 });
    expect(volume(ops)).toBeCloseTo(72000 + 2 * base * 4, 2);
  });

  it("refuses what it can't copy by its name", () => {
    const ops = plate(), h = hole(ops);
    const top = stepOf(ops, ops.foldedSteps()[0]!.stepId).topology!.faces.find((f) => Math.abs(f.center[2] - 10) < 1e-6)!;
    const shell = run(ops, "solid.shell", { faces: [{ step: ops.foldedSteps()[0]!.stepId, role: top.role }], thickness: 2 }).feature!;
    const p = (features: string[], more: P = {}) => message(tried(ops, RECT, { features, dir1: [1, 0, 0], count1: 2, spacing1: 20, ...more }));
    expect(p([shell])).toContain("`Shell1` cannot be patterned yet");
    expect(p(["Nope"])).toContain("no feature `Nope`");
    expect(p([h], { bodies: ["Plate"] })).toContain("not both");
    expect(p([])).toContain("1 to 100 features");
    const x = box(ops, 100, 20, 10, [-50, -10, 0], { operation: "intersect" });
    expect(p([x])).toContain("is an intersect, which cannot be patterned yet");
    const wall = stepOf(ops, x).topology!.faces.find((f) => f.role.includes(h))!;
    const faces = run(ops, RECT, { faces: [{ step: x, role: wall.role }], dir1: [1, 0, 0], count1: 2, spacing1: 10 }).feature!;
    expect(p([faces])).toContain("is a pattern of faces, which cannot be copied again yet: pattern the same faces with the second layout");
  });

  // Value: protects=a pattern of features refuses a sketch, a pattern of bodies, more copies than one pattern may make, and
  // (amended) itself or a later feature, and leaves the design as it was; fails_when=a guard goes and a pattern comes to
  // build on itself, or one step makes more copies than the most there may be; why_new=the test above has the shell,
  // the intersect and the pattern of faces; seam=none; no_claim=none beyond protects.
  it("refuses what has no feature of its own, too many copies, and a feature that comes after it", () => {
    const ops = plate(), h = hole(ops);
    const sketch = run(ops, "sketch.create", { plane: "XY", name: "Outline" }).feature!;
    run(ops, "sketch.rectangle.two_point", { p0: [70, 0], p1: [80, 10] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [0, 50, 0], name: "Apart" });
    const whole = run(ops, RECT, { bodies: ["Apart"], dir1: [1, 0, 0], count1: 2, spacing1: 10 }).feature!;
    const pattern = row(ops, [h]).feature!;
    const later = cylinder(ops, 1, 10, [50, -20, 0], { operation: "cut" });
    const before = ops.getState().revision, had = volume(ops);
    const p = (features: string[], more: P = {}) => message(tried(ops, RECT, { features, dir1: [1, 0, 0], count1: 2, spacing1: 20, ...more }));
    expect(p([sketch])).toContain("is a sketch: pattern the feature made from it");
    expect(p([whole])).toContain("is a pattern of bodies: give the bodies and its copies in `bodies` instead");
    // Two features at 600 places are 1198 copies, of at most 1000 (MAX_SOLID_INSTANCES).
    expect(p([h, later], { count1: 600, spacing1: 0.1 })).toContain("the pattern would repeat 1198 features (its own copies of 2): at most 1000 in one pattern");
    for (const step of [pattern, later]) expect(message(ops.amend(pattern, { features: [h, step] }, meta(ops, "a later one too")))).toContain(`a feature before step ${pattern} that does not build on it`);
    expect(ops.getState().revision).toBe(before);
    expect(volume(ops)).toBe(had);
  });
});
