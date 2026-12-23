// solid.shell (upstream's, at b01cd951): a solid hollowed out, its walls inside, outside or both, closed or with faces
// opened; the names its faces get and the later steps that use them; what it refuses, and how it follows an amend.
// Volumes are analytic. Upstream's are quoted where its tests have them (crates/engine/src/tests.rs, robustness.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { SolidShellParams } from "../src/ops/shell.js";
import type { EntityRef } from "../src/log/document.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const PI = Math.PI;
const newOps = () => new PilotCadOps(kernel, solver);
const measured = (ops: PilotCadOps, body = "Box") => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, body = "Box") => measured(ops, body).volume_mm3!;
const shell = (ops: PilotCadOps, params: SolidShellParams) => ops.solid.shell(params, meta(ops, "hollow it out"));
const stepOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!;
const topologyOf = (ops: PilotCadOps, step: string) => stepOf(ops, step).topology!;
const roles = (ops: PilotCadOps, step: string) => topologyOf(ops, step).faces.map((f) => f.role).sort();
const edge = (ops: PilotCadOps, step: string, a: string, b: string): EntityRef => {
  const e = topologyOf(ops, step).edges.find((x) => x.role === `${a}|${b}` || x.role === `${b}|${a}`);
  if (!e) throw new Error(`no edge ${a}|${b} among ${topologyOf(ops, step).edges.map((x) => x.role).join(", ")}`);
  return { step, role: e.role };
};
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
const no = (r: ReturnType<typeof shell>, text: string | RegExp) => expect(refused(r, "BadParams").what).toMatch(text);

/** A 40 × 30 × 20 box, and its extrude's step. */
function boxed() {
  const ops = newOps();
  return { ops, base: box(ops).extrude.feature! };
}

/** An extrude of what `draw` sketches on XY; its step. */
function extruded(ops: PilotCadOps, draw: () => ReturnType<PilotCadOps["sketch"]["finish"]>, params: Partial<Parameters<PilotCadOps["solid"]["extrude"]>[0]>): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(draw());
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 20, ...params }, meta(ops, "an extrude"))).feature!;
}
const circle = (ops: PilotCadOps, center: [number, number], radius: number) => () => ops.sketch.circleCenter({ center, radius }, meta(ops, "a circle"));

describe("solid.shell sizes", () => {
  it.each([
    ["inside", 7152],
    ["outside", 44 * 34 * 22 - 24000],
    ["both", 42 * 32 * 21 - 38 * 28 * 19],
  ] as const)("leaves the walls of an open box %s its faces", (direction, v) => {
    const { ops, base } = boxed();
    const r = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2, direction }));
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), v);
    const { bbox } = measured(ops);
    const out = { inside: 0, outside: 2, both: 1 }[direction];
    // The opened face's plane does not move.
    expectClose(bbox!.min, [-out, -out, -out]);
    expectClose(bbox!.max, [40 + out, 30 + out, 20]);
  });

  it("is inside when no direction is given, and says so in an amend", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.amend(s, { direction: "outside" }, meta(ops, "keep the room inside")));
    expectClose(volume(ops), 8912);
    must(ops.amend(s, { direction: null }, meta(ops, "back")));
    expectClose(volume(ops), 7152);
  });

  it("hollows a body with no face opened, one or several solids beside it", () => {
    const { ops } = boxed();
    const s = must(shell(ops, { faces: [], thickness: 2 })).feature!;
    expectClose(volume(ops), 24000 - 36 * 26 * 16);
    expect(ops.foldedSteps().find((x) => x.stepId === s)!.params).toEqual({ body: "Box", thickness: 2 });
    box(ops, { p0: [60, 0], p1: [80, 20], name: "Other" });
    no(shell(ops, { thickness: 1 }), /the body to hollow, by name.*Box, Other/);
    must(shell(ops, { body: "Other", thickness: 1, direction: "outside" }));
    expectClose(volume(ops, "Other"), 22 * 22 * 22 - 20 * 20 * 20);
  });

  it("opens several faces, and faces named by their index", () => {
    const { ops, base } = boxed();
    must(shell(ops, { faces: [{ step: base, role: "side:l1" }, { step: base, role: "side:l3" }], thickness: 2 }));
    expectClose(volume(ops), 24000 - 36 * 30 * 16);
    must(ops.undo(meta(ops, "back")));
    const { index } = topologyOf(ops, base).faces.find((f) => f.role === "top")!;
    const s = must(shell(ops, { faces: [{ step: base, index }], thickness: 2 })).feature!;
    expect(ops.foldedSteps().find((x) => x.stepId === s)!.params["faces"]).toEqual([{ step: base, role: "top" }]);
  });

  it("follows the parameter its thickness reads", () => {
    const { ops, base } = boxed();
    must(ops.execute("parameters.add", { name: "wall", expression: "2 mm" }, meta(ops, "the wall")));
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: "wall" }));
    must(ops.execute("parameters.change", { name: "wall", expression: "3 mm" }, meta(ops, "sturdier")));
    expectClose(volume(ops), 24000 - 34 * 24 * 17);
  });
});

