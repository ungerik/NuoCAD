// Which edges solid.chamfer and solid.fillet take, by one rule for both: every piece a later step left of a named edge and
// no other edge, on the body the edges are named on, a solid. Along an edge of length L between square faces a bevel of
// size s takes s²·L/2 off, a round of radius s (1 − π/4)·s²·L.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import type { EntityRef } from "../src/log/document.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const newOps = () => new PilotCadOps(kernel, solver);
const volume = (ops: PilotCadOps, body = "Box") => must(ops.inspect.measure({ body })).bodies[0]!.measures.volume_mm3!;
const step = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
const edge = (ops: PilotCadOps, id: string, a: string, b: string): { step: string; role: string } => {
  const e = step(ops, id).topology!.edges.find((x) => x.role === `${a}|${b}` || x.role === `${b}|${a}`);
  if (!e) throw new Error(`no edge ${a}|${b}`);
  return { step: id, role: e.role };
};

/** A rectangle from `p0` to `p1` on XY, extruded `distance` as a cut of `targets` or a join to them. */
function extrude(ops: PilotCadOps, operation: "cut" | "join", p0: [number, number], p1: [number, number], distance: number, targets = ["Box"]): void {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance, operation, targets }, meta(ops, operation)));
}

type Edges = EntityRef[] | { all: string };
const blends = {
  chamfer: { run: (ops: PilotCadOps, edges: Edges, size: number): Result<OpResult> => ops.solid.chamfer({ edges, distance: size }, meta(ops, "bevel")), section: 1 / 2 },
  fillet: { run: (ops: PilotCadOps, edges: Edges, size: number): Result<OpResult> => ops.solid.fillet({ edges, radius: size }, meta(ops, "round")), section: 1 - Math.PI / 4 },
};

describe.each(["chamfer", "fillet"] as const)("the edges of a solid.%s", (command) => {
  const { run, section } = blends[command];

  it("are on the body an amend names, when one step changed both bodies", () => {
    const ops = newOps();
    const first = box(ops).extrude.feature!;
    const second = box(ops, { p0: [50, 0], p1: [80, 30], name: "Other" }).extrude.feature!;
    extrude(ops, "cut", [30, 10], [60, 20], 5, ["Box", "Other"]);
    const blend = must(run(ops, { all: first }, 1)).feature!;
    must(ops.amend(blend, { edges: { all: second } }, meta(ops, "the other box")));
    expectClose(volume(ops), 24000 - 500);
    // 30 × 30 × 20 less the 10 × 10 × 5 notch, less its bevels: far from the first box's shape.
    expect(volume(ops, "Other")).toBeLessThan(17500);
    expectClose(volume(ops, "Other"), volume(cold(ops), "Other"));
  });

  it.each([
    ["10 µm of the old edge", 39.99],
    ["2 µm of the old edge", 39.998],
    ["5 mm of the old edge", 35],
  ])("are every piece a slot left, also one that holds %s", (_, to) => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const e = edge(ops, base, "top", "side:l1");
    extrude(ops, "join", [40, 0], [100, 30], 20);
    extrude(ops, "cut", [25, 0], [to, 5], 20);
    const before = volume(ops);
    expect(must(run(ops, [e], 1)).evaluation.status).toBe("ok");
    expectClose(volume(ops), before - section * (25 + 100 - to));
  });

  it("leave out the edges that meet where the named edge's middle was", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    must(ops.solid.chamfer({ edges: [edge(ops, base, "side:l1", "side:l4")], distance: 20 }, meta(ops, "half the front goes")));
    const faces = step(ops, ops.getState().steps.at(-1)!.stepId).topology!.faces.length;
    const blend = must(run(ops, [edge(ops, base, "top", "side:l1")], 1));
    expect(blend.evaluation.status).toBe("ok");
    expect(step(ops, blend.feature!).topology!.faces).toHaveLength(faces + 1);
  });

  it("are refused by name when one of them runs smoothly between its faces", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const round = must(ops.solid.fillet({ edges: [edge(ops, base, "side:l1", "side:l2")], radius: 5 }, meta(ops, "a round corner"))).feature!;
    const smooth = edge(ops, round, "side:l1", `${round}:blend(${edge(ops, base, "side:l1", "side:l2").role})`);
    const before = volume(ops);
    for (const other of [edge(ops, base, "top", "side:l3"), edge(ops, round, "top", "side:l3")]) {
      const r = must(run(ops, [smooth, other], 1));
      expect(r.evaluation.status).toBe("failed");
      expect(JSON.stringify(r.evaluation)).toContain(`${smooth.role} takes no ${command}`);
      expectClose(volume(ops), before);
      must(ops.undo(meta(ops, "without it")));
    }
  });

  it("are named by several steps of one body", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const upright = must(ops.solid.chamfer({ edges: [edge(ops, base, "side:l1", "side:l4")], distance: 5 }, meta(ops, "a corner off"))).feature!;
    const before = volume(ops);
    expect(must(run(ops, [edge(ops, base, "bottom", "side:l3"), edge(ops, upright, "side:l2", "side:l3")], 1)).evaluation.status).toBe("ok");
    expect(volume(ops)).toBeLessThan(before - section * (40 + 20 - 2));
  });

  it("follow a rebind of one of them to another step of the body", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const top = edge(ops, base, "top", "side:l1");
    const bevel = must(ops.solid.chamfer({ edges: [top], distance: 4 }, meta(ops, "a bevel"))).feature!;
    const blend = must(run(ops, [edge(ops, bevel, "top", `${bevel}:blend(${top.role})`), edge(ops, base, "bottom", "side:l3")], 1)).feature!;
    must(ops.amend(bevel, { edges: [edge(ops, base, "top", "side:l3")] }, meta(ops, "at the back")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === blend)!;
    must(ops.resolve(conflict.conflictKey, { rebind: top }, meta(ops, "the front edge, sharp again")));
    expect(step(ops, blend).status).toBe("ok");
    expectClose(volume(ops), 24000 - (4 * 4 * 40) / 2 - 2 * section * 40);
    expectClose(volume(cold(ops)), volume(ops));
  });

  it("are a solid's, whether named directly, by a rebind or by a log", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [120, 20] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const tube = must(ops.surface.extrude({ distance: 10, name: "Tube" }, meta(ops, "an open tube"))).feature!;
    const base = box(ops).extrude.feature!;
    const blend = must(run(ops, [edge(ops, base, "top", "side:l1")], 1)).feature!;
    must(ops.retract(base, meta(ops, "no box")));
    const upright = edge(ops, tube, "side:l1", "side:l2");
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === blend)!;
    expect(refused(run(ops, [upright], 1), "BadParams").what).toContain("Tube is a surface body");
    expect(refused(ops.resolve(conflict.conflictKey, { rebind: upright }, meta(ops, "the tube's")), "BadParams").what).toContain("the body is a surface body");
    expect(ops.getState().conflicts).toHaveLength(1);
    // A log written by hand, or by a version that let the rebind through, does not build it either.
    const entries = ops.entries().map((r) => r.entry);
    const last = entries.at(-1)!;
    const loaded = PilotCadOps.fromEntries(kernel, solver, [...entries, { ...last, kind: "resolution", conflictKey: conflict.conflictKey, choice: { rebind: upright }, intent: "by hand", operationId: "by-hand" } as never]);
    expect(step(loaded, blend).status).toBe("failed");
    expect(JSON.stringify(step(loaded, blend))).toContain("not a solid");
  });
});

