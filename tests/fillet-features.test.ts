// What solid.fillet does with the features its round runs over: a hole reaching below the round stays, open on it; one that
// lies wholly in the material the round takes goes with it; and where the kernel would leave a wrong shape (a boss dropped,
// a round through a cavity or through another round) the step fails, naming the edge. Volumes are integrated here over the
// section of the round, and agree with upstream's kernel (solidcraft at b01cd951) on the same parts.

import { getOC } from "replicad";
import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { EntityRef } from "../src/log/document.js";
import { box, expectClose, kernel, meta, must, onReplicad, solver } from "./support.js";

const BOX_V = 40 * 30 * 20;
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((x, i) => x - b[i]!));
const newOps = () => new PilotCadOps(kernel, solver);
const measured = (ops: PilotCadOps, body = "Box") => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, body = "Box") => measured(ops, body).volume_mm3!;
const lastStep = (ops: PilotCadOps) => ops.getState().steps.at(-1)!;
const topologyOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!;
const roles = (ops: PilotCadOps, step: string) => topologyOf(ops, step).faces.map((f) => f.role).sort();
/** Why the last step failed, step ids left out. */
const failure = (ops: PilotCadOps) => {
  const s = lastStep(ops);
  expect(s.status).toBe("failed");
  return s.error!.replace(/[0-9A-Z]{26}:/g, "");
};
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
const edge = (ops: PilotCadOps, step: string, a: string, b: string): { step: string; role: string } => {
  const e = topologyOf(ops, step).edges.find((x) => x.role === `${a}|${b}` || x.role === `${b}|${a}`);
  if (!e) throw new Error(`no edge ${a}|${b} among ${topologyOf(ops, step).edges.map((x) => x.role).join(", ")}`);
  return { step, role: e.role };
};
const fillet = (ops: PilotCadOps, edges: EntityRef[] | { all: string }, radius: number) => must(ops.solid.fillet({ edges, radius }, meta(ops, "round it")));
const hole = (ops: PilotCadOps, position: [number, number, number], diameter: number, depth: number) => must(ops.execute("solid.hole", { position, diameter, depth }, meta(ops, "a hole"))).feature!;