describe("solid.shell on other shapes", () => {
  it("a cylinder and a cone, each wall square to its own face", () => {
    const pin = newOps();
    const p = extruded(pin, circle(pin, [0, 0], 10), { name: "Box" });
    must(shell(pin, { faces: [{ step: p, role: "top" }], thickness: 2, direction: "outside" }));
    expectClose(volume(pin), PI * (144 * 22 - 100 * 20));
    const cone = newOps();
    const c = extruded(cone, circle(cone, [0, 0], 10), { taper: -10, name: "Box" });
    must(shell(cone, { faces: [{ step: c, role: "top" }], thickness: 1 }));
    const lean = (10 * PI) / 180, r = (z: number) => 10 - z * Math.tan(lean), frustum = (a: number, b: number, h: number) => (PI * h * (a * a + a * b + b * b)) / 3;
    expectClose(volume(cone), frustum(r(0), r(20), 20) - frustum(r(1) - 1 / Math.cos(lean), r(20) - 1 / Math.cos(lean), 19), 1e-5);
  });

  it("rounds of a radius above, at and below the thickness", () => {
    const { ops, base } = boxed();
    const upright = [["side:l1", "side:l2"], ["side:l2", "side:l3"], ["side:l3", "side:l4"], ["side:l1", "side:l4"]].map(([a, b]) => edge(ops, base, a!, b!));
    must(ops.solid.fillet({ edges: upright, radius: 5 }, meta(ops, "round the corners")));
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    const whole = (1200 - (4 - PI) * 25) * 20;
    expectClose(volume(ops), whole - (36 * 26 - (4 - PI) * 9) * 18, 1e-5);
    // The inner corner is sharp once the wall is as thick as the round.
    for (const t of [5, 6]) {
      must(ops.amend(s, { thickness: t }, meta(ops, "thicker")));
      expectClose(volume(ops), whole - (40 - 2 * t) * (30 - 2 * t) * (20 - t), 1e-5);
    }
  });

  it("a box rounded all round, closed, as it is and mirrored", () => {
    // Its corners are spheres about one centre, whose distance OCCT throws on.
    const { ops, base } = boxed();
    must(ops.solid.fillet({ edges: { all: base }, radius: 3 }, meta(ops, "soft")));
    must(ops.solid.mirror({ bodies: ["Box"], plane: "YZ" }, meta(ops, "the other hand")));
    const other = ops.getState().bodies.map((b) => b.name).find((n) => n !== "Box")!;
    // A box rounded all round: its core, a slab on each face, a quarter cylinder on each edge, a sphere at the corners.
    const rounded = ([a, b, c]: number[], r: number) => {
      const [x, y, z] = [a! - 2 * r, b! - 2 * r, c! - 2 * r];
      return x! * y! * z! + 2 * r * (x! * y! + y! * z! + x! * z!) + PI * r * r * (x! + y! + z!) + (4 / 3) * PI * r ** 3;
    };
    for (const body of ["Box", other]) {
      must(shell(ops, { body, thickness: 2 }));
      expectClose(volume(ops, body), rounded([40, 30, 20], 3) - rounded([36, 26, 16], 1), 1e-5);
    }
  });

  it("a chamfered body", () => {
    const { ops, base } = boxed();
    must(ops.solid.chamfer({ edges: [edge(ops, base, "side:l1", "side:l2")], distance: 6 }, meta(ops, "a bevel")));
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 }));
    const leg = 6 + 2 * Math.SQRT2 - 4;
    expectClose(volume(ops), (1200 - 18) * 20 - (36 * 26 - (leg * leg) / 2) * 18);
  });

  it("a body with a through hole and a blind one, a wall round each", () => {
    const { ops, base } = boxed();
    must(ops.execute("solid.hole", { position: [10, 15, 20], diameter: 6, depth: 20 }, meta(ops, "through")));
    must(ops.execute("solid.hole", { position: [28, 15, 20], diameter: 6, depth: 10 }, meta(ops, "blind")));
    const before = volume(ops);
    expectClose(before, 24000 - PI * 9 * 30);
    must(shell(ops, { faces: [{ step: base, role: "bottom" }], thickness: 2 }));
    expectClose(volume(ops), before - (36 * 26 * 18 - PI * 25 * 18 - PI * 25 * 10), 1e-5);
  });

  it("a moved body, and one moved after", () => {
    const { ops, base } = boxed();
    must(ops.solid.move({ bodies: ["Box"], translate: [5, 6, 7], axis: [1, 2, 3], angle: 33 }, meta(ops, "aside")));
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    expectClose(volume(ops), 7152);
    must(ops.solid.move({ bodies: ["Box"], translate: [100, 0, 0] }, meta(ops, "further")));
    const floor = must(ops.sketch.create({ plane: { face: { step: s, role: `${s}:inner(bottom)` } } }, meta(ops, "on the floor")));
    expect(floor.evaluation.status).toBe("ok");
    must(ops.sketch.cancel({}, meta(ops, "no")));
    must(ops.amend(s, { thickness: 3 }, meta(ops, "sturdier")));
    expectClose(volume(ops), 24000 - 34 * 24 * 17);
  });

  it("a body already shelled", () => {
    const { ops, base } = boxed();
    const first = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 4 })).feature!;
    // Its own 4 mm walls hollowed: 2 mm wide under the floor and up the walls, 1 mm short of the rim.
    const second = must(shell(ops, { thickness: 1 })).feature!;
    expectClose(volume(ops), 24000 - 32 * 22 * 16 - 38 * 28 * 2 - (38 * 28 - 34 * 24) * 16);
    expect(roles(ops, second)).toContain(`${second}:inner(${first}:inner(side:l1))`);
  });

  it("says so when the cavity cuts the body apart", () => {
    // The opening goes round the pocket's own wall: a tray and a cup in it.
    const ops = newOps();
    const base = box(ops, { p0: [-50, -50], p1: [50, 50], distance: 50 }).extrude.feature!;
    must(ops.execute("solid.hole", { position: [0, 0, 50], diameter: 40, depth: 30 }, meta(ops, "a pocket")));
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    expect(stepOf(ops, s).warning).toContain("2 pieces");
    const cavity = 96 * 96 * 48 - PI * 22 * 22 * 32;
    expectClose(volume(ops), 100 * 100 * 50 - PI * 400 * 30 - cavity, 1e-5);
  });
});