describe.each(["chamfer", "fillet"] as const)("a rebind of a solid.%s", (command) => {
  it("reads the body where the step stands, though a later step opens it", () => {
    const { run, section } = blends[command];
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const top = edge(ops, base, "top", "side:l1");
    const bevel = must(ops.solid.chamfer({ edges: [top], distance: 4 }, meta(ops, "a bevel"))).feature!;
    const blend = must(run(ops, [edge(ops, bevel, "top", `${bevel}:blend(${top.role})`)], 1)).feature!;
    must(ops.amend(bevel, { edges: [edge(ops, base, "bottom", "side:l1")] }, meta(ops, "below")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === blend)!;
    must(ops.surface.unstitch({ body: "Box", faces: [{ step: base, role: "side:l3" }], name: "Piece" }, meta(ops, "a wall off")));
    must(ops.resolve(conflict.conflictKey, { rebind: top }, meta(ops, "the sharp edge")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().conflicts).toHaveLength(1);
    must(ops.redo(meta(ops, "again")));
    must(ops.retract(ops.getState().steps.at(-1)!.stepId, meta(ops, "the wall back on")));
    expectClose(volume(ops), 24000 - (4 * 4 * 40) / 2 - section * 40);
  });
});

describe.each(["chamfer", "fillet"] as const)("the edges of a solid.%s on a body that moved", (command) => {
  const { run, section } = blends[command];
  const bounds = (ops: PilotCadOps, body = "Box") => {
    const { min, max } = must(ops.inspect.measure({ body })).bodies[0]!.measures.bbox;
    return [...min, ...max];
  };
  const expectBounds = (ops: PilotCadOps, expected: number[], body = "Box") => bounds(ops, body).forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 6));
  const move = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.solid.move({ bodies: ["Box"], ...params }, meta(ops, "a move"))).feature!;

  it("are found where the body stands, named by the step before the move, and follow an amended move", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const top = edge(ops, base, "top", "side:l1");
    const moved = move(ops, { translate: [100, 0, 0], axis: [1, 0, 0], angle: 90 });
    const blend = must(run(ops, [top], 2));
    expect(blend.evaluation.status).toBe("ok");
    expectClose(volume(ops), 24000 - section * 4 * 40);
    expectBounds(ops, [100, -20, 0, 140, 0, 30]);
    // The upper front edge (y = 0, z = 20) stands at y = -20, z = 0 after the quarter turn: that corner is the one gone.
    const centre = () => must(ops.inspect.measure({ body: "Box" })).bodies[0]!.measures.center_of_mass!;
    expect(centre()[1]).toBeGreaterThan(-10);
    expect(centre()[2]).toBeGreaterThan(15);
    must(ops.amend(moved, { translate: [0, 50, 0] }, meta(ops, "elsewhere")));
    expect(step(ops, blend.feature!).status).toBe("ok");
    expectClose(volume(ops), 24000 - section * 4 * 40);
    expectBounds(ops, [0, 30, 0, 40, 50, 30]);
    expectBounds(cold(ops), bounds(ops));
  });

  it("are all the body's at its new place, again after an amended move", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const moved = move(ops, { translate: [100, 0, 0] });
    must(run(ops, { all: base }, 1));
    const blended = volume(ops);
    expectBounds(ops, [100, 0, 0, 140, 30, 20]);
    must(ops.amend(moved, { translate: [0, 0, 7] }, meta(ops, "up instead")));
    expectBounds(ops, [0, 0, 7, 40, 30, 27]);
    expectClose(volume(ops), blended);
    expectBounds(cold(ops), bounds(ops));
  });

  it("are found on an image, named by the mirror, and stay off the body it was made from", () => {
    const ops = newOps();
    box(ops);
    const image = must(ops.solid.mirror({ bodies: ["Box"], plane: "YZ", name: "Image" }, meta(ops, "the other side"))).feature!;
    const names = step(ops, image).topology!.edges.filter((e) => e.role.includes("top") && e.role.includes("side:l1"));
    expect(names).toHaveLength(1);
    expect(must(run(ops, [{ step: image, role: names[0]!.role }], 2)).evaluation.status).toBe("ok");
    expectClose(volume(ops, "Image"), 24000 - section * 4 * 40);
    expectClose(volume(ops), 24000);
    expectBounds(ops, [-40, 0, 0, 0, 30, 20], "Image");
    expectClose(volume(cold(ops), "Image"), volume(ops, "Image"));
  });

  it("go along when the finished body moves, is copied and is mirrored, and its new edges are still found", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const top = edge(ops, base, "top", "side:l1");
    const first = must(run(ops, [top], 2)).feature!;
    const once = 24000 - section * 4 * 40;
    must(ops.solid.move({ bodies: ["Box"], translate: [0, 100, 0], copy: true, name: "Copy" }, meta(ops, "a copy")));
    must(ops.solid.mirror({ bodies: ["Box"], plane: "XZ", name: "Image" }, meta(ops, "an image")));
    move(ops, { translate: [0, 0, 30] });
    for (const name of ["Box", "Copy", "Image"]) expectClose(volume(ops, name), once);
    expectBounds(ops, [0, 0, 30, 40, 30, 50]);
    // An edge the blend made, and one it left alone, both named before the move.
    const made = edge(ops, first, "top", `${first}:blend(${top.role})`);
    if (command === "chamfer") expect(must(run(ops, [made, edge(ops, base, "bottom", "side:l3")], 0.5)).evaluation.status).toBe("ok");
    else expect(must(run(ops, [edge(ops, first, "bottom", "side:l3")], 0.5)).evaluation.status).toBe("ok");
    expect(volume(ops)).toBeLessThan(once - section * 0.25 * 39);
    for (const name of ["Copy", "Image"]) expectClose(volume(ops, name), once);
    expectClose(volume(cold(ops)), volume(ops));
  });

  it("are every piece a cut left, when a move follows the cut", () => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const top = edge(ops, base, "top", "side:l1");
    extrude(ops, "cut", [15, 0], [25, 5], 20);
    const before = volume(ops);
    const moved = move(ops, { translate: [100, 0, 0], axis: [0, 0, 1], angle: 30 });
    const blend = must(run(ops, [top], 1));
    expect(blend.evaluation.status).toBe("ok");
    expectClose(volume(ops), before - section * 30);
    must(ops.amend(moved, { translate: [0, -60, 5] }, meta(ops, "elsewhere")));
    expect(step(ops, blend.feature!).status).toBe("ok");
    expectClose(volume(ops), before - section * 30);
    expectClose(volume(cold(ops)), volume(ops));
  });
});

describe("solid.chamfer by an angle", () => {
  it.each([[false, 30], [true, 30], [false, 60], [true, 60]])("measures it from the face its distance is along (flip %s, %d°)", (flip, angle) => {
    const ops = newOps();
    const base = box(ops).extrude.feature!;
    const e = edge(ops, base, "top", "side:l1");
    const id = must(ops.solid.chamfer({ edges: [e], distance: 2, angle, flip }, meta(ops, "by angle"))).feature!;
    const rise = Math.tan((angle * Math.PI) / 180);
    const n = step(ops, id).topology!.faces.find((f) => f.role === `${id}:blend(${e.role})`)!.normal!;
    // The bevel leaves the face it is measured from at the angle: normal (cos, sin) on that face's normal and the other's.
    const [near, far] = [1 / Math.hypot(1, rise), rise / Math.hypot(1, rise)];
    expectClose(n, flip ? [0, -near, far] : [0, -far, near]);
    expectClose(volume(ops), 24000 - (2 * 2 * rise * 40) / 2);
  });
});