type Shape2D = { circle: [number, number, number] } | { rect: [number, number, number, number] };
/** Draws `shape` in the open sketch and finishes it. */
function outline(ops: PilotCadOps, shape: Shape2D): void {
  if ("circle" in shape) must(ops.sketch.circleCenter({ center: [shape.circle[0], shape.circle[1]], radius: shape.circle[2] }, meta(ops, "a circle")));
  else must(ops.sketch.rectangleTwoPoint({ p0: [shape.rect[0], shape.rect[1]], p1: [shape.rect[2], shape.rect[3]] }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
}
/** What `shape` (a circle's centre and radius, a rectangle's two corners) on XY sweeps up to `height`, cut from the box or
 *  joined to it; the step. */
function sweep(ops: PilotCadOps, operation: "cut" | "join", shape: Shape2D, height: number, targets = ["Box"]): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  outline(ops, shape);
  return must(ops.solid.extrude({ distance: height, operation, targets }, meta(ops, operation))).feature!;
}
/** The same from height `low` to `high`. */
function between(ops: PilotCadOps, operation: "cut" | "join", shape: Shape2D, low: number, high: number): string {
  must(ops.sketch.create({ plane: { origin: [0, 0, low], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
  outline(ops, shape);
  return must(ops.solid.extrude({ distance: high - low, operation, targets: ["Box"] }, meta(ops, operation))).feature!;
}
/** A pocket near the front top edge, 2 × 1 and 0.5 deep, which a round of 12 mm there takes whole. */
function shallowNotch(ops: PilotCadOps): void {
  must(ops.sketch.create({ plane: { origin: [0, 0, 19.5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [10, 1], p1: [12, 2] }, meta(ops, "a notch")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 1, operation: "cut", targets: ["Box"] }, meta(ops, "a notch")));
}
/** A ball joined to "Box" or cut out of it, turned about its upright axis. */
function ball(ops: PilotCadOps, operation: "cut" | "join", centre: [number, number, number], radius: number): void {
  must(ops.sketch.create({ plane: { origin: centre, x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch")));
  must(ops.sketch.arcThreePoint({ start: [0, -radius], through: [radius, 0], end: [0, radius] }, meta(ops, "half a circle")));
  must(ops.sketch.line({ points: [[0, radius], [0, -radius]] }, meta(ops, "its flat side")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.revolve({ axis: "y", angle: 360, operation, targets: ["Box"] }, meta(ops, "a ball")));
}
/** A pin of its own, "Pin", on a circle (its centre and radius) on XY; the step. */
function pinned(ops: PilotCadOps, circle: [number, number, number], height: number): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(ops.sketch.circleCenter({ center: [circle[0], circle[1]], radius: circle[2] }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: height, name: "Pin" }, meta(ops, "a pin"))).feature!;
}
/** A box 40 × 30 × 20 and its front top edge. */
function boxed() {
  const ops = newOps();
  const base = box(ops).extrude.feature!;
  return { ops, base, front: edge(ops, base, "top", "side:l1") };
}

/** A plate `width` × `depth` × 20 of its own, "Box"; the step. */
function plate(ops: PilotCadOps, width: number, depth: number): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [width, depth] }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "a plate"))).feature!;
}

/** What a round of radius `r` on a square edge of length `length` takes off. */
const taken = (r: number, length = 40) => (1 - Math.PI / 4) * r * r * length;
/** The height of the box's top at `y` once its front top edge (y = 0, z = 20) has a round of radius `r`. */
const roundTop = (y: number, r: number) => (y >= r ? 20 : 20 - r + Math.sqrt(r * r - (r - y) ** 2));
/** The volume of a hole of radius `r` centred at y = `at`, from z = `floor` up to the round of radius `round`. */
function holeUnderRound(at: number, r: number, floor: number, round: number): number {
  const n = 20000;
  let sum = 0;
  // By the angle over the circle, so its ends are smooth.
  for (let k = 0; k < n; k++) {
    const a = (Math.PI * (k + 0.5)) / n;
    sum += 2 * (r * Math.sin(a)) ** 2 * Math.max(0, roundTop(at - r * Math.cos(a), round) - floor);
  }
  return (sum * Math.PI) / n;
}

describe("a solid.fillet whose round runs over a hole", () => {
  it.each([
    ["blind, 8 mm deep", 8, 9],
    ["through, 20 mm deep", 20, 8],
  ])("keeps the hole, open on the round (%s)", (_, depth, faces) => {
    const { ops, base, front } = boxed();
    const bore = hole(ops, [20, 8, 20], 6, depth);
    const r = fillet(ops, [front], 12);
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12) - holeUnderRound(8, 3, 20 - depth, 12), 1e-6);
    expect(topologyOf(ops, r.feature!).faces).toHaveLength(faces);
    // Every face of the body before keeps its name, and the round is named after its edge: as with no hole in the way.
    const own = roles(ops, r.feature!);
    expect(own).toEqual([...roles(ops, bore), `${r.feature}:blend(${base}:side:l1|${base}:top)`].sort());
    expectClose(volume(cold(ops)), volume(ops));
    expect(roles(cold(ops), r.feature!)).toEqual(own);
  });

  it("keeps what reaches below the round of a hole that begins near the edge", () => {
    const { ops, front } = boxed();
    hole(ops, [20, 3, 20], 2, 6);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12) - holeUnderRound(3, 1, 14, 12), 1e-6);
  });

  it("takes a hole with it that lies wholly in the material the round removes", () => {
    const { ops, front } = boxed();
    const bore = hole(ops, [20, 3, 20], 2, 1);
    const r = fillet(ops, [front], 12);
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12));
    expect(roles(ops, r.feature!).filter((x) => x.includes(bore))).toEqual([]);
  });

  // A square pocket on its corner, its far one at y = 6, where the round leaves the box 18.392 mm high.
  it.each([["above", 18.42, false], ["0.01 mm below", 18.382, true], ["1 mm below", 17.392, true]])("keeps a pocket of which one corner reaches below the round: floor %s", (_, floor, kept) => {
    const { ops, front } = boxed();
    must(ops.sketch.create({ plane: { origin: [0, 0, floor], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.execute("sketch.polygon.inscribed", { center: [20, 6 - 2 * Math.SQRT2], radius: 2 * Math.SQRT2, sides: 4, angle: 0 }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pocket = must(ops.solid.extrude({ distance: 20 - floor, operation: "cut", targets: ["Box"] }, meta(ops, "a pocket"))).feature!;
    const r = fillet(ops, [front], 12);
    expect(r.evaluation.status).toBe("ok");
    // Its floor and the two walls that meet in that corner.
    expect(roles(ops, r.feature!).filter((x) => x.includes(pocket))).toHaveLength(kept ? 3 : 0);
    if (!kept) expectClose(volume(ops), BOX_V - taken(12));
  });

  // 0.16 mm across, its corner 0.01 mm deep below the round where that is steep: 2 µm from its skin.
  it("keeps the last 2 µm of a pocket's corner", () => {
    const { ops, front } = boxed();
    must(ops.sketch.create({ plane: { origin: [0, 0, 10.171], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.execute("sketch.polygon.inscribed", { center: [20, 0.12], radius: 0.08, sides: 4, angle: 0 }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pocket = must(ops.solid.extrude({ distance: 20 - 10.171, operation: "cut", targets: ["Box"] }, meta(ops, "a pocket"))).feature!;
    const r = fillet(ops, [front], 12);
    expect(r.evaluation.status).toBe("ok");
    expect(roles(ops, r.feature!).filter((x) => x.includes(pocket))).toHaveLength(3);
  });

  it("keeps each of several: a blind one, a through one, a stepped one", () => {
    const { ops, front } = boxed();
    hole(ops, [8, 8, 20], 4, 8);
    hole(ops, [20, 8, 20], 4, 20);
    hole(ops, [32, 8, 20], 6, 4);
    hole(ops, [32, 8, 16], 3, 16);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12) - holeUnderRound(8, 2, 12, 12) - holeUnderRound(8, 2, 0, 12) - holeUnderRound(8, 3, 16, 12) - Math.PI * 1.5 ** 2 * 16, 1e-6);
  });

  it("keeps a square pocket through the body", () => {
    const { ops, front } = boxed();
    sweep(ops, "cut", { rect: [15, 4, 25, 10] }, 20);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    let section = 0;
    for (let k = 0; k < 6000; k++) section += roundTop(4 + (k + 0.5) / 1000, 12) / 1000;
    expectClose(volume(ops), BOX_V - taken(12) - 10 * section, 1e-6);
  });

  // From the side to the pin's axis, where no point of the pin's face is the nearest one.
  it("keeps a hole in the side of a round pin, and refuses it on the seam of the pin's face", () => {
    const made = (hole: "before" | "after" | "on the seam") => {
      const ops = newOps();
      const pin = pinned(ops, [0, 0, 10], 40);
      const cut = () => {
        const plane = hole === "on the seam" ? { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } : { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };
        must(ops.sketch.create({ plane } as Parameters<typeof ops.sketch.create>[0], meta(ops, "a sketch through the pin's axis")));
        must(ops.sketch.circleCenter({ center: [0, 37], radius: 1 }, meta(ops, "a circle")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        must(ops.solid.extrude({ distance: 12, operation: "cut", targets: ["Pin"] }, meta(ops, "a hole in the pin's side")));
      };
      if (hole !== "after") cut();
      fillet(ops, [{ step: pin, role: topologyOf(ops, pin).edges.find((e) => e.role.includes("top"))!.role }], 7);
      if (hole === "after") cut();
      return ops;
    };
    const before = made("before");
    expect(lastStep(before).status).toBe("ok");
    expectClose(volume(before, "Pin"), volume(made("after"), "Pin"));
    // Its opening is no closed line inside the pin's face there (TODOS.md): refused, where OCCT would lose it.
    expect(failure(made("on the seam"))).toContain("a round of 7 mm does not fit at side:c1|top");
  });

  it("keeps holes under rounds on two edges, each beside its own", () => {
    const { ops, base, front } = boxed();
    hole(ops, [20, 7, 20], 4, 8);
    hole(ops, [20, 23, 20], 4, 20);
    expect(fillet(ops, [front, edge(ops, base, "top", "side:l3")], 10).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - 2 * taken(10) - holeUnderRound(7, 2, 12, 10) - holeUnderRound(7, 2, 0, 10), 1e-6);
  });

  it("follows an amended radius from clear of the hole to over it and back", () => {
    const { ops, front } = boxed();
    hole(ops, [20, 8, 20], 6, 8);
    const r = fillet(ops, [front], 4).feature!;
    const clear = BOX_V - Math.PI * 9 * 8 - taken(4);
    expectClose(volume(ops), clear);
    must(ops.amend(r, { radius: 12 }, meta(ops, "over the hole")));
    expectClose(volume(ops), BOX_V - taken(12) - holeUnderRound(8, 3, 12, 12), 1e-6);
    must(ops.amend(r, { radius: 4 }, meta(ops, "clear of it again")));
    expectClose(volume(ops), clear);
  });

  it("refuses to run into a hole from below that ends short of the round's face", () => {
    const { ops, front } = boxed();
    sweep(ops, "cut", { circle: [20, 5, 3] }, 17);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller");
  });

  it.each([["blind", 8], ["through", 20]])("refuses to fill a %s hole beside an inside edge, naming both", (_, depth) => {
    const { ops } = boxed();
    sweep(ops, "join", { rect: [0, 15, 40, 30] }, 35);
    hole(ops, [20, 11, 20], 4, depth);
    const inside = topologyOf(ops, lastStep(ops).stepId).edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 15, e.midpoint[2] - 20) < 1e-6)!;
    fillet(ops, [{ step: lastStep(ops).stepId, role: inside.role }], 8);
    expect(failure(ops)).toMatch(/a round of 8 mm does not fit at \S*side:l1\|\S*top: it runs over a hole or pocket \(bore\), which would be lost; make it smaller, or make the hole or pocket after the fillet/);
  });
});

describe("a solid.fillet whose round runs over a boss", () => {
  it("is refused, naming the edge and the boss, and is repaired by a smaller radius", () => {
    const { ops, front } = boxed();
    sweep(ops, "join", { circle: [20, 8, 3] }, 30);
    const r = fillet(ops, [front], 12);
    expect(r.evaluation.status).toBe("failed");
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top: it runs over a boss (side:c1), which would be lost; make it smaller, or make the boss after the fillet");
    must(ops.amend(r.feature!, { radius: 4 }, meta(ops, "clear of the boss")));
    expectClose(volume(ops), BOX_V + Math.PI * 9 * 10 - taken(4));
  });

  it.each([["short of its foot", 5], ["below its foot", 15], ["through the body", 30]])("names a boss with a hole down its middle, %s", (_, depth) => {
    const { ops, front } = boxed();
    sweep(ops, "join", { circle: [20, 8, 3] }, 30);
    hole(ops, [20, 8, 30], 2, depth);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("does not fit at side:l1|top: it runs over a boss (side:c1)");
  });

  it("is named where the round runs over a hole too, which alone it would keep", () => {
    const { ops, front } = boxed();
    hole(ops, [10, 5, 20], 4, 15);
    sweep(ops, "join", { circle: [28, 5, 1.5] }, 25);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("it runs over a boss (side:c1), which would be lost");
  });

  it("is refused where OCCT cuts too much away round a low one", () => {
    // Two overlapping posts half a millimetre high. OCCT leaves a face with a faulty outline here and takes about 35 mm³ too
    // much off, and calls it done; upstream's kernel keeps the post on the round (9,469.614 mm³).
    const ops = newOps();
    const base = box(ops, { p1: [40, 12] }).extrude.feature!;
    sweep(ops, "join", { circle: [23.5, 3.5, 1] }, 20.5);
    sweep(ops, "join", { circle: [22.5, 4.5, 2] }, 20.5);
    fillet(ops, [edge(ops, base, "top", "side:l1")], 4);
    expect(failure(ops)).toContain("a round of 4 mm does not fit at side:l1|top: it runs over a boss (side:c1)");
  });

  it("names the edge at fault among several", () => {
    const { ops, base, front } = boxed();
    sweep(ops, "join", { circle: [20, 8, 3] }, 30);
    fillet(ops, [edge(ops, base, "top", "side:l3"), front], 12);
    expect(failure(ops)).toContain("does not fit at side:l1|top: it runs over a boss");
  });

  it("names the edge at fault among more than a few", () => {
    const { ops, front } = boxed();
    let last = "";
    for (let x = 4; x <= 36; x += 4) last = hole(ops, [x, 20, 20], 2, 5);
    const rims = topologyOf(ops, last).edges.filter((e) => /bore\|.*top$/.test(e.role) && Math.abs(e.midpoint[2] - 20) < 1e-6).map((e) => ({ step: last, role: e.role }));
    expect(rims).toHaveLength(9);
    // From below to 0.1 mm under the box's top: the round of its front edge would break into it, no rim's does.
    sweep(ops, "cut", { circle: [20, 0.4, 0.2] }, 19.9);
    fillet(ops, [...rims.slice(0, 6), front, ...rims.slice(6)], 0.8);
    expect(failure(ops)).toContain("a round of 0.8 mm does not fit at side:l1|top");
  });

  // On a curved face, with a rounded foot: nothing at the foot itself tells the boss from a notch there.
  it("is refused at the end of a round pin, whose side the boss stands on, its foot rounded or not", () => {
    for (const foot of [0, 0.4]) {
      const ops = newOps();
      const pin = pinned(ops, [0, 0, 10], 40);
      must(ops.sketch.create({ plane: { origin: [5, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch across the pin")));
      must(ops.sketch.circleCenter({ center: [0, 37], radius: 2 }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const boss = must(ops.solid.extrude({ distance: 9, operation: "join", targets: ["Pin"] }, meta(ops, "a boss on the pin's side"))).feature!;
      if (foot) {
        const around = topologyOf(ops, boss).edges.filter((e) => e.role.includes(boss) && Math.abs(Math.hypot(e.midpoint[0], e.midpoint[1]) - 10) < 1e-6);
        expect(fillet(ops, around.map((e) => ({ step: boss, role: e.role })), foot).evaluation.status).toBe("ok");
      }
      const rim = topologyOf(ops, pin).edges.find((e) => e.role.includes("top"))!;
      fillet(ops, [{ step: pin, role: rim.role }], 7);
      expect(failure(ops)).toContain("a round of 7 mm does not fit at side:c1|top");
    }
  });

  // An inside edge's round puts material on: a low boss is buried in it, a high one would stick out of it.
  it.each([["buries a low one", 12, 1.5, 21, true], ["is refused where a high one stands out of the round", 10, 2, 30, false]] as const)("on an inside edge %s", (_, y, radius, height, ok) => {
    const { ops } = boxed();
    const wall = sweep(ops, "join", { rect: [0, 15, 40, 30] }, 35);
    const inside = topologyOf(ops, wall).edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 15, e.midpoint[2] - 20) < 1e-6)!;
    sweep(ops, "join", { circle: [20, y, radius] }, height);
    fillet(ops, [{ step: wall, role: inside.role }], 12);
    if (ok) expectClose(volume(ops), BOX_V + 40 * 15 * 15 + taken(12));
    else expect(failure(ops)).toContain("it runs over a boss (side:c1), which would be lost");
  });
});

describe("a solid.fillet of an inside edge beside a ball", () => {
  // The ball stands on the floor, half in it. Whether OCCT's cut finds what of it stands out of the round depends on where
  // the ball's own seam runs: turned about the y axis here, it finds nothing.
  it.each([["stands out of the round", 10, 10, false], ["is buried in it", 13.5, 10, true]] as const)("whose %s", (_, y, z, ok) => {
    const ops = newOps();
    box(ops, { p1: [40, 30], distance: 10 });
    const wall = sweep(ops, "join", { rect: [0, 15, 40, 30] }, 25);
    const inside = topologyOf(ops, wall).edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 15, e.midpoint[2] - 10) < 1e-6)!;
    const bare = volume(ops);
    must(ops.sketch.create({ plane: { origin: [20, y, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.arcThreePoint({ start: [0, -0.8], through: [0.8, 0], end: [0, 0.8] }, meta(ops, "half a circle")));
    must(ops.sketch.line({ points: [[0, 0.8], [0, -0.8]] }, meta(ops, "its flat side")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.revolve({ axis: "y", angle: 360, operation: "join", targets: ["Box"] }, meta(ops, "a ball")));
    expectClose(volume(ops), bare + (2 / 3) * Math.PI * 0.8 ** 3, 1e-9);
    fillet(ops, [{ step: wall, role: inside.role }], 6);
    if (ok) expectClose(volume(ops), bare + taken(6));
    else expect(failure(ops)).toContain("a round of 6 mm does not fit at");
  });
});

describe("a solid.fillet whose rounds run into each other", () => {
  it("is refused for all of them where each fits alone", () => {
    const { ops, base } = boxed();
    sweep(ops, "cut", { rect: [3, 3, 37, 27] }, 20);
    const inner = topologyOf(ops, lastStep(ops).stepId).edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 3, e.midpoint[2] - 20) < 1e-6)!;
    const step = lastStep(ops).stepId;
    const r = fillet(ops, [edge(ops, base, "top", "side:l1"), { step, role: inner.role }], 2);
    expect(failure(ops)).toContain("the rounds of 2 mm do not fit together: they run into each other; make them smaller or round fewer edges");
    must(ops.amend(r.feature!, { radius: 1 }, meta(ops, "a wall 3 mm thick has room for two of these")));
    expect(lastStep(ops).status).toBe("ok");
    expectClose(volume(ops), BOX_V - 34 * 24 * 20 - taken(1) - taken(1, 34));
  });

  it("is refused for {all} edges across a slot, and builds at a radius the slot has room for", () => {
    const { ops } = boxed();
    const slot = sweep(ops, "cut", { rect: [19, -1, 21, 5] }, 20);
    const r = fillet(ops, { all: slot }, 1.5);
    expect(failure(ops)).toMatch(/rounds of 1.5 mm do not fit/);
    must(ops.amend(r.feature!, { radius: 0.5 }, meta(ops, "half a millimetre")));
    expect(lastStep(ops).status).toBe("ok");
    expect(volume(ops)).toBeGreaterThan(BOX_V - 200 - taken(0.5, 700));
    expect(volume(ops)).toBeLessThan(BOX_V - 200);
  });
});

// The other side of the rule: faces a round rightly takes whole, and holes it only passes. These build as they did before.
describe("a solid.fillet that takes a whole face", () => {
  const rim = (ops: PilotCadOps, step: string, z: number) => ({ step, role: topologyOf(ops, step).edges.find((e) => /side:c1/.test(e.role) && /top/.test(e.role) && Math.abs(e.midpoint[2] - z) < 1e-6)!.role });

  it("rounds a pin into a dome by its own radius", () => {
    const { ops } = boxed();
    const pin = sweep(ops, "join", { circle: [20, 15, 2] }, 26);
    const r = fillet(ops, [rim(ops, pin, 26)], 2);
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V + Math.PI * 4 * 4 + (2 / 3) * Math.PI * 8);
    expect(roles(ops, r.feature!).some((x) => x === `${pin}:top`)).toBe(false);
  });

  it("rounds the floor of a hole into a half sphere", () => {
    const { ops } = boxed();
    const pocket = sweep(ops, "cut", { circle: [20, 15, 3] }, 10);
    expect(fillet(ops, [rim(ops, pocket, 10)], 3).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - Math.PI * 9 * 7 - (2 / 3) * Math.PI * 27);
  });

  it("rounds a corner's three edges over a hole", () => {
    const { ops, base, front } = boxed();
    hole(ops, [8, 8, 20], 4, 6);
    const r = fillet(ops, [front, edge(ops, base, "top", "side:l4"), edge(ops, base, "side:l1", "side:l4")], 10);
    expect(r.evaluation.status).toBe("ok");
    // Upstream's kernel on the same part.
    expectClose(volume(ops), 22167.1, 1e-6);
  });
});

// A notch or slot open at the body's side: no opening inside a face, as a hole has.
describe("a solid.fillet whose round runs over an open notch", () => {
  it.each([
    ["a corner notch at the end of the edge", [-1, -1, 0.8, 0.8], 1, 3],
    ["a corner notch wider than high", [-1, -1, 1.9, 0.6], 0.5, 5],
  ] as const)("takes %s with it that lies wholly in the material the round removes", (_, rect, height, radius) => {
    const { ops, base } = boxed();
    sweep(ops, "cut", { rect: [...rect] }, height);
    const r = fillet(ops, [edge(ops, base, "side:l1", "side:l4")], radius);
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(radius, 20));
    expect(topologyOf(ops, r.feature!).faces).toHaveLength(7);
  });

  // A slot across the box's left side, under its top face, 1 mm wide and 3 mm long.
  const slotted = (floor: number) => {
    const { ops, front } = boxed();
    sweep(ops, "cut", { rect: [-1, 2, 3, 3] }, 20);
    sweep(ops, "join", { rect: [0, 2, 3, 3] }, floor);
    return { ops, front };
  };

  it("takes a side slot with it that is shallower than the round", () => {
    const { ops, front } = slotted(19);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12));
  });

  it("takes a pocket with it that runs from a rounded corner onto the flat side", () => {
    // The corner's face ends 2 mm before the pocket does: the rest of the pocket lies in front of its cylinder run on.
    const { ops, base } = boxed();
    const corner = fillet(ops, [edge(ops, base, "side:l1", "side:l4")], 10).feature!;
    const plain = cold(ops);
    must(ops.sketch.create({ plane: { origin: [0, 0, 17.5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [8, -1], p1: [12, 0.4] }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1.5, operation: "cut", targets: ["Box"] }, meta(ops, "a pocket")));
    for (const o of [plain, ops]) {
      const top = topologyOf(o, corner).edges.find((e) => Math.hypot(e.midpoint[0] - 25, e.midpoint[1], e.midpoint[2] - 20) < 1e-6)!;
      expect(fillet(o, [{ step: corner, role: top.role }], 8).evaluation.status).toBe("ok");
    }
    expectClose(volume(ops), volume(plain));
  });

  it("is refused where part of the slot must stay, which OCCT would fill", () => {
    const { ops, front } = slotted(15);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
  });

  it("buries a rib at the end of an inside edge, and is refused where the rib stands out of the round", () => {
    for (const [y, top, ok] of [[19.2, 20.8, true], [17, 23, false]] as const) {
      const { ops } = boxed();
      const wall = sweep(ops, "join", { rect: [0, 20, 40, 30] }, 30);
      const inside = topologyOf(ops, wall).edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 20, e.midpoint[2] - 20) < 1e-6)!;
      sweep(ops, "join", { rect: [0, y, 0.8, 20] }, top);
      fillet(ops, [{ step: wall, role: inside.role }], 4);
      if (ok) expectClose(volume(ops), BOX_V + 40 * 10 * 10 + taken(4));
      else expect(failure(ops)).toContain("a round of 4 mm does not fit at side:l1|top");
    }
  });
});

describe("a solid.fillet beside a hole", () => {
  it.each([["1 mm clear", 16, 6], ["just touching the round's far side", 15, 6]])("leaves it as it is, %s", (_, y, diameter) => {
    const { ops, front } = boxed();
    hole(ops, [20, y, 20], diameter, 8);
    const r = fillet(ops, [front], 12);
    // OCCT gives up on a hole the round's line touches: that is no wrong shape either.
    if (r.evaluation.status === "ok") expectClose(volume(ops), BOX_V - taken(12) - Math.PI * (diameter / 2) ** 2 * 8);
    else expect([y, failure(ops)]).toEqual([15, expect.stringContaining("command not done")]);
  });

  // The corner lies on the line where the round ends: the polygon and that line meet at an angle there, and nowhere else.
  it.each([
    ["six-sided pocket", 6, 4, "cut", 4], ["four-sided pocket", 4, 5, "cut", 4], ["four-sided hole", 4, 5, "cut", 20], ["four-sided boss", 4, 5, "join", 4],
  ] as const)("keeps a %s whose corner touches the line the round ends at", (_, sides, radius, operation, height) => {
    const { ops, front } = boxed();
    const r = 4, points = Array.from({ length: sides }, (_, k): [number, number] => [20 + r * Math.sin((2 * Math.PI * k) / sides), radius + r - r * Math.cos((2 * Math.PI * k) / sides)]);
    must(ops.sketch.create({ plane: { origin: [0, 0, operation === "cut" ? 20 - height : 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points, closed: true }, meta(ops, "a polygon")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: height, operation, targets: ["Box"] }, meta(ops, operation)));
    const faces = topologyOf(ops, lastStep(ops).stepId).faces.length;
    expect(fillet(ops, [front], radius).evaluation.status).toBe("ok");
    const area = (sides / 2) * r ** 2 * Math.sin((2 * Math.PI) / sides);
    expectClose(volume(ops), BOX_V - taken(radius) + (operation === "cut" ? -1 : 1) * area * height);
    expect(topologyOf(ops, lastStep(ops).stepId).faces).toHaveLength(faces + 1);
  });

  it("leaves a hole along the edge whose wall the round just touches", () => {
    const { ops, front } = boxed();
    // The round's middle line runs at y = 6, z = 14; the hole, 1 mm in radius, lies 5 mm from it towards the edge.
    const off = 5 / Math.SQRT2;
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [6 - off, 14 + off], radius: 1 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a hole along the edge")));
    expect(fillet(ops, [front], 6).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(6) - Math.PI * 40);
  });

  // Large curves meet at a tiny angle long before they only touch: it is the overlap that counts, not the angle.
  it.each([["just touching it", 0, true], ["overlapping it by 0.01 µm", 1e-5, false], ["overlapping it by 0.04 mm", 0.04, false]])("tells a bore nearly as wide as the round, %s", (_, overlap, ok) => {
    const ops = newOps();
    const base = box(ops, { p1: [40, 250], distance: 250 }).extrude.feature!;
    const off = (10 + overlap) / Math.SQRT2;
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [100 - off, 150 + off], radius: 90 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a bore")));
    fillet(ops, [edge(ops, base, "top", "side:l1")], 100);
    if (ok) expectClose(volume(ops), 40 * 250 * 250 - taken(100) - Math.PI * 90 ** 2 * 40);
    else expect(failure(ops)).toContain("a round of 100 mm does not fit at side:l1|top");
  });

  // Two circles of nearly the same radius part so slowly that 0.2 mm from where they touch they are still 1e-6 mm apart.
  it.each([["just touching it", 0, true], ["overlapping it by 0.01 µm", 1e-5, false]])("tells a bore 0.002 mm smaller than the round, %s", (_, overlap, ok) => {
    const { ops, front } = boxed();
    const off = (0.002 + overlap) / Math.SQRT2;
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [6 - off, 14 + off], radius: 5.998 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a bore")));
    fillet(ops, [front], 6);
    if (ok) expectClose(volume(ops), BOX_V - taken(6) - Math.PI * 5.998 ** 2 * 40);
    else expect(failure(ops)).toContain("a round of 6 mm does not fit at side:l1|top");
  });

  // The same where the bore meets the round less than 1° from the round's end, so that one side of that place is short.
  it.each([["just touching it", 0, true], ["overlapping it by 0.04 mm", 0.04, false]])("tells a bore near the end of the round, %s", (_, overlap, ok) => {
    const ops = newOps();
    const base = box(ops, { p1: [40, 2500], distance: 2500 }).extrude.feature!;
    const off = 500 + overlap, up = Math.asin(7 / 500);
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [1000 - off * Math.cos(up), 1500 + off * Math.sin(up)], radius: 500 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a bore")));
    fillet(ops, [edge(ops, base, "top", "side:l1")], 1000);
    if (ok) expectClose(volume(ops), 40 * 2500 * 2500 - taken(1000) - Math.PI * 500 ** 2 * 40);
    else expect(failure(ops)).toContain("a round of 1000 mm does not fit at side:l1|top");
  });

  // Within 0.02 mm of the round's end only one side of the place can be measured at all.
  it.each([["just touching it", 0, true], ["overlapping it by 0.01 µm", 1e-5, false]])("tells a small bore at the very end of the round, %s", (_, overlap, ok) => {
    const { ops, front } = boxed();
    const off = 5.4 + overlap, up = 0.013;
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [6 - Math.sqrt(off ** 2 - up ** 2), 14 + up], radius: 0.6 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a bore")));
    fillet(ops, [front], 6);
    if (ok) expectClose(volume(ops), BOX_V - taken(6) - Math.PI * 0.6 ** 2 * 40);
    else expect(failure(ops)).toContain("a round of 6 mm does not fit at side:l1|top");
  });

  // The bore touches the round at both ends of the body, 1 mm wide there. Between them it stays clear, or runs through it.
  it.each([
    ["narrower in the middle", [1, 0.8, 1], true],
    ["wider in the middle", [1, 1.2, 1], false],
    ["wider in the middle by 0.00001 mm", [1, 1.00001, 1], false],
    ["wider at a place off the middle", [1, 0.8, 1, 1.2, 1], false],
    ["wider in one of 36 short stretches", Array.from({ length: 37 }, (_, k) => (k === 0 || k === 36 ? 1 : k === 11 ? 1.02 : 0.98)), false],
    ["narrower all along 36 short stretches", Array.from({ length: 37 }, (_, k) => (k === 0 || k === 36 ? 1 : 0.98)), true],
  ] as [string, number[], boolean][])("tells a lofted bore that touches the round at its ends, %s", (_, radii, ok) => {
    const { ops, front } = boxed();
    const off = (6 - 1) / Math.SQRT2;
    const sections = radii.map((radius, k) => {
      const sketch = must(ops.sketch.create({ plane: { origin: [(40 * k) / (radii.length - 1), 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch"))).feature!;
      must(ops.sketch.circleCenter({ center: [6 - off, 14 + off], radius }, meta(ops, "the bore here")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return { sketch };
    });
    must(ops.solid.loft({ sections, operation: "cut", targets: ["Box"] }, meta(ops, "a bore")));
    const bored = volume(ops);
    const made = fillet(ops, [front], 6);
    if (ok) {
      expect(made.evaluation.status).toBe("ok");
      expectClose(volume(ops), bored - taken(6));
    } else expect(failure(ops)).toContain("a round of 6 mm does not fit at side:l1|top");
  });

  it("rounds a body again that OCCT calls invalid for a round that only touches a hole", () => {
    const { ops, base, front } = boxed();
    const off = 5 / Math.SQRT2;
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [6 - off, 14 + off], radius: 1 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Box"] }, meta(ops, "a hole along the edge")));
    fillet(ops, [front], 6);
    expect(fillet(ops, [edge(ops, base, "top", "side:l3")], 6).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - 2 * taken(6) - Math.PI * 40);
  });

  it("rounds the rim of a hole over a smaller hole beside it", () => {
    const { ops } = boxed();
    const big = hole(ops, [20, 15, 20], 10, 20);
    hole(ops, [28, 15, 20], 2, 20);
    const at = topologyOf(ops, big).edges.find((e) => Math.abs(e.midpoint[2] - 20) < 1e-6 && Math.abs(Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 15) - 5) < 1e-6)!;
    expect(fillet(ops, [{ step: big, role: at.role }], 6).evaluation.status).toBe("ok");
    // The same part with the smaller hole made after the round.
    expectClose(volume(ops), 22061.2065, 1e-6);
  });

  it("runs over an earlier round and an earlier chamfer", () => {
    for (const [first, size, off] of [["fillet", 10, 1 - Math.PI / 4], ["chamfer", 3, 1 / 2]] as const) {
      const { ops, base, front } = boxed();
      const upright = edge(ops, base, "side:l1", "side:l4");
      if (first === "fillet") fillet(ops, [upright], size);
      else must(ops.solid.chamfer({ edges: [upright], distance: size }, meta(ops, "bevel")));
      expectClose(volume(ops), BOX_V - off * size ** 2 * 20);
      const plain = cold(ops);
      fillet(plain, [front], 8);
      hole(ops, [20, 5, 20], 4, 20);
      expect(fillet(ops, [front], 8).evaluation.status).toBe("ok");
      expectClose(volume(ops), volume(plain) - holeUnderRound(5, 2, 0, 8), 1e-6);
    }
  });

  it("rounds a whole tangent chain over a hole from one pick", () => {
    const { ops, base, front } = boxed();
    fillet(ops, [edge(ops, base, "side:l1", "side:l2"), edge(ops, base, "side:l2", "side:l3"), edge(ops, base, "side:l3", "side:l4"), edge(ops, base, "side:l1", "side:l4")], 8);
    const plain = cold(ops);
    fillet(plain, [front], 5);
    hole(ops, [20, 3.5, 20], 2, 10);
    expect(fillet(ops, [front], 5).evaluation.status).toBe("ok");
    expectClose(volume(ops), volume(plain) - holeUnderRound(3.5, 1, 10, 5), 1e-6);
  });
});

describe("a solid.fillet over a hole of a body changed before", () => {
  const expected = BOX_V - taken(12) - holeUnderRound(8, 3, 12, 12);

  it("keeps it when the body moved, and when the move is amended", () => {
    const { ops, front } = boxed();
    hole(ops, [20, 8, 20], 6, 8);
    const moved = must(ops.solid.move({ bodies: ["Box"], translate: [100, 5, 0], axis: [1, 0, 0], angle: 30 }, meta(ops, "a move"))).feature!;
    fillet(ops, [front], 12);
    expectClose(volume(ops), expected, 1e-6);
    must(ops.amend(moved, { translate: [0, 50, 0] }, meta(ops, "elsewhere")));
    expect(lastStep(ops).status).toBe("ok");
    expectClose(volume(ops), expected, 1e-6);
  });

  it("keeps it on a mirror image, and refuses the boss there", () => {
    for (const boss of [false, true]) {
      const { ops } = boxed();
      if (boss) sweep(ops, "join", { circle: [20, 8, 3] }, 30);
      else hole(ops, [20, 8, 20], 6, 8);
      const image = must(ops.solid.mirror({ bodies: ["Box"], plane: "YZ", name: "Image" }, meta(ops, "the other side"))).feature!;
      const front = topologyOf(ops, image).edges.find((e) => Math.hypot(e.midpoint[0] + 20, e.midpoint[1], e.midpoint[2] - 20) < 1e-6)!;
      fillet(ops, [{ step: image, role: front.role }], 12);
      if (boss) expect(failure(ops)).toContain("it runs over a boss");
      else expectClose(volume(ops, "Image"), expected, 1e-6);
    }
  });

  it("keeps a hole with a chamfered mouth", () => {
    const { ops, front } = boxed();
    const bore = hole(ops, [20, 8, 20], 6, 20);
    const mouth = topologyOf(ops, bore).edges.find((e) => /bore/.test(e.role) && Math.abs(e.midpoint[2] - 20) < 1e-6)!;
    must(ops.solid.chamfer({ edges: [{ step: bore, role: mouth.role }], distance: 0.5 }, meta(ops, "a lead-in")));
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    // The round stands 0.7 mm below the top over the hole's far side: a sliver of the bevel is left there.
    const bare = BOX_V - taken(12) - holeUnderRound(8, 3, 0, 12);
    expect(volume(ops)).toBeLessThan(bare + 1e-3);
    expect(volume(ops)).toBeGreaterThan(bare - 2);
  });

  // The ball in the corner is named after the corner nearest to its middle, and the rim of a hole can be nearer.
  it("names the ball in a rounded corner after that corner, with a hole in it too", () => {
    const named = (at: [number, number] | null) => {
      const { ops, base } = boxed();
      if (at) hole(ops, [...at, 20], 2, 20);
      const all = [["side:l1", "top"], ["side:l4", "top"], ["side:l1", "side:l4"]] as const;
      expect(fillet(ops, all.map(([a, b]) => edge(ops, base, a, b)), 10).evaluation.status).toBe("ok");
      return roles(ops, lastStep(ops).stepId).filter((r) => r.includes("blend")).map((r) => r.replace(/[0-9A-Z]{26}:/g, ""));
    };
    expect(named([5, 5])).toEqual(named(null));
  });

  it("keeps a hole with a cosmetic and with a modeled thread", () => {
    for (const modeled of [false, true]) {
      const { ops, front } = boxed();
      must(ops.solid.hole({ position: [20, 8, 20], thread: "M6", ...(modeled ? { modeled } : {}) }, meta(ops, "a tapped hole")));
      const before = volume(ops);
      const r = fillet(ops, [front], 12);
      expect([modeled, r.evaluation.status]).toEqual([modeled, "ok"]);
      // Gone: the round's material, less what the hole had already taken out of it.
      const drill = (BOX_V - before) / (Math.PI * 20);
      expectClose(volume(ops), before - taken(12) + (Math.PI * drill * 20 - holeUnderRound(8, Math.sqrt(drill), 0, 12)), modeled ? 2e-4 : 1e-6);
    }
  });

  it("keeps a pocket with an island on its floor", () => {
    const { ops, front } = boxed();
    // Joined from z = 5 up, the island makes OCCT list the pocket's floor before the box's top, so its foot is met first.
    for (const [operation, radius, from, distance] of [["cut", 4, 10, 10], ["join", 2, 5, 8]] as const) {
      must(ops.sketch.create({ plane: { origin: [0, 0, from], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
      must(ops.sketch.circleCenter({ center: [20, 8], radius }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance, operation, targets: ["Box"] }, meta(ops, operation)));
    }
    const before = volume(ops);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), before - taken(12) + (Math.PI * 4 ** 2 * 10 - holeUnderRound(8, 4, 10, 12)), 1e-6);
  });

  // A step that refers to the round finds it by name, so the name must not move to the patch on the island when a size
  // changes. In the middle of the pocket the two lie at the same X but for rounding; at 19.9 the patch comes first by it.
  it.each([[17.5, 20], [18, 20], [18.05, 20], [18.1, 20], [18.2, 20], [18.5, 20], [18, 19.9], [18, 20.1]])("names the round, not the patch on an island %d high at x = %d", (height, x) => {
    const { ops, front } = boxed();
    between(ops, "cut", { circle: [20, 6, 4] }, 16, 24);
    between(ops, "join", { circle: [x, 6, 1.5] }, 15, height);
    const round = fillet(ops, [front], 12);
    expect(round.evaluation.status).toBe("ok");
    const pieces = topologyOf(ops, round.feature!).faces.filter((f) => f.role.includes("blend(")).sort((a, b) => a.role.length - b.role.length);
    expect(pieces.map((f) => f.role.replace(/^.*\)/, "").replace(/[0-9A-Z]{26}:/g, ""))).toEqual(["", expect.stringMatching(/^@side:c1(\+top)?$/)]);
    // The patch is what the round leaves of the island's top, from y = 4.5 on and well above the middle of the round.
    expect(pieces[1]!.center[2]).toBeGreaterThan(pieces[0]!.center[2] + 1);
    expectClose(pieces[1]!.center[0], x, 1e-6);
  });

  // A step on the first island's patch must not go over to the other's when an island moves, or is lowered so far that the
  // round no longer reaches it.
  it("names the patches of two islands by their walls", () => {
    const patches = (x: number, height: number) => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [8, 2, 32, 10] }, 16, 24);
      const first = between(ops, "join", { circle: [x, 4.5, 1.2] }, 15, height);
      const second = between(ops, "join", { circle: [14.1, 8, 1.2] }, 15, 19.9);
      const round = fillet(ops, [front], 12);
      expect(round.evaluation.status).toBe("ok");
      const of = (step: string) => topologyOf(ops, round.feature!).faces.filter((f) => f.role.includes(")@") && f.role.includes(`:${step}:side:c1`)).map((f) => f.center[1]);
      expect(roles(ops, round.feature!).filter((r) => r.includes("#"))).toEqual([]);
      return [of(first), of(second)];
    };
    for (const x of [14, 14.2]) {
      const [first, second] = patches(x, 19.9);
      expect(first).toEqual([expect.closeTo(4.5, 0)]);
      expect(second).toEqual([expect.closeTo(8, 0)]);
    }
    expect(patches(14, 16.2)).toEqual([[], [expect.closeTo(8, 0)]]);
  });

  /** The faces that match `role`, step ids left out, each with its middle's place along the edge. */
  const named = (ops: PilotCadOps, step: string, role: RegExp) =>
    topologyOf(ops, step).faces.map((f) => [f.role.replace(/[0-9A-Z]{26}:/g, ""), Math.round(f.center[0])] as const).filter(([r]) => role.test(r));
  /** A closed outline at height `z` through `points`: a curve along them and a line back, or lines alone. */
  const drawn = (ops: PilotCadOps, z: number, points: [number, number][], curved: boolean) => {
    must(ops.sketch.create({ plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    if (curved) {
      must(ops.sketch.splineFitPoint({ points }, meta(ops, "its wavy side")));
      must(ops.sketch.line({ points: [points.at(-1)!, points[0]!] }, meta(ops, "its straight side")));
    } else must(ops.sketch.line({ points, closed: true }, meta(ops, "an outline")));
  };
  const extruded = (ops: PilotCadOps, operation: "cut" | "join", distance: number) => {
    must(ops.sketch.finish({}, meta(ops, "done")));
    return must(ops.solid.extrude({ distance, operation, targets: ["Box"] }, meta(ops, operation))).feature!;
  };

  // The pocket goes round three sides of a square, and the round cuts its floor in two. With a larger one the left piece
  // goes: a step on it must not go over to the right one, so neither has the floor's own name.
  it("names the pieces of a pocket's floor by their walls", () => {
    const pieces = (radius: number) => {
      const { ops, front } = boxed();
      drawn(ops, 18, [[10, 2], [30, 2], [30, 11], [26, 11], [26, 4], [14, 4], [14, 7], [10, 7]], false);
      extruded(ops, "cut", 2);
      const round = fillet(ops, [front], radius);
      expect(round.evaluation.status).toBe("ok");
      return named(ops, round.feature!, /^bottom/).filter(([, x]) => x !== 20); // the box's own is at 20
    };
    expect(pieces(12)).toEqual([["bottom@side:l6+side:l7+side:l8", 12], ["bottom@side:l2+side:l3+side:l4", 28]]);
    expect(pieces(15)).toEqual([["bottom", 28]]);
  });

  // The two arms of the island end at one face, the first pocket's floor round it, beside their own walls. With a round of
  // 11 mm only the right arm keeps a patch. The larger round leaves one on the left arm too, which must not take its name.
  it("keeps a step on an island's patch when another patch comes", () => {
    const { ops, front } = boxed();
    between(ops, "cut", { rect: [6, 1, 34, 10] }, 18, 24);
    must(ops.sketch.create({ plane: { origin: [0, 0, 13], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [7, 1.5], p1: [33, 9.5] }, meta(ops, "a trench")));
    must(ops.sketch.line({ points: [[10, 5], [14, 5], [14, 7], [26, 7], [26, 3], [30, 3], [30, 9], [10, 9]], closed: true }, meta(ops, "an island")));
    extruded(ops, "cut", 10);
    const round = fillet(ops, [front], 11).feature!;
    const [patch, ...others] = named(ops, round, /\)@/);
    expect([patch![1], others]).toEqual([28, []]);
    const lip = topologyOf(ops, round).edges.find((e) => e.role.includes("@") && dist(e.midpoint, [28, e.midpoint[1], 18]) < 1e-3)!;
    const small = fillet(ops, [{ step: round, role: lip.role }], 0.05);
    expect(small.evaluation.status).toBe("ok");
    must(ops.amend(round, { radius: 12 }, meta(ops, "a larger round")));
    expect(named(ops, round, /\)@/)).toEqual([[expect.any(String), 12], patch]);
    for (const x of [ops, cold(ops)]) {
      const at = topologyOf(x, small.feature!).faces.filter((f) => f.role.startsWith(`${small.feature}:`)).map((f) => Math.round(f.center[0]));
      expect(at).toEqual([28]);
    }
  });

  // Along a wavy wall the round leaves pieces that end at the same faces. Nothing but their order tells them apart, and the
  // next would take the place of the first when a larger round takes that.
  it.each(["floor", "island"] as const)("takes no reference to pieces along one curved wall: the pocket's %s", (what) => {
    const ops = newOps();
    const base = plate(ops, 60, 30);
    if (what === "floor") {
      drawn(ops, 18, [[8, 2], [13, 7], [20, 3], [29, 10.5], [38, 3], [46, 10.5], [53, 2]], true);
      extruded(ops, "cut", 2);
    } else {
      between(ops, "cut", { rect: [5, 2, 55, 11.5] }, 14, 24);
      drawn(ops, 13, [[10, 10], [18, 4.2], [29, 8.8], [41, 3], [50, 10]], true);
      extruded(ops, "join", 6);
    }
    const round = fillet(ops, [edge(ops, base, "top", "side:l1")], 12).feature!;
    const pieces = named(ops, round, what === "floor" ? /^bottom@/ : /\)@/).sort((a, b) => a[1] - b[1]);
    expect(pieces.map(([, x]) => x)).toEqual(what === "floor" ? [13, 29, 47] : [18, 41]);
    for (const [role] of pieces) expect(role).toMatch(/@face:\d+$/);
    const edges = topologyOf(ops, round).edges.filter((e) => /@face:\d+/.test(e.role));
    expect(edges.length).toBeGreaterThanOrEqual(pieces.length);
    for (const { role } of edges)
      for (const taken of [
        ops.solid.fillet({ edges: [{ step: round, role }], radius: 0.1 }, meta(ops, "a small one")),
        ops.solid.chamfer({ edges: [{ step: round, role }], distance: 0.1 }, meta(ops, "a small one")),
      ]) expect(taken.ok ? "" : taken.error.what).toContain("holds a number by position");
  });

  // The round goes on along the plate's rounded corners, and what it leaves there has a number for a name. On an island the
  // number stands before the wall's name.
  it("takes no reference to a numbered face, on an island either", () => {
    const ops = newOps();
    const base = plate(ops, 100, 30);
    const corners = topologyOf(ops, base).edges.filter((e) => Math.abs(e.midpoint[2] - 10) < 1e-6);
    fillet(ops, corners.map((e) => ({ step: base, role: e.role })), 14);
    between(ops, "cut", { rect: [45, 2, 55, 10] }, 16, 24);
    const island = between(ops, "join", { circle: [50, 4.5, 1.2] }, 15, 19.9);
    const back = topologyOf(ops, island).edges.find((e) => dist(e.midpoint, [50, 30, 20]) < 1e-6)!;
    const round = fillet(ops, [{ step: island, role: back.role }], 12);
    expect(round.evaluation.status).toBe("ok");
    const numbered = topologyOf(ops, round.feature!).edges.filter((e) => /(^|[:|])face:[0-9]+@/.test(e.role));
    expect(numbered.length).toBeGreaterThan(0);
    for (const { role } of numbered) {
      const taken = ops.solid.fillet({ edges: [{ step: round.feature!, role }], radius: 0.1 }, meta(ops, "a small one"));
      expect(taken.ok ? "" : taken.error.what).toContain("holds a number by position");
    }
  });

  // OCCT can lose a body at a helical wall, so a boolean on one is checked by its volume: a single face has none.
  it.each([["taken whole", [12, 3, 20], 2, 1], ["kept, near the edge", [12, 3, 20], 2, 6], ["kept", [12, 8, 20], 6, 8]] as const)("treats a plain hole the same with a modeled thread elsewhere on the body: %s", (_, position, diameter, depth) => {
    const { ops, front } = boxed();
    must(ops.solid.hole({ position: [30, 22, 20], thread: "M6", modeled: true, depth: 3 }, meta(ops, "a tapped hole")));
    const threaded = volume(ops);
    hole(ops, [...position], diameter, depth);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    const y = position[1], r = diameter / 2;
    // The first hole's floor, at z = 19, lies above the round.
    expectClose(volume(ops), threaded - taken(12) - (depth === 1 ? 0 : holeUnderRound(y, r, 20 - depth, 12)), 1e-6);
  });

  it("names the boss a round would lose with a modeled thread elsewhere on the body", () => {
    const { ops, front } = boxed();
    must(ops.solid.hole({ position: [30, 22, 20], thread: "M6", modeled: true, depth: 3 }, meta(ops, "a tapped hole")));
    sweep(ops, "join", { circle: [12, 8, 2] }, 25);
    fillet(ops, [front], 12);
    expect(failure(ops)).toMatch(/a round of 12 mm does not fit at \S*side:l1\|\S*top: it runs over a boss/);
  });
});

// What the round lost ends on a face at the end of the edge, not only on those beside it: which side of that face it is on
// tells a tab, whose material is lost, from a notch, whose emptiness is taken.
describe("a solid.fillet and what stands or ends at the end of its edge", () => {
  /** A block from height `z` to `to`, over the rectangle between two corners, joined to the box or cut from it. */
  const block = (ops: PilotCadOps, operation: "cut" | "join", p0: [number, number], p1: [number, number], z: number, to = 20) => {
    must(ops.sketch.create({ plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: to - z, operation, targets: ["Box"] }, meta(ops, operation)));
  };

  it.each([["under a 12 mm round", [2, 10, 5], 12], ["under a 4 mm round", [1, 3.5, 17], 4]] as const)("refuses to lose a tab on the end, flush with the top, %s", (_, [y0, y1, z], radius) => {
    const { ops, front } = boxed();
    block(ops, "join", [39, y0], [50, y1], z);
    fillet(ops, [front], radius);
    expect(failure(ops)).toContain(`a round of ${radius} mm does not fit at side:l1|top`);
  });

  it("refuses to lose a lug on the wall of a slot across the edge", () => {
    const { ops, front } = boxed();
    block(ops, "cut", [30, -1], [36, 15], 10);
    block(ops, "join", [29, 2], [31, 2.6], 18.8);
    fillet(ops, [front], 8);
    expect(failure(ops)).toContain("a round of 8 mm does not fit at");
  });

  // The lost faces of tab and cut hang together, some of them behind the end of the body, some past it.
  it.each([
    ["a groove along it", [1, 3.5, 17], [37, 1.5], [51, 2.5], 19.8, 4],
    ["a notch beside it", [2, 3, 5], [38, 3], [51, 4], 19, 12],
  ] as const)("refuses to lose a tab with %s that runs on into the body", (_, [y0, y1, z], p0, p1, floor, radius) => {
    const { ops, front } = boxed();
    block(ops, "join", [39, y0], [50, y1], z);
    block(ops, "cut", [...p0], [...p1], floor);
    fillet(ops, [front], radius);
    expect(failure(ops)).toContain(`a round of ${radius} mm does not fit at side:l1|top`);
  });

  it("refuses to lose a tab above a step whose edge is rounded with it", () => {
    const { ops, front } = boxed();
    block(ops, "join", [39, 0], [70, 30], 0, 10);
    block(ops, "join", [39, 1], [60, 3.5], 17);
    const lower = topologyOf(ops, lastStep(ops).stepId).edges.find((e) => Math.abs(e.midpoint[1]) < 1e-6 && Math.abs(e.midpoint[2] - 10) < 1e-6 && e.midpoint[0] > 41)!;
    fillet(ops, [front, { step: lastStep(ops).stepId, role: lower.role }], 4);
    expect(failure(ops)).toContain("a round of 4 mm does not fit at");
  });

  // The end leans out over the bottom, so that its tip reaches past the round's end. The sketch's y runs down there.
  it("takes a notch whole in the tip of a slanted end", () => {
    const made = (notched: boolean) => {
      const ops = newOps();
      must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch")));
      must(ops.sketch.line({ points: [[0, 0], [50, 0], [30, 20], [0, 20]], closed: true }, meta(ops, "a side")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const base = must(ops.solid.extrude({ distance: 30, name: "Box" }, meta(ops, "a slanted block"))).feature!;
      const top = topologyOf(ops, base).edges.find((e) => Math.abs(e.midpoint[2]) < 1e-6 && Math.abs(e.midpoint[0] - 25) < 1e-6 && Math.abs(e.midpoint[1]) < 1e-6)!;
      if (notched) block(ops, "cut", [48.5, -1], [51, 0.4], -1, 0);
      expect(fillet(ops, [{ step: base, role: top.role }], 4).evaluation.status).toBe("ok");
      return volume(ops);
    };
    expectClose(made(true), made(false));
  });

  // The tip past the round's end again, on the rounded edge's own level, with a cavity in it that nothing leads to.
  it("takes an enclosed cavity whole in the tip of a slanted end", () => {
    const made = (hollow: boolean) => {
      const ops = newOps();
      must(ops.sketch.create({ plane: { origin: [0, 30, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch")));
      must(ops.sketch.line({ points: [[0, 0], [40, 0], [60, 20], [0, 20]], closed: true }, meta(ops, "a side")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const base = must(ops.solid.extrude({ distance: 30, name: "Box" }, meta(ops, "a slanted block"))).feature!;
      const top = topologyOf(ops, base).edges.find((e) => Math.abs(e.midpoint[2] - 20) < 1e-6 && Math.abs(e.midpoint[1]) < 1e-6)!;
      const whole = volume(ops);
      if (hollow) block(ops, "cut", [57.4, 1], [58, 2], 18.4, 19.2);
      expectClose(volume(ops), whole - (hollow ? 0.6 * 1 * 0.8 : 0));
      expect(fillet(ops, [{ step: base, role: top.role }], 8).evaluation.status).toBe("ok");
      return volume(ops);
    };
    expectClose(made(true), made(false));
  });

  // The end leans out over the edge here, so that the tab on it lies straight over the round, which goes on inside the body.
  it("refuses to lose a tab on a slanted end that reaches over the round", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: { origin: [0, 30, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [60, 0], [40, 20], [0, 20]], closed: true }, meta(ops, "a side")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const base = must(ops.solid.extrude({ distance: 30, name: "Box" }, meta(ops, "a slanted block"))).feature!;
    const top = topologyOf(ops, base).edges.find((e) => Math.abs(e.midpoint[2] - 20) < 1e-6 && Math.abs(e.midpoint[1]) < 1e-6)!;
    block(ops, "join", [39, 1], [42, 3], 19);
    fillet(ops, [{ step: base, role: top.role }], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at");
  });

  // The tab reaches 0.0008 mm past the end of the box, less than the kernel's own idea of "on the skin of a solid".
  it("refuses to lose a tab that stands out of the end by less than a thousandth of a mm", () => {
    const { ops, front } = boxed();
    must(ops.sketch.create({ plane: { origin: [0, 0, 18], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [39, 2], p1: [40.0008, 3] }, meta(ops, "a thin tab")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, operation: "join", targets: ["Box"] }, meta(ops, "a tab")));
    expectClose(volume(ops), BOX_V + 0.0008 * 1 * 2, 1e-9);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
  });

  /** Half a ball on the end or the top of the box or, cut, a dimple in it: one face, whose edges both lie in the box's. */
  const halfBall = (operation: "join" | "cut", on: "end" | "top", origin: [number, number, number], r = 0.8) => {
    const { ops, front } = boxed();
    const out = operation === "join" ? 1 : -1;
    must(ops.sketch.create({ plane: { origin, x_dir: on === "end" ? [1, 0, 0] : [0, 0, 1], y_dir: on === "end" ? [0, 1, 0] : [1, 0, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.arcThreePoint({ start: [0, -r], through: [out * r, 0], end: [0, r] }, meta(ops, "half a circle")));
    must(ops.sketch.line({ points: [[0, r], [0, -r]] }, meta(ops, "its flat side")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.revolve({ axis: "y", angle: 180, direction: "symmetric", operation, targets: ["Box"] }, meta(ops, "half a ball")));
    expectClose(volume(ops), BOX_V + out * (2 / 3) * Math.PI * r ** 3, 1e-9);
    return { ops, front };
  };
  it("refuses to lose half a ball on the end", () => {
    const { ops, front } = halfBall("join", "end", [40, 2.5, 17.5]);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
  });
  it("takes a dimple whole in the end", () => {
    const { ops, front } = halfBall("cut", "end", [40, 1.2, 18.8]);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12));
  });
  // They reach 0.02 and 0.001 mm past the round, in one small spot off their middle, where OCCT's cut finds nothing to cut.
  // Within 0.002 mm of a solid's skin OCCT also counts a point outside as inside.
  it.each([0.99, 0.97044])("refuses to fill a dimple of radius %d that only just reaches past the round", (r) => {
    const { ops, front } = halfBall("cut", "top", [17.63, 7.08, 20], r);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
  });

  // The cut finds the hole and the slot but not the dimple, which left the solid open: no volume, and nothing to print.
  it("lands no open body where a dimple that only just reaches past the round hangs together with a hole", () => {
    const { ops, front } = halfBall("cut", "top", [17.63, 7.08, 20], 0.99);
    hole(ops, [28, 7, 20], 3, 8);
    between(ops, "cut", { rect: [17.63, 6.5, 28, 7.5] }, 19.9, 20);
    expect(measured(ops).closed).toBe(true);
    fillet(ops, [front], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
  });

  // Each part reaches into a notch, where OCCT's round leaves a rest of every face of it and cuts off all that stands out.
  describe("a boss that also reaches into a notch", () => {
    it.each<[string, Shape2D, [number, number], Shape2D, [number, number]]>([
      ["a pin in front of the round", { rect: [36, 0, 40, 5] }, [8, 16], { circle: [35, 0, 3] }, [13, 15]],
      ["a tab past the round's end", { rect: [36, 0, 40, 4] }, [15, 20], { rect: [38, 2, 45, 6] }, [16, 20]],
    ])("refuses to cut off %s", (_, notch, [low, high], boss, [foot, head]) => {
      const { ops, front } = boxed();
      between(ops, "cut", notch, low, high);
      between(ops, "join", boss, foot, head);
      fillet(ops, [front], 10);
      expect(failure(ops)).toContain("a round of 10 mm does not fit at side:l1|top");
    });
    // Between the heights `from` and `to`, how much lies in front of the round (10 mm) and behind the box's front.
    const over = (from: number, to: number) => {
      const step = (to - from) / 2000;
      return Array.from({ length: 2000 }, (_, i) => from + (i + 0.5) * step).reduce((sum, z) => sum + (10 - Math.sqrt(100 - (z - 10) ** 2)) * step, 0);
    };
    const ROUNDED_NOTCHED = BOX_V - taken(10) - (4 * 5 * 8 - 4 * over(10, 16));
    it("rounds one that does not stand out of the notch", () => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [36, 0, 40, 5] }, 8, 16);
      between(ops, "join", { rect: [36, 0, 38, 5] }, 11, 13);
      expect(fillet(ops, [front], 10).evaluation.status).toBe("ok");
      expectClose(volume(ops), ROUNDED_NOTCHED + 2 * (5 * 2 - over(11, 13)), 1e-7);
    });
    // The block here the round does run into, and leaves it standing whole.
    it("rounds up to a block that stands out in front", () => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [36, 0, 40, 5] }, 8, 16);
      between(ops, "join", { rect: [33, -3, 38, 3] }, 13, 15);
      expect(fillet(ops, [front], 10).evaluation.status).toBe("ok");
      expectClose(volume(ops), ROUNDED_NOTCHED + 2 * 6 * 2 + 3 * (3 * 2 + over(13, 15)), 1e-7);
    });
  });
  // The round that starts in the corner of the L ends at a wall whose own end edge is rounded too.
  it("rounds an edge that ends at a wall beside another rounded edge", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [40, 0], [40, 15], [20, 15], [20, 30], [0, 30]], closed: true }, meta(ops, "an L")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const base = must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "an L"))).feature!;
    const edges = [edge(ops, base, "side:l4", "top"), edge(ops, base, "side:l1", "top"), edge(ops, base, "side:l2", "side:l3")];
    expect(fillet(ops, edges, 1.15).evaluation.status).toBe("ok");
    expectClose(volume(ops), 18000 - taken(1.15, 15 + 40 + 20));
  });

  // Each boss stands on the wall of a notch the round takes whole, and only a short stretch of its outline is past the end.
  describe("a boss with a curved outline in a notch at the end", () => {
    it.each([0.0008, 0.02, 0.12])("refuses to lose a pin that stands out of the end by %d mm", (out) => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [34, 0.5, 41, 3.5] }, 17.5, 21);
      between(ops, "join", { circle: [39 + out, 3, 1] }, 18, 19.5);
      fillet(ops, [front], 12);
      expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
    });
    it("takes one that ends 0.01 mm short of the end", () => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [34, 0.5, 41, 3.5] }, 17.5, 21);
      between(ops, "join", { circle: [38.99, 3, 1] }, 18, 19.5);
      expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
      expectClose(volume(ops), BOX_V - taken(12));
    });
    it("refuses to lose one whose outline is a spline with a narrow nose", () => {
      const { ops, front } = boxed();
      between(ops, "cut", { rect: [33, 0.4, 41, 3.5] }, 17, 21);
      must(ops.sketch.create({ plane: { origin: [0, 0, 17.5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
      must(ops.sketch.splineFitPoint({ points: [[36.5, 4.5], [36.5, 3.2], [37, 2.5], [38, 2.3], [39, 2.3], [42, 1.7], [39, 1.1], [35.5, 1.1], [34.5, 4.5]] }, meta(ops, "a nose")));
      must(ops.sketch.line({ points: [[34.5, 4.5], [36.5, 4.5]] }, meta(ops, "its foot")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 1.5, operation: "join", targets: ["Box"] }, meta(ops, "a boss")));
      expect(measured(ops).bbox.max[0]).toBeGreaterThan(41.9);
      fillet(ops, [front], 12);
      expect(failure(ops)).toContain("a round of 12 mm does not fit at side:l1|top");
    });
  });

  // The picked edge runs on along the tab, so the tab is the round's to take: 3 wide and 3 high it lies wholly in what a
  // round of 12 mm removes, 3.52 square a corner of it does not.
  it.each([[3, 3, 12, "ok"], [1, 1, 4, "ok"], [3.52, 3.52, 12, "failed"], [3, 3, 4, "failed"], [3, 5, 12, "failed"]] as const)("a tab %d × %d that the rounded edge runs on along, with a round of %d mm: %s", (width, height, radius, status) => {
    const { ops } = boxed();
    const tab = between(ops, "join", { rect: [40, 0, 50, width] }, 20 - height, 20);
    const long = topologyOf(ops, tab).edges.find((e) => dist(e.midpoint, [25, 0, 20]) < 1e-6)!;
    fillet(ops, [{ step: tab, role: long.role }], radius);
    expect(lastStep(ops).status).toBe(status);
    if (status === "ok") expectClose(volume(ops), BOX_V - taken(radius));
    else expect(failure(ops)).toContain(`a round of ${radius} mm does not fit at`);
  });

  it("refuses to lose a second tab beside the one that the rounded edge runs on along", () => {
    const { ops } = boxed();
    between(ops, "join", { rect: [40, 0, 50, 1] }, 19, 20);
    const second = between(ops, "join", { rect: [39, 2, 45, 3] }, 18, 19);
    const long = topologyOf(ops, second).edges.find((e) => dist(e.midpoint, [25, 0, 20]) < 1e-6)!;
    fillet(ops, [{ step: second, role: long.role }], 12);
    expect(failure(ops)).toContain("a round of 12 mm does not fit at");
  });

  // The part of the lug outside the body is past the end of the arc its notch opens in, where that arc's face says nothing
  // about a point.
  describe("a lug out of a notch in a round side", () => {
    /** A disc of radius 40 cut off at y = -30, or where a second disc 50 further down does not cover it; its round rim. */
    const disc = (cutBy: "flat" | "disc") => {
      const ops = newOps();
      for (const [name, y] of [["Box", 0], ["Two", -50]] as const) {
        if (name === "Two" && cutBy === "flat") continue;
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        outline(ops, { circle: [0, y, 40] });
        must(ops.solid.extrude({ distance: 20, name }, meta(ops, "a disc")));
      }
      if (cutBy === "flat") sweep(ops, "cut", { rect: [-60, -60, 60, -30] }, 20);
      else must(ops.execute("solid.combine", { operation: "intersect", target: "Box", tools: ["Two"] }, meta(ops, "a lens")));
      return ops;
    };
    const roundRim = (ops: PilotCadOps, radius: number) => {
      const { stepId } = lastStep(ops);
      const rim = topologyOf(ops, stepId).edges.filter((e) => Math.abs(e.midpoint[2] - 20) < 1e-6 && Math.abs(Math.hypot(e.midpoint[0], e.midpoint[1]) - 40) < 1e-3);
      return fillet(ops, rim.map((e) => ({ step: stepId, role: e.role })), radius);
    };
    const cases = {
      flat: { notch: [27, -45, 31, -27], z: [17.5, 19.5], radius: 8, lug: (end: number) => [27.5, end, 29, -26.5], ends: [-31, -45, -52, -80] },
      disc: { notch: [30, -27.5, 40, -26], z: [19.4, 19.9], radius: 5, lug: (end: number) => [28.5, -27.2, end, -26.4], ends: [31.5, 60] },
    } as const;
    it.each(["flat", "disc"] as const)("takes the notch alone: cut off by a %s", (cutBy) => {
      const { notch, z, radius } = cases[cutBy];
      const plain = disc(cutBy), notched = disc(cutBy);
      between(notched, "cut", { rect: [...notch] }, z[0], z[1]);
      for (const ops of [plain, notched]) expect(roundRim(ops, radius).evaluation.status).toBe("ok");
      expectClose(volume(notched), volume(plain));
    });
    it.each((["flat", "disc"] as const).flatMap((cutBy) => cases[cutBy].ends.map((end) => [cutBy, end] as const)))("refuses to lose the lug: cut off by a %s, out to %d", (cutBy, end) => {
      const { notch, z, radius, lug } = cases[cutBy];
      const ops = disc(cutBy);
      between(ops, "cut", { rect: [...notch] }, z[0], z[1]);
      between(ops, "join", { rect: lug(end) as [number, number, number, number] }, z[0] + 0.1, z[1] - 0.1);
      roundRim(ops, radius);
      expect(failure(ops)).toContain(`a round of ${radius} mm does not fit at`);
    });
  });

  // A disc of radius 100 with a flat side that leans outward to the top: the round of its rim comes round to both sides of
  // the plane of that flat, so which side a tab on it lies on is told from the rim beside the tab.
  it("refuses to lose a tab on a leaning flat of a round rim", () => {
    const ops = newOps();
    const cutAway = (plane: Parameters<typeof ops.sketch.create>[0]["plane"], points: [number, number][], distance: number) => {
      must(ops.sketch.create({ plane }, meta(ops, "a sketch")));
      must(ops.sketch.line({ points, closed: true }, meta(ops, "an outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.solid.extrude({ distance, operation: "cut", targets: ["Box"] }, meta(ops, "cut it away"))).feature!;
    };
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 100 }, meta(ops, "a disc")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 100, name: "Box" }, meta(ops, "a disc")));
    cutAway("XY", [[-110, -110], [110, -110], [110, -38], [-110, -38]], 100);
    cutAway({ origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, [[10, 100], [-40, 200 / 3], [-40, 110], [10, 110]], 110);
    must(ops.sketch.create({ plane: { origin: [0, 0, 94], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [92, 2], p1: [96, 11] }, meta(ops, "a tab")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const tab = must(ops.solid.extrude({ distance: 6, operation: "join", targets: ["Box"] }, meta(ops, "a tab"))).feature!;
    const rim = topologyOf(ops, tab).edges.find((e) => Math.abs(e.midpoint[2] - 100) < 1e-6 && Math.abs(Math.hypot(e.midpoint[0], e.midpoint[1]) - 100) < 1e-6)!;
    fillet(ops, [{ step: tab, role: rim.role }], 30);
    expect(failure(ops)).toContain("a round of 30 mm does not fit at");
  });

  it("takes a cavity whole that nothing leads to", () => {
    const { ops, front } = boxed();
    block(ops, "cut", [14, 1.5], [15.5, 2.5], 16.5, 17.5);
    expectClose(volume(ops), BOX_V - 1.5);
    expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - taken(12));
  });

  it("takes a notch whole that ends at a wall past the edge's end", () => {
    const { ops, base } = boxed();
    // The wall stands out in front of the box, so the edge ends at it.
    sweep(ops, "join", { rect: [30, -5, 40, 30] }, 23);
    const walled = volume(ops);
    block(ops, "cut", [29, 0], [30, 0.5], 19);
    const top = topologyOf(ops, lastStep(ops).stepId).edges.find((e) => e.role.includes(`${base}:side:l1`) && Math.abs(e.midpoint[1]) < 1e-6 && Math.abs(e.midpoint[2] - 20) < 1e-6)!;
    expect(fillet(ops, [{ step: lastStep(ops).stepId, role: top.role }], 4).evaluation.status).toBe("ok");
    expectClose(volume(ops), walled - taken(4, 30));
  });
});

describe("a solid.fillet beside a boss wrapped round a corner of the body", () => {
  // Where the round's end meets the boss below its top, the kernel finds no line in which the two meet and makes one up.
  it.each([[2, 4, 15, 6], [5, 4, 15, 6], [3, 0, 17, 4]])("fails where the round (radius of the boss %d, from z = %d to %d) runs into it with %d mm", (r, from, to, radius) => {
    const { ops, front } = boxed();
    must(ops.sketch.create({ plane: { origin: [0, 0, from], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [40, 0], radius: r }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: to - from, operation: "join", targets: ["Box"] }, meta(ops, "a boss")));
    fillet(ops, [front], radius);
    expect(failure(ops)).toContain(`a round of ${radius} mm does not fit at side:l1|top`);
  });

  it.each([[13, 6], [14, 6], [17, 3]])("rounds the edge above a boss that ends at z = %d with %d mm", (to, radius) => {
    const { ops, front } = boxed();
    sweep(ops, "join", { circle: [40, 0, 2] }, to);
    const before = volume(ops);
    expect(fillet(ops, [front], radius).evaluation.status).toBe("ok");
    expectClose(volume(ops), before - taken(radius));
  });
});

describe("a solid.fillet over a feature that is hard to measure", () => {
  // The long walls are 980 mm long and 0.15 mm deep: whether the pocket is a cavity must not hang on which wall is asked.
  it.each([0, 1, 2, 3])("keeps a shallow pocket drawn from its corner %d", (first) => {
    const ops = newOps();
    const base = plate(ops, 1000, 30);
    const corners: [number, number][] = [[10, 11], [990, 11], [990, 11.8], [10, 11.8]];
    must(ops.sketch.create({ plane: { origin: [0, 0, 19.85], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [...corners.slice(first), ...corners.slice(0, first)], closed: true }, meta(ops, "the pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1, operation: "cut", targets: ["Box"] }, meta(ops, "a shallow pocket")));
    expect(fillet(ops, [edge(ops, base, "top", "side:l1")], 12).evaluation.status).toBe("ok");
    // The pocket under the round: its depth at y, along its 980 mm.
    const n = 2000;
    let pocket = 0;
    for (let k = 0; k < n; k++) pocket += (980 * 0.8 * (roundTop(11 + (0.8 * (k + 0.5)) / n, 12) - 19.85)) / n;
    expectClose(volume(ops), 1000 * 30 * 20 - taken(12, 1000) - pocket, 1e-9);
    expect(topologyOf(ops, lastStep(ops).stepId).faces).toHaveLength(12);
  });

  // Looking the faces and edges up again for each hole made 143,269 handles for 370 holes, more than can be freed at once,
  // and each time a body's faces are listed by replicad, their handles stay in the kernel's memory.
  it.each([
    ["beside a hole under the round", (k: number): [number, number, number] => [6 + 6 * (k % 8), 20 + 6 * Math.floor(k / 8), 1.5], 20],
    ["that the round takes whole", (k: number): [number, number, number] => [3 + 3 * (k % 18), 1 + 1.5 * Math.floor(k / 18), 0.5], 0.5],
    ["half of which the round takes whole", (k: number): [number, number, number] => [2 + Math.floor(k / 2) * 2, k % 2 ? 22 : 2, 0.5], 0.5],
  ] as const)("looks at a plate's edges and keeps handles in proportion to its holes %s, not to their square", onReplicad((_, at, depth) => {
    const counted = (holes: number): { looked: number; kept: number } => {
      const ops = newOps();
      const base = plate(ops, 60, 80);
      must(ops.sketch.create({ plane: { origin: [0, 0, 20 - depth], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a sketch")));
      for (let k = 0; k < holes; k++) {
        const [x, y, radius] = at(k);
        must(ops.sketch.circleCenter({ center: [x, y], radius }, meta(ops, "a hole")));
      }
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: depth, operation: "cut", targets: ["Box"] }, meta(ops, "the holes")));
      if (depth === 20) hole(ops, [30, 8, 20], 4, 20);
      const explorer = (getOC() as unknown as { TopExp_Explorer: { prototype: { Current(): { isDeleted(): boolean } } } }).TopExp_Explorer;
      const current = explorer.prototype.Current;
      const given: { isDeleted(): boolean }[] = [];
      const spy = vi.spyOn(explorer.prototype, "Current").mockImplementation(function (this: unknown) {
        const handle = current.call(this as never);
        given.push(handle);
        return handle;
      });
      try {
        expect(fillet(ops, [edge(ops, base, "top", "side:l1")], 12).evaluation.status).toBe("ok");
      } finally {
        spy.mockRestore();
      }
      return { looked: given.length, kept: given.filter((h) => !h.isDeleted()).length };
    };
    // As many holes more cost the same on a small plate as on a larger one.
    const [few, some, many] = [counted(16), counted(34), counted(52)];
    expect(many.looked - some.looked).toBeLessThan(1.05 * (some.looked - few.looked));
    expect(many.kept - some.kept).toBeLessThan(1.05 * (some.kept - few.kept) + 1);
  }));
});

// A handle OCCT gives out keeps its whole shape in the kernel's memory, which only grows, until it is released.
describe("the kernel's memory after a solid.fillet", () => {
  it.each([["runs over a hole", "cut", "ok"], ["is refused for a boss", "join", "failed"]] as const)("holds no builder's result when the round %s", onReplicad((_, operation, status) => {
    const { ops, front } = boxed();
    sweep(ops, operation, { circle: [20, 8, 3] }, operation === "cut" ? 20 : 25);
    const o = getOC() as unknown as Record<string, { prototype: { Shape(): { isDeleted(): boolean } } }>;
    const made: { isDeleted(): boolean }[] = [];
    const spies = ["BRepFilletAPI_MakeFillet", "BRepAlgoAPI_Cut", "BRepAlgoAPI_Fuse", "BRepAlgoAPI_Common"].map((name) => {
      const original = o[name]!.prototype.Shape;
      return vi.spyOn(o[name]!.prototype, "Shape").mockImplementation(function (this: unknown) {
        const shape = original.call(this as never);
        made.push(shape);
        return shape;
      });
    });
    try {
      expect(fillet(ops, [front], 12).evaluation.status).toBe(status);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(made.length).toBeGreaterThan(1);
    expect(made.filter((s) => !s.isDeleted())).toEqual([]);
  }));

  // What finds the nearest point of a free-form face takes 17 MB: let go of only by the garbage collector, a few hundred of
  // them filled the kernel's 4 GB within one fillet.
  it("holds nothing it searched a face with", onReplicad(() => {
    const { ops, front } = boxed();
    shallowNotch(ops);
    const search = (getOC() as unknown as { GeomAPI_ProjectPointOnSurf: { prototype: { LowerDistanceParameters(u: number, v: number): unknown } } }).GeomAPI_ProjectPointOnSurf;
    const original = search.prototype.LowerDistanceParameters;
    const used: { isDeleted(): boolean }[] = [];
    const spy = vi.spyOn(search.prototype, "LowerDistanceParameters").mockImplementation(function (this: unknown, u, v) {
      used.push(this as { isDeleted(): boolean });
      return original.call(this as never, u, v);
    });
    try {
      expect(fillet(ops, [front], 12).evaluation.status).toBe("ok");
    } finally {
      spy.mockRestore();
    }
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((s) => !s.isDeleted())).toEqual([]);
  }));
});

describe("a solid.fillet of a rim beside a ball in the wall", () => {
  // The kernel places the edge where the ball meets a free-form wall up to 0.002 mm off it, which is nothing that stands out.
  it.each([["join", "waist"], ["cut", "waist"], ["join", "pin"], ["cut", "pin"]] as const)("%s, on a %s", (operation, body) => {
    const ops = newOps();
    must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a sketch")));
    if (body === "waist") must(ops.execute("sketch.spline.fit_point", { points: [[20, 0], [17, 20], [20, 40]] }, meta(ops, "its side")));
    else must(ops.sketch.line({ points: [[20, 0], [20, 40]] }, meta(ops, "its side")));
    must(ops.sketch.line({ points: [[20, 40], [0, 40], [0, 0], [20, 0]] }, meta(ops, "its ends")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.revolve({ axis: "y", angle: 360, name: "Box" }, meta(ops, "a body")));
    ball(ops, operation, [19, 0, 35], 2);
    const { stepId } = lastStep(ops);
    const rim = topologyOf(ops, stepId).edges.filter((e) => Math.abs(e.midpoint[2] - 40) < 1e-6);
    expect(fillet(ops, rim.map((e) => ({ step: stepId, role: e.role })), 3).evaluation.status).toBe("ok");
    expect(roles(ops, lastStep(ops).stepId).some((r) => r.includes(`:${stepId}:side:`))).toBe(true);
  });
});

describe("how often a solid.fillet asks the kernel for a distance", () => {
  // The kernel hands back the edge where a ball meets the pin, or the round, as a spline of up to 200 spans. Looked at in
  // each of them, three balls took 24 s, and eight nearly two minutes.
  it("stays in proportion to the balls that the round cuts into", onReplicad(() => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    outline(ops, { circle: [0, 0, 20] });
    must(ops.solid.extrude({ distance: 20, name: "Box" }, meta(ops, "a pin")));
    for (const x of [18, -18]) {
      ball(ops, "join", [x, 0, 13.5], 2.5);
    }
    const { stepId } = lastStep(ops);
    const rim = topologyOf(ops, stepId).edges.filter((e) => Math.abs(e.midpoint[2] - 20) < 1e-6);
    const search = (getOC() as unknown as { BRepExtrema_DistShapeShape: { prototype: { IsDone(): boolean } } }).BRepExtrema_DistShapeShape;
    const spy = vi.spyOn(search.prototype, "IsDone");
    try {
      expect(fillet(ops, rim.map((e) => ({ step: stepId, role: e.role })), 6).evaluation.status).toBe("ok");
      expect(spy.mock.calls.length).toBeLessThan(2000);
    } finally {
      spy.mockRestore();
    }
  }));
});

describe("a solid.fillet the kernel cannot measure", () => {
  // OCCT's round runs through the bore's rounded floor here, which only a distance between the two tells.
  it("fails when the kernel finds no distance, rather than take it for clear", onReplicad(() => {
    const { ops, front } = boxed();
    const bore = sweep(ops, "cut", { circle: [20, 6, 3] }, 18);
    const floor = topologyOf(ops, bore).edges.find((e) => Math.abs(e.midpoint[2] - 18) < 1e-6)!;
    expect(fillet(ops, [{ step: bore, role: floor.role }], 3).evaluation.status).toBe("ok");
    // Distances fail from the moment the round is built: the ones that find the picked edge come before.
    const o = getOC() as unknown as { BRepFilletAPI_MakeFillet: { prototype: { Shape(): unknown } }; BRepExtrema_DistShapeShape: { prototype: { IsDone(): boolean } } };
    const { Shape: shapeOf } = o.BRepFilletAPI_MakeFillet.prototype, { IsDone: isDone } = o.BRepExtrema_DistShapeShape.prototype;
    let built = false;
    const spies = [
      vi.spyOn(o.BRepFilletAPI_MakeFillet.prototype, "Shape").mockImplementation(function (this: unknown) {
        built = true;
        return shapeOf.call(this);
      }),
      vi.spyOn(o.BRepExtrema_DistShapeShape.prototype, "IsDone").mockImplementation(function (this: unknown) {
        return !built && isDone.call(this);
      }),
    ];
    try {
      fillet(ops, [front], 12);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(failure(ops)).toContain("the kernel could not tell how far two parts of the rounded body are apart");
  }));
});

describe("a design saved with a solid.fillet that is refused now", () => {
  it("opens with the error on that step, and its other steps as after any fillet that fails", () => {
    const { ops, base, front } = boxed();
    sweep(ops, "join", { circle: [20, 8, 3] }, 30);
    const r = fillet(ops, [front], 4).feature!;
    // One step on another edge of the box, one on an edge the round made.
    const beside = fillet(ops, [edge(ops, base, "bottom", "side:l3")], 2).feature!;
    const end = topologyOf(ops, r).edges.find((e) => e.role.includes("blend(") && e.role.includes("side:l4"))!;
    const onRound = must(ops.solid.chamfer({ edges: [{ step: r, role: end.role }], distance: 0.2 }, meta(ops, "break the round's end"))).feature!;
    const status = (of: PilotCadOps) => [r, beside, onRound].map((id) => of.getState().steps.find((s) => s.stepId === id)!.status);
    expect(status(ops)).toEqual(["ok", "ok", "ok"]);
    const built = volume(ops);

    // What an earlier version saved with the boss lost: the log holds the parameters, not the shape.
    must(ops.amend(r, { radius: 12 }, meta(ops, "over the boss")));
    const opened = cold(ops);
    expect(opened.getState().steps.find((s) => s.stepId === r)!.error).toContain("it runs over a boss");
    const after = status(opened);
    must(ops.amend(r, { radius: 50 }, meta(ops, "larger than the box")));
    expect(after).toEqual(status(ops));
    expect(after).toEqual(["failed", "ok", "skipped"]);

    must(opened.amend(r, { radius: 4 }, meta(opened, "clear of the boss")));
    expect(status(opened)).toEqual(["ok", "ok", "ok"]);
    expectClose(volume(opened), built);
  });
});