describe("solid.shell tangent chains", () => {
  /** The box with the edge between its top and one side rounded. */
  function lidded() {
    const { ops, base } = boxed();
    must(ops.solid.fillet({ edges: [edge(ops, base, "top", "side:l1")], radius: 5 }, meta(ops, "a round")));
    return { ops, base };
  }

  it("opens only the picked face, or every face it runs smoothly into", () => {
    const { ops, base } = lidded();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    // Cut straight out of the opening, beside the round.
    expect(roles(ops, s)).toContain(`${s}:opening(top)`);
    must(ops.amend(s, { tangent_chain: true }, meta(ops, "the round and the front too")));
    expect(roles(ops, s).filter((r) => r.includes("inner("))).toEqual(["bottom", "side:l2", "side:l3", "side:l4"].map((r) => `${s}:inner(${r})`));
  });

  it("ends a wall grown outward on the opened face's plane, where the round beside it would run past", () => {
    const { ops, base } = lidded();
    const body = volume(ops);
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2, direction: "outside" }));
    // The section across: 34 × 22 less a corner of 7 × 5, of which the round of 7 keeps what lies under the plane.
    const kept = 2.5 * Math.sqrt(24) + 24.5 * Math.asin(5 / 7);
    expectClose(volume(ops), 44 * (34 * 22 - 35 + kept) - body, 1e-5);
  });

  it("refuses a chain that opens every face, and an opening between two rounds it cannot end outside the body", () => {
    const { ops, base } = boxed();
    must(ops.solid.fillet({ edges: [edge(ops, base, "top", "side:l1"), edge(ops, base, "top", "side:l2")], radius: 5 }, meta(ops, "two rounds")));
    no(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2, direction: "outside" }), /runs smoothly into .*tangent_chain/);
    const all = boxed();
    must(all.ops.solid.fillet({ edges: { all: all.base }, radius: 3 }, meta(all.ops, "soft")));
    no(shell(all.ops, { faces: [{ step: all.base, role: "top" }], thickness: 1, tangent_chain: true }), /opens every face of this body/);
  });
});

