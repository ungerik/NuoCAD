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

/** The plane parallel to XY at height `z`. */
const level = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }) satisfies Parameters<PilotCadOps["sketch"]["create"]>[0]["plane"];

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

  it("opens a face once that two steps name", () => {
    const { ops, base } = boxed();
    const round = must(ops.solid.fillet({ edges: [edge(ops, base, "side:l1", "side:l2")], radius: 4 }, meta(ops, "a round corner"))).feature!;
    must(shell(ops, { faces: [{ step: base, role: "top" }, { step: round, role: "top" }], thickness: 2 }));
    // A corner rounded r leaves (1 - π/4) r² out: 4 mm outside, 2 mm inside.
    const corner = 1 - PI / 4;
    expectClose(volume(ops), 20 * (1200 - 16 * corner) - 18 * (36 * 26 - 4 * corner));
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

  it("a cylinder whose rim is rounded as much as its walls are thick, and next to it", () => {
    const ops = newOps(), base = extruded(ops, circle(ops, [0, 0], 20), { distance: 30, name: "Box" });
    must(ops.solid.fillet({ edges: [edge(ops, base, "side:c1", "top")], radius: 2 }, meta(ops, "round the rim")));
    const whole = volume(ops);
    for (const [faces, up] of [[[{ step: base, role: "bottom" }], 0], [[], 1]] as const) for (const t of [2, 2.0005]) {
      must(shell(ops, { body: "Box", faces: [...faces], thickness: t }));
      expectClose(volume(ops), whole - PI * (20 - t) ** 2 * (30 - t - up * t), 1e-5);
      must(ops.undo(meta(ops, "back")));
    }
  });

  it("a cylinder bored down its axis, the wall round the bore just touching its own", () => {
    const ops = newOps();
    extruded(ops, circle(ops, [0, 0], 8), { distance: 30, name: "Box" });
    must(ops.execute("solid.hole", { position: [0, 0, 30], diameter: 4, depth: 21, tip_angle: 180 }, meta(ops, "a blind bore")));
    must(shell(ops, { thickness: 3 }));
    // Only below the bore is there room: 5 mm round the axis, from 3 to 6 mm up.
    expectClose(volume(ops), PI * (64 * 30 - 4 * 21 - 25 * 3), 1e-5);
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

  it("walls far thinner than the body: a large open box, and a rounded one in seconds", () => {
    const large = newOps();
    const base = box(large, { p0: [0, 0], p1: [400, 300], distance: 200 }).extrude.feature!;
    must(shell(large, { faces: [{ step: base, role: "top" }], thickness: 0.05 }));
    expectClose(volume(large), 400 * 300 * 200 - 399.9 * 299.9 * 199.95, 1e-5);
    // The triangles it is checked on do not grow finer with the walls: this took minutes.
    const soft = boxed();
    must(soft.ops.solid.fillet({ edges: { all: soft.base }, radius: 8 }, meta(soft.ops, "soft")));
    const area = measured(soft.ops).area_mm2!;
    must(shell(soft.ops, { thickness: 0.01 }));
    expect(Math.abs(volume(soft.ops) / (area * 0.01) - 1)).toBeLessThan(2e-3);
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

  it("names the round as thick as the walls, and the opened face too narrow for them", () => {
    const { ops, base } = boxed();
    must(ops.solid.fillet({ edges: topologyOf(ops, base).edges.map((e) => ({ step: base, role: e.role })), radius: 5 }, meta(ops, "rounded all over")));
    no(shell(ops, { thickness: 5, direction: "inside" }), /as thick as the radius of .*, whose far side shrinks/);
    const ribbed = newOps();
    box(ribbed, { p1: [40, 30], distance: 10 });
    must(ribbed.sketch.create({ plane: level(10) }, meta(ribbed, "on the plate")));
    must(ribbed.sketch.rectangleTwoPoint({ p0: [10, 13.5], p1: [30, 16.5] }, meta(ribbed, "a rib")));
    must(ribbed.sketch.finish({}, meta(ribbed, "done")));
    const rib = must(ribbed.solid.extrude({ distance: 6, operation: "join", targets: ["Box"] }, meta(ribbed, "raise it"))).feature!;
    const top = topologyOf(ribbed, rib).faces.find((f) => Math.abs(f.center[2] - 16) < 1e-6)!.role;
    no(shell(ribbed, { faces: [{ step: rib, role: top }], thickness: 2 }), /too narrow to open between walls/);
  });

  it("refuses a drilled hole's cone tip and a spline of several arcs by name", () => {
    const { ops, base } = boxed();
    must(ops.execute("solid.hole", { position: [20, 15, 20], diameter: 6, depth: 10, tip_angle: 118 }, meta(ops, "drilled")));
    no(shell(ops, { faces: [{ step: base, role: "bottom" }], thickness: 2 }), /the point of the cone .*:tip/);
    const s = newOps();
    const e = extruded(s, () => s.sketch.splineFitPoint({ points: [[-30, 0], [0, 20], [30, 0], [0, -24]], periodic: true }, meta(s, "a closed spline")), { name: "Box" });
    no(shell(s, { faces: [{ step: e, role: "top" }], thickness: 2 }), /a face whose curvature jumps/);
  });

  /** A plate with flat-bottomed (or pointed) 6 mm holes from the top, 40 mm apart and 2/5 of its height deep; its
   *  extrude's step. */
  const drilled = (ops: PilotCadOps, along: number, across: number, tip_angle: number, height = 20) => {
    const base = box(ops, { p0: [0, 0], p1: [40 * along, 40 * across], distance: height }).extrude.feature!;
    for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) must(ops.execute("solid.hole", { position: [20 + 40 * i, 20 + 40 * j, height], diameter: 6, depth: 0.4 * height, tip_angle }, meta(ops, "a hole")));
    return base;
  };

  it("refuses walls too thick for a plate with holes, and the kernel goes on working", () => {
    // Offsets that have no answer trap OCCT's module, and nothing can be built in the process after that.
    // The last is only half a millimetre thicker than its plate, wide and thin.
    for (const [along, across, open, thickness, height] of [[2, 2, true, 20, 20], [2, 2, false, 10, 20], [3, 3, false, 9, 20], [3, 3, false, 12, 20], [4, 3, true, 10.5, 10]] as const) {
      const ops = newOps(), base = drilled(ops, along, across, 180, height);
      no(shell(ops, { ...(open ? { faces: [{ step: base, role: "bottom" }] } : { body: "Box" }), thickness }), /leave nothing to hollow out|blind holes run into each other/);
      box(ops, { p0: [200, 0], p1: [210, 10], name: "Next" });
    }
  });

  it("refuses walls that would only touch in a plate with a boss and holes, and the kernel goes on working", () => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [120, 80], distance: 10 }).extrude.feature!;
    must(ops.sketch.create({ plane: level(10) }, meta(ops, "on the plate")));
    must(circle(ops, [40, 40], 15)());
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, operation: "join", targets: ["Box"] }, meta(ops, "a boss")));
    for (const x of [70, 85, 100]) for (const y of [20, 60]) must(ops.execute("solid.hole", { position: [x, y, 10], diameter: 6, depth: 4, tip_angle: 180 }, meta(ops, "a hole")));
    no(shell(ops, { faces: [{ step: base, role: "side:l2" }], thickness: 5 }), /would only just touch/);
    box(ops, { p0: [200, 0], p1: [210, 10], name: "Next" });
  });

  /** A plate with holes of one size at `at`, drilled `depth` from its top. */
  const plate = (at: readonly (readonly [number, number])[], height: number, diameter: number, depth: number) => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [120, 80], distance: height }).extrude.feature!;
    for (const [x, y] of at) must(ops.execute("solid.hole", { position: [x, y, height], diameter, depth, tip_angle: 180 }, meta(ops, "a hole")));
    return { ops, open: { faces: [{ step: base, role: "bottom" }] } };
  };

  it("refuses walls that run into each other round several blind holes, and the kernel goes on working", () => {
    // OCCT trapped on each: a row, a square, and a hole at each corner whose wall runs into the sides'.
    for (const [at, height, diameter, depth, thickness] of [
      [[[30, 40], [40.4, 40], [50.8, 40], [61.2, 40]], 12, 4, 3.6, 4],
      [[[50, 35], [50, 53.4], [68.4, 35], [68.4, 53.4]], 20, 12, 10, 4],
      [[[4.5, 4.5], [115.5, 4.5], [4.5, 75.5], [115.5, 75.5]], 20, 6, 6, 1],
    ] as const) {
      const { ops, open } = plate(at, height, diameter, depth);
      no(shell(ops, { ...open, thickness }), /round 4 blind holes run into each other or into other walls/);
      box(ops, { p0: [200, 0], p1: [210, 10], name: "Next" });
      expect(must(ops.inspect.measure({ body: "Next" })).bodies[0]!.measures.volume_mm3).toBeCloseTo(2000, 6);
    }
  });

  it("lets the walls under blind holes run into the bottom's", () => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [120, 60], distance: 12 }).extrude.feature!;
    for (const x of [20, 45, 70, 95]) must(ops.execute("solid.hole", { position: [x, 30, 12], diameter: 6, depth: 8, tip_angle: 180 }, meta(ops, "a hole")));
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 4 }));
    expectClose(volume(ops), 120 * 60 * 12 - 4 * Math.PI * 9 * 8 - (112 * 52 - 4 * Math.PI * 49) * 8, 1e-6);
  });

  it("lets the walls round a row of through holes run into each other", () => {
    const { ops, open } = plate([[30, 40], [38.8, 40], [47.6, 40], [56.4, 40]], 30, 4, 30);
    must(shell(ops, { ...open, thickness: 3 }));
    // Four grown bores of radius 5 in the cavity, each two next to each other sharing a lens.
    const lens = 2 * 25 * Math.acos(8.8 / 10) - (8.8 / 2) * Math.sqrt(100 - 8.8 ** 2);
    expectClose(volume(ops), 120 * 80 * 30 - 4 * Math.PI * 4 * 30 - (114 * 74 - (4 * Math.PI * 25 - 3 * lens)) * 27, 1e-6);
  });

  it("refuses pointed holes without trying to build their walls, which takes OCCT minutes", () => {
    const ops = newOps(), base = drilled(ops, 2, 2, 118);
    for (const direction of ["inside", "outside", "both"] as const) no(shell(ops, { faces: [{ step: base, role: "bottom" }], thickness: 2, direction }), /the point of the cone .*:tip/);
  });

  it("hollows a solid cone, whose own point it can offset", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [0, 40], [0, 0]] }, meta(ops, "half a cone")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.execute("solid.revolve", { axis: "y", name: "Box" }, meta(ops, "a cone")));
    must(shell(ops, { thickness: 2 }));
    const height = 38 - 2 * Math.sqrt(5);
    expectClose(volume(ops), (PI / 3) * (400 * 40 - (height / 2) ** 2 * height));
  });

  it("leaves a cavity as thin as fits, and none where none does", () => {
    const { ops } = boxed();
    no(shell(ops, { thickness: 10 }), /leave nothing to hollow out/);
    must(shell(ops, { thickness: 9.9 }));
    expectClose(volume(ops), 24000 - 20.2 * 10.2 * 0.2);
  });

  it("lets the wall round a hole run into a side's", () => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [80, 40], distance: 20 }).extrude.feature!;
    must(ops.execute("solid.hole", { position: [15, 20, 20], diameter: 6, depth: 25 }, meta(ops, "through it")));
    must(shell(ops, { faces: [{ step: base, role: "bottom" }], thickness: 7 }));
    // The 10 mm round the hole's wall ends at, less what of it lies in the side's wall.
    const round = 100 * PI - (100 * Math.acos(0.8) - 48);
    expectClose(volume(ops), 20 * (80 * 40 - 9 * PI) - 13 * (66 * 26 - round), 1e-5);
  });

  it("refuses a body with a closed cavity inside by name", () => {
    const { ops } = boxed();
    must(shell(ops, { thickness: 5 }));
    for (const direction of ["inside", "outside"] as const) no(shell(ops, { thickness: 1, direction }), /a body with a closed cavity inside/);
  });

  it("refuses a waisted part turned by less than a full turn, where OCCT would not come back", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a profile")));
    must(ops.sketch.line({ points: [[0, 0], [12, 0], [18, 15], [8, 30], [12, 40], [0, 40], [0, 0]] }, meta(ops, "waisted")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const turned = must(ops.solid.revolve({ axis: "y", name: "Box" }, meta(ops, "a full turn"))).feature!;
    const s = must(shell(ops, { body: "Box", thickness: 4 })).feature!;
    expectClose(volume(ops), 13656.47, 1e-4);
    must(ops.amend(turned, { angle: 270 }, meta(ops, "three quarters")));
    expect(stepOf(ops, s)).toMatchObject({ status: "failed" });
    expect(stepOf(ops, s).error).toMatch(/on the cone side:l\d beside the flat face \w+: where the cone is narrow they close the hollow off/);
    // Thin enough for the waist, the walls are built.
    must(ops.amend(s, { thickness: 2 }, meta(ops, "thinner")));
    expect(stepOf(ops, s).status).toBe("ok");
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

describe("solid.shell where OCCT answers a wrong solid, or two", () => {
  const outline = (ops: PilotCadOps, points: [number, number][]) => () => ops.sketch.line({ points: [...points, points[0]!] }, meta(ops, "an outline"));
  const sideAt = (ops: PilotCadOps, step: string, x: number, y: number): EntityRef => {
    const f = topologyOf(ops, step).faces.find((q) => Math.abs(q.center[0] - x) < 1e-6 && Math.abs(q.center[1] - y) < 1e-6 && Math.abs(q.normal[2]) < 1e-9);
    if (!f) throw new Error(`no side at ${x}, ${y}`);
    return { step, role: f.role };
  };
  /** The volume where the walls are made right, or null where they are refused: never another number. */
  const rightOrRefused = (ops: PilotCadOps, r: ReturnType<typeof shell>, expected: number) => {
    if (r.ok) expectClose(volume(ops), expected, 1e-5);
    else expect(refused(r, "BadParams").what).toMatch(/the kernel cannot build walls/);
  };

  it.each([[32, 2801.4], [22, 2205.4], [17, 1907.4]])("never leaves out a room of its own, behind a slit (%d wide)", (w, v) => {
    const ops = newOps();
    const base = extruded(ops, outline(ops, [[0, 0], [w, 0], [w, 3.9], [w + 1.5, 3.9], [w + 1.5, 5.4], [w, 5.4], [w, 6.9], [12, 6.9], [12, 14.9], [0, 14.9], [0, 5.4], [12, 5.4], [12, 3.9], [0, 3.9]]), { distance: 12, name: "Box" });
    rightOrRefused(ops, shell(ops, { faces: [sideAt(ops, base, 0, 10.15)], thickness: 2 }), v);
  });

  it("never leaves out the room in a rib", () => {
    const ops = newOps();
    box(ops, { p0: [0, 0], p1: [40, 30], distance: 10 });
    must(ops.sketch.create({ plane: level(10) }, meta(ops, "on the plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [16.25, 3], p1: [23.75, 27] }, meta(ops, "a rib")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 6, operation: "join", targets: ["Box"] }, meta(ops, "raise it")));
    must(ops.execute("solid.hole", { position: [26.05, 23.7, 0], direction: [0, 0, 1], diameter: 6, depth: 11, tip_angle: 180 }, meta(ops, "a blind hole")));
    rightOrRefused(ops, shell(ops, { body: "Box", thickness: 3 }), 9754.8);
  });

  it("refuses walls thinner than asked beside an opened face that leans and runs into a round", () => {
    for (const run of [10, 30]) {
      const ops = newOps();
      const base = extruded(ops, outline(ops, [[0, 0], [70, 0], [70 - run, 30], [0, 30]]), { name: "Box" });
      const leaning = sideAt(ops, base, 70 - run / 2, 15);
      must(ops.solid.fillet({ edges: [edge(ops, base, "top", leaning.role!)], radius: 1 }, meta(ops, "a round")));
      no(shell(ops, { faces: [leaning], thickness: 2 }), /runs smoothly into .*tangent_chain/);
    }
  });

  it("never lands walls whose volume is not what their faces enclose, outward round a loft with a round", () => {
    for (const [top, t, v] of [[60.7, 2, 18216], [61.4, 2, 18268], [59.3, 2, 18121], [59.3, 1, 8737]] as const) {
      const ops = newOps();
      const sections = [[60, 0], [top, 20]].map(([w, z]) => {
        const sketch = must(ops.sketch.create({ plane: level(z!) }, meta(ops, "a section"))).feature!;
        must(ops.sketch.rectangleTwoPoint({ p0: [-w! / 2, -w! / 2], p1: [w! / 2, w! / 2] }, meta(ops, "a square")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        return { sketch };
      });
      const loft = must(ops.execute("solid.loft", { sections, name: "Box" }, meta(ops, "a loft"))).feature!;
      const rim = topologyOf(ops, loft).edges.find((e) => Math.abs(e.midpoint[2] - 20) < 1e-6)!;
      must(ops.solid.fillet({ edges: [{ step: loft, role: rim.role }], radius: 3 }, meta(ops, "a round")));
      const r = shell(ops, { faces: [{ step: loft, role: "end" }], thickness: t, direction: "outside" });
      if (r.ok) expect(Math.abs(volume(ops) / v - 1)).toBeLessThan(2e-3);
      else expect(refused(r, "BadParams").what).toMatch(/runs smoothly into|cannot build walls/);
    }
  });

  it("opens a face a hole's edge crosses at its middle", () => {
    const ops = newOps();
    const base = box(ops, { p0: [-30, -20], p1: [30, 20], distance: 20 }).extrude.feature!;
    must(ops.execute("solid.hole", { position: [0, -5, 20], diameter: 10, depth: 8, tip_angle: 180 }, meta(ops, "a pocket")));
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 }));
    expectClose(volume(ops), 48000 - PI * 25 * 8 - (56 * 36 * 18 - PI * 49 * 10), 1e-5);
  });

  it("refuses walls grown outward that only just touch, and fills a slot narrower than two of them", () => {
    const slotted = (w: number) => {
      const ops = newOps();
      const base = extruded(ops, outline(ops, [[0, 0], [30, 0], [30, 20], [15 + w / 2, 20], [15 + w / 2, 8], [15 - w / 2, 8], [15 - w / 2, 20], [0, 20]]), { distance: 10, name: "Box" });
      return { ops, base, body: 10 * (600 - 12 * w) };
    };
    for (const params of [{ thickness: 2, direction: "outside" }, { thickness: 4, direction: "both" }] as const) {
      const { ops } = slotted(4);
      no(shell(ops, { body: "Box", ...params }), /would only just touch/);
    }
    for (const w of [3, 5]) {
      const { ops, body } = slotted(w);
      must(shell(ops, { body: "Box", thickness: 2, direction: "outside" }));
      expectClose(volume(ops), 14 * (34 * 24 - (w > 4 ? (w - 4) * 12 : 0)) - body);
    }
  });

  it("refuses walls grown outward from one piece of a body into another", () => {
    const pieces = (gap: number) => {
      const ops = newOps();
      box(ops, { p0: [0, 0], p1: [40, 20], distance: 20 });
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a slot")));
      must(ops.sketch.rectangleTwoPoint({ p0: [20 - gap / 2, -5], p1: [20 + gap / 2, 25] }, meta(ops, "across it")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 20, operation: "cut", targets: ["Box"] }, meta(ops, "cut it through")));
      return ops;
    };
    for (const params of [{ thickness: 2, direction: "outside" }, { thickness: 4, direction: "both" }] as const) no(shell(pieces(3), { body: "Box", ...params }), /in 2 pieces, .*run into another/);
    const apart = pieces(6);
    must(shell(apart, { body: "Box", thickness: 2, direction: "outside" }));
    expectClose(volume(apart), 2 * (21 * 24 * 24 - 17 * 20 * 20));
    const inside = pieces(3);
    must(shell(inside, { body: "Box", thickness: 2 }));
    expectClose(volume(inside), 2 * (18.5 * 20 * 20 - 14.5 * 16 * 16));
    // Only the piece with the opened face is hollowed.
    const one = pieces(10), end = topologyOf(one, stepOf(one, one.getState().steps.at(-1)!.stepId).stepId).faces.find((f) => Math.abs(f.center[0]) < 1e-6)!;
    must(shell(one, { faces: [{ step: one.getState().steps.at(-1)!.stepId, role: end.role }], thickness: 2 }));
    expectClose(volume(one), 6000 + 6000 - 13 * 16 * 16);
  });
});

describe("a shell's rims as references", () => {
  const areaOf = (ops: PilotCadOps, name: string) => measured(ops, name).area_mm2;

  it.each([[40, 30, 1], [60, 40, 2], [100, 80, 2], [100, 60, 3], [200, 150, 2]])("takes a sketch, a plane and an offset, %d × %d with walls of %d mm", (x, y, t) => {
    const ops = newOps();
    const base = box(ops, { p0: [0, 0], p1: [x, y], distance: 20 }).extrude.feature!;
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: t })).feature!;
    must(ops.execute("surface.offset", { faces: [{ step: s, role: "top" }], distance: 1, name: "Rim" }, meta(ops, "the rim alone")));
    expectClose(areaOf(ops, "Rim"), x * y - (x - 2 * t) * (y - 2 * t));
    must(ops.execute("construct.plane.offset", { base: { face: { step: s, role: "top" } }, offset: 5 }, meta(ops, "over it")));
    must(ops.sketch.create({ plane: { face: { step: s, role: "top" } } }, meta(ops, "on the rim")));
  });

  it("finds a rim that is narrower than a ten thousandth of the body", () => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [400, 300], distance: 200 }).extrude.feature!;
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 1 })).feature!;
    const rim = must(ops.execute("surface.offset", { faces: [{ step: s, role: "top" }], distance: 1, name: "Rim" }, meta(ops, "the rim alone"))).feature!;
    must(ops.amend(s, { thickness: 0.05 }, meta(ops, "foil")));
    expect(stepOf(ops, rim).status).toBe("ok");
    expectClose(areaOf(ops, "Rim"), 400 * 300 - 399.9 * 299.9, 1e-5);
  });

  it.each([[400, 0.001], [4000, 0.01]])("finds the rim of a box %s mm long with walls of %s mm", (long, t) => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [long, 30], distance: 20 }).extrude.feature!;
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: t }));
    expect(Math.abs(volume(ops) / (long * 30 * 20 - (long - 2 * t) * (30 - 2 * t) * (20 - t)) - 1)).toBeLessThan(1e-3);
  });

  it("means the rim, not what stands in the opening level with it", () => {
    const ops = newOps();
    const base = box(ops, { p0: [-30, -20], p1: [30, 20], distance: 20 }).extrude.feature!;
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.sketch.create({ plane: level(2) }, meta(ops, "on the floor")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a post")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 18, operation: "join", targets: ["Box"] }, meta(ops, "up to the rim")));
    must(ops.execute("surface.offset", { faces: [{ step: s, role: "top" }], distance: 1, name: "Rim" }, meta(ops, "the rim alone")));
    expectClose(areaOf(ops, "Rim"), 60 * 40 - 56 * 36);
  });

  it("opens the face named, not a post's end that stands in its middle level with it", () => {
    const ops = newOps(), base = box(ops, { p0: [-30, -20], p1: [30, 20] }).extrude.feature!;
    must(ops.execute("solid.hole", { position: [0, 0, 20], diameter: 24, depth: 12, tip_angle: 180 }, meta(ops, "a pocket")));
    must(ops.sketch.create({ plane: level(8) }, meta(ops, "on its floor")));
    must(circle(ops, [0, 0], 5)());
    must(ops.sketch.finish({}, meta(ops, "done")));
    const post = must(ops.solid.extrude({ distance: 12, operation: "join", targets: ["Box"] }, meta(ops, "a post"))).feature!;
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 1 })).feature!;
    // Open at the top: the cavity is the inset box round the pocket's grown cylinder, and runs up into the post, closed.
    expectClose(volume(ops), 48000 - Math.PI * (144 - 25) * 12 - (58 * 38 * 19 - Math.PI * 169 * 13 + Math.PI * 16 * 12), 1e-6);
    // Named itself, the post opens, and the box stays closed; both by the names the join gave them.
    must(ops.amend(s, { faces: [{ step: post, role: `${base}:${post}:top` }] }, meta(ops, "the post")));
    expectClose(volume(ops), 48000 - Math.PI * (144 - 25) * 12 - (58 * 38 * 18 - Math.PI * 169 * 12 + Math.PI * 16 * 13), 1e-6);
    must(ops.amend(s, { faces: [{ step: post, role: `${base}:top` }] }, meta(ops, "the box again")));
    expectClose(volume(ops), 48000 - Math.PI * (144 - 25) * 12 - (58 * 38 * 19 - Math.PI * 169 * 13 + Math.PI * 16 * 12), 1e-6);
  });

  it("asks which piece of a face cut in two is meant, and stays on it when the cut moves", () => {
    const { ops, base } = boxed();
    const slot = (x: number) => ({ origin: [x, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] });
    const across = must(ops.sketch.create({ plane: slot(10) } as never, meta(ops, "across"))).feature!;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 10], p1: [30, 20] }, meta(ops, "a slot")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const cut = must(ops.solid.extrude({ distance: 5, operation: "cut", targets: ["Box"] }, meta(ops, "the slot"))).feature!;
    const tops = roles(ops, cut).filter((r) => r.startsWith(`${base}:top`));
    expect(tops).toHaveLength(2);
    expect(refused(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 }), "BadParams").what).toMatch(/top of step \S+ is in 2 pieces on Box: name those to open/);
    // The wider piece, right of the slot, by the name the slot gave it: 25 x 30, and the cavity runs under the slot.
    const s = must(shell(ops, { faces: [{ step: cut, role: tops.find((r) => r.endsWith("#2"))! }], thickness: 2 })).feature!;
    expectClose(volume(ops), 24000 - 1500 - (36 * 26 * 6 + 21 * 26 * 12 + 6 * 26 * 10));
    must(ops.amend(across, { plane: slot(25) } as never, meta(ops, "the slot moved")));
    expect(stepOf(ops, s).status).toBe("ok");
    expectClose(volume(ops), 24000 - 1500 - (36 * 26 * 6 + 6 * 26 * 12 + 21 * 26 * 10));
  });

  it("asks again when a piece is cut in turn, whichever the step that names it", () => {
    const { ops, base } = boxed();
    /** A slot across the box from `x` on, `wide`, 10 mm deep: its sketch and its cut. */
    const slot = (x: number, wide: number) => {
      const sketch = must(ops.sketch.create({ plane: { origin: [x, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "across"))).feature!;
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 10], p1: [30, 20] }, meta(ops, "a slot")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return { sketch, cut: must(ops.solid.extrude({ distance: wide, operation: "cut", targets: ["Box"] }, meta(ops, "cut"))).feature! };
    };
    const first = slot(20, 5), second = slot(3, 3);
    const top = (n: string) => ({ step: first.cut, role: `${base}:top${n}` });
    // Left of the first slot the second cuts the top again; right of it the piece is whole.
    expect(refused(shell(ops, { faces: [top("")], thickness: 1 }), "BadParams").what).toMatch(/is in 2 pieces on Box/);
    const s = must(shell(ops, { faces: [top("#2")], thickness: 1 })).feature!;
    const right = volume(ops);
    // The second slot goes over to the right piece.
    must(ops.amend(second.sketch, { plane: { origin: [27, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "to the right")));
    expect(stepOf(ops, s)).toMatchObject({ status: "failed" });
    expect(stepOf(ops, s).error).toMatch(/is in 2 pieces on Box/);
    must(ops.amend(second.sketch, { plane: { origin: [3, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] } }, meta(ops, "and back")));
    expectClose(volume(ops), right);
  });

  it("opens what stands in the place of a boss that is gone, not its twin", () => {
    const ops = newOps();
    box(ops, { p0: [-40, -20], p1: [40, 20], distance: 10 });
    const on = (draw: () => void, params: object) => {
      must(ops.sketch.create({ plane: level(10) }, meta(ops, "on the plate")));
      draw();
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.solid.extrude({ distance: 10, targets: ["Box"], ...params } as never, meta(ops, "it"))).feature!;
    };
    const bosses = on(() => { must(circle(ops, [-20, 0], 12)()); must(circle(ops, [20, 0], 12)()); }, { operation: "join" });
    const [one] = roles(ops, bosses).filter((r) => r.endsWith(`${bosses}:top`));
    on(() => must(circle(ops, [-20, 0], 12)()), { operation: "cut" });
    on(() => must(ops.sketch.rectangleTwoPoint({ p0: [-30, -10], p1: [-10, 10] }, meta(ops, "a square"))), { operation: "join" });
    must(shell(ops, { faces: [{ step: bosses, role: one! }], thickness: 2 }));
    // Not the round one left at x = 20: open at the square one's end, 16 x 16 inside.
    expectClose(volume(ops), 80 * 40 * 10 + Math.PI * 144 * 10 + 4000 - (76 * 36 * 6 + Math.PI * 100 * 10 + 16 * 16 * 12));
  });

  it("does not open the second of two bosses when the first is gone", () => {
    const ops = newOps();
    box(ops, { p0: [-40, -20], p1: [40, 20], distance: 10 });
    const on = (z: number, draw: () => void, params: object) => {
      const sketch = must(ops.sketch.create({ plane: level(z) }, meta(ops, "on the plate"))).feature!;
      draw();
      must(ops.sketch.finish({}, meta(ops, "done")));
      return { sketch, made: must(ops.solid.extrude({ distance: 10, targets: ["Box"], ...params } as never, meta(ops, "it"))).feature! };
    };
    const { made } = on(10, () => { must(circle(ops, [-20, 0], 8)()); must(circle(ops, [20, 0], 8)()); }, { operation: "join" });
    const away = on(40, () => must(circle(ops, [-20, 0], 12)()), { operation: "cut" });
    const s = must(shell(ops, { faces: [{ step: made, role: roles(ops, made).find((r) => r.endsWith(`${made}:top`))! }], thickness: 2 })).feature!;
    must(ops.amend(away.sketch, { plane: level(10) }, meta(ops, "the cut comes down on it")));
    expect(stepOf(ops, s)).toMatchObject({ status: "failed" });
    expect(stepOf(ops, s).error).toMatch(/is no longer on Box, which has another face level with it/);
  });

  it("asks for the face of what stands on walls that then grow outward, instead of turning it over", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { body: "Box", thickness: 2 })).feature!;
    const lid = must(ops.sketch.create({ plane: { face: { step: base, role: "top" } } }, meta(ops, "on the top"))).feature!;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 3], p1: [8, 9] }, meta(ops, "a lid")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 3, name: "Lid" }, meta(ops, "the lid")));
    must(ops.amend(s, { direction: "outside" }, meta(ops, "walls outside")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === lid)!;
    expect(conflict.reason).toBe("orphan");
    must(ops.resolve(conflict.conflictKey, { rebind: { step: s, role: "top" } }, meta(ops, "the shell's top")));
    expectClose(must(ops.inspect.measure({ body: "Lid" })).bodies[0]!.measures.bbox!.min[2], 22);
  });

  it("asks for a round face too, whose wall then grows outward, and offers no face turned over with it", () => {
    const ops = newOps(), base = extruded(ops, circle(ops, [0, 0], 20), { name: "Box" });
    const s = must(shell(ops, { body: "Box", thickness: 2 })).feature!;
    const sheet = must(ops.execute("surface.offset", { faces: [{ step: base, role: "side:c1" }], distance: 1, name: "Sheet" }, meta(ops, "round it"))).feature!;
    must(ops.amend(s, { direction: "outside" }, meta(ops, "walls outside")));
    expect(ops.getState().conflicts.find((c) => c.ownerStep === sheet)).toMatchObject({ reason: "orphan", candidates: [] });
    must(ops.amend(s, { direction: null }, meta(ops, "and back")));
    expect(stepOf(ops, sheet).status).toBe("ok");
    expectClose(areaOf(ops, "Sheet"), 2 * Math.PI * 21 * 20);
  });

  it("finds a sheet's face in the solid it is stitched into, whichever side the sheet faced", () => {
    // Both caps face the same way as patches, so one of them is turned over in the closed solid, which goes by its name.
    for (const at of ["bottom", "top"]) {
      const ops = newOps();
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "the rim")));
      must(circle(ops, [0, 0], 10)());
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.extrude({ distance: 10, name: "Tube" }, meta(ops, "a tube")));
      const caps = [["bottom", 0], ["top", 10]].map(([name, z]) => {
        must(ops.sketch.create({ plane: level(z as number) }, meta(ops, "a cap")));
        must(circle(ops, [0, 0], 10)());
        must(ops.sketch.finish({}, meta(ops, "done")));
        return [name, must(ops.surface.patch({ profiles: [0], name: String(name) }, meta(ops, "a cap"))).feature!] as const;
      });
      must(ops.surface.stitch({ bodies: [at, "Tube", at === "top" ? "bottom" : "top"] }, meta(ops, "closed")));
      const cap = caps.find(([name]) => name === at)![1];
      const s = must(shell(ops, { faces: [{ step: cap, role: roles(ops, cap)[0]! }], thickness: 1 })).feature!;
      expect(stepOf(ops, s).status).toBe("ok");
      expectClose(ops.getState().bodies[0]!.measures.volume_mm3!, Math.PI * (1000 - 81 * 9), 1e-6);
    }
  });

  it("closes a shell whose body a later step used up", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    box(ops, { p0: [40, 0], p1: [60, 30], name: "Side" });
    must(ops.solid.combine({ target: "Side", tools: ["Box"], operation: "join" }, meta(ops, "one body")));
    must(ops.amend(s, { faces: [] }, meta(ops, "closed")));
    expectClose(volume(ops, "Side"), 9024 + 12000);
  });

  it("opens a face that is closed over but for a narrow slit", () => {
    const ops = newOps(), base = box(ops, { p0: [0, 0], p1: [20, 20], distance: 20 }).extrude.feature!;
    must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 9.9 }));
    expectClose(volume(ops), 8000 - 0.2 * 0.2 * 10.1, 1e-9);
  });

  it("numbers the rims of one opened face alike however the body is turned", () => {
    const ops = newOps(), base = extruded(ops, circle(ops, [0, 0], 30), { name: "Box" });
    must(ops.execute("solid.hole", { position: [0, 0, 20], diameter: 16, depth: 8, tip_angle: 180 }, meta(ops, "a pocket")));
    const turn = must(ops.solid.move({ bodies: ["Box"], angle: 10 }, meta(ops, "a turn"))).feature!;
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.execute("surface.offset", { faces: [{ step: s, role: roles(ops, s).find((r) => /(^|:)top$/.test(r))! }], distance: 1, name: "Rim" }, meta(ops, "one rim")));
    const before = areaOf(ops, "Rim");
    for (const angle of [100, 190, 280]) {
      must(ops.amend(turn, { angle }, meta(ops, "turned on")));
      expectClose(areaOf(ops, "Rim"), before, 1e-6);
    }
  });

  it("holds a lid through an amend of the thickness", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    must(ops.sketch.create({ plane: { face: { step: s, role: "top" } } }, meta(ops, "on the rim")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a lid")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const lid = must(ops.solid.extrude({ distance: 3, operation: "new", name: "Lid" }, meta(ops, "a lid"))).feature!;
    for (const thickness of [1.5, 1, 0.5, 3]) {
      must(ops.amend(s, { thickness }, meta(ops, "other walls")));
      expect(stepOf(ops, lid).status).toBe("ok");
    }
  });

  it("keeps the rim round the outline and the one round a hole at its centre apart, at every thickness", () => {
    const ops = newOps();
    const base = box(ops, { p0: [-30, -20], p1: [30, 20], distance: 20 }).extrude.feature!;
    must(ops.execute("solid.hole", { position: [0, 0, 20], diameter: 16, depth: 8, tip_angle: 180 }, meta(ops, "a pocket")));
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 2 })).feature!;
    const area = (role: string, name: string) => must(ops.execute("surface.offset", { faces: [{ step: s, role }], distance: 1, name }, meta(ops, "a rim alone")));
    area(`${base}:top`, "Outline"), area(`${base}:top#2`, "Pocket");
    for (const t of [2, 3, 0.7, 1, 4]) {
      must(ops.amend(s, { thickness: t }, meta(ops, "other walls")));
      expectClose(areaOf(ops, "Outline"), 2400 - (60 - 2 * t) * (40 - 2 * t));
      expectClose(areaOf(ops, "Pocket"), PI * ((8 + t) ** 2 - 64));
    }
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
    // The name it recorded still means its own body; the body named "Box" now came after the shell.
    expect(must(ops.amend(s, { body: "Box" }, meta(ops, "the same one"))).warnings).toEqual([expect.stringContaining("now called Case")]);
    expectClose(volume(ops, "Box"), 8000);
    refused(ops.amend(s, { body: "Box" }, meta(ops, "the other one"), { current_names: true }), "BadParams");
  });

  it("takes the body an edit names by the name it has now, as the dialog asks (current_names)", () => {
    const { ops, base } = boxed();
    const other = box(ops, { p0: [60, 0], p1: [80, 20], name: "Other" }).extrude.feature!;
    const s = must(shell(ops, { body: "Box", thickness: 2 })).feature!;
    must(ops.amend(base, { name: "Case" }, meta(ops, "its name")));
    must(ops.amend(other, { name: "Box" }, meta(ops, "the name again")));
    must(ops.amend(s, { body: "Box", thickness: 3 }, meta(ops, "the other one"), { current_names: true }));
    expectClose(volume(ops, "Case"), 24000);
    expectClose(volume(ops, "Box"), 8000 - 14 ** 3);
    expectClose(volume(cold(ops), "Box"), 8000 - 14 ** 3);
    must(ops.amend(s, { body: "Case" }, meta(ops, "back")));
    expectClose(volume(ops, "Box"), 8000);
    expectClose(volume(ops, "Case"), 24000 - 34 * 24 * 14);
    // Named together with a face of it, as when it is named alone.
    must(ops.amend(s, { body: "Box", faces: [{ step: other, role: "top" }] }, meta(ops, "its top open"), { current_names: true }));
    expectClose(volume(ops, "Box"), 8000 - 14 * 14 * 17);
    refused(ops.amend(s, { body: "Box", faces: [{ step: base, role: "top" }] }, meta(ops, "a face of the other")), "BadParams");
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
    // The answered face can stay in the list beside another one, as an answered edge can in a fillet's.
    const asked = { step: bevel, role };
    must(ops.amend(s, { faces: [asked, { step: base, role: "side:l2" }] }, meta(ops, "a side too")));
    expect(stepOf(ops, s).status).toBe("ok");
    expect(ops.foldedSteps().find((x) => x.stepId === s)).toMatchObject({ params: { faces: [asked, { step: base, role: "side:l2" }] }, picks: [{ step: base, role: "top" }, { step: base, role: "side:l2" }] });
  });

  it("refuses to rebind a lost face to another body's, and gives the solid body back when retracted", () => {
    const { ops, base } = boxed();
    const other = box(ops, { p0: [60, 0], p1: [80, 20], name: "Other" }).extrude.feature!;
    const bevel = must(ops.solid.chamfer({ edges: [edge(ops, base, "top", "side:l1")], distance: 5 }, meta(ops, "a bevel"))).feature!;
    const role = roles(ops, bevel).find((r) => r.includes(":blend("))!;
    const s = must(shell(ops, { faces: [{ step: bevel, role }, { step: base, role: "side:l2" }], thickness: 1 })).feature!;
    must(ops.amend(bevel, { edges: [edge(ops, base, "top", "side:l3")] }, meta(ops, "the other side")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === s)!, logged = ops.entries().length;
    expect(ops.resolve(conflict.conflictKey, { rebind: { step: other, role: "top" } }, meta(ops, "another body")).ok).toBe(false);
    expect(ops.entries()).toHaveLength(logged);
    must(ops.resolve(conflict.conflictKey, { retract: true }, meta(ops, "no shell")));
    expect(stepOf(ops, s).status).toBe("retracted");
    expect(ops.getState().conflicts).toEqual([]);
    expectClose(volume(ops), 23500);
  });

  it("fails with the reason when the body under it leaves no room, and heals", () => {
    const { ops, base } = boxed();
    const s = must(shell(ops, { faces: [{ step: base, role: "top" }], thickness: 4 })).feature!;
    must(ops.amend(base, { distance: 3 }, meta(ops, "a plate")));
    expect(stepOf(ops, s)).toMatchObject({ status: "failed", error: expect.stringContaining("leave nothing to hollow out") });
    must(ops.amend(base, { distance: 10 }, meta(ops, "room again")));
    expectClose(volume(ops), 12000 - 32 * 22 * 6);
    // Closed while it has failed: the body is the one its face was on.
    must(ops.amend(base, { distance: 3 }, meta(ops, "a plate again")));
    must(ops.amend(s, { faces: [], thickness: 1 }, meta(ops, "thin and closed")));
    expect(ops.foldedSteps().find((x) => x.stepId === s)!.params).toEqual({ body: "Box", thickness: 1 });
    expectClose(volume(ops), 3600 - 38 * 28);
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