describe("solid.shell names", () => {
  it("keeps the outer faces' names, and names the inner ones and the rim", () => {
    const { ops, base } = boxed();
    for (const direction of ["inside", "outside", "both"] as const) {
      const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2, direction })).feature!;
      const walls = ["bottom", "side:l1", "side:l2", "side:l3", "side:l4"];
      expect(roles(ops, s)).toEqual([...walls, ...walls.map((r) => `${s}:inner(${r})`), "top"].sort());
      const at = (role: string) => topologyOf(ops, s).faces.find((f) => f.role === role)!;
      expectClose(at(`${s}:inner(bottom)`).normal!, [0, 0, 1]);
      expectClose(at(`${s}:inner(bottom)`).center[2], { inside: 2, outside: 0, both: 1 }[direction]);
      expectClose(at("bottom").center[2], { inside: 0, outside: -2, both: -1 }[direction]);
      expectClose(at("top").center[2], 20);
      must(ops.undo(meta(ops, "back")));
    }
  });

  it("carries a hole in a wall, a fillet on the rim and a boss on the inner floor through amends and a rename", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.sketch.create({ plane: { face: { step: s, role: `${s}:inner(bottom)` } } }, meta(ops, "on the floor")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 3 }, meta(ops, "a boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, operation: "join", targets: ["Box"] }, meta(ops, "a boss on the floor")));
    must(ops.solid.fillet({ edges: [edge(ops, s, "top", `${s}:inner(side:l1)`)], radius: 0.5 }, meta(ops, "soften the rim")));
    must(ops.execute("solid.hole", { position: [20, 0, 10], direction: [0, 1, 0], diameter: 4, to: { face: { step: s, role: `${s}:inner(side:l1)` } } }, meta(ops, "a cable hole")));
    const quarter = (1 - PI / 4) * 0.25;
    const expected = (t: number, h = 20) => 1200 * h - (40 - 2 * t) * (30 - 2 * t) * (h - t) + PI * 45 - quarter * (40 - 2 * t) - PI * 4 * t;
    expectClose(volume(ops), expected(2), 1e-5);
    must(ops.amend(s, { thickness: 3 }, meta(ops, "sturdier")));
    expectClose(volume(ops), expected(3), 1e-5);
    must(ops.amend(base, { distance: 26, name: "Case" }, meta(ops, "taller, and named")));
    expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
    expectClose(volume(ops, "Case"), expected(3, 26), 1e-5);
    const again = cold(ops);
    expectClose(volume(again, "Case"), volume(ops, "Case"));
    expect(roles(again, s)).toEqual(roles(ops, s));
  });
});

describe("solid.shell refusals", () => {
  it("refuses bad params before anything lands, naming the key", () => {
    const { ops, base } = boxed();
    const faces = [{ step: base, role: "top" }];
    const at = ops.getState().revision;
    const bad = (p: Record<string, unknown>, text: string) => expect(refused(ops.execute("solid.shell", { faces, thickness: 2, ...p }, meta(ops, "refused")), "BadParams").what).toContain(text);
    for (const thickness of [0, -2, Number.NaN, 1e-9]) bad({ thickness }, "/thickness");
    bad({ thickness: undefined }, "/thickness");
    bad({ direction: "up" }, "inside, outside or both");
    bad({ tangent_chain: "yes" }, "/tangent_chain");
    bad({ name: "Tray" }, "/name");
    bad({ faces: "top" }, "/faces");
    bad({ faces: [[20, 15, 20]] }, "/faces");
    bad({ faces: [faces[0], faces[0]] }, "each face once");
    bad({ body: "Lid" }, "/body");
    bad({ body: "" }, "/body");
    refused(shell(ops, { faces: [{ step: base, role: "side:l9" }], thickness: 2 }), "UnresolvedReference");
    expect(ops.getState().revision).toBe(at);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "open")));
    refused(shell(ops, { faces, thickness: 2 }), "Disabled");
  });

  it("refuses faces of two bodies, and of another body than the one named", () => {
    const { ops, base } = boxed();
    const other = box(ops, { p0: [60, 0], p1: [80, 20], name: "Other" }).extrude.feature!;
    const [a, b] = [{ step: base, role: "top" }, { step: other, role: "top" }];
    no(shell(ops, { faces: [a, b], thickness: 1 }), /faces of Box and Other|shell one body at a time/);
    no(shell(ops, { faces: [a], body: "Other", thickness: 1 }), /faces of Other/);
    must(shell(ops, { faces: [b], body: "Other", thickness: 1 }));
    refused(ops.amend(ops.getState().steps.at(-1)!.stepId, { faces: [a, b] }, meta(ops, "both")), "BadParams");
    refused(ops.amend(ops.getState().steps.at(-1)!.stepId, { body: "Box" }, meta(ops, "the other")), "BadParams");
    expectClose(volume(ops), 24000);
  });

  it("says why walls cannot be built, and lands nothing", () => {
    const { ops, base } = boxed();
    const faces = [{ step: base, role: "top" }], at = ops.getState().revision;
    no(shell(ops, { faces, thickness: 15 }), /leave nothing to hollow out/);
    no(shell(ops, { faces, thickness: 200 }), /leave nothing to hollow out/);
    no(shell(ops, { faces: topologyOf(ops, base).faces.map((f) => ({ step: base, role: f.role })), thickness: 1 }), /leaves no walls/);
    expect(ops.getState().revision).toBe(at);
    const pin = newOps();
    const p = extruded(pin, circle(pin, [0, 0], 10), { name: "Box" });
    const wall = topologyOf(pin, p).faces.find((f) => f.role.startsWith("side:"))!.role;
    no(shell(pin, { faces: [{ step: p, role: wall }], thickness: 2 }), /a curved face opens only where/);
  });

  it("refuses a drilled hole's cone tip and a spline of several arcs by name", () => {
    const { ops, base } = boxed();
    must(ops.execute("solid.hole", { position: [20, 15, 20], diameter: 6, depth: 10, tip_angle: 118 }, meta(ops, "drilled")));
    no(shell(ops, { faces: [{ step: base, role: "bottom" }], thickness: 2 }), /the point of the cone .*:tip/);
    const s = newOps();
    const e = extruded(s, () => s.sketch.splineFitPoint({ points: [[-30, 0], [0, 20], [30, 0], [0, -24]], periodic: true }, meta(s, "a closed spline")), { name: "Box" });
    no(shell(s, { faces: [{ step: e, role: "top" }], thickness: 2 }), /a face whose curvature jumps/);
  });

  it("refuses a surface body and a modeled thread", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ distance: 10, name: "Sheet" }, meta(ops, "a tube")));
    expect(shell(ops, { body: "Sheet", thickness: 1 }).ok).toBe(false);
    const pin = newOps();
    const p = extruded(pin, circle(pin, [0, 0], 5), { name: "Box" });
    const wall = topologyOf(pin, p).faces.find((f) => f.role.startsWith("side:"))!.role;
    must(pin.solid.thread({ face: { step: p, role: wall }, designation: "M10", modeled: true, length: 5, from: [5, 0, 20] }, meta(pin, "a thread")));
    no(shell(pin, { faces: [{ step: p, role: "bottom" }], thickness: 1 }), /shell it before the thread is cut/);
  });
});

describe("solid.shell in the timeline", () => {
  it("switches between open and closed through amends, and undo and redo restore it", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.amend(s, { faces: [] }, meta(ops, "closed")));
    expectClose(volume(ops), 9024);
    expect(ops.foldedSteps().find((x) => x.stepId === s)!.params).toEqual({ body: "Box", thickness: 2 });
    must(ops.amend(s, { faces: [{ step: base, role: "side:l2" }] }, meta(ops, "open at one end")));
    expectClose(volume(ops), 24000 - 38 * 26 * 16);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops), 9024);
    must(ops.redo(meta(ops, "again")));
    refused(ops.amend(s, { thickness: 16 }, meta(ops, "too thick")), "BadParams");
    refused(ops.amend(s, { faces: [{ step: s, role: "top" }] }, meta(ops, "on itself")), "BadParams");
    must(ops.retract(s, meta(ops, "solid again")));
    expectClose(volume(ops), 24000);
  });

  it("stays on its body when that is renamed and another takes its name", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { body: "Box", thickness: 2 })).feature!;
    must(ops.amend(base, { name: "Case" }, meta(ops, "its name")));
    box(ops, { p0: [60, 0], p1: [80, 20], name: "Box" });
    expectClose(volume(ops, "Case"), 9024);
    expectClose(volume(ops, "Box"), 8000);
    expect(ops.foldedSteps().find((x) => x.stepId === s)!.bodyNames).toEqual({ target: "Case" });
    must(ops.amend(s, { thickness: 3 }, meta(ops, "sturdier")));
    expectClose(volume(ops, "Case"), 24000 - 34 * 24 * 14);
    expectClose(volume(cold(ops), "Case"), volume(ops, "Case"));
  });

  it("asks for a face that is gone, and takes the one a rebind names", () => {
    const { ops, base } = boxed();
    const bevel = must(ops.solid.chamfer({ edges: [edge(ops, base, "top", "side:l1")], distance: 5 }, meta(ops, "a bevel"))).feature!;
    const role = roles(ops, bevel).find((r) => r.includes(":blend("))!;
    const s = must(shell(ops, { faces: [{ step: bevel, role }], thickness: 1 })).feature!;
    // The walls beside a leaning opening end on its plane: the cavity is the inset box less the corner past that plane.
    expectClose(volume(ops), 23500 - 38 * (28 * 18 - 4.5));
    must(ops.amend(bevel, { edges: [edge(ops, base, "top", "side:l3")] }, meta(ops, "the other side")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === s)!;
    expect(ops.resolve(conflict.conflictKey, { rebind: { step: s, role: "top" } }, meta(ops, "itself")).ok).toBe(false);
    must(ops.resolve(conflict.conflictKey, { rebind: { step: base, role: "top" } }, meta(ops, "the top")));
    expect(stepOf(ops, s).status).toBe("ok");
    expect(ops.getState().conflicts).toEqual([]);
  });

  it("fails with the reason when the body under it leaves no room, and heals", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 4 })).feature!;
    must(ops.amend(base, { distance: 3 }, meta(ops, "a plate")));
    expect(stepOf(ops, s)).toMatchObject({ status: "failed", error: expect.stringContaining("leave nothing to hollow out") });
    must(ops.amend(base, { distance: 10 }, meta(ops, "room again")));
    expectClose(volume(ops), 12000 - 32 * 22 * 6);
  });

  it.each([
    ["open", (base: string): SolidShellParams => ({ faces: [{ step: base, role: "top" }], thickness: 2 }), 7152],
    ["closed", (): SolidShellParams => ({ body: "Box", thickness: 2 }), 9024],
  ])("is copied by Paste New, %s, on its own body", (_, params, v) => {
    const ops = newOps();
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const base = box(ops).extrude.feature!;
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    refused(shell(ops, params(base)), "BadParams");
    must(ops.component.activate({ component: part }, meta(ops, "the part")));
    const s = must(shell(ops, params(base))).feature!;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [50, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies ?? []).toEqual([]);
    const copy = ops.foldedSteps().filter((x) => x.command === "solid.shell").at(-1)!;
    must(ops.amend(copy.stepId, { thickness: 3 }, meta(ops, "only the copy")));
    expectClose(ops.getState().bodies.map((b) => b.measures.volume_mm3!).sort((a, b) => a - b), [v, v === 7152 ? 24000 - 34 * 24 * 17 : 24000 - 34 * 24 * 14]);
    expect(copy.stepId).not.toBe(s);
  });
});
